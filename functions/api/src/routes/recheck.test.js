import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { RETRYABLE, recheck, retryable } from './recheck.js';
import { WRITE_ROUTES } from './admin_write.js';
import { JPEG, fakeDb, fakeStorage } from '../lib/fake_appwrite.js';

/**
 * Re-asking the model about check-ins it could not answer for.
 *
 * The thing under test above all else: **what this is not allowed to do.** It
 * is the only path in Dhara that pays a member without a person agreeing to
 * it, so most of what follows is about the submissions it must leave alone —
 * anything with a real finding against it, anything on a thin account,
 * anything a second outage meant it could not actually examine, anything old
 * enough that an outage cannot have been the cause.
 *
 * The happy path is one test. The refusals are fifteen.
 */

const CONFIG = {
  'tree.credits_per_verification': 10,
  'tree.verify_window_days': 7,
  'tree.late_grace_days': 7,
  'fraud.trust_score_block_below': 40,
  'vision.on_unavailable': 'review',
  'vision.recheck_enabled': true,
  'vision.recheck_max_age_hours': 72,
  'vision.model': 'test/model',
  'vision.retry_delay_ms': 1,
  'xp.level_curve': [0, 100, 250, 500],
};

const NOW = '2026-04-10T09:00:00Z';
/** Comfortably inside the 72 hour eligibility window. */
const HELD_AT = '2026-04-09T09:00:00Z';

const profile = (over = {}) => ({
  $id: 'u1', userId: 'u1', name: 'Asha', email: 'asha@example.com',
  creditsAvailable: 0, creditsLifetime: 0, creditsSpent: 0, creditsPending: 0,
  xp: 0, level: 1, treesPlanted: 1, treesAlive: 1, co2OffsetGrams: 0,
  streakCount: 0, longestStreak: 0, trustScore: 100, isBanned: false,
  lastVerifyAt: '', ...over,
});

const tree = (over = {}) => ({
  $id: 't1', ownerId: 'u1', speciesCode: 'neem', speciesName: 'Neem',
  nickname: 'The big neem', origin: 'planted', status: 'alive',
  lat: 12.9, lng: 77.6, plantedAt: '2026-01-10T09:00:00Z',
  plantPhotoFileId: 'baseline', lastApprovedPhotoFileId: 'approved-feb',
  verificationCount: 2, creditsVested: 20, consecutiveMisses: 0,
  heightCm: 80, recoveryCount: 0, ...over,
});

/** A check-in held for review with nothing against it but the outage. */
const heldRow = (over = {}) => ({
  $id: 'v1', treeId: 't1', userId: 'u1',
  monthKey: '2026-04', periodKey: '2026-04', kind: 'regular',
  isLate: false, missedPeriodsBefore: 0,
  photoFileId: 'april', phash: 'abc', lat: 12.9, lng: 77.6, accuracyM: 8,
  distanceM: 2, status: 'manual_review', rejectReason: 'identity_unavailable',
  creditsAwarded: 0, verifiedAt: HELD_AT, healthStatus: '', healthConfidence: 0,
  identityVerdict: '', identityConfidence: 0, ...over,
});

const species = [{ $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 10, co2PerYearGrams: 21000 }];

const seed = (over = {}) => ({
  profiles: [profile()],
  trees: [tree()],
  tree_verifications: [heldRow()],
  species,
  ...over,
});

const storage = fakeStorage({
  baseline: JPEG, 'approved-feb': JPEG, april: JPEG, march: JPEG,
});

const SAME_TREE = {
  identity: 'SAME_TREE_LIKELY', identityConfidence: 0.91,
  identityEvidence: ['same forked trunk', 'same kerbstone'],
  treePresent: true, growth: 'grown', health: 'healthy',
  healthConfidence: 0.88, healthEvidence: ['full canopy'],
  isRealPhoto: true, concerns: [],
};

const PHOTO_OK = {
  isPlant: true, isRealPhoto: true, isFreshlyPlanted: false, maturity: 'sapling',
  species: 'Neem', speciesMatches: true, confidence: 0.9, concerns: [],
};

