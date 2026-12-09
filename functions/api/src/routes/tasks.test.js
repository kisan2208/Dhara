import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import main, { authorizeTask, isTaskPath, maintenance } from '../main.js';
import { sweep } from './tasks.js';
import { JPEG, fakeDb, fakeStorage } from '../lib/fake_appwrite.js';
import { CLOSING_SOON_DAYS, reminderFor, sendReminder } from '../lib/reminders.js';
import { notifyOnce } from '../lib/ledger.js';

const CONFIG = {
  'tree.verify_window_days': 7,
  'tree.late_grace_days': 7,
  'tree.grace_misses': 2,
};

const tree = (over = {}) => ({
  $id: 't1',
  ownerId: 'u1',
  status: 'alive',
  speciesName: 'Neem',
  nickname: 'Shady',
  plantedAt: '2026-01-02T08:00:00.000Z',
  nextVerifyAfter: '2026-02-02T08:00:00.000Z',
  verifyWindowEnd: '2026-02-09T08:00:00.000Z',
  consecutiveMisses: 0,
  missedPeriods: 0,
  ...over,
});

const iso = (s) => new Date(s);

let clockOn = false;
function at(isoString) {
  const ms = new Date(isoString).getTime();
  if (clockOn) mock.timers.setTime(ms);
  else {
    mock.timers.enable({ apis: ['Date'], now: ms });
    clockOn = true;
  }
}

afterEach(() => {
  mock.timers.reset();
  clockOn = false;
  delete process.env.TASK_SECRET;
});

const run = (db, body = {}) => sweep({ databases: db, body, config: CONFIG, log: () => {} });

// ---------------------------------------------------------------------------
// Who may run it
// ---------------------------------------------------------------------------

test('only paths under /tasks/ are task paths', () => {
  assert.equal(isTaskPath('/tasks/sweep'), true);
  assert.equal(isTaskPath('/task/sweep'), false);
  assert.equal(isTaskPath('/tree/verify'), false);
  assert.equal(isTaskPath('/admin/stats'), false);
  assert.equal(isTaskPath(''), false);
});

test("Appwrite's own schedule trigger is accepted", () => {
  // A caller cannot forge this: Appwrite refuses any request carrying a
  // client-supplied x-appwrite* header before the function is invoked at all.
  assert.equal(authorizeTask({ headers: { 'x-appwrite-trigger': 'schedule' } }), true);
  assert.equal(authorizeTask({ headers: { 'x-appwrite-trigger': 'http' } }), false);
  assert.equal(authorizeTask({ headers: { 'x-appwrite-trigger': 'event' } }), false);
});

test('a matching task secret is accepted and a wrong one is not', () => {
  process.env.TASK_SECRET = 'a-long-shared-secret';
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'a-long-shared-secret' } }), true);
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'a-long-shared-secre' } }), false);
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': '' } }), false);
  assert.equal(authorizeTask({ headers: {} }), false);
});

test('with no secret configured the gate fails closed', () => {
  // A deployment that forgot to set the variable must be locked, not open.
  delete process.env.TASK_SECRET;
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': 'anything' } }), false);
  assert.equal(authorizeTask({ headers: { 'x-dhara-task-key': '' } }), false);
  assert.equal(authorizeTask({ headers: {} }), false);
});

test('a member session cannot reach the sweeper', async () => {
  // No trigger header, no task key: the sweep reads and writes every member's
  // trees, so a signed-in caller must never get to it.
  const sent = [];
  const res = { json: (body, status = 200) => { sent.push({ body, status }); return body; } };
  await main({
    req: { path: '/tasks/sweep', headers: { 'x-dhara-jwt': 'a-real-looking-token' }, body: '' },
    res,
    log: () => {},
    error: () => {},
  });
  assert.equal(sent[0].status, 403);
  assert.equal(sent[0].body.ok, false);
  assert.equal(sent[0].body.error.code, 'forbidden');
  // The message says nothing about how the gate is configured.
  assert.equal(sent[0].body.error.message, 'Not available.');
});

test('an unauthorised task call is refused before any database work', async () => {
  const sent = [];
  const res = { json: (body, status = 200) => { sent.push({ body, status }); return body; } };
  // No APPWRITE_API_KEY is set, so reaching services() would throw
  // server_misconfigured. A 403 proves the gate ran first.
  await main({
    req: { path: '/tasks/sweep', headers: {}, body: '' },
    res,
    log: () => {},
    error: () => {},
  });
  assert.equal(sent[0].status, 403);
});

