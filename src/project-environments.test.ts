import { assert, mockEditorHost, mockHost, mountWorker, test } from 'orca/testing'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { discoverProjectEnvironments, readProjectEnvironments } from './project-environments'
import type { OrcaWorkerApi } from 'orca/worker'
import { environmentVariables, MAX_ENV_FILE_BYTES } from './http/environments'
import { withProjectFixture } from '../tests/project-fixture'
import { createWorker } from './worker'
import { createController } from '../editor/controller'
import { executeRequest } from './http/transport'
import { createProjectEnvironments } from '../editor/project-environments'
import { createEnvironmentPreferences } from '../editor/environment-preference'
import type { OrcaFrameApi } from 'orca/frame'

test('a document inside a project keeps listing root private environments without document metadata', async () => {
  await withProjectFixture(async (root, write) => {
    await write('.gitignore', 'http-client.private.env.json\n')
    await write('http-client.private.env.json', { development: { host: 'fixture.test', token: 'FAKE_ROOT_TOKEN' } })
    const content = '### App config\nGET https://{{host}}/app.json\nX-Token: {{token}}'
    const path = 'docs/http/app-config.http'
    await write(path, content)
    const host = hostFor(root)
    let calls = 0
    const worker = await mountWorker(createWorker(async () => {
      calls++
      throw new Error('Discovery must not send HTTP.')
    }), { host })
    const editor = mockEditorHost({ text: content })
    const requests: Array<{ workspaceId: string; filePath: string | null }> = []
    const project = createProjectEnvironments({
      host: { call: async () => ({ workspaceId: 'fixture' }) },
      on: () => ({ dispose() {} }),
      plugin: {
        request(name: string, input: { workspaceId: string; filePath: string | null }) {
          if (name === 'http.environments.read') requests.push(input)
          return worker.request(name as never, input as never)
        }
      }
    } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>)
    const controller = createController(editor.orca.document!, async () => {
      calls++
      throw new Error('Must not execute.')
    }, () => {}, undefined, undefined, project)
    try {
      await editor.orca.document!.get()
      await controller.settled()
      assert.deepEqual(controller.state.environments, ['file:development'])
      controller.setEnvironment('file:development')
      await controller.settled()
      const savedPreferences = structuredClone(host.data().storage)
      editor.replace(content)
      await editor.orca.document!.get()
      await controller.settled()
      assert.deepEqual(controller.state.environmentOptions.map(({ id, name }) => ({ id, name })), [
        { id: 'file:development', name: 'development' }
      ])
      assert.equal(controller.state.environmentRoot, root)
      assert.equal(controller.state.environment, 'file:development')
      controller.setEnvironment('file:development')
      await controller.reloadEnvironments()
      await controller.settled()
      assert.equal(controller.state.environment, 'file:development')
      assert.equal(controller.state.requests[0].request?.url, 'https://fixture.test/app.json')
      assert.deepEqual(requests.map(({ filePath }) => filePath), [null, null])
      assert.equal(calls, 0)
      assert.deepEqual(editor.edits, [])
      assert.deepEqual(host.data().storage, savedPreferences)
      assert.equal(JSON.stringify(savedPreferences).includes('FAKE_ROOT_TOKEN'), false)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      controller.dispose()
      editor.dispose()
      await worker.deactivate()
    }
  })
})

test('failed root JSON discovery reports the searched root without returning private values', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.private.env.json', '{"fixture":"FAKE_PRIVATE_PARSE_FRAGMENT"')
    const worker = await mountWorker(createWorker(), { host: hostFor(root) })
    try {
      const result = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: null })
      assert.equal(result.ok, false)
      assert.equal(result.root, root)
      assert.equal(JSON.stringify(result).includes('FAKE_PRIVATE_PARSE_FRAGMENT'), false)
    } finally { await worker.deactivate() }
  })
})

