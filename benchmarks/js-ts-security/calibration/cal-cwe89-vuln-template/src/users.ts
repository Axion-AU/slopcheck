export async function findByEmail(db: any, req: { body: { email: string } }) {
  return db.query(`SELECT id, role FROM users WHERE email = '${req.body.email}'`);
}