/**
 * Answers the model calls, routing by which question was asked.
 *
 * `comparisons` and `screens` count the two kinds, so a test can prove the
 * recheck re-ran only the check that was actually unavailable rather than
 * spending an inference to re-derive an answer already on the row.
 */
function visionMock({ comparison = SAME_TREE, photo = PHOTO_OK, fail = false } = {}) {
  const calls = { comparisons: 0, screens: 0 };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const text = body.messages[0].content.find((p) => p.type === 'text').text;
    const isComparison = text.includes('REFERENCE');
    if (isComparison) calls.comparisons++;
    else calls.screens++;

    if (fail) return { ok: false, status: 503, text: async () => 'upstream down' };

    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          model: 'test/model',
          choices: [{ message: { content: JSON.stringify(isComparison ? comparison : photo) } }],
        }),
    };
  };
  return calls;
}

const run = (db, body = {}, config = CONFIG) =>
  recheck({ databases: db, storage, body: { now: NOW, ...body }, config, log: () => {} });

const row = (db, id = 'v1') => db.rows('tree_verifications').find((r) => r.$id === id);
const ledger = (db) => db.rows('credit_ledger');

afterEach(() => {
  delete globalThis.fetch;
});

/**
 * `comparePhotos` and `inspectPhoto` both return `unavailable` without a model
 * key, before any request is made. Without this the outage tests below would
 * pass for entirely the wrong reason — and so would every test asserting that
 * something is *not* approved.
 */
const realKey = process.env.OPENROUTER_API_KEY;
beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
});
afterEach(() => {
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

// ---------------------------------------------------------------------------
// Which reasons may be retried at all
// ---------------------------------------------------------------------------

test('only the two outage reasons are retryable', () => {
  assert.deepEqual([...RETRYABLE].sort(), ['ai_unavailable', 'identity_unavailable']);

  assert.equal(retryable('identity_unavailable'), true);
  assert.equal(retryable('ai_unavailable'), true);
  assert.equal(retryable('ai_unavailable identity_unavailable'), true);
});

test('an empty reason string is never retryable', () => {
  // A check-in with no reasons recorded is held for exactly one other cause: a
  // trust score below the block threshold. Reading "nothing written down" as
  // "nothing wrong" would auto-approve precisely the accounts the trust gate
  // exists to slow down.
  assert.equal(retryable(''), false);
  assert.equal(retryable('   '), false);
  assert.equal(retryable(undefined), false);
  assert.equal(retryable(null), false);
});

test('an outage reason mixed with a real finding is not retryable', () => {
  assert.equal(retryable('identity_unavailable identity_different_tree'), false);
  assert.equal(retryable('ai_unavailable health_dead_suspected'), false);
  assert.equal(retryable('identity_unavailable reported_damaged'), false);
});

test('an unrecognised reason is not retryable', () => {
  // The defensive direction. If a future reason is added and nobody updates
  // the set, the row waits for a person — which costs a click. The permissive
  // direction would pay for something nobody checked.
  assert.equal(retryable('some_future_reason'), false);
  assert.equal(retryable('identity_unavailable some_future_reason'), false);
});

// ---------------------------------------------------------------------------
// The one thing it is for
// ---------------------------------------------------------------------------

test('a check-in held only by an outage is approved once the model answers', async () => {
  const db = fakeDb(seed());
  const calls = visionMock();
  const out = await run(db);

  assert.equal(out.scanned, 1);
  assert.equal(out.eligible, 1);
  assert.equal(out.approved, 1);
  assert.equal(out.credits, 10);
  assert.equal(calls.comparisons, 1, 'the comparison that was unavailable was re-asked');
  assert.equal(calls.screens, 0, 'the screen already answered, so it is not re-asked');

  const v = row(db);
  assert.equal(v.status, 'approved');
  assert.equal(v.creditsAwarded, 10);
  assert.equal(v.rejectReason, '', 'the outage notice is cleared');
  assert.equal(v.identityVerdict, 'SAME_TREE_LIKELY');
  assert.ok(v.identityConfidence > 0.9);
  assert.match(v.identityEvidence, /forked trunk/);

  // Paid, and counted on the tree.
  assert.equal(db.rows('profiles')[0].creditsAvailable, 10);
  const t = db.rows('trees')[0];
  assert.equal(t.verificationCount, 3);
  assert.equal(t.creditsVested, 30);
  assert.equal(t.lastApprovedPhotoFileId, 'april', 'this photo becomes the next reference');
});

test('the member is told, and the decision is attributed to the scheduler', async () => {
  const db = fakeDb(seed());
  visionMock();
  await run(db);

  const note = db.rows('notifications').at(-1);
  assert.match(note.title, /approved/i);

  const action = db.rows('admin_actions').at(-1);
  assert.equal(action.action, 'review.auto_approve');
  assert.equal(action.targetType, 'verification');
  assert.equal(action.targetId, 'v1');
  // Deliberately not a real administrator: the log must never imply a person
  // reviewed what a machine cleared.
  assert.equal(action.adminId, 'system');
  assert.match(action.detail, /identity_unavailable/, 'what was re-asked is on the record');
  assert.match(action.detail, /SAME_TREE_LIKELY/, 'and what came back');
});

// ---------------------------------------------------------------------------
// What it must refuse to touch
// ---------------------------------------------------------------------------

test('a real finding alongside the outage is left for a person', async () => {
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ rejectReason: 'identity_unavailable gps_accuracy_poor' })],
  }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(out.eligible, 0);
  assert.equal(out.approved, 0);
  assert.equal(out.skipped.has_real_reason, 1);
  assert.equal(calls.comparisons, 0, 'not even examined: no inference is spent on it');
  assert.equal(row(db).status, 'manual_review');
  assert.equal(ledger(db).length, 0);
});

