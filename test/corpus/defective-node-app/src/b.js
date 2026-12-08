import { computeA } from "./a.js";

export function computeB(n) {
  if (n <= 0) return 1;
  return computeA(n - 1) + 2;
}
