// طبقة توافق: نفس واجهة @netlify/blobs لكن فوق Cloudflare R2
// كل "store" = بادئة داخل الـ bucket:  <store>/<key>
const enc = (k) => encodeURIComponent(k);
const dec = (k) => decodeURIComponent(k);

export function getStore(opts) {
  const name = typeof opts === "string" ? opts : opts.name;
  const bucket = () => {
    const b = globalThis.__R2;
    if (!b) throw new Error("R2 bucket binding (BUCKET) missing");
    return b;
  };
  const k = (key) => `${name}/${enc(key)}`;
  const read = async (obj, type) => {
    if (!obj) return null;
    if (type === "json") return JSON.parse(await obj.text());
    if (type === "arrayBuffer") return await obj.arrayBuffer();
    return await obj.text();
  };
  return {
    async get(key, o = {}) {
      return read(await bucket().get(k(key)), o.type);
    },
    async getWithMetadata(key, o = {}) {
      const obj = await bucket().get(k(key));
      if (!obj) return null;
      return { data: await read(obj, o.type), metadata: obj.customMetadata || {} };
    },
    async set(key, value, o = {}) {
      await bucket().put(k(key), value, { customMetadata: o.metadata || {} });
    },
    async setJSON(key, value, o = {}) {
      await bucket().put(k(key), JSON.stringify(value), { customMetadata: o.metadata || {} });
    },
    async delete(key) {
      await bucket().delete(k(key));
    },
    async list(o = {}) {
      const prefix = `${name}/${o.prefix ? enc(o.prefix) : ""}`;
      const blobs = [];
      let cursor;
      do {
        const r = await bucket().list({ prefix, cursor, limit: 1000 });
        for (const x of r.objects) blobs.push({ key: dec(x.key.slice(name.length + 1)) });
        cursor = r.truncated ? r.cursor : undefined;
      } while (cursor);
      return { blobs };
    },
  };
}
