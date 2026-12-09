const ALLOWED_NEXT = new Set(["/dashboard", "/settings", "/billing"]);

export function loginRedirect(req: any, res: any) {
  const next = ALLOWED_NEXT.has(req.query.next) ? req.query.next : "/";
  res.redirect(next);
}