test('without a declared location only root public/private JSON is read, never parent or nested definitions', async () => {
  await withProjectFixture(async (root, write, base) => {
    await writeFile(join(base, 'http-client.env.json'), '{"outside":{"token":"NEVER_READ"}}')
    await write('http-client.env.json', { demo: { host: 'root.test', message: 'public' }, publicOnly: { host: 'public.test' } })
    await write('http-client.private.env.json', { demo: { token: 'FAKE_ROOT', message: 'private' }, privateOnly: { host: 'private.test' } })
    await write('service/http-client.env.json', 'INVALID_NESTED_JSON_MUST_NOT_BE_READ')
    await write('service/http-client.private.env.json', { sibling: { token: 'NEVER_READ' } })
    await write('service/requests.http', 'THIS_DOCUMENT_MUST_NOT_BE_READ')
    const collection = await discoverProjectEnvironments(root)
    assert.deepEqual(collection.options?.map((option) => [option.name, option.group, option.directory]), [
      ['demo', 'For File', '.'], ['privateOnly', 'For File', '.'], ['publicOnly', 'For File', '.']
    ])
    assert.deepEqual({ ...environmentVariables(collection, 'file:demo') }, {
      host: 'root.test', message: 'private', token: 'FAKE_ROOT'
    })
    assert.equal(JSON.stringify(collection).includes('NEVER_READ'), false)
    assert.equal(JSON.stringify(collection).includes('THIS_DOCUMENT'), false)
    // An explicit location searches that directory and its ancestors only.
    await assert.rejects(() => discoverProjectEnvironments(root, 'service/requests.http'), /Invalid environment JSON/)
  })
})

test('root-only mode remains empty without root JSON and preserves cancellation and JSON limits', async () => {
  await withProjectFixture(async (root, write) => {
    await write('service/http-client.env.json', { nested: { host: 'nested.test' } })
    assert.deepEqual((await discoverProjectEnvironments(root, null)).names, [])
    const cancelled = new AbortController()
    cancelled.abort()
    await assert.rejects(() => discoverProjectEnvironments(root, null, cancelled.signal))
    await write('http-client.env.json', '{"fixture":"SENSITIVE_PARSE_FRAGMENT"')
    await assert.rejects(() => discoverProjectEnvironments(root, null), (error: Error) => !error.message.includes('SENSITIVE_PARSE_FRAGMENT'))
    await write('http-client.env.json', ' '.repeat(MAX_ENV_FILE_BYTES + 1))
    await assert.rejects(() => discoverProjectEnvironments(root, null), /256 KiB/)
  })
})

test('root-only discovery honors internal config links and rejects external ones without scanning child directories', async () => {
  await withProjectFixture(async (root, write, base) => {
    await write('config/http-client.env.json', { demo: { host: 'internal.test' } })
    await symlink('config/http-client.env.json', join(root, 'http-client.env.json'))
    assert.equal(environmentVariables(await discoverProjectEnvironments(root, null), 'file:demo').host, 'internal.test')
    await writeFile(join(base, 'http-client.private.env.json'), '{"outside":{"token":"NEVER_READ"}}')
    await symlink(join(base, 'http-client.private.env.json'), join(root, 'http-client.private.env.json'))
    await assert.rejects(() => discoverProjectEnvironments(root, null), /inside/)
  })
})

test('root environment discovery works through editor and worker without a directive, automatic HTTP, preference storage or edits', async () => {
  await withProjectFixture(async (root, write) => {
    const source = '### Root request\nGET https://{{host}}\nX-Token: {{token}}'
    await write('http-client.env.json', { demo: { host: 'public.test' } })
    await write('http-client.private.env.json', { demo: { host: 'private.test', token: 'FAKE_ROOT' } })
    await write('nested/http-client.env.json', 'INVALID_NESTED_JSON')
    let calls = 0
    const host = hostFor(root)
    const worker = await mountWorker(createWorker(async (source) => {
      calls++
      assert.equal(source, 'GET https://private.test\nX-Token: FAKE_ROOT')
      return { ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], body: 'fixture', truncated: false }
    }), { host })
    const editor = mockEditorHost({ text: source })
    const paths: (string | null)[] = []
    const controller = createController(editor.orca.document!,
      (source, _signal, scope) => worker.request('http.run', { source, scope }), () => {}, undefined, undefined, {
        read(workspaceId, filePath, signal) {
          paths.push(filePath)
          return worker.request('http.environments.read', { workspaceId, filePath }, { signal })
        },
        onDidChange(listener) { listener('fixture'); return { dispose() {} } }
      })
    try {
      await editor.orca.document!.get()
      await controller.settled()
      assert.deepEqual(paths, [null])
      assert.deepEqual(controller.state.environments, ['file:demo'])
      controller.setEnvironment('file:demo')
      await controller.reloadEnvironments()
      await controller.settled()
      assert.equal(controller.state.environment, 'file:demo')
      assert.equal(calls, 0)
      assert.deepEqual(host.data().storage, {})
      assert.deepEqual(editor.edits, [])
      assert.equal(editor.text, source)
      for (const invalid of ['', '../secret.http', '/absolute.http', 42, {}]) {
        assert.equal((await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: invalid } as never)).ok, false)
      }
      await controller.run()
      assert.equal(calls, 1)
      assert.ok(controller.state.result?.ok)
      host.respond('workspace.readContext', { workspaceId: 'another', branch: 'test', displayName: 'Other', terminals: [] })
      await controller.run()
      assert.equal(calls, 1)
      assert.equal(controller.state.result?.ok, false)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      controller.dispose()
      editor.dispose()
      await worker.deactivate()
    }
  })
})

