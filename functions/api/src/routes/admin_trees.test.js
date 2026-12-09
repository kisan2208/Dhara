import test from 'node:test';
import assert from 'node:assert/strict';

import { WRITE_ROUTES } from './admin_write.js';
import { READ_ROUTES, buildListQuery } from './admin_read.js';
import { fakeDb } from '../lib/fake_appwrite.js';
import { HEALTH_STATUSES, normaliseHealth } from '../lib/health.js';
import { listMissedPeriods, missedPeriodId } from '../lib/missed.js';

/**
 * The administrative side of tree tracking.
 *
 * Two things are under test beyond the obvious: that an approval pays through
 * the same ledger key the member's own path uses, so it cannot pay twice; and
 * that the only route to a `dead` tree runs through a person, with a reason and
 * an audit row.
 */

const admin = { $id: 'adm', email: 'admin@example.com', labels: ['admin'] };

const CONFIG = {
  'tree.plant_credits': 5,
  'tree.credits_per_verification': 10,
  'tree.grace_misses': 2,
  'tree.verify_window_days': 7,
  'tree.late_grace_days': 7,
};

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
  treesPlanted: 1,
  treesAlive: 1,
  co2OffsetGrams: 0,
  streakCount: 0,
  longestStreak: 0,
  trustScore: 100,
  isBanned: false,
  ...over,
});

const tree = (over = {}) => ({
  $id: 't1',
  ownerId: 'u1',
  status: 'alive',
  speciesCode: 'neem',
  speciesName: 'Neem',
  nickname: 'Shady',
  lat: 12.97,
  lng: 77.59,
  plantPhotoFileId: 'plant-photo',
  lastApprovedPhotoFileId: 'plant-photo',
  plantedAt: '2026-01-02T08:00:00.000Z',
  nextVerifyAfter: '2026-02-02T08:00:00.000Z',
  verifyWindowEnd: '2026-02-09T08:00:00.000Z',
  verificationCount: 1,
  consecutiveMisses: 0,
  missedPeriods: 0,
  creditsVested: 12,
  heightCm: 60,
  healthStatus: 'healthy',
  recoveryCount: 0,
  ...over,
});

const verification = (over = {}) => ({
  $id: 'v1',
  treeId: 't1',
  userId: 'u1',
  monthKey: '2026-05',
  periodKey: '2026-05',
  kind: 'recovery',
  status: 'manual_review',
  photoFileId: 'recovery-photo',
  heightCm: 95,
  distanceM: 4,
  verifiedAt: '2026-05-12T10:00:00.000Z',
  creditsAwarded: 0,
  healthStatus: 'healthy',
  healthConfidence: 0.8,
  identityVerdict: 'possible',
  identityConfidence: 0.55,
  missedPeriodsBefore: 3,
  ...over,
});

const species = [
  { $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12, co2PerYearGrams: 21000 },
];

/** A tree that has three recorded, still-open missed periods. */
function overdueSeed(over = {}) {
  const missed = ['2026-02', '2026-03', '2026-04'].map((periodKey, i) => ({
    $id: missedPeriodId('t1', periodKey),
    treeId: 't1',
    userId: 'u1',
    periodKey,
    detectedAt: `2026-0${i + 3}-20T03:15:00.000Z`,
    consecutiveIndex: i + 1,
    recovered: false,
  }));
  return {
    profiles: [profile()],
    species,
    trees: [tree({ status: 'missed', consecutiveMisses: 3, missedPeriods: 3, ...over })],
    tree_verifications: [verification()],
    tree_missed_periods: missed,
  };
}

const call = (route, db, body, config = CONFIG) =>
  WRITE_ROUTES[route]({ databases: db, users: { get: async () => ({ labels: [] }) }, user: admin, body, config, log: () => {} });

const read = (route, db, body, config = CONFIG) =>
  READ_ROUTES[route]({ databases: db, storage: null, user: admin, body, config, log: () => {} });

const ledger = (db) => db.rows('credit_ledger');
const audit = (db) => db.rows('admin_actions');

// ---------------------------------------------------------------------------
// Approving a recovery
// ---------------------------------------------------------------------------

