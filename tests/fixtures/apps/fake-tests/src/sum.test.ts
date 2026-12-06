import { expect, test } from "vitest";
import { sum } from "./sum";

test("sums two numbers", () => {
  expect(sum(1, 2)).toBe(3);
});

test("computes a total but never checks it", () => {
  const total = sum(1, 2);
  console.log(total);
});

test("compares a value with itself", () => {
  const total = sum(1, 2);
  expect(total).toBe(total);
});

test("does not throw", async () => {
  await Promise.resolve(sum(1, 2));
});
