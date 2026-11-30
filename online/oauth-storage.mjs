// Persistent storage contract used by the OAuth provider. D1 keeps revocation
// reads on the primary instead of returning a stale token from an edge cache.
const now = () => Math.floor(Date.now() / 1000);

export function oauthStorage(db) {
  const active = "(expires_at IS NULL OR expires_at > ?)";
  return {
    async get(key, options) {
      const row = await db.prepare(`SELECT value FROM oauth_storage WHERE key = ? AND ${active}`)
        .bind(key, now()).first();
      if (!row) return null;
      return (typeof options === "string" ? options : options?.type) === "json"
        ? JSON.parse(row.value) : row.value;
    },
    async put(key, value, { metadata, expiration, expirationTtl } = {}) {
      const expiresAt = expiration ?? (expirationTtl === undefined ? null : now() + expirationTtl);
      await db.prepare(`INSERT INTO oauth_storage (key, value, metadata, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, metadata = excluded.metadata,
        expires_at = excluded.expires_at`)
        .bind(key, value, metadata === undefined ? null : JSON.stringify(metadata), expiresAt).run();
    },
    async delete(key) {
      await db.prepare("DELETE FROM oauth_storage WHERE key = ?").bind(key).run();
    },
    async list({ prefix = "", cursor = "", limit = 1000 } = {}) {
      const { results } = await db.prepare(`SELECT key, metadata, expires_at FROM oauth_storage
        WHERE key >= ? AND key > ? AND substr(key, 1, length(?)) = ? AND ${active}
        ORDER BY key LIMIT ?`).bind(prefix, cursor, prefix, prefix, now(), limit + 1).all();
      const page = results.slice(0, limit);
      const complete = results.length <= limit;
      return {
        keys: page.map(({ key, metadata, expires_at: expiresAt }) => ({
          name: key,
          ...(metadata === null ? {} : { metadata: JSON.parse(metadata) }),
          ...(expiresAt === null ? {} : { expiration: expiresAt }),
        })),
        list_complete: complete,
        ...(complete ? {} : { cursor: page.at(-1).key }),
      };
    },
  };
}
