import { computeB } from "./b.js";

export function computeA(n) {
  if (n <= 0) return 0;
  return computeB(n - 1) + 1;
}
