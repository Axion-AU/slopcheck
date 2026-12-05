function price(quantity: number) {
  return quantity * 4;
}
function readPrice(quantity: number) {
  return price(quantity);
}
function pricedWithMinimum(quantity: number) {
  return price(Math.max(1, quantity));
}
function stablePolicy(quantity: number) {
  return price(quantity);
}
export { stablePolicy };
export const subtotal = readPrice(5) + pricedWithMinimum(0);

function shadowedPrice(quantity: number) {
  return price(quantity);
}
export function example(price: (quantity: number) => number) {
  return shadowedPrice(price(4));
}

function defaultPrice(quantity = 1) {
  return price(quantity);
}
export const defaultSubtotal = defaultPrice();
