# Development

## Requirements

- Orca Desktop `1.4.274` or later.
- `orca` on your `PATH`.
- `make`.

Orca transpiles TypeScript. A distributed checkout already includes the QuickJS/WASM runtime in `vendor/`, so it does not need npm or a build. The test kit uses the available Node runtime or the one bundled with Orca.

### Build the runtime for development

If your source checkout does not include `vendor/quickjs.wasm`, build the runtime before running `make check` or loading the plugin. Rebuild it when the handler thread, its bundled modules, or the pinned dependencies change. This step requires Node 20+ and npm:

```sh
npm run vendor:setup
npm run vendor:quickjs
make check
```

Setup installs from the lockfile only under `.orca/quickjs-packaging`, with a local cache, npm scripts disabled, and no `.bin` symlinks. Do not run `npm install` or `npm ci` at the repository root: Orca inspects the folder contents, including symlinks in tool directories. `make check` and plugin activation never install npm dependencies.

The packager generates `vendor/quickjs-worker.cjs`, copies `quickjs.wasm`, and preserves the engine and bindings’ MIT notices. Keep `package-lock.json` with the source and include the generated files in the distribution only. Never commit `node_modules/`. Review pinned dependency updates and rerun the isolation tests. The upstream bindings project notes that it has not been audited. Isolation does not replace dependency review.

Enforced by: repository check · keep installed `node_modules/` out of Git (private source checkout).

## Local workflow

From the repository root:

```sh
make dev/install
make dev/editor
```

`make dev/install` validates the project and registers this development folder in Orca. It does not create a package or publish the plugin. If Orca asks for approval, review the requested access and approve it manually. The installer does not grant permissions on its own.

`make dev/editor` opens `examples/requests.http`. To open a different file:

```sh
make dev/editor FILE=path/to/requests.http
```

Use the watcher to stream logs and reload on save:

```sh
make dev/watch
```

Run `make dev/editor` from another terminal. `Ctrl+C` stops the watcher and unloads the folder only if that watcher loaded it. A folder that was already registered stays loaded. To view logs or unload the plugin:

```sh
make dev/logs
make dev/unload
```

`make dev/editor-shot` captures the editor without sending requests. Run `make` to list the available targets. Override the executable path with `ORCA='/path/to/orca'`.

## Validation

```sh
make check
```

This validates the manifest, tests the parser, HTTP transport, worker, editor controller, and installer, and runs editor static checks. HTTP tests use fixtures on `127.0.0.1`; installer tests use a mock CLI. Tests do not call public services, read editable demo files or real private files, or grant Orca permissions.

`make check` runs code locally outside Orca’s sandbox. It does not verify approval, installation, reload, or visual appearance in a real window. It does not include semantic type checking with `tsc`.

## Project layout

- `orca-plugin.json`: manifest, permissions, and custom editor.
- `editor/`: HTTP Client interface and document and run controller.
- `src/http/`: parser, variables, environments, and HTTP transport.
- `src/http/handlers.ts` and `src/http/handler-thread.ts`: cancellable supervisor and QuickJS/WASM guest runtime, separate from the transport.
- `vendor/`: bundled engine, WASM, and licenses; no npm required at load time.
- `src/worker.ts`: explicit request execution and plugin storage.
- `src/project-environments.ts`: bounded environment discovery.
- `src/http/file-location.ts`: temporary location directive for searching ancestor directories for environment files, not a persistent identity.
- `editor/environment-details.ts`: diagnostics model for the status button and dialog, without variable values.
- `src/environment-preference.ts` and `editor/environment-preference.ts`: workspace/root environment preference, write queue, and synchronization across views.
- `scripts/`: development installer and its tests.
- `examples/`: demo requests and JSON with fictional data.
- `docs/images/`: cover and screenshots shared by the README and marketplace listing.
- `docs/USER-GUIDE.md`: user-facing behavior and settings.

## Security and storage

The manifest declares `trusted-worker`: the worker runs Node with the user’s access to the machine. It is not a sandbox. Orca asks for approval of the profile and declared capabilities. Review the manifest and changes before approving. HTTP requests are sent only when you click **Run**. Do not test with real credentials or run example requests automatically.

Local checks do not replace manual verification in Orca.

Use Orca’s public `orca.storage` API (`storage:own`) for plugin-owned persistent state, not arbitrary repository files. This project uses `.orca/` for types, tools, caches, check logs, and fictional fixtures. Keep it ignored by Git and do not store credentials there. Orca documents `storage:own`, but does not publish quotas or guarantee encryption. The plugin enforces its own limits and keeps the immediate response available if storage rejects a capture.

Enforced by: repository check · keep `.orca/` out of Git (private source checkout).

The environment preference stores only the option ID for the verified workspace and root. Globals stay in the worker session and are not written to storage.

Separately, **History** can save the captured request, HTTP response, and handler output following an eligible manual **Run**. Captures can contain secrets or personal data. Add `@no-log` before running a request to exclude it. Entries use opaque IDs and are scoped by the verified workspace and root, not by an absolute path, document identity, or `@http-file` directive. Limits are 50 entries per workspace, 768 KiB per entry, 8 MiB per workspace, 24 MiB overall, 32 workspaces, 1,000 entries, and a 256 KiB index. Entries expire after 30 days. History is not restored to cards, and **Clear History** affects only the active workspace.
