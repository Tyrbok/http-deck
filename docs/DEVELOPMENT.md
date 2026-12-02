# Desarrollo

## Requisitos

- Orca Desktop `1.4.274` o posterior.
- El comando `orca` disponible en la terminal.
- `make`.

Orca transpila TypeScript. Para cargar el plugin no hace falta ejecutar npm ni compilarlo: el runtime QuickJS/WASM se incluye en `vendor/`. El kit de pruebas usa el Node disponible o el incluido en Orca.

### Actualizar el runtime incluido

Solo si cambias `src/http/handler-thread.ts`, su contrato o las versiones fijadas del motor, necesitas Node 20+ y npm:

```sh
npm run vendor:setup
npm run vendor:quickjs
make check
```

El setup usa el lockfile para instalar solo bajo `.orca/quickjs-packaging`, con caché local, scripts npm desactivados y sin enlaces `.bin`. No uses `npm install`/`npm ci` en la raíz: Orca inspecciona el contenido, también los enlaces en carpetas de herramientas. El empaquetador esbuild genera `vendor/quickjs-worker.cjs`, copia `quickjs.wasm` y conserva las licencias MIT del motor/bindings. Se versionan esos artefactos y `package-lock.json`, nunca `node_modules/`. Son dependencias de empaquetado, no un framework ni un build del editor. Las versiones de QuickJS y del empaquetador están fijadas; revisa las actualizaciones y vuelve a ejecutar las pruebas de aislamiento. El proyecto upstream de los bindings advierte que no ha sido auditado: el aislamiento no elimina la necesidad de revisar dependencias.

## Flujo local

Desde la raíz del repositorio:

```sh
make dev/install
make dev/editor
```

`make dev/install` valida el proyecto y registra esta carpeta de desarrollo en Orca; no crea un paquete ni publica el plugin. Si Orca solicita aprobación, revisa el acceso solicitado y apruébalo manualmente. El instalador no concede permisos por su cuenta.

`make dev/editor` abre `examples/requests.http`. Para abrir otro archivo:

```sh
make dev/editor FILE=path/to/requests.http
```

El watcher muestra logs y recarga al guardar:

```sh
make dev/watch
```

Abre `make dev/editor` desde otra terminal. `Ctrl+C` detiene el watcher y descarga la carpeta si ese watcher fue quien la cargó; si ya estaba registrada, la deja cargada. Para administrar la carga:

```sh
make dev/logs
make dev/unload
```

`make dev/editor-shot` captura el editor sin ejecutar peticiones. Los targets disponibles se muestran con `make`. Se puede cambiar la ruta del ejecutable con `ORCA='/path/to/orca'`.

## Validación

```sh
make check
```

Valida el manifiesto, ejecuta las pruebas del parser, transporte HTTP, worker, controlador del editor e instalador, y comprueba estáticamente el editor. Las pruebas HTTP usan fixtures en `127.0.0.1`; las pruebas del instalador usan una CLI simulada. No hacen peticiones a servicios públicos, no leen las demos modificables ni privados reales y no conceden permisos en Orca.

`make check` ejecuta código localmente fuera del sandbox de Orca. No comprueba aprobación, instalación, recarga ni aspecto visual en una ventana real. Tampoco incluye una comprobación semántica con `tsc`.

## Estructura

- `orca-plugin.json`: manifiesto, permisos y editor personalizado.
- `editor/`: interfaz HTTP Client y controlador de documento/ejecución.
- `src/http/`: parser, variables, entornos y transporte HTTP.
- `src/http/handlers.ts` / `handler-thread.ts`: supervisor cancelable y runtime invitado QuickJS/WASM, separados del transporte.
- `vendor/`: motor empaquetado, WASM y licencias; no necesita npm al cargar.
- `src/worker.ts`: ejecución explícita y almacenamiento del plugin.
- `src/project-environments.ts`: descubrimiento acotado de configuraciones.
- `src/http/file-location.ts`: directiva temporal de ubicación, solo para búsqueda ascendente de entornos; nunca identidad persistente.
- `editor/environment-details.ts`: modelo de diagnóstico sin valores para el botón de estado y su modal.
- `src/environment-preference.ts` / `editor/environment-preference.ts`: preferencia de entorno por workspace/raíz, cola de escrituras y sincronización entre vistas.
- `scripts/`: instalador de desarrollo y sus pruebas.
- `examples/`: peticiones y JSON ficticios para la demo.
- `docs/USER-GUIDE.md`: comportamiento y opciones para usuarios.

## Consideraciones

El manifiesto declara `trusted-worker`: el worker ejecuta Node con el acceso del usuario a la máquina; no es un sandbox. Orca solicita aprobación para el perfil y para las capacidades declaradas. Revisa el manifiesto y los cambios antes de aprobarlos. Las peticiones HTTP se envían únicamente al pulsar Run; no pruebes credenciales reales ni ejecutes automáticamente las peticiones de ejemplo.

Las comprobaciones locales no sustituyen la verificación manual en Orca.

Para estado persistente propio del plugin, la API pública prevista por Orca es `orca.storage` (`storage:own`), no archivos arbitrarios del repositorio. `.orca/` se utiliza aquí para tipos, herramientas, caché, logs de checks y fixtures ficticios; debe estar en `.gitignore` y no es un almacén de credenciales. Orca documenta `storage:own`, pero no publica cuotas ni garantiza cifrado para esos valores; el plugin fija topes propios y conserva la respuesta inmediata si el almacenamiento rechaza una captura.

La selección del entorno persiste por workspace/raíz verificados y guarda solo el identificador de la opción. Los globals siguen siendo de sesión y no se escriben. Por separado, tras un Run manual con respuesta HTTP, History guarda la petición resuelta disponible y la respuesta; está expresamente autorizado para este proyecto y puede contener secretos o datos personales. Usa `@no-log` antes de Run para excluir esa ejecución. Los registros usan IDs opacos y la raíz verificada, nunca una ruta, identidad de documento o directiva `@http-file`. Se limitan a 50 ejecuciones/workspace, 768 KiB/entrada, 8 MiB/workspace, 24 MiB global, 32 workspaces, 1.000 entradas y un índice de 256 KiB; expiran a los 30 días. El historial no se reasocia a tarjetas y Clear History solo afecta al workspace activo.
