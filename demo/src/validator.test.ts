import { isValid } from './validator';

it('returns true for a valid value', () => {
  expect(isValid('hello')).toBe(true);
});

// mutguard: auto-generated stubs
describe("isValid returns false for null and undefined", () => {
  beforeEach(() => {});
  afterEach(() => {});

  it("returns false for null", () => {
    expect(isValid(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(isValid(undefined)).toBe(false);
  });
});

// mutguard: auto-generated stubs
describe("isValid - null and undefined inputs", () => {
  it("returns false for null", () => {
    expect(isValid(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(isValid(undefined)).toBe(false);
  });
});
