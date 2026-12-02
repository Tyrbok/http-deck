import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'

const root = fileURLToPath(new URL('../', import.meta.url))
const installer = join(root, 'scripts/install.sh')
const fingerprint = 'ap1-1234567890abcdef1234567890abcdef'

function withFixture(run: (fixture: { directory: string; executable: string; log: string }) => void) {
  const scratch = join(root, '.orca')
  mkdirSync(scratch, { recursive: true })
  const directory = mkdtempSync(join(scratch, 'install-test-'))
  const executable = join(directory, 'mock orca')
  const log = join(directory, 'calls')
  writeFileSync(log, '')
  writeFileSync(
    executable,
    `#!/bin/sh
printf '%s\\n' "$@" >> "$INSTALL_TEST_LOG"
if [ "\${5:-}" = "--approve" ]; then
  printf '%s\\n' "Approval result"
  exit "\${INSTALL_TEST_APPROVAL_STATUS:-0}"
fi
printf '%s\\n' "Requested access: sandboxed-ui"
printf 'Fingerprint: %s\\n' "\${INSTALL_TEST_FINGERPRINT:-${fingerprint}}"
exit "\${INSTALL_TEST_INITIAL_STATUS:-3}"
`,
    { mode: 0o700 }
  )
  try {
    run({ directory, executable, log })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function runInstaller(
  fixture: { directory: string; executable: string; log: string },
  options: { approval?: string; terminal?: boolean; input?: string; env?: Record<string, string> } = {}
) {
  const args = [installer, fixture.executable, fixture.directory, options.approval ?? '']
  const env = { ...process.env, INSTALL_TEST_LOG: fixture.log, ...options.env }
  // Mock only the terminal checks in this child shell. Production has no
  // environment flag that bypasses TTY detection; the CLI is always a fixture.
  const commandArgs = options.terminal
    ? [
        '-c',
        `test() {
  if [ "$1" = "-t" ]; then return 0; fi
  command test "$@"
}
installer=$1
shift
. "$installer"`,
        'installer-test',
        ...args
      ]
    : args
  const result = spawnSync('sh', commandArgs, {
    cwd: root,
    env,
    input: options.input ?? '',
    encoding: 'utf8',
    timeout: 10000
  })
  assert.equal(result.error, undefined)
  return { ...result, calls: readFileSync(fixture.log, 'utf8').trim().split('\n') }
}

test('installation succeeds immediately when no approval is needed', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, { env: { INSTALL_TEST_INITIAL_STATUS: '0' } })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(result.calls.length, 4)
    assert.ok(!result.calls.includes('--approve'))
  })
})

test('non-interactive installation never approves, even with yes piped in', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, { input: 'y\n' })
    assert.equal(result.status, 3)
    assert.ok(result.stdout.includes('Requested access: sandboxed-ui'))
    assert.ok(result.stderr.includes('Approval pending'))
    assert.equal(result.calls.length, 4)
    assert.ok(!result.calls.includes('--approve'))
  })
})

test('an explicitly supplied fingerprint is passed through once', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, { approval: fingerprint })
    assert.equal(result.status, 0)
    assert.deepEqual(result.calls.slice(-2), ['--approve', fingerprint])
    assert.equal(result.calls.length, 6)
  })
})

test('a stale explicit approval is not replaced or retried', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, {
      approval: fingerprint,
      env: { INSTALL_TEST_APPROVAL_STATUS: '3' }
    })
    assert.equal(result.status, 3)
    assert.equal(result.calls.length, 6)
  })
})

test('other installation errors preserve their exit code without approving', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, { env: { INSTALL_TEST_INITIAL_STATUS: '2' } })
    assert.equal(result.status, 2)
    assert.equal(result.calls.length, 4)
    assert.ok(!result.calls.includes('--approve'))
  })
})

test('a terminal confirmation approves only the fingerprint just displayed', () => {
  withFixture((fixture) => {
    const result = runInstaller(fixture, { terminal: true, input: 'y\n' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.ok(
      result.stdout.includes('Approve and load this plugin with the permissions shown above? [y/N]')
    )
    assert.deepEqual(result.calls.slice(-2), ['--approve', fingerprint])
    assert.equal(result.calls.length, 10)
  })
})

test('the terminal prompt defaults to not approving and rejects other answers', () => {
  for (const input of ['\n', 'n\n', 's\n']) {
    withFixture((fixture) => {
      const result = runInstaller(fixture, { terminal: true, input })
      assert.equal(result.status, 3)
      assert.equal(result.calls.length, 4)
      assert.ok(!result.calls.includes('--approve'))
    })
  }
})

test('unrecognized or ambiguous fingerprints are never approved', () => {
  for (const value of ['unexpected-format', `${fingerprint}\nFingerprint: ${fingerprint}`]) {
    withFixture((fixture) => {
      const result = runInstaller(fixture, {
        terminal: true,
        input: 'y\n',
        env: { INSTALL_TEST_FINGERPRINT: value }
      })
      assert.equal(result.status, 3)
      assert.ok(result.stderr.includes('Could not identify a unique approval fingerprint'))
      assert.equal(result.calls.length, 4)
    })
  }
})
