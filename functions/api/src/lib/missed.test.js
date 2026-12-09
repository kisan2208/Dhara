import test from 'node:test';
import assert from 'node:assert/strict';

import { fakeDb } from './fake_appwrite.js';
import {
  listMissedPeriods,
  markPeriodsRecovered,
  missedPeriodId,
  processMissedPeriods,
  summariseMissed,
} from './missed.js';

const iso = (s) => new Date(s);

const tree = (over = {}) => ({
  $id: 't1',
  ownerId: 'u1',
  status: 'alive',
  plantedAt: '2026-01-02T08:00:00.000Z',
  nextVerifyAfter: '2026-02-02T08:00:00.000Z',
  verifyWindowEnd: '2026-02-09T08:00:00.000Z',
  consecutiveMisses: 0,
  missedPeriods: 0,
  verificationCount: 1,
  ...over,
});

const seed = (over = {}) => ({ trees: [tree(over)] });
const config = {};

const run = (db, { at, over = {}, cfg = config } = {}) =>
  processMissedPeriods(db, {
    // Always read the live row, so a second pass sees what the first wrote.
    tree: db.cols.trees.get('t1') ?? tree(over),
    now: iso(at),
    config: cfg,
    log: () => {},
  });

const periods = (db) => db.rows('tree_missed_periods').map((r) => r.periodKey).sort();

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

test('a tree still inside its window records nothing and is left alone', async () => {
  const db = fakeDb(seed());
  const out = await run(db, { at: '2026-02-05T08:00:00Z' });

  assert.deepEqual(out.recorded, []);
  assert.equal(db.count('tree_missed_periods'), 0);
  assert.equal(db.cols.trees.get('t1').status, 'alive');
  assert.equal(out.consecutiveMisses, 0);
});

test('a tree inside the late grace band records nothing', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-02-12T08:00:00Z' });
  assert.equal(db.count('tree_missed_periods'), 0);
  assert.equal(db.cols.trees.get('t1').status, 'alive');
});

test('one missed period is recorded and the tree becomes at_risk', async () => {
  const db = fakeDb(seed());
  const out = await run(db, { at: '2026-03-10T08:00:00Z' });

  assert.deepEqual(out.recorded, ['2026-02']);
  assert.equal(out.consecutiveMisses, 1);
  assert.equal(out.missedPeriods, 1);

  const row = db.rows('tree_missed_periods')[0];
  assert.equal(row.treeId, 't1');
  assert.equal(row.userId, 'u1');
  assert.equal(row.periodKey, '2026-02');
  assert.equal(row.recovered, false);
  assert.equal(row.windowOpenedAt, '2026-02-02T08:00:00.000Z');
  assert.equal(row.windowClosedAt, '2026-02-09T08:00:00.000Z');
  // The owner can read their own history; nobody can write it.
  assert.ok(row.$permissions.some((p) => p.includes('u1')));

  const t = db.cols.trees.get('t1');
  assert.equal(t.status, 'at_risk');
  assert.equal(t.consecutiveMisses, 1);
  assert.equal(t.missedPeriods, 1);
  assert.equal(t.lastMissedPeriodKey, '2026-02');
  // The stored window is rolled forward so the app shows a live date.
  assert.equal(t.nextVerifyAfter, '2026-03-02T08:00:00.000Z');
});

test('two missed periods escalate the tree to missed', async () => {
  const db = fakeDb(seed());
  const out = await run(db, { at: '2026-04-10T08:00:00Z' });
  assert.deepEqual(out.recorded, ['2026-02', '2026-03']);
  assert.equal(db.cols.trees.get('t1').status, 'missed');
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 2);
});

test('four missed periods are each recorded exactly once in a single pass', async () => {
  const db = fakeDb(seed());
  const out = await run(db, { at: '2026-06-10T08:00:00Z' });

  assert.deepEqual(out.recorded, ['2026-02', '2026-03', '2026-04', '2026-05']);
  assert.deepEqual(periods(db), ['2026-02', '2026-03', '2026-04', '2026-05']);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 4);
  assert.equal(db.cols.trees.get('t1').status, 'missed');
  // Never dead. Absence is not evidence of death.
  assert.notEqual(db.cols.trees.get('t1').status, 'dead');
});

test('six missed periods are recorded, and the tree is still not dead', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-08-10T08:00:00Z' });
  assert.equal(db.count('tree_missed_periods'), 6);
  assert.equal(db.cols.trees.get('t1').status, 'missed');
});

