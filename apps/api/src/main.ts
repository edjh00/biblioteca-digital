import { createApp } from './app';
import { config } from './config';

async function bootstrap() {
  const app = await createApp();
  await app.listen(config.port, '127.0.0.1');
}
void bootstrap().catch(error => { console.error('No se pudo iniciar la API. Comprueba PostgreSQL y ejecuta npm run db:migrate.', error.message); process.exitCode = 1; });
