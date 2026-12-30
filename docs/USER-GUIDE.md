# User guide

Use **HTTP Client** to review and run requests, and **Source** to edit the `.http` file. Opening, editing, saving, selecting cards, restoring results, or reloading environments does not send requests or run scripts.

## Requests and responses

Separate requests with `###`, then click **Run** on the card you want to send. Each editor runs one request at a time. Changing the selection, environment, or document, or closing the view, cancels or invalidates the previous work.

Each card keeps its latest result in memory. Click the card outside **Run**, or focus the card and press Enter or Space, to restore the result without sending another request. Green indicates 2xx, amber 3xx, and red other statuses or errors. Redirects are not followed automatically.

**Request** shows the request captured at run time as literal text. It does not include headers added by the transport or rebuild the capture when variables change. The capture can contain credentials. In **Response**, the copy button copies only the received body, and **Wrap lines** changes how it is displayed.

## Persistent History

Open **History** to inspect saved runs. An entry is added only after an explicit **Run** receives an HTTP response and passes the workspace check. History can keep 2xx, 3xx, 4xx, and 5xx responses, including truncated previews. Runs with pre-request scripts, runs marked `@no-log`, validation failures, network errors without a response, cancellations, and timeouts are not saved. A save failure does not change the result on the card or resend the request.

Each saved run gets a new ID, even if the method, URL, and content are identical. The list shows only the date, method, status, and whether the response was truncated. Select an entry to load its capture:

- **Request**: method, resolved URL and query, configured headers, body, and environment name if available.
- **Response**: status, duration, headers, available body, and truncation flag.
- **Tests & Console**: saved handler test results, including failures and tests that did not run, and console lines.

Everything is rendered as literal text. Viewing History does not send HTTP, run handlers, or modify the `.http` file. Handler code is never saved in History.

History is **shared by editors with the same verified workspace and local root** and isolated from other workspaces and worktrees. Entries are not tied to a file. Moving, renaming, editing, or deleting request blocks does not reassign or remove entries. History does not restore card responses; those remain separate and temporary.

Entries expire **30 days after the run**. History keeps up to **50 entries per workspace**, subject to other limits on bytes, entries, and workspaces. If a capture does not fit, the card keeps its immediate result and shows a warning rather than silently trimming it. If handler output does not fit, the HTTP capture can remain in History without the tests or logs, and the editor shows a warning. **Clear History** asks for confirmation and clears persistent history only for the active workspace. It does not affect other workspaces, the environment preference, globals, or card responses.

### Compare saved responses

1. In **History**, open a saved entry and choose **Compare responses**. At least two saved entries are required. The response you opened stays on the left.
2. **Compare with** lists other runs with the same method and exact resolved URL, including its query string. HTTP Deck selects the most recent earlier match if there is one. Changing the selection updates the comparison automatically. Choose **Show all** to compare with any other response in the workspace.
3. Check both HTTP statuses and durations. In the body, `−` marks lines from the left and `+` marks lines from the right. Choose **Back to History** to return to the entry inspector.

The endpoint filter does not compare request bodies or headers, show URLs, or link runs to `.http` files. If there is no earlier match, no response is selected automatically.

**Raw** compares the captured body text as-is, including whitespace and line endings. If both bodies are complete, valid JSON and fit the formatting budget, choose **Pretty JSON** to adjust indentation before comparing. This changes only whitespace outside strings, without reordering keys or changing values. **Only formatting differs** means the original bodies are different but the formatted text matches. You can switch back to **Raw** at any time.

A **Truncated preview** badge means only the available text is compared. When a line diff is too large to compute or display, the view shows both bodies without highlighting differences. Comparing does not send requests, run scripts, change Source, or save the comparison.

### Privacy

History can contain tokens, cookies, secrets in URLs, headers, or bodies, sensitive test and log output, and personal data. It uses `orca.storage`, which Orca does not document as encrypted. Add `# @no-log` or `// @no-log` as a leading comment in the request block **before clicking Run** to exclude the entire run, including handler tests and logs. It does not remove older entries. An excluded run keeps its response and handler output only for the session.

Editing a file does not delete records from the legacy response store. Those records retain their original 30-day expiration policy.

## Variables and environments

The worker looks for `http-client.env.json` and `http-client.private.env.json` inside the active local workspace. By default, it searches only the root. As an **optional, temporary** workaround, you can declare the `.http` location with a path relative to that root:

```http
# @http-file examples/requests.http

### Request
GET https://example.com
```

`// @http-file examples/requests.http` also works. Use the directive at most once in the preamble, before the first request or `###`. The path is literal, uses `/`, ends in `.http`, and must name an existing directory as its parent. Absolute paths, `..`, and `{{…}}` variables are not supported. An invalid directive or inaccessible location is an error; HTTP Deck does not fall back to the root.

With the directive, HTTP Deck searches the declared directory and each parent up to the root. It does not leave the project or search sibling directories. For each environment it uses the nearest public and nearest private definitions, which may come from different directories. Private values take precedence. It does not merge all public definitions recursively or read the `.http` file from disk to establish its identity.

