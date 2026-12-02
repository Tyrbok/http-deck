import { assert, test } from 'orca/testing'
import { environmentDetails } from './environment-details'
import type { EnvironmentDiscovery, EnvironmentOption } from '../src/http/environments'

function state() {
  return {
    source: 'GET https://fixture.test', ready: true, environmentBusy: false, environmentError: false,
    environmentStatus: 'No environment files found', environmentRoot: '/fixture/project',
    environmentDiscovery: { filePath: null, directories: ['.'], files: [] } as EnvironmentDiscovery | null,
    environment: '', environmentOptions: [] as EnvironmentOption[]
  }
}

test('no environment files produces a warning explaining root-only search and the optional directive', () => {
  const details = environmentDetails(state())
  assert.equal(details.tone, 'warning')
  assert.match(details.summary, /No environment files/)
  assert.match(details.directive, /No @http-file directive/)
  assert.equal(details.root, '/fixture/project')
  assert.deepEqual(details.directories, ['.'])
  assert.deepEqual(details.files, [])
  assert.ok(details.rules.some((rule) => rule.includes('preamble')))
  assert.ok(details.rules.some((rule) => rule.includes('each parent')))
  assert.ok(details.rules.some((rule) => rule.includes('http-client.private.env.json')))
})

test('an empty JSON is still a found file (OK), not the same as no files or a discovery error', () => {
  const current = state()
  current.environmentDiscovery!.files.push({ path: 'http-client.env.json', kind: 'public', loaded: true })
  assert.equal(environmentDetails(current).tone, 'success')
  assert.match(environmentDetails(current).summary, /define no environments/)
  current.environmentError = true
  current.environmentStatus = 'Invalid environment JSON. File contents have not been displayed.'
  const failed = environmentDetails(current)
  assert.equal(failed.tone, 'warning')
  assert.match(failed.summary, /Invalid environment JSON/)
  assert.equal(failed.files[0].status, 'Not in use — discovery failed')
  current.environmentDiscovery!.files[0].loaded = false
  assert.equal(environmentDetails(current).files[0].status, 'Not loaded')
})

test('details name declared location, found files and only the selected environment contributors, without values', () => {
  const current = state()
  current.source = '# @http-file service/requests.http\nGET https://fixture.test'
  current.environmentDiscovery = {
    filePath: 'service/requests.http', directories: ['service', '.'], files: [
      { path: 'service/http-client.env.json', kind: 'public', loaded: true },
      { path: 'http-client.env.json', kind: 'public', loaded: true },
      { path: 'http-client.private.env.json', kind: 'private', loaded: true }
    ]
  }
  current.environmentOptions = [{
    id: 'file:demo', name: 'demo', group: 'For File', directory: 'service',
    files: ['service/http-client.env.json', 'http-client.private.env.json']
  }]
  const noSelection = environmentDetails(current)
  assert.equal(noSelection.tone, 'success')
  assert.ok(noSelection.files.every((file) => file.status === 'Loaded'))
  current.environment = 'file:demo'
  const details = environmentDetails({ ...current, public: { token: 'NEVER_SHOW' } } as typeof current)
  assert.equal(details.directive, '# @http-file service/requests.http')
  assert.equal(details.selection, 'Workspace environment: demo')
  assert.deepEqual(details.files.map((file) => file.status), [
    'Used by selected environment', 'Loaded', 'Used by selected environment'
  ])
  assert.equal(JSON.stringify(details).includes('NEVER_SHOW'), false)
})

test('loading and invalid directives never show a stale OK state', () => {
  const current = state()
  current.environmentDiscovery!.files.push({ path: 'http-client.env.json', kind: 'public', loaded: true })
  current.environmentBusy = true
  assert.equal(environmentDetails(current).tone, 'loading')
  current.environmentBusy = false
  current.source = '# @http-file ../secret.http\nGET https://fixture.test'
  const details = environmentDetails(current)
  assert.equal(details.tone, 'warning')
  assert.match(details.directive, /Invalid @http-file/)
  assert.equal(JSON.stringify(details).includes('../secret.http'), false)
  current.source = 'GET https://fixture.test'
  current.environmentDiscovery = null
  current.environmentRoot = ''
  current.environmentError = true
  current.environmentStatus = 'No active project.'
  assert.match(environmentDetails(current).root, /not been verified/)
  assert.equal(environmentDetails(current).summary, 'No active project.')
})

test('unavailable shared choices and preference failures are warnings even when JSON files exist', () => {
  const current = state()
  current.environment = 'file:dev'
  current.environmentDiscovery!.files.push({ path: 'http-client.env.json', kind: 'public', loaded: true })
  const details = environmentDetails({
    ...current, environmentPreferenceMessage: 'The workspace environment is unavailable for this file.'
  })
  assert.equal(details.tone, 'warning')
  assert.match(details.selection, /unavailable here: dev/)
  assert.match(details.summary, /unavailable/)
  current.environment = ''
  assert.equal(environmentDetails({ ...current, environmentPreferenceError: true,
    environmentPreferenceMessage: 'Could not restore the workspace environment.' }).tone, 'warning')
  assert.equal(environmentDetails({ ...current, environmentPreferenceBusy: true }).tone, 'loading')
})
