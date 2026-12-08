export function publicSearch(pattern: RegExp) {
  return { $or: [{ title: pattern }, { description: pattern }, { reference: pattern }, { slug: pattern }] };
}
