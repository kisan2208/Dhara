/**
 * How many consecutive months a member has checked in for.
 *
 * Counted in whole calendar months rather than elapsed days, because the
 * check-in window is monthly: two check-ins 20 days apart can be in adjacent
 * months or the same one, and only the calendar answers which.
 *
 * Lives in a lib rather than beside the route that first needed it because
 * three separate paths now have to agree on the answer — a member's own
 * check-in, an administrator approving a held one, and the scheduled recheck —
 * and a streak that moved depending on which of them ran would show members a
 * different number for the same history.
 *
 * @param lastVerifyAt ISO timestamp of the previous approved check-in, or
 *   empty for a member who has never had one.
 * @param current the streak standing before this check-in.
 * @param now when this check-in was *made*, which is not necessarily when it
 *   was approved. An approval that sat in the queue for five weeks must not be
 *   read as a skipped month.
 */
export function computeStreak(lastVerifyAt, current, now = new Date()) {
  if (!lastVerifyAt) return 1;
  const last = new Date(lastVerifyAt);
  const months =
    (now.getUTCFullYear() - last.getUTCFullYear()) * 12 +
    (now.getUTCMonth() - last.getUTCMonth());
  if (months <= 0) return Math.max(1, current);
  if (months === 1) return current + 1;
  return 1;
}