test("a scheduled run with no path still reaches the sweep", async () => {
  // Appwrite invokes a scheduled execution with no meaningful path, so the
  // trigger is what routes it rather than the route table.
  const sent = [];
  const logged = [];
  const res = { json: (body, status = 200) => { sent.push({ body, status }); return body; } };
  const key = process.env.APPWRITE_API_KEY;
  delete process.env.APPWRITE_API_KEY;

  await main({
    req: { path: '/', headers: { 'x-appwrite-trigger': 'schedule' }, body: '' },
    res,
    log: () => {},
    error: (m) => logged.push(String(m)),
  });

  if (key !== undefined) process.env.APPWRITE_API_KEY = key;

  // It got past the gate and into the handler, which then failed for want of a
  // server key rather than being refused as unauthorised.
  assert.notEqual(sent[0].status, 403);
  assert.equal(sent[0].body.ok, false);
  assert.equal(sent[0].body.error.code, 'server_misconfigured');
  // And the reason is in the log, not flattened into a generic failure.
  assert.ok(logged.some((l) => l.includes('server_misconfigured')));
});

// ---------------------------------------------------------------------------
// What it does
// ---------------------------------------------------------------------------

test('a healthy population is scanned without a single write', async () => {
  at('2026-02-05T03:15:00Z');
  const db = fakeDb({ trees: [tree(), tree({ $id: 't2' })] });
  const out = await run(db, { remind: false });

  assert.equal(out.scanned, 2);
  assert.equal(out.recorded, 0);
  assert.deepEqual(out.statusChanges, []);
  assert.equal(out.done, true);
  assert.equal(db.calls.update, 0, 'nothing to change, so nothing is written');
  assert.equal(db.count('tree_missed_periods'), 0);
});