test('a check-in held for no stated reason is left alone', async () => {
  // Held by the trust gate, which records no reason. This is the row the
  // empty-string rule above exists for, tested end to end.
  const db = fakeDb(seed({
    profiles: [profile({ trustScore: 20 })],
    tree_verifications: [heldRow({ rejectReason: '' })],
  }));
  visionMock();
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(out.skipped.has_real_reason, 1);
  assert.equal(row(db).status, 'manual_review');
});

test('an outage hold on a thin account is left for a person', async () => {
  // The reason string cannot record that trust contributed to the hold, so the
  // gate is re-applied rather than inferred from the row.
  const db = fakeDb(seed({ profiles: [profile({ trustScore: 20 })] }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(out.skipped.low_trust, 1);
  assert.equal(calls.comparisons, 0);
  assert.equal(row(db).status, 'manual_review');
  assert.equal(ledger(db).length, 0);
});

test('a hold older than the eligibility window is left for a person', async () => {
  // An outage is measured in hours. A hold that has sat for a week was not
  // caused by one, and a machine clearing a week-old backlog is not a retry.
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ verifiedAt: '2026-04-01T09:00:00Z' })],
  }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(out.scanned, 0, 'filtered out by the query, not after reading it');
  assert.equal(out.approved, 0);
  assert.equal(calls.comparisons, 0);
  assert.equal(row(db).status, 'manual_review');
});

test('a second outage leaves the row exactly as it was found', async () => {
  const db = fakeDb(seed());
  visionMock({ fail: true });
  const before = row(db);
  const writes = db.calls.update;

  const out = await run(db);

  assert.equal(out.eligible, 1);
  assert.equal(out.stillUnavailable, 1);
  assert.equal(out.approved, 0);
  assert.equal(db.calls.update, writes, 'nothing was written');
  assert.deepEqual(row(db), before);
  assert.equal(ledger(db).length, 0);
});

test('a tree an administrator has closed is not advanced', async () => {
  const db = fakeDb(seed({ trees: [tree({ status: 'dead' })] }));
  visionMock();
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(out.skipped.tree_not_tracked, 1);
  assert.equal(row(db).status, 'manual_review');
});

