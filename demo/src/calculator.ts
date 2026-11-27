export function calculate(x: number): number {
  if (x > 0) {
    return x * 2;
  }
  return 0;
}

export function isPositive(x: number): boolean {
  return x > 0;
}