test('a two-year absence is recorded without any month being skipped', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2028-02-10T08:00:00Z' });
  const keys = periods(db);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys[0], '2026-02');
  assert.equal(db.cols.trees.get('t1').status, 'missed');
});

// ---------------------------------------------------------------------------
// Exactly once: replay, concurrency, outage
// ---------------------------------------------------------------------------

test('the document id for a tree and period is stable and distinct', () => {
  assert.equal(missedPeriodId('t1', '2026-02'), missedPeriodId('t1', '2026-02'));
  assert.notEqual(missedPeriodId('t1', '2026-02'), missedPeriodId('t1', '2026-03'));
  assert.notEqual(missedPeriodId('t1', '2026-02'), missedPeriodId('t2', '2026-02'));
  // Appwrite allows 36 characters and forbids a leading special character.
  const id = missedPeriodId('t1', '2026-02');
  assert.ok(id.length <= 36, id);
  assert.match(id, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
});

test('running the sweep again records nothing new and changes no counter', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-06-10T08:00:00Z' });
  const after = { ...db.cols.trees.get('t1') };

  for (let i = 0; i < 5; i++) {
    const again = await run(db, { at: '2026-06-10T08:00:00Z' });
    assert.deepEqual(again.recorded, []);
    assert.equal(again.alreadyRecorded.length, 0);
  }

  assert.equal(db.count('tree_missed_periods'), 4);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, after.consecutiveMisses);
  assert.equal(db.cols.trees.get('t1').missedPeriods, after.missedPeriods);
});

test('two sweeps running at the same moment record each period once', async () => {
  const db = fakeDb(seed());
  const t = tree();
  const once = () =>
    processMissedPeriods(db, { tree: t, now: iso('2026-06-10T08:00:00Z'), config, log: () => {} });

  const [a, b] = await Promise.all([once(), once()]);

  assert.equal(db.count('tree_missed_periods'), 4);
  // Between them they recorded four, and the loser saw 409s.
  assert.equal(a.recorded.length + b.recorded.length, 4);
  assert.equal(a.alreadyRecorded.length + b.alreadyRecorded.length, 4);
  // Both derived the same counts, because counters are read back rather than
  // incremented.
  assert.equal(a.consecutiveMisses, 4);
  assert.equal(b.consecutiveMisses, 4);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 4);
});

test('ten simultaneous sweeps still record each period once', async () => {
  const db = fakeDb(seed());
  const t = tree();
  await Promise.all(
    Array.from({ length: 10 }, () =>
      processMissedPeriods(db, { tree: t, now: iso('2026-05-10T08:00:00Z'), config, log: () => {} }),
    ),
  );
  assert.deepEqual(periods(db), ['2026-02', '2026-03', '2026-04']);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 3);
});

test('a sweep that never ran catches up in one pass, same as running monthly', async () => {
  // Monthly runs...
  const monthly = fakeDb(seed());
  for (const at of [
    '2026-03-10T08:00:00Z', '2026-04-10T08:00:00Z', '2026-05-10T08:00:00Z',
    '2026-06-10T08:00:00Z', '2026-07-10T08:00:00Z',
  ]) {
    await run(monthly, { at });
  }

  // ...and one catch-up run after five months of downtime.
  const outage = fakeDb(seed());
  await run(outage, { at: '2026-07-10T08:00:00Z' });

  assert.deepEqual(periods(monthly), periods(outage));
  assert.equal(
    monthly.cols.trees.get('t1').consecutiveMisses,
    outage.cols.trees.get('t1').consecutiveMisses,
  );
  assert.equal(monthly.cols.trees.get('t1').status, outage.cols.trees.get('t1').status);
});

test('counters are derived from the rows, so wrong ones are corrected not compounded', async () => {
  // A crash could leave the tree saying 99 misses with two rows on record. The
  // rows are the truth.
  const db = fakeDb(seed({ consecutiveMisses: 99, missedPeriods: 99 }));
  await run(db, { at: '2026-04-10T08:00:00Z' });
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 2);
  assert.equal(db.cols.trees.get('t1').missedPeriods, 2);
});

