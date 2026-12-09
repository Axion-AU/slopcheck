export function parsePayload(req: { body: { payload: string } }) {
  return JSON.parse(req.body.payload);
}
