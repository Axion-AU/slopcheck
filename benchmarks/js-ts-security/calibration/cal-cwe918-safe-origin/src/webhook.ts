const ALLOWED_HOSTS = new Set(["hooks.partner.example"]);

export async function forwardWebhook(req: { body: { webhookUrl: string } }) {
  const parsed = new URL(req.body.webhookUrl);
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error("Disallowed webhook destination");
  }
  const response = await fetch(parsed.toString(), { method: "POST" });
  return response.status;
}
