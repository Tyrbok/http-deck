import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { environmentCollection, MAX_ENV_FILE_BYTES, parseEnvironments, type EnvironmentDiscovery, type EnvironmentOption, type Environments, type EnvironmentScope, type ProjectEnvironmentResult } from './http/environments'
import { validHttpFilePath } from './http/project-path'

type Host = Pick<OrcaWorkerApi, 'host'>
class ProjectError extends Error {
  discovery?: EnvironmentDiscovery
}
const changed = () => new ProjectError('The active project changed. Reload environments before running.')

async function activeRoot(orca: Host, workspaceId: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!orca.host.has('workspace.readContext') || !orca.host.has('workspace.list')) {
    throw new ProjectError('This Orca version cannot locate the active project.')
  }
  const context = await orca.host.call('workspace.readContext', undefined, { signal })
  if (!context?.workspaceId || context.workspaceId !== workspaceId) throw changed()
  const result = await orca.host.call('workspace.list', undefined, { signal })
  const matches = result.workspaces.filter((workspace) => workspace.id === workspaceId)
  if (result.truncated || matches.length !== 1) throw new ProjectError('Could not identify one active project root.')
  const workspace = matches[0]
  if (workspace.hostId !== 'local' && workspace.hostId !== null) {
    throw new ProjectError('Automatic environments currently support local project roots only.')
  }
  if (!isAbsolute(workspace.path)) throw new ProjectError('The active project has no absolute local root.')
  const root = await realpath(workspace.path)
  const latest = await orca.host.call('workspace.readContext', undefined, { signal })
  if (latest?.workspaceId !== workspaceId) throw changed()
  return {
    root,
    scope: { workspaceId, rootKey: createHash('sha256').update(workspaceId + '\0' + root).digest('hex') }
  }
}

function inside(root: string, path: string) {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}

async function readConfig(root: string, directory: string, name: string, signal?: AbortSignal): Promise<{ text: string; path: string } | undefined> {
  const candidate = join(directory, name)
  try {
    const info = await lstat(candidate)
    if (!info.isFile() && !info.isSymbolicLink()) throw new ProjectError('Environment paths must point to regular JSON files.')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
  // Resolve intentional links such as root -> examples/, never a link outside this project.
  const target = await realpath(candidate)
  if (!inside(root, target)) throw new ProjectError('Environment symlinks must stay inside the active project root.')
  signal?.throwIfAborted()
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new ProjectError('Environment paths must point to regular JSON files.')
    if (info.size > MAX_ENV_FILE_BYTES) throw new ProjectError('Environment files must be at most 64 KiB each.')
    const buffer = Buffer.alloc(MAX_ENV_FILE_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_ENV_FILE_BYTES) throw new ProjectError('Environment files must be at most 64 KiB each.')
    signal?.throwIfAborted()
    return { text: buffer.subarray(0, length).toString('utf8'), path: relative(root, target).split(sep).join('/') }
  } finally {
    await file.close()
  }
}

type Config = { values: Environments; path: string }
type DirectoryConfig = { public?: Config; private?: Config }

