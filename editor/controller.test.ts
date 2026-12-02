import { assert, mockEditorHost, test } from 'orca/testing'
import { createController } from './controller'
import type { HttpResult } from '../src/http/transport'
import { isCardSelected } from './response-cards'

const source = '### First\nGET https://example.com/first\n\n### Second\nGET https://example.com/second'
const answer: HttpResult = {
  ok: true, status: 200, statusText: 'OK', durationMs: 1,
  headers: [], body: 'hello', truncated: false
}

test('opening a document only reads it and never runs requests or writes edits', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
  try {
    await host.orca.document!.get()
    assert.equal(controller.state.requests.length, 2)
    assert.equal(controller.state.requestPreview, null)
    assert.equal(calls, 0)
    assert.deepEqual(host.edits, [])
    assert.equal(host.text, source)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Run executes only the selected request and leaves the file unchanged', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  const controller = createController(host.orca.document!, async (text) => { calls.push(text); return answer }, () => {})
  try {
    await host.orca.document!.get()
    controller.select(1)
    await controller.run()
    assert.deepEqual(calls, ['GET https://example.com/second'])
    assert.deepEqual(controller.state.result, answer)
    assert.equal(controller.state.running, false)
    assert.equal(host.text, source)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('a card runs its own request directly and associates the response with that card', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  const controller = createController(host.orca.document!, async (text) => {
    calls.push(text)
    return answer
  }, () => {})
  try {
    await host.orca.document!.get()
    assert.equal(controller.state.responseFor, null)
    await controller.run(1)
    assert.deepEqual(calls, ['GET https://example.com/second'])
    assert.equal(controller.state.selected, 1)
    assert.equal(controller.state.responseFor, 1)
    assert.deepEqual(controller.state.result, answer)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('clicking another card while a request is running cannot send or reassign a second request', async () => {
  const host = mockEditorHost({ text: source })
  const calls: string[] = []
  let finish!: (result: HttpResult) => void
  const controller = createController(host.orca.document!, (text) => {
    calls.push(text)
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    const pending = controller.run(0)
    await controller.run(1)
    assert.equal(calls.length, 1)
    assert.equal(controller.state.responseFor, 0)
    assert.equal(controller.state.selected, 0)
    finish(answer)
    await pending
    assert.equal(controller.state.responseFor, 0)
    assert.deepEqual(controller.state.result, answer)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('invalid card indexes never execute a request or change response ownership', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
  try {
    await host.orca.document!.get()
    for (const index of [-1, 2, 0.5, Number.NaN]) await controller.run(index)
    assert.equal(calls, 0)
    assert.equal(controller.state.responseFor, null)
    assert.equal(controller.state.result, null)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('read-only documents and invalid requests cannot execute', async () => {
  for (const options of [
    { text: source, readOnly: true },
    { text: 'GET {{baseUrl}}/posts', readOnly: false }
  ]) {
    const host = mockEditorHost({ text: options.text }, { readOnly: options.readOnly })
    let calls = 0
    const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
    try {
      await host.orca.document!.get()
      await controller.run()
      assert.equal(calls, 0)
      assert.equal(controller.state.requestPreview, null)
      assert.deepEqual(host.edits, [])
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('changing Source updates requests and discards responses from the previous document', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  const controller = createController(host.orca.document!, (_source, currentSignal) => {
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    host.replace('GET https://example.com/new')
    await host.orca.document!.get()
    assert.equal(signal.aborted, true)
    finish(answer)
    await pending
    assert.equal(controller.state.source, 'GET https://example.com/new')
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.responseFor, null)
    assert.equal(controller.state.running, false)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Cancel aborts the active call and ignores a late answer', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  const controller = createController(host.orca.document!, (_source, currentSignal) => {
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    controller.cancel()
    assert.equal(signal.aborted, true)
    finish(answer)
    await pending
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.message, 'Request cancelled.')
    assert.equal(controller.state.responseFor, 0)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('changing the selection cancels the previous request and ignores its late response', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  const controller = createController(host.orca.document!, (_source, currentSignal) => {
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    controller.select(1)
    assert.equal(signal.aborted, true)
    finish(answer)
    await pending
    assert.equal(controller.state.selected, 1)
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.running, false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('closing the editor aborts its request and prevents further renders', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  let renders = 0
  const controller = createController(host.orca.document!, (_source, currentSignal) => {
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => { renders++ })
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    controller.dispose()
    const before = renders
    assert.equal(signal.aborted, true)
    finish(answer)
    await pending
    assert.equal(renders, before)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('copying requires an explicit action and a response; it never sends requests or edits', async () => {
  const host = mockEditorHost({ text: source })
  const writes: string[] = []
  let calls = 0
  const controller = createController(host.orca.document!, async () => {
    calls++
    return answer
  }, () => {}, async (text) => { writes.push(text) })
  try {
    await host.orca.document!.get()
    await controller.copy()
    assert.equal(calls, 0)
    assert.deepEqual(writes, [])
    await controller.run()
    assert.deepEqual(writes, [])
    await controller.copy()
    assert.deepEqual(writes, ['hello'])
    assert.equal(calls, 1)
    assert.equal(controller.state.copyStatus, 'copied')
    assert.deepEqual(host.edits, [])
    assert.equal(host.text, source)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Copy preserves raw bodies, copies only truncated previews and excludes empty-body placeholders', async () => {
  for (const body of [' \r\n{"n":9007199254740993,"html":"<img>"}\n', 'partial response', '']) {
    const host = mockEditorHost({ text: source })
    const writes: string[] = []
    const controller = createController(host.orca.document!, async () => ({
      ...answer, body, truncated: true, status: 500
    }), () => {}, async (text) => { writes.push(text) })
    try {
      await host.orca.document!.get()
      await controller.run()
      await controller.copy()
      assert.deepEqual(writes, [body])
      assert.equal(controller.state.copyStatus, 'copied')
    } finally {
      controller.dispose()
      host.dispose()
    }
  }
})

test('Copy stays inactive during requests and for transport errors', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  const writes: string[] = []
  const controller = createController(host.orca.document!, () => new Promise((resolve) => {
    finish = resolve
  }), () => {}, async (text) => { writes.push(text) })
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    await controller.copy()
    assert.deepEqual(writes, [])
    finish({ ok: false, code: 'network_error', message: 'Connection failed.' })
    await pending
    await controller.copy()
    assert.deepEqual(writes, [])
    assert.equal(controller.state.copyStatus, 'idle')
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Copy blocks duplicate clicks until the clipboard write settles', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: () => void
  let writes = 0
  const controller = createController(host.orca.document!, async () => answer, () => {}, () => {
    writes++
    return new Promise<void>((resolve) => { finish = resolve })
  })
  try {
    await host.orca.document!.get()
    await controller.run()
    const pending = controller.copy()
    assert.equal(controller.state.copyStatus, 'copying')
    await controller.copy()
    assert.equal(writes, 1)
    finish()
    await pending
    assert.equal(controller.state.copyStatus, 'copied')
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('Copy failures preserve the response, hide sensitive errors and allow retrying', async () => {
  const host = mockEditorHost({ text: source })
  let writes = 0
  const controller = createController(host.orca.document!, async () => answer, () => {}, async () => {
    if (++writes === 1) throw new Error('Sensitive clipboard error')
  })
  try {
    await host.orca.document!.get()
    await controller.run()
    await controller.copy()
    assert.equal(controller.state.copyStatus, 'error')
    assert.equal(controller.state.message, '')
    assert.deepEqual(controller.state.result, answer)
    await controller.copy()
    assert.equal(controller.state.copyStatus, 'copied')
    controller.select(1)
    assert.equal(controller.state.copyStatus, 'idle')
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('changing Source or running another card ignores late clipboard success and failure', async () => {
  for (const change of ['source', 'run']) {
    for (const fails of [false, true]) {
      const host = mockEditorHost({ text: source })
      let finish!: () => void
      let fail!: (error: Error) => void
      const controller = createController(host.orca.document!, async () => answer, () => {}, () =>
        new Promise<void>((resolve, reject) => { finish = resolve; fail = reject }))
      try {
        await host.orca.document!.get()
        await controller.run()
        const pending = controller.copy()
        if (change === 'source') {
          host.replace('GET https://example.com/new')
          await host.orca.document!.get()
        } else {
          await controller.run(1)
        }
        if (fails) fail(new Error('Denied'))
        else finish()
        await pending
        assert.equal(controller.state.copyStatus, 'idle')
        assert.deepEqual(host.edits, [])
      } finally {
        controller.dispose()
        host.dispose()
      }
    }
  }
})

test('closing the editor ignores pending clipboard completion and prevents further copying', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: () => void
  let renders = 0
  let writes = 0
  const controller = createController(host.orca.document!, async () => answer, () => { renders++ }, () => {
    writes++
    return new Promise<void>((resolve) => { finish = resolve })
  })
  try {
    await host.orca.document!.get()
    await controller.run()
    const pending = controller.copy()
    controller.dispose()
    const before = renders
    finish()
    await pending
    await controller.copy()
    assert.equal(renders, before)
    assert.equal(writes, 1)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('line wrapping starts enabled and toggles without requests, copies or document edits', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  let copies = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {}, async () => { copies++ })
  try {
    await host.orca.document!.get()
    assert.equal(controller.state.wrapLines, true)
    controller.toggleWrap()
    assert.equal(controller.state.wrapLines, false)
    controller.toggleWrap()
    assert.equal(controller.state.wrapLines, true)
    assert.equal(calls, 0)
    assert.equal(copies, 0)
    assert.deepEqual(host.edits, [])
    assert.equal(host.text, source)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('wrapping preserves response text and copying, and survives selection and Source changes', async () => {
  const host = mockEditorHost({ text: source })
  const result = { ...answer, body: `{"long":"${'x'.repeat(1000)}"}\r\n` }
  const writes: string[] = []
  const controller = createController(host.orca.document!, async () => result, () => {}, async (text) => { writes.push(text) })
  try {
    await host.orca.document!.get()
    await controller.run()
    controller.toggleWrap()
    assert.equal(controller.state.result, result)
    assert.equal(controller.state.responseFor, 0)
    await controller.copy()
    controller.toggleWrap()
    assert.equal(controller.state.copyStatus, 'copied')
    await controller.copy()
    assert.deepEqual(writes, [result.body, result.body])
    controller.toggleWrap()
    controller.select(1)
    assert.equal(controller.state.wrapLines, false)
    host.replace('GET https://example.com/new')
    await host.orca.document!.get()
    assert.equal(controller.state.wrapLines, false)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('toggling wrapping during a request does not cancel or discard its result', async () => {
  const host = mockEditorHost({ text: source })
  let finish!: (result: HttpResult) => void
  let signal!: AbortSignal
  let calls = 0
  const controller = createController(host.orca.document!, (_text, currentSignal) => {
    calls++
    signal = currentSignal
    return new Promise((resolve) => { finish = resolve })
  }, () => {})
  try {
    await host.orca.document!.get()
    const pending = controller.run()
    controller.toggleWrap()
    assert.equal(signal.aborted, false)
    assert.equal(controller.state.running, true)
    finish(answer)
    await pending
    assert.equal(calls, 1)
    assert.equal(controller.state.result, answer)
    assert.equal(controller.state.wrapLines, false)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('wrapping cannot change state or render after the editor closes', async () => {
  const host = mockEditorHost({ text: source })
  let renders = 0
  const controller = createController(host.orca.document!, async () => answer, () => { renders++ })
  try {
    await host.orca.document!.get()
    controller.dispose()
    const before = renders
    controller.toggleWrap()
    assert.equal(controller.state.wrapLines, true)
    assert.equal(renders, before)
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('standalone controllers retain separate completed results and previews without a history adapter', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => ({ ...answer, body: String(++calls) }), () => {})
  try {
    await host.orca.document!.get()
    await controller.run(0)
    const firstPreview = controller.state.requestPreview
    await controller.run(1)
    await controller.select(0)
    assert.ok(controller.state.result?.ok)
    assert.equal(controller.state.result.body, '1')
    assert.equal(controller.state.requestPreview, firstPreview)
    await controller.select(1)
    assert.ok(controller.state.result?.ok)
    assert.equal(controller.state.result.body, '2')
    assert.equal(calls, 2)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})

test('selecting an unrun card updates the highlight without a response, request or document edit', async () => {
  const host = mockEditorHost({ text: source })
  let calls = 0
  const controller = createController(host.orca.document!, async () => { calls++; return answer }, () => {})
  try {
    await host.orca.document!.get()
    await controller.select(1)
    assert.equal(controller.state.result, null)
    assert.equal(controller.state.responseFor, null)
    assert.equal(isCardSelected(controller.state, 1), true)
    assert.equal(isCardSelected(controller.state, 0), false)
    assert.equal(calls, 0)
    await controller.run(0)
    await controller.select(1)
    assert.equal(controller.state.result, null)
    assert.equal(isCardSelected(controller.state, 1), true)
    assert.equal(isCardSelected(controller.state, 0), false)
    assert.equal(calls, 1)
    assert.deepEqual(host.edits, [])
  } finally {
    controller.dispose()
    host.dispose()
  }
})
