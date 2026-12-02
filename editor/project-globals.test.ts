import { assert, mockEditorHost, mockHost, mountWorker, test } from 'orca/testing'
import type { EditorDocumentApi, OrcaFrameApi } from 'orca/frame'
import type { PluginBridgeApi } from 'orca/host'
import { createController } from './controller'
import { createProjectEnvironments } from './project-environments'
import { createProjectGlobals, type ProjectGlobals } from './project-globals'
import { createWorker } from '../src/worker'
import { createHandlerRunner } from '../src/http/handlers'
import { createProjectGlobals as createStore } from '../src/project-globals'
import type { GlobalChange } from '../src/http/global-contract'
import type { HandlerResult } from '../src/http/handler-contract'
import { executeRequest, type HttpResult } from '../src/http/transport'
import { withProjectFixture } from '../tests/project-fixture'
import { withServer } from '../tests/server'
import { environmentCollection } from '../src/http/environments'

const scope = { workspaceId: 'fixture', rootKey: 'a'.repeat(64) }
const handler = `> {%
client.global.set("releasesUrl", response.body.contentUrls.releases);
client.global.set("playlistsUrl", response.body.contentUrls.playlists);
client.global.set("videosUrl", response.body.contentUrls.videos);
%}`
const answer = (round = 1): HttpResult => ({
  ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], truncated: false,
  body: JSON.stringify({ contentUrls: {
    releases: `https://fixture-${round}.test/releases`,
    playlists: `https://fixture-${round}.test/playlists`, videos: `https://fixture-${round}.test/videos`
  } })
})

// Independent document subscriptions model two simultaneously open files.
// mockEditorHost itself intentionally supports only one global frame at a time.
function document(text: string) {
  const listeners = new Set<Parameters<EditorDocumentApi['onDidChange']>[0]>()
  const send = (listener: Parameters<EditorDocumentApi['onDidChange']>[0]) =>
    listener({ content: { kind: 'text', text }, readOnly: false } as never)
  return {
    onDidChange(listener: Parameters<EditorDocumentApi['onDidChange']>[0]) {
      listeners.add(listener)
      send(listener)
      return { dispose() { listeners.delete(listener) } }
    },
    replace(value: string) { text = value; for (const listener of listeners) send(listener) }
  }
}

function sharedStore() {
  const listeners = new Set<(change: GlobalChange) => void>()
  const store = createStore((change) => { for (const listener of listeners) listener(change) })
  const api: ProjectGlobals = {
    async read(scope, signal) { signal.throwIfAborted(); return store.read(scope) },
    async write(scope, variables, signal) { signal.throwIfAborted(); return store.write(scope, variables) },
    onDidChange(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener) } } }
  }
  const project = {
    async read() { return { ok: true as const, root: '/fixture', scope, collection: environmentCollection({ demo: {}, other: {} }, {}, true, false) } },
    onDidChange(callback: (id: string | null) => void) { callback(scope.workspaceId); return { dispose() {} } }
  }
  return { store, api, project }
}

test('changing or removing the temporary location does not persist an identity or clear workspace globals', async () => {
  const shared = sharedStore()
  shared.store.write(scope, { url: 'https://fixture.test/from-session' })
  const source = document('# @http-file service/requests.http\n### Consumer\nGET {{url}}')
  let calls = 0
  const controller = createController(source, async () => { calls++; return answer() }, () => {},
    undefined, undefined, shared.project, undefined, shared.api)
  try {
    await controller.settled()
    controller.setEnvironment('demo')
    for (const directive of ['# @http-file another/requests.http\n', '']) {
      source.replace(`${directive}### Consumer\nGET {{url}}`)
      await controller.settled()
      assert.equal(controller.state.requests[0].request?.url, 'https://fixture.test/from-session')
      assert.equal(controller.state.environment, 'demo')
      assert.equal(controller.state.responseId, null)
      assert.equal(shared.store.read(scope).variables.url, 'https://fixture.test/from-session')
    }
    assert.equal(calls, 0)
  } finally { controller.dispose() }
})

