export function evaluateRule(req, ctx) {
  const compiled = new Function("ctx", req.body.ruleScript);
  return compiled(ctx);
}
