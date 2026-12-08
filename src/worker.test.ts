import { assert, mockEditorHost, mockHost, mountWorker, test } from 'orca/testing'
import { createWorker } from './worker'
import { withServer } from '../tests/server'
import { MAX_RESPONSE_BYTES, type HttpResult } from './http/transport'
import { response } from '../tests/response-fixture'
import type { PluginBridgeApi } from 'orca/host'
import { createHistory } from '../editor/history'
import { createController } from '../editor/controller'
import type { ProjectEnvironments } from '../editor/project-environments'
import { createResponseStore, RESPONSE_RETENTION_MS } from './responses'
import { memoryStorage } from '../tests/response-fixture'
import type { OrcaWorkerApi } from 'orca/worker'
import { withProjectFixture } from '../tests/project-fixture'
import type { PreRequestContext } from './http/handler-contract'
import { requestCaptureText } from './http/request-variables'
import { requestViewText } from '../editor/request-view'

const answer: HttpResult = {
  ok: true, status: 200, statusText: 'OK', durationMs: 1,
  headers: [], body: 'hello', truncated: false
}

test('worker activation never sends a request on its own', async () => {
  let calls = 0
  const worker = await mountWorker(createWorker(async () => { calls++; return answer }))
  try {
    assert.equal(calls, 0)
    assert.deepEqual(worker.logs, [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('worker cleans expired unopened responses at startup and periodically, then stops scheduling at deactivation', async () => {
  const storage = memoryStorage()
  await createResponseStore(storage, () => Date.now() - RESPONSE_RETENTION_MS - 1).save('fixture', 'expired', response)
  const expired = Object.fromEntries(storage.values)
  const host = mockHost({ storage: expired })
  let tick!: () => Promise<void>
  let stopped = 0
  let calls = 0
  const module = createWorker(async () => { calls++; return answer }, (cleanup) => {
    tick = cleanup
    return () => { stopped++ }
  })
  let api!: OrcaWorkerApi
  const worker = await mountWorker({
    default(orca) { api = orca; module.default(orca) },
    deactivate: module.deactivate
  }, { host })
  try {
    await worker.request('http.response.read', { id: 'unrelated' })
    assert.deepEqual(host.data().storage, {})
    await worker.request('http.response.save', { id: 'recent', response })
    assert.deepEqual(host.data().storage, {})
    const key = Object.keys(expired)[0]
    // Simulate an old unopened record arriving while this worker is active.
    await api.storage.set(key, expired[key])
    await tick()
    assert.deepEqual(host.data().storage, {})
    assert.equal(stopped, 0)
    assert.equal(calls, 0)
    assert.deepEqual(worker.logs, [])
    assert.deepEqual(worker.refusals, [])
  } finally { await worker.deactivate() }
  assert.equal(stopped, 1)
})

test('the worker validates its input and passes only explicitly requested source to the transport', async () => {
  const sent: string[] = []
  const worker = await mountWorker(createWorker(async (source) => { sent.push(source); return answer }))
  try {
    const invalid = await worker.request('http.run', { source: 42 } as never)
    assert.equal(invalid.result.ok, false)
    assert.deepEqual(sent, [])
    const source = 'GET https://example.com'
    assert.deepEqual(await worker.request('http.run', { source }), { result: answer, history: 'unavailable' })
    assert.deepEqual(sent, [source])
    assert.deepEqual(worker.logs, [])
  } finally {
    await worker.deactivate()
  }
})

test('the real worker completes a request against a local test server', async () => {
  await withServer((_request, response) => response.end('worker response'), async (url) => {
    const worker = await mountWorker(createWorker())
    try {
      const output = await worker.request('http.run', { source: `GET ${url}` })
      assert.ok(output.result.ok)
      assert.equal(output.result.body, 'worker response')
      assert.equal(output.result.status, 200)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('a pre-request script resolves the bounded request once and never writes persistent History', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const sent: string[] = []
    const worker = await mountWorker(createWorker(async (source) => { sent.push(source); return answer }), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const scope = project.scope
      const preRequestContext: PreRequestContext = {
        globals: { host: 'global.fixture.test', id: 'global-id', globalOnly: 'global-value' },
        file: { host: 'file.fixture.test', id: 'file-id', fileOnly: 'file-value' },
        environment: {
          public: { host: 'public.fixture.test', id: 'public-id', token: 'public-token' },
          private: { host: 'private.fixture.test', token: 'private-token' }
        }
      }
      const source = [
        '# @no-log',
        '< {%',
        'request.variables.set("runOnly", "run-value");',
        'request.variables.set("id", "run-id");',
        'request.variables.set("envValue", request.environment.get("token"));',
        'if (request.variables.get("host") !== null) throw new Error("base values leaked");',
        '%}',
        'POST https://{{host}}/items/{{id}}?mode={{runOnly}}',
        'X-Env: {{envValue}}',
        'X-File: {{fileOnly}}',
        'X-Global: {{globalOnly}}',
        'Content-Type: application/json',
        '',
        '{"id":"{{id}}","token":"{{envValue}}"}',
        '> {% client.test("memory only", () => {}); %}'
      ].join('\n')
      const output = await worker.request('http.run', { source, scope, environment: 'development', preRequestContext })
      assert.deepEqual(output.result, answer)
      assert.equal(output.history, 'excluded')
      assert.deepEqual(output.request, {
        method: 'POST',
        url: 'https://file.fixture.test/items/run-id?mode=run-value',
        headers: [
          ['X-Env', 'private-token'], ['X-File', 'file-value'], ['X-Global', 'global-value'],
          ['Content-Type', 'application/json']
        ],
        body: '{"id":"run-id","token":"private-token"}\n'
      })
      assert.ok(output.request && output.requestVariables)
      const capture = requestCaptureText(output.request)
      assert.equal(requestViewText(capture, output.requestVariables, []), [
        'POST https://{{host}}/items/{{id}}?mode={{runOnly}}',
        'X-Env: {{envValue}}',
        'X-File: {{fileOnly}}',
        'X-Global: {{globalOnly}}',
        'Content-Type: application/json',
        '',
        '{"id":"{{id}}","token":"{{envValue}}"}\n'
      ].join('\n'))
      assert.equal(requestViewText(capture, output.requestVariables, output.requestVariables.map(() => true)), capture)
      assert.deepEqual(sent, [
        'POST https://file.fixture.test/items/run-id?mode=run-value\n' +
        'X-Env: private-token\nX-File: file-value\nX-Global: global-value\nContent-Type: application/json\n\n' +
        '{"id":"run-id","token":"private-token"}\n'
      ])
      assert.deepEqual(await worker.request('http.history.list', { scope }), [])
      assert.equal(Object.keys(host.data().storage).some((key) => key.startsWith('http-history.v1.')), false)

      const noScope = await worker.request('http.run', { source, preRequestContext })
      assert.equal(noScope.result.ok, false)
      assert.equal(sent.length, 1)
    } finally {
      await worker.deactivate()
    }
  })
})

test('pre-request results without substitutions show the literal request, and large results preserve the capture without mask metadata', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const largeAnswer = { ...answer, body: 'x'.repeat(MAX_RESPONSE_BYTES) }
    const worker = await mountWorker(createWorker(async () => largeAnswer), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const input = {
        scope: project.scope,
        preRequestContext: { globals: {}, file: {}, environment: { public: {}, private: {} } }
      }
      const literal = await worker.request('http.run', {
        ...input,
        source: '< {% request.variables.set("value", "unused"); %}\nGET https://fixture.test/items'
      })
      assert.deepEqual(literal.result, largeAnswer)
      assert.deepEqual(literal.requestVariables, [])

      const count = 2700
      const large = await worker.request('http.run', {
        ...input,
        source: '< {% request.variables.set("value", "x"); %}\nPOST https://fixture.test/items\n\n' + '{{value}}'.repeat(count)
      })
      assert.deepEqual(large.result, largeAnswer)
      assert.equal(large.request?.body, 'x'.repeat(count))
      assert.equal(large.requestVariables, undefined)
      assert.equal(large.history, 'not_saved')
    } finally {
      await worker.deactivate()
    }
  })
})

test('pre-request failures and origin changes never reach the transport', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    let calls = 0
    const worker = await mountWorker(createWorker(async () => { calls++; return answer }), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const context: PreRequestContext = {
        globals: {}, file: { host: 'fixture.test' },
        environment: { public: {}, private: {} }
      }
      const originChange = await worker.request('http.run', {
        scope: project.scope,
        source: '< {% request.variables.set("host", "other.test"); %}\nGET https://{{host}}/resource',
        preRequestContext: context
      })
      assert.equal(originChange.result.ok, false)
      assert.equal(originChange.result.message, 'Inline request script produced an invalid request. No request was sent.')
      const headerInjection = await worker.request('http.run', {
        scope: project.scope,
        source: '< {% request.variables.set("value", "safe\\nX-Injected: bad"); %}\nGET https://{{host}}/resource\nX-Value: {{value}}',
        preRequestContext: context
      })
      assert.equal(headerInjection.result.ok, false)
      const scriptFailure = await worker.request('http.run', {
        scope: project.scope,
        source: '< {% throw new Error("FICTIONAL_SECRET"); %}\nGET https://{{host}}/resource',
        preRequestContext: context
      })
      assert.equal(scriptFailure.result.ok, false)
      assert.equal(JSON.stringify(scriptFailure).includes('FICTIONAL_SECRET'), false)
      assert.equal(calls, 0)
      assert.deepEqual(await worker.request('http.history.list', { scope: project.scope }), [])
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('a workspace change after pre-script execution prevents the transport call', async () => {
  await withProjectFixture(async (root) => {
    let contextReads = 0
    let changedAt = Number.POSITIVE_INFINITY
    const host = mockHost({
      capabilities: ['workspace:read', 'storage:own'],
      results: {
        'workspace.readContext': () => ({
          workspaceId: ++contextReads >= changedAt ? 'changed' : 'fixture',
          branch: 'test', displayName: 'Fixture', terminals: []
        }),
        'workspace.list': () => ({
          workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
          truncated: false
        })
      }
    })
    let calls = 0
    const worker = await mountWorker(createWorker(async () => { calls++; return answer }), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      changedAt = contextReads + 3
      const output = await worker.request('http.run', {
        scope: project.scope,
        source: '< {% request.variables.set("id", "42"); %}\nGET https://fixture.test/{{id}}',
        preRequestContext: { globals: {}, file: {}, environment: { public: {}, private: {} } }
      })
      assert.equal(output.result.ok, false)
      assert.equal(output.result.message, 'The active project changed or is unavailable. No request was sent.')
      assert.equal(calls, 0)
      assert.equal(Object.keys(host.data().storage).some((key) => key.startsWith('http-history.v1.')), false)
    } finally {
      await worker.deactivate()
    }
  })
})

test('the editor runs a pre-script only on Run, shows its immutable transport capture, and keeps post-handler output in memory', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.private.env.json', { development: { token: 'old-token' } })
    let httpCalls = 0
    await withServer((request, response) => {
      httpCalls++
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ path: request.url }))
    }, async (url) => {
      const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
      host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
      host.respond('workspace.list', {
        workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
        truncated: false
      })
      let requests = 0
      const worker = await mountWorker(createWorker(), { host })
      const projectEnvironments: ProjectEnvironments = {
        read: (workspaceId, filePath) => worker.request('http.environments.read', { workspaceId, filePath }),
        onDidChange(listener) {
          listener('fixture')
          return { dispose() {} }
        }
      }
      const file = mockEditorHost({
        text: [
          `@host = ${new URL(url).host}`,
          '### Request',
          '< {% request.variables.set("path", request.environment.get("token")); %}',
          'GET http://{{host}}/items/{{path}}',
          '> {%',
          'client.test("response path", () => client.assert(response.body.path === "/items/old-token"));',
          'console.log("post-handler");',
          '%}'
        ].join('\n')
      })
      const controller = createController(
        file.orca.document!,
        (source, signal, scope, environment, variables, preRequestContext) => {
          requests++
          return worker.request('http.run', {
            source, ...(scope ? { scope } : {}), ...(environment ? { environment } : {}),
            ...(variables ? { variables } : {}), ...(preRequestContext ? { preRequestContext } : {})
          })
        },
        () => {},
        undefined,
        undefined,
        projectEnvironments,
        (input) => worker.request('http.handler.run', input)
      )
      try {
        await file.orca.document!.get()
        await controller.settled()
        assert.equal(requests, 0)
        assert.equal(httpCalls, 0)
        assert.deepEqual(file.edits, [])
        assert.ok(controller.state.workspaceScopeKey.startsWith('fixture:'))
        assert.deepEqual(controller.state.environments, ['file:development'])
        controller.setEnvironment('file:development')
        assert.equal(controller.state.environment, 'file:development')

        const scopeResult = await worker.request('http.environments.read', { workspaceId: 'fixture' })
        assert.ok(scopeResult.ok)
        await controller.run()
        assert.equal(requests, 1)
        assert.equal(controller.state.result?.ok, true, controller.state.message)
        assert.equal(httpCalls, 1)
        const capturedPreview = controller.state.requestPreview
        assert.equal(capturedPreview?.text, `GET http://${new URL(url).host}/items/old-token`)
        assert.equal(capturedPreview?.environment, 'development')
        assert.ok(capturedPreview?.variables)
        assert.equal(requestViewText(capturedPreview.text, capturedPreview.variables, []), 'GET http://{{host}}/items/{{path}}')
        assert.equal(
          requestViewText(capturedPreview.text, capturedPreview.variables, [false, true]),
          'GET http://{{host}}/items/old-token'
        )
        assert.deepEqual(controller.state.handlerOutput?.tests, [{ name: 'response path', status: 'passed' }])
        assert.deepEqual(controller.state.handlerOutput?.logs, ['post-handler'])
        assert.deepEqual(await worker.request('http.history.list', { scope: scopeResult.scope }), [])
        assert.equal(Object.keys(host.data().storage).some((key) => key.startsWith('http-history.v1.')), false)
        assert.deepEqual(file.edits, [])

        await write('http-client.private.env.json', { development: { token: 'new-token' } })
        await controller.reloadEnvironments()
        await controller.settled()
        assert.equal(requests, 1)
        assert.equal(httpCalls, 1)
        assert.equal(controller.state.requestPreview?.text, capturedPreview?.text)
        assert.equal(controller.state.requestPreview?.environment, capturedPreview?.environment)
        assert.deepEqual(controller.state.requestPreview?.variables, capturedPreview.variables)
        assert.equal(controller.state.stale, true)

        await controller.select(0)
        assert.equal(requests, 1)
        assert.deepEqual(controller.state.handlerOutput?.logs, ['post-handler'])
      } finally {
        controller.dispose()
        file.dispose()
        await worker.deactivate()
      }
    })
  })
})

