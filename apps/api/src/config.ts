import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';

export const projectRoot = resolve(__dirname, '../../..');
loadEnv({ path: resolve(projectRoot, '.env'), quiet: true });

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://biblioteca:biblioteca_local@127.0.0.1:5432/biblioteca?schema=public',
  storagePath: resolve(projectRoot, process.env.STORAGE_PATH ?? 'storage'),
  secureCookies: process.env.NODE_ENV === 'production',
  origins: (process.env.APP_ORIGINS ?? 'http://127.0.0.1:5180,http://localhost:5180').split(',').map(value => value.trim()),
  port: Number(process.env.PORT ?? 3001),
};
