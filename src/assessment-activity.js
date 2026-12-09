const SNAPSHOT_KEY = "activity/assessment-count.json";
const COUNTABLE = new Set(["ready_for_delivery", "delivered"]);
const BATCH_SIZE = 24;

export async function refreshAssessmentActivity(store) {
  const orderKeys = await store.listStoredKeys("orders/");
  let reportsGenerated = 0;
  for (let offset = 0; offset < orderKeys.length; offset += BATCH_SIZE) {
    const orders = await Promise.all(orderKeys.slice(offset, offset + BATCH_SIZE).map((key) => store.getStoredJson(key)));
    for (const order of orders) {
      if (COUNTABLE.has(order?.status) && order.reportKey === `reports/${order.id}.pdf`) reportsGenerated++;
    }
  }
  await store.putStoredJson(SNAPSHOT_KEY, { reportsGenerated });
  return reportsGenerated;
}

export async function readAssessmentActivity(store) {
  const snapshot = await store.getStoredJson(SNAPSHOT_KEY);
  return Number.isSafeInteger(snapshot?.reportsGenerated) ? snapshot.reportsGenerated : null;
}