test('separate files share session URLs without JSON writes or automatic HTTP, while explicit Runs enter workspace history', async () => {
  await withProjectFixture(async (root, write) => {
    await withServer((request, response) => {
      const base = `http://${request.headers.host}`
      response.setHeader('Content-Type', 'application/json')
      response.end(request.url === '/config' ? JSON.stringify({ contentUrls: {
        releases: `${base}/releases`, playlists: `${base}/playlists`, videos: `${base}/videos`
      } }) : '{"ok":true}')
    }, async (url) => {
      // The only configuration file is a fictional, unchanged public fixture.
      const config = { demo: { host: url.slice('http://'.length) } }
      await write('http-client.env.json', config)
      const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
      host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
      host.respond('workspace.list', { workspaces: [{
        id: 'fixture', kind: 'folder', name: 'Fixture', path: root, branch: null, hostId: 'local'
      }], truncated: false, statusTruncated: false })
      let worker = await mountWorker(createWorker(), { host })
      let delivered = 0
      const changes = new Set<(change: GlobalChange) => void>()
      const bridge = {
        async request(name: string, input: unknown) {
          const output = await worker.request(name as never, input as never)
          while (delivered < worker.posts.length) {
            const post = worker.posts[delivered++]
            if (post.event === 'http.globals.changed') for (const listener of changes) listener(post.payload as GlobalChange)
          }
          return output
        },
        on(_event: string, listener: (change: GlobalChange) => void) {
          changes.add(listener)
          return { dispose() { changes.delete(listener) } }
        }
      } as unknown as PluginBridgeApi
      const provider = () => createProjectEnvironments({
        host: { call: async () => ({ workspaceId: 'fixture' }) }, plugin: bridge, on: () => ({ dispose() {} })
      } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>)
      const sent: string[] = []
      const make = (doc: Pick<EditorDocumentApi, 'onDidChange'>) => createController(doc,
        (source, _signal, scope) => { sent.push(source); return bridge.request('http.run', { source, scope }) },
        () => {}, undefined, undefined, provider(),
        (input) => bridge.request('http.handler.run', input), createProjectGlobals(bridge))
      const source = `GET http://{{host}}/config\nAccept: application/json\n\n${handler}`
      let file = mockEditorHost({ text: source })
      let controller = make(file.orca.document!)
      try {
        await file.orca.document!.get()
        await controller.settled()
        controller.setEnvironment('file:demo')
        await controller.settled()
        assert.deepEqual(sent, [])
        await controller.run()
        assert.equal(controller.state.handlerMessage, '')
        assert.equal(sent.length, 1)
        controller.dispose()
        file.dispose()
        file = mockEditorHost({ text: 'GET {{releasesUrl}}\n### Playlists\nGET {{playlistsUrl}}\n### Videos\nGET {{videosUrl}}' })
        controller = make(file.orca.document!)
        await file.orca.document!.get()
        await controller.settled()
        assert.equal(controller.state.responseId, null)
        assert.deepEqual(controller.state.requests.map((block) => block.request?.url), [
          `${url}/releases`, `${url}/playlists`, `${url}/videos`
        ])
        assert.equal(sent.length, 1)
        await controller.run(0)
        assert.equal(sent.length, 2)
        assert.ok(controller.state.requestPreview?.text.includes(`${url}/releases`))
        await controller.select(1)
        await controller.reloadEnvironments()
        await controller.settled()
        assert.equal(controller.state.requests[2].request?.url, `${url}/videos`)
        assert.equal(sent.length, 2)
        assert.deepEqual(file.edits, [])
        const keys = Object.keys(host.data().storage)
        assert.equal(keys.filter((key) => key.startsWith('http-history.v1.entry.')).length, 2)
        assert.equal(keys.every((key) => key.startsWith('http-history.v1.') || key.startsWith('environment-preference.workspace.')), true)
        assert.equal(JSON.stringify(host.data().storage).includes('releasesUrl'), false)
        assert.deepEqual(worker.logs, [])
        assert.equal(JSON.stringify(worker.posts).includes('releasesUrl'), false)
        // A worker restart resets the session. An already open editor must not
        // send its cached URLs even when it missed every notification.
        await worker.deactivate()
        worker = await mountWorker(createWorker(), { host })
        delivered = 0
        await controller.run(0)
        assert.ok(controller.state.requests[0].error?.includes('Unresolved variable'))
        assert.equal(sent.length, 2)
        assert.equal(Object.keys(host.data().storage).filter((key) => key.startsWith('http-history.v1.entry.')).length, 2)
      } finally {
        controller.dispose()
        file.dispose()
        await worker.deactivate()
      }
    })
  })
})