test('approving a recovery pays once, closes the missed periods and revives the tree', async () => {
  const db = fakeDb(overdueSeed());
  const out = await call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' });

  assert.equal(out.credits, 12);
  assert.deepEqual(out.recoveredPeriods, ['2026-02', '2026-03', '2026-04']);

  // Paid under the key the member's own path would have used, for May only.
  assert.equal(ledger(db).length, 1);
  assert.equal(ledger(db)[0].idempotencyKey, 'tree_verify:t1:2026-05');

  const t = db.cols.trees.get('t1');
  assert.equal(t.status, 'alive');
  assert.equal(t.consecutiveMisses, 0);
  assert.equal(t.verificationCount, 2);
  assert.equal(t.creditsVested, 24);
  assert.equal(t.recoveryCount, 1);
  // The approved photo becomes the next comparison's second reference.
  assert.equal(t.lastApprovedPhotoFileId, 'recovery-photo');
  assert.equal(t.lastApprovedAt, '2026-05-12T10:00:00.000Z');

  // The missed periods are closed but kept: the gap is part of the record.
  const missed = await listMissedPeriods(db, 't1');
  assert.equal(missed.length, 3);
  assert.ok(missed.every((r) => r.recovered === true && r.recoveryVerificationId === 'v1'));

  // Nothing was paid for the months themselves.
  for (const month of ['2026-02', '2026-03', '2026-04']) {
    assert.ok(!ledger(db).some((r) => r.idempotencyKey.endsWith(month)), month);
  }
});

test('a recovery already paid by the member\'s own path is not paid again', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    profiles: [profile({ creditsAvailable: 12, creditsLifetime: 12, xp: 12 })],
    credit_ledger: [
      { $id: 'paid', userId: 'u1', delta: 12, source: 'tree_verify', idempotencyKey: 'tree_verify:t1:2026-05' },
    ],
  });
  const out = await call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' });

  assert.equal(out.credits, 0);
  assert.equal(ledger(db).length, 1);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 12);
  // The counters rode with the payment that already happened, so they are not
  // bumped a second time.
  assert.equal(db.cols.trees.get('t1').verificationCount, 1);
  // The check-in still leaves the queue.
  assert.equal(db.cols.tree_verifications.get('v1').status, 'approved');
});

test('two admins approving at once pay once and close the periods once', async () => {
  const db = fakeDb(overdueSeed());
  await Promise.allSettled([
    call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' }),
    call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' }),
  ]);

  assert.equal(ledger(db).length, 1);
  assert.equal(db.cols.trees.get('t1').verificationCount, 2);
  assert.equal(db.cols.trees.get('t1').recoveryCount, 1);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 12);
});

test('rejecting a recovery pays nothing and leaves the tree overdue', async () => {
  const db = fakeDb(overdueSeed());
  await call('/admin/review/decide', db, {
    kind: 'verification',
    id: 'v1',
    decision: 'reject',
    reason: 'This is a different tree in a different street.',
  });

  assert.equal(db.cols.tree_verifications.get('v1').status, 'rejected');
  assert.equal(db.cols.tree_verifications.get('v1').creditsAwarded, 0);
  assert.equal(ledger(db).length, 0);

  const t = db.cols.trees.get('t1');
  assert.equal(t.status, 'missed', 'still overdue');
  assert.equal(t.consecutiveMisses, 3);
  assert.equal(t.verificationCount, 1);
  // The periods stay open: nothing has been verified.
  assert.ok((await listMissedPeriods(db, 't1')).every((r) => r.recovered === false));
});

test('approving an ordinary check-in does not touch missed periods', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    tree_verifications: [verification({ kind: 'on_time', missedPeriodsBefore: 0 })],
  });
  const out = await call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' });
  assert.deepEqual(out.recoveredPeriods, []);
  assert.equal(db.cols.trees.get('t1').recoveryCount, 0);
  // consecutiveMisses is still cleared, because an approved observation is
  // proof the tree is there.
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 0);
});

test('the condition observed on an approved check-in becomes the tree\'s', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    tree_verifications: [verification({ healthStatus: 'needs_care', healthConfidence: 0.7 })],
  });
  await call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' });
  const t = db.cols.trees.get('t1');
  assert.equal(t.healthStatus, 'needs_care');
  assert.equal(t.healthSource, 'ai');
});

// ---------------------------------------------------------------------------
// Confirming a death
// ---------------------------------------------------------------------------

