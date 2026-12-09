export function searchCatalog(db, req, cb) {
  db.all("SELECT * FROM catalog WHERE title LIKE '%" + req.query.q + "%'", cb);
}