test('For File combines nearest public/private definitions, exposes union of environments and stops at project root', async () => {
  await withProjectFixture(async (root, write, base) => {
    await writeFile(join(base, 'http-client.env.json'), '{"outside":{"secret":"NEVER_READ"}}')
    await write('http-client.env.json', { dev: { host: 'root.test', shared: 'root' }, production: { host: 'production.test' } })
    await write('service/http-client.private.env.json', { dev: { token: 'FAKE_LOCAL', host: 'private.test' }, privateOnly: { token: 'FAKE_ONLY' } })
    await write('service/requests.http', 'GET https://{{host}}')
    const collection = await discoverProjectEnvironments(root, 'service/requests.http')
    assert.deepEqual(collection.options?.map((option) => option.name), ['dev', 'privateOnly', 'production'])
    assert.ok(collection.options?.every((option) => option.group === 'For File'))
    assert.deepEqual({ ...environmentVariables(collection, 'file:dev') }, { host: 'private.test', shared: 'root', token: 'FAKE_LOCAL' })
    assert.equal(JSON.stringify(collection).includes('NEVER_READ'), false)
  })
})

test('declared discovery reports ordered ancestors and exact contributing files, including empty JSON', async () => {
  await withProjectFixture(async (root, write) => {
    await write('service/deep/.keep', '')
    await write('service/http-client.env.json', { demo: { host: 'nearest.test' } })
    await write('http-client.env.json', { demo: { host: 'not-used.test' }, rootOnly: {} })
    await write('http-client.private.env.json', { demo: { token: 'FAKE_PRIVATE_VALUE' } })
    const collection = await discoverProjectEnvironments(root, 'service/deep/not-read.http')
    assert.deepEqual(collection.discovery?.directories, ['service/deep', 'service', '.'])
    assert.equal(collection.discovery?.filePath, 'service/deep/not-read.http')
    assert.deepEqual(collection.options?.find((item) => item.name === 'demo')?.files, [
      'service/http-client.env.json', 'http-client.private.env.json'
    ])
    assert.deepEqual(collection.options?.find((item) => item.name === 'demo')?.sources, [
      { kind: 'public', path: 'service/http-client.env.json' },
      { kind: 'private', path: 'http-client.private.env.json' }
    ])
    assert.equal(collection.discovery?.files.length, 3)
    assert.ok(collection.discovery?.files.every((file) => file.loaded))
    assert.equal(JSON.stringify(collection.discovery).includes('FAKE_PRIVATE_VALUE'), false)
    await write('service/deep/http-client.env.json', {})
    const empty = await discoverProjectEnvironments(root, 'service/deep/not-read.http')
    assert.ok(empty.discovery?.files.some((file) => file.path === 'service/deep/http-client.env.json'))
  })
})

test('public and private provenance collapses aliases to the same canonical file', async () => {
  await withProjectFixture(async (root, write) => {
    await write('config/shared.json', { demo: { host: 'fixture.test' } })
    await symlink('config/shared.json', join(root, 'http-client.env.json'))
    await symlink('config/shared.json', join(root, 'http-client.private.env.json'))
    const collection = await discoverProjectEnvironments(root)
    const demo = collection.options?.find((option) => option.name === 'demo')
    assert.deepEqual(demo?.sources, [
      { kind: 'public', path: 'config/shared.json' },
      { kind: 'private', path: 'config/shared.json' }
    ])
    assert.deepEqual(demo?.files, ['config/shared.json'])
  })
})