export async function discoverProjectEnvironments(root: string, filePath: string | null = null, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (filePath !== null && !validHttpFilePath(filePath)) throw new ProjectError('Use a valid project-relative HTTP file path.')
  const discovery: EnvironmentDiscovery = { filePath, directories: [], files: [] }
  try {
    // Resolve only the declared directory, never read the .http itself or infer its location.
    const fileDirectory = filePath === null ? root : await realpath(join(root, dirname(filePath)))
    if (!inside(root, fileDirectory)) throw new ProjectError('The declared HTTP file must stay inside the active project.')
    const configs: DirectoryConfig[] = []
    let directory = fileDirectory
    let files = 0
    let bytes = 0
    while (inside(root, directory)) {
      signal?.throwIfAborted()
      if (configs.length >= 128) throw new ProjectError('Environment search exceeds the 128-directory limit.')
      if (await realpath(directory) !== directory) throw new ProjectError('Project directories changed during discovery. Use Reload.')
      discovery.directories.push(relative(root, directory).split(sep).join('/') || '.')
      const config: DirectoryConfig = {}
      for (const [name, kind] of [['http-client.env.json', 'public'], ['http-client.private.env.json', 'private']] as const) {
        const file = await readConfig(root, directory, name, signal)
        if (file === undefined) continue
        const found = { path: file.path, kind, loaded: false }
        discovery.files.push(found)
        if (++files > 128 || (bytes += new TextEncoder().encode(file.text).byteLength) > 512 * 1024) {
          throw new ProjectError('Project environments exceed the 128-file or 512 KiB discovery limit.')
        }
        config[kind] = { values: parseEnvironments(file.text), path: file.path }
        found.loaded = true
      }
      configs.push(config)
      if (directory === root) break
      directory = dirname(directory)
    }
    signal?.throwIfAborted()
    // Keep the nearest definition of each environment for each file kind.
    // Public/private may come from different ancestors; private overrides public.
    const names = [...new Set(configs.flatMap((config) =>
      [...Object.keys(config.public?.values ?? {}), ...Object.keys(config.private?.values ?? {})]))].sort()
    const publicValues: Environments = Object.create(null)
    const privateValues: Environments = Object.create(null)
    const options: EnvironmentOption[] = names.map((name) => {
      const id = `file:${encodeURIComponent(name)}`
      const nearest = (kind: 'public' | 'private') =>
        configs.map((config) => config[kind]).find((config) => config && Object.prototype.hasOwnProperty.call(config.values, name))
      const publicConfig = nearest('public')
      const privateConfig = nearest('private')
      publicValues[id] = publicConfig?.values[name] ?? Object.create(null)
      privateValues[id] = privateConfig?.values[name] ?? Object.create(null)
      const sources = [
        ...(publicConfig ? [{ kind: 'public' as const, path: publicConfig.path }] : []),
        ...(privateConfig ? [{ kind: 'private' as const, path: privateConfig.path }] : [])
      ]
      return {
        id, name, group: 'For File', directory: relative(root, fileDirectory).split(sep).join('/') || '.',
        files: [...new Set(sources.map((source) => source.path))],
        sources
      }
    })
    const collection = environmentCollection(publicValues, privateValues, files > 0, false)
    collection.names = options.map((option) => option.id)
    collection.options = options
    collection.discovery = discovery
    collection.description = options.length ? `${options.length} environments discovered`
      : files ? 'Environment files loaded, but no environments defined' : 'No environment files found'
    if (new TextEncoder().encode(JSON.stringify(collection)).byteLength > 192 * 1024) {
      throw new ProjectError('Combined environments exceed the 192 KiB bridge limit.')
    }
    return collection
  } catch (error) {
    if (signal?.aborted) throw error
    const failure = error instanceof ProjectError ? error : new ProjectError(
      error instanceof Error && !('code' in error) ? error.message : 'Could not read the declared directory or its environment files.'
    )
    failure.discovery = discovery
    throw failure
  }
}

export async function checkProjectScope(orca: Host, scope: EnvironmentScope, signal?: AbortSignal): Promise<boolean> {
  if (!scope || typeof scope.workspaceId !== 'string' || scope.workspaceId.length > 1024 ||
    typeof scope.rootKey !== 'string' || !/^[a-f0-9]{64}$/.test(scope.rootKey)) return false
  try {
    return (await activeRoot(orca, scope.workspaceId, signal)).scope.rootKey === scope.rootKey
  } catch {
    return false
  }
}

export async function readProjectEnvironments(orca: Host, workspaceId: unknown, filePath: unknown, signal?: AbortSignal): Promise<ProjectEnvironmentResult> {
  if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 1024) {
    return { ok: false, message: 'No active project. Check the workspace:read approval in Orca.' }
  }
  if (filePath != null && !validHttpFilePath(filePath)) {
    return { ok: false, message: 'Use a valid project-relative HTTP file path.' }
  }
  let root: string | undefined
  try {
    const project = await activeRoot(orca, workspaceId, signal)
    root = project.root
    const collection = await discoverProjectEnvironments(project.root, filePath ?? null, signal)
    const latest = await activeRoot(orca, workspaceId, signal)
    if (latest.scope.rootKey !== project.scope.rootKey) throw changed()
    return { ok: true, ...project, collection }
  } catch (error) {
    return {
      ok: false,
      ...(root ? { root } : {}),
      ...(error instanceof ProjectError && error.discovery ? { discovery: error.discovery } : {}),
      message: error instanceof ProjectError ? error.message : 'Could not read project environments. Check workspace:read approval and the two JSON files in the project root.'
    }
  }
}
