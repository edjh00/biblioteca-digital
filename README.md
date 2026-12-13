# Inkie · Biblioteca digital

Inkie significa tinta en red: una biblioteca personal para guardar libros, leerlos y retomar cada historia desde la web.

## Estado: cuentas y almacenamiento en servidor

Registro, inicio y cierre de sesión, biblioteca privada por usuario y archivos persistentes en el servidor. React consume una API NestJS; PostgreSQL guarda cuentas, sesiones, metadatos y progreso. Los PDF y EPUB se guardan fuera de la carpeta pública, en storage/books, con nombres aleatorios.

La biblioteca permite buscar, filtrar, editar fichas, cambiar estados y eliminar libros. PDF incluye navegación, zoom y texto seleccionable; EPUB incluye navegación, tamaño de letra y temas. El avance se confirma en el servidor y usa versiones para detectar conflictos entre sesiones. Si falla la conexión, queda un respaldo pendiente en el navegador y el lector reintenta cada 10 segundos mientras está abierto.

El catálogo consulta Open Library por título o autor. Puedes guardar fichas bibliográficas en tu cuenta sin consumir cuota, abrir títulos compatibles en BookReader dentro de la biblioteca y adjuntar tu propio PDF/EPUB a la ficha. La lectura gratuita o el préstamo dependen de Open Library; el lector y los préstamos los gestiona Open Library/Internet Archive. Se guardan metadatos, no copias de libros externos.

Los libros de la versión anterior permanecen en IndexedDB. Después de iniciar sesión, **Importar libros locales** copia a la cuenta los libros que faltan, su ficha y su avance, sin eliminar los originales. No se transfieren automáticamente. Los dos libros de ejemplo son originales bajo CC0 y ahora se importan al servidor de la misma manera que cualquier libro.

## Ejecutar en Windows

Requiere Node.js 24, npm 11 y Docker Desktop con el motor Linux en marcha.

Primera ejecución, desde la carpeta del proyecto:

```powershell
npm.cmd install
# Solo si todavía no existe .env:
Copy-Item .env.example .env
npm.cmd run db:start
npm.cmd run db:migrate
npm.cmd run dev
```

Si PostgreSQL aún se está iniciando, espera a que aparezca healthy en `docker compose ps` y repite `npm.cmd run db:migrate`.

En las siguientes ejecuciones:

```powershell
npm.cmd run db:start
npm.cmd run dev
```

- Aplicación: http://127.0.0.1:5180
- Salud de la API: http://127.0.0.1:3001/api/health
- Detener web/API: Ctrl + C. Detener PostgreSQL conservando datos: `docker compose stop postgres`.
- `npm run dev` genera primero el paquete compartido y el cliente Prisma. `npm run dev:web` inicia solo la interfaz, pero necesita una API activa para las cuentas.

Crea tu cuenta desde la aplicación. Las contraseñas tienen entre 12 y 128 caracteres. Usa siempre el mismo host (127.0.0.1 o localhost): sus cookies y datos locales son independientes.

## Persistencia y límites

- Máximo 50 000 000 bytes por archivo y 1 000 000 000 bytes por usuario. Se validan en el servidor.
- PDF sin contraseña/cifrado; EPUB 2 y 3 adaptable sin DRM, maquetación fija o multimedia. El servidor inspecciona contenido, ZIP y XML, sin confiar en la extensión ni en el navegador.
- Un EPUB admite como máximo 200 MB descomprimidos y 2000 entradas. Sus scripts y recursos de red quedan bloqueados en el lector.
- SHA-256 deduplica por propietario. Reintentar un archivo confirmado no duplica su ficha ni su consumo. Otros usuarios pueden importar el mismo archivo de forma independiente.
- La cuota y la creación/eliminación se serializan mediante un bloqueo de la fila del propietario en una transacción PostgreSQL.
- Las cargas se escriben en storage/tmp, con límites de tamaño, tiempo y concurrencia. Solo se incorporan al catálogo después de validar el contenido. Ante una interrupción se vuelve a subir el archivo completo.
- Se limpian temporales y archivos huérfanos al arrancar y cada hora: con la API activa se eliminan antes de 24 horas; si estaba detenida, se revisan en el siguiente arranque.
- Al eliminar se libera la cuota, se elimina la ficha y su progreso, y se borra el archivo. Si el borrado físico falla, la limpieza posterior lo recoge.