test('worker and editor load 500 environments from a large formatted file and persist the last option', async () => {
  await withProjectFixture(async (root, write) => {
    const parameters = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`p${index}`, index]))
    const singleFile = Object.fromEntries(Array.from({ length: 500 }, (_, index) => {
      const suffix = String(index).padStart(3, '0')
      return [`env-${suffix}`, { host: `env-${suffix}.http-deck.fixture.test`, marker: `FAKE_VALUE_${suffix}`, ...parameters }]
    }))
    const formatted = JSON.stringify(singleFile, null, 2)
    assert.ok(Buffer.byteLength(formatted) >= 112_825)
    await write('http-client.env.json', formatted)
    const host = hostFor(root)
    const worker = await mountWorker(createWorker(), { host })
    const editor = mockEditorHost({ text: 'GET https://{{host}}/{{marker}}' })
    const plugin = {
      request: (name: string, input: unknown) => worker.request(name as never, input as never),
      on: () => ({ dispose() {} })
    }
    const project = createProjectEnvironments({
      host: { call: async () => ({ workspaceId: 'fixture' }) },
      on: () => ({ dispose() {} }),
      plugin
    } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>)
    const calls: string[] = []
    const controller = createController(editor.orca.document!, async (source) => {
      calls.push(source)
      return { ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], body: 'fixture', truncated: false }
    }, () => {}, undefined, undefined, project, undefined, undefined, createEnvironmentPreferences(plugin as never))
    try {
      await editor.orca.document!.get()
      await controller.settled()
      assert.equal(controller.state.environmentOptions.length, 500)
      const lastOption = controller.state.environmentOptions[499]
      assert.equal(lastOption.name, 'env-499')
      assert.equal(lastOption.id, 'file:env-499')
      controller.setEnvironment(lastOption.id)
      await controller.settled()
      assert.equal(controller.state.requests[0].request?.url, 'https://env-499.http-deck.fixture.test/FAKE_VALUE_499')
      await controller.run()
      assert.deepEqual(calls, ['GET https://env-499.http-deck.fixture.test/FAKE_VALUE_499'])

      const readCombined = async (count: number) => {
        const variables = Object.fromEntries(Array.from({ length: count }, (_, index) => [`v${index}`, 'x']))
        for (const [prefix, file] of [['public', 'http-client.env.json'], ['private', 'http-client.private.env.json']]) {
          await write(file, Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`${prefix}-${index}`, variables])))
        }
        return { variables, result: await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: null }) }
      }
      const { variables, result: combined } = await readCombined(15)
      assert.equal(combined.ok, true)
      if (combined.ok) {
        assert.equal(combined.collection.options?.length, 500)
        assert.deepEqual({ ...combined.collection.public['file:public-249'] }, variables)
        assert.deepEqual({ ...combined.collection.private['file:private-249'] }, variables)
      }
      const { result: oversized } = await readCombined(20)
      assert.equal(oversized.ok, false)
      if (!oversized.ok) assert.match(oversized.message, /192 KiB bridge limit/)
      assert.equal(JSON.stringify(host.data().storage).includes('file:env-499'), true)
      assert.equal(calls.length, 1)
      assert.deepEqual(editor.edits, [])
      assert.deepEqual(worker.logs, [])
    } finally {
      controller.dispose()
      editor.dispose()
      await worker.deactivate()
    }
  })
})

test('an explicit external or missing directory fails without falling back to root configurations', async () => {
  await withProjectFixture(async (root, write, base) => {
    await write('http-client.env.json', { demo: { token: 'ROOT_MUST_NOT_BE_RETURNED' } })
    await mkdir(join(base, 'outside'))
    await writeFile(join(base, 'outside', 'http-client.env.json'), 'SENSITIVE_EXTERNAL_FRAGMENT')
    await symlink(join(base, 'outside'), join(root, 'linked'))
    const worker = await mountWorker(createWorker(), { host: hostFor(root) })
    try {
      for (const filePath of ['linked/requests.http', 'missing/requests.http', '{{location}}.http', '../requests.http']) {
        const result = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath })
        assert.equal(result.ok, false)
        assert.equal(JSON.stringify(result).includes('ROOT_MUST_NOT_BE_RETURNED'), false)
        assert.equal(JSON.stringify(result).includes('SENSITIVE_EXTERNAL_FRAGMENT'), false)
      }
      assert.deepEqual(worker.logs, [])
    } finally { await worker.deactivate() }
  })
})

test('empty files, missing files and invalid JSON have distinct value-free discovery metadata', async () => {
  await withProjectFixture(async (root, write) => {
    const worker = await mountWorker(createWorker(), { host: hostFor(root) })
    try {
      const read = () => worker.request('http.environments.read', { workspaceId: 'fixture' })
      const missing = await read()
      assert.ok(missing.ok)
      assert.deepEqual(missing.collection.discovery, { filePath: null, directories: ['.'], files: [] })
      await write('http-client.env.json', {})
      const empty = await read()
      assert.ok(empty.ok)
      assert.deepEqual(empty.collection.names, [])
      assert.deepEqual(empty.collection.discovery?.files, [{ path: 'http-client.env.json', kind: 'public', loaded: true }])
      await write('http-client.private.env.json', '{"invalid":"SENSITIVE_PARSE_FRAGMENT"')
      const invalid = await read()
      assert.equal(invalid.ok, false)
      if (!invalid.ok) {
        assert.deepEqual(invalid.discovery?.directories, ['.'])
        assert.deepEqual(invalid.discovery?.files, [
          { path: 'http-client.env.json', kind: 'public', loaded: true },
          { path: 'http-client.private.env.json', kind: 'private', loaded: false }
        ])
      }
      assert.equal(JSON.stringify(invalid).includes('SENSITIVE_PARSE_FRAGMENT'), false)
    } finally { await worker.deactivate() }
  })
})

