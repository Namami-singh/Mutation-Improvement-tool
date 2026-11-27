import { calculate, isPositive } from './calculator';

it('doubles positive numbers', () => {
  expect(calculate(5)).toBe(10);
});

// mutguard: auto-generated stubs
describe("isPositive", () => {
  beforeEach(() => {});
  afterEach(() => {});

  it("returns true for a positive number", () => {
    expect(isPositive(1)).toBe(true);
  });

  it("returns false for zero", () => {
    expect(isPositive(0)).toBe(false);
  });
});

// mutguard: auto-generated stubs
describe("calculate returns 0 for non-positive numbers", () => {
  beforeEach(() => {});
  afterEach(() => {});

  it("returns 0 for zero", () => {
    expect(calculate(0)).toBe(0);
  });

  it("returns 0 for negative numbers", () => {
    expect(calculate(-3)).toBe(0);
  });
});
