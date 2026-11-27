export function isValid(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  return true;
}
