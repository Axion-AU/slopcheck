export async function notifyEndpoint(req) {
  const target = req.query.callbackUrl;
  return fetch(target);
}
