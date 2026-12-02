import { assert, test } from 'orca/testing'
import { fileLocation } from './file-location'
import { parseRequests } from './requests'

test('temporary location accepts one literal relative HTTP path in the preamble without editing Source', () => {
  for (const comment of ['#', '//']) {
    for (const path of ['requests.http', 'examples/other-requests.http', 'docs/My requests.HTTP']) {
      const source = `\uFEFF ${comment} @http-file ${path}\r\n@domain = fixture.test\r\n### Request\r\nGET https://{{domain}}`
      assert.deepEqual(fileLocation(source), { filePath: path })
      assert.equal(parseRequests(source)[0].request?.url, 'https://fixture.test')
    }
  }
  assert.deepEqual(fileLocation('@domain = fixture.test\n# @http-file docs/a.http\nGET https://{{domain}}'), { filePath: 'docs/a.http' })
  assert.deepEqual(fileLocation('# Ordinary comment\nGET https://fixture.test'), { filePath: null })
})

test('malformed, duplicated, absolute, templated or escaping locations fail closed without reflecting their values', () => {
  for (const declaration of [
    '# @http-file', '# @http-file ../secret.http', '# @http-file /absolute.http',
    '# @http-file C:/absolute.http', '# @http-file C:\\absolute.http',
    '# @http-file file:/absolute.http',
    '# @http-file a/../secret.http', '# @http-file ./requests.http', '# @http-file a//b.http',
    '# @http-file {{secret}}.http', '# @http-file a?.http', '# @http-file file.txt',
    '# @http-file requests.http\n// @http-file requests.http',
    '# @http-file ' + 'a'.repeat(1025) + '.http', '# @http-file bad\u0000.http'
  ]) {
    const source = `${declaration}\n### Request\nGET https://fixture.test`
    const location = fileLocation(source)
    assert.equal(location.filePath, null)
    assert.ok(location.error)
    assert.equal(location.error.includes('secret'), false)
    assert.equal(parseRequests(source)[0].request, undefined)
  }
})

test('location-like comments in requests, bodies and handlers never become document metadata', () => {
  for (const source of [
    '### Request\n# @http-file service/a.http\nGET https://fixture.test',
    'POST https://fixture.test\n\n# @http-file service/a.http',
    'GET https://fixture.test\n> {%\n// @http-file service/a.http\n%}'
  ]) assert.deepEqual(fileLocation(source), { filePath: null })
})
