/* Order and event storage.
 *
 * Durable state lives in R2 (env.REPORT_BUCKET), which the Worker already needs
 * for the PDF. Keys:
 *   events/{eventId}        replay marker, written once per Stripe event
 *   orders/{orderId}.json   order record
 *   reports/{orderId}.pdf   the generated report
 *
 * KV (env.ORDERS) is used when bound, because it is cheaper for the tiny
 * records; the PDF always goes to R2. With neither bound, an in-memory map
 * keeps local development working and marks itself non-durable so the caller
 * can log the truth rather than pretend.
 */

const KEY = {
  event: (id) => `events/${id}`,
  order: (id) => `orders/${id}.json`,
  report: (id) => `reports/${id}.pdf`,
};

class MemoryBackend {
  constructor() {
    this.map = new Map();
    this.durable = false;
  }
  async get(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  async put(key, value) {
    this.map.set(key, value);
  }
  async has(key) {
    return this.map.has(key);
  }
}

class R2Backend {
  constructor(bucket) {
    this.bucket = bucket;
    this.durable = true;
  }
  async get(key) {
    const object = await this.bucket.get(key);
    if (!object) return null;
    const buffer = await object.arrayBuffer();
    return {
      bytes: new Uint8Array(buffer),
      contentType: object.httpMetadata && object.httpMetadata.contentType,
    };
  }
  async put(key, value, options = {}) {
    const body = typeof value === "string" ? value : value;
    await this.bucket.put(key, body, options);
  }
  async has(key) {
    const head = await this.bucket.head(key);
    return !!head;
  }
}

class KVBackend {
  constructor(kv) {
    this.kv = kv;
    this.durable = true;
  }
  async get(key) {
    const value = await this.kv.get(key);
    return value === null || value === undefined ? null : value;
  }
  async put(key, value) {
    await this.kv.put(key, value);
  }
  async has(key) {
    return (await this.kv.get(key)) !== null;
  }
}

export function createOrderStore(env = {}) {
  const recordBackend = env.ORDERS ? new KVBackend(env.ORDERS) : env.REPORT_BUCKET ? new R2Backend(env.REPORT_BUCKET) : new MemoryBackend();
  const reportBackend = env.REPORT_BUCKET ? new R2Backend(env.REPORT_BUCKET) : recordBackend;

  return {
    durable: recordBackend.durable,

    /**
     * Claim an event id. Returns false when the event has already been seen,
     * which is how a Stripe retry or a replayed request is rejected.
     *
     * Read-then-write, not atomic. Two simultaneous deliveries of the same
     * event could both pass; Stripe delivers a retry only after the first
     * attempt's response, and the order key is idempotent, so the window is
     * accepted rather than papered over with a claim that would be false.
     */
    async claimEvent(eventId) {
      if (!eventId) throw new Error("claimEvent requires an event id");
      const key = KEY.event(eventId);
      if (await recordBackend.has(key)) return false;
      await recordBackend.put(key, JSON.stringify({ claimedAt: new Date().toISOString() }));
      return true;
    },

    async eventSeen(eventId) {
      return recordBackend.has(KEY.event(eventId));
    },

    async saveOrder(order) {
      await recordBackend.put(KEY.order(order.id), JSON.stringify(order));
      return order;
    },

    async getOrder(orderId) {
      const raw = await recordBackend.get(KEY.order(orderId));
      if (raw === null) return null;
      try {
        return typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        return null;
      }
    },

    async putReport(orderId, bytes) {
      await reportBackend.put(KEY.report(orderId), bytes, {
        httpMetadata: { contentType: "application/pdf" },
      });
      return KEY.report(orderId);
    },

    async getReport(orderId) {
      return reportBackend.get(KEY.report(orderId));
    },
  };
}
