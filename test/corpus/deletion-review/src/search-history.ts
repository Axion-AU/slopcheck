export function searchFields(query: RegExp) {
  return { $or: [{ title: query }, { description: query }, { reference: query }] };
}
