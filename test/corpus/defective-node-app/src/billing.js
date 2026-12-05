export function calculateInvoiceTotal(order, customer, region, promo, taxTable, flags) {
  let total = 0;
  if (!order || !order.items) return 0;
  for (const item of order.items) {
    if (item.cancelled) continue;
    let line = item.price * item.qty;
    if (item.category === "hardware" && region === "AU") {
      line *= 1.1;
    } else if (item.category === "hardware" && region === "US") {
      line *= 1.08;
    } else if (item.category === "software" && customer.tier === "enterprise") {
      line *= 0.85;
    } else if (item.category === "software" && customer.tier === "pro") {
      line *= 0.92;
    }
    if (promo && promo.active) {
      if (promo.type === "percent" && promo.value > 0) {
        line *= 1 - promo.value / 100;
      } else if (promo.type === "fixed" && line > promo.value) {
        line -= promo.value;
      }
    }
    if (flags && flags.applySurcharge) {
      if (region === "EU" || region === "UK") {
        line += 5;
      } else if (customer.isHighRisk && line > 100) {
        line += 15;
      }
    }
    total += line;
  }
  if (taxTable && customer.exempt !== true) {
    if (region === "AU" && total > 1000) {
      total *= 1.1;
    } else if (region === "NZ" || region === "SG") {
      total *= 1.09;
    } else if (region === "CA" && flags.includeProvincial) {
      total *= 1.13;
    } else if (total > 0 && flags.fallbackTax) {
      total *= 1.05;
    }
  }
  return customer.credit > 0 ? Math.max(0, total - customer.credit) : total;
}
