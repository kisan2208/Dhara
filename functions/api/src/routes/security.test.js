import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import main, { authorizeTask } from '../main.js';
import { plant } from './tree.js';
import { redeem } from './redeem.js';
import { JPEG, fakeDb } from '../lib/fake_appwrite.js';
import {
  enforceSubmissionRate,
  fileAlreadyUsed,
  permissionProblem,
  requirePhash,
  treeIdForPhoto,
} from '../lib/uploads.js';

/**
 * The hardening added on top of the existing verification and reward rules.
 *
 * Everything runs on the in-memory database and a stand-in for Storage: no
 * Appwrite project, no network, and nothing that can write to a real database.
 * The in-memory database enforces the same unique indexes the real one does,
 * which is what makes the exactly-once assertions meaningful.
 */

const USER = { $id: 'u1', email: 'asha@example.com', labels: [] };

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
  trustScore: 100,
  isBanned: false,
  ...over,
});

const CONFIG = {
  'tree.plant_credits': 5,
  'tree.max_gps_accuracy_m': 20,
  'tree.min_spacing_m': 3,
  'tree.verify_window_days': 7,
  'tree.vesting_months': 12,
  'tree.plant_confidence_min': 0.55,
  'fraud.phash_hamming_threshold': 8,
  'fraud.trust_score_block_below': 40,
  'xp.level_curve': [0, 100, 250, 500],
};

const species = [{ $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12, co2PerYearGrams: 21000 }];

/** Files and the permissions Storage reports for them. */
function storageWith(files = {}) {
  const read = (id) => `read("user:${id}")`;
  return {
    getFile: async (_bucket, fileId) => {
      await Promise.resolve();
      if (!(fileId in files) && !fileId.startsWith('mine')) {
        throw Object.assign(new Error('not found'), { code: 404 });
      }
      return { $id: fileId, $permissions: files[fileId] ?? [read('u1')] };
    },
    getFileDownload: async () => {
      await Promise.resolve();
      return JPEG;
    },
  };
}