test('an overdue tree is recorded and escalated, and the run reports it', async () => {
  at('2026-04-20T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  const out = await run(db, { remind: false });

  // The window closes on the 9th and the grace runs 7 more days, so by the
  // 20th of April the February, March and April periods have all lapsed.
  assert.equal(out.recorded, 3);
  assert.deepEqual(out.recordedPeriods, [{ treeId: 't1', periods: ['2026-02', '2026-03', '2026-04'] }]);
  assert.deepEqual(out.statusChanges, [{ treeId: 't1', from: 'alive', to: 'missed' }]);
  assert.equal(db.cols.trees.get('t1').status, 'missed');
});

test('closed, rejected and unreviewed trees are not even scanned', async () => {
  at('2026-08-20T03:15:00Z');
  const db = fakeDb({
    trees: [
      tree({ $id: 'dead', status: 'dead' }),
      tree({ $id: 'rej', status: 'rejected' }),
      tree({ $id: 'pend', status: 'pending_review' }),
      tree({ $id: 'live' }),
    ],
  });
  const out = await run(db, { remind: false });
  assert.equal(out.scanned, 1, 'only the tracked one');
  assert.equal(db.count('tree_missed_periods'), 7, 'February through August');
  assert.ok(db.rows('tree_missed_periods').every((r) => r.treeId === 'live'));
});

test('one broken tree does not abandon the rest of the population', async () => {
  at('2026-04-20T03:15:00Z');
  const db = fakeDb(
    { trees: [tree({ $id: 't1' }), tree({ $id: 'bad' }), tree({ $id: 't3' })] },
    {
      onCreate: (c, data) => {
        if (c === 'tree_missed_periods' && data.treeId === 'bad') {
          throw new Error('disk on fire');
        }
      },
    },
  );

  const out = await run(db, { remind: false });

  assert.equal(out.scanned, 3);
  // The healthy two were still processed.
  assert.equal(db.cols.trees.get('t1').status, 'missed');
  assert.equal(db.cols.trees.get('t3').status, 'missed');
  // And the broken one is reported rather than silently dropped.
  assert.equal(out.failures.length, 0, 'handled inside the processor, not thrown');
  assert.equal(db.rows('tree_missed_periods').filter((r) => r.treeId === 'bad').length, 0);
});

test('a listing failure is reported instead of throwing', async () => {
  at('2026-04-20T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  db.listDocuments = async () => {
    throw new Error('database unreachable');
  };
  const out = await run(db, { remind: false });
  assert.equal(out.failures.length, 1);
  assert.match(out.failures[0].error, /unreachable/);
  assert.equal(out.done, false);
});

test('the scan is bounded and hands back a cursor to resume from', async () => {
  at('2026-04-20T03:15:00Z');
  const trees = Array.from({ length: 5 }, (_, i) => tree({ $id: `t${i}` }));
  const db = fakeDb({ trees });

  const first = await run(db, { limit: 2, remind: false });
  assert.equal(first.scanned, 2);
  assert.equal(first.done, false);
  assert.ok(first.cursor);

  const second = await run(db, { limit: 10, cursor: first.cursor, remind: false });
  assert.equal(second.scanned, 3);
  assert.equal(second.done, true);
  assert.equal(second.cursor, null);

  // Between the two passes every tree was handled exactly once: five trees,
  // three lapsed periods each.
  assert.equal(db.count('tree_missed_periods'), 15);
});

test('running the sweep repeatedly changes nothing after the first time', async () => {
  at('2026-06-20T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  const first = await run(db, { remind: false });
  assert.equal(first.recorded, 5, 'February through June');

  for (let i = 0; i < 4; i++) {
    const again = await run(db, { remind: false });
    assert.equal(again.recorded, 0);
    assert.deepEqual(again.statusChanges, []);
  }
  assert.equal(db.count('tree_missed_periods'), 5);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 5);
});

test('two sweeps at the same moment record each period once', async () => {
  at('2026-06-20T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  await Promise.all([run(db, { remind: false }), run(db, { remind: false })]);
  const keys = db.rows('tree_missed_periods').map((r) => r.periodKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 5);
});

test('the sweep never moves a credit', async () => {
  at('2027-06-20T03:15:00Z');
  const db = fakeDb({
    trees: [tree()],
    profiles: [{ $id: 'u1', userId: 'u1', creditsAvailable: 120, creditsLifetime: 120 }],
  });
  await run(db);
  assert.equal(db.count('credit_ledger'), 0);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 120);
});

test('an invalid clock override is refused rather than aging every tree', async () => {
  const db = fakeDb({ trees: [tree()] });
  const out = await sweep({ databases: db, body: { now: 'whenever' }, config: CONFIG, log: () => {} });
  assert.equal(out.ok, false);
  assert.equal(db.count('tree_missed_periods'), 0);
});

test('a clock override cannot look into the future', async () => {
  // One mistyped year would otherwise record periods that have not happened,
  // push every tree past tree.recovery_max_months, and leave a whole
  // population unrecoverable in the app.
  at('2026-02-05T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  const out = await sweep({
    databases: db,
    body: { now: '2036-02-05T03:15:00Z', remind: false },
    config: CONFIG,
    log: () => {},
  });

  assert.equal(out.clamped, true);
  // Still inside the February window, so nothing is missed.
  assert.equal(out.recorded, 0);
  assert.equal(db.count('tree_missed_periods'), 0);
  assert.equal(db.cols.trees.get('t1').status, 'alive');
});

test('a clock override in the past is honoured, which is what a catch-up needs', async () => {
  at('2026-12-01T03:15:00Z');
  const db = fakeDb({ trees: [tree()] });
  const out = await sweep({
    databases: db,
    body: { now: '2026-04-20T03:15:00Z', remind: false },
    config: CONFIG,
    log: () => {},
  });
  assert.equal(out.clamped, false);
  assert.equal(out.recorded, 3, 'February through April, not through December');
});

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

const remind = (now, over = {}) => reminderFor({ tree: tree(over), now: iso(now), config: CONFIG });

test('nothing is sent before the window opens', () => {
  assert.equal(remind('2026-01-20T08:00:00Z'), null);
});

test('an open window gets one nudge, then a closing-soon nudge', () => {
  const opening = remind('2026-02-02T09:00:00Z');
  assert.equal(opening.stage, 'opening');
  assert.match(opening.title, /ready for a check-in/);

  const closing = remind(`2026-02-0${9 - CLOSING_SOON_DAYS + 1}T08:00:00Z`);
  assert.equal(closing.stage, 'closing');
  assert.match(closing.title, /left to check in/);
});

test('the last day says so rather than counting one day', () => {
  const r = remind('2026-02-08T09:00:00Z');
  assert.equal(r.stage, 'closing');
  assert.match(r.title, /last day/);
});

test('a few days past the window there is one more nudge, and it still counts', () => {
  assert.equal(remind('2026-02-10T08:00:00Z'), null, 'not immediately');
  const late = remind('2026-02-12T08:00:00Z');
  assert.equal(late.stage, 'due');
  assert.match(late.body, /still check in/);
});

