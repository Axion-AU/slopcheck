export async function notifyEndpoint(req) {
  const id = encodeURIComponent(req.params.id);
  return fetch(`https://api.partner.example/v1/events/${id}`);
}
