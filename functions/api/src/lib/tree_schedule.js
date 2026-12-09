import { num } from './context.js';

/**
 * When a tree's check-in is due, and which calendar periods it missed.
 *
 * Every function here is pure and takes `now` explicitly, so each boundary —
 * the hour a window opens, the minute the late grace expires, a gap of six
 * months — is testable without waiting for a clock. The server clock is the
 * only authority: a client-supplied verification date is never read.
 *
 * Three vocabulary words, because conflating them is how retroactive credits
 * get paid:
 *
 *   period    The scheduled calendar month a check-in answers for, derived
 *             from the date its window *opened*. Used to decide what was
 *             missed, and keyed into tree_missed_periods.
 *   monthKey  The calendar month a submission actually landed in. Used for the
 *             credit idempotency key and the unique index on
 *             tree_verifications, so one tree earns at most once per calendar
 *             month however it got approved.
 *   window    [opensAt, closesAt] — when a check-in counts as on time.
 *
 * The two keys differ whenever a window straddles a month end: a window that
 * opens on 28 February closes on 7 March. Treating them as one value either
 * breaks the existing unique index or lets a tree be paid twice in a month.
 *
 * Everything is UTC. The app renders these in the member's local timezone;
 * storing or comparing them in local time would make the schedule drift with
 * travel and shift at every DST boundary.
 */

/**
 * Hard ceiling on how many periods are walked forward in one pass.
 *
 * A corrupt or absurd `nextVerifyAfter` (1970, or a year typo) would otherwise
 * spin for hundreds of thousands of iterations inside a request. Twenty years
 * of monthly periods is far past anything legitimate, and hitting the cap is
 * reported rather than hidden so it cannot look like a tree with no history.
 */
export const MAX_PERIODS = 240;

export const CHECK_IN_KINDS = ['on_time', 'late', 'recovery'];

/** Calendar month of a date, in UTC, as the `YYYY-MM` the schema stores. */
export function periodKeyOf(date) {
  const d = new Date(date);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Adds calendar months in UTC, clamping the day to the target month's length.
 *
 * `setUTCMonth(m + 1)` overflows instead of clamping: 31 January becomes 31
 * February, which JavaScript silently rolls to 3 March. A tree planted on the
 * 31st therefore had its first check-in scheduled in *March*, skipping
 * February altogether — and once windows are being counted as missed, that
 * overflow would manufacture a missed period out of arithmetic. Clamping to 28
 * or 29 February keeps every month in the sequence exactly once.
 */
export function addMonthsUtc(date, months) {
  const d = new Date(date);
  if (!Number.isFinite(d.getTime())) return new Date(NaN);

  const day = d.getUTCDate();
  const targetMonth = d.getUTCMonth() + months;

  // Day 1 first, so the shift itself cannot overflow, then clamp.
  const out = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      targetMonth,
      1,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
  // Day 0 of the following month is the last day of this one.
  const lastDay = new Date(
    Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0),
  ).getUTCDate();
  out.setUTCDate(Math.min(day, lastDay));
  return out;
}

export function addDaysUtc(date, days) {
  const out = new Date(date);
  if (!Number.isFinite(out.getTime())) return new Date(NaN);
  out.setUTCDate(out.getUTCDate() + days);
  return out;
}

