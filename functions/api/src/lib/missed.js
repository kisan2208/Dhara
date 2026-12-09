import { Permission, Query, Role } from 'node-appwrite';
import { createHash } from 'node:crypto';

import { COL, DB, nowIso } from './context.js';
import { periodsSince, statusForMisses } from './tree_schedule.js';

/**
 * Recording the periods a tree's check-in window closed on without a check-in.
 *
 * The one rule everything here serves: a missed month is counted exactly once.
 * Not once per sweeper run, not once per overlapping execution, and not twice
 * because the process died halfway through writing.
 *
 * How that is achieved, and why it is not a field on the tree:
 *
 *   1. Each missed period becomes its own row in `tree_missed_periods`, with a
 *      document ID derived from (treeId, periodKey). A repeat is refused by the
 *      database with a 409 — the insert itself is the mutex, so two executions
 *      racing on the same tree cannot both count it. A unique index on
 *      (treeId, periodKey) backs the same guarantee for anything that writes a
 *      row by a different route.
 *
 *   2. The counters on the tree are then *derived* by counting rows, never
 *      incremented. `consecutiveMisses` is the number of unrecovered rows and
 *      `missedPeriods` is the total. Two concurrent passes therefore converge
 *      on the same answer instead of adding twice, and a pass that crashed
 *      before updating the tree leaves the next pass with everything it needs
 *      to finish the job.
 *
 * A single mutable `lastProcessedPeriodKey` could not do this. After a week of
 * downtime several periods need recording, and one field cannot express "three
 * of the five are done" — so a crash would either lose periods or recount them.
 *
 * The same code runs from two places. The daily schedule keeps statuses and
 * reminders current, and `/tree/verify` calls it before judging a submission,
 * so a member's standing is correct even if the schedule has never run at all.
 */

/**
 * The document ID for one tree's missed period.
 *
 * Deterministic so the insert is the idempotency check. Appwrite allows 36
 * characters of [a-zA-Z0-9._-] and forbids a leading special character, so a
 * 32-character hash with a letter in front fits with room to spare.
 */
export function missedPeriodId(treeId, periodKey) {
  const digest = createHash('sha256').update(`${treeId}:${periodKey}`).digest('hex');
  return `p${digest.slice(0, 32)}`;
}

/** Every missed period on record for a tree, oldest first. */
export async function listMissedPeriods(databases, treeId, { limit = 100 } = {}) {
  try {
    const res = await databases.listDocuments(DB, COL.treeMissedPeriods, [
      Query.equal('treeId', treeId),
      Query.limit(limit),
    ]);
    return [...res.documents].sort((a, b) =>
      String(a.periodKey).localeCompare(String(b.periodKey)),
    );
  } catch (e) {
    console.error('missed period lookup failed', treeId, e.message);
    return [];
  }
}

/** Trees whose status means the schedule no longer applies to them. */
const NOT_TRACKED = ['dead', 'rejected', 'pending_review'];

/**
 * Detects and records every period this tree has now missed.
 *
 * Safe to call repeatedly, concurrently, and after any length of outage. Makes
 * no credit movement of any kind: a missed period is the absence of an event,
 * and nothing about it can pay or claw back.
 *
 * @returns {Promise<{
 *   skipped: boolean, recorded: string[], alreadyRecorded: string[],
 *   consecutiveMisses: number, missedPeriods: number, status: string,
 *   window: object|null, truncated: boolean, changed: boolean,
 * }>}
 */
