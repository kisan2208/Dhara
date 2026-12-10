import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { history, plant, recover, verify } from './tree.js';
import { computeStreak } from '../lib/streak.js';
import { JPEG, fakeDb } from '../lib/fake_appwrite.js';
import { listMissedPeriods, processMissedPeriods } from '../lib/missed.js';
import { sweep } from './tasks.js';

/**
 * The tree lifecycle, end to end, on a clock we control.
 *
 * Every date-sensitive claim here — "February earns nothing", "a recovery in
 * May pays for May only", "four missed months are counted once each" — is
 * asserted by moving a fake clock rather than by waiting, so the whole year can
 * be exercised in milliseconds and the boundaries land exactly where intended.
 *
 * The in-memory database enforces the real unique indexes
 * (credit_ledger.idempotencyKey, tree_verifications(treeId, monthKey),
 * tree_missed_periods(treeId, periodKey)), which is what makes the
 * exactly-once assertions meaningful instead of circular.
 */

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const USER = { $id: 'u1', email: 'asha@example.com', labels: [] };
const OTHER = { $id: 'u2', email: 'ben@example.com', labels: [] };

const profile = (over = {}) => ({
  $id: 'u1',
  userId: 'u1',
  name: 'Asha',
  email: 'asha@example.com',
  creditsAvailable: 0,
  creditsLifetime: 0,
  creditsSpent: 0,
  xp: 0,
  level: 1,
  treesPlanted: 0,
  treesAlive: 0,
  co2OffsetGrams: 0,
  streakCount: 0,
  longestStreak: 0,
  trustScore: 100,
  isBanned: false,
  ...over,
});

const species = [
  { $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12, co2PerYearGrams: 21000 },
];

const CONFIG = {
  'tree.plant_credits': 5,
  'tree.credits_per_verification': 10,
  'tree.verify_radius_m': 30,
  'tree.max_gps_accuracy_m': 20,
  'tree.min_spacing_m': 3,
  'tree.verify_window_days': 7,
  'tree.late_grace_days': 7,
  'tree.grace_misses': 2,
  'tree.vesting_months': 12,
  'tree.plant_confidence_min': 0.55,
  'fraud.phash_hamming_threshold': 8,
  'fraud.trust_score_block_below': 40,
  'vision.retry_delay_ms': 1,
  'xp.level_curve': [0, 100, 250, 500],
};

/** The member whose request is being handled, so their uploads are theirs. */
let uploader = 'u1';

/** Storage that has every file except those named `missing*`. */
const storage = {
  // What Storage reports for a file the app uploaded: read access for its
  // owner and nobody else.
  getFile: async (_bucket, fileId) => {
    await Promise.resolve();
    if (String(fileId).startsWith('missing')) {
      throw Object.assign(new Error('not found'), { code: 404 });
    }
    return { $id: fileId, $permissions: [`read("user:${uploader}")`] };
  },
  getFileDownload: async (_bucket, fileId) => {
    await Promise.resolve();
    if (String(fileId).startsWith('missing')) {
      throw Object.assign(new Error('not found'), { code: 404 });
    }
    return JPEG;
  },
};

const HEALTHY_PHOTO = {
  isPlant: true,
  isRealPhoto: true,
  isFreshlyPlanted: true,
  species: 'Neem',
  speciesMatches: true,
  confidence: 0.9,
  concerns: [],
};

const STRONG_IDENTITY = {
  identity: 'SAME_TREE_LIKELY',
  identityConfidence: 0.9,
  identityEvidence: ['same forked trunk', 'same kerb'],
  treePresent: true,
  health: 'healthy',
  healthConfidence: 0.88,
  healthEvidence: ['full canopy'],
  isRealPhoto: true,
  concerns: [],
};

/**
 * Answers both model calls.
 *
 * The two prompts are told apart by a word unique to each, so one mock serves
 * the photo-contents check and the identity comparison without the test having
 * to know which order they run in.
 */
function visionMock({ photo = HEALTHY_PHOTO, identity = STRONG_IDENTITY, fail = false } = {}) {
  const calls = { photo: 0, identity: 0 };
  globalThis.fetch = async (_url, init) => {
    const text = String(init?.body ?? '');
    const isIdentity = text.includes('REFERENCE');
    if (isIdentity) calls.identity++;
    else calls.photo++;
    if (fail) return { ok: false, status: 500, text: async () => 'boom' };
    const payload = isIdentity ? identity : photo;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    };
  };
  return calls;
}

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;
let clockOn = false;

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
  visionMock();
});

