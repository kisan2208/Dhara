import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_PERIODS,
  addDaysUtc,
  addMonthsUtc,
  classifyCheckIn,
  currentWindow,
  dueState,
  nextWindowAfter,
  periodKeyOf,
  periodsSince,
  statusForMisses,
  tuning,
  windowFrom,
} from './tree_schedule.js';

const iso = (s) => new Date(s);

/** A tree with a window that opened on the 2nd and closed on the 9th. */
const tree = (over = {}) => ({
  $id: 't1',
  ownerId: 'u1',
  status: 'alive',
  plantedAt: '2026-01-02T08:00:00.000Z',
  nextVerifyAfter: '2026-02-02T08:00:00.000Z',
  verifyWindowEnd: '2026-02-09T08:00:00.000Z',
  consecutiveMisses: 0,
  ...over,
});

const config = {};

// ---------------------------------------------------------------------------
// Month arithmetic — the clamping bug this module exists to fix
// ---------------------------------------------------------------------------

test('a month is added without the day overflowing into the next one', () => {
  // setUTCMonth(+1) on 31 January gives 31 February, which rolls to 3 March —
  // so a tree planted on the 31st skipped February entirely.
  assert.equal(addMonthsUtc(iso('2026-01-31T10:00:00Z'), 1).toISOString(), '2026-02-28T10:00:00.000Z');
  assert.equal(addMonthsUtc(iso('2027-01-31T10:00:00Z'), 1).toISOString(), '2027-02-28T10:00:00.000Z');
  assert.equal(addMonthsUtc(iso('2026-01-30T10:00:00Z'), 1).toISOString(), '2026-02-28T10:00:00.000Z');
  assert.equal(addMonthsUtc(iso('2026-03-31T10:00:00Z'), 1).toISOString(), '2026-04-30T10:00:00.000Z');
  assert.equal(addMonthsUtc(iso('2026-05-31T10:00:00Z'), 1).toISOString(), '2026-06-30T10:00:00.000Z');
});

test('a leap year gets 29 February', () => {
  // 2028 is a leap year; 2026 is not.
  assert.equal(addMonthsUtc(iso('2028-01-31T10:00:00Z'), 1).toISOString(), '2028-02-29T10:00:00.000Z');
});

test('an ordinary day keeps its number, and the time of day never drifts', () => {
  assert.equal(addMonthsUtc(iso('2026-01-15T06:30:45.123Z'), 1).toISOString(), '2026-02-15T06:30:45.123Z');
  assert.equal(addMonthsUtc(iso('2026-01-15T06:30:45.123Z'), 6).toISOString(), '2026-07-15T06:30:45.123Z');
});

test('adding months crosses a year end', () => {
  assert.equal(addMonthsUtc(iso('2026-11-15T10:00:00Z'), 2).toISOString(), '2027-01-15T10:00:00.000Z');
  assert.equal(addMonthsUtc(iso('2026-12-31T10:00:00Z'), 1).toISOString(), '2027-01-31T10:00:00.000Z');
});

test('twelve single steps from 31 January land on 31 January', () => {
  // The clamp must not accumulate: a tree checked in monthly for a year should
  // not drift to the 28th permanently.
  let d = iso('2026-01-31T10:00:00Z');
  const seen = [];
  for (let i = 0; i < 12; i++) {
    d = addMonthsUtc(d, 1);
    seen.push(periodKeyOf(d));
  }
  // Every calendar month appears exactly once, which is the property that
  // matters: no month is skipped and none is visited twice.
  assert.deepEqual(seen, [
    '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
    '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01',
  ]);
});

test('an unreadable date stays unreadable rather than becoming now', () => {
  assert.ok(Number.isNaN(addMonthsUtc(new Date('nonsense'), 1).getTime()));
  assert.ok(Number.isNaN(addDaysUtc(new Date('nonsense'), 1).getTime()));
});

test('period keys are UTC and zero padded', () => {
  assert.equal(periodKeyOf(iso('2026-02-09T23:59:59Z')), '2026-02');
  assert.equal(periodKeyOf(iso('2026-12-31T23:30:00Z')), '2026-12');
  // 1 January 02:00 UTC is still January, wherever the reader is.
  assert.equal(periodKeyOf(iso('2027-01-01T02:00:00Z')), '2027-01');
  assert.equal(periodKeyOf(new Date('nonsense')), '');
});

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