test('a previously open consumer refreshes on metadata events and preserves old Request captures after another file updates globals', async () => {
  const shared = sharedStore()
  const runner = createHandlerRunner()
  const producerDoc = document(`GET https://fixture.test/config\n\n${handler}`)
  const consumerDoc = document('GET {{releasesUrl}}')
  let round = 0
  let requests = 0
  const producer = createController(producerDoc, async () => answer(++round), () => {}, undefined, undefined, shared.project, runner.run, shared.api)
  const consumer = createController(consumerDoc, async () => { requests++; return answer() }, () => {}, undefined, undefined, shared.project, runner.run, shared.api)
  try {
    await producer.settled()
    await consumer.settled()
    assert.ok(consumer.state.requests[0].error)
    await producer.run()
    await consumer.settled()
    assert.equal(consumer.state.requests[0].request?.url, 'https://fixture-1.test/releases')
    assert.equal(requests, 0)
    await consumer.run()
    const captured = consumer.state.requestPreview
    await producer.run()
    await consumer.settled()
    assert.equal(consumer.state.requests[0].request?.url, 'https://fixture-2.test/releases')
    assert.equal(consumer.state.responses[0]?.stale, true)
    assert.equal(consumer.state.stale, true)
    assert.deepEqual(consumer.state.requestPreview, captured)
    assert.equal(requests, 1)
    producerDoc.replace(`GET https://fixture.test/config\n\n${handler}\n`)
    await producer.settled()
    consumer.setEnvironment('demo')
    await consumer.settled()
    await consumer.reloadEnvironments()
    await consumer.settled()
    assert.equal(consumer.state.requests[0].request?.url, 'https://fixture-2.test/releases')
    consumerDoc.replace('GET {{videosUrl}}')
    await consumer.settled()
    assert.equal(consumer.state.requests[0].request?.url, 'https://fixture-2.test/videos')
    assert.equal(requests, 1)
  } finally { producer.dispose(); consumer.dispose(); runner.dispose() }
})

test('read failures clear local caches and block Run rather than sending stale globals', async () => {
  const shared = sharedStore()
  shared.store.write(scope, { releasesUrl: 'https://fixture.test/releases' })
  let fail = false
  let requests = 0
  const api = { ...shared.api, async read(scope, signal) {
    if (fail) throw new Error('FICTIONAL_HOST_SECRET')
    return shared.api.read(scope, signal)
  } } as ProjectGlobals
  const controller = createController(document('GET {{releasesUrl}}'), async () => { requests++; return answer() }, () => {},
    undefined, undefined, shared.project, undefined, api)
  try {
    await controller.settled()
    assert.ok(controller.state.requests[0].request)
    fail = true
    await controller.run()
    assert.equal(requests, 0)
    assert.ok(controller.state.requests[0].error)
    assert.equal(controller.state.globalsMessage.includes('FICTIONAL_HOST_SECRET'), false)
    fail = false
    await controller.reloadEnvironments()
    await controller.settled()
    await controller.run()
    assert.equal(requests, 1)
  } finally { controller.dispose() }
})

