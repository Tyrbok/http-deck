import { assert, test } from 'orca/testing'
import { createHandlerRunner } from './handlers'
import type { HandlerInput, PreRequestContext } from './handler-contract'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

const input = (script: string): HandlerInput => ({
  script, body: '{"contentUrls":{"releases":"https://fixture.test/releases","playlists":"https://fixture.test/playlists","videos":"https://fixture.test/videos"}}',
  status: 200, truncated: false
})
const emptyOutput = { tests: [], logs: [], truncated: false, stopped: false }
const script = [
  'client.global.set("releasesUrl", response.body.contentUrls.releases);',
  'client.global.set("playlistsUrl", response.body.contentUrls.playlists);',
  'client.global.set("videosUrl", response.body.contentUrls.videos);'
].join('\n')
const requestContext: PreRequestContext = {
  globals: { globalOnly: 'global', shared: 'global' },
  file: { fileOnly: 'file', shared: 'file' },
  environment: {
    public: { publicOnly: 'public', token: 'public-token', shared: 'public' },
    private: { privateOnly: 'private', token: 'private-token', shared: 'private' }
  }
}

test('the shipped QuickJS runtime executes the exact three-URL handler as real JavaScript', async () => {
  const runner = createHandlerRunner()
  try {
    const result = await runner.run(input(script), new AbortController().signal)
    assert.deepEqual(result, { ok: true, output: emptyOutput, variables: {
      releasesUrl: 'https://fixture.test/releases', playlistsUrl: 'https://fixture.test/playlists', videosUrl: 'https://fixture.test/videos'
    } })
    const next = await runner.run(input('const names = ["releases", "videos"]; for (const name of names) client.global.set(name, response.body.contentUrls[name]);'), new AbortController().signal)
    assert.ok(next.ok)
    assert.equal(next.variables.videos, 'https://fixture.test/videos')
  } finally { runner.dispose() }
})

test('invalid JSON, truncation, size, malformed inputs and cancelled callers never enter the handler', async () => {
  const runner = createHandlerRunner()
  try {
    for (const bad of [
      { ...input(script), body: '' }, { ...input(script), body: 'not JSON' },
      { ...input(script), body: '{} trailing' }, { ...input(script), truncated: true },
      { ...input(script), body: ' '.repeat(96 * 1024 + 1) },
      { ...input(script), script: ' '.repeat(48 * 1024 + 1) },
      { ...input(script), status: 0 }, null, { script: 42 }
    ]) {
      const result = await runner.run(bad as HandlerInput, new AbortController().signal)
      assert.equal(result.ok, false)
      if (!result.ok) assert.equal(result.code, 'invalid_response')
    }
    const abort = new AbortController()
    abort.abort()
    const result = await runner.run(input(script), abort.signal)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.code, 'cancelled')
  } finally { runner.dispose() }
})