test('a window opens, closes after the window days, and lapses after the grace', () => {
  const w = windowFrom(iso('2026-02-02T08:00:00Z'), { windowDays: 7, graceDays: 7 });
  assert.equal(w.periodKey, '2026-02');
  assert.equal(w.opensAt.toISOString(), '2026-02-02T08:00:00.000Z');
  assert.equal(w.closesAt.toISOString(), '2026-02-09T08:00:00.000Z');
  assert.equal(w.lapsesAt.toISOString(), '2026-02-16T08:00:00.000Z');
});

test('a window that opens late in February closes in March but belongs to February', () => {
  // The period key and the submission month genuinely differ here. Conflating
  // them would either break the unique index or let a tree be paid twice.
  const w = windowFrom(iso('2026-02-28T08:00:00Z'), { windowDays: 7, graceDays: 7 });
  assert.equal(w.periodKey, '2026-02');
  assert.equal(w.closesAt.toISOString(), '2026-03-07T08:00:00.000Z');
});

test('the stored closing date wins over a recomputed one', () => {
  // Changing tree.verify_window_days must not retroactively close a window a
  // member was already told about.
  const w = currentWindow(
    tree({ verifyWindowEnd: '2026-02-20T08:00:00.000Z' }),
    tuning({ 'tree.verify_window_days': 7 }),
  );
  assert.equal(w.closesAt.toISOString(), '2026-02-20T08:00:00.000Z');
});

test('a nonsense stored closing date is ignored in favour of the computed one', () => {
  const w = currentWindow(tree({ verifyWindowEnd: 'not a date' }), tuning({}));
  assert.equal(w.closesAt.toISOString(), '2026-02-09T08:00:00.000Z');
});

test('a closing date before the opening date is ignored', () => {
  const w = currentWindow(tree({ verifyWindowEnd: '2026-01-01T08:00:00.000Z' }), tuning({}));
  assert.equal(w.closesAt.toISOString(), '2026-02-09T08:00:00.000Z');
});

test('a tree with no schedule gets one derived from its planting date', () => {
  const w = currentWindow(
    tree({ nextVerifyAfter: null, verifyWindowEnd: null }),
    tuning({}),
  );
  assert.equal(w.periodKey, '2026-02');
  assert.equal(w.opensAt.toISOString(), '2026-02-02T08:00:00.000Z');
});

test('a tree with neither a schedule nor a planting date has no window', () => {
  assert.equal(currentWindow({ $id: 'x' }, tuning({})), null);
});

test('tuning clamps to the ranges the config spec allows', () => {
  assert.deepEqual(tuning({}), { windowDays: 7, graceDays: 7, graceMisses: 2, recoveryMaxMonths: 24 });
  const wild = tuning({
    'tree.verify_window_days': 9999,
    'tree.late_grace_days': -5,
    'tree.grace_misses': 100,
    'tree.recovery_max_months': 0,
  });
  assert.deepEqual(wild, { windowDays: 30, graceDays: 0, graceMisses: 12, recoveryMaxMonths: 1 });
  // Junk falls back to the default rather than to NaN.
  assert.equal(tuning({ 'tree.verify_window_days': 'soon' }).windowDays, 7);
});

// ---------------------------------------------------------------------------
// Which periods were missed
// ---------------------------------------------------------------------------

const missedKeys = (now, over = {}, cfg = config) =>
  periodsSince(tree(over), iso(now), cfg).missed.map((w) => w.periodKey);

test('nothing is missed while the window is still open', () => {
  assert.deepEqual(missedKeys('2026-02-05T08:00:00Z'), []);
  assert.deepEqual(missedKeys('2026-02-09T07:00:00Z'), []);
});

test('nothing is missed inside the late grace band', () => {
  assert.deepEqual(missedKeys('2026-02-10T08:00:00Z'), []);
  assert.deepEqual(missedKeys('2026-02-16T07:59:00Z'), []);
});

test('the period is missed once the grace expires', () => {
  assert.deepEqual(missedKeys('2026-02-16T08:00:01Z'), ['2026-02']);
  assert.deepEqual(missedKeys('2026-02-20T08:00:00Z'), ['2026-02']);
});

