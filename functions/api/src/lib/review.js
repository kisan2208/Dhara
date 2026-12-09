import { COL, DB, Rejected, nowIso, num } from './context.js';
import { award, notify } from './ledger.js';
import { markPeriodsRecovered } from './missed.js';
import { computeStreak } from './streak.js';

/**
 * The one path by which a held tree check-in becomes an approved one.
 *
 * Extracted into a lib because there are now two callers that must behave
 * identically — an administrator pressing approve, and the scheduled recheck
 * approving a submission that was only ever held because the vision model was
 * unreachable. Two copies of this logic would be two sets of idempotency keys,
 * and the rule the whole credit system rests on is that one tree earns at most
 * once per month *however* its check-in came to be approved.
 *
 * Everything money-moving here is keyed, and every side effect rides on the
 * award's `applied` flag, so calling it twice for one row pays once.
 */

/** Fetch or raise a clean 404 the client can render. */
export async function getOr404(databases, col, id, what) {
  try {
    return await databases.getDocument(DB, col, id);
  } catch (e) {
    if (e.code === 404) throw new Rejected('not_found', `That ${what} no longer exists.`);
    throw e;
  }
}

/** Species row, or null. A missing species falls back to the global config. */
export async function loadSpecies(databases, code) {
  try {
    return await databases.getDocument(DB, COL.species, code);
  } catch {
    return null;
  }
}

export async function approveVerification({ databases, ver, config }) {
  const tree = await getOr404(databases, COL.trees, ver.treeId, 'tree');
  const profile = await getOr404(databases, COL.profiles, ver.userId, 'profile');
  const species = await loadSpecies(databases, tree.speciesCode);

  const perVerification = num(species?.creditsPerVerification, num(config['tree.credits_per_verification'], 10));
  const co2 = Math.round(num(species?.co2PerYearGrams, 18000) / 12);

  const result = await award(databases, {
    userId: ver.userId,
    delta: perVerification,
    source: 'tree_verify',
    refId: ver.$id,
    // Same key verify() uses, so one tree earns once per month however it got
    // approved.
    idempotencyKey: `tree_verify:${ver.treeId}:${ver.monthKey}`,
    note: `Check-in for ${tree.nickname || tree.speciesName} (approved)`,
    stats: { co2OffsetGrams: co2 },
    config,
  });

  await databases.updateDocument(DB, COL.treeVerifications, ver.$id, {
    status: 'approved',
    creditsAwarded: result.applied ? perVerification : ver.creditsAwarded ?? 0,
    rejectReason: '',
  });

  let streak = profile.streakCount ?? 0;
  let bonus = 0;
  let recoveredPeriods = [];

  if (result.applied) {
    // A held check-in never counted toward the tree's progress. It does now.
    const patch = {
      verificationCount: (tree.verificationCount ?? 0) + 1,
      creditsVested: (tree.creditsVested ?? 0) + perVerification,
      lastVerifiedAt: ver.verifiedAt ?? nowIso(),
      consecutiveMisses: 0,
      status: ['at_risk', 'missed'].includes(tree.status) ? 'alive' : tree.status,
      // This photo is now the newest evidence that passed review, so it
      // becomes the second reference the next comparison is made against.
      lastApprovedPhotoFileId: ver.photoFileId || tree.lastApprovedPhotoFileId || '',
      lastApprovedAt: ver.verifiedAt ?? nowIso(),
    };

    // The condition observed on the submission now stands as the tree's. An
    // approval is a person agreeing with what the photo showed.
    if (ver.healthStatus) {
      patch.healthStatus = ver.healthStatus;
      patch.healthConfidence = num(ver.healthConfidence, 0);
      patch.healthAssessedAt = ver.verifiedAt ?? nowIso();
      patch.healthSource = 'ai';
    }

    if (ver.kind === 'recovery') {
      patch.recoveryCount = (tree.recoveryCount ?? 0) + 1;
      patch.lastRecoveredAt = nowIso();
    }

    await databases.updateDocument(DB, COL.trees, tree.$id, patch);

    // Close the periods the tree was overdue for. The rows stay: that the tree
    // went unseen is part of its record. Nothing is backfilled and nothing is
    // paid for those months — only this one observation earns.
    if (ver.kind === 'recovery') {
      const closed = await markPeriodsRecovered(databases, {
        treeId: tree.$id,
        verificationId: ver.$id,
        // Bounded by when the member actually took the photo. An approval that
        // sat in the queue for over a month must not clear a period that
        // lapsed after the photo was taken: a photo from May says nothing
        // about June.
        upToPeriodKey: ver.periodKey || String(ver.monthKey ?? ''),
      });
      recoveredPeriods = closed.periodKeys;
    }

    // Streak is measured from when the check-in was made, not when it was
    // approved: a month-end submission approved a week later must not be read
    // as a skipped month.
    const when = new Date(ver.verifiedAt ?? Date.now());
    streak = computeStreak(profile.lastVerifyAt, profile.streakCount ?? 0, when);
    const lastIso =
      !profile.lastVerifyAt || new Date(profile.lastVerifyAt) < when
        ? when.toISOString()
        : profile.lastVerifyAt;

    await databases.updateDocument(DB, COL.profiles, ver.userId, {
      streakCount: streak,
      longestStreak: Math.max(streak, profile.longestStreak ?? 0),
      lastVerifyAt: lastIso,
    });

    if ([3, 6, 12].includes(streak)) {
      const b = await award(databases, {
        userId: ver.userId,
        delta: streak * 10,
        source: 'streak_bonus',
        refId: ver.$id,
        idempotencyKey: `streak:${ver.userId}:${streak}`,
        note: `${streak} month streak`,
        config,
      });
      if (b.applied) bonus = streak * 10;
    }
  }

  await notify(databases, {
    userId: ver.userId,
    title: result.applied ? `Check-in approved · +${perVerification + bonus} credits` : 'Check-in approved',
    body:
      ver.kind === 'recovery'
        ? `${tree.nickname || tree.speciesName || 'Your tree'} is back on track.`
        : `${tree.nickname || tree.speciesName || 'Your tree'} passed review.`,
    type: 'verify_result',
    refId: ver.treeId,
    deepLink: `dhara://tree/${ver.treeId}`,
  });

  return { credits: result.applied ? perVerification + bonus : 0, streak, recoveredPeriods };
}