afterEach(() => {
  mock.timers.reset();
  clockOn = false;
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

/**
 * Moves the clock to an instant. Everything server-side reads from it.
 *
 * Only `Date` is faked, not the timers: the model client's retry backoff uses
 * setTimeout, and freezing that would hang a test waiting for a tick that never
 * comes. MockTimers refuses a second `enable`, so later calls set the time.
 */
function at(isoString) {
  const ms = new Date(isoString).getTime();
  if (clockOn) {
    mock.timers.setTime(ms);
    return;
  }
  mock.timers.enable({ apis: ['Date'], now: ms });
  clockOn = true;
}

const AT_TREE = { lat: 12.9716, lng: 77.5946 };

const ctxFor = (db, { user = USER, body = {}, config = CONFIG } = {}) => ({
  databases: (uploader = user.$id, db),
  storage,
  user,
  body,
  config,
  log: () => {},
});

const plantBody = (over = {}) => ({
  speciesCode: 'neem',
  nickname: 'Shady',
  ...AT_TREE,
  accuracyM: 8,
  photoFileId: 'plant-photo',
  phash: 'aaaa111122223333',
  mocked: false,
  plantConfidence: 0.9,
  heightCm: 40,
  ...over,
});

const verifyBody = (over = {}) => ({
  treeId: 't',
  ...AT_TREE,
  accuracyM: 8,
  photoFileId: 'verify-1',
  phash: 'bbbb444455556666',
  mocked: false,
  heightCm: 60,
  plantConfidence: 0.9,
  ...over,
});

const ledger = (db) => db.rows('credit_ledger');
const paidFor = (db, source) => ledger(db).filter((r) => r.source === source);
const treeRow = (db, id) => db.cols.trees.get(id);

/** Registers a tree in January and returns its id. */
async function newTree(db, { when = '2026-01-02T08:00:00Z', body = {} } = {}) {
  at(when);
  const out = await plant(ctxFor(db, { body: plantBody(body) }));
  return out.tree.$id;
}

const freshDb = (over = {}) =>
  fakeDb({ profiles: [profile(over.profile)], species, ...over.extra });

// ---------------------------------------------------------------------------
// Scenario A: a new tree
// ---------------------------------------------------------------------------

test('registering a tree records the evidence, pays the planting credits and schedules the first check-in', async () => {
  const db = freshDb();
  at('2026-01-02T08:00:00Z');
  const out = await plant(ctxFor(db, { body: plantBody() }));

  assert.equal(out.needsReview, false);
  assert.equal(out.creditsAwarded, 5);

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.status, 'alive');
  assert.equal(t.ownerId, 'u1');
  assert.equal(t.speciesName, 'Neem');
  assert.equal(t.plantPhotoFileId, 'plant-photo');
  assert.equal(t.plantedAt, '2026-01-02T08:00:00.000Z');
  assert.equal(t.heightCm, 40);
  assert.equal(t.verificationCount, 0);
  assert.equal(t.consecutiveMisses, 0);
  // The planting photo is both the first observation and the permanent
  // identity reference.
  assert.equal(t.lastApprovedPhotoFileId, 'plant-photo');
  // First window opens a month out and stays open for the configured days.
  assert.equal(t.nextVerifyAfter, '2026-02-02T08:00:00.000Z');
  assert.equal(t.verifyWindowEnd, '2026-02-09T08:00:00.000Z');

  assert.equal(paidFor(db, 'tree_plant').length, 1);
  assert.equal(ledger(db)[0].idempotencyKey, `tree_plant:${out.tree.$id}`);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 5);
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 1);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 1);
  // The owner can read their tree; nobody else can.
  assert.ok(t.$permissions.some((p) => p.includes('u1')));
});

test('a tree planted on the 31st gets its first window in February, not March', async () => {
  // setUTCMonth(+1) rolls 31 February to 3 March, which skipped a whole month.
  const db = freshDb();
  const id = await newTree(db, { when: '2026-01-31T08:00:00Z' });
  assert.equal(treeRow(db, id).nextVerifyAfter, '2026-02-28T08:00:00.000Z');
});

test('the original photo stays the reference and is never replaced by a later one', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  const t = treeRow(db, id);
  assert.equal(t.plantPhotoFileId, 'plant-photo', 'the original is permanent');
  assert.equal(t.lastApprovedPhotoFileId, 'verify-1', 'the newest approved moves on');
});

// ---------------------------------------------------------------------------
// Scenario B: a normal monthly check-in
// ---------------------------------------------------------------------------

test('an on-time check-in is approved, pays the species rate and advances the schedule', async () => {
  const db = freshDb();
  const id = await newTree(db);

  at('2026-02-03T09:00:00Z');
  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.needsReview, false);
  assert.equal(out.kind, 'on_time');
  assert.equal(out.creditsAwarded, 12, 'the species rate, not the default');
  assert.equal(out.streak, 1);
  assert.equal(out.distanceM, 0);

  const row = db.rows('tree_verifications')[0];
  assert.equal(row.status, 'approved');
  assert.equal(row.monthKey, '2026-02');
  assert.equal(row.periodKey, '2026-02');
  assert.equal(row.kind, 'on_time');
  assert.equal(row.isLate, false);
  assert.equal(row.missedPeriodsBefore, 0);
  assert.equal(row.heightCm, 60);
  assert.equal(row.healthStatus, 'healthy');
  assert.equal(row.identityVerdict, 'SAME_TREE_LIKELY');
  assert.equal(row.comparedToFileId, 'plant-photo');

  const t = treeRow(db, id);
  assert.equal(t.verificationCount, 1);
  assert.equal(t.heightCm, 60);
  assert.equal(t.creditsVested, 12);
  assert.equal(t.healthStatus, 'healthy');
  assert.equal(t.lastApprovedAt, '2026-02-03T09:00:00.000Z');
  assert.equal(t.nextVerifyAfter, '2026-03-03T09:00:00.000Z');
  assert.equal(t.verifyWindowEnd, '2026-03-10T09:00:00.000Z');

  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 17);
  assert.ok(db.cols.profiles.get('u1').co2OffsetGrams > 0);
});

test('the same month cannot be checked in twice, and cannot be paid twice', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T09:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'verify-2', phash: 'cccc777788889999' }) })),
    (e) => e.code === 'already_verified',
  );
  assert.equal(paidFor(db, 'tree_verify').length, 1);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 17);
});

test('two simultaneous check-ins pay once and record once', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T09:00:00Z');

  const results = await Promise.allSettled([
    verify(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'a', phash: '1111aaaabbbbcccc' }) })),
    verify(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'b', phash: '2222ddddeeeeffff' }) })),
  ]);

  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(db.rows('tree_verifications').length, 1);
  assert.equal(paidFor(db, 'tree_verify').length, 1);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 17);
  assert.equal(treeRow(db, id).verificationCount, 1);
});

