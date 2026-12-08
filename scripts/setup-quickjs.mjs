// Explicit development or release build, never run by plugin activation or make check.
import { copyFile, mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'

const directory = '.orca/quickjs-packaging'
await mkdir(directory, { recursive: true })
for (const file of ['package.json', 'package-lock.json']) {
  await copyFile(file, `${directory}/${file}`)
}
const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
  'ci', '--prefix', directory, '--include=dev', '--ignore-scripts', '--bin-links=false', '--cache', '.orca/npm-cache', '--no-audit', '--no-fund'
], { stdio: 'inherit', shell: process.platform === 'win32' })
process.exitCode = result.status ?? 1
