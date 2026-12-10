import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { IndexType } from 'node-appwrite';

import { BUCKETS, COLLECTIONS, CONFIG_SEED } from '../../../../scripts/schema.mjs';
import { CONFIG_SPEC } from './config_spec.js';
import { COL } from './context.js';
import { HEALTH_STATUSES } from './health.js';
import { IDENTITY_VERDICTS } from './identity.js';
import { CHECK_IN_KINDS } from './tree_schedule.js';
import { MATURITY_STAGES, TREE_ORIGINS } from './maturity.js';
import { JPEG, fakeDb } from './fake_appwrite.js';
import { plant, recover, verify } from '../routes/tree.js';
import { sweep } from '../routes/tasks.js';

/**
 * Does the database the provisioner builds match the one the code writes to?
 *
 * This is the failure mode a schema change invites and that no amount of logic
 * testing catches: a route writes a field, the provisioner never created it,
 * and Appwrite rejects the whole document at runtime. In production that looks
 * like "check-ins stopped working", with nothing wrong in the logic.
 *
 * So rather than a hand-kept list of expected attributes — which rots the first
 * time somebody adds a field — the lifecycle is actually run against an
 * in-memory database that records every key written to every collection, and
 * each one is then looked up in scripts/schema.mjs. A field the provisioner
 * does not create fails here.
 *
 * Appwrite itself cannot be reached from a test run, so this does not prove the
 * live project is provisioned. It proves the schema definition and the code
 * agree, which is the half that can be checked without credentials.
 *
 * Note: this is the one test that reaches outside functions/api, so the
 * provisioner's own dependencies must be installed for it to run —
 * `cd scripts && npm ci`. schema.mjs imports Permission, Role and IndexType
 * from node-appwrite, and Node resolves those from scripts/node_modules.
 */

const byId = new Map(COLLECTIONS.map((c) => [c.id, c]));

/** Attribute keys a collection declares, plus the fields Appwrite itself owns. */
function declared(collectionId) {
  const spec = byId.get(collectionId);
  assert.ok(spec, `collection "${collectionId}" is not in schema.mjs`);
  return new Set(spec.attributes.map((a) => a.key));
}

// ---------------------------------------------------------------------------
// Shape of the definition
// ---------------------------------------------------------------------------

test('every collection id is unique and matches what the code refers to', () => {
  const ids = COLLECTIONS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate collection id');

  // Every name in COL must exist in the schema, or a route is writing to a
  // collection nobody provisions.
  for (const [key, id] of Object.entries(COL)) {
    assert.ok(byId.has(id), `COL.${key} = "${id}" is not declared in schema.mjs`);
  }
});

test('the missed-period collection is declared with the index its guarantee rests on', () => {
  const spec = byId.get('tree_missed_periods');
  assert.ok(spec);

  // Exactly-once counting is this index. Without it, two concurrent sweeps
  // would both record the same missed month.
  const unique = spec.indexes.find((i) => i.type === IndexType.Unique);
  assert.ok(unique, 'no unique index');
  assert.deepEqual(unique.attributes, ['treeId', 'periodKey']);

  for (const key of ['treeId', 'userId', 'periodKey', 'detectedAt']) {
    assert.ok(
      spec.attributes.find((a) => a.key === key)?.required,
      `${key} should be required`,
    );
  }
  // Server-only writes, with per-document read grants for the owner.
  assert.deepEqual(spec.permissions, []);
  assert.equal(spec.documentSecurity, true);
});

test('the indexes credits and check-ins depend on are unique', () => {
  const uniqueOn = (collection, attributes) => {
    const spec = byId.get(collection);
    return spec.indexes.some(
      (i) => i.type === IndexType.Unique && i.attributes.join(',') === attributes.join(','),
    );
  };

  // One payout per key, ever.
  assert.ok(uniqueOn('credit_ledger', ['idempotencyKey']));
  // One counted check-in per tree per calendar month.
  assert.ok(uniqueOn('tree_verifications', ['treeId', 'monthKey']));
  // One record per missed period.
  assert.ok(uniqueOn('tree_missed_periods', ['treeId', 'periodKey']));
});

test('every index names attributes the collection actually declares', () => {
  // A typo in an index attribute makes provisioning fail with a message that
  // does not say which collection, so it is worth catching here.
  for (const spec of COLLECTIONS) {
    const keys = declared(spec.id);
    for (const index of spec.indexes ?? []) {
      for (const attribute of index.attributes) {
        assert.ok(
          keys.has(attribute),
          `${spec.id}.${index.key} indexes "${attribute}", which is not an attribute`,
        );
      }
      if (index.orders) {
        assert.equal(
          index.orders.length,
          index.attributes.length,
          `${spec.id}.${index.key} has ${index.orders.length} orders for ${index.attributes.length} attributes`,
        );
      }
    }
  }
});