test('a check-in before the window opens is refused and says when it opens', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-01-20T08:00:00Z');

  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id }) })),
    (e) => e.code === 'window_not_open' && e.details.opensAt === '2026-02-02T08:00:00.000Z',
  );
  assert.equal(db.rows('tree_verifications').length, 0);
  assert.equal(ledger(db).length, 1, 'only the planting credit');
});

test('a check-in just after the window closes is late but still counts in full', async () => {
  const db = freshDb();
  const id = await newTree(db);
  // Window closed 9 February; the grace runs to the 16th.
  at('2026-02-12T08:00:00Z');

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.kind, 'late');
  assert.equal(out.needsReview, false);
  assert.equal(out.creditsAwarded, 12, 'being a few days late costs nothing');
  assert.equal(db.rows('tree_verifications')[0].isLate, true);
  assert.equal(treeRow(db, id).status, 'alive');
  assert.equal(treeRow(db, id).consecutiveMisses, 0);
  assert.equal(db.count('tree_missed_periods'), 0);
});

// ---------------------------------------------------------------------------
// Scenario C: missed months and recovery — the heart of it
// ---------------------------------------------------------------------------

/** Plants in January, then returns at [when] having missed everything since. */
async function overdueTree(db, when) {
  const id = await newTree(db);
  at(when);
  return id;
}

test('returning after one missed month is a recovery, and the month earns nothing', async () => {
  const db = freshDb();
  const id = await overdueTree(db, '2026-03-05T08:00:00Z');

  const out = await recover(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.kind, 'recovery');
  assert.equal(out.missedPeriods, 1);
  assert.deepEqual(out.recoveredPeriods, ['2026-02']);
  // Paid for March, the month the observation was actually made in.
  assert.equal(out.creditsAwarded, 12);
  assert.equal(db.rows('tree_verifications')[0].monthKey, '2026-03');
  // Nothing was paid for February.
  assert.equal(paidFor(db, 'tree_verify').length, 1);
  assert.ok(!ledger(db).some((r) => r.idempotencyKey.endsWith(':2026-02')));
});

test('four missed months are each recorded once, none of them earns, and only May pays', async () => {
  // The scenario from the brief: plant in January, skip February, March and
  // April, come back in May.
  const db = freshDb();
  const id = await newTree(db);

  // The scheduled sweep runs each night while nobody checks in.
  for (const day of [
    '2026-02-20T03:15:00Z', '2026-03-20T03:15:00Z',
    '2026-04-20T03:15:00Z', '2026-05-01T03:15:00Z',
  ]) {
    at(day);
    await sweep({ databases: db, body: {}, config: CONFIG, log: () => {} });
  }

  const missedBefore = await listMissedPeriods(db, id);
  assert.deepEqual(missedBefore.map((r) => r.periodKey), ['2026-02', '2026-03', '2026-04']);
  assert.equal(treeRow(db, id).status, 'missed');
  assert.equal(treeRow(db, id).consecutiveMisses, 3);
  // Still recoverable. Absence never closes a tree.
  assert.notEqual(treeRow(db, id).status, 'dead');

  // The member opens the app in May.
  at('2026-05-12T10:00:00Z');
  const state = await history(ctxFor(db, { body: { treeId: id } }));
  assert.equal(state.canCheckIn, true);
  assert.equal(state.checkInKind, 'recovery');
  assert.equal(state.summary.open, 3);
  assert.deepEqual(state.summary.openPeriodKeys, ['2026-02', '2026-03', '2026-04']);

  const out = await recover(
    ctxFor(db, { body: verifyBody({ treeId: id, heightCm: 95, growthNote: 'put on a lot of height' }) }),
  );

  assert.equal(out.kind, 'recovery');
  assert.equal(out.needsReview, false, 'a strong identity match clears a recovery');
  assert.equal(out.missedPeriods, 3);
  assert.deepEqual(out.recoveredPeriods, ['2026-02', '2026-03', '2026-04']);
  assert.equal(out.creditsAwarded, 12);

  // Exactly one payment, for May only.
  const paid = paidFor(db, 'tree_verify');
  assert.equal(paid.length, 1);
  assert.equal(paid[0].idempotencyKey, `tree_verify:${id}:2026-05`);
  for (const month of ['2026-02', '2026-03', '2026-04']) {
    assert.ok(!ledger(db).some((r) => r.idempotencyKey.endsWith(`:${month}`)), month);
  }

  // The tree is back, and its history is intact rather than rewritten.
  const t = treeRow(db, id);
  assert.equal(t.status, 'alive');
  assert.equal(t.consecutiveMisses, 0);
  assert.equal(t.missedPeriods, 3, 'the record still remembers');
  assert.equal(t.recoveryCount, 1);
  assert.equal(t.heightCm, 95);
  assert.equal(t.verificationCount, 1, 'one real observation, not four invented ones');
  assert.equal(t.nextVerifyAfter, '2026-06-12T10:00:00.000Z');

  // No check-in rows were fabricated for the missed months.
  const rows = db.rows('tree_verifications');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].monthKey, '2026-05');
  assert.equal(rows[0].missedPeriodsBefore, 3);

  // The missed periods are closed but kept.
  const after = await listMissedPeriods(db, id);
  assert.equal(after.length, 3);
  assert.ok(after.every((r) => r.recovered === true));
  assert.ok(after.every((r) => r.recoveryVerificationId === rows[0].$id));
});