test('editor directive reaches the real worker, Source removal falls back to root, and no identities are persisted', async () => {
  await withProjectFixture(async (root, write) => {
    await write('service/http-client.env.json', { demo: { host: 'nested.fixture.test' } })
    await write('http-client.env.json', { demo: { host: 'root.fixture.test' } })
    const source = '# @http-file service/requests.http\n### Fixture\nGET https://{{host}}'
    const host = hostFor(root)
    let calls = 0
    const worker = await mountWorker(createWorker(async () => {
      calls++
      throw new Error('Discovery must not execute HTTP.')
    }), { host })
    const editor = mockEditorHost({ text: source })
    const project = createProjectEnvironments({
      host: { call: async () => ({ workspaceId: 'fixture' }) },
      on: () => ({ dispose() {} }),
      plugin: { request: (name: string, input: unknown) => worker.request(name as never, input as never) }
    } as unknown as Pick<OrcaFrameApi, 'host' | 'plugin' | 'on'>)
    const controller = createController(editor.orca.document!, async () => {
      calls++
      throw new Error('Must not execute.')
    }, () => {}, undefined, undefined, project)
    try {
      await editor.orca.document!.get()
      await controller.settled()
      controller.setEnvironment('file:demo')
      assert.equal(controller.state.requests[0].request?.url, 'https://nested.fixture.test')
      assert.deepEqual(controller.state.environmentDiscovery?.directories, ['service', '.'])
      assert.deepEqual(controller.state.environmentOptions[0].files, ['service/http-client.env.json'])
      await controller.reloadEnvironments()
      assert.equal(controller.state.environment, 'file:demo')
      editor.replace('### Fixture\nGET https://{{host}}')
      await editor.orca.document!.get()
      await controller.settled()
      assert.equal(controller.state.environment, 'file:demo')
      assert.equal(controller.state.requests[0].request?.url, 'https://root.fixture.test')
      assert.deepEqual(controller.state.environmentDiscovery?.directories, ['.'])
      editor.replace('# @http-file ../invalid.http\n### Fixture\nGET https://{{host}}')
      await editor.orca.document!.get()
      await controller.settled()
      assert.equal(controller.state.environmentError, true)
      assert.equal(controller.state.requests[0].request, undefined)
      assert.deepEqual(controller.state.environments, [])
      assert.equal(controller.state.environmentDiscovery, null)
      await controller.run()
      assert.equal(calls, 0)
      assert.deepEqual(host.data().storage, {})
      assert.deepEqual(editor.edits, [])
      assert.deepEqual(worker.logs, [])
    } finally {
      controller.dispose()
      editor.dispose()
      await worker.deactivate()
    }
  })
})

test('a request inside documentation discovers an ignored private-only environment at the project root through the worker', async () => {
  await withProjectFixture(async (root, write) => {
    await write('.gitignore', 'http-client.private.env.json\n')
    await write('http-client.private.env.json', { development: { domain: 'fixture.test', token: 'FAKE_ROOT_TOKEN' } })
    const filePath = 'docs/api/requests.http'
    await write(filePath, 'GET https://{{domain}}\nX-Token: {{token}}')
    const host = hostFor(root)
    let calls = 0
    const worker = await mountWorker(createWorker(async () => {
      calls++
      throw new Error('Discovery must not send HTTP.')
    }), { host })
    try {
      const result = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath })
      assert.ok(result.ok)
      assert.equal(result.root, root)
      assert.deepEqual(result.collection.options?.map(({ name, group }) => ({ name, group })), [
        { name: 'development', group: 'For File' }
      ])
      assert.deepEqual({ ...environmentVariables(result.collection, 'file:development') }, {
        domain: 'fixture.test', token: 'FAKE_ROOT_TOKEN'
      })
      assert.equal(calls, 0)
      assert.deepEqual(host.data().storage, {})
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('documentation public values combine with root private values and expose private-only environments', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.private.env.json', {
      development: { token: 'FAKE_ROOT_TOKEN', message: 'private' },
      privateOnly: { domain: 'private.test' }
    })
    await write('docs/api/http-client.env.json', {
      development: { domain: 'public.test', message: 'public' }
    })
    await write('docs/api/requests.http', '')
    const collection = await discoverProjectEnvironments(root, 'docs/api/requests.http')
    assert.deepEqual(collection.options?.map((option) => [option.name, option.group]), [
      ['development', 'For File'], ['privateOnly', 'For File']
    ])
    assert.deepEqual({ ...environmentVariables(collection, 'file:development') }, {
      domain: 'public.test', message: 'private', token: 'FAKE_ROOT_TOKEN'
    })
    assert.equal(environmentVariables(collection, 'file:privateOnly').domain, 'private.test')
  })
})