- Choose an environment under **Run with**. The choice is **shared by all `.http` editors in the workspace**, with or without a directive. **No environment** clears the shared preference and still allows file and session variables.
- With **Run with** open, start typing to filter by name, or click **Type to filter** to open the search field. Use the up and down arrows to browse matches, Enter to confirm, and Escape to close without changing the selection.
- **Reload** reads the JSON files again without sending requests, running scripts, or clearing session variables.
- Substitution precedence: run-local variables (pre-request script only) > file (`@name = value`) > private environment > public environment > response globals.
- File declarations belong in the preamble. Environment JSON supports strings, numbers, and booleans.
- `{{name}}` substitutes values in URLs, headers, and bodies. Spaces in resolved URLs become `%20` without double-encoding existing escapes, so `@message = Hello from HTTP Deck` works without quotes. Headers and bodies are not encoded, and JSON is not escaped automatically. URL delimiters (`?`, `&`, `=`, `#`) keep their meaning; encode them yourself if they are part of a value. Missing references, cycles, invalid protocols, or line breaks in URLs or headers prevent sending.
- Environment definitions stay in memory. They are not logged or persisted as configuration by the plugin.

Each environment JSON file can be up to **256 KiB** (262,144 bytes), including whitespace. HTTP Deck reads at most **512 KiB** of environment files per search. It loads at most **500 distinct environments**, and their parsed values and metadata must fit within the **192 KiB** editor transfer limit.

The selection is saved in `orca.storage` for the verified workspace and root, separate from other projects and worktrees. It is restored when the editor opens, including after a worker or Orca restart, and synchronized with other open views. The preference stores only the environment ID, not variables, credentials, responses, or scripts. It does not need the `.http` path or create preference files in the repository.

Each document still discovers environment files according to its own location rules. If the shared choice is missing, the selector shows **Unavailable**, the diagnostics button shows a warning, and **Run** is disabled. HTTP Deck does not substitute another environment or erase the shared preference. Choose another option explicitly or select **No environment**. Environments with the same name in different directories use the nearest definitions; sharing the selection does not share or mix their values.

HTTP Deck reads the preference again before running. If it changed without the view receiving a notification, the editor updates the selection and asks you to review it and click **Run** again. It does not send using the old selection. Read or save failures show a message without disclosing internal errors. Use **Reload** to retry and restore the confirmed selection.

Open **Run with** and choose **Environment details** to view **Environment setup**. A warning means no JSON files were found, a load failed, or the shared environment is unavailable in this view. The non-warning state means files loaded without issues, even if they are empty and define no environments. The dialog shows the directive or its absence, the verified root, the directories searched, the JSON files found, and which files supplied the selected environment. **No environment** uses no values from those files. The dialog explains the search rules without showing variables or credentials. Select **Close**, press Escape, or click outside the dialog to dismiss it.

The environment controls’ tooltips also show the root and status. Environment discovery does not support remote workspaces.

The directive is a declared location, **not a stable document identity from Orca**. Update it if you move the file. It does not enable per-file response persistence or a per-file environment preference.

## Inline pre-request scripts

A `< {% ... %}` block before the HTTP request line can prepare a request:

```http
< {%
  const message = request.environment.get("message");
  request.variables.set("message", message ?? "no-environment-selected");
%}
POST https://httpbin.org/post
Content-Type: application/json

{"message":"{{message}}"}
```

Only **Run** executes the block, once before sending a single request. Opening, editing, saving, reloading, and selecting cards do not run scripts or send HTTP. Use at most one block, after any leading comments and before the request line. Incomplete, duplicate, misplaced, or variable-generated blocks prevent the request from running.

`request.variables.get(name)` and `.set(name, value)` access only variables local to that run. `get` returns `null` if the name has not been set. `request.environment.get(name)` reads the selected environment, preferring private values over public ones. It returns `null` if the value is missing or no environment is selected. This API cannot read file variables or globals, enumerate the environment, or change the URL, headers, or body directly. Assigned values are literal strings. They are substituted for `{{name}}` in the request, not in the script.

The method and origin (scheme, host, and port) must resolve before the script runs and cannot be changed by it. The worker validates the resulting request again before sending. Runs with pre-request scripts and any response handler output stay in memory and are not saved in **History**. **Request** reflects the captured execution: changing the environment or other inputs can mark the result as stale, but does not rebuild the capture or rerun the script.

Review the destination and script before clicking **Run**. An inline pre-request script can include values from the selected environment, including private values, in the outgoing request to that destination. **No environment** prevents it from reading environment values.

Open [`examples/pre-request-scripts.http`](../examples/pre-request-scripts.http) for a fictional demo with two isolated runs. It contacts httpbin.org only when you click **Run**.

## Session variables across files

After receiving a complete JSON response, you can save a string from a response handler:

```http
### Configuration
GET https://example.com/config.json

> {%
  client.global.set("releasesUrl", response.body.contentUrls.releases);
  client.global.set("playlistsUrl", response.body.contentUrls.playlists);
  client.global.set("videosUrl", response.body.contentUrls.videos);
%}
```

Use it in the same file **or in another `.http` file in the same workspace**:

```http
GET {{releasesUrl}}
```

Run the configuration request first, then the request that uses the variable. Each requires its own **Run**. You do not need special comments or entries in `http-client.env.json`.

Globals belong to the **worker session and verified workspace and root**, not to an individual file or environment. They are shared with other views of the same workspace and survive Source edits, file or environment changes, **Reload**, and closing the view that set them. Other workspaces and worktrees do not receive them. Restarting the worker clears them; saved responses do not restore them.

This follows the session model in the [JetBrains `client.global` documentation](https://www.jetbrains.com/help/idea/http-client-reference.html), not its full API. Notifications between views contain metadata only. Each editor verifies the workspace scope before reading globals and reads them again before each run to avoid sending values cached from an earlier session.

### API and errors

The block runs JavaScript in **QuickJS/WASM**, with a fresh runtime for each execution. The API includes `response.body` (parsed JSON), `response.status`, and `client.global.set(name, value)`. Register synchronous tests with `client.test(name, callback)`; they run in order after the handler. In a test, `client.assert(condition, message?)` marks the test as failed if the condition is false. A test failure appears separately and does not clear the HTTP result.

`client.log("text", ...)` and `console.log("text", ...)` add lines to **Tests & Console**. They accept only explicit string arguments and do not automatically dump objects, bodies, or variables. `client.exit()` stops the handler and leaves pending tests unrun. Test callbacks must be synchronous and must not return values. Promises, timers, and other asynchronous tasks are not supported.

The runtime has no access to files, the network, process or environment variables, the DOM, Orca, loaders, or asynchronous tasks. Response handlers do not expose the `request` API or `client.global.get/clear`. External scripts and imports are not supported. Variables are not expanded in script code, and that code is not sent in the HTTP body.

Handler assignments take effect together after the script succeeds. Missing properties, non-string values, unsupported APIs, exceptions, or exceeded limits prevent that run’s assignments from taking effect and preserve earlier values. A failed `client.assert` is a test result, not an HTTP failure. The HTTP response remains available, and fixed error messages do not echo guest exceptions or sensitive data.

**Tests & Console** shows output for the selected response. Switching tabs or selecting a previous response does not rerun the handler. Output stays in memory for that response and can also be saved with an eligible History entry for up to 30 days. `@no-log` excludes the entire run. Logs can contain sensitive data, so do not log credentials or tokens. Output is displayed as text and is never sent to host logs. Limits are 100 tests, 100 log lines, 2 KiB per log line, and 16 KiB of combined output. The panel indicates truncation.

The handler requires complete, valid JSON regardless of `Content-Type`. It can run on HTTP 3xx, 4xx, and 5xx responses, but not after a transport failure or on a truncated response. Changing variables marks affected results as stale without changing their **Request** captures.

### Limits and data

- HTTP: 48 KiB request, 20 s timeout, 96 KiB response preview, and 24 KiB response headers.
- Guest runtime: 8 MiB heap, 256 KiB stack, 250 ms execution limit, 2 s external deadline, and four concurrent runtimes per worker.
- Variables: up to 256 assignments per execution, 256 variables per workspace, and 48 KiB of JSON per workspace. Names can be up to 128 characters and string values up to 16 KiB. Up to 32 workspace sets are kept per session; the least recently updated set is evicted when that limit is exceeded.
- Derived values are literal data. They cannot contain `{{` or `}}` or introduce directives or line breaks in URLs or headers.
- Globals, Source, and handler code are not written to JSON, `orca.storage`, `.orca/`, or logs. Tests and logs are persisted only with eligible History entries and are not sent to agents or host logs.
- Responses are shown as UTF-8 text, never executable HTML. `@no-log` excludes the run from persistent History, not from the temporary response and handler output on the card.

## Examples

- [`examples/requests.http`](../examples/requests.http) includes six example requests and a two-request sequence that gets a number from Random Number API, saves it as a string, and sends it to httpbin.org. The first six use fictional file variables. When the repository root is the workspace, the file’s location directive makes the public demo JSON in `examples/` discoverable.

- [`examples/response-handler-tests.http`](../examples/response-handler-tests.http) demonstrates `client.test`, `client.assert`, `client.log`, `console.log`, and `client.exit`. It includes a passing test, an intentional assertion failure, and a test that is left unrun. Click **Run** on each card and inspect **Tests & Console**.

- [`examples/pre-request-scripts.http`](../examples/pre-request-scripts.http) demonstrates `request.variables.get/set`, `request.environment.get`, and isolation between runs. With the repository root as the workspace, choose **demo** to use `hello-from-public`, or **No environment** to use the fallback.

To try private precedence, create `examples/http-client.private.env.json` locally if it does not already exist. Use only a fictional value; the file is ignored by Git and not included with the demo:

```json
{"demo":{"message":"hello-from-local-demo"}}
```

Click **Reload**, select **demo**, and run the first script example. The echo service receives `hello-from-local-demo` instead of `hello-from-public`.

The examples contact public third-party services only when you click **Run**. Never send real secrets. Automated tests use their own fixtures; they do not depend on these services or the editable demo JSON files.