test('closing a tree needs a reason, writes the only dead status there is, and is audited', async () => {
  const db = fakeDb(overdueSeed());

  await assert.rejects(
    call('/admin/tree/close', db, { treeId: 't1' }),
    (e) => e.code === 'reason_required',
  );
  assert.equal(db.cols.trees.get('t1').status, 'missed', 'nothing changed');

  const out = await call('/admin/tree/close', db, {
    treeId: 't1',
    reason: 'Member confirmed the sapling was removed by roadworks.',
  });

  assert.equal(out.status, 'dead');
  const t = db.cols.trees.get('t1');
  assert.equal(t.status, 'dead');
  assert.ok(t.closedAt);
  assert.match(t.closedReason, /roadworks/);
  assert.equal(t.healthSource, 'admin');
  assert.equal(db.cols.profiles.get('u1').treesAlive, 0);

  // Credits already earned are untouched: they were paid for observations that
  // really happened.
  assert.equal(t.creditsVested, 12);
  assert.equal(ledger(db).length, 0);

  const row = audit(db).find((a) => a.action === 'tree.close');
  assert.ok(row);
  assert.equal(row.adminId, 'adm');
  assert.equal(row.targetId, 't1');
  assert.match(row.detail, /roadworks/);

  // The member is told, and told their credits are safe.
  const note = db.rows('notifications').find((n) => n.title === 'Tree closed');
  assert.ok(note);
  assert.match(note.body, /stay yours/);
});

test('a tree cannot be closed twice, nor one that was never accepted', async () => {
  const db = fakeDb(overdueSeed({ status: 'dead' }));
  await assert.rejects(
    call('/admin/tree/close', db, { treeId: 't1', reason: 'again please' }),
    (e) => e.code === 'already_decided',
  );

  const db2 = fakeDb(overdueSeed({ status: 'rejected' }));
  await assert.rejects(
    call('/admin/tree/close', db2, { treeId: 't1', reason: 'never accepted' }),
    (e) => e.code === 'already_decided',
  );
});

test('a closure can be reversed, and the tree returns to the standing its record implies', async () => {
  // One wrong click must not permanently end somebody's vesting.
  const db = fakeDb(overdueSeed());
  await call('/admin/tree/close', db, { treeId: 't1', reason: 'Reported gone by the member.' });
  assert.equal(db.cols.profiles.get('u1').treesAlive, 0);

  const out = await call('/admin/tree/close', db, {
    treeId: 't1',
    reopen: true,
    reason: 'The member found it; the photo was of the wrong corner.',
  });

  // Back to `missed`, not `alive`: reopening is not the same as somebody having
  // seen the tree.
  assert.equal(out.status, 'missed');
  assert.equal(db.cols.trees.get('t1').status, 'missed');
  assert.equal(db.cols.trees.get('t1').closedReason, '');
  assert.equal(db.cols.profiles.get('u1').treesAlive, 1);
  assert.ok(audit(db).some((a) => a.action === 'tree.reopen'));
});

test('a tree reopened with no open periods goes back to alive', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'dead' })],
  });
  const out = await call('/admin/tree/close', db, {
    treeId: 't1',
    reopen: true,
    reason: 'Closed by mistake.',
  });
  assert.equal(out.status, 'alive');
});

test('reopening a tree that is not closed is refused', async () => {
  const db = fakeDb(overdueSeed());
  await assert.rejects(
    call('/admin/tree/close', db, { treeId: 't1', reopen: true, reason: 'nothing to undo' }),
    (e) => e.code === 'already_decided',
  );
});

test('closing an unknown tree is not found', async () => {
  const db = fakeDb(overdueSeed());
  await assert.rejects(
    call('/admin/tree/close', db, { treeId: 'ghost', reason: 'gone gone gone' }),
    (e) => e.code === 'not_found',
  );
});

// ---------------------------------------------------------------------------
// Correcting a condition
// ---------------------------------------------------------------------------