export async function processMissedPeriods(
  databases,
  { tree, now = new Date(), config = {}, log = () => {} },
) {
  const at = new Date(now);
  const unchanged = {
    skipped: true,
    recorded: [],
    alreadyRecorded: [],
    consecutiveMisses: tree?.consecutiveMisses ?? 0,
    missedPeriods: tree?.missedPeriods ?? 0,
    status: tree?.status ?? '',
    window: null,
    truncated: false,
    changed: false,
  };

  // A tree that is closed, or not yet accepted, owes no check-ins. Sweeping a
  // pending_review tree would punish a member for a queue they do not control.
  if (!tree || NOT_TRACKED.includes(tree.status)) return unchanged;

  const { missed, current, truncated } = periodsSince(tree, at, config);
  if (truncated) {
    log(
      `missed: ${tree.$id} schedule is further behind than one pass can walk; ` +
        'recording what was reached and leaving the rest for the next run',
    );
  }

  // Nothing newly missed and the stored window already matches: no write at
  // all. This is the common case on a daily sweep over a healthy population,
  // and keeping it free of writes is what lets the sweep stay cheap.
  if (missed.length === 0) {
    const existing = await listMissedPeriods(databases, tree.$id);
    const unrecovered = existing.filter((row) => row.recovered !== true).length;
    return {
      ...unchanged,
      skipped: false,
      // Nothing was attempted, so nothing was found already present. The
      // periods on record are reported through the counts below instead.
      alreadyRecorded: [],
      consecutiveMisses: unrecovered,
      missedPeriods: existing.length,
      status: tree.status,
      window: current,
      truncated,
    };
  }

  const recorded = [];
  const alreadyRecorded = [];
  // Where the loop gave up, if it did. Everything from here on is unfinished
  // work that the next run must still see.
  let stoppedAt = -1;

  for (const [index, window] of missed.entries()) {
    const id = missedPeriodId(tree.$id, window.periodKey);
    try {
      await databases.createDocument(
        DB,
        COL.treeMissedPeriods,
        id,
        {
          treeId: tree.$id,
          userId: tree.ownerId,
          periodKey: window.periodKey,
          windowOpenedAt: window.opensAt.toISOString(),
          windowClosedAt: window.closesAt.toISOString(),
          detectedAt: nowIso(),
          consecutiveIndex: (tree.consecutiveMisses ?? 0) + index + 1,
          recovered: false,
          treeStatusAfter: '',
        },
        // The owner can read their own history. Nobody can write it.
        [Permission.read(Role.user(tree.ownerId))],
      );
      recorded.push(window.periodKey);
    } catch (e) {
      if (e.code === 409) {
        // Already counted, by an earlier run or a concurrent one. This is the
        // expected path and must not touch any counter.
        alreadyRecorded.push(window.periodKey);
        continue;
      }
      // A period that could not be written stops the pass rather than being
      // skipped over, so the sequence stays intact and the next run resumes
      // from exactly here.
      log(`missed: ${tree.$id} ${window.periodKey} failed to record: ${e.message}`);
      stoppedAt = index;
      break;
    }
  }

  // Counters are read back from the rows rather than added up in memory, so a
  // concurrent pass that recorded some of the same periods cannot inflate them.
  const rows = await listMissedPeriods(databases, tree.$id);
  const consecutiveMisses = rows.filter((row) => row.recovered !== true).length;
  const missedPeriods = rows.length;
  const status = statusForMisses(consecutiveMisses, config);

  const patch = {
    consecutiveMisses,
    missedPeriods,
    lastMissedProcessedAt: nowIso(),
    lastMissedPeriodKey: rows.length ? rows[rows.length - 1].periodKey : '',
  };

  // Only ever walks alive -> at_risk -> missed. Nothing in this file writes
  // `dead`: a member being absent is not evidence that a tree died, and
  // closing one takes an audited admin decision on real evidence.
  if (status !== tree.status && !NOT_TRACKED.includes(tree.status)) {
    patch.status = status;
  }

  // Roll the stored window forward, so the app shows a real next date instead
  // of one that passed months ago.
  //
  // Only as far as the work that actually landed. If a period failed to record,
  // the schedule stays pointing at it: rolling past it would mean the next run
  // computes nothing missed for those months and they would vanish from the
  // record permanently, which is the one outcome this whole module exists to
  // prevent.
  const resumeFrom = stoppedAt >= 0 ? missed[stoppedAt] : current;
  if (resumeFrom) {
    patch.nextVerifyAfter = resumeFrom.opensAt.toISOString();
    patch.verifyWindowEnd = resumeFrom.closesAt.toISOString();
  }

  try {
    await databases.updateDocument(DB, COL.trees, tree.$id, patch);
  } catch (e) {
    // The rows are committed, which is what makes the count correct. A stale
    // tree row is repaired by the next run.
    log(`missed: ${tree.$id} counter update failed: ${e.message}`);
  }

  // Best effort, and last: the ladder a tree walked is useful in an audit but
  // not worth failing the pass for.
  for (const periodKey of recorded) {
    try {
      await databases.updateDocument(
        DB,
        COL.treeMissedPeriods,
        missedPeriodId(tree.$id, periodKey),
        { treeStatusAfter: patch.status ?? tree.status },
      );
    } catch {
      /* the count, not this label, is what matters */
    }
  }

  return {
    skipped: false,
    recorded,
    alreadyRecorded,
    consecutiveMisses,
    missedPeriods,
    status: patch.status ?? tree.status,
    window: resumeFrom,
    truncated,
    // True when the pass could not finish, so a caller can log it or retry
    // sooner than the next scheduled run.
    incomplete: stoppedAt >= 0,
    changed: recorded.length > 0 || patch.status !== undefined,
  };
}