test('cancelled, edited and closed producer frames cannot publish late handler results into a shared project', async () => {
  for (const action of ['source', 'environment', 'reload', 'cancel', 'close']) {
    const shared = sharedStore()
    const doc = document(`GET https://fixture.test/config\n\n${handler}`)
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    let finish!: (result: HandlerResult) => void
    let writes = 0
    const api: ProjectGlobals = { ...shared.api,
      write(scope, values, signal) { writes++; return shared.api.write(scope, values, signal) } }
    const controller = createController(doc, async () => answer(), () => {}, undefined, undefined, shared.project,
      () => { entered(); return new Promise((resolve) => { finish = resolve }) }, api)
    try {
      await controller.settled()
      const pending = controller.run()
      await started
      if (action === 'source') doc.replace(`GET https://fixture.test/config\n\n${handler}\n`)
      if (action === 'environment') controller.setEnvironment('demo')
      if (action === 'reload') await controller.reloadEnvironments()
      if (action === 'cancel') controller.cancel()
      if (action === 'close') controller.dispose()
      finish({ ok: true, variables: { releasesUrl: 'https://late.test' } })
      await pending
      await controller.settled()
      assert.equal(writes, 0)
      assert.deepEqual(shared.store.read(scope).variables, {})
    } finally { controller.dispose() }
  }
})

test('two producers merge assignments instead of replacing the other file session snapshot', async () => {
  const shared = sharedStore()
  const first = createController(document('GET https://fixture.test/a\n> {% first %}'), async () => answer(), () => {},
    undefined, undefined, shared.project, async () => ({ ok: true, variables: { firstUrl: 'https://a.test' } }), shared.api)
  const second = createController(document('GET https://fixture.test/b\n> {% second %}'), async () => answer(), () => {},
    undefined, undefined, shared.project, async () => ({ ok: true, variables: { secondUrl: 'https://b.test' } }), shared.api)
  try {
    await Promise.all([first.settled(), second.settled()])
    await Promise.all([first.run(), second.run()])
    assert.deepEqual(shared.store.read(scope).variables, { firstUrl: 'https://a.test', secondUrl: 'https://b.test' })
  } finally { first.dispose(); second.dispose() }
})

test('a random-number response becomes a string global and a separate file echoes it only after manual Run', async () => {
  const shared = sharedStore()
  const runner = createHandlerRunner()
  const hits: string[] = []
  try {
    await withServer((request, response) => {
      hits.push(request.url!)
      response.setHeader('Content-Type', 'application/json')
      const randomNumber = new URL(request.url!, 'http://fixture').searchParams.get('randomNumber')
      response.end(request.url === '/random' ? '[742]' : JSON.stringify({ args: { randomNumber } }))
    }, async (url) => {
      const producer = createController(document(`GET ${url}/random
> {%
  if (response.status !== 200 || !Array.isArray(response.body) ||
      !Number.isInteger(response.body[0])) throw new Error("Invalid random number.");
  client.global.set("randomNumber", String(response.body[0]));
%}`), executeRequest, () => {}, undefined, undefined, shared.project, runner.run, shared.api)
      const consumer = createController(document(`GET ${url}/echo?randomNumber={{randomNumber}}`), executeRequest, () => {},
        undefined, undefined, shared.project, runner.run, shared.api)
      try {
        await producer.settled()
        await consumer.settled()
        assert.deepEqual(hits, [])
        await producer.run()
        await consumer.settled()
        assert.deepEqual(hits, ['/random'])
        assert.equal(shared.store.read(scope).variables.randomNumber, '742')
        await consumer.run()
        assert.deepEqual(hits, ['/random', '/echo?randomNumber=742'])
        assert.ok(consumer.state.result?.ok)
        assert.deepEqual(JSON.parse(consumer.state.result.body), { args: { randomNumber: '742' } })
      } finally { producer.dispose(); consumer.dispose() }
    })
  } finally { runner.dispose() }
})
