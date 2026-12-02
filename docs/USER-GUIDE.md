# Guía de uso

HTTP Deck ofrece **HTTP Client**, para revisar y ejecutar peticiones, y **Source**, para editar el `.http`. Abrir, editar, guardar, seleccionar tarjetas, restaurar resultados o recargar entornos no envía peticiones ni ejecuta scripts.

## Peticiones y respuestas

Separa peticiones con `###` y pulsa **Run** en la tarjeta deseada. Solo se ejecuta una petición por editor; cambiar de selección, entorno, documento o cerrar la vista cancela o invalida el trabajo anterior.

Cada tarjeta conserva su último resultado en memoria. Un clic fuera de Run, Intro o Espacio lo recupera sin repetir HTTP. Verde indica 2xx, ámbar 3xx y rojo otros estados o errores. Las redirecciones no se siguen automáticamente.

**Request** muestra la petición resuelta capturada al ejecutar, como texto literal. No incluye cabeceras añadidas por el transporte, no se reconstruye con variables nuevas y puede contener credenciales. **Copy** copia solo el cuerpo recibido; **Wrap lines** cambia su presentación.

## Historial persistente

Abre **History** para consultar peticiones ejecutadas anteriormente. Solo se añade una entrada después de un **Run** explícito que recibe una respuesta HTTP y supera la comprobación del workspace. Se conservan respuestas HTTP 2xx, 3xx, 4xx y 5xx, incluidas las que el transporte marcó como truncadas. No se guardan Runs que usan un pre-script, validaciones fallidas, errores de red sin respuesta, cancelaciones ni timeouts. Un fallo al guardar no cambia la respuesta que ya aparece en la tarjeta ni vuelve a enviar la petición.

Cada ejecución obtiene un ID nuevo, aunque método, URL y contenido se repitan. La lista muestra solo fecha, método, estado y truncamiento; al seleccionar una entrada se carga su captura. **Request** contiene método, URL/query resuelta, cabeceras configuradas por el usuario, cuerpo y, cuando existe, el nombre del entorno. La respuesta conserva estado, duración, cabeceras, cuerpo disponible y marca de truncamiento. Si el handler produce salida, el detalle también contiene sus resultados de tests (incluidos los fallidos o pendientes) y líneas de consola. Todo se muestra como texto literal; consultar History no envía HTTP, no ejecuta handlers y no modifica el `.http`. El código de los handlers nunca se guarda ni se vuelve a ejecutar al consultar.

El historial es **común a los editores del mismo workspace y raíz local verificados**, pero está aislado de otros workspaces y worktrees. No se asocia a un archivo: mover, renombrar, editar o borrar bloques no reasigna ni elimina entradas. No se reconstruyen respuestas por tarjeta desde History. Las respuestas de tarjeta siguen siendo independientes y temporales en la sesión del editor.

El historial caduca a los **30 días desde la ejecución** y tiene un máximo de **50 entradas por workspace**, además de topes de bytes, entradas y workspaces. No se recortan silenciosamente capturas que no quepan; el resultado inmediato permanece disponible y se muestra un aviso. Si no cabe añadir la salida del handler, la captura HTTP puede seguir en History sin esos tests/logs y se muestra un aviso. **Clear History** pide confirmación y elimina solo el historial persistente del workspace activo; no afecta a otros workspaces, la preferencia de entorno, los globals ni las respuestas de las tarjetas.

### Privacidad

History guarda la captura que HTTP Deck conoce, incluidos los tests y logs del handler cuando los hay. Puede contener tokens, cookies, secretos en URL, cabeceras o cuerpo, texto sensible y datos personales. Se almacena en `orca.storage`; Orca no documenta que ese almacenamiento esté cifrado. El usuario autorizó explícitamente esta captura local para HTTP Deck. Usa `# @no-log` o `// @no-log` como comentario inicial del bloque **antes de ejecutar** para excluir la ejecución completa de esa petición, incluidos tests/logs, del History persistente. La anotación no es retroactiva ni borra entradas previas; un Run excluido conserva su respuesta y salida de handler solo durante la sesión.

Los datos ya guardados por versiones anteriores en el almacén legado de respuestas no se borran por editar un archivo; mantienen su política previa de caducidad de 30 días.

## Variables y entornos

