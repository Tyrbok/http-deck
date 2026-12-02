# HTTP Deck

Cliente HTTP para Orca: ejecuta peticiones definidas en archivos `.http` y permite consultar sus respuestas en el editor **HTTP Client**.

HTTP Client es un visor de solo lectura; edita el archivo desde **Source**. Abrir, guardar o cambiar de vista nunca envía una petición: cada envío requiere pulsar **Run**.

> **Candidato de publicación:** `0.6.1`. La publicación en el Marketplace está pendiente de aprobación.

## Capturas

La ficha del Marketplace usará una captura de **Tests & Console** una vez revisada en una instalación limpia con datos ficticios.

## Funciones

- Una tarjeta por petición, con su propio botón **Run**.
- Respuesta con estado, duración, cabeceras y cuerpo, sin interpretar HTML ejecutable.
- Variables de archivo y entornos públicos/privados descubiertos en el workspace local.
- Selección de entorno compartida y recordada por workspace, sin necesitar una ruta por archivo.
- Scripts inline previos acotados con `request.variables.get/set` y `request.environment.get`, ejecutados solo al pulsar **Run**.
- Handlers JavaScript inline para extraer texto de respuestas JSON con `client.global.set`, usando QuickJS/WASM aislado.
- Tests síncronos de handlers y salida de texto explícita en la pestaña **Tests & Console**.
- Cancelación y redirecciones manuales, sin reenviar credenciales automáticamente.
- Variables de sesión compartidas entre archivos del mismo workspace, sin escribir JSON de entorno.
- Último resultado por tarjeta conservado en memoria, sin requerir una directiva de identidad.
- Historial **History** por workspace/raíz para Runs manuales con respuesta HTTP; los Runs con pre-script y `@no-log` no se guardan.
- Vista **Source** conservada para editar el archivo.

## Probar desde el código fuente

Requisitos: Orca Desktop `1.4.274` o posterior, `orca` en el PATH y `make`.

Desde la raíz del repositorio:

```sh
make dev/install
make dev/editor
```

Esto registra la carpeta de desarrollo en Orca; no instala una versión publicada ni crea un paquete. Orca puede solicitar aprobación explícita antes de cargar el plugin.

El ejemplo se encuentra en [`examples/requests.http`](examples/requests.http). Para abrirlo directamente:

```sh
make dev/editor FILE=examples/requests.http
```

Para probar los scripts previos, abre [`examples/pre-request-scripts.http`](examples/pre-request-scripts.http):

```sh
make dev/editor FILE=examples/pre-request-scripts.http
```

Selecciona **demo** para usar el entorno público de demostración; las variables declaradas en el archivo tienen prioridad, así que quítalas si quieres probar los valores del entorno. También puedes seleccionar **No environment**. Ejecuta primero la tarjeta “Prepare a request…” y después “A new request…”: la segunda comprueba que las variables de la primera no persisten. Ambas peticiones solo se envían al pulsar **Run**.

El ejemplo usa httpbin.org y Random Number API, servicios públicos de terceros. Las primeras seis peticiones son autocontenidas con variables ficticias; las dos últimas guardan un número aleatorio en una variable de sesión y hacen eco de su valor. Si quitas las declaraciones del archivo, el entorno público `demo` usa los valores ficticios de `examples/http-client.env.json`. No se contacta con esos servicios al abrir el archivo o cambiar de entorno: cada envío requiere **Run**. No añadas secretos.

## Uso

1. Abre un archivo `.http` en **HTTP Client**.
2. Si usa variables de entorno, elige un entorno disponible. Sin directiva se descubren los JSON de la raíz; con la directiva temporal `# @http-file examples/requests.http`, se busca desde la carpeta declarada hasta la raíz. El icono junto al selector abre los detalles de búsqueda y archivos usados. Consulta la [guía de uso](docs/USER-GUIDE.md).
3. Pulsa **Run** en la tarjeta que quieras ejecutar y consulta **Response**. Cambiar de tarjeta recupera su último resultado disponible sin volver a enviar la petición.
4. Abre **History** para consultar ejecuciones anteriores sin reenviar HTTP. **Clear History** elimina, tras confirmación, solo el historial persistente del workspace activo.
5. Para modificar la petición, cambia a **Source**.

## Seguridad y datos

HTTP Deck usa el perfil `trusted-worker`: ejecuta código Node con el acceso de tu usuario a la máquina; **no es un sandbox**. Revisa y aprueba los permisos en Orca solo si confías en el código. El manifiesto declara `workspace:read` y `storage:own`. El worker lee únicamente los JSON de entorno admitidos dentro de la raíz del workspace local activo. Las peticiones se ejecutan en el host del worker y solo después de pulsar **Run**.

Las respuestas más recientes por tarjeta se conservan en memoria; **History** es distinto y persiste la petición, la respuesta y, si existe, los tests y logs string del handler después de un **Run** explícito, separadas por workspace y raíz local verificados. No se guardan Runs con pre-script, errores ni cancelaciones. Las entradas no se relacionan con un `.http` ni se restauran en sus tarjetas; caducan a los 30 días y tienen topes de almacenamiento. La API pública de Orca no publica cuotas ni garantiza cifrado para `orca.storage`.

La captura puede incluir tokens, cookies, secretos en URL/cabeceras/cuerpos, tests/logs sensibles o datos personales. Usa `# @no-log` o `// @no-log` antes de la petición y antes de pulsar **Run** para excluir esa ejecución; no es retroactivo ni borra entradas anteriores. Un Run excluido sigue mostrando su respuesta y salida del handler en la tarjeta durante la sesión. Los globals siguen siendo solo de sesión y nunca se guardan como valores separados. Más detalles en la [guía de uso](docs/USER-GUIDE.md).

## Compatibilidad

HTTP Deck requiere Orca Desktop `1.4.274` o posterior. Admite peticiones HTTP/HTTPS de texto y un subconjunto documentado del formato `.http`, incluidos pre-scripts inline con API limitada y handlers posteriores con `response.body`, `response.status` y `client.global.set`. No admite scripts externos, imports ni la API completa de otros clientes. Los workspaces remotos no están soportados para el descubrimiento de entornos.

Consulta la [guía de uso](docs/USER-GUIDE.md) para el comportamiento, los límites y las variables, o la [guía de desarrollo](docs/DEVELOPMENT.md) para pruebas y trabajo local.

## Soporte

Usa [GitHub Issues](https://github.com/Tyrbok/http-deck/issues) para preguntas y reportes.
