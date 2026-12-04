import { assert, test } from 'orca/testing'
import {
  environmentCollection, environmentVariables, MAX_ENVIRONMENTS_PER_FILE, MAX_ENVIRONMENTS_TOTAL,
  MAX_ENV_FILE_BYTES, parseEnvironments, readEnvironmentFiles, type EnvironmentFile
} from './environments'

const file = (name: string, value: unknown): EnvironmentFile => ({ name, size: 0, text: async () => JSON.stringify(value) })

test('environment files merge by environment with private precedence and typed scalar conversion', async () => {
  const collection = await readEnvironmentFiles([
    file('http-client.private.env.json', { demo: { token: 'private', enabled: true }, privateOnly: { token: 'other' } }),
    file('http-client.env.json', { demo: { token: 'public', port: 123 }, publicOnly: { domain: 'example.test' } })
  ])
  assert.deepEqual(collection.names, ['demo', 'privateOnly', 'publicOnly'])
  assert.deepEqual({ ...environmentVariables(collection, 'demo') }, { token: 'private', enabled: 'true', port: '123' })
  assert.deepEqual({ ...environmentVariables(collection, '') }, {})
  assert.deepEqual({ ...environmentVariables(null, 'demo') }, {})
  assert.ok(collection.description.includes('Public + private'))
})

test('invalid environment JSON and shapes never echo contents or sensitive parser errors', () => {
  for (const text of [
    '{"token":"SENSITIVE"',
    '["SENSITIVE"]',
    '{"demo":null}',
    '{"demo":{"value":{"secret":"SENSITIVE"}}}',
    '{"demo":{"value":null}}',
    '{"demo":{"bad name":"SENSITIVE"}}',
    '{"":{"token":"SENSITIVE"}}',
    '{"demo":{"value":1e999}}'
  ]) {
    assert.throws(() => parseEnvironments(text), (error: Error) => !error.message.includes('SENSITIVE'))
  }
  assert.equal(parseEnvironments('\uFEFF{"demo":{"empty":"","count":0,"flag":false}}').demo.count, '0')
})

test('only the two exact JSON names can be imported, once each, and bounds apply before reading', async () => {
  let reads = 0
  const forbidden = { name: 'secret.json', size: 0, text: async () => { reads++; return '{}' } }
  await assert.rejects(() => readEnvironmentFiles([forbidden]), /Select only/)
  await assert.rejects(() => readEnvironmentFiles([]))
  const publicFile = file('http-client.env.json', {})
  await assert.rejects(() => readEnvironmentFiles([publicFile, publicFile]), /duplicates/)
  await assert.rejects(() => readEnvironmentFiles([{ ...forbidden, name: 'http-client.env.json', size: MAX_ENV_FILE_BYTES + 1 }]), /256 KiB/)
  assert.equal(reads, 0)
  await assert.rejects(() => readEnvironmentFiles([{ ...publicFile, text: async () => ' '.repeat(MAX_ENV_FILE_BYTES + 1) }]), /256 KiB/)
  await assert.rejects(() => readEnvironmentFiles([{ ...publicFile, text: async () => { throw new Error('SENSITIVE path') } }]), (error: Error) => !error.message.includes('SENSITIVE'))
})

test('the 256 KiB limit counts UTF-8 bytes and includes the boundary', () => {
  const empty = '{"demo":{"value":""}}'
  const remaining = 256 * 1024 - empty.length
  const value = 'é'.repeat(Math.floor(remaining / 2)) + 'x'.repeat(remaining % 2)
  const text = JSON.stringify({ demo: { value } })
  assert.equal(parseEnvironments(text).demo.value, value)
  assert.throws(() => parseEnvironments(text + '\n'), /256 KiB/)
})

test('environment-count limits accept 500 and reject 501 per file and combined', () => {
  assert.equal(MAX_ENVIRONMENTS_PER_FILE, 500)
  assert.equal(MAX_ENVIRONMENTS_TOTAL, 500)
  const environments = Object.fromEntries(Array.from({ length: MAX_ENVIRONMENTS_PER_FILE }, (_, index) => [`env${index}`, {}]))
  assert.equal(Object.keys(parseEnvironments(JSON.stringify(environments))).length, MAX_ENVIRONMENTS_PER_FILE)
  const overflow = { ...environments, beyondLimit: {} }
  assert.throws(() => parseEnvironments(JSON.stringify(overflow)), new RegExp(`${MAX_ENVIRONMENTS_PER_FILE} environments`))
  const publicValues = Object.fromEntries(Array.from({ length: MAX_ENVIRONMENTS_TOTAL }, (_, index) => [`public${index}`, {}]))
  const sharedName = { public0: {} }
  assert.equal(environmentCollection(publicValues, sharedName, true, true).names.length, 500)
  const privateValues = { beyondLimit: {} }
  assert.throws(() => environmentCollection(publicValues, privateValues, true, true),
    new RegExp(`${MAX_ENVIRONMENTS_TOTAL} environments`))
})

test('variable-count and name bounds reject oversized structures', () => {
  const variables = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`v${index}`, '']))
  assert.throws(() => parseEnvironments(JSON.stringify({ demo: variables })))
  assert.throws(() => parseEnvironments(JSON.stringify({ ['e'.repeat(129)]: {} })))
  assert.throws(() => parseEnvironments(JSON.stringify({ demo: { ['v'.repeat(129)]: '' } })))
})

test('prototype-like environment and variable names stay ordinary own data', () => {
  const parsed = parseEnvironments('{"__proto__":{"constructor":"value","__proto__":"text"}}')
  assert.equal(parsed.__proto__.constructor, 'value')
  assert.equal(parsed.__proto__.__proto__, 'text')
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})
