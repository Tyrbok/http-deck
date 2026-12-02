// Legacy storage keys, not document directives or inferred file identities.
export function validResponseId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(value)
}