test('the sweeper has an index for the question it asks', () => {
  // It looks for tracked trees whose window has already closed. Ordering by
  // the opening date is the wrong end of the window for that.
  const spec = byId.get('trees');
  assert.ok(
    spec.indexes.some((i) => i.attributes.join(',') === 'status,verifyWindowEnd'),
    'no (status, verifyWindowEnd) index',
  );
  // And the admin panel filters trees by condition.
  assert.ok(spec.indexes.some((i) => i.attributes.join(',') === 'healthStatus'));
});

test('a tree timeline can be read in order without a table scan', () => {
  const spec = byId.get('tree_verifications');
  assert.ok(spec.indexes.some((i) => i.attributes.join(',') === 'treeId,verifiedAt'));
});

test('new attributes added to collections that already hold rows are optional', () => {
  // A required attribute has no value to give the documents already there, so
  // provisioning it against a live project fails.
  const added = {
    trees: [
      'healthStatus', 'healthConfidence', 'healthAssessedAt', 'healthSource',
      'lastApprovedPhotoFileId', 'lastApprovedAt', 'missedPeriods', 'recoveryCount',
      'lastRecoveredAt', 'lastMissedProcessedAt', 'lastMissedPeriodKey',
      'identityVerdict', 'identityConfidence', 'closedAt', 'closedReason',
    ],
    tree_verifications: [
      'kind', 'isLate', 'missedPeriodsBefore', 'periodKey', 'healthStatus',
      'healthConfidence', 'healthEvidence', 'identityVerdict', 'identityConfidence',
      'identityEvidence', 'identityModel', 'comparedToFileId', 'userCondition',
      'conditionNote', 'growthNote',
    ],
  };

  for (const [collection, keys] of Object.entries(added)) {
    const spec = byId.get(collection);
    for (const key of keys) {
      const attr = spec.attributes.find((a) => a.key === key);
      assert.ok(attr, `${collection}.${key} is missing`);
      assert.ok(!attr.required, `${collection}.${key} must not be required`);
    }
  }
});

test('no existing attribute was removed or narrowed', () => {
  // The documented rule: extend, never remove. These are the fields the
  // Flutter models and the admin panel read today.
  const mustKeep = {
    trees: [
      'ownerId', 'speciesCode', 'speciesName', 'nickname', 'lat', 'lng', 'geohash',
      'accuracyM', 'addressLabel', 'plantPhotoFileId', 'plantPhash', 'plantedAt',
      'status', 'rejectReason', 'verificationCount', 'consecutiveMisses', 'heightCm',
      'creditsVested', 'creditsPending', 'vestingMonths', 'nextVerifyAfter',
      'verifyWindowEnd', 'lastVerifiedAt', 'markerCode', 'aiVerdict', 'aiConfidence',
      'aiModel', 'altitudeM', 'fixCapturedAt',
    ],
    tree_verifications: [
      'treeId', 'userId', 'monthKey', 'photoFileId', 'phash', 'lat', 'lng',
      'accuracyM', 'distanceM', 'labels', 'plantConfidence', 'heightCm', 'status',
      'rejectReason', 'creditsAwarded', 'phashDistanceToNearest', 'verifiedAt',
    ],
    notifications: ['userId', 'title', 'body', 'type', 'refId', 'deepLink', 'isRead', 'createdAt'],
    credit_ledger: ['userId', 'delta', 'balanceAfter', 'source', 'refId', 'idempotencyKey', 'note', 'occurredAt'],
  };

  for (const [collection, keys] of Object.entries(mustKeep)) {
    const have = declared(collection);
    for (const key of keys) {
      assert.ok(have.has(key), `${collection}.${key} was removed`);
    }
  }
});

test('the tree status enum is unchanged, because an enum cannot be widened in place', () => {
  const status = byId.get('trees').attributes.find((a) => a.key === 'status');
  assert.equal(status.kind, 'enum');
  assert.deepEqual(status.elements, [
    'pending_review', 'alive', 'at_risk', 'missed', 'dead', 'rejected',
  ]);

  const verStatus = byId.get('tree_verifications').attributes.find((a) => a.key === 'status');
  assert.deepEqual(verStatus.elements, ['approved', 'rejected', 'manual_review']);

  // The notification types the reminders use must already be in the enum.
  const types = byId.get('notifications').attributes.find((a) => a.key === 'type');
  for (const used of ['verify_due', 'verify_result', 'system']) {
    assert.ok(types.elements.includes(used), `notifications.type is missing "${used}"`);
  }

  // The fraud kinds the new code raises must already exist too.
  const kinds = byId.get('fraud_flags').attributes.find((a) => a.key === 'kind');
  for (const used of ['mock_location', 'duplicate_photo', 'not_a_plant', 'out_of_radius', 'manual_report']) {
    assert.ok(kinds.elements.includes(used), `fraud_flags.kind is missing "${used}"`);
  }
});