test('pre-request scripts expose only scoped synchronous variables and environment getters', async () => {
  const runner = createHandlerRunner()
  try {
    const result = await runner.runPreRequest({
      script: `
        if (request.variables.get("missing") !== null) throw new Error("not empty");
        if (request.variables.get("privateOnly") !== null) throw new Error("environment leaked");
        if (request.variables.get("shared") !== null) throw new Error("base variables leaked");
        if (request.environment.get("shared") !== "private") throw new Error("private precedence failed");
        if (request.environment.get("missing") !== null) throw new Error("missing value failed");
        if (Object.keys(request.environment).join(",") !== "get") throw new Error("environment is enumerable");
        if (typeof response !== "undefined" || typeof client !== "undefined" || typeof console !== "undefined") throw new Error("wrong API");
        request.variables.set("id", "42");
        request.variables.set("token", request.environment.get("token"));
        request.variables.set("globalOnly", "run-local");
      `,
      context: requestContext
    }, new AbortController().signal)
    assert.deepEqual(result, {
      ok: true, variables: { id: '42', token: 'private-token', globalOnly: 'run-local' }
    })

    const isolated = await runner.runPreRequest({
      script: `
        if (request.variables.get("id") !== null) throw new Error("Run leaked");
        if (request.environment.get("token") !== null) throw new Error("environment was not empty");
      `,
      context: { globals: {}, file: {}, environment: { public: {}, private: {} } }
    }, new AbortController().signal)
    assert.deepEqual(isolated, { ok: true, variables: {} })

    const cancelled = new AbortController()
    cancelled.abort()
    assert.deepEqual(await runner.runPreRequest({
      script: 'throw new Error("must not run");',
      context: requestContext
    }, cancelled.signal), {
      ok: false, code: 'cancelled', message: 'Inline request script cancelled.'
    })

    const limited = await runner.runPreRequest({
      script: 'while (true) {}',
      context: requestContext
    }, new AbortController().signal)
    assert.deepEqual(limited, {
      ok: false, code: 'limit',
      message: 'The inline request script exceeded its execution limit.'
    })

    for (const code of [
      'throw new Error("FICTIONAL_SECRET");',
      'request.variables.set("bad", 1);',
      'request.variables.set("bad", "{{dynamic}}");',
      'Promise.resolve().then(() => request.variables.set("late", "value"));',
      'process.env'
    ]) {
      const failed = await runner.runPreRequest({ script: code, context: requestContext }, new AbortController().signal)
      assert.equal(failed.ok, false)
      assert.equal(JSON.stringify(failed).includes('FICTIONAL_SECRET'), false)
      assert.equal('variables' in failed, false)
    }
  } finally { runner.dispose() }
})

test('exceptions, unsupported APIs and invalid assignments never publish partial variables or guest diagnostics', async () => {
  const runner = createHandlerRunner()
  try {
    for (const tail of [
      'throw new Error("FICTIONAL_SECRET");', 'client.global.set("bad", response.body.missing.url);',
      'client.global.set("bad", undefined);', 'client.global.set("bad", null);',
      'client.global.set("bad", {});', 'client.global.set("bad", 42);',
      'client.global.set("bad", true);', 'client.global.set("__proto__", "value");',
      'try { client.global.set("bad", null); } catch {}',
      'client.global.set("bad", "{{privateToken}}");',
      'client.global.set("bad", "x".repeat(16 * 1024 + 1));',
      'for (let i=0; i<257; i++) client.global.set("same", "x");',
      'for (let i=0; i<10; i++) client.global.set("v"+i, "x".repeat(16000));',
      'Promise.resolve().then(() => client.global.set("later", "must not run"));',
      'let = ;'
    ]) {
      const result = await runner.run(input(`client.global.set("first", "not committed"); ${tail}`), new AbortController().signal)
      assert.equal(result.ok, false)
      assert.equal(JSON.stringify(result).includes('FICTIONAL_SECRET'), false)
      assert.equal('variables' in result, false)
    }
  } finally { runner.dispose() }
})

