import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from './config';

export const COOKIE = 'biblioteca_session';
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, options, (error, key) => error ? reject(error) : resolve(key)));
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await derive(password, salt)).toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [algorithm, salt, value] = stored.split('$');
  if (algorithm !== 'scrypt' || !salt || !value) return false;
  const actual = await derive(password, salt);
  const expected = Buffer.from(value, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export const digestToken = (token: string) => createHash('sha256').update(token).digest('hex');
export function sessionToken(req: Request) {
  const token = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : undefined;
}
export function setSessionCookie(res: Response, token?: string) {
  const options = { httpOnly: true, sameSite: 'strict' as const, secure: config.secureCookies, path: '/api' };
  if (token) res.cookie(COOKIE, token, { ...options, maxAge: SESSION_MS });
  else res.clearCookie(COOKIE, options);
}
export function credentials(body: unknown) {
  if (!body || typeof body !== 'object') throw new BadRequestException('Completa el correo y la contraseña.');
  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new BadRequestException('Escribe un correo válido y una contraseña de entre 12 y 128 caracteres.');
  }
  return { email: email.trim().toLowerCase(), password };
}

export class RateLimiter {
  private entries = new Map<string, { count: number; until: number }>();
  check(key: string, limit: number, windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    for (const [name, item] of this.entries) if (item.until <= now) this.entries.delete(name);
    const item = this.entries.get(key) ?? { count: 0, until: now + windowMs };
    if (item.count >= limit || this.entries.size >= 10000) throw new HttpException('Demasiados intentos. Espera unos minutos antes de reintentar.', 429);
    item.count++;
    this.entries.set(key, item);
  }
}
export function requireSession() { return new UnauthorizedException('Tu sesión terminó. Vuelve a iniciar sesión.'); }