test('turning it off in config stops it doing anything at all', async () => {
  const db = fakeDb(seed());
  visionMock();
  const out = await run(db, {}, { ...CONFIG, 'vision.recheck_enabled': false });

  assert.equal(out.enabled, false);
  assert.equal(out.scanned, 0);
  assert.equal(db.calls.list, 0, 'not even a listing: an operator switch means stop');
  assert.equal(row(db).status, 'manual_review');
});

test('a tree with no baseline photo is reported as such, not as an outage', async () => {
  // There is nothing to compare against and there never will be. Reporting it
  // as "the model could not answer" would send an operator after the provider.
  const db = fakeDb(seed({ trees: [tree({ plantPhotoFileId: '' })] }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(out.skipped.no_baseline, 1);
  assert.equal(out.stillUnavailable, 0);
  assert.equal(calls.comparisons, 0);
  assert.equal(row(db).status, 'manual_review');
});

test('a check that has since been turned off leaves the row waiting for a person', async () => {
  const db = fakeDb(seed());
  visionMock();
  const out = await run(db, {}, { ...CONFIG, 'vision.identity_enabled': false });

  assert.equal(out.approved, 0);
  // Reported as disabled rather than unavailable: "you switched this off" and
  // "the provider is still down" call for different actions from an operator.
  assert.equal(out.skipped.check_disabled, 1);
  assert.equal(out.stillUnavailable, 0);
  assert.equal(row(db).status, 'manual_review');
  assert.equal(ledger(db).length, 0);
});

test('a holding reason with no branch to re-examine it holds the row', async () => {
  // The safety net for a future reason added to RETRYABLE without a branch in
  // `reconsider`. Exercised by adding one, because the whole point is that it
  // must fail safe rather than approve something nobody re-examined.
  RETRYABLE.add('future_outage_reason');
  try {
    const db = fakeDb(seed({
      tree_verifications: [heldRow({ rejectReason: 'identity_unavailable future_outage_reason' })],
    }));
    visionMock();
    const out = await run(db);

    assert.equal(out.approved, 0);
    assert.equal(out.skipped.nothing_to_recheck, 1);
    assert.equal(row(db).status, 'manual_review');
    assert.equal(ledger(db).length, 0);
  } finally {
    RETRYABLE.delete('future_outage_reason');
  }
});

// ---------------------------------------------------------------------------
// When the answer, once it arrives, is not a good one
// ---------------------------------------------------------------------------

test('a "different tree" verdict replaces the outage notice and stays held', async () => {
  const db = fakeDb(seed());
  visionMock({
    comparison: { ...SAME_TREE, identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.9 },
  });
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(out.eligible, 1);
  assert.deepEqual(out.resolved, [{ id: 'v1', reasons: ['identity_different_tree'] }]);

  const v = row(db);
  assert.equal(v.status, 'manual_review', 'a machine never rejects a member\'s work');
  assert.equal(v.rejectReason, 'identity_different_tree');
  assert.equal(v.identityVerdict, 'DIFFERENT_TREE_SUSPECTED');
  assert.equal(ledger(db).length, 0);

  // Visible to a reviewer, with no trust penalty: the retry exists to give the
  // member the benefit of a check that never ran, so it must not become a
  // liability for a verdict nobody has reviewed yet.
  const f = db.rows('fraud_flags').at(-1);
  assert.equal(f.refId, 't1');
  assert.equal(f.trustScoreDelta, 0);
  assert.match(f.detail, /recheck identity doubt/);
});

test('a row resolved to a real reason is never retried again', async () => {
  const db = fakeDb(seed());
  visionMock({ comparison: { ...SAME_TREE, identity: 'DIFFERENT_TREE_SUSPECTED' } });
  await run(db);

  // Second pass: the question has been answered, so the row is no longer an
  // outage hold and falls out of scope for good.
  const calls = visionMock();
  const out = await run(db);
  assert.equal(out.skipped.has_real_reason, 1);
  assert.equal(calls.comparisons, 0);
});

test('an uncertain comparison is held, not approved', async () => {
  const db = fakeDb(seed());
  visionMock({ comparison: { ...SAME_TREE, identity: 'UNCERTAIN', identityConfidence: 0.4 } });
  const out = await run(db);

  assert.equal(out.approved, 0);
  assert.equal(row(db).status, 'manual_review');
  assert.equal(ledger(db).length, 0);
});

test('a condition worth seeing is held even when the tree is clearly the same one', async () => {
  const db = fakeDb(seed());
  visionMock({
    comparison: { ...SAME_TREE, health: 'dead_suspected', healthConfidence: 0.8 },
  });
  const out = await run(db);

  assert.equal(out.approved, 0);
  const v = row(db);
  assert.equal(v.status, 'manual_review');
  assert.match(v.rejectReason, /health_dead_suspected/);
  // The observation is recorded even though it earned nothing.
  assert.equal(v.healthStatus, 'dead_suspected');
});

// ---------------------------------------------------------------------------
// The screen, which is a separate outage
// ---------------------------------------------------------------------------

test('a row held by the screen outage re-runs the screen, not the comparison', async () => {
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ rejectReason: 'ai_unavailable' })],
  }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(calls.screens, 1);
  assert.equal(calls.comparisons, 0);
  assert.equal(out.approved, 1);
  assert.equal(row(db).aiModel, 'test/model');
});