/**
 * Closes the missed periods a recovery accounts for.
 *
 * The rows are never deleted. That a tree went four months unseen is part of
 * its history, and erasing it would make the timeline a lie — so each row is
 * stamped with when and by which observation it was closed, and
 * `consecutiveMisses` falls because no row is left open.
 *
 * [upToPeriodKey] bounds what an observation is allowed to account for: a photo
 * taken in May says nothing about June. Without it, an approval that sat in the
 * queue for over a month would clear a period that lapsed *after* the photo was
 * taken. Period keys are `YYYY-MM`, so a string comparison is chronological.
 * Omitting it closes everything, which is what an administrator forgiving a
 * tree's standing deliberately means.
 *
 * What this explicitly does not do: create check-ins for the months that were
 * missed. There is no observation for those months and never will be, so there
 * is nothing to record and nothing to pay.
 */
export async function markPeriodsRecovered(
  databases,
  { treeId, verificationId = '', upToPeriodKey = '', now = new Date(), log = () => {} },
) {
  const rows = await listMissedPeriods(databases, treeId);
  const open = rows.filter(
    (row) =>
      row.recovered !== true &&
      (!upToPeriodKey || String(row.periodKey) <= String(upToPeriodKey)),
  );
  const at = new Date(now).toISOString();

  for (const row of open) {
    try {
      await databases.updateDocument(DB, COL.treeMissedPeriods, row.$id, {
        recovered: true,
        recoveredAt: at,
        recoveryVerificationId: String(verificationId).slice(0, 64),
      });
    } catch (e) {
      log(`missed: could not close ${row.$id}: ${e.message}`);
    }
  }

  return { closed: open.length, periodKeys: open.map((row) => row.periodKey) };
}

/**
 * The missed-period summary the app and the admin panel both show.
 *
 * Derived from rows, so it agrees with the counters by construction.
 */
export function summariseMissed(rows = []) {
  const sorted = [...rows].sort((a, b) =>
    String(a.periodKey).localeCompare(String(b.periodKey)),
  );
  const open = sorted.filter((row) => row.recovered !== true);
  return {
    total: sorted.length,
    open: open.length,
    recovered: sorted.length - open.length,
    openPeriodKeys: open.map((row) => row.periodKey),
    firstMissedPeriodKey: sorted.length ? sorted[0].periodKey : '',
    lastMissedPeriodKey: sorted.length ? sorted[sorted.length - 1].periodKey : '',
  };
}