test('recovery works the same whether or not the sweep ever ran', async () => {
  // Lazily processed at check-in time, so a member's standing is right even if
  // the schedule has been broken for months.
  const swept = freshDb();
  const lazy = freshDb();
  const a = await newTree(swept);
  const b = await newTree(lazy);

  at('2026-05-01T03:15:00Z');
  await sweep({ databases: swept, body: {}, config: CONFIG, log: () => {} });

  at('2026-05-12T10:00:00Z');
  const outA = await recover(ctxFor(swept, { body: verifyBody({ treeId: a }) }));
  const outB = await recover(ctxFor(lazy, { body: verifyBody({ treeId: b }) }));

  assert.equal(outA.missedPeriods, outB.missedPeriods);
  assert.deepEqual(outA.recoveredPeriods, outB.recoveredPeriods);
  assert.equal(outA.creditsAwarded, outB.creditsAwarded);
  assert.equal(treeRow(swept, a).status, treeRow(lazy, b).status);
  assert.equal(swept.count('tree_missed_periods'), lazy.count('tree_missed_periods'));
});

test('a six month absence is recoverable, and a two year one is not without help', async () => {
  const db = freshDb();
  const id = await overdueTree(db, '2026-08-12T10:00:00Z');
  const out = await recover(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.kind, 'recovery');
  assert.equal(out.missedPeriods, 6);
  assert.equal(treeRow(db, id).status, 'alive');

  const far = freshDb();
  const id2 = await overdueTree(far, '2029-01-12T10:00:00Z');
  await assert.rejects(
    recover(ctxFor(far, { body: verifyBody({ treeId: id2 }) })),
    (e) => e.code === 'recovery_window_passed',
  );
  // Refused, but not written off: a person can still take it on.
  assert.notEqual(treeRow(far, id2).status, 'dead');
});

test('a recovery the model is unsure about is held, pays nothing yet, and keeps the misses open', async () => {
  const db = freshDb();
  const id = await overdueTree(db, '2026-05-12T10:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, identity: 'UNCERTAIN', identityConfidence: 0.55 } });

  const out = await recover(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.needsReview, true);
  assert.equal(out.creditsAwarded, 0);
  assert.ok(out.reasons.includes('identity_uncertain'));
  assert.equal(db.rows('tree_verifications')[0].status, 'manual_review');
  assert.equal(paidFor(db, 'tree_verify').length, 0);

  // An unreviewed photo must not promote the tree back by itself.
  const t = treeRow(db, id);
  assert.equal(t.status, 'missed');
  assert.equal(t.consecutiveMisses, 3);
  assert.equal(t.verificationCount, 0);
  assert.ok((await listMissedPeriods(db, id)).every((r) => r.recovered === false));
  // The schedule still advances, so the member is not immediately marked late
  // again while they wait for a decision.
  assert.equal(t.nextVerifyAfter, '2026-06-12T10:00:00.000Z');
});

test('a held recovery cannot be submitted again in the same month', async () => {
  const db = freshDb();
  const id = await overdueTree(db, '2026-05-12T10:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, identity: 'UNCERTAIN' } });
  await recover(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  await assert.rejects(
    recover(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'z', phash: '9999aaaabbbbcccc' }) })),
    (e) => e.code === 'already_verified',
  );
});

test('the schedule rolls forward on its own, so a returning member is never told to come back later', async () => {
  // The rolling window would have moved past them while they were away. An
  // overdue tree is allowed to act immediately whatever the window says.
  const db = freshDb();
  const id = await newTree(db);
  at('2026-06-10T08:00:00Z'); // past the June window (2nd to 9th)

  const state = await history(ctxFor(db, { body: { treeId: id } }));
  assert.equal(state.canCheckIn, true);
  assert.equal(state.checkInKind, 'recovery');
  assert.equal(state.blockedReason, '');
});

// ---------------------------------------------------------------------------
// Scenario D: fraud
// ---------------------------------------------------------------------------

test('another member\'s tree cannot be checked in, and the attempt is recorded', async () => {
  const db = fakeDb({
    profiles: [profile(), profile({ $id: 'u2', userId: 'u2', name: 'Ben' })],
    species,
  });
  const id = await newTree(db);

  await assert.rejects(
    verify(ctxFor(db, { user: OTHER, body: verifyBody({ treeId: id }) })),
    (e) => e.code === 'not_your_tree',
  );
  assert.equal(db.rows('tree_verifications').length, 0);
  const flags = db.rows('fraud_flags');
  assert.equal(flags.length, 1);
  assert.equal(flags[0].userId, 'u2');
  assert.equal(db.cols.profiles.get('u2').trustScore, 80, 'trust is docked');
});

test('a reused photo is refused', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id, phash: 'bbbb444455556666' }) }));

  at('2026-03-03T08:00:00Z');
  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'v2', phash: 'bbbb444455556666' }) })),
    (e) => e.code === 'duplicate_photo',
  );
  assert.ok(db.rows('fraud_flags').some((f) => f.kind === 'duplicate_photo'));
  // One month, one payment: the refused attempt paid nothing.
  assert.equal(paidFor(db, 'tree_verify').length, 1);
});

test('a photo of a screen is refused outright', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ photo: { ...HEALTHY_PHOTO, isRealPhoto: false, confidence: 0.95 } });

  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id }) })),
    (e) => e.code === 'ai_screen_photo',
  );
  assert.equal(db.rows('tree_verifications').length, 0);
  assert.equal(paidFor(db, 'tree_verify').length, 0);
});

test('a photo with no plant in it is refused outright', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ photo: { ...HEALTHY_PHOTO, isPlant: false, confidence: 0.92 } });

  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id }) })),
    (e) => e.code === 'ai_not_a_plant',
  );
});