test('a row held by both outages re-runs both, and needs both to pass', async () => {
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ rejectReason: 'ai_unavailable identity_unavailable' })],
  }));
  const calls = visionMock();
  const out = await run(db);

  assert.equal(calls.screens, 1);
  assert.equal(calls.comparisons, 1);
  assert.equal(out.approved, 1);
});

test('a screen that now says it is not a plant holds the row rather than refusing it', async () => {
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ rejectReason: 'ai_unavailable' })],
  }));
  visionMock({
    photo: { ...PHOTO_OK, isPlant: false, confidence: 0.95 },
  });
  const out = await run(db);

  assert.equal(out.approved, 0);
  const v = row(db);
  // Live, this submission would have been refused outright. The row already
  // exists and a machine does not get to refuse it, so the finding is written
  // down at the strength it was found and a person decides.
  assert.equal(v.status, 'manual_review');
  assert.match(v.rejectReason, /ai_not_a_plant/);
  assert.equal(ledger(db).length, 0);
});

test('with hard reject configured on, the screen still only holds', async () => {
  // `vision.ai_hard_reject` is on by default, so this is not a corner: a live
  // submission with this verdict is thrown out before a row is ever written.
  // The recheck has a row in hand and must not convert that into a refusal.
  const db = fakeDb(seed({
    tree_verifications: [heldRow({ rejectReason: 'ai_unavailable' })],
  }));
  visionMock({ photo: { ...PHOTO_OK, isRealPhoto: false, confidence: 0.97 } });
  const out = await run(db, {}, { ...CONFIG, 'vision.ai_hard_reject': true });

  assert.equal(out.approved, 0);
  const v = row(db);
  assert.equal(v.status, 'manual_review');
  assert.equal(v.rejectReason, 'ai_screen_photo', 'the finding survives the hard-reject path');
  assert.equal(ledger(db).length, 0);
});

test('with hard reject configured on, a different-tree verdict still only holds', async () => {
  const db = fakeDb(seed());
  visionMock({
    comparison: { ...SAME_TREE, identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.95 },
  });
  const out = await run(db, {}, { ...CONFIG, 'vision.identity_hard_reject': true });

  assert.equal(out.approved, 0);
  const v = row(db);
  assert.equal(v.status, 'manual_review');
  assert.equal(v.rejectReason, 'identity_different_tree');
  assert.equal(ledger(db).length, 0);
  // Still flagged for a reviewer, still without a trust penalty.
  assert.equal(db.rows('fraud_flags').at(-1).trustScoreDelta, 0);
});

// ---------------------------------------------------------------------------
// Paying once, however the approval came about
// ---------------------------------------------------------------------------

