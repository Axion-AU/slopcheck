export async function forwardWebhook(req: { body: { webhookUrl: string } }) {
  const response = await fetch(req.body.webhookUrl, { method: "POST" });
  return response.status;
}