test('app-config with an ignored handler and root private host reaches the transport without scripts, separators or real HTTP', async () => {
  for (const indentation of ['', '  ', '\t']) {
    await withProjectFixture(async (root, write) => {
      const filePath = 'docs/http/app-config.http'
      const source = [
        '# App configuration fixture',
        `${indentation}### Configuración remota que consulta la aplicación al arrancar`,
        'GET https://{{host}}/wp-content/uploads/data/v2/app.json',
        'Accept: application/json ',
        '',
        '> {%',
        '  client.global.set("releasesUrl", response.body.contentUrls.releases);',
        '  client.global.set("playlistsUrl", response.body.contentUrls.playlists);',
        '  client.global.set("videosUrl", response.body.contentUrls.videos);',
        '%}'
      ].join('\n')
      await write(filePath, source)
      await write('http-client.private.env.json', { development: { host: 'config.fixture.test' } })
      const host = hostFor(root)
      const calls: string[] = []
      const received: string[] = []
      const worker = await mountWorker(createWorker((source, signal) => {
        calls.push(source)
        return executeRequest(source, signal, {
          fetch: async (url) => {
            received.push(String(url))
            return new Response('{"fixture":true}', { headers: { 'Content-Type': 'application/json' } })
          }
        })
      }), { host })
      const editor = mockEditorHost({ text: source })
      const controller = createController(editor.orca.document!,
        (source, signal, scope) => worker.request('http.run', { source, scope }, { signal }),
        () => {}, undefined, undefined, {
          read: (workspaceId, filePath, signal) => worker.request('http.environments.read', { workspaceId, filePath }, { signal }),
          onDidChange(listener) { listener('fixture'); return { dispose() {} } }
        })
      try {
        await editor.orca.document!.get()
        await controller.settled()
        assert.equal(controller.state.environmentOptions[0]?.name, 'development')
        controller.setEnvironment('file:development')
        await controller.settled()
        assert.deepEqual(calls, [])
        assert.deepEqual(received, [])
        assert.equal(controller.state.requests[0]?.error, undefined)
        assert.ok(controller.state.requests[0]?.responseHandler?.includes('client.global.set'))
        await controller.run()
        assert.deepEqual(calls, ['GET https://config.fixture.test/wp-content/uploads/data/v2/app.json\nAccept: application/json \n\n'])
        assert.deepEqual(received, ['https://config.fixture.test/wp-content/uploads/data/v2/app.json'])
        assert.ok(controller.state.result?.ok)
        assert.equal(controller.state.message, '')
        assert.equal(controller.state.requestPreview?.text.includes('client.global'), false)
        assert.deepEqual(editor.edits, [])
        assert.equal(editor.text, source)
        assert.deepEqual(worker.logs, [])
        assert.deepEqual(worker.refusals, [])
      } finally {
        controller.dispose()
        editor.dispose()
        await worker.deactivate()
      }
    })
  }
})

test('declared locations never read sibling environments, even malformed ones; provenance names only ancestors', async () => {
  await withProjectFixture(async (root, write) => {
    await write('service1/http-client.env.json', { dev: { host: 'one.test' } })
    await write('service1/http-client.private.env.json', { dev: { token: 'FAKE_ONE' } })
    await write('service1/requests.http', '')
    await write('service2/http-client.private.env.json', 'INVALID_SIBLING_MUST_NOT_BE_READ')
    await write('service3/http-client.env.json', { staging: { host: 'NEVER_READ' } })
    const collection = await discoverProjectEnvironments(root, 'service1/requests.http')
    const local = collection.options!.filter((option) => option.group === 'For File')
    const others = collection.options!.filter((option) => option.group === 'From Whole Project')
    assert.deepEqual(local.map((option) => option.name), ['dev'])
    assert.equal(environmentVariables(collection, local[0].id).token, 'FAKE_ONE')
    assert.deepEqual(others, [])
    assert.deepEqual(collection.discovery?.directories, ['service1', '.'])
    assert.deepEqual(local[0].files, ['service1/http-client.env.json', 'service1/http-client.private.env.json'])
    assert.equal(JSON.stringify(collection).includes('NEVER_READ'), false)
  })
})

