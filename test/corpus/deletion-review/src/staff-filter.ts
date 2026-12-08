export function staffSearch(pattern: RegExp) {
  return { $or: [{ title: pattern }, { description: pattern }, { reference: pattern }, { slug: pattern }] };
}
