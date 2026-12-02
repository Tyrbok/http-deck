import { assert, test } from 'orca/testing'
import { writeClipboard } from './clipboard'

test('clipboard writes only the supplied text and skips the fallback on success', async () => {
  const writes: string[] = []
  const text = ' \r\n{"large":9007199254740993,"html":"<b>hello</b>"}\n'
  await writeClipboard(text, async (value) => { writes.push(value) }, () => {
    throw new Error('Unexpected fallback')
  })
  assert.deepEqual(writes, [text])
})

test('clipboard falls back when the browser denies Clipboard API access', async () => {
  const writes: string[] = []
  await writeClipboard('preview', async () => { throw new Error('NotAllowedError') }, (text) => {
    writes.push(text)
    return true
  })
  assert.deepEqual(writes, ['preview'])
})

test('clipboard falls back when the Clipboard API is unavailable synchronously', async () => {
  let copied = false
  await writeClipboard('', () => { throw new TypeError('Clipboard unavailable') }, (text) => {
    assert.equal(text, '')
    copied = true
    return true
  })
  assert.equal(copied, true)
})

test('clipboard rejects if neither browser copy method succeeds', async () => {
  await assert.rejects(
    () => writeClipboard('body', async () => { throw new Error('Denied') }, () => false),
    /Clipboard unavailable/
  )
})

test('clipboard propagates fallback failures instead of claiming success', async () => {
  await assert.rejects(
    () => writeClipboard('body', async () => { throw new Error('Denied') }, () => { throw new Error('Copy failed') }),
    /Copy failed/
  )
})