/** The tuning this module reads, clamped to the ranges config_spec allows. */
export function tuning(config = {}) {
  const clampInt = (value, min, max, fallback) => {
    const n = Math.round(num(value, fallback));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  return {
    windowDays: clampInt(config['tree.verify_window_days'], 1, 30, 7),
    graceDays: clampInt(config['tree.late_grace_days'], 0, 60, 7),
    graceMisses: clampInt(config['tree.grace_misses'], 0, 12, 2),
    recoveryMaxMonths: clampInt(config['tree.recovery_max_months'], 1, 120, 24),
  };
}

/** One scheduled period: when it opens, when it closes, when being late stops counting. */
export function windowFrom(opensAt, { windowDays, graceDays }) {
  const opens = new Date(opensAt);
  const closesAt = addDaysUtc(opens, windowDays);
  return {
    periodKey: periodKeyOf(opens),
    opensAt: opens,
    closesAt,
    // Past this instant the period is a miss rather than a late arrival.
    lapsesAt: addDaysUtc(closesAt, graceDays),
  };
}

/** The window one calendar month on from [from]. Used after every approval. */
export function nextWindowAfter(from, options) {
  return windowFrom(addMonthsUtc(from, 1), options);
}

/**
 * The tree's current window, falling back to one derived from its planting
 * date when the row predates scheduling or was written without one.
 */
export function currentWindow(tree, options) {
  const scheduled = tree?.nextVerifyAfter ? new Date(tree.nextVerifyAfter) : null;
  if (scheduled && Number.isFinite(scheduled.getTime())) {
    const stored = tree.verifyWindowEnd ? new Date(tree.verifyWindowEnd) : null;
    const derived = windowFrom(scheduled, options);
    // The stored closing date wins when it is present and sane, so changing
    // tree.verify_window_days does not retroactively reopen or close a window
    // a member was already told about.
    if (stored && Number.isFinite(stored.getTime()) && stored > scheduled) {
      return {
        ...derived,
        closesAt: stored,
        lapsesAt: addDaysUtc(stored, options.graceDays),
      };
    }
    return derived;
  }

  const planted = tree?.plantedAt ? new Date(tree.plantedAt) : null;
  if (planted && Number.isFinite(planted.getTime())) {
    return windowFrom(addMonthsUtc(planted, 1), options);
  }
  return null;
}

/**
 * Walks the schedule forward from the tree's current window to [now].
 *
 * A period is missed only once its late grace has also expired, which is what
 * separates "a few days tardy" from "a month gone". Returns the missed periods
 * in order, oldest first, plus the period a check-in made right now would
 * answer for.
 *
 * Pure: it reports what the dates imply. Whether a submission actually landed
 * for one of these periods is a database question, answered by the caller —
 * [missedPeriods] in lib/missed.js filters this list against the rows that
 * exist before anything is counted or written.
 */
export function periodsSince(tree, now, config = {}) {
  const options = tuning(config);
  const at = new Date(now);
  const first = currentWindow(tree, options);

  if (!first) {
    return { missed: [], current: null, truncated: false, options };
  }

  const missed = [];
  let window = first;
  let truncated = false;

  for (let i = 0; i < MAX_PERIODS; i++) {
    // Still live, or still inside the grace band: nothing more is missed.
    if (at <= window.lapsesAt) {
      return { missed, current: window, truncated, options };
    }
    missed.push(window);
    window = nextWindowAfter(window.opensAt, options);
  }

  // Walked the cap without catching up. Report the truncation rather than
  // pretending the remaining periods never existed.
  truncated = true;
  return { missed, current: window, truncated, options };
}

/**
 * Decides what a check-in submitted right now would be.
 *
 * `missedCount` is the number of periods the caller has established really
 * were missed — rows in tree_missed_periods plus anything this pass just
 * detected — not simply what the dates allow.
 *
 * Returns `{ allowed, code, kind, periodKey, window, ... }`. The route turns a
 * refusal into a `Rejected`; keeping that mapping out of here is what lets the
 * whole decision table be asserted without constructing errors.
 */
export function classifyCheckIn({ tree, now, config = {}, missedCount = 0 }) {
  const at = new Date(now);
  const { missed, current, options, truncated } = periodsSince(tree, at, config);
  const totalMissed = missedCount + missed.length;

  // An overdue tree is always allowed to act, whatever its rolling window now
  // says. Without this a member returning after six months would be told to
  // come back next month: the window would have rolled past them while they
  // were away, and the one thing they need to be able to do is prove the tree
  // is still standing.
  if (totalMissed > 0) {
    if (totalMissed > options.recoveryMaxMonths) {
      return {
        allowed: false,
        code: 'recovery_window_passed',
        kind: 'recovery',
        periodKey: periodKeyOf(at),
        missedDetected: missed,
        totalMissed,
        window: current,
        truncated,
      };
    }
    return {
      allowed: true,
      kind: 'recovery',
      // A recovery answers for the month it is made in. The periods that were
      // missed stay missed: they are never backfilled, and never paid.
      periodKey: periodKeyOf(at),
      missedDetected: missed,
      totalMissed,
      window: current,
      truncated,
    };
  }

  if (!current) {
    // No schedule and no planting date to derive one from. Let it through as a
    // normal check-in: refusing would strand a row that is already damaged.
    return {
      allowed: true,
      kind: 'on_time',
      periodKey: periodKeyOf(at),
      missedDetected: [],
      totalMissed: 0,
      window: null,
      truncated,
    };
  }

  if (at < current.opensAt) {
    return {
      allowed: false,
      code: 'window_not_open',
      kind: 'on_time',
      periodKey: current.periodKey,
      missedDetected: [],
      totalMissed: 0,
      window: current,
      truncated,
    };
  }

  // Inside the window, or inside the grace band just after it. Both count and
  // both pay; `late` is recorded so the timeline can say which it was.
  return {
    allowed: true,
    kind: at <= current.closesAt ? 'on_time' : 'late',
    periodKey: current.periodKey,
    missedDetected: [],
    totalMissed: 0,
    window: current,
    truncated,
  };
}

/**
 * Where a tree stands right now, for display and for the sweeper's query.
 *
 * `waiting` the window has not opened; `open` it is open; `late` it closed but
 * the grace band has not expired; `overdue` at least one period is gone;
 * `closed` the tree is no longer tracked.
 */
export function dueState(tree, now, config = {}) {
  if (!tree) return 'closed';
  if (['dead', 'rejected'].includes(tree.status)) return 'closed';
  if (tree.status === 'pending_review') return 'waiting';

  const at = new Date(now);
  const { missed, current } = periodsSince(tree, at, config);
  if (missed.length > 0 || (tree.consecutiveMisses ?? 0) > 0) return 'overdue';
  if (!current) return 'open';
  if (at < current.opensAt) return 'waiting';
  if (at <= current.closesAt) return 'open';
  return 'late';
}

/**
 * The status a tree should hold after [misses] consecutive missed periods.
 *
 * Stops at `missed`. A member being absent is not evidence that a tree died,
 * so no number of misses writes `dead` — that takes an audited admin decision
 * on actual evidence. `tree.grace_misses` therefore sets when a tree is
 * escalated and surfaced for that decision, not when it is written off.
 */
export function statusForMisses(misses, config = {}) {
  const { graceMisses } = tuning(config);
  if (misses <= 0) return 'alive';
  // graceMisses of 0 means the first miss escalates immediately.
  return misses >= Math.max(1, graceMisses) ? 'missed' : 'at_risk';
}
