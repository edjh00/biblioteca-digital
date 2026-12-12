import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from './generated/prisma/client';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, rm } from 'node:fs/promises';
import type { Request } from 'express';
import { DOMParser } from '@xmldom/xmldom';
import { prepareBook } from '@biblioteca/domain/import-book';
import type { LibraryBook, Position } from '@biblioteca/domain';
import { config } from './config';
import { credentials, digestToken, hashPassword, RateLimiter, requireSession, SESSION_MS, sessionToken, verifyPassword } from './security';
import { PrivateStorage } from './storage';

type StoredBook = Prisma.BookGetPayload<{ include: { progress: true } }>;
export function serialize(book: StoredBook): LibraryBook {
  return { id: book.id, title: book.title, author: book.author, ...(book.format ? { format: book.format === 'PDF' ? 'pdf' as const : 'epub' as const } : {}),
    status: book.status.toLowerCase() as LibraryBook['status'], ...(book.sha256 ? { hash: book.sha256 } : {}), size: Number(book.sizeBytes), hasFile: !!book.fileKey,
    source: book.source === 'OPEN_LIBRARY' ? 'openLibrary' : 'upload', ...(book.externalId ? { externalId: book.externalId } : {}),
    ...(book.externalUrl ? { externalUrl: book.externalUrl } : {}), ...(book.coverId ? { coverUrl: `https://covers.openlibrary.org/b/id/${book.coverId}-M.jpg?default=false` } : {}),
    ...(book.firstPublishYear ? { firstPublishYear: book.firstPublishYear } : {}), ...(book.isbn ? { isbn: book.isbn } : {}), addedAt: book.createdAt.toISOString(),
    ...(book.progress ? { progress: { position: book.progress.position as Position, version: book.progress.version, updatedAt: book.progress.updatedAt.toISOString() } } : {}),
  };
}