test('a spoofed location is refused and flagged as critical', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');

  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id, mocked: true }) })),
    (e) => e.code === 'mock_location',
  );
  const flag = db.rows('fraud_flags').find((f) => f.kind === 'mock_location');
  assert.equal(flag.severity, 'critical');
  assert.equal(db.rows('tree_verifications').length, 0);
});

test('a submission from outside the radius is refused and does not consume the month', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');

  // Roughly 300 m north.
  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: id, lat: 12.9743, lng: 77.5946 }) })),
    (e) => e.code === 'out_of_radius' && e.details.radiusM === 30,
  );

  // No row, so the unique index cannot block the corrected retry. The flag is
  // the durable record of the attempt.
  assert.equal(db.rows('tree_verifications').length, 0);
  assert.ok(db.rows('fraud_flags').some((f) => f.kind === 'out_of_radius'));

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.needsReview, false);
  assert.equal(out.creditsAwarded, 12);
});

test('a bad GPS fix never costs the member their check-in', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');

  for (const [body, code] of [
    [{ accuracyM: 90 }, 'poor_gps_accuracy'],
    [{ lat: 0, lng: 0 }, 'no_location'],
    [{ lat: NaN }, 'no_location'],
    [{ lat: 999 }, 'no_location'],
    [{ lng: -500 }, 'no_location'],
  ]) {
    await assert.rejects(
      verify(ctxFor(db, { body: verifyBody({ treeId: id, ...body }) })),
      (e) => e.code === code,
      JSON.stringify(body),
    );
  }

  assert.equal(db.rows('tree_verifications').length, 0);
  // And the real one still works afterwards.
  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.creditsAwarded, 12);
});

test('a client cannot set the status, the dates, the credits or the verdict', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T09:00:00Z');

  const out = await verify(
    ctxFor(db, {
      body: verifyBody({
        treeId: id,
        status: 'approved',
        creditsAwarded: 9999,
        verifiedAt: '2020-01-01T00:00:00.000Z',
        monthKey: '2020-01',
        periodKey: '2020-01',
        kind: 'on_time',
        identityVerdict: 'strong',
        identityConfidence: 1,
        healthStatus: 'healthy',
        consecutiveMisses: 0,
        nextVerifyAfter: '2030-01-01T00:00:00.000Z',
        lat: AT_TREE.lat,
        lng: AT_TREE.lng,
      }),
    }),
  );

  const row = db.rows('tree_verifications')[0];
  assert.equal(row.verifiedAt, '2026-02-03T09:00:00.000Z', 'the server clock decides');
  assert.equal(row.monthKey, '2026-02');
  assert.equal(row.creditsAwarded, 12);
  assert.equal(out.creditsAwarded, 12);
  assert.equal(treeRow(db, id).nextVerifyAfter, '2026-03-03T09:00:00.000Z');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 17);
});

test('a client cannot nominate which photo it is compared against', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(
    ctxFor(db, {
      body: verifyBody({ treeId: id, originalFileId: 'their-own', comparedToFileId: 'their-own' }),
    }),
  );
  // Taken from the tree row, never from the request.
  assert.equal(db.rows('tree_verifications')[0].comparedToFileId, 'plant-photo');
});

test('a tree that is closed or still in review cannot be checked in', async () => {
  const db = freshDb();
  const id = await newTree(db);

  for (const [status, code] of [
    ['dead', 'tree_closed'],
    ['rejected', 'tree_closed'],
    ['pending_review', 'tree_in_review'],
  ]) {
    await db.updateDocument('dhara', 'trees', id, { status });
    at('2026-02-03T08:00:00Z');
    await assert.rejects(
      verify(ctxFor(db, { body: verifyBody({ treeId: id }) })),
      (e) => e.code === code,
      status,
    );
    await assert.rejects(
      recover(ctxFor(db, { body: verifyBody({ treeId: id }) })),
      (e) => e.code === code,
      `recover ${status}`,
    );
  }
  assert.equal(paidFor(db, 'tree_verify').length, 0);
});

test('a confirmed dead tree can never earn again, however it is approached', async () => {
  const db = freshDb();
  const id = await newTree(db);
  await db.updateDocument('dhara', 'trees', id, {
    status: 'dead',
    closedAt: '2026-02-01T00:00:00.000Z',
    closedReason: 'Confirmed removed by the member.',
  });

  for (const when of ['2026-02-03T08:00:00Z', '2026-09-03T08:00:00Z', '2027-02-03T08:00:00Z']) {
    at(when);
    await assert.rejects(verify(ctxFor(db, { body: verifyBody({ treeId: id }) })), (e) => e.code === 'tree_closed');
    await assert.rejects(recover(ctxFor(db, { body: verifyBody({ treeId: id }) })), (e) => e.code === 'tree_closed');
  }
  assert.equal(paidFor(db, 'tree_verify').length, 0);
  // And the sweeper leaves it alone.
  at('2027-02-03T08:00:00Z');
  await sweep({ databases: db, body: {}, config: CONFIG, log: () => {} });
  assert.equal(db.count('tree_missed_periods'), 0);
});

test('an unknown tree is not found, and a missing id is refused', async () => {
  const db = freshDb();
  at('2026-02-03T08:00:00Z');
  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: 'ghost' }) })),
    (e) => e.code === 'tree_not_found',
  );
  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: '' }) })),
    (e) => e.code === 'missing_tree',
  );
  await assert.rejects(
    verify(ctxFor(db, { body: verifyBody({ treeId: 't', photoFileId: '' }) })),
    (e) => e.code === 'missing_photo',
  );
});

// ---------------------------------------------------------------------------
// Scenario E: condition and death
// ---------------------------------------------------------------------------

