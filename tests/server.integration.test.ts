import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFile, readdir, writeFile, utimes, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { PDFDocument } from 'pdf-lib';
import { strToU8, zipSync } from 'fflate';

const require = createRequire(import.meta.url);
describe.skipIf(!process.env.TEST_DATABASE_URL)('cuentas y biblioteca en PostgreSQL', () => {
  let app: any, service: any, createApp: any, Service: any, base: string;
  let alice: { id: string; cookie: string }, bob: { id: string; cookie: string };
  let pdf: Uint8Array<ArrayBuffer>, bookId: string, passwordHash: string;
  const password = 'Lecturas de prueba 123!';
  const headers = (user?: { cookie: string; id: string }) => ({ 'X-Biblioteca-Request': '1', ...(user ? { Cookie: user.cookie, 'X-Biblioteca-User': user.id } : {}) });
  async function json(path: string, method = 'GET', body?: unknown, user = alice) {
    return fetch(`${base}${path}`, { method, headers: { ...headers(user), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async function account(email: string) {
    const response = await fetch(`${base}/auth/register`, { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    expect(response.status).toBe(201);
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('SameSite=Strict');
    const data = await response.json();
    expect(data.passwordHash).toBeUndefined();
    return { ...data, cookie: cookie.split(';')[0] };
  }
  async function upload(bytes: Uint8Array<ArrayBuffer> | string, name = 'historia.pdf', user = alice) {
    const body = new FormData(); body.append('file', new Blob([bytes]), name);
    return fetch(`${base}/books`, { method: 'POST', headers: headers(user), body });
  }
  const epub = (extra: Record<string, Uint8Array> = {}) => new Uint8Array(zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    'book.opf': strToU8('<package version="3.0"><metadata><title>Historia EPUB</title></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
    'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Una historia original.</p></body></html>'), ...extra,
  }));
  beforeAll(async () => {
    ({ createApp } = require('../apps/api/dist/app.js'));
    ({ ServerService: Service } = require('../apps/api/dist/server.service.js'));
    app = await createApp(false); await app.listen(0, '127.0.0.1'); base = `${await app.getUrl()}/api`;
    service = app.get(Service);
    const document = await PDFDocument.create(); document.addPage(); document.addPage(); document.setTitle('Historia del servidor');
    pdf = new Uint8Array(await document.save());
    alice = await account('lectora@example.test'); bob = await account('lector@example.test');
    passwordHash = (await service.db.user.findUnique({ where: { id: alice.id } })).passwordHash;
  }, 30000);
  afterAll(async () => { await app?.close(); });

  it('guarda hashes, normaliza correos y no permite acceso anónimo', async () => {
    expect(passwordHash).toMatch(/^scrypt\$/); expect(passwordHash).not.toContain(password);
    expect((await fetch(`${base}/books`)).status).toBe(401);
    const session = await service.db.session.findFirst({ where: { userId: alice.id } });
    expect(alice.cookie).not.toContain(session.tokenHash);
    expect((await json('/auth/register', 'POST', { email: ' LECTORA@example.test ', password })).status).toBe(409);
    expect((await json('/auth/login', 'POST', { email: 'lectora@example.test', password: 'incorrecta 12345' })).status).toBe(401);
    expect((await json('/auth/register', 'POST', { email: 'otro@example.test', password: 'short' })).status).toBe(400);
  });
  it('rechaza solicitudes cruzadas y cambios de cuenta silenciosos', async () => {
    expect((await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Cookie: alice.cookie } })).status).toBe(403);
    expect((await fetch(`${base}/auth/logout`, { method: 'POST', headers: { ...headers(alice), Origin: 'https://otro.example' } })).status).toBe(403);
    expect((await fetch(`${base}/books`, { headers: { ...headers(alice), 'X-Biblioteca-User': bob.id } })).status).toBe(401);
  });
  it('valida contenido en servidor sin confiar en extensión o cliente', async () => {
    expect((await upload('not a PDF')).status).toBe(400);
    expect((await upload(epub({ 'META-INF/encryption.xml': strToU8('<encryption/>') }), 'cifrado.epub')).status).toBe(400);
    expect((await upload(epub({ 'book.opf': strToU8('<package><invalid></package>') }), 'malformado.epub')).status).toBe(400);
    expect(await readdir(service.storage.temp)).toEqual([]);
    expect((await (await json('/books')).json()).length).toBe(0);
    expect((await (await json('/auth/me')).json()).usedBytes).toBe(0);
  });
  it('deduplica cargas simultáneas y cuenta el archivo una sola vez', async () => {
    const responses = await Promise.all([upload(pdf), upload(pdf, 'otro-nombre.pdf')]);
    expect(responses.map(response => response.status)).toEqual([201, 201]);
    const results = await Promise.all(responses.map(response => response.json()));
    expect(results.filter(result => result.duplicate)).toHaveLength(1);
    expect(results[0].book.id).toBe(results[1].book.id); bookId = results[0].book.id;
    expect((await (await json('/auth/me')).json()).usedBytes).toBe(pdf.length);
    expect(await readdir(service.storage.temp)).toEqual([]);
    expect((await readdir(service.storage.books)).length).toBe(1);
  });
  it('aísla lista, ficha, archivo, edición, eliminación y progreso entre usuarios', async () => {
    expect(await (await json('/books', 'GET', undefined, bob)).json()).toEqual([]);
    for (const [path, method, body] of [
      [`/books/${bookId}`, 'GET', undefined], [`/books/${bookId}/file`, 'GET', undefined],
      [`/books/${bookId}`, 'PATCH', { title: 'Otro', author: '', status: 'reading' }],
      [`/books/${bookId}`, 'DELETE', undefined], [`/books/${bookId}/progress`, 'PUT', { position: { format: 'pdf', page: 2 }, expectedVersion: 0 }],
    ] as const) expect((await json(path, method, body, bob)).status).toBe(404);
    const file = await json(`/books/${bookId}/file`);
    expect(file.status).toBe(200); expect(file.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf);
    const stored = await service.db.book.findUnique({ where: { id: bookId } });
    expect((await fetch(`${base}/../storage/books/${stored.fileKey}`)).status).toBe(404);
    const independent = await (await upload(pdf, 'igual.pdf', bob)).json();
    expect(independent.duplicate).toBe(false); expect(independent.book.id).not.toBe(bookId);
  });
  it('persiste avance, permite retroceder y devuelve conflictos sin sobrescribir', async () => {
    const change = { position: { format: 'pdf', page: 2 }, expectedVersion: 0 };
    expect((await json(`/books/${bookId}/progress`, 'PUT', change)).status).toBe(200);
    expect((await json(`/books/${bookId}/progress`, 'PUT', change)).status).toBe(200);
    const conflict = await json(`/books/${bookId}/progress`, 'PUT', { ...change, position: { format: 'pdf', page: 1 } });
    expect(conflict.status).toBe(409); expect((await conflict.json()).latest.progress.position.page).toBe(2);
    const backward = await json(`/books/${bookId}/progress`, 'PUT', { position: { format: 'pdf', page: 1 }, expectedVersion: 1 });
    expect((await backward.json()).progress).toMatchObject({ version: 2, position: { page: 1 } });
    expect((await json(`/books/${bookId}/progress`, 'PUT', { position: { format: 'pdf', page: -1 }, expectedVersion: 2 })).status).toBe(400);
  });
  it('conserva archivos, cuentas y progreso al reiniciar la API', async () => {
    await app.close(); app = await createApp(false); await app.listen(0, '127.0.0.1'); base = `${await app.getUrl()}/api`; service = app.get(Service);
    expect((await json('/auth/me')).status).toBe(200);
    expect((await (await json(`/books/${bookId}`)).json()).progress.version).toBe(2);
    expect(new Uint8Array(await (await json(`/books/${bookId}/file`)).arrayBuffer())).toEqual(pdf);
  });
  it('no excede la cuota con dos archivos distintos que compiten', async () => {
    const document = await PDFDocument.create(); document.addPage(); document.setTitle('Otra edición'); const second = new Uint8Array(await document.save());
    const first = epub();
    const before = (await (await json('/auth/me')).json()).usedBytes;
    await service.db.user.update({ where: { id: alice.id }, data: { quotaBytes: BigInt(before + Math.max(first.length, second.length)) } });
    const responses = await Promise.all([upload(first, 'historia.epub'), upload(second)]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 400]);
    const account = await service.db.user.findUnique({ where: { id: alice.id } }); expect(account.usedBytes <= account.quotaBytes).toBe(true);
    expect(await readdir(service.storage.temp)).toEqual([]);
    await service.db.user.update({ where: { id: alice.id }, data: { quotaBytes: 1000000000n } });
  });
  it('acepta EPUB y libera cuota y archivo al eliminarlo', async () => {
    const result = await (await upload(epub(), 'historia.epub')).json();
    expect(result.book.format).toBe('epub');
    const stored = await service.db.book.findUnique({ where: { id: result.book.id } });
    const before = (await (await json('/auth/me')).json()).usedBytes;
    expect((await json(`/books/${result.book.id}`, 'DELETE')).status).toBe(204);
    expect((await (await json('/auth/me')).json()).usedBytes).toBe(before - result.book.size);
    await expect(access(service.storage.bookPath(stored.fileKey))).rejects.toThrow();
    expect((await json(`/books/${result.book.id}/file`)).status).toBe(404);
  });
  it('limpia una carga interrumpida sin crear un libro ni gastar cuota', async () => {
    const before = (await (await json('/auth/me')).json()).usedBytes;
    await new Promise<void>(resolve => {
      const req = httpRequest(`${base}/books`, { method: 'POST', headers: { ...headers(alice), 'Content-Type': 'multipart/form-data; boundary=interrupted' } });
      req.on('error', () => resolve());
      req.write('--interrupted\r\nContent-Disposition: form-data; name="file"; filename="broken.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n');
      setTimeout(() => { req.destroy(); resolve(); }, 150);
    });
    await expect.poll(async () => (await readdir(service.storage.temp)).length).toBe(0);
    expect((await (await json('/auth/me')).json()).usedBytes).toBe(before);
  });
  it('elimina temporales y huérfanos antiguos pero conserva libros referenciados', async () => {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const temp = join(service.storage.temp, randomUUID()), orphan = service.storage.bookPath(randomUUID());
    await writeFile(temp, 'partial'); await writeFile(orphan, 'orphan'); await utimes(temp, old, old); await utimes(orphan, old, old);
    const book = await service.db.book.findUnique({ where: { id: bookId } }); const path = service.storage.bookPath(book.fileKey); await utimes(path, old, old);
    await service.cleanup(); await expect(access(temp)).rejects.toThrow(); await expect(access(orphan)).rejects.toThrow();
    expect(new Uint8Array(await readFile(path))).toEqual(pdf);
  });
  it('rechaza sesiones expiradas y revoca la sesión al cerrar', async () => {
    await service.db.session.updateMany({ where: { userId: bob.id }, data: { expiresAt: new Date(0) } });
    expect((await json('/books', 'GET', undefined, bob)).status).toBe(401);
    expect((await json('/auth/logout', 'POST')).status).toBe(204);
    expect((await json('/books')).status).toBe(401);
    const login = await json('/auth/login', 'POST', { email: 'LECTORA@example.test', password });
    expect(login.status).toBe(200); expect(login.headers.get('set-cookie')).toContain('HttpOnly');
  });
}, 30000);
