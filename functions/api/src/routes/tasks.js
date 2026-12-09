import { Query } from 'node-appwrite';

import { COL, DB, clamp, num, nowIso } from '../lib/context.js';
import { processMissedPeriods } from '../lib/missed.js';
import { sendReminder } from '../lib/reminders.js';

/**
 * Scheduled maintenance: find the check-in windows that closed unattended,
 * record what was missed, and nudge the people whose trees need them.
 *
 * Runs from Appwrite's own function schedule (a CRON expression on the `api`
 * function). It is never reachable without credentials — see `authorizeTask` in
 * main.js — because it reads and writes every member's trees.
 *
 * Three properties make it safe to run unattended:
 *
 *   Safe to rerun. All the state it writes is derived from the rows in
 *   tree_missed_periods, whose IDs are deterministic. Running it ten times in
 *   an hour produces exactly what running it once produces.
 *
 *   Safe to run late. It walks each tree's schedule forward from wherever it
 *   actually is, so a week of downtime is caught up in one pass with each
 *   missed period recorded once. Nothing depends on the previous run having
 *   happened on time, or at all.
 *
 *   Safe to run twice at once. Two overlapping executions race on the same
 *   document inserts; the database refuses the loser with a 409 and both
 *   converge on the same counts.
 *
 * It moves no credits. A missed period is the absence of an event, so there is
 * nothing to pay and nothing to claw back — which also means a bug here can
 * never cost anyone credits they earned.
 */

/** Statuses the schedule still applies to. */
const TRACKED = ['alive', 'at_risk', 'missed'];

/**
 * Trees examined in one pass.
 *
 * Bounded because an Appwrite function has a wall-clock limit, and a run that
 * is killed halfway is worse than one that stops cleanly and reports a cursor
 * to resume from.
 */
const DEFAULT_LIMIT = 500;
const PAGE = 100;

export async function sweep({ databases, body = {}, config, log = () => {} }) {
  const limit = Math.round(clamp(num(body.limit, DEFAULT_LIMIT), 1, 5000));
  const requested = body.now ? new Date(body.now) : new Date();
  const remind = body.remind !== false;

  if (!Number.isFinite(requested.getTime())) {
    return { ok: false, error: 'invalid now' };
  }

  // `now` is an override for a deliberate catch-up after an outage, and for
  // tests. It is only reachable behind the task secret or the admin gate, never
  // from a member's session.
  //
  // Clamped so it can never look into the future. Sweeping with a date months
  // ahead would record missed periods that have not happened, push every tree
  // past `tree.recovery_max_months`, and leave a whole population unrecoverable
  // in the app — from one mistyped date. There is no legitimate reason to
  // process a period that has not closed yet.
  const realNow = new Date();
  const now = requested > realNow ? realNow : requested;
  const clamped = now !== requested;
  if (clamped) {
    log(`sweep: "${body.now}" is in the future; using ${now.toISOString()} instead`);
  }

  const result = {
    startedAt: nowIso(),
    scanned: 0,
    recorded: 0,
    recordedPeriods: [],
    statusChanges: [],
    reminders: {},
    failures: [],
    truncated: [],
    clamped,
    cursor: null,
    done: false,
  };

  let cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : null;

  while (result.scanned < limit) {
    // How many this page may return: whichever is smaller, Appwrite's page
    // size or what is left of the budget.
    const want = Math.min(PAGE, limit - result.scanned);
    const queries = [
      Query.equal('status', TRACKED),
      Query.orderAsc('$id'),
      Query.limit(want),
    ];
    if (cursor) queries.push(Query.cursorAfter(cursor));

    let page;
    try {
      page = await databases.listDocuments(DB, COL.trees, queries);
    } catch (e) {
      log(`sweep: tree listing failed: ${e.message}`);
      result.failures.push({ treeId: '', error: e.message });
      break;
    }

    if (!page.documents.length) {
      result.done = true;
      break;
    }

    for (const tree of page.documents) {
      result.scanned++;
      cursor = tree.$id;

      // One tree's failure must not abandon the rest of the population. The
      // deterministic IDs mean the next run simply picks it up again.
      try {
        const swept = await processMissedPeriods(databases, { tree, now, config, log });

        if (swept.recorded.length) {
          result.recorded += swept.recorded.length;
          result.recordedPeriods.push({ treeId: tree.$id, periods: swept.recorded });
        }
        if (swept.status && swept.status !== tree.status) {
          result.statusChanges.push({
            treeId: tree.$id,
            from: tree.status,
            to: swept.status,
          });
        }
        if (swept.truncated) result.truncated.push(tree.$id);

        if (remind) {
          // The row in hand is pre-sweep. The reminder is given the dates and
          // counts the sweep just established, not the stale ones: otherwise it
          // re-detects the period that was recorded a moment ago, counts it
          // twice, and the changed count produces a second reminder for the
          // same miss on the following night.
          const refreshed = {
            ...tree,
            status: swept.status || tree.status,
            consecutiveMisses: swept.consecutiveMisses,
            ...(swept.window
              ? {
                  nextVerifyAfter: swept.window.opensAt.toISOString(),
                  verifyWindowEnd: swept.window.closesAt.toISOString(),
                }
              : {}),
          };
          const stage = await sendReminder(databases, { tree: refreshed, now, config });
          if (stage) result.reminders[stage] = (result.reminders[stage] ?? 0) + 1;
        }
      } catch (e) {
        log(`sweep: ${tree.$id} failed: ${e.message}`);
        result.failures.push({ treeId: tree.$id, error: String(e.message).slice(0, 200) });
      }
    }

    // Short of what was asked for means the collection is exhausted. Compared
    // against `want` rather than PAGE: a page cut short by the caller's own
    // limit is not the end of the data, and treating it as such would report
    // the run complete and throw away the cursor needed to resume it.
    if (page.documents.length < want) {
      result.done = true;
      break;
    }
  }

  result.cursor = result.done ? null : cursor;
  result.finishedAt = nowIso();

  log(
    `sweep: scanned ${result.scanned}, recorded ${result.recorded} missed periods, ` +
      `${result.statusChanges.length} status changes, ${result.failures.length} failures`,
  );

  return result;
}

export const TASK_ROUTES = {
  '/tasks/sweep': sweep,
};