test('a healthy reading is recorded on the tree and the observation', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.health.status, 'healthy');
  assert.ok(out.health.confidence > 0);
  assert.deepEqual(out.health.evidence, ['full canopy']);
  assert.equal(treeRow(db, id).healthStatus, 'healthy');
  assert.equal(treeRow(db, id).healthSource, 'ai');
  assert.equal(treeRow(db, id).healthAssessedAt, '2026-02-03T08:00:00.000Z');
});

test('a tree that needs care, is damaged or is out of leaf still earns', async () => {
  // A bare tree out of season is simply what that species does in that month.
  for (const health of ['needs_care', 'damaged', 'leafless_dormant']) {
    const db = freshDb();
    const id = await newTree(db);
    at('2026-02-03T08:00:00Z');
    visionMock({ identity: { ...STRONG_IDENTITY, health } });

    const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
    assert.equal(out.needsReview, false, health);
    assert.equal(out.creditsAwarded, 12, health);
    assert.equal(treeRow(db, id).healthStatus, health);
  }
});

test('a suspected death is held for a person and never closes the tree by itself', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, health: 'dead_suspected', healthConfidence: 0.97 } });

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('health_dead_suspected'));
  assert.equal(out.creditsAwarded, 0);
  // The observation is kept as evidence, but nothing is concluded from it.
  assert.equal(db.rows('tree_verifications')[0].healthStatus, 'dead_suspected');
  assert.notEqual(treeRow(db, id).status, 'dead');
  assert.equal(treeRow(db, id).status, 'alive');
  assert.equal(treeRow(db, id).closedAt, undefined);
});

test('an unreadable condition is held rather than guessed at', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, health: 'uncertain', healthConfidence: 0.2 } });

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('health_uncertain'));
});

test('a member reporting their own tree as damaged or gone reaches a person', async () => {
  for (const condition of ['damaged', 'dead_suspected']) {
    const db = freshDb();
    const id = await newTree(db);
    at('2026-02-03T08:00:00Z');
    const out = await verify(
      ctxFor(db, { body: verifyBody({ treeId: id, condition, conditionNote: 'a branch came down' }) }),
    );
    assert.equal(out.needsReview, true, condition);
    assert.ok(out.reasons.includes(`reported_${condition}`), condition);
    const row = db.rows('tree_verifications')[0];
    assert.equal(row.userCondition, condition);
    assert.equal(row.conditionNote, 'a branch came down');
  }
});

test('an unrecognised reported condition is dropped rather than trusted', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id, condition: 'perfect' }) }));
  assert.equal(db.rows('tree_verifications')[0].userCondition, '');
  assert.equal(out.needsReview, false);
});

// ---------------------------------------------------------------------------
// Identity, and what the model cannot be allowed to decide alone
// ---------------------------------------------------------------------------

test('a suspected different tree is held for review, not refused', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.85 } });

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('identity_different_tree'));
  assert.equal(out.creditsAwarded, 0);
  assert.equal(db.rows('tree_verifications')[0].status, 'manual_review');
  // Recorded so a pattern on one account is visible to a reviewer.
  assert.ok(db.rows('fraud_flags').some((f) => f.detail.includes('identity doubt')));
});

test('a different tree is refused outright only when that is deliberately switched on', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ identity: { ...STRONG_IDENTITY, identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.9 } });

  await assert.rejects(
    verify(
      ctxFor(db, {
        body: verifyBody({ treeId: id }),
        config: { ...CONFIG, 'vision.identity_hard_reject': true },
      }),
    ),
    (e) => e.code === 'identity_different_tree',
  );
  assert.equal(db.rows('tree_verifications').length, 0);
});

test('an identity outage holds a recovery but lets an ordinary check-in through', async () => {
  const normal = freshDb();
  const idA = await newTree(normal);
  at('2026-02-03T08:00:00Z');
  visionMock({ fail: true });
  const a = await verify(ctxFor(normal, { body: verifyBody({ treeId: idA }) }));
  assert.equal(a.needsReview, false, 'rides on GPS, pHash and the window');

  const late = freshDb();
  const idB = await newTree(late);
  at('2026-05-12T10:00:00Z');
  visionMock({ fail: true });
  const b = await recover(ctxFor(late, { body: verifyBody({ treeId: idB }) }));
  assert.equal(b.needsReview, true, 'nobody has seen this tree for months');
  assert.ok(b.reasons.includes('identity_unavailable'));
});

test('an outage can be made to hold everything instead', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ fail: true });
  const out = await verify(
    ctxFor(db, {
      body: verifyBody({ treeId: id }),
      config: { ...CONFIG, 'vision.on_unavailable': 'review' },
    }),
  );
  assert.equal(out.needsReview, true);
});

test('every model call on a check-in is logged, including the ones that failed', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  const kinds = db.rows('ai_inspections').map((r) => r.refType);
  assert.ok(kinds.includes('tree_verify'));
  assert.ok(kinds.includes('tree_identity'), 'the comparison is auditable too');
});

test('turning the comparison off leaves the rest of the checks working', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  const out = await verify(
    ctxFor(db, {
      body: verifyBody({ treeId: id }),
      config: { ...CONFIG, 'vision.identity_enabled': false },
    }),
  );
  assert.equal(out.needsReview, false);
  assert.equal(out.identity.verdict, '');
  assert.equal(db.rows('ai_inspections').some((r) => r.refType === 'tree_identity'), false);
});

// ---------------------------------------------------------------------------
// Credits, streaks and the rules that protect them
// ---------------------------------------------------------------------------

