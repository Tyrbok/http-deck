import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export async function withProjectFixture(run: (root: string, write: (path: string, value: unknown) => Promise<void>, base: string) => Promise<void>) {
  await mkdir(resolve('.orca'), { recursive: true })
  const base = await realpath(await mkdtemp(resolve('.orca/environment-project-')))
  const root = join(base, 'project')
  await mkdir(root)
  const write = async (path: string, value: unknown) => {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, typeof value === 'string' ? value : JSON.stringify(value))
  }
  try {
    await run(root, write, base)
  } finally {
    // Only this test's freshly created fixture, never an existing project or its private file.
    await rm(base, { recursive: true, force: true })
  }
}
