/* Order and event storage.
 *
 * Durable state lives in R2 (env.REPORT_BUCKET), which the Worker already needs
 * for the PDF. Keys:
 *   events/{eventId}        replay marker, written once per Stripe event
 *   orders/{orderId}.json   order record
 *   reports/{orderId}.pdf   the generated report
 *   backlogs/{orderId}.md   the generated engineering ticket backlog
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
  evidence: (id) => `evidence/${id}.json`,
  backlog: (id) => `backlogs/${id}.md`,
  intakeBin: (id) => `intake/${id}.bin`,
  intakeMeta: (id) => `intake/${id}.json`,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return encoder.encode(String(value ?? ""));
}

class MemoryBackend {
  constructor() {
    this.map = new Map();
    this.durable = false;
  }
  async get(key) {
    if (!this.map.has(key)) return null;
    const entry = this.map.get(key);
    return {
      bytes: toBytes(entry.value),
      contentType: entry.contentType || null,
      version: entry.version,
    };
  }
  async put(key, value, options = {}) {
    const contentType = options && options.httpMetadata && options.httpMetadata.contentType;
    this.map.set(key, { value: toBytes(value), contentType: contentType || null, version: crypto.randomUUID() });
  }
  async replace(key, value, version) {
    if (this.map.get(key)?.version !== version) return false;
    await this.put(key, value);
    return true;
  }
  async create(key, value) {
    if (this.map.has(key)) return false;
    await this.put(key, value);
    return true;
  }
  async has(key) {
    return this.map.has(key);
  }
  async list(prefix = "") {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  async delete(key) {
    this.map.delete(key);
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
      version: object.etag,
    };
  }
  async put(key, value, options = {}) {
    await this.bucket.put(key, value, options);
  }
  async replace(key, value, version) {
    const result = await this.bucket.put(key, value, { onlyIf: { etagMatches: version } });
    return result !== null;
  }
  async create(key, value) {
    const result = await this.bucket.put(key, value, { onlyIf: new Headers({ "If-None-Match": "*" }) });
    return result !== null;
  }
  async has(key) {
    const head = await this.bucket.head(key);
    return !!head;
  }
  async list(prefix = "") {
    const keys = [];
    let cursor;
    do {
      const page = await this.bucket.list({ prefix, cursor });
      keys.push(...page.objects.map((item) => item.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys.sort();
  }
  async delete(key) {
    if (typeof this.bucket.delete === "function") {
      await this.bucket.delete(key);
    }
  }
}

class KVBackend {
  constructor(kv) {
    this.kv = kv;
    this.durable = true;
  }
  async get(key) {
    const value = await this.kv.get(key);
    if (value === null || value === undefined) return null;
    if (typeof value === "object" && value.bytes instanceof Uint8Array) return value;
    return { bytes: toBytes(value), contentType: null };
  }
  async put(key, value) {
    if (typeof value === "string") {
      await this.kv.put(key, value);
    } else {
      await this.kv.put(key, decoder.decode(toBytes(value)));
    }
  }
  async has(key) {
    return (await this.kv.get(key)) !== null;
  }
  async list(prefix = "") {
    const res = await this.kv.list({ prefix });
    const keys = (res && Array.isArray(res.keys)) ? res.keys : [];
    return keys.map((k) => k.name).sort();
  }
}

export function createOrderStore(env = {}) {
  const recordBackend = env.ORDERS ? new KVBackend(env.ORDERS) : env.REPORT_BUCKET ? new R2Backend(env.REPORT_BUCKET) : new MemoryBackend();
  const reportBackend = env.REPORT_BUCKET ? new R2Backend(env.REPORT_BUCKET) : recordBackend;

  return {
    durable: recordBackend.durable,
    durableReports: reportBackend.durable,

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
        if (typeof raw === "string") return JSON.parse(raw);
        if (raw && raw.bytes) return JSON.parse(decoder.decode(raw.bytes));
        return raw;
      } catch {
        return null;
      }
    },

    /**
     * Apply a field-level change with an optimistic concurrency check where the
     * backend supports it (R2 ETag, in-memory version). The runner and the
     * confirmation sender can otherwise overwrite each other's fields with a
     * stale whole-record save. Returns the updated order, or null when absent.
     * A mutate function returning null leaves the record unchanged.
     */
    async updateOrder(orderId, mutate, { attempts = 5 } = {}) {
      const key = KEY.order(orderId);
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const raw = await recordBackend.get(key);
        if (raw === null) return null;
        let current;
        try {
          current = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(decoder.decode(raw.bytes));
        } catch {
          return null;
        }
        const next = await mutate(current);
        if (next === null) return current;
        const body = JSON.stringify(next);
        if (typeof recordBackend.replace === "function" && raw.version) {
          if (await recordBackend.replace(key, body, raw.version)) return next;
          continue;
        }
        await recordBackend.put(key, body);
        return next;
      }
      throw new Error(`order update conflict after ${attempts} attempts: ${orderId}`);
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

    async putBacklog(orderId, markdown) {
      await reportBackend.put(KEY.backlog(orderId), toBytes(markdown), {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
      });
      return KEY.backlog(orderId);
    },

    async getBacklog(orderId) {
      return reportBackend.get(KEY.backlog(orderId));
    },

    async putEvidence(orderId, json) {
      const key = KEY.evidence(orderId);
      await reportBackend.put(key, toBytes(json), {
        httpMetadata: { contentType: "application/json" },
      });
      return key;
    },

    async getEvidence(orderId) {
      return reportBackend.get(KEY.evidence(orderId));
    },

    async putIntake(intakeId, { archiveBytes, metadata }) {
      if (archiveBytes && archiveBytes.length > 0) {
        await reportBackend.put(KEY.intakeBin(intakeId), toBytes(archiveBytes), {
          httpMetadata: { contentType: "application/zip" },
        });
      }
      await reportBackend.put(KEY.intakeMeta(intakeId), toBytes(JSON.stringify(metadata)), {
        httpMetadata: { contentType: "application/json" },
      });
      return { binKey: KEY.intakeBin(intakeId), metaKey: KEY.intakeMeta(intakeId) };
    },

    async getIntakeMeta(intakeId) {
      const raw = await reportBackend.get(KEY.intakeMeta(intakeId));
      return raw ? JSON.parse(decoder.decode(raw.bytes)) : null;
    },

    async getIntakeArchive(intakeId) {
      return reportBackend.get(KEY.intakeBin(intakeId));
    },

    async deleteIntake(intakeId) {
      if (typeof reportBackend.delete === "function") {
        await reportBackend.delete(KEY.intakeBin(intakeId));
        await reportBackend.delete(KEY.intakeMeta(intakeId));
      }
    },

    async createJson(key, value) {
      if (typeof reportBackend.create !== "function") throw new Error("Atomic storage requires the report bucket");
      return reportBackend.create(key, JSON.stringify(value));
    },

    async hasStored(key) {
      return reportBackend.has(key);
    },

    async putStoredJson(key, value) {
      await reportBackend.put(key, JSON.stringify(value));
    },

    async getStoredJson(key) {
      const raw = await reportBackend.get(key);
      return raw ? JSON.parse(decoder.decode(raw.bytes)) : null;
    },

    async getVersionedJson(key) {
      const raw = await reportBackend.get(key);
      return raw ? { value: JSON.parse(decoder.decode(raw.bytes)), version: raw.version } : null;
    },

    async replaceJson(key, value, version) {
      if (!version) throw new Error("Cannot replace a record without its storage version");
      return reportBackend.replace(key, JSON.stringify(value), version);
    },

    async listStoredKeys(prefix) {
      return reportBackend.list(prefix);
    },

    async deleteStored(key) {
      if (typeof reportBackend.delete === "function") {
        await reportBackend.delete(key);
      }
    },

    async putJson(key, value) {
      await recordBackend.put(key, JSON.stringify(value));
      return value;
    },

    async getJson(key) {
      const raw = await recordBackend.get(key);
      if (raw === null) return null;
      try {
        if (typeof raw === "string") return JSON.parse(raw);
        if (raw && raw.bytes) return JSON.parse(decoder.decode(raw.bytes));
        return raw;
      } catch {
        return null;
      }
    },

    async listKeys(prefix = "") {
      return recordBackend.list(prefix);
    },
  };
}