test('a period that fails to write is left for the next run, and the run still finishes', async () => {
  let fail = true;
  const db = fakeDb(seed(), {
    onCreate: (c, data) => {
      if (fail && c === 'tree_missed_periods' && data.periodKey === '2026-03') {
        throw Object.assign(new Error('storage hiccup'), { code: 500 });
      }
    },
  });

  const first = await run(db, { at: '2026-06-10T08:00:00Z' });
  // Stopped at the failure rather than skipping over it, so the sequence stays
  // intact.
  assert.deepEqual(first.recorded, ['2026-02']);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 1);

  fail = false;
  const second = await run(db, { at: '2026-06-10T08:00:00Z' });
  assert.deepEqual(second.recorded, ['2026-03', '2026-04', '2026-05']);
  assert.deepEqual(periods(db), ['2026-02', '2026-03', '2026-04', '2026-05']);
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 4);
});

test('a failed tree update leaves the rows committed for the next run to finish', async () => {
  const db = fakeDb(seed(), {
    onUpdate: (c) => {
      if (c === 'trees') throw Object.assign(new Error('nope'), { code: 500 });
    },
  });
  const out = await run(db, { at: '2026-04-10T08:00:00Z' });

  // The rows are what make the count correct, and they landed.
  assert.equal(db.count('tree_missed_periods'), 2);
  assert.equal(out.consecutiveMisses, 2);
  // The tree row lags, which is the safe direction.
  assert.equal(db.cols.trees.get('t1').consecutiveMisses, 0);
});

// ---------------------------------------------------------------------------
// Trees the schedule does not apply to
// ---------------------------------------------------------------------------

test('a closed, rejected or unreviewed tree is skipped entirely', async () => {
  for (const status of ['dead', 'rejected', 'pending_review']) {
    const db = fakeDb(seed({ status }));
    const out = await run(db, { at: '2026-08-10T08:00:00Z' });
    assert.equal(out.skipped, true, status);
    assert.equal(db.count('tree_missed_periods'), 0, status);
    assert.equal(db.cols.trees.get('t1').status, status);
    // No write at all: a member is never penalised for a review queue they do
    // not control.
    assert.equal(db.calls.update, 0, status);
  }
});

test('a tree already at_risk escalates rather than starting over', async () => {
  const db = fakeDb(seed({ status: 'at_risk', consecutiveMisses: 1 }));
  // February is already on record from a previous run.
  await db.createDocument('dhara', 'tree_missed_periods', missedPeriodId('t1', '2026-02'), {
    treeId: 't1', userId: 'u1', periodKey: '2026-02', detectedAt: '2026-03-10T00:00:00.000Z', recovered: false,
  });

  const out = await run(db, { at: '2026-04-10T08:00:00Z' });
  assert.deepEqual(out.recorded, ['2026-03']);
  assert.equal(out.consecutiveMisses, 2);
  assert.equal(db.cols.trees.get('t1').status, 'missed');
});

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------

test('recovery closes the open periods, keeps them, and clears the count', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-06-10T08:00:00Z' });
  assert.equal(db.count('tree_missed_periods'), 4);

  const closed = await markPeriodsRecovered(db, {
    treeId: 't1',
    verificationId: 'v9',
    now: iso('2026-06-11T08:00:00Z'),
  });

  assert.equal(closed.closed, 4);
  assert.deepEqual(closed.periodKeys, ['2026-02', '2026-03', '2026-04', '2026-05']);
  // Nothing is deleted: that the tree went unseen is part of its record.
  assert.equal(db.count('tree_missed_periods'), 4);
  for (const row of db.rows('tree_missed_periods')) {
    assert.equal(row.recovered, true);
    assert.equal(row.recoveredAt, '2026-06-11T08:00:00.000Z');
    assert.equal(row.recoveryVerificationId, 'v9');
  }

  // With no open rows left, the derived count is zero.
  const after = await run(db, { at: '2026-06-11T08:00:00Z' });
  assert.equal(after.consecutiveMisses, 0);
  assert.equal(after.missedPeriods, 4, 'the lifetime total still remembers');
});

test('recovering twice closes nothing the second time', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-04-10T08:00:00Z' });
  const first = await markPeriodsRecovered(db, { treeId: 't1', verificationId: 'v1' });
  const second = await markPeriodsRecovered(db, { treeId: 't1', verificationId: 'v2' });
  assert.equal(first.closed, 2);
  assert.equal(second.closed, 0);
  // The first recovery keeps the credit for closing them.
  assert.ok(db.rows('tree_missed_periods').every((r) => r.recoveryVerificationId === 'v1'));
});