test('a reviewer can overrule the model\'s reading, and it is recorded as theirs', async () => {
  const db = fakeDb(overdueSeed({ healthStatus: 'dead_suspected', healthSource: 'ai', healthConfidence: 0.9 }));
  const out = await call('/admin/tree/health', db, {
    treeId: 't1',
    healthStatus: 'healthy',
    note: 'Bare because it is winter. Buds visible.',
  });

  assert.equal(out.healthStatus, 'healthy');
  const t = db.cols.trees.get('t1');
  assert.equal(t.healthStatus, 'healthy');
  assert.equal(t.healthSource, 'admin');
  assert.equal(t.healthConfidence, 1, 'a person looked; that is not an estimate');
  // Correcting a condition is not a decision about survival.
  assert.equal(t.status, 'missed');

  const row = audit(db).find((a) => a.action === 'tree.health');
  assert.match(row.detail, /dead_suspected/);
  assert.match(row.detail, /healthy/);
  assert.match(row.detail, /winter/);
});

test('only the five known conditions are accepted', async () => {
  const db = fakeDb(overdueSeed());
  for (const status of HEALTH_STATUSES) {
    const out = await call('/admin/tree/health', db, { treeId: 't1', healthStatus: status });
    assert.equal(out.healthStatus, status);
  }
  for (const bad of ['splendid', '', null, 'DEAD!!']) {
    await assert.rejects(
      call('/admin/tree/health', db, { treeId: 't1', healthStatus: bad }),
      (e) => e.code === 'bad_request',
      String(bad),
    );
  }
  // A near-miss spelling is normalised rather than refused.
  const out = await call('/admin/tree/health', db, { treeId: 't1', healthStatus: 'Needs Care' });
  assert.equal(out.healthStatus, 'needs_care');
  assert.equal(normaliseHealth('Needs Care'), 'needs_care');
});

// ---------------------------------------------------------------------------
// Forgiving missed periods
// ---------------------------------------------------------------------------

test('forgiving clears the standing, pays absolutely nothing, and says so', async () => {
  const db = fakeDb(overdueSeed());
  const out = await call('/admin/tree/forgive', db, {
    treeId: 't1',
    reason: 'Area was flooded and unreachable for three months.',
  });

  assert.equal(out.cleared, 3);
  assert.equal(out.credits, 0);
  assert.deepEqual(out.periodKeys, ['2026-02', '2026-03', '2026-04']);

  // The whole point: no credits, ever, for a month nobody observed.
  assert.equal(ledger(db).length, 0);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 0);
  assert.equal(db.cols.profiles.get('u1').creditsLifetime, 0);
  assert.equal(db.cols.trees.get('t1').creditsVested, 12, 'unchanged');

  assert.equal(db.cols.trees.get('t1').status, 'alive');
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 0);
  // The rows stay, marked recovered.
  assert.equal((await listMissedPeriods(db, 't1')).length, 3);

  const note = db.rows('notifications').find((n) => n.title === 'Missed check-ins cleared');
  assert.match(note.body, /still earn no credits/);
  const row = audit(db).find((a) => a.action === 'tree.forgive');
  assert.match(row.detail, /"credits":0/);
});

test('forgiving needs a reason, and there must be something to forgive', async () => {
  const db = fakeDb(overdueSeed());
  await assert.rejects(
    call('/admin/tree/forgive', db, { treeId: 't1' }),
    (e) => e.code === 'reason_required',
  );
  await call('/admin/tree/forgive', db, { treeId: 't1', reason: 'Flooding, as above.' });
  await assert.rejects(
    call('/admin/tree/forgive', db, { treeId: 't1', reason: 'Flooding, again.' }),
    (e) => e.code === 'already_decided',
  );
});

// ---------------------------------------------------------------------------
// Running the sweep by hand
// ---------------------------------------------------------------------------

test('an admin can run the sweep, and it is audited', async () => {
  const db = fakeDb({ profiles: [profile()], species, trees: [tree()] });
  const out = await call('/admin/trees/sweep', db, { now: '2026-04-20T03:15:00Z', remind: false });

  assert.ok(out.scanned >= 1);
  const row = audit(db).find((a) => a.action === 'trees.sweep');
  assert.ok(row);
  assert.match(row.detail, /"scanned"/);
});

test('the admin sweep moves no credits either', async () => {
  const db = fakeDb({
    profiles: [profile({ creditsAvailable: 40 })],
    species,
    trees: [tree()],
  });
  await call('/admin/trees/sweep', db, { now: '2027-04-20T03:15:00Z', remind: false });
  assert.equal(ledger(db).length, 0);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 40);
});

// ---------------------------------------------------------------------------
// The review dossier
// ---------------------------------------------------------------------------

