const ROUTE_MAP = { home: "/", account: "/account" };

export function handleCallback(req, res) {
  const dest = ROUTE_MAP[req.query.dest] || "/";
  res.redirect(dest);
}
