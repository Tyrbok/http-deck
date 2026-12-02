import { assert, mockEditorHost, mockHost, mountWorker, test } from 'orca/testing'
import { createController } from './controller'
import { createHandlerRunner } from '../src/http/handlers'
import { createWorker } from '../src/worker'
import { createHistory } from './history'
import { withServer } from '../tests/server'
import type { PluginBridgeApi } from 'orca/host'
import type { HandlerResult, RunHandler } from '../src/http/handler-contract'
import type { HttpResult } from '../src/http/transport'
import { environmentCollection } from '../src/http/environments'
import type { ProjectEnvironments } from './project-environments'

const handler = [
  '> {%',
  'client.global.set("releasesUrl", response.body.contentUrls.releases);',
  'client.global.set("playlistsUrl", response.body.contentUrls.playlists);',
  'client.global.set("videosUrl", response.body.contentUrls.videos);',
  '%}'
].join('\n')
const documentText = (url = 'https://fixture.test/config', script = handler) =>
  `### Config\n# @no-log\nGET ${url}\n\n${script}\n### Releases\nGET {{releasesUrl}}\n### Playlists\nGET {{playlistsUrl}}\n### Videos\nGET {{videosUrl}}`
const answer = (url = 'https://fixture.test'): HttpResult => ({
  ok: true, status: 200, statusText: 'OK', durationMs: 1, headers: [],
  body: JSON.stringify({ contentUrls: { releases: `${url}/releases`, playlists: `${url}/playlists`, videos: `${url}/videos` } }),
  truncated: false
})

test('manual config Run extracts URLs through the real worker bridge; consumers require their own Run and persistence never stores globals', async () => {
  const hits: string[] = []
  await withServer((request, response) => {
    hits.push(request.url!)
    const base = `http://${request.headers.host}`
    response.setHeader('Content-Type', 'application/json')
    response.end(request.url === '/config' ? (answer(base) as Extract<HttpResult, { ok: true }>).body : '{"ok":true}')
  }, async (url) => {
    const text = documentText(`${url}/config`)
    const host = mockEditorHost({ text })
    const storage = mockHost()
    let worker = await mountWorker(createWorker(), { host: storage })
    let handlerCalls = 0
    const bridge = {
      request: (name: string, input: unknown) => worker.request(name as never, input as never)
    } as unknown as PluginBridgeApi
    const runHandler: RunHandler = (input) => { handlerCalls++; return worker.request('http.handler.run', input) }
    const makeController = () => createController(host.orca.document!,
      (source) => worker.request('http.run', { source }), () => {}, undefined, createHistory(bridge), undefined, runHandler)
    let controller = makeController()
    try {
      await host.orca.document!.get()
      await controller.settled()
      await host.flush()
      await controller.select(1)
      await controller.run(1)
      assert.ok(controller.state.requests[1].error?.includes('Unresolved variable: releasesUrl'))
      assert.deepEqual(hits, [])
      assert.equal(handlerCalls, 0)
      await controller.run(0)
      assert.deepEqual(hits, ['/config'])
      assert.equal(handlerCalls, 1)
      assert.equal(controller.state.handlerMessage, '')
      assert.equal(controller.state.requests[1].request?.url, `${url}/releases`)
      assert.equal(controller.state.requests[2].request?.url, `${url}/playlists`)
      assert.equal(controller.state.requests[3].request?.url, `${url}/videos`)
      assert.equal(controller.state.requestPreview?.text.includes('client.global'), false)
      for (let index = 1; index < 4; index++) await controller.run(index)
      assert.deepEqual(hits, ['/config', '/releases', '/playlists', '/videos'])
      await controller.select(0)
      await controller.select(2)
      assert.equal(handlerCalls, 1)
      assert.deepEqual(hits, ['/config', '/releases', '/playlists', '/videos'])
      const disk = JSON.stringify(storage.data().storage)
      assert.equal(disk.includes('contentUrls'), false)
      assert.equal(disk.includes('client.global'), false)
      assert.equal(disk.includes('releasesUrl'), false)
      assert.equal(disk.includes(`${url}/releases`), false)
      assert.equal(host.text, text)
      assert.deepEqual(host.edits, [])
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
      controller.dispose()
      controller = makeController()
      await host.orca.document!.get()
      await controller.settled()
      await controller.select(0) // Memory-cached response does not recreate globals.
      assert.ok(controller.state.result?.ok)
      assert.ok(controller.state.requests[1].error)
      assert.equal(handlerCalls, 1)
      controller.dispose()
      await worker.deactivate()
      worker = await mountWorker(createWorker(), { host: storage })
      controller = makeController()
      await host.orca.document!.get()
      await controller.settled()
      await controller.select(1) // Disk-restored response also does not run code.
      assert.equal(controller.state.result, null)
      assert.ok(controller.state.requests[1].error)
      assert.equal(handlerCalls, 1)
      assert.equal(hits.length, 4)
    } finally {
      controller.dispose()
      host.dispose()
      await worker.deactivate()
    }
  })
})