PostgreSQL conserva los datos en el volumen biblioteca_data. Conserva también **storage/**: una copia de seguridad completa necesita tanto la base de datos como los archivos. No uses `docker compose down -v` si quieres conservar la biblioteca.

## Copias de seguridad y restauración

Las copias se guardan en **backups/** (excluida de Git) como una carpeta fechada con el volcado de PostgreSQL, el archivo ZIP de `storage/books` y un manifiesto SHA-256. No incluyen cargas temporales. Guarda una copia adicional fuera del equipo para protegerte ante una falla del disco.

Para crear una copia consistente, detén la API con Ctrl + C y ejecuta:

```powershell
npm.cmd run db:backup
```

PostgreSQL debe seguir activo. El comando falla si la API aún escucha en el puerto 3001, si Docker o PostgreSQL no están disponibles o si no puede comprobar el volcado. Puedes volver a iniciar la API con `npm.cmd run dev`.

Para restaurar, detén la API y confirma primero la carpeta de respaldo que quieres usar. El comando valida el manifiesto, las huellas SHA-256 y el contenido del ZIP; crea automáticamente una copia de seguridad del estado actual y pide escribir `RESTAURAR` antes de reemplazar la base de datos y los libros:

```powershell
npm.cmd run db:restore -- -BackupPath "backups\AAAAMMDD-HHMMSS-id" -ConfirmRestore
```

Sustituye `AAAAMMDD-HHMMSS-id` por el nombre exacto de la carpeta creada por `db:backup`. Después, inicia la aplicación con `npm.cmd run dev`. Conserva las copias en `backups/`; el respaldo automático anterior a la restauración permite volver al estado que había en el equipo.

## Sesiones y permisos

Las contraseñas se derivan con scrypt y sal aleatoria. Las sesiones duran siete días, usan tokens aleatorios y almacenan únicamente su SHA-256 en PostgreSQL. La cookie es HttpOnly, SameSite=Strict y Secure en producción. Cerrar sesión revoca el token del servidor.

Cada operación comprueba el propietario, incluyendo descarga, edición, eliminación y progreso. Las escrituras exigen una cabecera de la aplicación y verifican el origen cuando está presente; no se habilita CORS. Un cambio de cuenta en otra pestaña invalida las peticiones de la vista anterior. Hay límites de intentos de acceso y de cargas.

La propuesta inicial mencionaba JWT; esta entrega usa sesiones revocables en PostgreSQL para permitir cierre de sesión inmediato. No se guardan credenciales ni tokens de sesión en localStorage.

## Comprobaciones

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run db:validate
npm.cmd run test:integration
```

Las pruebas de integración requieren PostgreSQL y una cuenta de base de datos con permiso para crear bases temporales (la cuenta local de Compose lo tiene). Crean una base con nombre aleatorio y una carpeta aislada en .tmp; ambas se eliminan al terminar. Cubren cuentas, revocación, separación entre usuarios, archivos inválidos, cargas concurrentes, cuota, interrupciones, limpieza y persistencia después de reiniciar la API. `npm test` ejecuta las pruebas sin servidor y omite explícitamente las de integración. CI ejecuta ambas suites con PostgreSQL.

## Estructura

```text
apps/web/          React, lectores, acceso y cliente de la API
apps/api/          NestJS, sesiones, almacenamiento y migraciones Prisma
packages/domain/  Tipos, límites y validación de libros compartida
tests/            Pruebas locales y de integración HTTP/PostgreSQL
scripts/          Ejecutor de pruebas con base temporal
docs/             Alcance y decisiones
storage/          Archivos privados y temporales; excluido de Git
```

## Configuración y siguientes entregas

.env.example documenta DATABASE_URL, STORAGE_PATH, APP_ORIGINS y PORT. Las rutas relativas de almacenamiento se resuelven desde la raíz del proyecto. Las credenciales de Compose son exclusivamente para desarrollo local. La API y PostgreSQL escuchan en loopback.

Esta entrega funciona en tu equipo; todavía no está publicada en Internet. Un despliegue necesita HTTPS, el frontend y /api bajo el mismo origen, NODE_ENV=production, APP_ORIGINS ajustado y almacenamiento persistente. Los límites de frecuencia y concurrencia son por proceso; para varias instancias deberán compartirse.

Pendientes: recuperación de contraseña y verificación de correo, portadas, marcadores, verificación práctica de la restauración y despliegue. La resolución de conflictos de lectura sigue siendo explícita; no se elige automáticamente la página más alta. No hay descarga para lectura offline.

Referencias técnicas: [Prisma 7 y adaptadores](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7), [archivos en NestJS](https://docs.nestjs.com/techniques/file-upload), [cookies en Express](https://expressjs.com/en/advanced/best-practice-security/), [PDF.js](https://mozilla.github.io/pdf.js/examples/) y [EPUB.js](https://github.com/futurepress/epub.js).
