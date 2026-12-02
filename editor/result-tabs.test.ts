import { assert, mockEditorHost, test } from 'orca/testing'
import { createController } from './controller'
import { createResultTabState, type ResultTab } from './result-tabs'
import type { HttpResult } from '../src/http/transport'

const source = 'GET https://example.com\n> {% client.test("check", () => {}); client.log("result") %}'
const answer: HttpResult = {
  ok: true, status: 200, statusText: 'OK', durationMs: 1,
  headers: [], body: '{"ok":true}', truncated: false
}

test('Run keeps Tests & Console selected and displays the latest handler output', async () => {
  const host = mockEditorHost({ text: source })
  let tabs: ReturnType<typeof createResultTabState> | undefined
  let pending: Promise<void> | undefined
  let handlerRuns = 0
  const renders: { tab: ResultTab; running: boolean; logs: string[] }[] = []
  const controller = createController(
    host.orca.document!,
    async () => answer,
    (state) => renders.push({
      tab: tabs?.selected ?? 'response',
      running: state.running,
      logs: state.handlerOutput?.logs ?? []
    }),
    undefined,
    undefined,
    undefined,
    async () => {
      const name = ++handlerRuns === 1 ? 'Previous run' : 'Latest run'
      return {
        ok: true,
        variables: {},
        output: {
          tests: [{ name, status: 'passed' }],
          logs: [`${name} log`],
          truncated: false,
          stopped: false
        }
      }
    }
  )
  tabs = createResultTabState((index) => { pending = controller.run(index) })
  try {
    await host.orca.document!.get()
    assert.equal(tabs.selected, 'response')
    tabs.select('tests-console')

    tabs.run(0)
    assert.equal(controller.state.running, true)
    assert.equal(tabs.selected, 'tests-console')
    await pending
    assert.deepEqual(controller.state.handlerOutput?.logs, ['Previous run log'])

    tabs.run(0)
    assert.equal(controller.state.running, true)
    assert.equal(tabs.selected, 'tests-console')
    await pending
    assert.equal(controller.state.handlerOutput?.tests[0]?.name, 'Latest run')
    assert.deepEqual(controller.state.handlerOutput?.logs, ['Latest run log'])
    assert.ok(renders.some((render) => render.running && render.tab === 'tests-console'))
    assert.ok(renders.some((render) => render.tab === 'tests-console' && render.logs[0] === 'Latest run log'))
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Run keeps Request selected and does not undo a tab change made while running', async () => {
  const host = mockEditorHost({ text: 'GET https://example.com' })
  let finish!: (result: HttpResult) => void
  let pending: Promise<void> | undefined
  let tabs: ReturnType<typeof createResultTabState> | undefined
  const renders: { tab: ResultTab; running: boolean }[] = []
  const controller = createController(
    host.orca.document!,
    () => new Promise((resolve) => { finish = resolve }),
    (state) => renders.push({ tab: tabs?.selected ?? 'response', running: state.running })
  )
  tabs = createResultTabState((index) => { pending = controller.run(index) })
  try {
    await host.orca.document!.get()
    tabs.select('request')
    tabs.run(0)
    assert.equal(controller.state.running, true)
    assert.equal(tabs.selected, 'request')
    finish(answer)
    await pending
    assert.equal(tabs.selected, 'request')
    assert.ok(renders.some((render) => render.running && render.tab === 'request'))
    assert.ok(renders.some((render) => !render.running && render.tab === 'request'))

    tabs.run(0)
    tabs.select('tests-console')
    finish(answer)
    await pending
    assert.equal(tabs.selected, 'tests-console')
  } finally {
    controller.dispose()
    host.dispose()
  }
})