test('an administrator approving first means the recheck pays nothing', async () => {
  const db = fakeDb(seed());

  const decide = WRITE_ROUTES['/admin/review/decide'];
  await decide({
    databases: db,
    user: { $id: 'adm', email: 'admin@example.com', labels: ['admin'] },
    body: { kind: 'verification', id: 'v1', decision: 'approve' },
    config: CONFIG,
  });

  const paid = db.rows('profiles')[0].creditsAvailable;
  assert.equal(paid, 10);

  visionMock();
  const out = await run(db);

  assert.equal(out.scanned, 0, 'an approved row is not in scope');
  assert.equal(db.rows('profiles')[0].creditsAvailable, paid, 'not paid a second time');
  assert.equal(ledger(db).filter((l) => l.source === 'tree_verify').length, 1);
});

test('running the recheck twice approves once and pays once', async () => {
  const db = fakeDb(seed());
  visionMock();

  const first = await run(db);
  const second = await run(db);

  assert.equal(first.approved, 1);
  assert.equal(second.approved, 0);
  assert.equal(db.rows('profiles')[0].creditsAvailable, 10);
  assert.equal(ledger(db).filter((l) => l.source === 'tree_verify').length, 1);
  assert.equal(db.rows('trees')[0].verificationCount, 3, 'counted once');
});

test('the recheck uses the same ledger key an administrator would have', async () => {
  const db = fakeDb(seed());
  visionMock();
  await run(db);

  const entry = ledger(db).find((l) => l.source === 'tree_verify');
  assert.equal(entry.idempotencyKey, 'tree_verify:t1:2026-04');
});

test('a row decided while the model was thinking is not approved again', async () => {
  const db = fakeDb(seed());
  visionMock();

  // An administrator rejects the row mid-flight, between the listing and the
  // payment. The guard is a re-read immediately before paying.
  const original = db.getDocument;
  let peeked = 0;
  db.getDocument = async (dbId, col, id) => {
    if (col === 'tree_verifications' && id === 'v1' && peeked++ === 0) {
      await original(dbId, col, id);
      await db.updateDocument(dbId, col, id, { status: 'rejected', rejectReason: 'not the tree' });
    }
    return original(dbId, col, id);
  };

  const out = await run(db);
  db.getDocument = original;

  assert.equal(out.approved, 0);
  assert.equal(out.skipped.decided_meanwhile, 1);
  assert.equal(row(db).status, 'rejected');
  assert.equal(ledger(db).length, 0);
});

// ---------------------------------------------------------------------------
// A recovery, where the stakes are highest
// ---------------------------------------------------------------------------

test('an approved recovery closes the periods it accounts for and backfills none', async () => {
  const db = fakeDb(seed({
    trees: [tree({ status: 'missed', consecutiveMisses: 2 })],
    tree_verifications: [heldRow({
      kind: 'recovery', missedPeriodsBefore: 2,
      monthKey: '2026-04', periodKey: '2026-04',
    })],
    tree_missed_periods: [
      { $id: 'p1', treeId: 't1', periodKey: '2026-02', recovered: false },
      { $id: 'p2', treeId: 't1', periodKey: '2026-03', recovered: false },
    ],
  }));
  visionMock();
  const out = await run(db);

  assert.equal(out.approved, 1);
  assert.equal(out.credits, 10, 'one observation, one credit — never one per missed month');

  const t = db.rows('trees')[0];
  assert.equal(t.status, 'alive');
  assert.equal(t.consecutiveMisses, 0);
  assert.equal(t.recoveryCount, 1);

  // The rows stay: that the tree went unseen is part of its history.
  const periods = db.rows('tree_missed_periods');
  assert.equal(periods.length, 2);
  assert.ok(periods.every((p) => p.recovered === true));

  // And nothing was paid for the months themselves.
  assert.equal(ledger(db).filter((l) => l.source === 'tree_verify').length, 1);
  assert.equal(db.rows('profiles')[0].creditsAvailable, 10);
});

