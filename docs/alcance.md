# Alcance y reglas de la biblioteca

Decisiones iniciales acordadas el 8 de diciembre de 2026. El nombre del producto es **Inkie**: combina *ink* (tinta) con la idea de una biblioteca conectada a la web. La interfaz usa «Inkie · Tinta en red» como marca.

Actualización del 10 de diciembre de 2026: se implementaron cuentas, sesiones revocables, almacenamiento privado en servidor y progreso remoto. La biblioteca local anterior se conserva como origen de una importación voluntaria.

Actualización del 11 de diciembre de 2026: se incorpora búsqueda de metadatos en Open Library, guardado de fichas sin consumir almacenamiento y BookReader integrado para los títulos que Open Library confirma como legibles o prestables. La disponibilidad es indicativa; préstamos e inicio de sesión dependen de Open Library. También se puede adjuntar un archivo propio compatible a una ficha guardada.

## Límites

- 50 MB por archivo y 1 GB por usuario, con unidades decimales: 50 000 000 y 1 000 000 000 bytes.
- La cuota contempla archivos y portadas. Los metadatos y el progreso no consumen la cuota de producto.
- La eliminación, previa confirmación, borra archivo, portada, progreso y marcadores y libera la cuota.
- El límite se aplica en el servidor por cuenta. Todavía no se suben portadas; los metadatos no consumen cuota.

## Compatibilidad

- PDF válido sin cifrado ni contraseña. Los escaneados se pueden representar; OCR queda fuera.
- EPUB 2 y 3 de texto adaptable, sin cifrado ni DRM. Las fuentes ofuscadas mediante encryption.xml tampoco se aceptan en esta primera implementación.
- Máximo EPUB expandido: 200 MB y 2000 entradas. Validación de tamaños declarados y reales y de rutas internas.
- Fuera del MVP: EPUB de maquetación fija, contenido interactivo, audio, vídeo, MOBI y AZW. El lector no ejecuta scripts de libros ni carga recursos remotos.

## Duplicados

SHA-256 del archivo dentro de la biblioteca del propietario. El mismo contenido, aunque cambie de nombre, abre la ficha existente y no consume espacio adicional. Distintos contenidos con el mismo título se permiten. No hay deduplicación entre usuarios.

## Importación y recuperación

La API recibe un único archivo temporal, con límite de dos cargas por usuario y cuatro por proceso, y 120 segundos por carga. Valida extensión, contenido y estructura antes de publicar la ficha. El cliente no puede fijar el propietario, hash, tamaño ni clave del archivo.

La cuota se comprueba bajo un bloqueo de la fila del propietario; la creación y el contador de bytes se confirman en una transacción. Los temporales aún no consumen cuota definitiva, pero su uso está acotado por los límites de carga. Una huella única por propietario evita duplicados incluso ante cargas simultáneas o reintentos tras perder la respuesta.

La limpieza se ejecuta al arrancar y cada hora, con umbral de 23 horas para temporales y archivos huérfanos. Mientras la API está activa, no permanecen más de 24 horas. Si está detenida, se limpian al volver a iniciarla. La biblioteca local anterior se conserva intacta y puede copiarse voluntariamente desde la interfaz.

## Progreso

PDF: página entera desde 1. EPUB: ubicación CFI. El porcentaje es opcional y no será la fuente de verdad.

El lector guarda cada navegación en el servidor, conserva el último cambio pendiente en localStorage con una clave por cuenta/libro y reintenta cada 10 segundos al fallar, mientras permanece abierto. También intenta guardar al abandonar la página. Solo indica «Guardado en tu cuenta» tras la confirmación del servidor. Una escritura repetida con la misma posición y versión previa se reconoce como reintento cuando corresponde al último cambio.

## Sincronización inicial

Una sesión activa de lectura por libro como uso esperado. Al abrir se recupera el último progreso confirmado por el servidor. Cada escritura presenta la versión leída; una versión antigua devuelve un conflicto y ofrece una elección explícita. Nunca se escoge automáticamente la página más alta. La resolución automática de lecturas simultáneas queda fuera.

La API ya conserva el progreso por cuenta y devuelve HTTP 409 ante una versión antigua con una posición diferente. La interfaz ofrece conservar la posición actual o recuperar la guardada. El acceso desde otros equipos requiere un despliegue; el entorno de desarrollo escucha únicamente en loopback.

## Entregas

1. Base local y prueba real de PDF/EPUB: importación, biblioteca, lectura, avance, límites y pruebas.
2. Cuentas y recorrido completo en servidor: autenticación, PostgreSQL, archivos privados, permisos, cuotas e idempotencia.
3. Progreso remoto, cola de reintentos, conflictos entre dispositivos y limpieza de temporales.
4. Pulido del MVP: pruebas con una colección variada, accesibilidad, portadas, rendimiento y despliegue.
5. Ampliaciones: marcadores, colecciones, metadatos externos, estadísticas y anotaciones.

## Criterios del hito de cuentas y servidor

- Dos usuarios no pueden ver ni descargar los libros del otro.
- Se aplica la cuota incluso con cargas simultáneas.
- Un archivo inválido o una carga incompleta no deja una ficha utilizable ni consume cuota de forma permanente.
- Repetir una solicitud no duplica el libro.
- El avance se puede recuperar desde otro navegador después de confirmarlo el servidor.
- Un avance antiguo no sobrescribe otro sin una elección explícita del lector.

## Autenticación de esta entrega

Sesiones revocables en PostgreSQL, cookie HttpOnly y SameSite=Strict (Secure en producción), caducidad de siete días y contraseñas scrypt con sal aleatoria. Se eligieron sesiones en lugar del JWT inicialmente propuesto para revocar el acceso inmediatamente al cerrar sesión. Recuperación de contraseña y verificación del correo quedan pendientes.