test('explicit HTTP runs persist unique resolved request/response pairs only in their verified workspace', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const sent: string[] = []
    const worker = await mountWorker(createWorker(async (source) => {
      sent.push(source)
      return { ...answer, status: 503, statusText: 'Unavailable' }
    }), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const source = 'POST https://example.test/users?token=FICTIONAL_QUERY_SECRET\nAuthorization: Bearer FICTIONAL_REQUEST_SECRET\nContent-Type: application/json\n\n{"name":"Ada"}'
      const first = await worker.request('http.run', { source, scope: project.scope, environment: 'development' })
      const second = await worker.request('http.run', { source, scope: project.scope, environment: 'development' })
      assert.equal(first.result.ok, true)
      assert.equal(first.history, 'saved')
      assert.equal(second.history, 'saved')
      assert.ok(first.historyId)
      const handlerOutput = {
        tests: [{ name: 'saved test', status: 'passed' as const }],
        logs: ['FICTIONAL_HANDLER_SECRET'], truncated: false, stopped: false
      }
      assert.equal(await worker.request('http.history.output', {
        scope: project.scope, id: first.historyId, output: handlerOutput
      }), true)
      assert.deepEqual(sent, [source, source])

      const entries = await worker.request('http.history.list', { scope: project.scope })
      assert.equal(entries.length, 2)
      assert.notEqual(entries[0].id, entries[1].id)
      assert.equal(entries[0].status, 503)
      const beforeLookup = JSON.stringify(host.data().storage)
      assert.deepEqual(await worker.request('http.history.sameEndpoint', { scope: project.scope, id: first.historyId }), [second.historyId])
      await assert.rejects(worker.request('http.history.sameEndpoint', {
        scope: { ...project.scope, workspaceId: 'other-fixture' }, id: first.historyId
      }))
      assert.equal(JSON.stringify(host.data().storage), beforeLookup)
      assert.deepEqual(sent, [source, source])
      const detail = await worker.request('http.history.get', { scope: project.scope, id: first.historyId })
      assert.deepEqual(detail?.request, {
        method: 'POST', url: 'https://example.test/users?token=FICTIONAL_QUERY_SECRET',
        headers: [['Authorization', 'Bearer FICTIONAL_REQUEST_SECRET'], ['Content-Type', 'application/json']],
        body: '{"name":"Ada"}', environment: 'development'
      })
      assert.equal(detail?.response.status, 503)
      assert.deepEqual(detail?.handlerOutput, handlerOutput)
      assert.equal(JSON.stringify(host.data().storage['http-history.v1.index']).includes('FICTIONAL_HANDLER_SECRET'), false)
      assert.equal(JSON.stringify(worker.posts).includes('FICTIONAL_'), false)
      assert.equal(JSON.stringify(worker.logs).includes('FICTIONAL_'), false)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('the worker validates and persists occurrence metadata without affecting HTTP execution', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const sent: string[] = []
    const worker = await mountWorker(createWorker(async (source) => { sent.push(source); return answer }), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const source = 'GET https://example.test/items?q=Ada%20Smith\nX-Token: FICTITIOUS_TOKEN'
      const text = 'GET https://example.test/items?q=Ada%20Smith\nX-Token: FICTITIOUS_TOKEN'
      const variables = [
        { name: 'query', start: text.indexOf('Ada%20Smith'), length: 'Ada%20Smith'.length },
        { name: 'token', start: text.indexOf('FICTITIOUS_TOKEN'), length: 'FICTITIOUS_TOKEN'.length }
      ]
      const saved = await worker.request('http.run', { source, scope: project.scope, variables })
      assert.equal(saved.history, 'saved')
      const detail = await worker.request('http.history.get', { scope: project.scope, id: saved.historyId! })
      assert.deepEqual(detail?.request.variables, variables)

      const invalid = await worker.request('http.run', {
        source, scope: project.scope,
        variables: [{ name: 'token', start: text.length + 1, length: 4 }]
      })
      assert.equal(invalid.result.ok, true)
      assert.equal(invalid.history, 'saved')
      const legacy = await worker.request('http.history.get', { scope: project.scope, id: invalid.historyId! })
      assert.equal(legacy?.request.variables, undefined)
      assert.deepEqual(sent, [source, source])
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('both @no-log forms exclude every persistent field while body/header text is not a directive', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const worker = await mountWorker(createWorker(async () => answer), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      for (const marker of ['# @no-log', '// @no-log']) {
        const excluded = await worker.request('http.run', {
          source: `${marker}\nGET https://example.test/excluded`, scope: project.scope
        })
        assert.equal(excluded.history, 'excluded')
        assert.equal(excluded.historyId, undefined)
      }
      const included = await worker.request('http.run', {
        source: 'POST https://example.test/included\nX-Note: @no-log\n\n# @no-log',
        scope: project.scope
      })
      assert.equal(included.history, 'saved')
      const entries = await worker.request('http.history.list', { scope: project.scope })
      assert.equal(entries.length, 1)
      const detail = await worker.request('http.history.get', { scope: project.scope, id: entries[0].id })
      assert.equal(detail?.request.body, '# @no-log')
      assert.equal([...Object.keys(host.data().storage)].filter((key) => key.startsWith('http-history.v1.')).length, 2)
    } finally {
      await worker.deactivate()
    }
  })
})

test('non-HTTP outcomes and failed transport results never enter persistent history', async () => {
  await withProjectFixture(async (root) => {
    const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
    host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
    host.respond('workspace.list', {
      workspaces: [{ id: 'fixture', path: root, hostId: 'local', kind: 'folder', name: 'Fixture', branch: null }],
      truncated: false
    })
    const worker = await mountWorker(createWorker(async (source) => source.includes('/failed')
      ? { ok: false, code: 'network_error', message: 'Could not complete the HTTP request.' }
      : source === 'not a request'
        ? { ok: false, code: 'invalid_request', message: 'Invalid request.' }
        : answer), { host })
    try {
      const project = await worker.request('http.environments.read', { workspaceId: 'fixture' })
      assert.ok(project.ok)
      const invalid = await worker.request('http.run', { source: 'not a request', scope: project.scope })
      assert.equal(invalid.result.ok, false)
      const failed = await worker.request('http.run', { source: 'GET https://example.test/failed', scope: project.scope })
      assert.equal(failed.result.ok, false)
      assert.deepEqual(await worker.request('http.history.list', { scope: project.scope }), [])
      assert.equal(Object.keys(host.data().storage).some((key) => key.startsWith('http-history.v1.')), false)
    } finally {
      await worker.deactivate()
    }
  })
})

test('response bridge caches in memory only, ignores obsolete caller identities and never writes new disk records', async () => {
  const host = mockHost()
  let calls = 0
  const worker = await mountWorker(createWorker(async () => { calls++; return answer }), { host })
  try {
    const id = 'bridge/project-users'
    assert.deepEqual(await worker.request('http.response.read', { id }), { snapshot: null, entries: [] })
    const saved = await worker.request('http.response.save', { id, response: { ...response, cardSource: 'first card' } })
    assert.equal(Object.keys(host.data().storage).length, 0)
    const second = await worker.request('http.response.save', { id, response: { ...response, index: 1, cardSource: 'second card' } })
    assert.equal(second.entries.length, 2)
    assert.deepEqual(await worker.request('http.response.identify', { sources: ['first card', 'second card'] }),
      second.entries.map((entry) => entry.cardHash))
    assert.equal(Object.keys(host.data().storage).length, 0)
    assert.equal(await worker.request('http.response.matches', { source: response.source, hash: saved.snapshot!.requestHash }), true)
    assert.equal(calls, 0)
    assert.deepEqual(worker.logs, [])
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
    const next = await mountWorker(createWorker(), { host })
    try {
      const restored = await next.request('http.response.read', { id })
      assert.equal(restored.snapshot, null)
      assert.deepEqual(restored.entries, [])
      assert.equal(await next.request('http.response.get', { id, key: saved.snapshot!.cardHash! }), null)
      await next.request('http.response.clear', { id })
      assert.equal((await next.request('http.response.read', { id })).snapshot, null)
      assert.deepEqual(host.data().storage, {})
      assert.deepEqual(next.refusals, [])
    } finally {
      await next.deactivate()
    }
  } finally {
    await worker.deactivate()
  }
})

test('response bridge rejects malformed input and never sends it to the transport', async () => {
  let calls = 0
  const worker = await mountWorker(createWorker(async () => { calls++; return answer }))
  try {
    await assert.rejects(worker.request('http.response.save', { id: 'valid', response: { source: 42 } } as never))
    await assert.rejects(worker.request('http.response.get', { id: 'valid', key: '../other' }))
    await assert.rejects(worker.request('http.response.identify', { sources: [42] } as never))
    assert.equal(await worker.request('http.response.matches', { source: null, hash: [] } as never), false)
    assert.equal(calls, 0)
    assert.deepEqual(worker.logs, [])
  } finally {
    await worker.deactivate()
  }
})

test('editor history adapter restores through the worker bridge without automatic HTTP or edits', async () => {
  const host = mockHost()
  let calls = 0
  const worker = await mountWorker(createWorker(async () => { calls++; return answer }), { host })
  const plugin = {
    request: (name: string, input: unknown) => worker.request(name as never, input as never)
  } as unknown as PluginBridgeApi
  const file = mockEditorHost({ text: '### Example\nGET https://example.com\n### Second\nGET https://example.test/second' })
  const cache = createHistory(plugin)
  const run = (source: string) => worker.request('http.run', { source })
  let controller = createController(file.orca.document!, run, () => {}, undefined, cache)
  try {
    await file.orca.document!.get()
    await controller.settled()
    assert.equal(calls, 0)
    await controller.run()
    await controller.run(1)
    controller.dispose()
    controller = createController(file.orca.document!, run, () => {}, undefined, cache)
    await file.orca.document!.get()
    await controller.settled()
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.responseTitle, 'Second')
    await controller.select(0)
    assert.equal(controller.state.responseTitle, 'Example')
    assert.deepEqual(controller.state.result, answer)
    assert.equal(calls, 2)
    assert.deepEqual(file.edits, [])
    assert.deepEqual(worker.refusals, [])
    assert.deepEqual(worker.logs, [])
  } finally {
    controller.dispose()
    file.dispose()
    await worker.deactivate()
  }
})
