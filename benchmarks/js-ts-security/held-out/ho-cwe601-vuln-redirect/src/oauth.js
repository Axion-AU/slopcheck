export function handleCallback(req, res) {
  const dest = req.body.returnTo || "/";
  res.redirect(dest);
}