El worker descubre `http-client.env.json` y `http-client.private.env.json` dentro del workspace local activo. Sin directiva, busca únicamente en la raíz. Como solución **temporal y opcional**, puedes declarar dónde está el `.http`, con una ruta relativa a esa raíz:

```http
# @http-file examples/requests.http

### Request
GET https://example.com
```

También admite `// @http-file examples/requests.http`. Debe aparecer una sola vez en el preámbulo, antes de la primera petición o `###`. La ruta es literal, usa `/`, termina en `.http` y su carpeta debe existir. No admite rutas absolutas, `..` ni variables `{{…}}`. Una directiva inválida o una ubicación inaccesible produce error; no se sustituye silenciosamente por la raíz.

Con la directiva, busca los dos JSON en la carpeta declarada y después en cada padre hasta la raíz, sin salir del proyecto ni explorar carpetas hermanas. Para cada entorno toma la definición pública y privada más cercana; pueden proceder de carpetas distintas y el privado tiene prioridad. No combina recursivamente todas las definiciones públicas. Nunca lee el `.http` del disco para verificar su identidad.

- Elige un entorno en **Environment**. La elección es **común a todos los `.http` del workspace**, tengan o no directiva. **No environment** elimina esa preferencia común y permite usar valores del archivo o variables de sesión.
- **Reload** relee los JSON sin enviar peticiones, ejecutar scripts ni borrar las variables de sesión.
- La precedencia de sustitución es: Run (solo con pre-script) > archivo (`@name = value`) > privado > público > globals de respuesta.
- Las declaraciones del archivo van en el preámbulo. Los JSON de entorno admiten valores de texto, número y booleano.
- `{{name}}` sustituye valores en URL, cabeceras y cuerpo. Los espacios en la URL resuelta se codifican automáticamente como `%20`, sin duplicar escapes existentes: `@message = Hello from HTTP Deck` funciona sin comillas. Los valores de cabeceras y cuerpo no se codifican; tampoco se escapa JSON automáticamente. Los delimitadores de URL (`?`, `&`, `=`, `#`) conservan su significado; si forman parte de un valor, debes codificarlos. Referencias ausentes, ciclos, protocolos inválidos o saltos de línea en URL/cabeceras impiden enviar.
- Los valores de entorno solo viven en memoria; no se registran ni se guardan en el almacenamiento del plugin.

La elección se guarda en `orca.storage` por workspace y raíz verificados, separada de otros proyectos y worktrees. Se restaura al abrir o recrear el editor, también después de reiniciar el worker/Orca, y se sincroniza con otras vistas abiertas. Solo se guarda el identificador del entorno: nunca sus variables, credenciales, respuestas o scripts. No requiere conocer la ruta del `.http` ni crea archivos de preferencias en el repositorio.

Cada documento sigue descubriendo los JSON según sus propias reglas de ubicación. Si el entorno común no aparece entre sus opciones, el selector muestra **Unavailable**, el botón de diagnóstico muestra un aviso y **Run** queda bloqueado. No se elige otro automáticamente ni se borra la preferencia común: puedes cambiarla explícitamente o elegir **No environment**. Los entornos homónimos de distintas carpetas usan sus definiciones más cercanas; compartir la elección no comparte ni mezcla los valores de otros archivos.

Antes de Run se vuelve a leer la preferencia. Si ha cambiado sin que la vista recibiera la notificación, se actualiza y se pide revisar y pulsar Run de nuevo, sin enviar con una selección antigua. Un fallo al leer o guardar se indica sin exponer errores privados; usa **Reload** para reintentar/restaurar la elección confirmada.

El botón de estado junto a **Environment** abre **Environment setup**. El aviso indica que no se encontraron JSON, hubo un error o el entorno común no está disponible para esa vista. El icono de OK indica que hay archivos cargados y no hay otros problemas, aunque sus objetos estén vacíos y no definan entornos. La modal muestra la directiva (o su ausencia), la raíz verificada, las carpetas consultadas y los JSON encontrados. Al seleccionar un entorno identifica qué archivos aportan sus definiciones; **No environment** no utiliza valores de esos JSON. Incluye las reglas de búsqueda, sin mostrar variables ni credenciales. Se cierra con **Close**, Escape o un clic en el fondo.

El tooltip de **Environment** o **Reload** también muestra la raíz y el estado. Los workspaces remotos no están soportados para este descubrimiento.

