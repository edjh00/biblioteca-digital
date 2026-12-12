import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import type { Request, Response } from 'express';
import { BadRequestException, HttpException, PayloadTooLargeException } from '@nestjs/common';
import { LIMITS, validateFile } from '@biblioteca/domain';
import { config } from './config';

export class PrivateStorage {
  readonly temp = join(config.storagePath, 'tmp');
  readonly books = join(config.storagePath, 'books');
  private active = new Map<string, number>();
  private count = 0;
  async init() { await mkdir(this.temp, { recursive: true }); await mkdir(this.books, { recursive: true }); }
  bookPath(key: string) {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error('Invalid storage key');
    return join(this.books, key);
  }
  async receive(req: Request, res: Response, userId: string, action: (file: Express.Multer.File) => Promise<unknown>) {
    if (this.count >= 4 || (this.active.get(userId) ?? 0) >= 2) throw new HttpException('Hay importaciones en curso. Espera a que terminen y reintenta.', 429);
    this.count++;
    this.active.set(userId, (this.active.get(userId) ?? 0) + 1);
    let temporaryPath: string | undefined;
    const storage: multer.StorageEngine = {
      _handleFile: (request, file, callback) => {
        const path = join(this.temp, randomUUID());
        temporaryPath = path;
        const stream = createWriteStream(path, { flags: 'wx', mode: 0o600 });
        const abort = () => stream.destroy(new Error('Carga interrumpida.'));
        request.once('aborted', abort);
        void pipeline(file.stream, stream).then(() => callback(null, { path, size: stream.bytesWritten }), async error => {
          await rm(path, { force: true }).catch(() => undefined);
          callback(error);
        }).finally(() => request.removeListener('aborted', abort));
      },
      _removeFile: (_request, file, callback) => { void rm(file.path, { force: true }).then(() => callback(null), callback); },
    };
    const upload = multer({ storage, limits: { fileSize: LIMITS.maxFileBytes + 1, files: 1, fields: 0, parts: 2, fieldNameSize: 100 },
      fileFilter: (_request, file, callback) => {
        try { validateFile(file.originalname, 1); callback(null, true); }
        catch { callback(new BadRequestException('Selecciona un archivo PDF o EPUB.')); }
      },
    }).single('file');
    const timeout = setTimeout(() => req.destroy(new Error('Tiempo de carga agotado.')), 120_000);
    try {
      await new Promise<void>((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve()));
      if (!req.file || req.aborted) throw new BadRequestException('No se recibió un archivo completo.');
      return await action(req.file);
    } catch (error) {
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') throw new PayloadTooLargeException('El archivo supera el límite de 50 MB.');
        throw new BadRequestException('Envía un único archivo PDF o EPUB, sin campos adicionales.');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      if (temporaryPath) await rm(temporaryPath, { force: true }).catch(() => undefined);
      this.count--;
      const remaining = (this.active.get(userId) ?? 1) - 1;
      if (remaining) this.active.set(userId, remaining); else this.active.delete(userId);
    }
  }
  // Sweep hourly with a 23-hour threshold: abandoned files live at most 24 hours while the API runs.
  async clean(isReferenced: (key: string) => Promise<boolean>) {
    for (const directory of [this.temp, this.books]) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
        const path = join(directory, entry.name);
        const info = await stat(path).catch(() => undefined);
        if (!info || Date.now() - info.mtimeMs < 23 * 60 * 60 * 1000) continue;
        if (directory === this.books && await isReferenced(entry.name)) continue;
        await rm(path, { force: true });
      }
    }
  }
}