test('tests run synchronously in registration order and logs are explicit, bounded strings', async () => {
  const runner = createHandlerRunner()
  try {
    const result = await runner.run(input(`
      client.log("started", "run");
      console.log("status", String(response.status));
      client.test("first", () => client.assert(response.status === 200, "expected success"));
      client.test("second", () => client.assert(false, "fictional assertion detail"));
      client.global.set("ok", "yes");
    `), new AbortController().signal)
    assert.ok(result.ok)
    if (result.ok) {
      assert.deepEqual(result.output, {
        tests: [
          { name: 'first', status: 'passed' },
          { name: 'second', status: 'failed', message: 'fictional assertion detail' }
        ],
        logs: ['started run', 'status 200'],
        truncated: false,
        stopped: false
      })
      assert.equal(result.variables.ok, 'yes')
    }
    for (const code of [
      'client.test("promise", () => Promise.resolve());',
      'client.test("bad", () => { throw new Error("FICTIONAL_SECRET"); });',
    ]) {
      const resultWithFailedTest = await runner.run(input(code), new AbortController().signal)
      assert.ok(resultWithFailedTest.ok)
      if (resultWithFailedTest.ok) assert.equal(resultWithFailedTest.output.tests[0]?.status, 'failed')
      assert.equal(JSON.stringify(resultWithFailedTest).includes('FICTIONAL_SECRET'), false)
    }
    const failedAssert = await runner.run(input('client.assert(false);'), new AbortController().signal)
    assert.equal(failedAssert.ok, false)
    const stopped = await runner.run(input('client.test("pending", () => {}); client.exit();'), new AbortController().signal)
    assert.ok(stopped.ok)
    if (stopped.ok) assert.deepEqual(stopped.output, {
      tests: [{ name: 'pending', status: 'not-run' }], logs: [], truncated: false, stopped: true
    })
    const caughtExit = await runner.run(input('try { client.exit(); } catch {} client.global.set("afterExit", "no"); client.log("late");'), new AbortController().signal)
    assert.ok(caughtExit.ok)
    if (caughtExit.ok) {
      assert.equal(caughtExit.output.stopped, true)
      assert.equal(caughtExit.variables.afterExit, undefined)
      assert.deepEqual(caughtExit.output.logs, [])
    }
    const exitInTest = await runner.run(input(`
      client.test("stop now", () => client.exit());
      client.test("must not run", () => client.global.set("afterTestExit", "no"));
    `), new AbortController().signal)
    assert.ok(exitInTest.ok)
    if (exitInTest.ok) {
      assert.deepEqual(exitInTest.output.tests.map((item) => item.status), ['not-run', 'not-run'])
      assert.equal(exitInTest.variables.afterTestExit, undefined)
    }
    const tooManyLogs = await runner.run(input('for (let i = 0; i < 110; i++) client.log("x");'), new AbortController().signal)
    assert.ok(tooManyLogs.ok)
    if (tooManyLogs.ok) {
      assert.equal(tooManyLogs.output.logs.length, 100)
      assert.equal(tooManyLogs.output.truncated, true)
    }
    const oversizedLog = await runner.run(input('client.log("x".repeat(2049));'), new AbortController().signal)
    assert.ok(oversizedLog.ok)
    if (oversizedLog.ok) {
      assert.deepEqual(oversizedLog.output.logs, [])
      assert.equal(oversizedLog.output.truncated, true)
    }
    const outputBudget = await runner.run(input('for (let i = 0; i < 60; i++) client.test("n".repeat(256), () => { throw new Error("secret"); });'), new AbortController().signal)
    assert.ok(outputBudget.ok)
    if (outputBudget.ok) {
      assert.equal(outputBudget.output.tests.length, 60)
      assert.equal(outputBudget.output.truncated, true)
      assert.equal(JSON.stringify(outputBudget.output).includes('secret'), false)
    }
  } finally { runner.dispose() }
})

test('guest code has no Node, browser, Orca, loader or cross-execution state', async () => {
  const runner = createHandlerRunner()
  try {
    const checks = `
      for (const name of ["process", "require", "fetch", "XMLHttpRequest", "WebSocket", "orca", "window", "document", "setTimeout"]) {
        if (typeof globalThis[name] !== "undefined") throw new Error("Host global exposed");
      }
      if (typeof console.log !== "function") throw new Error("Bounded console API unavailable");
      if (typeof client.global.set.constructor("return typeof process")() !== "string" ||
          client.global.set.constructor("return typeof process")() !== "undefined") throw new Error("Constructor escaped");
      globalThis.marker = "must not survive";
      Object.prototype.polluted = "guest only";
      client.global.set("safe", "yes");
    `
    assert.deepEqual(await runner.run(input(checks), new AbortController().signal), { ok: true, output: emptyOutput, variables: { safe: 'yes' } })
    const next = await runner.run(input('if (typeof marker !== "undefined" || ({}).polluted) throw new Error("leak"); client.global.set("fresh", "yes");'), new AbortController().signal)
    assert.deepEqual(next, { ok: true, output: emptyOutput, variables: { fresh: 'yes' } })
    for (const code of ['require("node:fs")', 'process.env', 'fetch("https://must-not-contact.invalid")', 'orca.storage', 'import fs from "node:fs"']) {
      assert.equal((await runner.run(input(code), new AbortController().signal)).ok, false)
    }
  } finally { runner.dispose() }
})