test('the dossier gathers every piece of evidence for one submission', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    fraud_flags: [
      { $id: 'f1', userId: 'u1', kind: 'out_of_radius', severity: 'medium', resolved: false, createdAt: '2026-05-01T00:00:00.000Z' },
      { $id: 'f2', userId: 'u1', kind: 'duplicate_photo', severity: 'high', resolved: true, createdAt: '2026-04-01T00:00:00.000Z' },
    ],
    credit_ledger: [
      { $id: 'l1', userId: 'u1', delta: 5, source: 'tree_plant', refId: 't1', idempotencyKey: 'tree_plant:t1', occurredAt: '2026-01-02T08:00:00.000Z' },
      { $id: 'l2', userId: 'u1', delta: 12, source: 'tree_verify', refId: 'v1', idempotencyKey: 'tree_verify:t1:2026-05', occurredAt: '2026-05-12T10:00:00.000Z' },
    ],
  });

  const out = await read('/admin/tree/dossier', db, { verificationId: 'v1' });

  assert.equal(out.tree.$id, 't1');
  assert.equal(out.focus.$id, 'v1');

  // The two references the comparison was made against, plus the submission.
  assert.equal(out.photos.originalFileId, 'plant-photo');
  assert.equal(out.photos.lastApprovedFileId, 'plant-photo');
  assert.equal(out.photos.currentFileId, 'recovery-photo');
  assert.equal(out.photos.bucketId, 'tree_photos');

  assert.equal(out.owner.name, 'Asha');
  assert.equal(out.owner.trustScore, 100);

  assert.equal(out.missedPeriods.length, 3);
  assert.equal(out.missedSummary.open, 3);
  assert.deepEqual(out.missedSummary.openPeriodKeys, ['2026-02', '2026-03', '2026-04']);

  assert.equal(out.flags.length, 2);
  assert.equal(out.unresolvedFlags, 1);

  // Credits traceable to this tree, with the keys that make them exactly-once.
  assert.equal(out.credits.total, 17);
  assert.ok(out.credits.entries.some((e) => e.idempotencyKey === 'tree_plant:t1'));
  assert.ok(out.credits.entries.some((e) => e.idempotencyKey === 'tree_verify:t1:2026-05'));

  assert.equal(out.counts.held, 1);
  assert.equal(out.counts.recoveries, 1);
});

test('the dossier only charts heights from observations that were approved', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    tree_verifications: [
      verification({ $id: 'a', monthKey: '2026-02', status: 'approved', heightCm: 40, verifiedAt: '2026-02-03T08:00:00.000Z' }),
      verification({ $id: 'b', monthKey: '2026-03', status: 'manual_review', heightCm: 500, verifiedAt: '2026-03-03T08:00:00.000Z' }),
      verification({ $id: 'c', monthKey: '2026-04', status: 'rejected', heightCm: 900, verifiedAt: '2026-04-03T08:00:00.000Z' }),
      verification({ $id: 'd', monthKey: '2026-05', status: 'approved', heightCm: 62, verifiedAt: '2026-05-03T08:00:00.000Z' }),
      verification({ $id: 'e', monthKey: '2026-06', status: 'approved', heightCm: 0, verifiedAt: '2026-06-03T08:00:00.000Z' }),
    ],
  });

  const out = await read('/admin/tree/dossier', db, { treeId: 't1' });

  // A height on a held or rejected submission has not been accepted as true,
  // and a zero means "not entered" rather than a tree of no height.
  assert.deepEqual(out.heightHistory.map((h) => h.heightCm), [40, 62]);
  assert.equal(out.focus, null, 'no particular submission in focus');
  assert.equal(out.counts.approved, 3);
  assert.equal(out.counts.rejected, 1);
});

test('the dossier can be opened by tree or by submission, and needs one of them', async () => {
  const db = fakeDb(overdueSeed());
  assert.ok(await read('/admin/tree/dossier', db, { treeId: 't1' }));
  assert.ok(await read('/admin/tree/dossier', db, { verificationId: 'v1' }));
  await assert.rejects(read('/admin/tree/dossier', db, {}), (e) => e.code === 'bad_request');
  await assert.rejects(
    read('/admin/tree/dossier', db, { treeId: 'ghost' }),
    (e) => e.code === 'not_found',
  );
  await assert.rejects(
    read('/admin/tree/dossier', db, { verificationId: 'ghost' }),
    (e) => e.code === 'not_found',
  );
});

