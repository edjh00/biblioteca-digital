import 'reflect-metadata';
import { Body, Controller, Delete, Get, HttpCode, Inject, Module, NotFoundException, Param, Patch, Post, Put, Req, Res, StreamableFile } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { open } from 'node:fs/promises';
import { ServerService, serialize } from './server.service';
import { config } from './config';
import { setSessionCookie } from './security';

@Controller()
class ApiController {
  constructor(@Inject(ServerService) private readonly service: ServerService) {}
  @Get('health') async health() {
    await this.service.db.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'biblioteca-api', persistence: 'postgresql' };
  }
  @Post('auth/register') async register(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { user, token } = await this.service.signIn(req, true);
    setSessionCookie(res, token); return user;
  }
  @Post('auth/login') @HttpCode(200) async login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { user, token } = await this.service.signIn(req, false);
    setSessionCookie(res, token); return user;
  }
  @Post('auth/logout') @HttpCode(204) async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.service.logout(req); setSessionCookie(res);
  }
  @Get('auth/me') async me(@Req() req: Request) { return this.service.userInfo(await this.service.auth(req)); }
  @Get('books') async list(@Req() req: Request) { return this.service.list((await this.service.auth(req)).id); }
  @Get('catalog/search') async catalogSearch(@Req() req: Request) { const user = await this.service.auth(req); return this.service.searchCatalog(user.id, req.query.q); }
  @Post('catalog/save') async catalogSave(@Req() req: Request, @Body() body: Record<string, unknown>) { return this.service.saveCatalog((await this.service.auth(req)).id, body); }
  @Post('catalog/reader') async catalogReader(@Req() req: Request, @Body() body: Record<string, unknown>) { await this.service.auth(req); return this.service.catalogReader(body); }
  @Post('books') async upload(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.service.auth(req);
    this.service.limiter.check(`upload:${user.id}`, 60);
    return this.service.storage.receive(req, res, user.id, file => this.service.import(user.id, file));
  }
  @Post('books/:id/file') async attachFile(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id') id: string) {
    const user = await this.service.auth(req); this.service.limiter.check(`upload:${user.id}`, 60);
    return this.service.storage.receive(req, res, user.id, file => this.service.attachFile(user.id, id, file));
  }
  @Get('books/:id') async get(@Req() req: Request, @Param('id') id: string) {
    return serialize(await this.service.owned((await this.service.auth(req)).id, id));
  }
  @Get('books/:id/file') async file(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const book = await this.service.owned((await this.service.auth(req)).id, id);
    if (!book.fileKey || !book.format) throw new NotFoundException('Esta ficha todavía no tiene un archivo para leer.');
    const handle = await open(this.service.storage.bookPath(book.fileKey), 'r');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    return new StreamableFile(handle.createReadStream(), { type: book.format === 'PDF' ? 'application/pdf' : 'application/epub+zip', disposition: `attachment; filename="${book.id}.${book.format.toLowerCase()}"`, length: Number(book.sizeBytes) });
  }
  @Patch('books/:id') async edit(@Req() req: Request, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.service.edit((await this.service.auth(req)).id, id, body);
  }
  @Delete('books/:id') @HttpCode(204) async remove(@Req() req: Request, @Param('id') id: string) {
    await this.service.remove((await this.service.auth(req)).id, id);
  }
  @Put('books/:id/progress') async progress(@Req() req: Request, @Param('id') id: string, @Body() body: Parameters<ServerService['progress']>[2]) {
    return this.service.progress((await this.service.auth(req)).id, id, body);
  }
}
@Module({ controllers: [ApiController], providers: [ServerService] })
class AppModule {}

export async function createApp(logger: false | undefined = undefined) {
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger, abortOnError: false });
  app.setGlobalPrefix('api');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (req.headers['x-biblioteca-request'] !== '1' || (req.headers.origin && !config.origins.includes(req.headers.origin)))) {
      res.status(403).json({ message: 'La solicitud no procede de la biblioteca.' }); return;
    }
    next();
  });
  app.use(json({ limit: '16kb' }));
  app.enableShutdownHooks();
  await app.init();
  return app;
}
