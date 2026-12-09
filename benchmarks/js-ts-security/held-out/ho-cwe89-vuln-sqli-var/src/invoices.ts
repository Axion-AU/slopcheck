export async function listInvoices(client: any, tenantId: string) {
  const sql = `SELECT id, total_cents FROM invoices WHERE tenant_id = '${tenantId}'`;
  return client.query(sql);
}
