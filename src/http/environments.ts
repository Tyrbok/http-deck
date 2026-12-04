import { VARIABLE_NAME, type Variables } from './variables'

const MAX_ENV_FILE_KIB = 256
export const MAX_ENV_FILE_BYTES = MAX_ENV_FILE_KIB * 1024
export const ENV_FILE_SIZE_ERROR = `Environment files must be at most ${MAX_ENV_FILE_KIB} KiB each.`
export const MAX_ENVIRONMENTS_PER_FILE = 500
export const MAX_ENVIRONMENTS_TOTAL = 500
export type Environments = Record<string, Variables>
export type EnvironmentCollection = {
  public: Environments
  private: Environments
  names: string[]
  description: string
  options?: EnvironmentOption[]
  discovery?: EnvironmentDiscovery
}
export type EnvironmentSource = { kind: 'public' | 'private'; path: string }
export type EnvironmentOption = {
  id: string
  name: string
  group: 'For File' | 'From Whole Project'
  directory: string
  files?: string[]
  sources?: EnvironmentSource[]
}
export type EnvironmentDiscovery = {
  filePath: string | null
  directories: string[]
  files: { path: string; kind: 'public' | 'private'; loaded: boolean }[]
}
export type EnvironmentFile = { name: string; size: number; text(): Promise<string> }
export type EnvironmentScope = { workspaceId: string; rootKey: string }
export type ProjectEnvironmentResult =
  | { ok: true; scope: EnvironmentScope; root: string; collection: EnvironmentCollection }
  | { ok: false; message: string; root?: string; discovery?: EnvironmentDiscovery }

export function environmentCollection(
  publicValues: Environments,
  privateValues: Environments,
  publicFound: boolean,
  privateFound: boolean
): EnvironmentCollection {
  const names = [...new Set([...Object.keys(publicValues), ...Object.keys(privateValues)])].sort()
  if (names.length > MAX_ENVIRONMENTS_TOTAL) {
    throw new Error(`Use at most ${MAX_ENVIRONMENTS_TOTAL} environments in total.`)
  }
  const collection = {
    public: publicValues, private: privateValues, names,
    description: publicFound && privateFound ? 'Public + private loaded'
      : publicFound ? 'Public loaded' : privateFound ? 'Private loaded' : 'No environment files in the project root'
  }
  if (new TextEncoder().encode(JSON.stringify(collection)).byteLength > 192 * 1024) {
    throw new Error('Combined environments exceed the 192 KiB bridge limit.')
  }
  return collection
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseEnvironments(text: string): Environments {
  if (new TextEncoder().encode(text).byteLength > MAX_ENV_FILE_BYTES) throw new Error(ENV_FILE_SIZE_ERROR)
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    // JSON.parse errors can include fragments of secrets.
    throw new Error('Invalid environment JSON. File contents have not been displayed.')
  }
  if (!object(value) || Object.keys(value).length > MAX_ENVIRONMENTS_PER_FILE) {
    throw new Error(`Expected a JSON object with at most ${MAX_ENVIRONMENTS_PER_FILE} environments.`)
  }
  const environments: Environments = Object.create(null)
  for (const [name, entries] of Object.entries(value)) {
    if (!name.trim() || name.length > 128 || /[\x00-\x1f\x7f]/.test(name) || !object(entries) || Object.keys(entries).length > 256) {
      throw new Error('Invalid environment name or variables. Each environment supports at most 256 variables.')
    }
    const variables: Variables = Object.create(null)
    for (const [key, item] of Object.entries(entries)) {
      if (!VARIABLE_NAME.test(key) || key.length > 128 || !['string', 'number', 'boolean'].includes(typeof item)) {
        throw new Error('Environment variables must have valid names and string, number or boolean values.')
      }
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Environment numbers must be finite.')
      variables[key] = String(item)
    }
    environments[name] = variables
  }
  return environments
}

export async function readEnvironmentFiles(files: readonly EnvironmentFile[]): Promise<EnvironmentCollection> {
  if (!files.length || files.length > 2) throw new Error('Select the public and/or private environment JSON files together.')
  const names = new Set<string>()
  for (const file of files) {
    if (!['http-client.env.json', 'http-client.private.env.json'].includes(file.name) || names.has(file.name)) {
      throw new Error('Select only http-client.env.json and/or http-client.private.env.json, without duplicates.')
    }
    if (!Number.isFinite(file.size) || file.size < 0 || file.size > MAX_ENV_FILE_BYTES) throw new Error(ENV_FILE_SIZE_ERROR)
    names.add(file.name)
  }
  const collection: EnvironmentCollection = {
    public: Object.create(null), private: Object.create(null), names: [], description: ''
  }
  for (const file of files) {
    let text: string
    try {
      text = await file.text()
    } catch {
      throw new Error('Could not read the selected environment files.')
    }
    collection[file.name === 'http-client.env.json' ? 'public' : 'private'] = parseEnvironments(text)
  }
  return environmentCollection(collection.public, collection.private, names.has('http-client.env.json'), names.has('http-client.private.env.json'))
}

export function environmentVariables(collection: EnvironmentCollection | null, name: string): Variables {
  return name && collection ? { ...collection.public[name], ...collection.private[name] } : Object.create(null)
}