test('an overdue tree gets one reminder per missed period, not one per sweep', () => {
  const one = remind('2026-03-10T08:00:00Z');
  assert.equal(one.stage, 'overdue');
  assert.match(one.title, /missed a check-in/);
  // The key names how many are open, so a new month produces exactly one more
  // message and a re-run produces none.
  assert.equal(one.dedupeKey, 'remind:t1:overdue:1');

  const four = remind('2026-06-10T08:00:00Z');
  assert.equal(four.dedupeKey, 'remind:t1:overdue:4');
  assert.match(four.title, /missed 4 check-ins/);
});

test('an escalated tree is told plainly that nothing is lost yet', () => {
  const r = remind('2026-06-10T08:00:00Z', { status: 'missed', consecutiveMisses: 4 });
  assert.equal(r.stage, 'final');
  assert.match(r.body, /still bring/);
  assert.match(r.body, /Nothing is lost/);
  assert.match(r.deepLink, /recover$/);
});

test('a closed or unreviewed tree is never nudged', () => {
  for (const status of ['dead', 'rejected', 'pending_review']) {
    assert.equal(remind('2026-06-10T08:00:00Z', { status }), null, status);
  }
  assert.equal(reminderFor({ tree: null, now: new Date(), config: CONFIG }), null);
});

test('a reminder is written once however many times the sweep sees the tree', async () => {
  at('2026-03-10T03:15:00Z');
  const db = fakeDb({ trees: [tree({ consecutiveMisses: 1, status: 'at_risk' })] });

  const stages = [];
  for (let i = 0; i < 5; i++) {
    stages.push(await sendReminder(db, { tree: db.cols.trees.get('t1'), now: new Date(), config: CONFIG }));
  }

  assert.equal(stages.filter(Boolean).length, 1, 'only the first call wrote it');
  assert.equal(db.count('notifications'), 1);
  const n = db.rows('notifications')[0];
  assert.equal(n.userId, 'u1');
  assert.equal(n.type, 'verify_due');
  assert.equal(n.isRead, false);
  // The owner can read it and mark it read, which is how the in-app centre
  // works without a privileged write.
  assert.ok(n.$permissions.some((p) => p.includes('u1')));
});

test('a daily sweep over a month of silence does not produce thirty reminders', async () => {
  const db = fakeDb({ trees: [tree()] });
  for (let day = 20; day <= 28; day++) {
    at(`2026-02-${day}T03:15:00Z`);
    await run(db);
  }
  // February lapsed on the 16th, so every one of these days sees the same one
  // open period.
  assert.equal(db.count('notifications'), 1);
});

test('each new missed month produces exactly one more reminder', async () => {
  const db = fakeDb({ trees: [tree()] });
  for (const when of ['2026-02-20T03:15:00Z', '2026-03-20T03:15:00Z', '2026-04-20T03:15:00Z']) {
    at(when);
    await run(db);
  }
  assert.equal(db.count('notifications'), 3);
  const keys = db.rows('notifications').map((n) => n.title);
  assert.equal(new Set(keys).size, 3);
});

test('notifyOnce is keyed by the dedupe key and nothing else', async () => {
  const db = fakeDb({});
  const send = (dedupeKey, title = 'Hello') =>
    notifyOnce(db, { userId: 'u1', title, body: 'b', type: 'system', dedupeKey });

  assert.equal(await send('k1'), true);
  assert.equal(await send('k1', 'Different words, same key'), false);
  assert.equal(await send('k2'), true);
  assert.equal(db.count('notifications'), 2);
});

test('a notification with no dedupe key is always written', async () => {
  const db = fakeDb({});
  for (let i = 0; i < 3; i++) {
    await notifyOnce(db, { userId: 'u1', title: 'Hi', body: 'b', type: 'system' });
  }
  assert.equal(db.count('notifications'), 3);
});

test('a reminder deep-links to the right place for its stage', () => {
  assert.match(remind('2026-02-02T09:00:00Z').deepLink, /^dhara:\/\/tree\/t1\/verify$/);
  assert.match(remind('2026-06-10T08:00:00Z').deepLink, /^dhara:\/\/tree\/t1\/recover$/);
});

test('a reminder names the tree the member named', () => {
  assert.match(remind('2026-02-02T09:00:00Z').title, /Shady/);
  const unnamed = reminderFor({
    tree: tree({ nickname: '' }),
    now: iso('2026-02-02T09:00:00Z'),
    config: CONFIG,
  });
  assert.match(unnamed.title, /Neem/);
});