La directiva es una ubicación declarada, **no una identidad fiable proporcionada por Orca**. Debes actualizarla si mueves el archivo. No activa persistencia de respuestas ni una preferencia distinta por archivo: la elección de entorno pertenece al workspace.

## Scripts inline previos

Un bloque `< {% ... %}` antes de la línea HTTP puede preparar una petición:

```http
< {%
  const message = request.environment.get("message");
  request.variables.set("message", message ?? "no-environment-selected");
%}
POST https://httpbin.org/post
Content-Type: application/json

{"message":"{{message}}"}
```

Solo **Run** ejecuta el bloque, una vez y antes de un único envío. Abrir, editar, guardar, recargar o seleccionar tarjetas no ejecuta scripts ni HTTP. Se admite como máximo un bloque, después de los comentarios iniciales y antes de la petición; bloques incompletos, duplicados, mal ubicados o introducidos mediante variables invalidan el Run.

`request.variables.get(name)` y `.set(name, value)` acceden únicamente a variables locales de ese Run: `get` devuelve `null` si aún no se asignó el nombre. `request.environment.get(name)` lee el entorno seleccionado, con prioridad privado sobre público, y devuelve `null` si falta el valor o no hay entorno. Esta API no permite leer valores de archivo o globals, enumerar el entorno ni cambiar directamente URL, cabeceras o cuerpo. Las asignaciones son cadenas literales y se sustituyen como `{{name}}` en la petición; no se expanden dentro del código.

El método y el origen (esquema, host y puerto) deben resolverse antes de ejecutar el script, y el script no puede cambiarlos. La petición efectiva vuelve a validarse en el worker antes del envío. Los Runs con pre-script y la salida de su handler posterior permanecen solo en memoria y no se guardan en **History**. La captura **Request** refleja lo enviado; si cambian el entorno u otras entradas, se marca obsoleta sin reconstruirla ni volver a ejecutar el script.

Para probarlo con datos ficticios y dos Runs aislados, abre [`examples/pre-request-scripts.http`](../examples/pre-request-scripts.http). Solo contacta httpbin.org cuando pulses **Run**.

## Variables de sesión entre archivos

Después de recibir una respuesta JSON completa, puedes guardar texto mediante un handler:

```http
### Configuration
GET https://example.com/config.json

> {%
  client.global.set("releasesUrl", response.body.contentUrls.releases);
  client.global.set("playlistsUrl", response.body.contentUrls.playlists);
  client.global.set("videosUrl", response.body.contentUrls.videos);
%}
```

En el mismo archivo **o en otro `.http` del mismo workspace**:

```http
GET {{releasesUrl}}
```

Ejecuta primero la configuración y después la petición consumidora. Cada una requiere su propio **Run**. No hace falta añadir comentarios especiales ni escribir las variables en `http-client.env.json`.

Los globals pertenecen a la **sesión del worker y al workspace/raíz verificados**, no a un archivo ni a un entorno concreto. Se comparten con otras vistas del mismo workspace y sobreviven a editar Source, cambiar de archivo, elegir otro entorno, Reload o cerrar la vista que los creó. Otros workspaces o worktrees no reciben sus valores. Al reiniciar el worker se vacían; no se reconstruyen desde respuestas guardadas.