test('each public/private environment uses its nearest definition, not an undocumented deep merge of all public ancestors', async () => {
  await withProjectFixture(async (root, write) => {
    await write('http-client.env.json', { dev: { host: 'root.test', rootOnly: 'not-inherited' }, other: { host: 'other.test' } })
    await write('service/http-client.env.json', { dev: { host: 'nearest.test' } })
    await write('service/requests.http', '')
    const collection = await discoverProjectEnvironments(root, 'service/requests.http')
    assert.deepEqual({ ...environmentVariables(collection, 'file:dev') }, { host: 'nearest.test' })
    assert.equal(environmentVariables(collection, 'file:other').host, 'other.test')
  })
})

test('internal configuration symlinks work, directory symlinks are not followed and external config links fail closed', async () => {
  await withProjectFixture(async (root, write, base) => {
    await write('examples/http-client.env.json', { demo: { host: 'example.test' } })
    await write('examples/requests.http', '')
    await symlink('examples/http-client.env.json', join(root, 'http-client.env.json'))
    await mkdir(join(base, 'outside'))
    await writeFile(join(base, 'outside', 'http-client.private.env.json'), '{"external":{"token":"NEVER_READ"}}')
    await symlink(join(base, 'outside'), join(root, 'linked-directory'))
    const collection = await discoverProjectEnvironments(root, 'examples/requests.http')
    assert.deepEqual(collection.options?.map((option) => option.name), ['demo'])
    assert.equal(JSON.stringify(collection).includes('NEVER_READ'), false)
    await symlink(join(base, 'outside', 'http-client.private.env.json'), join(root, 'http-client.private.env.json'))
    await assert.rejects(() => discoverProjectEnvironments(root, 'examples/requests.http'), /inside/)
  })
})

test('discovery ignores excluded directories, never reads request contents, and rejects invalid or oversized JSON', async () => {
  await withProjectFixture(async (root, write) => {
    await write('service/requests.http', 'THIS IS NOT PARSED OR EXECUTED')
    await write('node_modules/http-client.private.env.json', '{"ignored":{"secret":"NEVER_READ"}}')
    await write('.git/http-client.env.json', 'invalid')
    const empty = await discoverProjectEnvironments(root, 'service/requests.http')
    assert.deepEqual(empty.names, [])
    await write('http-client.env.json', '{"secret":"SENSITIVE_PARSE_FRAGMENT"')
    await assert.rejects(() => discoverProjectEnvironments(root, 'service/requests.http'), (error: Error) => !error.message.includes('SENSITIVE_PARSE_FRAGMENT'))
    await write('http-client.env.json', ' '.repeat(MAX_ENV_FILE_BYTES + 1))
    await assert.rejects(() => discoverProjectEnvironments(root, 'service/requests.http'), /256 KiB/)
    await assert.rejects(() => discoverProjectEnvironments(root, '../other.http'), /relative/)
    const cancelled = new AbortController()
    cancelled.abort()
    await assert.rejects(() => discoverProjectEnvironments(root, 'service/requests.http', cancelled.signal))
  })
})

function hostFor(root: string) {
  const host = mockHost({ capabilities: ['workspace:read', 'storage:own'] })
  host.respond('workspace.readContext', { workspaceId: 'fixture', branch: 'test', displayName: 'Fixture', terminals: [] })
  host.respond('workspace.list', { workspaces: [{ id: 'fixture', kind: 'folder', name: 'Fixture', path: root, branch: null, hostId: 'local' }], truncated: false, statusTruncated: false })
  return host
}

test('the real bridge discovers fixture environments without HTTP or logging, and validates the project scope before Run', async () => {
  await withProjectFixture(async (root, write) => {
    await write('requests.http', '')
    await write('http-client.env.json', { demo: { host: 'example.test' } })
    const host = hostFor(root)
    let calls = 0
    const worker = await mountWorker(createWorker(async () => {
      calls++
      return { ok: true, status: 200, statusText: 'OK', durationMs: 0, headers: [], body: '', truncated: false }
    }), { host })
    try {
      const result = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: 'requests.http' })
      assert.ok(result.ok)
      assert.equal(result.root, root)
      assert.equal(environmentVariables(result.collection, 'file:demo').host, 'example.test')
      assert.equal(calls, 0)
      assert.deepEqual(host.data().storage, {})
      assert.equal((await worker.request('http.run', { source: 'GET https://example.test', scope: result.scope })).result.ok, true)
      assert.equal(calls, 1)
      await write('other/requests.http', '')
      host.respond('workspace.list', { workspaces: [{ id: 'fixture', kind: 'folder', name: 'Other root', path: join(root, 'other'), branch: null, hostId: 'local' }], truncated: false, statusTruncated: false })
      assert.equal((await worker.request('http.run', { source: 'GET https://example.test', scope: result.scope })).result.ok, false)
      assert.equal(calls, 1)
      host.respond('workspace.readContext', { workspaceId: 'another', branch: 'test', displayName: 'Other', terminals: [] })
      assert.equal((await worker.request('http.run', { source: 'GET https://example.test', scope: result.scope })).result.ok, false)
      assert.equal(calls, 1)
      assert.deepEqual(worker.logs, [])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  })
})

