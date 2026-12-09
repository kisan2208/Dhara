import { notifyOnce } from './ledger.js';
import { periodKeyOf, periodsSince } from './tree_schedule.js';

/**
 * When to nudge a member about a check-in, and how not to nag.
 *
 * The sweeper runs daily and looks at every tree each time, so the schedule has
 * to be expressed as "which single reminder is due for this tree today" rather
 * than "send a reminder". Each one carries a dedupe key naming the tree, the
 * period and the stage, and [notifyOnce] turns that into a document ID — so a
 * reminder is written once however many times the sweep sees the same tree in
 * the same state.
 *
 * The overdue reminders deliberately space out: daily for a tree that has just
 * lapsed is a reason to turn notifications off, and someone four months absent
 * is not going to be moved by the hundred and twentieth message. One per missed
 * period, plus a final one, then silence.
 *
 * In-app only. These rows are what the notification centre reads; there is no
 * push delivery configured in this project (no Firebase dependency, no
 * google-services.json, and nothing writes `profiles.fcmToken`), so nothing
 * here claims to reach a locked phone.
 */

/** Days before the window closes that the "closing soon" nudge goes out. */
export const CLOSING_SOON_DAYS = 3;

/** Days after a window closes that the "you can still check in" nudge goes out. */
export const JUST_LAPSED_DAYS = 3;

/**
 * Decides the one reminder due for a tree right now, or null.
 *
 * Pure, so the whole calendar is testable against a fixed clock. The stages, in
 * the order they can occur:
 *
 *   opening     the window has just opened
 *   closing     CLOSING_SOON_DAYS or fewer left before it closes
 *   due         the window closed but the late grace has not expired
 *   overdue     a period has been missed; one reminder per period
 *   final       the tree has reached the escalation threshold
 */
export function reminderFor({ tree, now, config = {} }) {
  if (!tree) return null;
  if (['dead', 'rejected', 'pending_review'].includes(tree.status)) return null;

  const at = new Date(now);
  const { missed, current } = periodsSince(tree, at, config);
  const name = tree.nickname || tree.speciesName || 'your tree';
  const openMisses = (tree.consecutiveMisses ?? 0) + missed.length;

  if (openMisses > 0) {
    // One per missed period, keyed by how many are open, so each new month
    // produces exactly one more message and a re-run produces none.
    const stage = tree.status === 'missed' ? 'final' : 'overdue';
    return {
      stage,
      dedupeKey: `remind:${tree.$id}:overdue:${openMisses}`,
      type: 'verify_due',
      title:
        openMisses === 1
          ? `${name} missed a check-in`
          : `${name} has missed ${openMisses} check-ins`,
      body:
        stage === 'final'
          ? `You can still bring ${name} back. Take a fresh photo at the tree and we will review it. Nothing is lost until we have confirmed it.`
          : `Take a fresh photo at the tree to pick up where you left off. The months you missed do not earn credits, but future check-ins will.`,
      deepLink: `dhara://tree/${tree.$id}/recover`,
    };
  }

  if (!current) return null;

  const dayMs = 86400000;

  if (at >= current.opensAt && at <= current.closesAt) {
    const daysLeft = Math.ceil((current.closesAt.getTime() - at.getTime()) / dayMs);

    if (daysLeft <= CLOSING_SOON_DAYS) {
      return {
        stage: 'closing',
        dedupeKey: `remind:${tree.$id}:${current.periodKey}:closing`,
        type: 'verify_due',
        title: `${name}: ${daysLeft === 1 ? 'last day' : `${daysLeft} days left`} to check in`,
        body: `Stand within sight of ${name} and take a photo to keep its credits coming.`,
        deepLink: `dhara://tree/${tree.$id}/verify`,
      };
    }

    return {
      stage: 'opening',
      dedupeKey: `remind:${tree.$id}:${current.periodKey}:opening`,
      type: 'verify_due',
      title: `${name} is ready for a check-in`,
      body: `Your window is open until ${current.closesAt.toDateString()}. A fresh photo at the tree is all it takes.`,
      deepLink: `dhara://tree/${tree.$id}/verify`,
    };
  }

  // Closed, but inside the grace band: still worth a nudge, and still counts.
  if (at > current.closesAt && at <= current.lapsesAt) {
    const daysOver = Math.floor((at.getTime() - current.closesAt.getTime()) / dayMs);
    if (daysOver >= JUST_LAPSED_DAYS) {
      return {
        stage: 'due',
        dedupeKey: `remind:${tree.$id}:${current.periodKey}:late`,
        type: 'verify_due',
        title: `${name}: your check-in window has closed`,
        body: `You can still check in for a few more days and it will count in full.`,
        deepLink: `dhara://tree/${tree.$id}/verify`,
      };
    }
  }

  return null;
}

/** Sends the due reminder, if any. Returns the stage sent, or ''. */
export async function sendReminder(databases, { tree, now, config = {} }) {
  const reminder = reminderFor({ tree, now, config });
  if (!reminder) return '';

  const written = await notifyOnce(databases, {
    userId: tree.ownerId,
    title: reminder.title,
    body: reminder.body,
    type: reminder.type,
    refId: tree.$id,
    deepLink: reminder.deepLink,
    dedupeKey: reminder.dedupeKey,
  });

  return written ? reminder.stage : '';
}

/**
 * Tells a member the outcome of a review, once.
 *
 * Deduped on the submission rather than the moment, so an admin double-clicking
 * approve cannot produce two "your check-in was approved" messages.
 */
export async function notifyOutcome(
  databases,
  { userId, treeId, verificationId, outcome, title, body },
) {
  return notifyOnce(databases, {
    userId,
    title,
    body,
    type: 'verify_result',
    refId: treeId,
    deepLink: `dhara://tree/${treeId}`,
    dedupeKey: `outcome:${verificationId || treeId}:${outcome}:${periodKeyOf(new Date())}`,
  });
}