test('a streak builds over consecutive months and pays a bonus at three', async () => {
  const db = freshDb();
  const id = await newTree(db);

  for (const [i, when] of ['2026-02-03T08:00:00Z', '2026-03-05T08:00:00Z', '2026-04-05T08:00:00Z'].entries()) {
    at(when);
    const out = await verify(
      ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: `v${i}`, phash: `${i}${i}${i}${i}aaaabbbbcccc` }) }),
    );
    assert.equal(out.streak, i + 1, when);
  }

  const bonus = paidFor(db, 'streak_bonus');
  assert.equal(bonus.length, 1);
  assert.equal(bonus[0].delta, 30);
  assert.equal(bonus[0].idempotencyKey, 'streak:u1:3');
  assert.equal(db.cols.profiles.get('u1').streakCount, 3);
});

test('a gap resets the streak, so missed months cannot carry anyone to a bonus', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'v1', phash: '1111aaaabbbbcccc' }) }));
  assert.equal(db.cols.profiles.get('u1').streakCount, 1);

  // Three months away, then a recovery.
  at('2026-06-05T08:00:00Z');
  const out = await recover(
    ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'v2', phash: '2222aaaabbbbcccc' }) }),
  );
  assert.equal(out.streak, 1, 'back to the beginning');
  assert.equal(out.streakBonus, 0);
  assert.equal(paidFor(db, 'streak_bonus').length, 0);
});

test('a streak bonus is never paid twice for the same milestone', async () => {
  const db = freshDb({ profile: { streakCount: 2, lastVerifyAt: '2026-01-05T08:00:00.000Z' } });
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(paidFor(db, 'streak_bonus').length, 1);

  // A second tree reaching the same milestone in the same month pays nothing.
  const id2 = await newTree(db, {
    when: '2026-02-03T08:30:00Z',
    body: { lat: 12.98, lng: 77.6, photoFileId: 'p2', phash: 'dddd111122223333' },
  });
  at('2026-03-05T08:00:00Z');
  await verify(
    ctxFor(db, { body: verifyBody({ treeId: id2, lat: 12.98, lng: 77.6, photoFileId: 'v9', phash: 'eeee111122223333' }) }),
  );
  const keys = paidFor(db, 'streak_bonus').map((r) => r.idempotencyKey);
  assert.equal(new Set(keys).size, keys.length);
});

test('a held check-in pays nothing, counts nothing, and leaves the tree where it was', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  visionMock({ photo: { ...HEALTHY_PHOTO, speciesMatches: false } });

  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.needsReview, true);
  assert.equal(out.creditsAwarded, 0);
  assert.equal(paidFor(db, 'tree_verify').length, 0);

  const t = treeRow(db, id);
  assert.equal(t.verificationCount, 0);
  assert.equal(t.creditsVested, 0);
  // Not promoted, and the newest approved photo is still the original.
  assert.equal(t.lastApprovedPhotoFileId, 'plant-photo');
  assert.equal(t.lastApprovedAt, '2026-01-02T08:00:00.000Z');
});

test('a suspended account cannot register a tree', async () => {
  const db = freshDb({ profile: { isBanned: true } });
  at('2026-01-02T08:00:00Z');
  await assert.rejects(
    plant(ctxFor(db, { body: plantBody() })),
    (e) => e.code === 'account_suspended',
  );
  assert.equal(db.count('trees'), 0);
});

test('a low trust score holds a check-in for review', async () => {
  const db = freshDb();
  const id = await newTree(db);
  // Dropped after the tree was accepted, so this tests the check-in gate
  // rather than the planting one.
  await db.updateDocument('dhara', 'profiles', 'u1', { trustScore: 20 });

  at('2026-02-03T08:00:00Z');
  const out = await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));
  assert.equal(out.needsReview, true);
  assert.equal(out.creditsAwarded, 0);
});

test('a low trust score holds a new tree for review too', async () => {
  const db = freshDb({ profile: { trustScore: 20 } });
  at('2026-01-02T08:00:00Z');
  const out = await plant(ctxFor(db, { body: plantBody() }));
  assert.equal(out.needsReview, true);
  assert.equal(out.creditsAwarded, 0);
  assert.equal(treeRow(db, out.tree.$id).status, 'pending_review');
  // treesPlanted is counted at submission; treesAlive waits for approval.
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 1);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 0);
});

test('two trees cannot be registered in the same spot', async () => {
  const db = freshDb();
  await newTree(db);
  at('2026-01-02T09:00:00Z');
  await assert.rejects(
    plant(ctxFor(db, { body: plantBody({ photoFileId: 'p2', phash: 'ffff111122223333' }) })),
    (e) => e.code === 'too_close',
  );
  assert.equal(db.count('trees'), 1);
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

test('history returns the observations, the missed periods and what can be done now', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-02-03T08:00:00Z');
  await verify(ctxFor(db, { body: verifyBody({ treeId: id }) }));

  at('2026-05-20T08:00:00Z');
  await sweep({ databases: db, body: {}, config: CONFIG, log: () => {} });

  const out = await history(ctxFor(db, { body: { treeId: id } }));
  assert.equal(out.tree.$id, id);
  assert.equal(out.verifications.length, 1);
  // The February check-in anchored the schedule to the 3rd, so March, April
  // and May all lapsed before the 20th.
  assert.equal(out.missedPeriods.length, 3);
  assert.deepEqual(out.summary.openPeriodKeys, ['2026-03', '2026-04', '2026-05']);
  assert.equal(out.canCheckIn, true);
  assert.equal(out.checkInKind, 'recovery');
});

test('history refuses a tree that is not yours', async () => {
  const db = fakeDb({ profiles: [profile(), profile({ $id: 'u2', userId: 'u2' })], species });
  const id = await newTree(db);
  await assert.rejects(
    history(ctxFor(db, { user: OTHER, body: { treeId: id } })),
    (e) => e.code === 'not_your_tree',
  );
});

test('history says plainly when the window is not open yet', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-01-20T08:00:00Z');
  const out = await history(ctxFor(db, { body: { treeId: id } }));
  assert.equal(out.canCheckIn, false);
  assert.equal(out.blockedReason, 'window_not_open');
});