@Injectable()
export class ServerService implements OnModuleInit, OnModuleDestroy {
  readonly db = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
  readonly storage = new PrivateStorage();
  readonly limiter = new RateLimiter();
  private timer?: ReturnType<typeof setInterval>;
  private dummyHash = '';
  private cleaning = false;
  private logger = new Logger(ServerService.name);
  private catalogCache = new Map<string, { expires: number; data: unknown }>();
  private lastCatalogRequest = 0;
  async onModuleInit() {
    await this.db.$connect();
    await this.storage.init();
    this.dummyHash = await hashPassword(randomBytes(32).toString('hex'));
    await this.cleanup();
    this.timer = setInterval(() => { void this.cleanup(); }, 60 * 60 * 1000);
    this.timer.unref();
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.db.$disconnect(); }
  async cleanup() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      await this.db.session.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      await this.storage.clean(async fileKey => !!await this.db.book.findUnique({ where: { fileKey }, select: { id: true } }));
    } catch { this.logger.warn('No se completó la limpieza; se reintentará en el siguiente ciclo.'); }
    finally { this.cleaning = false; }
  }
  async auth(req: Request) {
    const token = sessionToken(req);
    if (!token) throw requireSession();
    const session = await this.db.session.findUnique({ where: { tokenHash: digestToken(token) }, include: { user: true } });
    if (!session || session.expiresAt <= new Date() || (req.headers['x-biblioteca-user'] && req.headers['x-biblioteca-user'] !== session.userId)) throw requireSession();
    return session.user;
  }
  userInfo(user: { id: string; email: string; quotaBytes: bigint; usedBytes: bigint }) {
    return { id: user.id, email: user.email, quotaBytes: Number(user.quotaBytes), usedBytes: Number(user.usedBytes) };
  }
  async signIn(req: Request, register: boolean) {
    this.limiter.check(`auth:${req.ip}`, 30);
    const { email, password } = credentials(req.body);
    this.limiter.check(`email:${email}`, 15);
    let user;
    if (register) {
      this.limiter.check(`register:${req.ip}`, 10);
      const passwordHash = await hashPassword(password);
      try { user = await this.db.user.create({ data: { email, passwordHash } }); }
      catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('No se pudo crear la cuenta con ese correo. Prueba iniciar sesión.');
        throw error;
      }
    } else {
      user = await this.db.user.findUnique({ where: { email } });
      const matches = await verifyPassword(password, user?.passwordHash ?? this.dummyHash);
      if (!user || !matches) throw new UnauthorizedException('Correo o contraseña incorrectos.');
    }
    const token = randomBytes(32).toString('hex');
    const old = sessionToken(req);
    await this.db.$transaction(async tx => {
      if (old) await tx.session.deleteMany({ where: { tokenHash: digestToken(old) } });
      await tx.session.create({ data: { tokenHash: digestToken(token), userId: user.id, expiresAt: new Date(Date.now() + SESSION_MS) } });
    });
    return { user: this.userInfo(user), token };
  }
  async logout(req: Request) {
    const token = sessionToken(req);
    if (token) await this.db.session.deleteMany({ where: { tokenHash: digestToken(token) } });
  }
  async list(ownerId: string) {
    return (await this.db.book.findMany({ where: { ownerId }, include: { progress: true }, orderBy: { createdAt: 'desc' } })).map(serialize);
  }
  async searchCatalog(ownerId: string, query: unknown) {
    if (typeof query !== 'string' || query.trim().length < 2 || query.length > 120) throw new BadRequestException('Escribe al menos dos caracteres para buscar.');
    this.limiter.check(`catalog:${ownerId}`, 20);
    const q = query.trim();
    const cached = this.catalogCache.get(q.toLocaleLowerCase());
    let docs: any[];
    if (cached && cached.expires > Date.now()) docs = cached.data as any[];
    else {
      const wait = Math.max(0, 1100 - (Date.now() - this.lastCatalogRequest));
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      this.lastCatalogRequest = Date.now();
      const response = await fetch(`https://openlibrary.org/search.json?${new URLSearchParams({ q, limit: '20', fields: 'key,title,author_name,first_publish_year,cover_i,isbn,availability' })}`, {
        headers: { 'User-Agent': 'BibliotecaDigital/0.1.0 (catalog search)' }, signal: AbortSignal.timeout(8000),
      }).catch(() => { throw new BadRequestException('No se pudo consultar Open Library. Inténtalo de nuevo.'); });
      if (!response.ok) throw new BadRequestException('Open Library no está disponible en este momento.');
      const payload = await response.json() as { docs?: any[] };
      docs = Array.isArray(payload.docs) ? payload.docs.slice(0, 20) : [];
      this.catalogCache.set(q.toLocaleLowerCase(), { expires: Date.now() + 10 * 60_000, data: docs });
      if (this.catalogCache.size > 100) this.catalogCache.delete(this.catalogCache.keys().next().value!);
    }
    const saved = await this.db.book.findMany({ where: { ownerId, source: 'OPEN_LIBRARY', externalId: { in: docs.map(doc => doc.key).filter((key): key is string => typeof key === 'string') } }, select: { externalId: true } });
    const savedIds = new Set(saved.map(book => book.externalId));
    return docs.map(doc => ({ externalId: typeof doc.key === 'string' && /^\/works\/OL\d+W$/.test(doc.key) ? doc.key : undefined,
      title: typeof doc.title === 'string' ? doc.title.slice(0, 300) : 'Título desconocido', author: Array.isArray(doc.author_name) ? String(doc.author_name[0] ?? '').slice(0, 200) : '',
      firstPublishYear: Number.isInteger(doc.first_publish_year) ? doc.first_publish_year : undefined,
      coverId: Number.isInteger(doc.cover_i) ? doc.cover_i : undefined,
      coverUrl: Number.isInteger(doc.cover_i) ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false` : undefined,
      isbn: Array.isArray(doc.isbn) ? doc.isbn.find((x: unknown) => typeof x === 'string' && x.length <= 20) : undefined,
      externalUrl: typeof doc.key === 'string' && /^\/works\/OL\d+W$/.test(doc.key) ? `https://openlibrary.org${doc.key}` : 'https://openlibrary.org', saved: savedIds.has(doc.key),
      availability: doc.availability?.is_readable ? 'readable' : doc.availability?.is_borrowable ? 'borrowable' : 'unknown',
    }));
  }
  async saveCatalog(ownerId: string, body: any) {
    const externalId = body?.externalId;
    if (typeof externalId !== 'string' || !/^\/works\/OL\d+W$/.test(externalId) || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 300 || typeof body.author !== 'string' || body.author.length > 200) throw new BadRequestException('La ficha del catálogo no es válida.');
    const externalUrl = `https://openlibrary.org${externalId}`;
    try {
      const book = await this.db.book.create({ data: { ownerId, source: 'OPEN_LIBRARY', externalId, externalUrl, title: body.title.trim(), author: body.author.trim(), coverId: Number.isInteger(body.coverId) && body.coverId > 0 ? body.coverId : null, isbn: typeof body.isbn === 'string' && body.isbn.length <= 20 ? body.isbn : null, firstPublishYear: Number.isInteger(body.firstPublishYear) && body.firstPublishYear > 1000 && body.firstPublishYear <= 2100 ? body.firstPublishYear : null }, include: { progress: true } });
      return { book: serialize(book), duplicate: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const book = await this.db.book.findUniqueOrThrow({ where: { ownerId_source_externalId: { ownerId, source: 'OPEN_LIBRARY', externalId } }, include: { progress: true } });
        return { book: serialize(book), duplicate: true };
      }
      throw error;
    }
  }
  async catalogReader(body: any) {
    const externalId = body?.externalId, isbn = body?.isbn;
    if (typeof externalId !== 'string' || !/^\/works\/OL\d+W$/.test(externalId)) throw new BadRequestException('La referencia del libro no es válida.');
    const identifier = typeof isbn === 'string' && /^[0-9Xx-]{10,20}$/.test(isbn) ? isbn.replaceAll('-', '') : externalId.slice('/works/'.length);
    const cacheKey = `reader:${identifier}`;
    const cached = this.catalogCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.data;
    const wait = Math.max(0, 1100 - (Date.now() - this.lastCatalogRequest));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    this.lastCatalogRequest = Date.now();
    const response = await fetch(`https://openlibrary.org/api/volumes/brief/olid/${encodeURIComponent(identifier)}.json`, { headers: { 'User-Agent': 'BibliotecaDigital/0.1.0 (catalog reader lookup)' }, signal: AbortSignal.timeout(8000) }).catch(() => { throw new BadRequestException('No se pudo comprobar la lectura en Open Library.'); });
    if (!response.ok) return { available: false };
    const data = await response.json() as { items?: Array<{ status?: string; itemURL?: string }> };
    for (const item of data.items ?? []) {
      const status = (item.status ?? '').toLowerCase();
      let itemUrl: URL;
      try { itemUrl = new URL(item.itemURL ?? ''); } catch { continue; }
      const match = itemUrl.pathname.match(/^\/stream\/([A-Za-z0-9_.-]+)\/?$/);
      if (!match || !['archive.org', 'www.archive.org'].includes(itemUrl.hostname) || !['full access', 'lendable'].includes(status)) continue;
      const readerUrl = new URL(`https://archive.org/stream/${match[1]}`);
      readerUrl.searchParams.set('ui', 'embed');
      const result = { available: true, url: readerUrl.toString(), loanRequired: status === 'lendable' };
      this.catalogCache.set(cacheKey, { expires: Date.now() + 15 * 60_000, data: result });
      return result;
    }
    const result = { available: false };
    this.catalogCache.set(cacheKey, { expires: Date.now() + 15 * 60_000, data: result });
    return result;
  }
  async owned(ownerId: string, id: string, tx: Prisma.TransactionClient = this.db) {
    const book = await tx.book.findFirst({ where: { id, ownerId }, include: { progress: true } });
    if (!book) throw new NotFoundException('Este libro no está disponible en tu biblioteca.');
    return book;
  }
  private async lock(tx: Prisma.TransactionClient, ownerId: string) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ownerId} FOR UPDATE`;
  }
  async import(ownerId: string, file: Express.Multer.File) {
    const bytes = await readFile(file.path);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const duplicate = await this.db.book.findUnique({ where: { ownerId_sha256: { ownerId, sha256: hash } }, include: { progress: true } });
    if (duplicate) return { book: serialize(duplicate), duplicate: true };
    let metadata: LibraryBook;
    try {
      const buffer = Uint8Array.from(bytes).buffer;
      metadata = await prepareBook(new File([buffer], file.originalname), buffer, hash, text => {
        const parser = new DOMParser({ onError: () => { throw new Error('XML inválido.'); } });
        return parser.parseFromString(text, 'application/xml') as unknown as Document;
      });
    } catch (error) { throw new BadRequestException(error instanceof Error ? error.message : 'El archivo no es válido.'); }
    const fileKey = randomUUID();
    let moved = false;
    try {
      return await this.db.$transaction(async tx => {
        await this.lock(tx, ownerId);
        const existing = await tx.book.findUnique({ where: { ownerId_sha256: { ownerId, sha256: hash } }, include: { progress: true } });
        if (existing) return { book: serialize(existing), duplicate: true };
        const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerId } });
        if (owner.usedBytes + BigInt(bytes.length) > owner.quotaBytes) throw new BadRequestException('No hay espacio suficiente. El límite de la biblioteca es 1 GB.');
        await rename(file.path, this.storage.bookPath(fileKey));
        moved = true;
        const book = await tx.book.create({ data: { ownerId, title: metadata.title, author: metadata.author, format: metadata.format === 'pdf' ? 'PDF' : 'EPUB', fileKey, sha256: hash, sizeBytes: bytes.length }, include: { progress: true } });
        await tx.user.update({ where: { id: ownerId }, data: { usedBytes: { increment: bytes.length } } });
        return { book: serialize(book), duplicate: false };
      }, { timeout: 15000 });
    } catch (error) {
      // A disconnected commit is ambiguous: delete only after confirming no book references the file.
      if (moved) {
        const referenced = await this.db.book.findUnique({ where: { fileKey }, select: { id: true } }).catch(() => ({ id: 'unknown' }));
        if (!referenced) await rm(this.storage.bookPath(fileKey), { force: true }).catch(() => undefined);
      }
      throw error;
    }
  }
  async attachFile(ownerId: string, id: string, file: Express.Multer.File) {
    const bytes = await readFile(file.path);
    const hash = createHash('sha256').update(bytes).digest('hex');
    let metadata: LibraryBook;
    try {
      const buffer = Uint8Array.from(bytes).buffer;
      metadata = await prepareBook(new File([buffer], file.originalname), buffer, hash, text => new DOMParser({ onError: () => { throw new Error('XML inválido.'); } }).parseFromString(text, 'application/xml') as unknown as Document);
    } catch (error) { throw new BadRequestException(error instanceof Error ? error.message : 'El archivo no es válido.'); }
    const fileKey = randomUUID(); let moved = false;
    try {
      return await this.db.$transaction(async tx => {
        await this.lock(tx, ownerId);
        const book = await this.owned(ownerId, id, tx);
        if (book.fileKey) throw new ConflictException('Esta ficha ya tiene un archivo.');
        if (await tx.book.findFirst({ where: { ownerId, sha256: hash, NOT: { id } } })) throw new ConflictException('Este archivo ya está guardado en otro libro de tu biblioteca.');
        const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerId } });
        if (owner.usedBytes + BigInt(bytes.length) > owner.quotaBytes) throw new BadRequestException('No hay espacio suficiente. El límite de la biblioteca es 1 GB.');
        await rename(file.path, this.storage.bookPath(fileKey)); moved = true;
        const updated = await tx.book.update({ where: { id }, data: { fileKey, sha256: hash, sizeBytes: bytes.length, format: metadata.format === 'pdf' ? 'PDF' : 'EPUB', title: book.title || metadata.title, author: book.author || metadata.author }, include: { progress: true } });
        await tx.user.update({ where: { id: ownerId }, data: { usedBytes: { increment: bytes.length } } });
        return serialize(updated);
      }, { timeout: 15000 });
    } catch (error) {
      if (moved) { const referenced = await this.db.book.findUnique({ where: { fileKey }, select: { id: true } }).catch(() => ({ id: 'unknown' })); if (!referenced) await rm(this.storage.bookPath(fileKey), { force: true }).catch(() => undefined); }
      throw error;
    }
  }
  async edit(ownerId: string, id: string, body: Record<string, unknown>) {
    if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 300 || typeof body.author !== 'string' || body.author.length > 200 || !['pending', 'reading', 'finished'].includes(String(body.status))) throw new BadRequestException('Revisa el título, el autor y el estado del libro.');
    const title = body.title.trim(), author = body.author.trim();
    return this.db.$transaction(async tx => {
      await this.lock(tx, ownerId);
      await this.owned(ownerId, id, tx);
      return serialize(await tx.book.update({ where: { id }, data: { title, author, status: String(body.status).toUpperCase() as 'PENDING' | 'READING' | 'FINISHED' }, include: { progress: true } }));
    });
  }
  async remove(ownerId: string, id: string) {
    const fileKey = await this.db.$transaction(async tx => {
      await this.lock(tx, ownerId);
      const book = await this.owned(ownerId, id, tx);
      await tx.book.delete({ where: { id } });
      await tx.user.update({ where: { id: ownerId }, data: { usedBytes: { decrement: book.sizeBytes + book.coverBytes } } });
      return book.fileKey;
    });
    if (fileKey) await rm(this.storage.bookPath(fileKey), { force: true }).catch(() => this.logger.warn('Archivo eliminado del catálogo; pendiente de limpieza física.'));
  }
  async progress(ownerId: string, id: string, body: { position?: Position; expectedVersion?: number }) {
    const position = body?.position;
    const version = body?.expectedVersion;
    if (!position || !Number.isSafeInteger(version) || version! < 0 || version! >= 2147483647 ||
      (position.format !== 'pdf' && position.format !== 'epub') ||
      (position.format === 'pdf' && (!Number.isSafeInteger(position.page) || position.page < 1)) ||
      (position.format === 'epub' && (typeof position.cfi !== 'string' || !position.cfi.startsWith('epubcfi(') || position.cfi.length > 4096))) throw new BadRequestException('La posición de lectura no es válida.');
    const clean: Position = position.format === 'pdf' ? { format: 'pdf', page: position.page } : { format: 'epub', cfi: position.cfi };
    return this.db.$transaction(async tx => {
      await this.lock(tx, ownerId);
      const book = await this.owned(ownerId, id, tx);
      if (!book.fileKey || !book.format) throw new BadRequestException('Añade primero un archivo para guardar el avance.');
      if (book.format.toLowerCase() !== clean.format) throw new BadRequestException('La posición no corresponde al formato del libro.');
      const current = book.progress?.version ?? 0;
      if (current !== version) {
        const saved = book.progress?.position as Position | undefined;
        const same = saved?.format === clean.format && (clean.format === 'pdf' ? (saved as { page: number }).page === clean.page : (saved as { cfi: string }).cfi === clean.cfi);
        if (current === version! + 1 && same) return serialize(book);
        throw new ConflictException({ message: 'El avance cambió en otra sesión.', latest: serialize(book) });
      }
      await tx.readingProgress.upsert({ where: { bookId: id }, create: { bookId: id, position: clean, version: version! + 1 }, update: { position: clean, version: version! + 1 } });
      if (book.status === 'PENDING') await tx.book.update({ where: { id }, data: { status: 'READING' } });
      return serialize(await this.owned(ownerId, id, tx));
    });
  }
}
