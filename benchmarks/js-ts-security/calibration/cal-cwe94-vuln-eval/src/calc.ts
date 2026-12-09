export function runFormula(req: { body: { formula: string } }) {
  return eval(req.body.formula);
}