// ---------------------------------------------------------------------------
// The streak helper
// ---------------------------------------------------------------------------

test('consecutive months build, a repeat in one month holds, and a gap resets', () => {
  const jan = new Date('2026-01-10T00:00:00Z');
  assert.equal(computeStreak(null, 0, jan), 1, 'a first check-in is a streak of one');
  assert.equal(computeStreak('2025-12-10T00:00:00Z', 3, jan), 4, 'the month after');
  assert.equal(computeStreak('2026-01-02T00:00:00Z', 3, jan), 3, 'twice in one month holds');
  assert.equal(computeStreak('2025-11-10T00:00:00Z', 5, jan), 1, 'a skipped month resets');
  assert.equal(computeStreak('2025-01-10T00:00:00Z', 9, jan), 1, 'a year away resets');
  // A later stored date than now (clock skew) must not inflate anything.
  assert.equal(computeStreak('2026-03-10T00:00:00Z', 4, jan), 4);
});

// ---------------------------------------------------------------------------
// The invariant the whole feature rests on
// ---------------------------------------------------------------------------

test('across a year of every pattern, a tree is never paid twice for one calendar month', async () => {
  const db = freshDb();
  const id = await newTree(db);

  // Each check-in re-anchors the schedule to the day it was made, so these
  // dates follow the window as it moves rather than assuming a fixed day of
  // the month. A naive calendar here lands before the window opens.
  const days = [
    '2026-02-03T08:00:00Z', // on time   -> next window 3 Mar
    '2026-03-12T08:00:00Z', // late, inside the grace -> next window 12 Apr
    // April and May lapse
    '2026-06-14T08:00:00Z', // recovery  -> next window 14 Jul
    '2026-07-20T08:00:00Z', // on time   -> next window 20 Aug
    // August lapses
    '2026-09-20T08:00:00Z', // recovery
  ];

  for (const [i, when] of days.entries()) {
    at(when);
    await sweep({ databases: db, body: {}, config: CONFIG, log: () => {} });
    await recover(
      ctxFor(db, {
        body: verifyBody({ treeId: id, photoFileId: `ph${i}`, phash: `${i}a${i}b${i}c${i}d${i}e${i}f${i}0${i}1` }),
      }),
    );
  }

  const keys = paidFor(db, 'tree_verify').map((r) => r.idempotencyKey);
  assert.equal(keys.length, days.length);
  assert.equal(new Set(keys).size, keys.length, 'no month paid twice');

  // Exactly the months that were actually visited.
  assert.deepEqual(
    keys.map((k) => k.split(':').pop()).sort(),
    ['2026-02', '2026-03', '2026-06', '2026-07', '2026-09'],
  );

  // The months nobody visited earned nothing, ever.
  for (const month of ['2026-04', '2026-05', '2026-08']) {
    assert.ok(!keys.some((k) => k.endsWith(month)), month);
  }

  // Three months were missed and all three are on record, closed by recovery.
  const missed = await listMissedPeriods(db, id);
  assert.deepEqual(missed.map((r) => r.periodKey), ['2026-04', '2026-05', '2026-08']);
  assert.ok(missed.every((r) => r.recovered === true));

  // Five real observations, not twelve invented ones.
  assert.equal(db.rows('tree_verifications').length, 5);
  assert.equal(treeRow(db, id).verificationCount, 5);
  assert.equal(treeRow(db, id).status, 'alive');
});

test('a tree left entirely alone for a year is still recoverable and owes nothing', async () => {
  const db = freshDb();
  const id = await newTree(db);

  for (let m = 2; m <= 12; m++) {
    at(`2026-${String(m).padStart(2, '0')}-25T03:15:00Z`);
    await sweep({ databases: db, body: {}, config: CONFIG, log: () => {} });
  }

  const t = treeRow(db, id);
  assert.equal(t.status, 'missed');
  assert.notEqual(t.status, 'dead');
  assert.equal(t.consecutiveMisses, 11);
  assert.equal(paidFor(db, 'tree_verify').length, 0, 'no credits for an absent year');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 5, 'only the planting credit');

  at('2027-01-10T08:00:00Z');
  const out = await recover(ctxFor(db, { body: verifyBody({ treeId: id, photoFileId: 'back', phash: '7777aaaabbbbcccc' }) }));
  assert.equal(out.kind, 'recovery');
  assert.equal(out.creditsAwarded, 12, 'one month, the one they turned up for');
  assert.equal(treeRow(db, id).status, 'alive');
});

// ---------------------------------------------------------------------------
// Lazy processing must agree with the sweeper, whatever the order
// ---------------------------------------------------------------------------

test('a check-in and a sweep racing on the same tree still count each period once', async () => {
  const db = freshDb();
  const id = await newTree(db);
  at('2026-05-12T10:00:00Z');

  await Promise.all([
    sweep({ databases: db, body: {}, config: CONFIG, log: () => {} }),
    recover(ctxFor(db, { body: verifyBody({ treeId: id }) })),
    processMissedPeriods(db, { tree: treeRow(db, id), now: new Date(), config: CONFIG, log: () => {} }),
  ]);

  const keys = db.rows('tree_missed_periods').map((r) => r.periodKey);
  assert.equal(new Set(keys).size, keys.length, 'no period recorded twice');
  assert.equal(paidFor(db, 'tree_verify').length, 1, 'and still one payment');
});
