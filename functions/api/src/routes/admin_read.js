import { Query } from 'node-appwrite';
import { COL, DB, Rejected, num, str } from '../lib/context.js';
import { ADMIN_LABEL } from '../lib/admin.js';
import { buildReport } from '../lib/report.js';

/**
 * Admin read side. Every handler here runs behind the /admin/ gate in main.js.
 *
 * Lists go through one registry rather than a route per collection. The
 * registry is also the allow-list: a collection, filter field or sort that is
 * not named here cannot be asked for, so the panel cannot be used to read
 * arbitrary tables or probe arbitrary columns.
 */

/** Fields that never leave the server, even to an admin. */
const HIDDEN = new Set(['fcmToken', 'deviceFingerprint']);

export const LISTS = {
  users: { col: COL.profiles, filters: ['isBanned', 'userId'], search: 'name' },
  trees: {
    col: COL.trees,
    filters: ['status', 'ownerId', 'speciesCode', 'healthStatus', 'origin', 'maturity'],
  },
  verifications: {
    col: COL.treeVerifications,
    filters: ['status', 'treeId', 'userId', 'kind', 'healthStatus', 'identityVerdict', 'monthKey'],
  },
  missed: {
    col: COL.treeMissedPeriods,
    filters: ['treeId', 'userId', 'periodKey', 'recovered'],
  },
  flags: { col: COL.fraudFlags, filters: ['resolved', 'kind', 'severity', 'userId'] },
  feedback: { col: COL.feedback, filters: ['status', 'category', 'userId'] },
  redemptions: { col: COL.redemptions, filters: ['status', 'type', 'userId'] },
  inspections: { col: COL.aiInspections, filters: ['action', 'status', 'userId', 'model', 'refType'] },
  actions: { col: COL.adminActions, filters: ['adminId', 'action', 'targetType'] },
};

const MAX_PAGE = 50;

