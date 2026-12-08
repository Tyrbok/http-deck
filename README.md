# HTTP Deck

HTTP Deck is an HTTP client for Orca. Run requests from `.http` files and inspect the results without leaving the editor.

![HTTP Deck beside a simplified HTTP request and response preview.](docs/images/http-deck-cover.png)

**HTTP Client** is read-only. Switch to **Source** to edit the file. Opening, saving, or switching views never sends a request: you must click **Run**.

Requires Orca Desktop `1.4.274` or later.

## Screenshots

### Request

![The Request tab shows a POST with headers and a JSON body, with variable values hidden.](docs/images/request.png)

### Tests & Console

![The Tests & Console tab shows a passing test and a demo message in the console.](docs/images/tests-and-console.png)

## Features

- A separate card and **Run** button for each request.
- Response status, duration, headers, and body. HTML is displayed as text, not executed.
- File variables and public or private environments discovered in the local workspace. The environment selection is shared and remembered per workspace.
- Limited inline pre-request scripts with `request.variables.get/set` and `request.environment.get`.
- Inline JavaScript response handlers in isolated QuickJS/WASM, with workspace session variables via `client.global.set` and synchronous tests and text logs in **Tests & Console**.
- Cancellation and manual redirects, without automatically forwarding credentials.
- The latest result per card in memory, separate from persistent workspace **History**.

## Try it from source

You need Orca Desktop, `orca` on your `PATH`, and `make`. From the repository root:

```sh
make dev/install
make dev/editor
```

This registers the development folder in Orca. It does not install a published release or create a package. Orca may ask you to approve the plugin before it loads.

`make dev/editor` opens [`examples/requests.http`](examples/requests.http). To try inline pre-request scripts, open [`examples/pre-request-scripts.http`](examples/pre-request-scripts.http) instead:

```sh
make dev/editor FILE=examples/pre-request-scripts.http
```

In the script demo, select **No environment** or **demo** with fictional values. Run “Prepare a request…” first, then “A new request…” to see that variables created by the first run do not carry over. See the [user guide](docs/USER-GUIDE.md#examples) for the optional local override.

The examples use fictional data and contact public services such as httpbin.org and Random Number API only when you click **Run**. Do not send real secrets.

## Usage

1. Open a `.http` file in **HTTP Client**.
2. If the file uses environment variables, choose an environment under **Run with**. HTTP Deck looks for environment JSON files in the workspace root by default. The optional `# @http-file examples/requests.http` directive starts the search in the declared directory and continues up to the root. See the [user guide](docs/USER-GUIDE.md).
3. Click **Run** on a card and inspect **Response**. Selecting a card restores its latest available result without resending the request.
4. Open **History** to inspect saved runs without resending them. **Clear History** asks for confirmation and clears only the active workspace’s persistent history.
5. Switch to **Source** to edit the request.

## Security and data

HTTP Deck uses the `trusted-worker` profile. The worker runs Node with your user account’s access to the machine; **it is not a sandbox**. Review the `workspace:read` and `storage:own` permissions in Orca and approve them only if you trust the code. For environment discovery, the worker reads only the supported JSON files inside the active local workspace root. Requests run on the worker host and only after you click **Run**.

Before clicking **Run** on a `.http` file, review its destination and any inline script. A pre-request script can read values from the selected environment, including private values, and put them in the outgoing request. Use **No environment** or a fictional environment for demos.

The latest response per card stays in memory. Separately, **History** can save the request, HTTP response, and any handler tests and string logs after an explicit **Run**. Runs with pre-request scripts, runs marked `@no-log`, transport failures, and cancellations are not saved. History is scoped to the verified workspace and local root. Entries are not tied to `.http` files or restored to cards. They expire after 30 days and are subject to storage limits. Orca does not document storage quotas or guarantee encryption for `orca.storage`.

Saved captures can include tokens, cookies, secrets in URLs, headers, or bodies, sensitive tests or logs, and personal data. Add `# @no-log` or `// @no-log` as a leading comment in the request block **before clicking Run** to exclude that run. It does not remove older entries. An excluded run still shows its response and handler output in the card during the session. Session variables are not saved as separate values.

## Compatibility

HTTP Deck supports text-based HTTP and HTTPS requests and a documented subset of the `.http` format. This includes inline pre-request scripts with a limited API and response handlers with `response.body`, `response.status`, and `client.global.set`. External scripts, imports, and the full APIs of other clients are not supported. Environment discovery requires a local workspace.

See the [user guide](docs/USER-GUIDE.md) for behavior, limits, and variables, or the [development guide](docs/DEVELOPMENT.md) for local development and testing.

## Support

Use [GitHub Issues](https://github.com/Tyrbok/http-deck/issues) for questions and bug reports.
