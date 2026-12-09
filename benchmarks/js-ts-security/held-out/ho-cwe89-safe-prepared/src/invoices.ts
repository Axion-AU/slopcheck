export async function listInvoices(client: any, tenantId: string) {
  const sql = "SELECT id, total_cents FROM invoices WHERE tenant_id = $1";
  return client.query(sql, [tenantId]);
}