/** Strips Appwrite internals and anything in HIDDEN. Keeps $id and timestamps. */
export function sanitize(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc ?? {})) {
    if (HIDDEN.has(k)) continue;
    if (k.startsWith('$') && !['$id', '$createdAt', '$updatedAt'].includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Turns a request body into a validated query list.
 *
 * Throws Rejected on anything outside the registry. Values are coerced to the
 * scalar types Appwrite accepts; objects and arrays are refused so a filter
 * cannot smuggle in a structure.
 */
export function buildListQuery(name, body = {}) {
  const spec = LISTS[name];
  if (!spec) throw new Rejected('bad_request', `Unknown list "${name}".`);

  const queries = [Query.orderDesc('$createdAt')];

  const limit = Math.min(MAX_PAGE, Math.max(1, Math.round(num(body.limit, 25))));
  const offset = Math.max(0, Math.round(num(body.offset, 0)));
  queries.push(Query.limit(limit), Query.offset(offset));

  const filters = body.filters && typeof body.filters === 'object' ? body.filters : {};
  for (const [field, value] of Object.entries(filters)) {
    if (value === '' || value === null || value === undefined) continue;
    if (!spec.filters.includes(field)) {
      throw new Rejected('bad_request', `"${field}" is not a filter for ${name}.`);
    }
    if (typeof value === 'boolean') queries.push(Query.equal(field, value));
    else if (typeof value === 'string' || typeof value === 'number') {
      queries.push(Query.equal(field, typeof value === 'string' ? value.slice(0, 128) : value));
    } else {
      throw new Rejected('bad_request', `Filter "${field}" has an unsupported value.`);
    }
  }

  const search = str(body.search, 64);
  if (search) {
    if (!spec.search) throw new Rejected('bad_request', `${name} cannot be searched.`);
    queries.push(Query.search(spec.search, search));
  }

  return { queries, limit, offset };
}

/** Rolls inspection rows up into the numbers the dashboard shows. */
export function aggregateInspections(rows) {
  const out = {
    total: rows.length,
    approve: 0,
    review: 0,
    reject: 0,
    unavailable: 0,
    avgLatencyMs: 0,
    byModel: {},
  };
  let latencySum = 0;
  let latencyN = 0;

  for (const r of rows) {
    if (r.action === 'approve') out.approve++;
    else if (r.action === 'review') out.review++;
    else if (r.action === 'reject') out.reject++;
    if (r.status === 'unavailable') out.unavailable++;

    if (r.status === 'ok' && Number.isFinite(r.latencyMs)) {
      latencySum += r.latencyMs;
      latencyN++;
    }

    const key = r.model || 'unknown';
    const m = (out.byModel[key] ??= { calls: 0, unavailable: 0, latencySum: 0, latencyN: 0 });
    m.calls++;
    if (r.status === 'unavailable') m.unavailable++;
    if (r.status === 'ok' && Number.isFinite(r.latencyMs)) {
      m.latencySum += r.latencyMs;
      m.latencyN++;
    }
  }

  out.avgLatencyMs = latencyN ? Math.round(latencySum / latencyN) : 0;
  for (const m of Object.values(out.byModel)) {
    m.avgLatencyMs = m.latencyN ? Math.round(m.latencySum / m.latencyN) : 0;
    delete m.latencySum;
    delete m.latencyN;
  }
  return out;
}

/**
 * Reads a collection newest first up to [cap] rows and says whether that was
 * all of it. Ordered by creation time, which every document has, so it needs no
 * index on any application field.
 */
async function readCapped(databases, col, cap = 1000) {
  const rows = [];
  let cursor = null;
  let total = 0;
  while (rows.length < cap) {
    const q = [Query.orderDesc('$createdAt'), Query.limit(100)];
    if (cursor) q.push(Query.cursorAfter(cursor));
    const res = await databases.listDocuments(DB, col, q);
    total = res.total ?? rows.length + res.documents.length;
    rows.push(...res.documents);
    if (res.documents.length < 100) break;
    cursor = res.documents[res.documents.length - 1].$id;
  }
  return { rows, capped: total > rows.length };
}

/** Adds up a numeric field, treating anything that is not a finite number as 0. */
export function sumField(rows, field) {
  return rows.reduce((sum, row) => {
    const v = row?.[field];
    return sum + (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  }, 0);
}

async function count(databases, col, queries = []) {
  const res = await databases.listDocuments(DB, col, [...queries, Query.limit(1)]);
  return res.total ?? 0;
}

/** Pages through a collection up to a cap. Used where a sum is needed. */
async function pageAll(databases, col, queries, cap = 1000) {
  const rows = [];
  let cursor = null;
  while (rows.length < cap) {
    const q = [...queries, Query.limit(100)];
    if (cursor) q.push(Query.cursorAfter(cursor));
    const res = await databases.listDocuments(DB, col, q);
    rows.push(...res.documents);
    if (res.documents.length < 100) break;
    cursor = res.documents[res.documents.length - 1].$id;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/** Lets the web app confirm a session is a real admin before showing the UI. */
async function whoami({ user }) {
  return {
    id: user.$id,
    email: user.email,
    name: user.name,
    labels: user.labels ?? [],
    isAdmin: (user.labels ?? []).includes(ADMIN_LABEL),
  };
}

async function stats({ databases, config }) {
  const windowDays = 7;
  const since = new Date(Date.now() - windowDays * 86400000).toISOString();

  const treeStatuses = ['pending_review', 'alive', 'at_risk', 'missed', 'dead', 'rejected'];
  const verStatuses = ['approved', 'manual_review', 'rejected'];
  const healthStatuses = ['healthy', 'needs_care', 'damaged', 'leafless_dormant', 'dead_suspected', 'uncertain'];
  const checkInKinds = ['on_time', 'late', 'recovery'];
  const origins = ['planted', 'existing'];

  const [
    users, banned, trees, treeBy, vers, verBy, openFlags, openFeedback,
    pendingRedemptions, profiles, inspections,
    healthBy, kindBy, missedTotal, missedOpen, recoveriesHeld, originBy, registrationsHeld,
  ] = await Promise.all([
    count(databases, COL.profiles),
    count(databases, COL.profiles, [Query.equal('isBanned', true)]),
    count(databases, COL.trees),
    Promise.all(treeStatuses.map((s) => count(databases, COL.trees, [Query.equal('status', s)]))),
    count(databases, COL.treeVerifications),
    Promise.all(verStatuses.map((s) => count(databases, COL.treeVerifications, [Query.equal('status', s)]))),
    count(databases, COL.fraudFlags, [Query.equal('resolved', false)]),
    count(databases, COL.feedback, [Query.equal('status', 'open')]),
    count(databases, COL.redemptions, [Query.equal('status', 'pending')]),
    pageAll(databases, COL.profiles, [], 1000),
    pageAll(databases, COL.aiInspections, [Query.greaterThan('createdAt', since)], 1000),
    Promise.all(healthStatuses.map((s) => count(databases, COL.trees, [Query.equal('healthStatus', s)]))),
    Promise.all(checkInKinds.map((k) => count(databases, COL.treeVerifications, [Query.equal('kind', k)]))),
    count(databases, COL.treeMissedPeriods),
    count(databases, COL.treeMissedPeriods, [Query.equal('recovered', false)]),
    count(databases, COL.treeVerifications, [
      Query.equal('kind', 'recovery'),
      Query.equal('status', 'manual_review'),
    ]),
    // The two registration workflows, counted apart. A tree that predates the
    // origin attribute reads as 'planted', which is what it is: the programme
    // was planting-only until existing-tree registration shipped.
    Promise.all(origins.map((o) => count(databases, COL.trees, [Query.equal('origin', o)]))),
    // Existing-tree registrations waiting on a person. Counted by origin and
    // status, both indexed, rather than by asking whether duplicateOfTreeId is
    // non-empty: that field is null on every row predating the attribute, and
    // is also empty for a registration held with no candidate to name — so the
    // question would both overcount and undercount. The reason a particular
    // registration is held is on the row itself.
    count(databases, COL.trees, [
      Query.equal('origin', 'existing'),
      Query.equal('status', 'pending_review'),
    ]).catch(() => 0),
  ]);

  const lifetime = sumField(profiles, 'creditsLifetime');
  const spent = sumField(profiles, 'creditsSpent');
  const co2Grams = sumField(profiles, 'co2OffsetGrams');
  const byStatus = Object.fromEntries(treeStatuses.map((s, i) => [s, treeBy[i]]));

  return {
    users: { total: users, banned },
    trees: { total: trees, byStatus },
    verifications: { total: vers, byStatus: Object.fromEntries(verStatuses.map((s, i) => [s, verBy[i]])) },
    credits: { lifetimeIssued: lifetime, spent, sampled: profiles.length, approximate: users > profiles.length },
    // Credited so far, from each approved check-in at the species' mature-tree
    // rate. An estimate of impact, not a measurement.
    co2: { offsetGrams: co2Grams, sampled: profiles.length, approximate: users > profiles.length },
    queue: { trees: treeBy[0], verifications: verBy[1] },
    open: { flags: openFlags, feedback: openFeedback, redemptions: pendingRedemptions },
    // The tracking picture: how many trees are keeping up, how many have
    // slipped, and how recovery is going.
    //
    // `overdue` is at_risk plus missed rather than a query on
    // consecutiveMisses, because those two statuses are defined as exactly the
    // states a tree with open missed periods holds. Deriving it from the
    // indexed status avoids a range query on an unindexed counter that could
    // disagree with the status ladder.
    tracking: {
      alive: byStatus.alive,
      atRisk: byStatus.at_risk,
      missed: byStatus.missed,
      overdue: byStatus.at_risk + byStatus.missed,
      dead: byStatus.dead,
      awaitingReview: treeBy[0] + verBy[1],
      byHealth: Object.fromEntries(healthStatuses.map((s, i) => [s, healthBy[i]])),
      // Trees that have never had a condition recorded: planted before the
      // health check existed, or not yet checked in.
      healthUnknown: Math.max(0, trees - healthBy.reduce((a, b) => a + b, 0)),
      byCheckInKind: Object.fromEntries(checkInKinds.map((k, i) => [k, kindBy[i]])),
      missedPeriods: { total: missedTotal, open: missedOpen, recovered: missedTotal - missedOpen },
      recoveriesAwaitingReview: recoveriesHeld,
      // The two registration workflows, counted apart.
      byOrigin: Object.fromEntries(origins.map((o, i) => [o, originBy[i]])),
      // Existing-tree registrations waiting on a person, whether for a
      // suspected duplicate or anything else.
      registrationsAwaitingReview: registrationsHeld,
    },
    ai: {
      windowDays,
      ...aggregateInspections(inspections),
      enabled: config['vision.ai_enabled'] !== false,
      model: config['vision.model'] ?? '',
      onUnavailable: config['vision.on_unavailable'] ?? 'approve',
      identityEnabled: config['vision.identity_enabled'] !== false,
    },
  };
}

async function list({ databases, body }) {
  const name = str(body.list, 32);
  const { queries, limit, offset } = buildListQuery(name, body);
  const res = await databases.listDocuments(DB, LISTS[name].col, queries);
  return {
    items: res.documents.map(sanitize),
    total: res.total ?? res.documents.length,
    limit,
    offset,
  };
}

/** Everything the review screen needs for one submission, in a single read. */
async function queue({ databases }) {
  const [trees, vers] = await Promise.all([
    databases.listDocuments(DB, COL.trees, [
      Query.equal('status', 'pending_review'),
      Query.orderAsc('$createdAt'),
      Query.limit(50),
    ]),
    databases.listDocuments(DB, COL.treeVerifications, [
      Query.equal('status', 'manual_review'),
      Query.orderAsc('$createdAt'),
      Query.limit(50),
    ]),
  ]);

  // Verifications only carry a tree id, so fetch those trees for the species,
  // nickname and original location.
  const treeIds = [...new Set(vers.documents.map((v) => v.treeId))];
  const parents = new Map();
  if (treeIds.length) {
    const res = await databases.listDocuments(DB, COL.trees, [
      Query.equal('$id', treeIds.slice(0, 100)),
      Query.limit(100),
    ]);
    for (const t of res.documents) parents.set(t.$id, t);
  }

  const userIds = [
    ...new Set([
      ...trees.documents.map((t) => t.ownerId),
      ...vers.documents.map((v) => v.userId),
    ]),
  ];
  const people = new Map();
  if (userIds.length) {
    const res = await databases.listDocuments(DB, COL.profiles, [
      Query.equal('$id', userIds.slice(0, 100)),
      Query.limit(100),
    ]);
    for (const p of res.documents) people.set(p.$id, p);
  }

  const who = (id) => {
    const p = people.get(id);
    return { userName: p?.name ?? '', userEmail: p?.email ?? '', trustScore: p?.trustScore ?? null, isBanned: !!p?.isBanned };
  };

  const items = [
    ...trees.documents.map((t) => ({
      kind: 'tree',
      id: t.$id,
      createdAt: t.$createdAt,
      userId: t.ownerId,
      ...who(t.ownerId),
      title: `${t.speciesName || 'Tree'}${t.nickname ? ` “${t.nickname}”` : ''}`,
      photoFileId: t.plantPhotoFileId,
      lat: t.lat,
      lng: t.lng,
      accuracyM: t.accuracyM,
      addressLabel: t.addressLabel,
      reason: t.rejectReason,
      aiVerdict: t.aiVerdict,
      aiConfidence: t.aiConfidence,
      aiModel: t.aiModel,
      // Which workflow this came through, and what the photos showed. A held
      // existing-tree registration is a different review from a held planting:
      // the question is "is this already on the books", and answering it needs
      // the baseline views and the tree it may duplicate.
      origin: t.origin ?? 'planted',
      maturity: t.maturity ?? '',
      speciesObserved: t.speciesObserved ?? '',
      baselinePhotoFileIds: t.baselinePhotoFileIds ?? '',
      duplicateOfTreeId: t.duplicateOfTreeId ?? '',
      duplicateConfidence: t.duplicateConfidence,
      duplicateDistanceM: t.duplicateDistanceM,
      heightCm: t.heightCm ?? 0,
    })),
    ...vers.documents.map((v) => {
      const t = parents.get(v.treeId);
      return {
        kind: 'verification',
        id: v.$id,
        createdAt: v.$createdAt,
        userId: v.userId,
        ...who(v.userId),
        title: `${v.kind === 'recovery' ? 'Recovery' : 'Check-in'} ${v.monthKey} · ${t?.speciesName || 'Tree'}${t?.nickname ? ` “${t.nickname}”` : ''}`,
        treeId: v.treeId,
        photoFileId: v.photoFileId,
        // The two references the comparison was made against, so the review
        // card can show the pair side by side straight away.
        originalPhotoFileId: t?.plantPhotoFileId ?? '',
        previousPhotoFileId: t?.lastApprovedPhotoFileId ?? '',
        lat: v.lat,
        lng: v.lng,
        accuracyM: v.accuracyM,
        distanceM: v.distanceM,
        heightCm: v.heightCm,
        reason: v.rejectReason,
        aiVerdict: v.aiVerdict,
        aiConfidence: v.aiConfidence,
        aiModel: v.aiModel,
        checkInKind: v.kind ?? '',
        isLate: v.isLate === true,
        missedPeriodsBefore: v.missedPeriodsBefore ?? 0,
        identityVerdict: v.identityVerdict ?? '',
        identityConfidence: v.identityConfidence,
        identityEvidence: v.identityEvidence ?? '',
        healthStatus: v.healthStatus ?? '',
        healthConfidence: v.healthConfidence,
        healthEvidence: v.healthEvidence ?? '',
        userCondition: v.userCondition ?? '',
        conditionNote: v.conditionNote ?? '',
        growthNote: v.growthNote ?? '',
        growthObserved: v.growthObserved ?? '',
        maturity: v.maturity ?? '',
        treeStatus: t?.status ?? '',
        treeHeightCm: t?.heightCm ?? 0,
        treeVerificationCount: t?.verificationCount ?? 0,
      };
    }),
  ].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  return { items, counts: { trees: trees.total, verifications: vers.total } };
}

const PHOTO_BUCKETS = new Set(['tree_photos', 'feedback_media', 'bill_docs', 'avatars']);
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

export function sniffMime(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return 'image/webp';
  if (bytes[0] === 0x25 && bytes[1] === 0x50) return 'application/pdf';
  return null;
}

/**
 * Buckets are private to each user, so the browser cannot fetch a photo
 * itself. The function reads it with the server key and hands back a data URL.
 */
async function photo({ storage, body }) {
  const bucketId = str(body.bucketId, 32) || 'tree_photos';
  const fileId = str(body.fileId, 64);
  if (!PHOTO_BUCKETS.has(bucketId)) throw new Rejected('bad_request', 'That bucket is not viewable.');
  if (!fileId) throw new Rejected('bad_request', 'fileId is required.');

  let bytes;
  try {
    bytes = new Uint8Array(await storage.getFileDownload(bucketId, fileId));
  } catch (e) {
    if (e.code === 404) throw new Rejected('not_found', 'That file no longer exists.');
    throw e;
  }
  if (bytes.length > MAX_PHOTO_BYTES) {
    throw new Rejected('too_large', 'That file is too large to preview.');
  }
  const mime = sniffMime(bytes);
  if (!mime) throw new Rejected('unsupported', 'That file type cannot be previewed.');

  return { dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, mime, bytes: bytes.length };
}

/**
 * The impact report. Footprints are fetched here only so they can be averaged
 * by buildReport, which publishes nothing below five members; this route never
 * returns a row of any of them.
 */
async function report({ databases, body }) {
  const months = Math.min(24, Math.max(3, Math.round(num(body.months, 12))));

  const [trees, verifications, profiles, footprints, species] = await Promise.all([
    readCapped(databases, COL.trees),
    readCapped(databases, COL.treeVerifications),
    readCapped(databases, COL.profiles),
    readCapped(databases, COL.footprints),
    databases.listDocuments(DB, COL.species, [Query.limit(100)]),
  ]);

  return buildReport({
    trees: trees.rows,
    verifications: verifications.rows,
    profiles: profiles.rows,
    footprints: footprints.rows,
    species: species.documents,
    months,
    capped: {
      trees: trees.capped,
      verifications: verifications.capped,
      profiles: profiles.capped,
      footprints: footprints.capped,
    },
  });
}

/**
 * Everything a reviewer needs to judge one tree, in a single read.
 *
 * The §21 review surface: the original planting photograph, the newest one that
 * passed review, the submission in question, both AI assessments with their
 * confidences, the GPS evidence, the height history, the missed periods, the
 * member, their fraud signals and the full check-in record.
 *
 * One route rather than the panel making eight queries, because these facts are
 * only meaningful together — a 28 m distance reading means one thing on a tree
 * with an unbroken record and another on a tree whose last three photos were
 * held for review. Photo *bytes* are not included: they are large, and the
 * panel fetches each through /admin/photo so only the ones actually looked at
 * are transferred.
 */
async function dossier({ databases, body }) {
  const treeId = str(body.treeId, 64);
  const verificationId = str(body.verificationId, 64);
  if (!treeId && !verificationId) {
    throw new Rejected('bad_request', 'treeId or verificationId is required.');
  }

  let focus = null;
  let id = treeId;

  if (verificationId) {
    try {
      focus = await databases.getDocument(DB, COL.treeVerifications, verificationId);
      id = focus.treeId;
    } catch (e) {
      if (e.code === 404) throw new Rejected('not_found', 'That check-in no longer exists.');
      throw e;
    }
  }

  let tree;
  try {
    tree = await databases.getDocument(DB, COL.trees, id);
  } catch (e) {
    if (e.code === 404) throw new Rejected('not_found', 'That tree no longer exists.');
    throw e;
  }

  const [verifications, missed, owner, flags] = await Promise.all([
    databases.listDocuments(DB, COL.treeVerifications, [
      Query.equal('treeId', id),
      Query.orderDesc('verifiedAt'),
      Query.limit(50),
    ]),
    databases.listDocuments(DB, COL.treeMissedPeriods, [
      Query.equal('treeId', id),
      Query.limit(100),
    ]),
    databases
      .getDocument(DB, COL.profiles, tree.ownerId)
      .catch(() => null),
    databases.listDocuments(DB, COL.fraudFlags, [
      Query.equal('userId', tree.ownerId),
      Query.orderDesc('createdAt'),
      Query.limit(25),
    ]),
  ]);

  const rows = verifications.documents;
  const approved = rows.filter((v) => v.status === 'approved');

  // What this tree has actually been paid, read from the ledger rather than the
  // cached counter on the tree, so a reviewer sees the real movements and the
  // keys that make them exactly-once.
  //
  // Deliberately sequenced after the read above: a credit row for a check-in is
  // keyed by that check-in's id, so the ids have to be in hand before the
  // ledger can be asked about them. Querying on the tree id alone would return
  // only the planting award and silently omit every check-in payment.
  const refIds = [id, ...rows.map((v) => v.$id)];
  const ledger = await databases
    .listDocuments(DB, COL.creditLedger, [
      Query.equal('refId', refIds.slice(0, 100)),
      Query.limit(100),
    ])
    .catch(() => ({ documents: [] }));

  // Only approved readings: a height on a held or rejected submission has not
  // been accepted as true, and charting it would present it as fact.
  const heightHistory = approved
    .filter((v) => num(v.heightCm, 0) > 0)
    .map((v) => ({ at: v.verifiedAt, heightCm: v.heightCm, monthKey: v.monthKey }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));

  const missedRows = [...missed.documents].sort((a, b) =>
    String(a.periodKey).localeCompare(String(b.periodKey)),
  );

  // Credits traceable to this tree: the planting award, keyed by the tree, plus
  // every check-in on it, keyed by its own row.
  const verIds = new Set(rows.map((v) => v.$id));
  const creditRows = (ledger.documents ?? []).filter(
    (row) => row.refId === id || verIds.has(row.refId),
  );

  // The tree this one may duplicate, for the side-by-side. Only what the
  // comparison needs: reading a second whole dossier to use two file ids is a
  // round trip for nothing.
  let duplicateCandidate = null;
  if (tree.duplicateOfTreeId) {
    try {
      const other = await databases.getDocument(DB, COL.trees, tree.duplicateOfTreeId);
      duplicateCandidate = {
        treeId: other.$id,
        ownerId: other.ownerId,
        sameOwner: other.ownerId === tree.ownerId,
        speciesName: other.speciesName ?? '',
        nickname: other.nickname ?? '',
        status: other.status,
        origin: other.origin ?? 'planted',
        plantedAt: other.plantedAt,
        registeredAt: other.registeredAt ?? null,
        originalFileId: other.plantPhotoFileId ?? '',
        baselinePhotoFileIds: other.baselinePhotoFileIds ?? '',
        lastApprovedFileId: other.lastApprovedPhotoFileId ?? '',
        lat: other.lat,
        lng: other.lng,
      };
    } catch {
      // The candidate may have been deleted since. The held registration is
      // still reviewable; there is simply nothing to compare it against.
    }
  }

  return {
    tree: sanitize(tree),
    focus: focus ? sanitize(focus) : null,
    duplicateCandidate,
    duplicateDistanceM: num(tree.duplicateDistanceM, 0) || null,
    photos: {
      // The permanent identity reference.
      originalFileId: tree.plantPhotoFileId ?? '',
      // The newest that passed review, which is the second image the
      // comparison was made against.
      lastApprovedFileId: tree.lastApprovedPhotoFileId ?? '',
      currentFileId: focus?.photoFileId ?? '',
      comparedToFileId: focus?.comparedToFileId ?? '',
      bucketId: 'tree_photos',
    },
    owner: owner
      ? {
          userId: owner.$id,
          name: owner.name ?? '',
          email: owner.email ?? '',
          trustScore: owner.trustScore ?? null,
          isBanned: !!owner.isBanned,
          treesPlanted: owner.treesPlanted ?? 0,
          treesAlive: owner.treesAlive ?? 0,
          streakCount: owner.streakCount ?? 0,
          creditsLifetime: owner.creditsLifetime ?? 0,
        }
      : null,
    verifications: rows.map(sanitize),
    missedPeriods: missedRows.map(sanitize),
    missedSummary: {
      total: missedRows.length,
      open: missedRows.filter((r) => r.recovered !== true).length,
      openPeriodKeys: missedRows.filter((r) => r.recovered !== true).map((r) => r.periodKey),
    },
    heightHistory,
    flags: flags.documents.map(sanitize),
    unresolvedFlags: flags.documents.filter((f) => !f.resolved).length,
    credits: {
      entries: creditRows.map((row) => ({
        delta: row.delta,
        source: row.source,
        note: row.note ?? '',
        occurredAt: row.occurredAt,
        idempotencyKey: row.idempotencyKey,
      })),
      total: creditRows.reduce((sum, row) => sum + num(row.delta, 0), 0),
    },
    counts: {
      approved: approved.length,
      held: rows.filter((v) => v.status === 'manual_review').length,
      rejected: rows.filter((v) => v.status === 'rejected').length,
      recoveries: rows.filter((v) => v.kind === 'recovery').length,
    },
  };
}

export const READ_ROUTES = {
  '/admin/whoami': whoami,
  '/admin/stats': stats,
  '/admin/list': list,
  '/admin/queue': queue,
  '/admin/report': report,
  '/admin/photo': photo,
  '/admin/tree/dossier': dossier,
};