test('the new vocabularies are stored as strings, so they can grow later', () => {
  const stringAttr = (collection, key) => {
    const a = byId.get(collection).attributes.find((x) => x.key === key);
    assert.ok(a, `${collection}.${key} missing`);
    assert.equal(a.kind, 'string', `${collection}.${key} should be a string, not an enum`);
    return a;
  };

  // Each has to hold its longest value.
  const health = stringAttr('trees', 'healthStatus');
  assert.ok(health.size >= Math.max(...HEALTH_STATUSES.map((s) => s.length)));

  const identity = stringAttr('trees', 'identityVerdict');
  assert.ok(
    identity.size >= Math.max(...IDENTITY_VERDICTS.map((s) => s.length)),
    `identityVerdict is ${identity.size}, needs ${Math.max(...IDENTITY_VERDICTS.map((s) => s.length))}`,
  );
  // And the two new vocabularies the registration workflow stores.
  const maturity = stringAttr('trees', 'maturity');
  assert.ok(maturity.size >= Math.max(...MATURITY_STAGES.map((s) => s.length)));
  const origin = stringAttr('trees', 'origin');
  assert.ok(origin.size >= Math.max(...TREE_ORIGINS.map((s) => s.length)));

  const kind = stringAttr('tree_verifications', 'kind');
  assert.ok(kind.size >= Math.max(...CHECK_IN_KINDS.map((s) => s.length)));

  // A month key is exactly 'YYYY-MM'.
  assert.equal(stringAttr('tree_verifications', 'periodKey').size, 7);
  assert.equal(stringAttr('tree_missed_periods', 'periodKey').size, 7);
});

test('nothing that mints credits is writable by a client', () => {
  const privileged = [
    'profiles', 'trees', 'tree_verifications', 'tree_missed_periods',
    'credit_ledger', 'redemptions', 'notifications', 'photo_hashes',
    'fraud_flags', 'ai_inspections', 'admin_actions', 'footprints',
  ];
  for (const id of privileged) {
    const spec = byId.get(id);
    assert.deepEqual(spec.permissions, [], `${id} grants collection-level permissions`);
    assert.equal(spec.documentSecurity, true, `${id} should use document security`);
  }
});

test('the tree photo bucket stays private and the new code adds no public one', () => {
  const bucket = BUCKETS.find((b) => b.id === 'tree_photos');
  assert.equal(bucket.fileSecurity, true);
  assert.equal(bucket.encryption, true);
  // Create only: a member uploads, and reads are granted per file.
  assert.equal(bucket.permissions.length, 1);
  assert.match(String(bucket.permissions[0]), /create/);
  assert.doesNotMatch(String(bucket.permissions[0]), /read/);
});

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

test('every key the admin panel may edit is seeded, and every seeded key is used', () => {
  const seeded = new Map(CONFIG_SEED.map(([key, value, type]) => [key, { value, type }]));

  for (const key of Object.keys(CONFIG_SPEC)) {
    assert.ok(seeded.has(key), `${key} is editable but never seeded, so configSet returns not_found`);
  }

  // The new keys, with the defaults the code falls back to.
  const expected = {
    'tree.late_grace_days': '7',
    'tree.grace_misses': '2',
    'tree.recovery_max_months': '24',
    'tree.register_credits': '0',
    'tree.duplicate_radius_m': '25',
    'tree.register_require_angles': '2',
    'vision.identity_enabled': 'true',
    'vision.identity_confidence_min': '0.6',
    'vision.identity_hard_reject': 'false',
    'vision.identity_uncertain_action': 'review',
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.ok(seeded.has(key), `${key} is not seeded`);
    assert.equal(seeded.get(key).value, value, `${key} default`);
  }
});