test('the dossier never leaks a push token or a device fingerprint', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    profiles: [profile({ fcmToken: 'secret-token', deviceFingerprint: 'secret-device' })],
  });
  const out = await read('/admin/tree/dossier', db, { treeId: 't1' });
  const dumped = JSON.stringify(out);
  assert.doesNotMatch(dumped, /secret-token/);
  assert.doesNotMatch(dumped, /secret-device/);
});

test('the dossier reads every credit this tree earned, not just the planting one', async () => {
  // The credit row for a check-in is keyed by the check-in's id, not the
  // tree's, so asking the ledger about the tree alone returns only the planting
  // award and silently omits every month the member was paid for.
  const db = fakeDb({
    ...overdueSeed(),
    tree_verifications: [
      verification({ $id: 'vA', monthKey: '2026-02', status: 'approved' }),
      verification({ $id: 'vB', monthKey: '2026-05', status: 'approved' }),
    ],
    credit_ledger: [
      { $id: 'l1', userId: 'u1', delta: 5, source: 'tree_plant', refId: 't1', idempotencyKey: 'tree_plant:t1' },
      { $id: 'l2', userId: 'u1', delta: 12, source: 'tree_verify', refId: 'vA', idempotencyKey: 'tree_verify:t1:2026-02' },
      { $id: 'l3', userId: 'u1', delta: 12, source: 'tree_verify', refId: 'vB', idempotencyKey: 'tree_verify:t1:2026-05' },
      // Another member's tree, which must not appear here.
      { $id: 'l4', userId: 'u9', delta: 50, source: 'tree_verify', refId: 'other', idempotencyKey: 'tree_verify:other:2026-05' },
    ],
  });

  const out = await read('/admin/tree/dossier', db, { treeId: 't1' });

  assert.equal(out.credits.entries.length, 3);
  assert.equal(out.credits.total, 29);
  assert.ok(!out.credits.entries.some((e) => e.idempotencyKey.includes('other')));
});

test('approving a late-reviewed check-in does not clear a period that lapsed after it', async () => {
  // The photo was taken in May. By the time an administrator gets to it, June
  // has also lapsed. Approving it accounts for May and earlier, not for June.
  const db = fakeDb({
    ...overdueSeed(),
    tree_missed_periods: [
      ...['2026-02', '2026-03', '2026-04'].map((periodKey, i) => ({
        $id: missedPeriodId('t1', periodKey),
        treeId: 't1', userId: 'u1', periodKey,
        detectedAt: `2026-0${i + 3}-20T03:15:00.000Z`, consecutiveIndex: i + 1, recovered: false,
      })),
      {
        $id: missedPeriodId('t1', '2026-06'),
        treeId: 't1', userId: 'u1', periodKey: '2026-06',
        detectedAt: '2026-07-01T03:15:00.000Z', consecutiveIndex: 4, recovered: false,
      },
    ],
  });

  const out = await call('/admin/review/decide', db, { kind: 'verification', id: 'v1', decision: 'approve' });

  assert.deepEqual(out.recoveredPeriods, ['2026-02', '2026-03', '2026-04']);
  const rows = await listMissedPeriods(db, 't1');
  const open = rows.filter((r) => r.recovered !== true);
  assert.deepEqual(open.map((r) => r.periodKey), ['2026-06'], 'June is still unaccounted for');
});

// ---------------------------------------------------------------------------
// Approving a held registration must not pay the planting credit
// ---------------------------------------------------------------------------

test('approving a held existing-tree registration pays nothing', async () => {
  // The rule the reward rules forbid breaking outright. Before this was
  // handled, approveTree paid tree.plant_credits under the tree_plant key for
  // any held tree — so a reviewer clearing a registration queue was handing out
  // planting credits for trees nobody planted.
  const db = fakeDb({
    profiles: [profile({ treesPlanted: 0, treesAlive: 0 })],
    species,
    trees: [tree({ status: 'pending_review', origin: 'existing', rejectReason: 'duplicate_check_uncertain' })],
  });

  const out = await call('/admin/review/decide', db, { kind: 'tree', id: 't1', decision: 'approve' });

  assert.equal(out.credits, 0);
  assert.equal(out.origin, 'existing');
  assert.equal(ledger(db).length, 0, 'not one ledger row');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 0);
  assert.equal(db.cols.profiles.get('u1').creditsLifetime, 0);

  // It is still approved and still counted alive, so monitoring can begin.
  assert.equal(db.cols.trees.get('t1').status, 'alive');
  assert.equal(db.cols.profiles.get('u1').treesAlive, 1);
  // And never counted as planted: the member did not plant it.
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 0);

  // The member is told why there are no credits rather than left wondering.
  const note = db.rows('notifications').find((n) => n.title === 'Tree approved');
  assert.match(note.body, /earns no credits/);
  assert.match(note.body, /check in on it each month/);
});

