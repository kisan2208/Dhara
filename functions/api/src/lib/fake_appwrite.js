/**
 * An in-memory stand-in for Appwrite's Databases service, for tests.
 *
 * Not a mock that records calls: a small implementation with the one property
 * the credit and missed-period guarantees actually rest on — the unique
 * indexes. Every "this can only happen once" claim in this codebase is a
 * database constraint rather than application logic, so a fake without those
 * constraints would let a double-payout bug pass its own test.
 *
 * The indexes declared below mirror scripts/schema.mjs. A duplicate raises an
 * error with `code: 409`, which is exactly what node-appwrite surfaces and what
 * the production code branches on.
 *
 * Shipped in src/ rather than a test directory because the function's npm test
 * script globs `src/**\/*.test.js`, and a helper under that glob would be run
 * as a test suite. It imports nothing and is never referenced by main.js.
 */

/** Unique indexes, as (collection -> list of attribute tuples). */
const UNIQUE = {
  credit_ledger: [['idempotencyKey']],
  tree_verifications: [['treeId', 'monthKey']],
  tree_missed_periods: [['treeId', 'periodKey']],
  profiles: [['userId']],
  redemptions: [['idempotencyKey']],
  footprints: [['userId', 'monthKey']],
  user_badges: [['userId', 'badgeCode']],
  trees: [['markerCode']],
};

const err = (code, message) => Object.assign(new Error(message), { code });

function matches(doc, query) {
  let q;
  try {
    q = typeof query === 'string' ? JSON.parse(query) : query;
  } catch {
    return true;
  }
  if (!q || typeof q !== 'object') return true;

  const attr = q.attribute;
  const values = q.values ?? [];
  const value = doc?.[attr];

  switch (q.method) {
    case 'equal':
      // Appwrite treats several values as an OR.
      return values.some((v) => v === value);
    case 'notEqual':
      return !values.some((v) => v === value);
    case 'greaterThan':
      return value !== undefined && value !== null && value > values[0];
    case 'greaterThanEqual':
      return value !== undefined && value !== null && value >= values[0];
    case 'lessThan':
      return value !== undefined && value !== null && value < values[0];
    case 'lessThanEqual':
      return value !== undefined && value !== null && value <= values[0];
    case 'startsWith':
      return typeof value === 'string' && value.startsWith(values[0]);
    case 'isNull':
      return value === null || value === undefined;
    case 'isNotNull':
      return value !== null && value !== undefined;
    case 'search':
      return typeof value === 'string' && value.toLowerCase().includes(String(values[0]).toLowerCase());
    default:
      // Ordering, paging and cursors are applied separately.
      return true;
  }
}

function parsed(queries) {
  return queries
    .map((q) => {
      try {
        return typeof q === 'string' ? JSON.parse(q) : q;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/**
 * @param {Record<string, object[]>} seed  collection id -> documents
 * @param {{onCreate?: (col: string, data: object) => void}} hooks
 *        `onCreate` runs before a write lands and may throw, which is how a
 *        partial failure is simulated.
 */
export function fakeDb(seed = {}, hooks = {}) {
  const cols = {};
  for (const [c, docs] of Object.entries(seed)) {
    cols[c] = new Map(docs.map((d) => [d.$id, { ...d }]));
  }
  const col = (c) => (cols[c] ??= new Map());
  let n = 0;
  const calls = { create: 0, update: 0, list: 0, get: 0, delete: 0 };

  function violatesUnique(c, realId, data) {
    for (const fields of UNIQUE[c] ?? []) {
      // A tuple with any field absent is not constrained, matching how a
      // database treats a null in a unique index.
      if (fields.some((f) => data[f] === undefined || data[f] === null)) continue;
      for (const [id, existing] of col(c)) {
        if (id === realId) continue;
        if (fields.every((f) => existing[f] === data[f])) return fields;
      }
    }
    return null;
  }

  const db = {
    cols,
    calls,
    rows: (c) => [...col(c).values()].map((d) => ({ ...d })),
    count: (c) => col(c).size,

    getDocument: async (_db, c, id) => {
      await Promise.resolve();
      calls.get++;
      const d = col(c).get(id);
      if (!d) throw err(404, `${c}/${id} not found`);
      return { ...d };
    },

    createDocument: async (_db, c, id, data, permissions = []) => {
      await Promise.resolve();
      calls.create++;
      hooks.onCreate?.(c, data, id);
      const realId = !id || id === 'unique()' ? `gen${++n}` : id;
      if (col(c).has(realId)) throw err(409, 'Document with the requested ID already exists');
      const clash = violatesUnique(c, realId, data);
      if (clash) {
        throw err(409, `Document with the requested unique index (${clash.join(', ')}) already exists`);
      }
      const doc = {
        $id: realId,
        $createdAt: new Date().toISOString(),
        $updatedAt: new Date().toISOString(),
        $permissions: permissions.map(String),
        ...data,
      };
      col(c).set(realId, doc);
      return { ...doc };
    },

    updateDocument: async (_db, c, id, patch) => {
      await Promise.resolve();
      calls.update++;
      hooks.onUpdate?.(c, patch, id);
      const d = col(c).get(id);
      if (!d) throw err(404, `${c}/${id} not found`);
      const next = { ...d, ...patch, $updatedAt: new Date().toISOString() };
      const clash = violatesUnique(c, id, next);
      if (clash) throw err(409, 'unique index violated');
      col(c).set(id, next);
      return { ...next };
    },

    deleteDocument: async (_db, c, id) => {
      await Promise.resolve();
      calls.delete++;
      if (!col(c).has(id)) throw err(404, `${c}/${id} not found`);
      col(c).delete(id);
      return {};
    },

    listDocuments: async (_db, c, queries = []) => {
      await Promise.resolve();
      calls.list++;
      const all = [...col(c).values()];
      let docs = all.filter((d) => queries.every((q) => matches(d, q)));

      const specs = parsed(queries);
      for (const q of specs) {
        if (q.method === 'orderAsc' && q.attribute) {
          docs.sort((a, b) => String(a[q.attribute] ?? '').localeCompare(String(b[q.attribute] ?? '')));
        }
        if (q.method === 'orderDesc' && q.attribute) {
          docs.sort((a, b) => String(b[q.attribute] ?? '').localeCompare(String(a[q.attribute] ?? '')));
        }
      }

      // `total` is the size of the filtered set before paging, which is what
      // Appwrite reports and what the admin counters read.
      const total = docs.length;

      const cursor = specs.find((q) => q.method === 'cursorAfter');
      if (cursor) {
        const id = cursor.values?.[0];
        const at = docs.findIndex((d) => d.$id === id);
        if (at >= 0) docs = docs.slice(at + 1);
      }
      const offset = specs.find((q) => q.method === 'offset')?.values?.[0];
      if (Number.isFinite(offset)) docs = docs.slice(offset);
      const limit = specs.find((q) => q.method === 'limit')?.values?.[0];
      if (Number.isFinite(limit)) docs = docs.slice(0, limit);

      return { documents: docs.map((d) => ({ ...d })), total };
    },
  };

  return db;
}

/** Storage that answers with fixed bytes, for the photo-reading paths. */
export function fakeStorage(files = {}) {
  return {
    getFileDownload: async (_bucket, fileId) => {
      await Promise.resolve();
      const bytes = files[fileId];
      if (!bytes) throw err(404, `file ${fileId} not found`);
      return bytes;
    },
  };
}

/** A minimal JPEG header, enough for the mime sniffing to recognise it. */
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