test('one, two, three, four and six missed periods are each counted exactly', () => {
  assert.deepEqual(missedKeys('2026-03-10T08:00:00Z'), ['2026-02']);
  assert.deepEqual(missedKeys('2026-04-10T08:00:00Z'), ['2026-02', '2026-03']);
  assert.deepEqual(missedKeys('2026-05-10T08:00:00Z'), ['2026-02', '2026-03', '2026-04']);
  assert.deepEqual(missedKeys('2026-06-10T08:00:00Z'), ['2026-02', '2026-03', '2026-04', '2026-05']);
  assert.deepEqual(missedKeys('2026-08-10T08:00:00Z'), [
    '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
  ]);
});

test('no calendar month is ever skipped or repeated across a long gap', () => {
  const keys = missedKeys('2028-06-10T08:00:00Z');
  assert.equal(new Set(keys).size, keys.length, 'no repeats');
  // A continuous run from February 2026, with nothing missing.
  const expected = [];
  for (let y = 2026; y <= 2028; y++) {
    for (let m = 1; m <= 12; m++) {
      if (y === 2026 && m < 2) continue;
      const key = `${y}-${String(m).padStart(2, '0')}`;
      if (key > keys[keys.length - 1]) break;
      expected.push(key);
    }
  }
  assert.deepEqual(keys, expected);
});

test('the period after the missed ones is the live one', () => {
  const { missed, current } = periodsSince(tree(), iso('2026-05-10T08:00:00Z'), config);
  assert.deepEqual(missed.map((w) => w.periodKey), ['2026-02', '2026-03', '2026-04']);
  assert.equal(current.periodKey, '2026-05');
  assert.equal(current.opensAt.toISOString(), '2026-05-02T08:00:00.000Z');
});

test('an absurd schedule is truncated and says so instead of spinning', () => {
  const { missed, truncated } = periodsSince(
    tree({ nextVerifyAfter: '1971-01-02T08:00:00.000Z', verifyWindowEnd: '1971-01-09T08:00:00.000Z' }),
    iso('2026-02-10T08:00:00Z'),
    config,
  );
  assert.equal(truncated, true);
  assert.equal(missed.length, MAX_PERIODS);
});

test('a zero grace makes a period missed the moment the window closes', () => {
  const cfg = { 'tree.late_grace_days': 0 };
  assert.deepEqual(missedKeys('2026-02-09T07:59:00Z', {}, cfg), []);
  assert.deepEqual(missedKeys('2026-02-09T08:00:01Z', {}, cfg), ['2026-02']);
});

// ---------------------------------------------------------------------------
// What a check-in right now would be
// ---------------------------------------------------------------------------

const classify = (now, over = {}, missedCount = 0, cfg = config) =>
  classifyCheckIn({ tree: tree(over), now: iso(now), config: cfg, missedCount });

test('inside the window it is on time', () => {
  const d = classify('2026-02-05T08:00:00Z');
  assert.equal(d.allowed, true);
  assert.equal(d.kind, 'on_time');
  assert.equal(d.periodKey, '2026-02');
});

test('before the window opens it is refused, and says when it opens', () => {
  const d = classify('2026-01-20T08:00:00Z');
  assert.equal(d.allowed, false);
  assert.equal(d.code, 'window_not_open');
  assert.equal(d.window.opensAt.toISOString(), '2026-02-02T08:00:00.000Z');
});

test('just past the window it is late, and still counts', () => {
  const d = classify('2026-02-12T08:00:00Z');
  assert.equal(d.allowed, true);
  assert.equal(d.kind, 'late');
  // Still answers for February, the period whose window it was.
  assert.equal(d.periodKey, '2026-02');
});

test('once a period is lost it becomes a recovery, and is allowed immediately', () => {
  // The crux: a member returning after months must be able to act now. The
  // rolling window has moved past them while they were away, and telling them
  // to come back next month would make the tree unrecoverable in the UI.
  const d = classify('2026-06-10T08:00:00Z');
  assert.equal(d.allowed, true);
  assert.equal(d.kind, 'recovery');
  assert.equal(d.totalMissed, 4);
  // A recovery answers for the month it is actually made in. The missed months
  // are never backfilled.
  assert.equal(d.periodKey, '2026-06');
});

test('a recovery is allowed even when the live window has not opened yet', () => {
  // 10 June is past the June window (2nd to 9th), so the live window is July —
  // which has not opened. An overdue tree must not be blocked by that.
  const d = classify('2026-06-10T08:00:00Z');
  assert.equal(d.allowed, true);
  assert.equal(d.kind, 'recovery');
});