test('approving a held planted tree still pays the planting credit', async () => {
  const db = fakeDb({
    profiles: [profile({ treesPlanted: 1, treesAlive: 0 })],
    species,
    trees: [tree({ status: 'pending_review', origin: 'planted' })],
  });

  const out = await call('/admin/review/decide', db, { kind: 'tree', id: 't1', decision: 'approve' });

  assert.equal(out.credits, 5);
  assert.equal(out.origin, 'planted');
  assert.equal(ledger(db)[0].idempotencyKey, 'tree_plant:t1');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 5);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 1);
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 1, 'counted at submission, not again now');
});

test('a tree with no origin attribute reads as planted, which is what it is', async () => {
  // Every row predating the attribute. The programme was planting-only until
  // existing-tree registration shipped, so treating those as planted is
  // correct rather than merely convenient.
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'pending_review', origin: undefined })],
  });
  const out = await call('/admin/review/decide', db, { kind: 'tree', id: 't1', decision: 'approve' });
  assert.equal(out.credits, 5);
  assert.equal(ledger(db)[0].idempotencyKey, 'tree_plant:t1');
});

test('the two approval keys cannot collide, so neither workflow can pay the other', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [
      tree({ $id: 'planted', status: 'pending_review', origin: 'planted' }),
      tree({ $id: 'found', status: 'pending_review', origin: 'existing' }),
    ],
  });

  await call('/admin/review/decide', db, { kind: 'tree', id: 'planted', decision: 'approve' });
  await call('/admin/review/decide', db, {
    kind: 'tree', id: 'found', decision: 'approve',
  });

  const keys = ledger(db).map((r) => r.idempotencyKey);
  assert.deepEqual(keys, ['tree_plant:planted'], 'only the planted one paid');
  assert.equal(new Set(keys).size, keys.length);
});

test('a registration credit, if an operator sets one, is paid once on approval', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'pending_review', origin: 'existing' })],
  });

  const out = await call(
    '/admin/review/decide',
    db,
    { kind: 'tree', id: 't1', decision: 'approve' },
    { ...CONFIG, 'tree.register_credits': 3 },
  );

  assert.equal(out.credits, 3);
  assert.equal(ledger(db).length, 1);
  assert.equal(ledger(db)[0].idempotencyKey, 'tree_register:t1');
  // Distinct from the planting key, so an audit can tell them apart.
  assert.ok(!ledger(db)[0].idempotencyKey.startsWith('tree_plant:'));
});

test('rejecting a registration pays nothing and keeps the reason', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'pending_review', origin: 'existing' })],
  });
  await call('/admin/review/decide', db, {
    kind: 'tree', id: 't1', decision: 'reject',
    reason: 'This is the same tree another member already registered.',
  });

  assert.equal(db.cols.trees.get('t1').status, 'rejected');
  assert.match(db.cols.trees.get('t1').rejectReason, /already registered/);
  assert.equal(ledger(db).length, 0);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 1, 'unchanged from the seed');
});

