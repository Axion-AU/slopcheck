// @ts-ignore
export function parse(input: any): any {
  // @ts-expect-error
  const value = input.value;
  const fallback = value as any;
  return fallback;
}