test('infinite loops, memory exhaustion and cancellation terminate their runtime and allow recovery', async () => {
  const runner = createHandlerRunner()
  try {
    const loop = await runner.run(input('while (true) {}'), new AbortController().signal)
    assert.equal(loop.ok, false)
    if (!loop.ok) assert.equal(loop.code, 'limit')
    assert.equal((await runner.run(input('const huge = []; while (true) huge.push("x".repeat(10000));'), new AbortController().signal)).ok, false)
    const abort = new AbortController()
    const pending = runner.run(input('while (true) {}'), abort.signal)
    abort.abort()
    const cancelled = await pending
    assert.equal(cancelled.ok, false)
    if (!cancelled.ok) assert.equal(cancelled.code, 'cancelled')
    assert.equal((await runner.run(input(script), new AbortController().signal)).ok, true)
    const closing = runner.run(input('while (true) {}'), new AbortController().signal)
    runner.dispose()
    const disposed = await closing
    assert.equal(disposed.ok, false)
    if (!disposed.ok) assert.equal(disposed.code, 'cancelled')
    assert.equal((await runner.run(input(script), new AbortController().signal)).ok, false)
  } finally { runner.dispose() }
})

test('the supervisor caps concurrent runtimes and releases slots only after cancellation finishes', async () => {
  const runner = createHandlerRunner()
  const controllers = Array.from({ length: 4 }, () => new AbortController())
  const pending = controllers.map((controller) => runner.run(input('while (true) {}'), controller.signal))
  try {
    const overflow = await runner.run(input(script), new AbortController().signal)
    assert.equal(overflow.ok, false)
    if (!overflow.ok) assert.equal(overflow.code, 'unavailable')
    const sharedOverflow = await runner.runPreRequest({
      script: '', context: { globals: {}, file: {}, environment: { public: {}, private: {} } }
    }, new AbortController().signal)
    assert.equal(sharedOverflow.ok, false)
    if (!sharedOverflow.ok) assert.equal(sharedOverflow.code, 'unavailable')
    controllers[0].abort()
    await pending[0]
    assert.equal((await runner.run(input(script), new AbortController().signal)).ok, true)
  } finally {
    runner.dispose()
    await Promise.all(pending)
  }
})

test('the distributed CJS and WASM run without package installation or sources beside them', async () => {
  const directory = await mkdtemp(join(process.cwd(), '.orca/handler-artifact-'))
  try {
    for (const file of ['quickjs-worker.cjs', 'quickjs.wasm', 'quickjs-LICENSE.txt']) {
      await copyFile(new URL(`../../vendor/${file}`, import.meta.url), join(directory, file))
    }
    const result = await new Promise((resolve, reject) => {
      const worker = new Worker(join(directory, 'quickjs-worker.cjs'), { workerData: input(script), execArgv: [], env: {} })
      let delivered = false
      worker.once('error', reject)
      worker.once('message', (result) => { delivered = true; void worker.terminate().then(() => resolve(result), reject) })
      worker.once('exit', () => { if (!delivered) reject(new Error('Artifact runtime exited before delivering a result.')) })
    })
    assert.deepEqual(result, { ok: true, output: emptyOutput, variables: {
      releasesUrl: 'https://fixture.test/releases', playlistsUrl: 'https://fixture.test/playlists', videosUrl: 'https://fixture.test/videos'
    } })
  } finally { await rm(directory, { recursive: true, force: true }) }
})
