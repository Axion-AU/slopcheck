export async function deleteOrder(pool: any, req: { params: { id: string } }) {
  return pool.execute("DELETE FROM orders WHERE id = ?", [req.params.id]);
}
