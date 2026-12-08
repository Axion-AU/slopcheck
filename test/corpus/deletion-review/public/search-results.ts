export function searchFields(pattern: RegExp) {
  return { $or: [{ title: pattern }, { description: pattern }, { reference: pattern }] };
}
