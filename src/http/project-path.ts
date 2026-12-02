export function validHttpFilePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
    /\.http$/i.test(value) && !/[\\:\x00-\x1f\x7f{}?#]/.test(value) &&
    value.trim() === value &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}