test('the dossier hands back the tree a held registration may duplicate', async () => {
  // So the panel can show the side-by-side without reading a second whole
  // dossier to use two file ids.
  const db = fakeDb({
    profiles: [profile(), profile({ $id: 'u2', userId: 'u2', name: 'Ben' })],
    species,
    trees: [
      tree({
        $id: 'held',
        status: 'pending_review',
        origin: 'existing',
        plantPhotoFileId: 'new-a',
        baselinePhotoFileIds: 'new-a,new-b',
        duplicateOfTreeId: 'original',
        duplicateConfidence: 0.42,
        duplicateDistanceM: 7,
      }),
      tree({
        $id: 'original',
        ownerId: 'u2',
        origin: 'existing',
        plantPhotoFileId: 'old-a',
        baselinePhotoFileIds: 'old-a,old-b',
      }),
    ],
  });

  const out = await read('/admin/tree/dossier', db, { treeId: 'held' });

  assert.equal(out.duplicateCandidate.treeId, 'original');
  assert.equal(out.duplicateCandidate.originalFileId, 'old-a');
  assert.equal(out.duplicateCandidate.baselinePhotoFileIds, 'old-a,old-b');
  assert.equal(out.duplicateCandidate.sameOwner, false, 'another member holds it');
  // The separation the decision actually measured, not one recomputed from
  // coordinates that may since have been corrected.
  assert.equal(out.duplicateDistanceM, 7);
});

test('a tree with no duplicate suspicion carries no candidate', async () => {
  const db = fakeDb({ profiles: [profile()], species, trees: [tree()] });
  const out = await read('/admin/tree/dossier', db, { treeId: 't1' });
  assert.equal(out.duplicateCandidate, null);
  assert.equal(out.duplicateDistanceM, null, 'null rather than a misleading zero');
});

test('a candidate that has since been deleted does not break the review', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'pending_review', origin: 'existing', duplicateOfTreeId: 'ghost' })],
  });
  const out = await read('/admin/tree/dossier', db, { treeId: 't1' });
  assert.equal(out.duplicateCandidate, null);
  assert.equal(out.tree.$id, 't1', 'the registration is still reviewable');
});

test('the queue carries what a held registration review actually needs', async () => {
  // The queue is the primary review surface. A held existing-tree registration
  // is a different question from a held planting — "is this already on the
  // books" — and answering it needs the baseline views and the candidate.
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [
      tree({
        status: 'pending_review',
        origin: 'existing',
        maturity: 'old',
        speciesObserved: 'possibly a ficus',
        baselinePhotoFileIds: 'a,b',
        duplicateOfTreeId: 'other',
        duplicateConfidence: 0.4,
        duplicateDistanceM: 6,
      }),
    ],
  });

  const out = await read('/admin/queue', db, {});
  const item = out.items.find((i) => i.kind === 'tree');

  assert.equal(item.origin, 'existing');
  assert.equal(item.maturity, 'old');
  assert.equal(item.speciesObserved, 'possibly a ficus');
  assert.equal(item.baselinePhotoFileIds, 'a,b');
  assert.equal(item.duplicateOfTreeId, 'other');
  assert.equal(item.duplicateDistanceM, 6);
});

test('a tree predating the origin attribute reads as planted in the queue', async () => {
  const db = fakeDb({
    profiles: [profile()],
    species,
    trees: [tree({ status: 'pending_review', origin: undefined })],
  });
  const out = await read('/admin/queue', db, {});
  assert.equal(out.items.find((i) => i.kind === 'tree').origin, 'planted');
});

test('the queue carries the growth and age read off a held check-in', async () => {
  const db = fakeDb({
    ...overdueSeed(),
    tree_verifications: [verification({ growthObserved: 'grown', maturity: 'young' })],
  });
  const out = await read('/admin/queue', db, {});
  const item = out.items.find((i) => i.kind === 'verification');
  assert.equal(item.growthObserved, 'grown');
  assert.equal(item.maturity, 'young');
});

test('trees can be filtered by workflow and by age', async () => {
  // The panel needs this server-side: narrowing a page in the browser would
  // make the pager's total a lie.
  for (const field of ['origin', 'maturity']) {
    const { queries } = buildListQuery('trees', { filters: { [field]: 'existing' } });
    assert.ok(
      queries.map(String).some((q) => q.includes(field)),
      `${field} is not a filter for trees`,
    );
  }
});

test('every new tree route lives under /admin/ and so behind the admin gate', () => {
  for (const path of Object.keys({ ...WRITE_ROUTES, ...READ_ROUTES })) {
    assert.ok(path.startsWith('/admin/'), path);
  }
  for (const path of [
    '/admin/tree/close',
    '/admin/tree/health',
    '/admin/tree/forgive',
    '/admin/trees/sweep',
    '/admin/tree/dossier',
  ]) {
    assert.ok({ ...WRITE_ROUTES, ...READ_ROUTES }[path], `${path} is registered`);
  }
});
