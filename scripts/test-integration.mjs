import { Client } from 'pg';
import { config } from 'dotenv';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, sep } from 'node:path';
import { rm } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
config({ path: resolve(root, '.env'), quiet: true });
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://biblioteca:biblioteca_local@127.0.0.1:5432/biblioteca');
const name = `biblioteca_test_${randomUUID().replaceAll('-', '')}`;
const storage = resolve(root, '.tmp', name);
const adminUrl = new URL(url); adminUrl.pathname = '/postgres'; adminUrl.search = '';
const client = new Client({ connectionString: adminUrl.href });
const testUrl = new URL(url); testUrl.pathname = `/${name}`;
const env = { ...process.env, DATABASE_URL: testUrl.href, TEST_DATABASE_URL: testUrl.href, STORAGE_PATH: storage, NODE_ENV: 'test' };
function run(args, cwd) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolveRun() : reject(new Error(`La comprobación terminó con código ${code}.`)));
  });
}
let created = false;
try {
  await client.connect();
  await client.query(`CREATE DATABASE "${name}"`); created = true;
  await run([resolve(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], resolve(root, 'apps/api'));
  await run([resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/server.integration.test.ts'], root);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally {
  if (created) await client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await client.end();
  // Only this randomly named test directory may be removed.
  if (storage.startsWith(resolve(root, '.tmp') + sep) && /^biblioteca_test_[a-f0-9]{32}$/.test(name)) await rm(storage, { recursive: true, force: true });
}