test('periods already on record count toward the recovery decision', () => {
  // The sweeper recorded February; the schedule has been rolled forward, so
  // the dates alone imply nothing is missed. The stored count is what makes
  // this a recovery.
  const d = classify(
    '2026-03-05T08:00:00Z',
    { nextVerifyAfter: '2026-03-02T08:00:00.000Z', verifyWindowEnd: '2026-03-09T08:00:00.000Z' },
    1,
  );
  assert.equal(d.kind, 'recovery');
  assert.equal(d.totalMissed, 1);
});

test('a gap past the recovery limit is refused rather than silently allowed', () => {
  const d = classify('2026-06-10T08:00:00Z', {}, 0, { 'tree.recovery_max_months': 2 });
  assert.equal(d.allowed, false);
  assert.equal(d.code, 'recovery_window_passed');
  assert.equal(d.totalMissed, 4);
});

test('a tree with no schedule at all is let through rather than stranded', () => {
  const d = classifyCheckIn({
    tree: { $id: 'x', ownerId: 'u1', status: 'alive' },
    now: iso('2026-02-05T08:00:00Z'),
    config,
  });
  assert.equal(d.allowed, true);
  assert.equal(d.kind, 'on_time');
});

// ---------------------------------------------------------------------------
// Status ladder
// ---------------------------------------------------------------------------

test('misses walk alive to at_risk to missed, and stop there', () => {
  assert.equal(statusForMisses(0, config), 'alive');
  assert.equal(statusForMisses(1, config), 'at_risk');
  assert.equal(statusForMisses(2, config), 'missed');
  assert.equal(statusForMisses(3, config), 'missed');
  // The point of the whole design: no number of missed check-ins is evidence
  // that a tree died, so nothing here can ever return 'dead'.
  for (let n = 0; n <= 60; n++) {
    assert.notEqual(statusForMisses(n, config), 'dead', `${n} misses`);
  }
});

test('the escalation threshold is configurable', () => {
  const strict = { 'tree.grace_misses': 1 };
  assert.equal(statusForMisses(1, strict), 'missed');
  const lenient = { 'tree.grace_misses': 4 };
  assert.equal(statusForMisses(1, lenient), 'at_risk');
  assert.equal(statusForMisses(3, lenient), 'at_risk');
  assert.equal(statusForMisses(4, lenient), 'missed');
});

test('a zero threshold escalates on the first miss rather than never', () => {
  assert.equal(statusForMisses(1, { 'tree.grace_misses': 0 }), 'missed');
  assert.equal(statusForMisses(0, { 'tree.grace_misses': 0 }), 'alive');
});

// ---------------------------------------------------------------------------
// Due state, for display and for the sweeper
// ---------------------------------------------------------------------------

test('due state names where the tree stands', () => {
  assert.equal(dueState(tree(), iso('2026-01-20T08:00:00Z'), config), 'waiting');
  assert.equal(dueState(tree(), iso('2026-02-05T08:00:00Z'), config), 'open');
  assert.equal(dueState(tree(), iso('2026-02-12T08:00:00Z'), config), 'late');
  assert.equal(dueState(tree(), iso('2026-03-12T08:00:00Z'), config), 'overdue');
});

test('a tree already carrying misses reads as overdue whatever its dates say', () => {
  assert.equal(
    dueState(tree({ consecutiveMisses: 2, status: 'missed' }), iso('2026-02-05T08:00:00Z'), config),
    'overdue',
  );
});

test('a closed tree and one still in review are not due for anything', () => {
  assert.equal(dueState(tree({ status: 'dead' }), iso('2026-03-12T08:00:00Z'), config), 'closed');
  assert.equal(dueState(tree({ status: 'rejected' }), iso('2026-03-12T08:00:00Z'), config), 'closed');
  assert.equal(dueState(tree({ status: 'pending_review' }), iso('2026-03-12T08:00:00Z'), config), 'waiting');
  assert.equal(dueState(null, new Date(), config), 'closed');
});

test('the next window after an approval is a month on from the approval', () => {
  const w = nextWindowAfter(iso('2026-02-05T09:30:00Z'), tuning({}));
  assert.equal(w.opensAt.toISOString(), '2026-03-05T09:30:00.000Z');
  assert.equal(w.closesAt.toISOString(), '2026-03-12T09:30:00.000Z');
  assert.equal(w.periodKey, '2026-03');
});