test('an observation only accounts for its own month and the ones before it', async () => {
  // A photo taken in April says nothing about May or June. An approval that sat
  // in the review queue for two months must not clear periods that lapsed
  // after the photo was taken.
  const db = fakeDb(seed());
  await run(db, { at: '2026-07-10T08:00:00Z' });
  assert.deepEqual(periods(db), ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);

  const closed = await markPeriodsRecovered(db, {
    treeId: 't1',
    verificationId: 'v-april',
    upToPeriodKey: '2026-04',
  });

  assert.deepEqual(closed.periodKeys, ['2026-02', '2026-03', '2026-04']);
  const open = db.rows('tree_missed_periods').filter((r) => r.recovered !== true);
  assert.deepEqual(open.map((r) => r.periodKey).sort(), ['2026-05', '2026-06']);

  // So the tree is still overdue, by the two months nobody has accounted for.
  const after = await run(db, { at: '2026-07-10T08:00:00Z' });
  assert.equal(after.consecutiveMisses, 2);
  assert.equal(after.missedPeriods, 5);
});

test('with no bound, everything open is closed, which is what forgiveness means', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-07-10T08:00:00Z' });
  const closed = await markPeriodsRecovered(db, { treeId: 't1' });
  assert.equal(closed.closed, 5);
  assert.equal((await run(db, { at: '2026-07-10T08:00:00Z' })).consecutiveMisses, 0);
});

test('a tree that lapses again after a recovery starts a fresh run', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-04-10T08:00:00Z' });
  await markPeriodsRecovered(db, { treeId: 't1', verificationId: 'v1' });
  // A recovery sets the next window a month out, as verify() does.
  await db.updateDocument('dhara', 'trees', 't1', {
    status: 'alive',
    consecutiveMisses: 0,
    nextVerifyAfter: '2026-05-10T08:00:00.000Z',
    verifyWindowEnd: '2026-05-17T08:00:00.000Z',
  });

  const out = await run(db, { at: '2026-06-20T08:00:00Z' });
  assert.deepEqual(out.recorded, ['2026-05']);
  assert.equal(out.consecutiveMisses, 1, 'only the new one is open');
  assert.equal(out.missedPeriods, 3, 'the total counts all of them');
  assert.equal(db.cols.trees.get('t1').status, 'at_risk');
});

test('missed periods are listed oldest first', async () => {
  const db = fakeDb(seed());
  await run(db, { at: '2026-06-10T08:00:00Z' });
  const rows = await listMissedPeriods(db, 't1');
  assert.deepEqual(rows.map((r) => r.periodKey), ['2026-02', '2026-03', '2026-04', '2026-05']);
});

test('a lookup failure degrades to an empty list rather than throwing', async () => {
  const broken = {
    listDocuments: async () => {
      throw new Error('down');
    },
  };
  assert.deepEqual(await listMissedPeriods(broken, 't1'), []);
});

test('the summary agrees with the rows', () => {
  const rows = [
    { periodKey: '2026-03', recovered: true },
    { periodKey: '2026-02', recovered: true },
    { periodKey: '2026-05', recovered: false },
    { periodKey: '2026-04', recovered: false },
  ];
  assert.deepEqual(summariseMissed(rows), {
    total: 4,
    open: 2,
    recovered: 2,
    openPeriodKeys: ['2026-04', '2026-05'],
    firstMissedPeriodKey: '2026-02',
    lastMissedPeriodKey: '2026-05',
  });
  assert.deepEqual(summariseMissed([]), {
    total: 0, open: 0, recovered: 0, openPeriodKeys: [], firstMissedPeriodKey: '', lastMissedPeriodKey: '',
  });
});

// ---------------------------------------------------------------------------
// The thing that must never happen
// ---------------------------------------------------------------------------

test('processing a missed period moves no credits and writes no ledger row', async () => {
  const db = fakeDb({
    ...seed(),
    profiles: [{ $id: 'u1', userId: 'u1', creditsAvailable: 50, creditsLifetime: 50 }],
  });
  await run(db, { at: '2026-08-10T08:00:00Z' });

  assert.equal(db.count('credit_ledger'), 0);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 50);
  assert.equal(db.cols.profiles.get('u1').creditsLifetime, 50);
});

test('no number of missed periods ever writes the dead status', async () => {
  for (const at of ['2026-03-10T08:00:00Z', '2026-06-10T08:00:00Z', '2027-06-10T08:00:00Z', '2030-01-10T08:00:00Z']) {
    const db = fakeDb(seed());
    await run(db, { at });
    assert.notEqual(db.cols.trees.get('t1').status, 'dead', at);
  }
});