Esto sigue el modelo de sesión documentado por [JetBrains para `client.global`](https://www.jetbrains.com/help/idea/http-client-reference.html), sin prometer toda su API. Las notificaciones entre vistas contienen solo metadatos; cada editor verifica el ámbito antes de leer variables y vuelve a leerlas antes de Run para no enviar valores cacheados de una sesión anterior.

### API y errores

El bloque contiene JavaScript real ejecutado en **QuickJS/WASM**, con un runtime nuevo por ejecución. La API incluye `response.body` (JSON deserializado), `response.status` y `client.global.set(nombre, texto)`. También puedes registrar `client.test(nombre, callback)` síncronos; se ejecutan en orden después del handler. Dentro de cada test, `client.assert(condición, mensaje?)` marca el test como fallido si la condición es falsa. Un fallo de test se muestra aparte del resultado HTTP y no borra la respuesta.

`client.log("texto", ...)` y `console.log("texto", ...)` añaden líneas al panel **Tests & Console**. Por seguridad solo se aceptan argumentos string: no se vuelcan automáticamente objetos, cuerpos ni variables. `client.exit()` detiene el handler y deja los tests pendientes sin ejecutar. Los callbacks de test deben ser síncronos y no devolver valores; no se admiten promesas, timers ni otras tareas asíncronas.

No se exponen archivos, red, process/env, DOM, Orca, loaders o tareas asíncronas. Los handlers posteriores no exponen la API `request` ni `client.global.get/clear`; tampoco se admiten scripts externos o imports. El código de los bloques no se sustituye con `{{variables}}` ni se envía en el cuerpo HTTP.

Las asignaciones de un handler se publican juntas tras éxito de la ejecución del script. Propiedades ausentes, valores no textuales, APIs no admitidas, excepciones o límites impiden publicar las asignaciones de esa ejecución y conservan las anteriores. El fallo de un `client.assert` se refleja como resultado de test, no como fallo HTTP. La respuesta HTTP sigue disponible; los errores se muestran con mensajes fijos, sin reproducir excepciones o datos sensibles del invitado.

La pestaña **Tests & Console** muestra la salida asociada a la respuesta seleccionada. Cambiar de pestaña o seleccionar una respuesta anterior no vuelve a ejecutar el handler. La salida sigue disponible en memoria para esa respuesta y también se guarda en el detalle de History cuando el Run tiene un registro persistente; `@no-log` excluye toda la ejecución. History conserva el contenido durante 30 días y los logs pueden incluir datos sensibles, así que no registres credenciales ni tokens. El contenido se muestra como texto y no se envía a logs del host. La salida se limita a 100 tests, 100 líneas y 16 KiB combinados; una línea de log puede ocupar hasta 2 KiB. El panel indica si la salida se truncó.

El handler requiere JSON completo y válido, independientemente de Content-Type. También puede ejecutarse ante HTTP 3xx/4xx/5xx, pero no ante fallos de transporte ni respuestas truncadas. Cambiar variables marca como obsoletos los resultados afectados sin alterar sus capturas Request.

### Límites y datos

- Petición: 48 KiB; timeout HTTP: 20 s; respuesta: 96 KiB; cabeceras de respuesta: 24 KiB.
- Invitado: 8 MiB de heap, 256 KiB de pila, 250 ms de ejecución y deadline externo de 2 s; cuatro runtimes simultáneos por worker.
- Variables: 256 asignaciones por ejecución y 256 variables/48 KiB de JSON por workspace, nombres de hasta 128 caracteres y valores de texto de hasta 16 KiB. Se mantienen hasta 32 workspaces por sesión, purgando el actualizado menos recientemente al exceder el límite.
- Los valores derivados son datos literales: no pueden contener `{{` ni `}}` ni introducir directivas o saltos de línea en URL/cabeceras.
- Los globals, el Source y el código de los handlers no se escriben en JSON, `orca.storage`, `.orca/` o logs. Los tests y logs solo se guardan como parte del History autorizado; no se envían a agentes ni a logs del host.
- Las respuestas se muestran como texto UTF-8, nunca HTML ejecutable. `@no-log` excluye la ejecución del historial persistente, no de la respuesta y salida de handler disponibles temporalmente en la tarjeta.

## Ejemplos

[`examples/requests.http`](../examples/requests.http) contiene seis peticiones de eco y dos de variables: obtener un número de Random Number API, guardarlo como texto y enviarlo a httpbin.org. Los seis primeros son autocontenidos mediante variables de archivo ficticias; retira esas declaraciones si prefieres los valores de entorno. El archivo declara su ubicación en `examples/` para que se descubran los JSON de demostración de esa carpeta, asumiendo que el workspace sea la raíz de este repositorio.

[`examples/response-handler-tests.http`](../examples/response-handler-tests.http) es el ejemplo específico para probar manualmente `client.test`, `client.assert`, `client.log`, `console.log` y `client.exit`. Incluye un caso de éxito, un fallo de aserción intencional y uno que deja un test pendiente. Abre el archivo, ejecuta cada tarjeta explícitamente y revisa **Tests & Console**; abrirlo nunca envía peticiones.

[`examples/pre-request-scripts.http`](../examples/pre-request-scripts.http) demuestra `request.variables.get/set`, `request.environment.get`, la precedencia del entorno privado y el aislamiento entre Runs.

Son servicios públicos de terceros: solo se contactan al pulsar Run. Nunca envíes secretos reales. Los tests usan fixtures propios y no dependen de esos servicios ni de los JSON modificables de demostración.