test('a seeded value satisfies its own editable range', () => {
  const seeded = new Map(CONFIG_SEED.map(([key, value]) => [key, value]));
  for (const [key, spec] of Object.entries(CONFIG_SPEC)) {
    const raw = seeded.get(key);
    if (spec.type === 'int' || spec.type === 'float') {
      const n = Number(raw);
      assert.ok(Number.isFinite(n), `${key} = "${raw}" is not a number`);
      assert.ok(n >= spec.min && n <= spec.max, `${key} = ${n} is outside ${spec.min}..${spec.max}`);
    }
    if (spec.type === 'bool') assert.ok(['true', 'false'].includes(raw), `${key} = ${raw}`);
    if (spec.type === 'enum') assert.ok(spec.options.includes(raw), `${key} = ${raw}`);
  }
});

test('the dangerous switches are off by default', () => {
  const seeded = new Map(CONFIG_SEED.map(([key, value]) => [key, value]));
  // A confident "different tree" holds for review rather than refusing an
  // honest member outright.
  assert.equal(seeded.get('vision.identity_hard_reject'), 'false');
  // An uncertain identity match is never approved automatically.
  assert.equal(seeded.get('vision.identity_uncertain_action'), 'review');
  // And registering a tree that was already standing pays nothing. Mature
  // trees are everywhere, so any figure above zero here is unbounded.
  assert.equal(seeded.get('tree.register_credits'), '0');
});

// ---------------------------------------------------------------------------
// The contract: every field the code writes is provisioned
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;
let clockOn = false;

function at(isoString) {
  const ms = new Date(isoString).getTime();
  if (clockOn) mock.timers.setTime(ms);
  else {
    mock.timers.enable({ apis: ['Date'], now: ms });
    clockOn = true;
  }
}

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'k';
  globalThis.fetch = async (_url, init) => {
    const isIdentity = String(init?.body ?? '').includes('REFERENCE');
    const payload = isIdentity
      ? {
          identity: 'strong', identityConfidence: 0.9, identityEvidence: ['trunk'],
          treePresent: true, health: 'healthy', healthConfidence: 0.9,
          healthEvidence: ['canopy'], isRealPhoto: true, concerns: [],
        }
      : {
          isPlant: true, isRealPhoto: true, isFreshlyPlanted: true, species: 'Neem',
          speciesMatches: true, confidence: 0.9, concerns: [],
        };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    };
  };
});