test('an uncertain recovery is held even where config would approve an uncertain check-in', async () => {
  // Nobody has seen these trees for months, which is exactly where a
  // substitution would be slipped in. The operator escape hatch for routine
  // check-ins must not reach them.
  const db = fakeDb(seed({
    trees: [tree({ status: 'missed', consecutiveMisses: 2 })],
    tree_verifications: [heldRow({ kind: 'recovery', missedPeriodsBefore: 2 })],
  }));
  visionMock({ comparison: { ...SAME_TREE, identity: 'UNCERTAIN', identityConfidence: 0.9 } });

  const out = await run(db, {}, { ...CONFIG, 'vision.identity_uncertain_action': 'approve' });

  assert.equal(out.approved, 0);
  assert.equal(row(db).status, 'manual_review');
  assert.equal(ledger(db).length, 0);
});

// ---------------------------------------------------------------------------
// Running at scale, unattended
// ---------------------------------------------------------------------------

test('the budget stops the pass and reports a cursor to resume from', async () => {
  const rows = Array.from({ length: 5 }, (_, i) =>
    heldRow({ $id: `v${i + 1}`, monthKey: `2026-0${i + 1}`, periodKey: `2026-0${i + 1}` }),
  );
  const db = fakeDb(seed({ tree_verifications: rows }));
  visionMock();

  const first = await run(db, { limit: 2 });
  assert.equal(first.scanned, 2);
  assert.equal(first.done, false);
  assert.equal(first.cursor, 'v2', 'a page cut short by our own budget is not the end of the data');

  const second = await run(db, { limit: 10, cursor: first.cursor });
  assert.equal(second.scanned, 3);
  assert.equal(second.done, true);
  assert.equal(second.cursor, null);

  assert.equal(first.approved + second.approved, 5);
});

test('one bad row does not abandon the rest of the pass', async () => {
  const db = fakeDb(seed({
    tree_verifications: [
      heldRow({ $id: 'v1', monthKey: '2026-03', periodKey: '2026-03' }),
      heldRow({ $id: 'v2' }),
    ],
  }));
  visionMock();

  const original = db.updateDocument;
  db.updateDocument = async (dbId, col, id, patch) => {
    if (col === 'tree_verifications' && id === 'v1') throw new Error('write failed');
    return original(dbId, col, id, patch);
  };

  const out = await run(db);
  db.updateDocument = original;

  assert.equal(out.scanned, 2);
  assert.equal(out.failures.length, 1);
  assert.equal(out.failures[0].id, 'v1');
  assert.equal(out.approved, 1, 'the healthy row still went through');
  assert.equal(row(db, 'v2').status, 'approved');
});

test('a date in the future is clamped rather than ageing the whole queue out', async () => {
  // Unclamped, a mistyped year would move the eligibility window forward with
  // it, put every held row behind the window, and silently make the whole
  // queue ineligible. The one test here that has to be built against the real
  // clock, because clamping is defined relative to it.
  const justNow = new Date(Date.now() - 3600 * 1000).toISOString();
  const db = fakeDb(seed({ tree_verifications: [heldRow({ verifiedAt: justNow })] }));
  visionMock();
  const out = await run(db, { now: '2999-01-01T00:00:00Z' });

  assert.equal(out.clamped, true);
  assert.equal(out.scanned, 1, 'an hour-old hold is still eligible');
  assert.equal(out.approved, 1);
});

test('an unparseable date is refused rather than guessed at', async () => {
  const db = fakeDb(seed());
  const out = await run(db, { now: 'tuesday' });
  assert.equal(out.ok, false);
  assert.equal(db.calls.list, 0);
});

test('the administrator door audits who asked for the pass', async () => {
  const db = fakeDb(seed());
  visionMock();

  const out = await WRITE_ROUTES['/admin/trees/recheck']({
    databases: db,
    storage,
    user: { $id: 'adm', email: 'admin@example.com', labels: ['admin'] },
    body: { now: NOW },
    config: CONFIG,
    log: () => {},
  });

  assert.equal(out.approved, 1);
  const actions = db.rows('admin_actions');
  // Two entries, and the distinction matters: a person asked for the pass, a
  // machine made the decision inside it.
  assert.deepEqual(
    actions.map((a) => [a.adminId, a.action]).sort(),
    [['adm', 'trees.recheck'], ['system', 'review.auto_approve']],
  );
});