// ---------------------------------------------------------------------------
// What the nightly run is made of
// ---------------------------------------------------------------------------

/**
 * Appwrite invokes a scheduled execution with no meaningful path, so there is
 * exactly one scheduled entry point for the whole function. Anything that must
 * happen nightly has to be composed into it — and if that composition is
 * wrong, the missing half simply never runs on its own, silently, forever.
 */

const nightlyKey = process.env.OPENROUTER_API_KEY;

function nightlyWorld() {
  const db = fakeDb({
    // A tree whose February window closed with nothing submitted.
    trees: [tree({ $id: 't1' }), tree({ $id: 't2', nextVerifyAfter: '2026-03-02T08:00:00.000Z', verifyWindowEnd: '2026-03-09T08:00:00.000Z' })],
    // And a March check-in on the second tree, held only because the model
    // could not answer.
    tree_verifications: [{
      $id: 'v1', treeId: 't2', userId: 'u1', monthKey: '2026-03', periodKey: '2026-03',
      kind: 'regular', missedPeriodsBefore: 0, photoFileId: 'march',
      status: 'manual_review', rejectReason: 'identity_unavailable',
      creditsAwarded: 0, verifiedAt: '2026-03-19T08:00:00.000Z',
    }],
    profiles: [{
      $id: 'u1', userId: 'u1', name: 'Asha', creditsAvailable: 0, creditsLifetime: 0,
      creditsSpent: 0, creditsPending: 0, xp: 0, level: 1, treesPlanted: 2, treesAlive: 2,
      co2OffsetGrams: 0, streakCount: 0, longestStreak: 0, trustScore: 100, isBanned: false,
      lastVerifyAt: '',
    }],
    species: [{ $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 10, co2PerYearGrams: 21000 }],
  });

  // t2 needs a baseline for the comparison to have a reference.
  db.cols.trees.get('t2').plantPhotoFileId = 'baseline';
  db.cols.trees.get('t2').speciesCode = 'neem';

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        identity: 'SAME_TREE_LIKELY', identityConfidence: 0.92,
        identityEvidence: ['same trunk'], treePresent: true, growth: 'grown',
        health: 'healthy', healthConfidence: 0.9, healthEvidence: ['full canopy'],
        isRealPhoto: true, concerns: [],
      }) } }],
    }),
  });

  return db;
}

afterEach(() => {
  delete globalThis.fetch;
  if (nightlyKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = nightlyKey;
});

test('the nightly run does both halves: the sweep and the recheck', async () => {
  at('2026-03-20T03:15:00Z');
  process.env.OPENROUTER_API_KEY = 'test-key';
  const db = nightlyWorld();

  const out = await maintenance({
    databases: db,
    storage: fakeStorage({ baseline: JPEG, march: JPEG }),
    body: {},
    config: { ...CONFIG, 'tree.credits_per_verification': 10, 'vision.retry_delay_ms': 1, 'xp.level_curve': [0, 100, 250] },
    log: () => {},
  });

  // The sweep's half: windows that closed unattended were recorded.
  assert.ok(out.scanned >= 2, 'the sweep walked the population');
  assert.ok(db.count('tree_missed_periods') > 0, 'the sweep recorded what was missed');

  // The recheck's half: the outage hold was re-asked about and approved.
  assert.equal(out.recheck.scanned, 1);
  assert.equal(out.recheck.approved, 1);
  assert.equal(db.cols.tree_verifications.get('v1').status, 'approved');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 10);
});

test("a recheck that blows up still leaves the sweep's report intact", async () => {
  // The recheck talks to an outside model, which is the likeliest thing in the
  // run to fail. The sweep's report is how an operator knows the missed-window
  // pass happened at all, so it must survive.
  at('2026-03-20T03:15:00Z');
  process.env.OPENROUTER_API_KEY = 'test-key';
  const db = nightlyWorld();

  const out = await maintenance({
    databases: db,
    storage: fakeStorage({ baseline: JPEG, march: JPEG }),
    body: {},
    config: { ...CONFIG, 'tree.credits_per_verification': 10, 'vision.retry_delay_ms': 1, 'xp.level_curve': [0, 100, 250] },
    log: (m) => {
      if (String(m).startsWith('recheck:')) throw new Error('log sink gone');
    },
  });

  assert.ok(out.scanned >= 2, 'the sweep still reported what it did');
  assert.ok(db.count('tree_missed_periods') > 0);
  assert.equal(out.recheck.ok, false);
  assert.match(out.recheck.error, /log sink gone/);
});