test('failed handlers retain the HTTP result, do not publish partial globals, and retain diagnostics only in that editor', async () => {
  const host = mockEditorHost({ text: documentText(undefined, '> {% client.global.set("releasesUrl", "https://wrong.test"); throw new Error("FICTIONAL_SECRET"); %}') })
  const runner = createHandlerRunner()
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer() }, () => {}, undefined, undefined, undefined, runner.run)
  try {
    await host.orca.document!.get()
    await controller.run(0)
    assert.ok(controller.state.result?.ok)
    assert.ok(controller.state.handlerMessage.includes('No variables were updated'))
    assert.equal(controller.state.handlerMessage.includes('FICTIONAL_SECRET'), false)
    assert.ok(controller.state.requests[1].error)
    assert.equal(controller.state.responses[0]?.status, 200)
    const preview = controller.state.requestPreview
    await controller.select(1)
    assert.equal(controller.state.handlerMessage, '')
    await controller.select(0)
    assert.ok(controller.state.handlerMessage)
    assert.deepEqual(controller.state.requestPreview, preview)
    assert.equal(calls, 1)
  } finally { controller.dispose(); host.dispose(); runner.dispose() }
})

test('handler output is kept per volatile response and selecting its card never reruns the handler', async () => {
  const host = mockEditorHost({ text: documentText() })
  let calls = 0
  const output = {
    tests: [{ name: 'response is valid', status: 'passed' as const }],
    logs: ['Fixture check complete.'], truncated: false, stopped: false
  }
  const controller = createController(host.orca.document!, async () => answer(), () => {}, undefined, undefined, undefined,
    async () => { calls++; return { ok: true, variables: {}, output } })
  try {
    await host.orca.document!.get()
    await controller.run(0)
    assert.deepEqual(controller.state.handlerOutput, output)
    await controller.select(1)
    assert.equal(controller.state.handlerOutput, null)
    await controller.select(0)
    assert.deepEqual(controller.state.handlerOutput, output)
    assert.equal(calls, 1)
    assert.deepEqual(host.edits, [])
  } finally { controller.dispose(); host.dispose() }
})

test('a failed refresh preserves all earlier globals rather than publishing the successful prefix of a handler', async () => {
  const host = mockEditorHost({ text: documentText() })
  const runner = createHandlerRunner()
  let count = 0
  const controller = createController(host.orca.document!, async () => {
    return count++ === 0 ? answer() : { ...answer(), body: '{"contentUrls":{"releases":"https://new.test","playlists":null,"videos":"https://new.test"}}' } as HttpResult
  }, () => {}, undefined, undefined, undefined, runner.run)
  try {
    await host.orca.document!.get()
    await controller.run(0)
    await controller.run(0)
    assert.ok(controller.state.handlerMessage)
    assert.equal(controller.state.requests[1].request?.url, 'https://fixture.test/releases')
    assert.equal(controller.state.requests[2].request?.url, 'https://fixture.test/playlists')
    assert.equal(controller.state.requests[3].request?.url, 'https://fixture.test/videos')
  } finally { controller.dispose(); host.dispose(); runner.dispose() }
})

test('new config runs mark earlier resolved consumer results stale without changing their Request captures', async () => {
  const host = mockEditorHost({ text: documentText() })
  const runner = createHandlerRunner()
  let config = 0
  const controller = createController(host.orca.document!, async (source) => {
    return answer(source.includes('/config') ? `https://fixture-${++config}.test` : 'https://consumer.test')
  }, () => {}, undefined, undefined, undefined, runner.run)
  try {
    await host.orca.document!.get()
    await controller.run(0)
    await controller.run(1)
    const preview = controller.state.requestPreview?.text
    assert.ok(preview?.includes('fixture-1.test/releases'))
    await controller.run(0)
    assert.equal(controller.state.requests[1].request?.url, 'https://fixture-2.test/releases')
    assert.equal(controller.state.responses[1]?.stale, true)
    await controller.select(1)
    assert.equal(controller.state.stale, true)
    assert.equal(controller.state.requestPreview?.text, preview)
  } finally { controller.dispose(); host.dispose(); runner.dispose() }
})