test('discovery rejects collections exceeding its file and serialized response budgets', async () => {
  await withProjectFixture(async (root, write) => {
    let directory = ''
    for (let index = 0; index < 65; index++) {
      directory += 'a/'
      await write(`${directory}http-client.env.json`, { demo: {} })
      await write(`${directory}http-client.private.env.json`, { demo: {} })
    }
    await assert.rejects(() => discoverProjectEnvironments(root, `${directory}requests.http`), /128-file/)
  })
  await withProjectFixture(async (root, write) => {
    // The files fit individually and within the 512 KiB discovery budget, but exceed the bridge budget.
    for (let index = 1; index <= 4; index++) await write(`${'a/'.repeat(index)}http-client.env.json`, { [`env${index}`]: { value: 'x'.repeat(50 * 1024) } })
    await assert.rejects(() => discoverProjectEnvironments(root, 'a/a/a/a/requests.http'), /192 KiB/)
  })
})

test('a 256 KiB environment file can load when its parsed values fit the editor transfer budget', async () => {
  await withProjectFixture(async (root, write) => {
    const path = 'http-client.private.env.json'
    await write(path, '{"demo":{"host":"fixture.test"}}'.padEnd(256 * 1024, ' '))
    const collection = await discoverProjectEnvironments(root)
    assert.equal(environmentVariables(collection, 'file:demo').host, 'fixture.test')

    await write(path, { demo: { value: 'x'.repeat(192 * 1024) } })
    await assert.rejects(() => discoverProjectEnvironments(root), /192 KiB bridge limit/)
  })
})

test('a workspace change during discovery discards the old project collection before returning it', async () => {
  await withProjectFixture(async (root, write) => {
    await write('requests.http', '')
    await write('http-client.private.env.json', { demo: { token: 'FAKE_OLD_PROJECT' } })
    let reads = 0
    const orca = { host: {
      has: () => true,
      call: async (method: string) => method === 'workspace.list'
        ? { workspaces: [{ id: 'fixture', path: root, hostId: 'local' }], truncated: false }
        : { workspaceId: ++reads > 2 ? 'new-project' : 'fixture' }
    } } as unknown as Pick<OrcaWorkerApi, 'host'>
    const result = await readProjectEnvironments(orca, 'fixture', 'requests.http')
    assert.equal(result.ok, false)
    assert.equal(JSON.stringify(result).includes('FAKE_OLD_PROJECT'), false)
  })
})

test('missing, remote, ambiguous and unauthorized workspaces fail without filesystem access or sensitive errors', async () => {
  const cases = ['missing', 'remote', 'ambiguous', 'unauthorized']
    .flatMap((mode) => ['requests.http', null].map((filePath) => ({ mode, filePath })))
  for (const { mode, filePath } of cases) {
    const host = hostFor('/THIS_PATH_MUST_NOT_BE_READ')
    if (mode === 'missing') host.respond('workspace.readContext', null)
    if (mode === 'remote' || mode === 'ambiguous') host.respond('workspace.list', {
      workspaces: mode === 'remote' ? [{ id: 'fixture', path: '/REMOTE', hostId: 'ssh:test' }] : [],
      truncated: false, statusTruncated: false
    })
    const worker = await mountWorker(createWorker(), { host: mode === 'unauthorized' ? mockHost({ capabilities: ['storage:own'] }) : host })
    try {
      const result = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath })
      assert.equal(result.ok, false)
      assert.equal(JSON.stringify(result).includes('/THIS_PATH'), false)
      const malformed = await worker.request('http.environments.read', { workspaceId: 'fixture', filePath: '../secret.http' })
      assert.equal(malformed.ok, false)
      assert.deepEqual(worker.logs, [])
    } finally {
      await worker.deactivate()
    }
  }
})
