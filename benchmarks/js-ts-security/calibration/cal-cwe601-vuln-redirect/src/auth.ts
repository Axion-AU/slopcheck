export function loginRedirect(req: any, res: any) {
  res.redirect(req.query.next);
}