test('global scope is editor-only, environment/file values take priority, and Source/environment/Reload/project changes reset it', async () => {
  const host = mockEditorHost({ text: documentText() })
  const runner = createHandlerRunner()
  const listeners = new Set<(id: string | null) => void>()
  const project: ProjectEnvironments = {
    onDidChange(callback) { listeners.add(callback); callback('workspace-one'); return { dispose() { listeners.delete(callback) } } },
    async read(workspaceId) {
      return { ok: true, root: '/fixture', scope: { workspaceId, rootKey: 'a'.repeat(64) },
        collection: environmentCollection({ demo: { releasesUrl: 'https://environment.test/releases' }, other: {} }, {}, true, false) }
    }
  }
  let calls = 0
  const make = () => createController(host.orca.document!, async () => { calls++; return answer() }, () => {}, undefined, undefined, project, runner.run)
  const controller = make()
  try {
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    const other = make()
    await host.orca.document!.get()
    await other.settled()
    assert.ok(other.state.requests[1].error)
    other.dispose()
    controller.setEnvironment('demo')
    assert.equal(controller.state.requests[1].request?.url, 'https://environment.test/releases')
    await controller.run(0)
    assert.equal(controller.state.requests[1].request?.url, 'https://environment.test/releases')
    controller.setEnvironment('other')
    assert.ok(controller.state.requests[1].error)
    await controller.run(0)
    assert.ok(controller.state.requests[1].request)
    await controller.reloadEnvironments()
    await controller.settled()
    assert.ok(controller.state.requests[1].error)
    await controller.run(0)
    host.replace(documentText() + '\n')
    await host.orca.document!.get()
    await controller.settled()
    assert.ok(controller.state.requests[1].error)
    host.replace('@releasesUrl = https://file.test/releases\n' + documentText())
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    assert.equal(controller.state.requests[1].request?.url, 'https://file.test/releases')
    host.replace(documentText())
    await host.orca.document!.get()
    await controller.settled()
    await controller.run(0)
    for (const callback of listeners) callback('workspace-two')
    await controller.settled()
    assert.ok(controller.state.requests[1].error)
    assert.equal(calls, 6)
    assert.deepEqual(host.edits, [])
  } finally { controller.dispose(); host.dispose(); runner.dispose() }
})

test('Source changes, selection, environment changes, Reload, cancel and close abort pending handlers and ignore late assignments', async () => {
  for (const action of ['source', 'select', 'environment', 'reload', 'cancel', 'close']) {
    const host = mockEditorHost({ text: documentText() })
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    let finish!: (result: HandlerResult) => void
    let signal!: AbortSignal
    const delayed: RunHandler = (_input, currentSignal) => {
      signal = currentSignal
      started()
      return new Promise((resolve) => { finish = resolve })
    }
    const project: ProjectEnvironments = {
      onDidChange(callback) { callback('fixture'); return { dispose() {} } },
      async read(workspaceId) {
        return { ok: true, root: '/fixture', scope: { workspaceId, rootKey: 'b'.repeat(64) },
          collection: environmentCollection({ demo: {} }, {}, true, false) }
      }
    }
    let calls = 0
    let renders = 0
    const controller = createController(host.orca.document!, async () => { calls++; return answer() }, () => { renders++ }, undefined, undefined, project, delayed)
    try {
      await host.orca.document!.get()
      await controller.settled()
      const pending = controller.run(0)
      await entered
      assert.equal(controller.state.running, true)
      await controller.run(0)
      assert.equal(calls, 1)
      if (action === 'source') { host.replace(documentText() + '\n'); await host.orca.document!.get() }
      if (action === 'select') await controller.select(1)
      if (action === 'environment') controller.setEnvironment('demo')
      if (action === 'reload') await controller.reloadEnvironments()
      if (action === 'cancel') controller.cancel()
      if (action === 'close') controller.dispose()
      assert.equal(signal.aborted, true)
      const before = renders
      finish({ ok: true, variables: { releasesUrl: 'https://late.test' } })
      await pending
      await controller.settled()
      assert.ok(controller.state.requests[1].error)
      if (action === 'close') assert.equal(renders, before)
      assert.equal(calls, 1)
      assert.deepEqual(host.edits, [])
    } finally { controller.dispose(); host.dispose() }
  }
})

test('transport errors skip scripts; HTTP errors, invalid/truncated JSON and runtime failure preserve the HTTP outcome', async () => {
  const runner = createHandlerRunner()
  try {
    for (const response of [
      { ok: false, code: 'network_error', message: 'Network failed.' } as HttpResult,
      { ...answer(), body: 'not JSON' } as HttpResult,
      { ...answer(), truncated: true } as HttpResult,
      { ...answer(), status: 401 } as HttpResult
    ]) {
      const host = mockEditorHost({ text: documentText() })
      let scripts = 0
      const controller = createController(host.orca.document!, async () => response, () => {}, undefined, undefined, undefined,
        (input, signal) => { scripts++; return runner.run(input, signal) })
      try {
        await host.orca.document!.get()
        await controller.run(0)
        assert.deepEqual(controller.state.result, response)
        assert.equal(scripts, response.ok ? 1 : 0)
        if (response.ok && response.status === 401) assert.ok(controller.state.requests[1].request)
        else assert.ok(controller.state.requests[1].error)
      } finally { controller.dispose(); host.dispose() }
    }
    const host = mockEditorHost({ text: documentText() })
    const controller = createController(host.orca.document!, async () => answer(), () => {}, undefined, undefined, undefined,
      async () => { throw new Error('HOST_SECRET') })
    try {
      await host.orca.document!.get()
      await controller.run(0)
      assert.ok(controller.state.result?.ok)
      assert.ok(controller.state.handlerMessage.includes('runtime is unavailable'))
      assert.equal(controller.state.handlerMessage.includes('HOST_SECRET'), false)
      assert.ok(controller.state.requests[1].error)
    } finally { controller.dispose(); host.dispose() }
  } finally { runner.dispose() }
})