const realKey = process.env.OPENROUTER_API_KEY;
beforeEach(() => {
  // No model key: the photo check reports "unavailable" and the default
  // approves, so these tests exercise only the new guards.
  delete process.env.OPENROUTER_API_KEY;
});
afterEach(() => {
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

const plantCtx = (db, storage, body = {}, config = CONFIG) => ({
  databases: db,
  storage,
  user: USER,
  config,
  log: () => {},
  body: {
    speciesCode: 'neem',
    nickname: 'Shady',
    lat: 12.9716,
    lng: 77.5946,
    accuracyM: 8,
    photoFileId: 'mine-1',
    phash: 'aaaa111122223333',
    mocked: false,
    plantConfidence: 0.9,
    ...body,
  },
});

const freshDb = (seed = {}) => fakeDb({ profiles: [profile()], species, ...seed });

// ---------------------------------------------------------------------------
// H1 / M2: who owns a photo, and what it may be used for
// ---------------------------------------------------------------------------

test('only a missing or malformed hash is refused; a real one passes', () => {
  assert.throws(() => requirePhash(''), { code: 'invalid_photo_hash' });
  assert.throws(() => requirePhash(undefined), { code: 'invalid_photo_hash' });
  assert.throws(() => requirePhash('xyz'), { code: 'invalid_photo_hash' });
  assert.throws(() => requirePhash('AAAA111122223333'), { code: 'invalid_photo_hash' });
  assert.throws(() => requirePhash('aaaa11112222333'), { code: 'invalid_photo_hash' });
  assert.equal(requirePhash('aaaa111122223333'), 'aaaa111122223333');
});

test('permissions: strict accepts only the owner\'s read grant', () => {
  const own = 'read("user:u1")';
  assert.equal(permissionProblem([own], 'u1', 'strict'), null);
  assert.equal(permissionProblem(['read( "user:u1" )'], 'u1', 'strict'), null, 'spacing is not significant');
  assert.equal(permissionProblem([], 'u1', 'strict'), 'not_owner');
  assert.equal(permissionProblem(undefined, 'u1', 'strict'), 'not_owner');
  assert.equal(permissionProblem(['read("user:u2")'], 'u1', 'strict'), 'not_owner');
  assert.equal(permissionProblem([own, 'update("user:u1")'], 'u1', 'strict'), 'extra_grants');
  assert.equal(permissionProblem([own, 'delete("user:u1")'], 'u1', 'strict'), 'extra_grants');
  assert.equal(permissionProblem([own, 'read("any")'], 'u1', 'strict'), 'extra_grants');
  assert.equal(permissionProblem([own, 'read("users")'], 'u1', 'strict'), 'extra_grants');
  assert.equal(permissionProblem([own, 'update("user:u2")'], 'u1', 'strict'), 'extra_grants');
});

test('permissions: lenient tolerates only the owner\'s own update and delete', () => {
  const own = 'read("user:u1")';
  assert.equal(permissionProblem([own, 'update("user:u1")', 'delete("user:u1")'], 'u1', 'lenient'), null);
  assert.equal(permissionProblem([own, 'update("user:u2")'], 'u1', 'lenient'), 'extra_grants');
  assert.equal(permissionProblem([own, 'read("any")'], 'u1', 'lenient'), 'extra_grants');
  assert.equal(permissionProblem(['update("user:u1")'], 'u1', 'lenient'), 'not_owner');
});

test('a photo uploaded by someone else is refused, and nothing is created', async () => {
  const db = freshDb();
  const storage = storageWith({ theirs: ['read("user:u2")'] });
  await assert.rejects(plant(plantCtx(db, storage, { photoFileId: 'theirs' })), { code: 'photo_not_yours' });
  assert.equal(db.count('trees'), 0);
  assert.equal(db.rows('credit_ledger').length, 0);
});

test('a photo the uploader can still change is refused', async () => {
  const db = freshDb();
  const storage = storageWith({ swappable: ['read("user:u1")', 'update("user:u1")'] });
  await assert.rejects(plant(plantCtx(db, storage, { photoFileId: 'swappable' })), { code: 'photo_not_sealed' });
  const open = storageWith({ shared: ['read("user:u1")', 'read("any")'] });
  await assert.rejects(plant(plantCtx(db, open, { photoFileId: 'shared' })), { code: 'photo_not_sealed' });
  assert.equal(db.count('trees'), 0);
});

test('a file id that does not exist is refused', async () => {
  const db = freshDb();
  await assert.rejects(
    plant(plantCtx(db, storageWith({}), { photoFileId: 'nowhere' })),
    { code: 'photo_not_found' },
  );
});

test('a plant request with no photo hash cannot skip the duplicate check', async () => {
  const db = freshDb();
  await assert.rejects(plant(plantCtx(db, storageWith(), { phash: '' })), { code: 'invalid_photo_hash' });
  await assert.rejects(plant(plantCtx(db, storageWith(), { phash: undefined })), { code: 'invalid_photo_hash' });
  assert.equal(db.count('trees'), 0);
});

test('a valid upload still plants a tree and pays the planting credit once', async () => {
  const db = freshDb();
  const out = await plant(plantCtx(db, storageWith()));
  assert.equal(out.creditsAwarded, 5);
  assert.equal(out.tree.$id, treeIdForPhoto('mine-1'));
  assert.equal(db.rows('credit_ledger').length, 1);
});

test('one photo cannot register a second tree somewhere else', async () => {
  const db = freshDb();
  const storage = storageWith();
  await plant(plantCtx(db, storage));

  // Same file and hash, a different spot well clear of the first tree.
  await assert.rejects(
    plant(plantCtx(db, storage, { lat: 12.9726, lng: 77.5956 })),
    { code: 'photo_already_used' },
  );
  assert.equal(db.count('trees'), 1);
  assert.equal(db.rows('credit_ledger').length, 1, 'the planting credit was paid once');
  assert.equal(db.rows('credit_ledger')[0].delta, 5);
});

test('a second tree needs its own photograph, and is paid as before', async () => {
  const db = freshDb();
  const storage = storageWith();
  await plant(plantCtx(db, storage));
  const second = await plant(
    plantCtx(db, storage, { photoFileId: 'mine-2', phash: 'cccc999988887777', lat: 12.9726, lng: 77.5956 }),
  );
  assert.equal(second.creditsAwarded, 5);
  assert.equal(db.count('trees'), 2);
});

test('a file used for something else is reported as already used; a retry of the same use is not', async () => {
  const db = fakeDb({
    photo_hashes: [
      { $id: 'h1', userId: 'u1', fileId: 'f1', refType: 'tree_verify', refId: 't1:2026-02', phash: 'aaaa111122223333' },
    ],
  });
  const ask = (over) => fileAlreadyUsed(db, { userId: 'u1', fileId: 'f1', refType: 'tree_verify', refId: 't1:2026-02', ...over });
  assert.equal(await ask({}), false, 'same upload, same use: a retry');
  assert.equal(await ask({ refId: 't1:2026-03' }), true, 'same file in a later month');
  assert.equal(await ask({ refId: 't2:2026-02' }), true, 'same file for another tree');
  assert.equal(await ask({ refType: 'tree_plant', refId: 'f1' }), true, 'a check-in photo reused as a planting photo');
  assert.equal(await ask({ fileId: 'f2' }), false, 'a different file is free');
});

// ---------------------------------------------------------------------------
// H3: rate limit
// ---------------------------------------------------------------------------

const inspections = (userId, n, when = new Date()) =>
  Array.from({ length: n }, (_, i) => ({ $id: `i${userId}${i}`, userId, createdAt: when.toISOString() }));

test('a member who has used their hourly allowance is told to wait', async () => {
  const db = freshDb({ ai_inspections: inspections('u1', 5) });
  await assert.rejects(
    plant(plantCtx(db, storageWith(), {}, { ...CONFIG, 'tree.submissions_per_hour': 5 })),
    { code: 'rate_limited' },
  );
  assert.equal(db.count('trees'), 0);
});

test('the limit is per member and per hour', async () => {
  const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const db = freshDb({ ai_inspections: [...inspections('u2', 50), ...inspections('u1', 50, hourAgo)] });
  await enforceSubmissionRate(db, { userId: 'u1', config: { 'tree.submissions_per_hour': 5 } });
  const out = await plant(plantCtx(db, storageWith(), {}, { ...CONFIG, 'tree.submissions_per_hour': 5 }));
  assert.equal(out.creditsAwarded, 5);
});

test('a failing lookup never blocks a member', async () => {
  const broken = { listDocuments: async () => { throw new Error('down'); } };
  await enforceSubmissionRate(broken, { userId: 'u1', config: {} });
});

// ---------------------------------------------------------------------------
// M1: concurrent redemptions
// ---------------------------------------------------------------------------

const reward = (id, cost) => ({
  $id: id,
  title: `Reward ${id}`,
  type: 'movie_voucher',
  creditsCost: cost,
  faceValueInr: 100,
  isActive: true,
  stockRemaining: 10,
  minLevel: 1,
  requiresElectricityAccount: false,
});

/** A member whose ledger and cached balance both say `credits`. */
const richDb = (credits, rewards, extra = {}) =>
  fakeDb({
    profiles: [profile({ creditsAvailable: credits, creditsLifetime: credits })],
    credit_ledger: [
      {
        $id: 'seed', userId: 'u1', delta: credits, balanceAfter: credits, source: 'tree_verify',
        idempotencyKey: 'seed', occurredAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    rewards,
    ...extra,
  });

const redeemCtx = (db, rewardId, config = {}) => ({
  databases: db,
  user: USER,
  body: { rewardId },
  config: { 'redeem.min_credits': 50, 'redeem.daily_credit_cap': 500, ...config },
});

const balanceOf = (db) => db.rows('credit_ledger').reduce((s, r) => s + r.delta, 0);
const liveRedemptions = (db) =>
  db.rows('redemptions').filter((r) => r.status !== 'cancelled' && r.status !== 'failed');

test('one redemption still works normally', async () => {
  const db = richDb(300, [reward('r1', 250)]);
  const out = await redeem(redeemCtx(db, 'r1'));
  assert.equal(out.creditsSpent, 250);
  assert.equal(balanceOf(db), 50);
  assert.equal(liveRedemptions(db).length, 1);
});

test('two requests racing for more than the balance cannot both succeed', async () => {
  const db = richDb(250, [reward('r1', 250), reward('r2', 250)]);
  const results = await Promise.allSettled([redeem(redeemCtx(db, 'r1')), redeem(redeemCtx(db, 'r2'))]);

  assert.ok(balanceOf(db) >= 0, `balance went negative: ${balanceOf(db)}`);
  assert.ok(liveRedemptions(db).length <= 1, 'at most one redemption stands');
  assert.ok(results.filter((r) => r.status === 'fulfilled').length <= 1);
  for (const r of results.filter((x) => x.status === 'rejected')) {
    assert.ok(['insufficient_credits', 'daily_cap_reached'].includes(r.reason.code), r.reason.message);
  }
});

test('two requests racing past the daily cap cannot both succeed', async () => {
  const db = richDb(2000, [reward('r1', 250), reward('r2', 250)]);
  const cfg = { 'redeem.daily_credit_cap': 300 };
  const results = await Promise.allSettled([redeem(redeemCtx(db, 'r1', cfg)), redeem(redeemCtx(db, 'r2', cfg))]);

  const spent = liveRedemptions(db).reduce((s, r) => s + r.creditsSpent, 0);
  assert.ok(spent <= 300, `spent ${spent} against a cap of 300`);
  assert.ok(results.filter((r) => r.status === 'fulfilled').length <= 1);
  assert.ok(balanceOf(db) >= 1700, 'whatever was undone was handed back');
});

test('an overspent request is refunded exactly once and recorded as cancelled', async () => {
  const db = richDb(250, [reward('r1', 250), reward('r2', 250)]);
  await Promise.allSettled([redeem(redeemCtx(db, 'r1')), redeem(redeemCtx(db, 'r2'))]);
  const refunds = db.rows('credit_ledger').filter((r) => r.source === 'reversal');
  const cancelled = db.rows('redemptions').filter((r) => r.status === 'cancelled');
  assert.equal(refunds.length, cancelled.length);
  assert.equal(new Set(refunds.map((r) => r.idempotencyKey)).size, refunds.length);
});

test('a double tap on one reward is still a single redemption', async () => {
  const db = richDb(1000, [reward('r1', 250)]);
  const results = await Promise.allSettled([redeem(redeemCtx(db, 'r1')), redeem(redeemCtx(db, 'r1'))]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(liveRedemptions(db).length, 1);
  assert.equal(balanceOf(db), 750);
});

// ---------------------------------------------------------------------------
// M3: scheduled task authorisation
// ---------------------------------------------------------------------------

const savedEnv = {
  TASK_SECRET: process.env.TASK_SECRET,
  TASK_ALLOW_SCHEDULE_TRIGGER: process.env.TASK_ALLOW_SCHEDULE_TRIGGER,
};
const restoreEnv = () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};

test('the platform schedule is accepted only without a signed-in caller', () => {
  delete process.env.TASK_ALLOW_SCHEDULE_TRIGGER;
  const schedule = { 'x-appwrite-trigger': 'schedule' };
  assert.equal(authorizeTask({ headers: schedule }), true);
  assert.equal(authorizeTask({ headers: { ...schedule, 'x-appwrite-user-id': 'u1' } }), false);
  assert.equal(authorizeTask({ headers: { ...schedule, 'x-appwrite-user-jwt': 'jwt' } }), false);
  assert.equal(authorizeTask({ headers: { ...schedule, 'x-dhara-jwt': 'jwt' } }), false);
  restoreEnv();
});

test('the schedule header can be switched off, leaving only the secret', () => {
  process.env.TASK_ALLOW_SCHEDULE_TRIGGER = 'false';
  process.env.TASK_SECRET = 'a-long-shared-secret';
  assert.equal(authorizeTask({ headers: { 'x-appwrite-trigger': 'schedule' } }), false);
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'a-long-shared-secret' } }), true);
  restoreEnv();
});

test('a short or empty secret locks the secret door', () => {
  process.env.TASK_SECRET = 'short';
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'short' } }), false);
  process.env.TASK_SECRET = '';
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': '' } }), false);
  delete process.env.TASK_SECRET;
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'anything-at-all-here' } }), false);
  restoreEnv();
});

test('a member\'s session cannot reach the task routes', async () => {
  delete process.env.TASK_SECRET;
  const sent = [];
  const res = { json: (body, status = 200) => { sent.push({ body, status }); return body; } };
  await main({
    req: { path: '/tasks/sweep', headers: { 'x-appwrite-user-jwt': 'jwt' }, body: '' },
    res,
    log: () => {},
    error: () => {},
  });
  assert.equal(sent[0].status, 403);
  assert.equal(sent[0].body.error.code, 'forbidden');
  restoreEnv();
});

// ---------------------------------------------------------------------------
// L1: tokens
// ---------------------------------------------------------------------------

test('security-sensitive codes are not drawn from Math.random', () => {
  for (const file of ['transfer.js', 'profile.js', 'tree.js']) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.equal(source.includes('Math.random'), false, `${file} still uses Math.random`);
    assert.match(source, /randomInt/, `${file} should draw from crypto.randomInt`);
  }
});