afterEach(() => {
  mock.timers.reset();
  clockOn = false;
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

test('every field written anywhere in the tree lifecycle is declared in the schema', async () => {
  // Records what the code writes, then checks it against the provisioner's
  // definition. Catches a field added to a route without a matching schema
  // change, which Appwrite would refuse at runtime.
  const written = new Map();
  const note = (collection, data) => {
    const seen = written.get(collection) ?? new Set();
    for (const key of Object.keys(data ?? {})) seen.add(key);
    written.set(collection, seen);
  };

  const db = fakeDb(
    {
      profiles: [{
        $id: 'u1', userId: 'u1', name: 'Asha', email: 'a@b.c', creditsAvailable: 0,
        creditsLifetime: 0, creditsSpent: 0, xp: 0, level: 1, treesPlanted: 0,
        treesAlive: 0, co2OffsetGrams: 0, streakCount: 0, longestStreak: 0,
        trustScore: 100, isBanned: false,
      }],
      species: [{ $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12, co2PerYearGrams: 21000 }],
    },
    { onCreate: note, onUpdate: note },
  );

  const storage = {
  getFile: async (_bucket, fileId) => ({ $id: fileId, $permissions: ['read("user:u1")'] }),
  getFileDownload: async () => JPEG,
};
  const user = { $id: 'u1', email: 'a@b.c', labels: [] };
  const config = { 'vision.retry_delay_ms': 1 };
  const ctx = (body) => ({ databases: db, storage, user, body, config, log: () => {} });

  // Register, check in on time, lapse, sweep, then recover: between them these
  // touch every collection and every field the feature writes.
  at('2026-01-02T08:00:00Z');
  const { tree } = await plant(
    ctx({
      speciesCode: 'neem', nickname: 'Shady', lat: 12.97, lng: 77.59, accuracyM: 8,
      photoFileId: 'p1', phash: 'aaaa111122223333', mocked: false, plantConfidence: 0.9,
      heightCm: 40, addressLabel: 'Koramangala, Bengaluru', labels: ['Tree:0.9'],
      altitudeM: 920, altitudeAccuracyM: 3, headingDeg: 180, speedMps: 0,
      fixCapturedAt: '2026-01-02T07:59:00.000Z',
    }),
  );

  at('2026-02-03T09:00:00Z');
  await verify(
    ctx({
      treeId: tree.$id, lat: 12.97, lng: 77.59, accuracyM: 8, photoFileId: 'v1',
      phash: 'bbbb444455556666', mocked: false, heightCm: 60, plantConfidence: 0.9,
      labels: ['Tree:0.9'], condition: 'healthy', conditionNote: 'watered weekly',
      growthNote: 'new shoots',
    }),
  );

  at('2026-06-20T03:15:00Z');
  await sweep({ databases: db, body: {}, config, log: () => {} });

  at('2026-06-22T10:00:00Z');
  await recover(
    ctx({
      treeId: tree.$id, lat: 12.97, lng: 77.59, accuracyM: 8, photoFileId: 'v2',
      phash: 'cccc777788889999', mocked: false, heightCm: 95, plantConfidence: 0.9,
      labels: ['Tree:0.9'], condition: 'needs_care', conditionNote: 'dry soil',
    }),
  );

  // Something must have been written to each of these, or the walk above
  // missed a path and this test is not proving what it claims.
  for (const collection of [
    'trees', 'tree_verifications', 'tree_missed_periods', 'credit_ledger',
    'profiles', 'notifications', 'photo_hashes', 'ai_inspections',
  ]) {
    assert.ok(written.get(collection)?.size, `nothing was written to ${collection}`);
  }

  const problems = [];
  for (const [collection, keys] of written) {
    const allowed = declared(collection);
    for (const key of keys) {
      // Appwrite owns the $-prefixed fields.
      if (key.startsWith('$')) continue;
      if (!allowed.has(key)) problems.push(`${collection}.${key}`);
    }
  }

  assert.deepEqual(problems, [], `written but never provisioned: ${problems.join(', ')}`);
});

test('a string the code writes cannot exceed the size the schema declares', async () => {
  // An oversize value fails the whole document write, so a long AI note or a
  // long member comment must be clamped before it is stored.
  const tooLong = new Map();
  const check = (collection, data) => {
    const spec = byId.get(collection);
    if (!spec) return;
    for (const [key, value] of Object.entries(data ?? {})) {
      if (typeof value !== 'string') continue;
      const attr = spec.attributes.find((a) => a.key === key);
      if (!attr || attr.kind !== 'string') continue;
      if (value.length > attr.size) {
        tooLong.set(`${collection}.${key}`, `${value.length} > ${attr.size}`);
      }
    }
  };

  const db = fakeDb(
    {
      profiles: [{
        $id: 'u1', userId: 'u1', name: 'Asha', email: 'a@b.c', creditsAvailable: 0,
        creditsLifetime: 0, xp: 0, level: 1, treesPlanted: 0, treesAlive: 0,
        co2OffsetGrams: 0, streakCount: 0, longestStreak: 0, trustScore: 100, isBanned: false,
      }],
      species: [{ $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12 }],
    },
    { onCreate: check, onUpdate: check },
  );

  const long = 'x'.repeat(4000);
  globalThis.fetch = async (_url, init) => {
    const isIdentity = String(init?.body ?? '').includes('REFERENCE');
    const payload = isIdentity
      ? {
          identity: 'strong', identityConfidence: 0.9,
          identityEvidence: [long, long, long, long],
          treePresent: true, health: 'healthy', healthConfidence: 0.9,
          healthEvidence: [long, long], isRealPhoto: true, concerns: [long],
        }
      : {
          isPlant: true, isRealPhoto: true, isFreshlyPlanted: true,
          species: long, speciesMatches: true, confidence: 0.9, concerns: [long],
        };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    };
  };

  const storage = {
  getFile: async (_bucket, fileId) => ({ $id: fileId, $permissions: ['read("user:u1")'] }),
  getFileDownload: async () => JPEG,
};
  const user = { $id: 'u1', email: 'a@b.c', labels: [] };
  const config = { 'vision.retry_delay_ms': 1 };
  const ctx = (body) => ({ databases: db, storage, user, body, config, log: () => {} });

  at('2026-01-02T08:00:00Z');
  const { tree } = await plant(
    ctx({
      speciesCode: 'neem', nickname: long, lat: 12.97, lng: 77.59, accuracyM: 8,
      photoFileId: 'p1', phash: 'aaaa111122223333', mocked: false, plantConfidence: 0.9,
      addressLabel: long,
    }),
  );

  at('2026-02-03T09:00:00Z');
  await verify(
    ctx({
      treeId: tree.$id, lat: 12.97, lng: 77.59, accuracyM: 8, photoFileId: 'v1',
      phash: 'bbbb444455556666', mocked: false, heightCm: 60, plantConfidence: 0.9,
      conditionNote: long, growthNote: long, labels: Array(200).fill(long),
    }),
  );

  assert.deepEqual([...tooLong.entries()], [], 'values written longer than the schema allows');
});
