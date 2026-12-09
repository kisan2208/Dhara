import { Query } from 'node-appwrite';
import { COL, DB, Rejected, nowIso, num, str } from '../lib/context.js';
import { ADMIN_LABEL, logAction } from '../lib/admin.js';
import { award, bumpStats, notify, refund } from '../lib/ledger.js';
import { CONFIG_SPEC, publicSpec, validateConfigValue } from '../lib/config_spec.js';
import { computeStreak } from './tree.js';
import { HEALTH_STATUSES, exactHealth } from '../lib/health.js';
import { listMissedPeriods, markPeriodsRecovered } from '../lib/missed.js';
import { sweep } from './tasks.js';

/**
 * Admin write side. Every handler here runs behind the /admin/ gate in main.js
 * and records an `admin_actions` row once the change has landed.
 *
 * Two rules keep credits safe:
 *
 *  1. Money moves through the same idempotency keys the normal paths use
 *     (`tree_plant:<id>`, `tree_verify:<treeId>:<month>`), so an approval can
 *     never pay twice, even if the button is double-clicked or the admin and
 *     the user's own retry race.
 *  2. Side effects (counters, streaks) ride on the award's `applied` flag. Only
 *     the call that actually paid applies them. If a later step fails the
 *     counters lag, which is the safe direction — a user is never credited
 *     twice for one decision.
 */

async function getOr404(databases, col, id, what) {
  try {
    return await databases.getDocument(DB, col, id);
  } catch (e) {
    if (e.code === 404) throw new Rejected('not_found', `That ${what} no longer exists.`);
    throw e;
  }
}

function requireReason(body, min = 3) {
  const reason = str(body.reason, 200);
  if (reason.length < min) {
    throw new Rejected('reason_required', 'Give the person a short reason they can read.');
  }
  return reason;
}

async function loadSpecies(databases, code) {
  try {
    return await databases.getDocument(DB, COL.species, code);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------

async function approveTree({ databases, admin, tree, config }) {
  // Which workflow this tree came through decides what approving it pays.
  //
  // Without this, approving a held existing-tree registration paid the
  // *planting* credit — the one thing the reward rules forbid outright. A tree
  // that was already standing earns nothing for being registered; its reward is
  // the monthly monitoring credit, on the same terms a planted tree earns it.
  //
  // Old rows have no `origin` attribute and read as 'planted', which is correct:
  // the programme was planting-only until existing-tree registration shipped.
  const existing = tree.origin === 'existing';
  const credits = existing
    ? Math.max(0, Math.round(num(config['tree.register_credits'], 0)))
    : num(config['tree.plant_credits'], 5);
  let paid = 0;

  if (credits > 0) {
    const result = await award(databases, {
      userId: tree.ownerId,
      delta: credits,
      source: 'tree_plant',
      refId: tree.$id,
      // The key the member's own path would have used for this workflow, so if
      // it was somehow paid already this is a no-op rather than a second
      // payout. The two keys are distinct, so a registration can never collide
      // with a planting award.
      idempotencyKey: existing ? `tree_register:${tree.$id}` : `tree_plant:${tree.$id}`,
      note: existing
        ? `Registered an existing ${tree.speciesName || 'tree'} (approved)`
        : `Planted ${tree.speciesName || 'a tree'} (approved)`,
      // treesPlanted was counted when a planted tree was submitted, and is
      // never counted for a registration. Only the alive count is new here.
      stats: { treesAlive: 1 },
      config,
    });
    if (result.applied) paid = credits;
  } else {
    // Nothing to pay, but the tree still starts counting as alive.
    await bumpStats(databases, tree.ownerId, { treesAlive: 1 });
  }

  // The commit point. Everything above is idempotent, so a failure before this
  // line is safe to retry.
  await databases.updateDocument(DB, COL.trees, tree.$id, { status: 'alive', rejectReason: '' });

  await notify(databases, {
    userId: tree.ownerId,
    title: paid ? `Tree approved · +${paid} credits` : 'Tree approved',
    body: existing
      ? `${tree.nickname || tree.speciesName || 'Your tree'} passed review. Registering it earns no credits — check in on it each month to start earning.`
      : `${tree.nickname || tree.speciesName || 'Your tree'} passed review. Check back next month for your first check-in.`,
    type: 'verify_result',
    refId: tree.$id,
    deepLink: `dhara://tree/${tree.$id}`,
  });

  return { credits: paid, origin: existing ? 'existing' : 'planted' };
}

async function approveVerification({ databases, ver, config }) {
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

async function decide({ databases, user, body, config }) {
  const kind = str(body.kind, 16);
  const id = str(body.id, 64);
  const decision = str(body.decision, 16);

  if (!['tree', 'verification'].includes(kind)) throw new Rejected('bad_request', 'kind must be tree or verification.');
  if (!['approve', 'reject'].includes(decision)) throw new Rejected('bad_request', 'decision must be approve or reject.');
  if (!id) throw new Rejected('bad_request', 'id is required.');

  const isTree = kind === 'tree';
  const col = isTree ? COL.trees : COL.treeVerifications;
  const waiting = isTree ? 'pending_review' : 'manual_review';
  const doc = await getOr404(databases, col, id, kind);

  // Deciding twice is refused rather than repeated. The ledger keys would stop
  // a second payout anyway, but a clear message beats a silent no-op.
  if (doc.status !== waiting) {
    throw new Rejected('already_decided', `This ${kind} is already ${String(doc.status).replace('_', ' ')}.`);
  }

  const ownerId = isTree ? doc.ownerId : doc.userId;
  let outcome;

  if (decision === 'approve') {
    outcome = isTree
      ? await approveTree({ databases, admin: user, tree: doc, config })
      : await approveVerification({ databases, ver: doc, config });
  } else {
    const reason = requireReason(body);
    await databases.updateDocument(DB, col, id, {
      status: 'rejected',
      rejectReason: reason,
      ...(isTree ? {} : { creditsAwarded: 0 }),
    });
    await notify(databases, {
      userId: ownerId,
      title: isTree ? 'Tree not approved' : 'Check-in not approved',
      body: `${reason} You can send feedback from the You tab if you think this is wrong.`,
      type: 'verify_result',
      refId: isTree ? id : doc.treeId,
    });
    outcome = { credits: 0 };
  }

  await logAction(databases, user, {
    action: `review.${decision}`,
    targetType: kind,
    targetId: id,
    detail: { user: ownerId, credits: outcome.credits, reason: str(body.reason, 200) },
  });

  return { id, kind, decision, ...outcome };
}

// ---------------------------------------------------------------------------
// Users, flags, feedback
// ---------------------------------------------------------------------------

async function setBan({ databases, users, user, body }) {
  const userId = str(body.userId, 64);
  const banned = body.banned === true;
  if (!userId) throw new Rejected('bad_request', 'userId is required.');

  // Locking out an admin by mistake could strand the panel with nobody able to
  // undo it, so admins are not bannable from here.
  try {
    const target = await users.get(userId);
    if ((target.labels ?? []).includes(ADMIN_LABEL)) {
      throw new Rejected('bad_request', 'Administrators cannot be suspended from the panel.');
    }
  } catch (e) {
    if (e instanceof Rejected) throw e;
    if (e.code !== 404) throw e;
  }

  const reason = banned ? requireReason(body) : '';
  const profile = await getOr404(databases, COL.profiles, userId, 'user');
  await databases.updateDocument(DB, COL.profiles, userId, { isBanned: banned, banReason: reason });

  await notify(databases, {
    userId,
    title: banned ? 'Account suspended' : 'Account restored',
    body: banned ? reason : 'Your account is active again.',
    type: 'system',
  });
  await logAction(databases, user, {
    action: banned ? 'user.ban' : 'user.unban',
    targetType: 'user',
    targetId: userId,
    detail: { name: profile.name, reason },
  });
  return { userId, banned };
}

async function resolveFlag({ databases, user, body }) {
  const id = str(body.id, 64);
  const resolution = requireReason({ reason: body.resolution });
  const flag = await getOr404(databases, COL.fraudFlags, id, 'flag');
  if (flag.resolved) throw new Rejected('already_decided', 'That flag is already resolved.');

  await databases.updateDocument(DB, COL.fraudFlags, id, { resolved: true, resolution });
  await logAction(databases, user, {
    action: 'flag.resolve',
    targetType: 'flag',
    targetId: id,
    detail: { kind: flag.kind, user: flag.userId, resolution },
  });
  return { id, resolved: true };
}

async function replyFeedback({ databases, user, body }) {
  const id = str(body.id, 64);
  const reply = str(body.reply, 1000);
  const status = str(body.status, 16) || (reply ? 'answered' : 'triaged');
  if (!['triaged', 'answered', 'closed'].includes(status)) {
    throw new Rejected('bad_request', 'status must be triaged, answered or closed.');
  }
  if (status === 'answered' && !reply) throw new Rejected('reason_required', 'Write the reply first.');

  const fb = await getOr404(databases, COL.feedback, id, 'feedback');
  const patch = { status };
  if (reply) patch.adminReply = reply;
  await databases.updateDocument(DB, COL.feedback, id, patch);

  if (reply && reply !== fb.adminReply) {
    await notify(databases, {
      userId: fb.userId,
      title: 'We replied to your feedback',
      body: reply.slice(0, 500),
      type: 'system',
      refId: id,
    });
  }
  await logAction(databases, user, {
    action: 'feedback.reply',
    targetType: 'feedback',
    targetId: id,
    detail: { status, replied: !!reply },
  });
  return { id, status };
}

// ---------------------------------------------------------------------------
// Redemptions
// ---------------------------------------------------------------------------

const REDEMPTION_NEXT = {
  pending: ['processing', 'fulfilled', 'failed', 'cancelled'],
  processing: ['fulfilled', 'failed', 'cancelled'],
  fulfilled: [],
  failed: [],
  cancelled: [],
};

/** Terminal states never change again, so a refund can only ever happen once. */
export function canMoveRedemption(from, to) {
  return (REDEMPTION_NEXT[from] ?? []).includes(to);
}

async function updateRedemption({ databases, user, body }) {
  const id = str(body.id, 64);
  const next = str(body.status, 16);
  const rd = await getOr404(databases, COL.redemptions, id, 'redemption');

  if (!canMoveRedemption(rd.status, next)) {
    throw new Rejected('bad_transition', `A ${rd.status} redemption cannot become ${next}.`);
  }

  const patch = { status: next };
  let refunded = 0;

  if (next === 'fulfilled') {
    patch.fulfilledAt = nowIso();
    if (rd.type !== 'electricity_bill' && rd.type !== 'tree_donation') {
      patch.voucherCode = str(body.voucherCode, 128);
    }
  }

  if (next === 'failed' || next === 'cancelled') {
    patch.failureReason = requireReason({ reason: body.failureReason ?? body.reason });
    const result = await refund(databases, {
      userId: rd.userId,
      amount: num(rd.creditsSpent, 0),
      refId: id,
      // One refund per redemption, ever.
      idempotencyKey: `redeem_refund:${id}`,
      note: `Refund: ${rd.rewardTitle}`,
    });
    if (result.applied) refunded = num(rd.creditsSpent, 0);

    // Best effort: put the unit back on the shelf. Stock is a convenience.
    try {
      const reward = await databases.getDocument(DB, COL.rewards, rd.rewardId);
      await databases.updateDocument(DB, COL.rewards, rd.rewardId, {
        stockRemaining: (reward.stockRemaining ?? 0) + 1,
      });
    } catch {
      /* the reward may have been removed */
    }
  }

  await databases.updateDocument(DB, COL.redemptions, id, patch);

  await notify(databases, {
    userId: rd.userId,
    title:
      next === 'fulfilled' ? 'Reward delivered'
      : next === 'processing' ? 'Reward in progress'
      : `Redemption ${next}`,
    body:
      next === 'fulfilled' ? `${rd.rewardTitle} is done.${patch.voucherCode ? ` Code: ${patch.voucherCode}` : ''}`
      : next === 'processing' ? `${rd.rewardTitle} is being processed.`
      : `${patch.failureReason} ${refunded ? `${refunded} credits are back in your balance.` : ''}`.trim(),
    type: 'redemption',
    refId: id,
  });
  await logAction(databases, user, {
    action: `redemption.${next}`,
    targetType: 'redemption',
    targetId: id,
    detail: { user: rd.userId, refunded },
  });
  return { id, status: next, refunded };
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

async function configList({ databases }) {
  const res = await databases.listDocuments(DB, COL.appConfig, [Query.limit(100)]);
  const items = res.documents
    .filter((d) => CONFIG_SPEC[d.key])
    .map((d) => ({ key: d.key, value: d.value, description: d.description, spec: publicSpec(d.key) }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return { items };
}

async function configSet({ databases, user, body }) {
  const key = str(body.key, 64);
  const value = validateConfigValue(key, body.value);

  const found = await databases.listDocuments(DB, COL.appConfig, [Query.equal('key', key), Query.limit(1)]);
  const doc = found.documents[0];
  if (!doc) throw new Rejected('not_found', `"${key}" is not in the config yet. Run the seed script.`);

  const before = doc.value;
  if (before === value) return { key, value, changed: false };

  await databases.updateDocument(DB, COL.appConfig, doc.$id, { value });
  await logAction(databases, user, {
    action: 'config.set',
    targetType: 'config',
    targetId: key,
    detail: { from: before, to: value },
  });
  return { key, value, changed: true };
}

// ---------------------------------------------------------------------------
// Tree tracking
// ---------------------------------------------------------------------------

/**
 * Confirms a tree is gone, and closes it to further earning.
 *
 * The only path to the `dead` status. Nothing automatic writes it: a member
 * being absent for months is not evidence that a tree died, and a model calling
 * one `dead_suspected` from a single leafless frame is a request for a look, not
 * a finding. So closing a tree takes a person, a reason the member can read,
 * and an audit row.
 *
 * Reversible by design — `reopen` puts a tree mistakenly closed back into
 * tracking — because the alternative is that one wrong click permanently ends
 * somebody's twelve-month vesting with no remedy.
 *
 * Credits already earned are never touched. They were paid for observations
 * that really happened, and a tree dying later does not make them undeserved.
 */
async function closeTree({ databases, user, body, config }) {
  const id = str(body.treeId, 64);
  if (!id) throw new Rejected('bad_request', 'treeId is required.');
  const reopen = body.reopen === true;
  const tree = await getOr404(databases, COL.trees, id, 'tree');

  if (reopen) {
    if (tree.status !== 'dead') {
      throw new Rejected('already_decided', 'That tree is not closed.');
    }
    const reason = requireReason(body);

    // Back to the ladder its missed periods imply, not straight to `alive`:
    // reopening a tree does not mean somebody has seen it.
    const rows = await listMissedPeriods(databases, id);
    const open = rows.filter((row) => row.recovered !== true).length;
    const graceMisses = num(config['tree.grace_misses'], 2);
    const status = open === 0 ? 'alive' : open >= Math.max(1, graceMisses) ? 'missed' : 'at_risk';

    await databases.updateDocument(DB, COL.trees, id, {
      status,
      closedAt: null,
      closedReason: '',
      rejectReason: '',
    });
    await bumpAliveCount(databases, tree.ownerId, 1);

    await notify(databases, {
      userId: tree.ownerId,
      title: 'Tree back in tracking',
      body: `${reason} ${tree.nickname || tree.speciesName || 'Your tree'} can be checked in again.`,
      type: 'verify_result',
      refId: id,
      deepLink: `dhara://tree/${id}`,
    });
    await logAction(databases, user, {
      action: 'tree.reopen',
      targetType: 'tree',
      targetId: id,
      detail: { user: tree.ownerId, reason, status },
    });
    return { treeId: id, status, reopened: true };
  }

  if (tree.status === 'dead') {
    throw new Rejected('already_decided', 'That tree is already closed.');
  }
  if (tree.status === 'rejected') {
    throw new Rejected('already_decided', 'That tree was never accepted.');
  }

  const reason = requireReason(body);

  await databases.updateDocument(DB, COL.trees, id, {
    status: 'dead',
    closedAt: nowIso(),
    closedReason: reason,
    healthStatus: 'dead_suspected',
    healthAssessedAt: nowIso(),
    healthSource: 'admin',
  });

  // The living count drops; nothing else about the member's record changes.
  await bumpAliveCount(databases, tree.ownerId, -1);

  await notify(databases, {
    userId: tree.ownerId,
    title: 'Tree closed',
    body: `${reason} Credits ${tree.nickname || tree.speciesName || 'this tree'} already earned stay yours. Send feedback from the You tab if you think this is wrong.`,
    type: 'system',
    refId: id,
    deepLink: `dhara://tree/${id}`,
  });

  await logAction(databases, user, {
    action: 'tree.close',
    targetType: 'tree',
    targetId: id,
    detail: {
      user: tree.ownerId,
      reason,
      from: tree.status,
      verifications: tree.verificationCount ?? 0,
      creditsVested: tree.creditsVested ?? 0,
    },
  });

  return { treeId: id, status: 'dead', reopened: false };
}

/** Keeps profiles.treesAlive honest without letting it go negative. */
async function bumpAliveCount(databases, userId, delta) {
  try {
    const profile = await databases.getDocument(DB, COL.profiles, userId);
    await databases.updateDocument(DB, COL.profiles, userId, {
      treesAlive: Math.max(0, (profile.treesAlive ?? 0) + delta),
    });
  } catch (e) {
    // A counter is a cache. Failing the admin's decision over it would be
    // worse than letting it drift.
    console.error('treesAlive update failed', userId, e.message);
  }
}

/**
 * Corrects a condition the model got wrong.
 *
 * Separate from closing a tree on purpose. A reviewer looking at a photo of a
 * bare but living tree needs to be able to say "this is healthy" without that
 * being bound up with a decision about the tree's survival, and the member
 * needs the record to show a person made that call rather than a model.
 */
async function setTreeHealth({ databases, user, body }) {
  const id = str(body.treeId, 64);
  // Strict: a reviewer picks from a fixed list, so an unrecognised value is a
  // broken client rather than something to guess at. The forgiving normaliser
  // is for reading a model's answer, not an administrator's.
  const status = exactHealth(body.healthStatus);
  if (!id) throw new Rejected('bad_request', 'treeId is required.');
  if (!status) {
    throw new Rejected('bad_request', `healthStatus must be one of ${HEALTH_STATUSES.join(', ')}.`);
  }

  const tree = await getOr404(databases, COL.trees, id, 'tree');
  const note = str(body.note, 200);

  await databases.updateDocument(DB, COL.trees, id, {
    healthStatus: status,
    // A person looked: that is a definite reading, not a model's estimate.
    healthConfidence: 1,
    healthAssessedAt: nowIso(),
    healthSource: 'admin',
  });

  await logAction(databases, user, {
    action: 'tree.health',
    targetType: 'tree',
    targetId: id,
    detail: { user: tree.ownerId, from: tree.healthStatus ?? '', to: status, note },
  });

  return { treeId: id, healthStatus: status };
}

/**
 * Runs the missed-window sweep now.
 *
 * The same code the schedule runs, reachable by an administrator for a catch-up
 * after an outage or to confirm what it would do. Audited, because it can move
 * many trees at once — though it moves no credits, and `dryRun` reports without
 * writing.
 */
async function sweepTrees({ databases, user, body, config, log }) {
  const result = await sweep({ databases, body, config, log });

  await logAction(databases, user, {
    action: 'trees.sweep',
    targetType: 'trees',
    targetId: '',
    detail: {
      scanned: result.scanned,
      recorded: result.recorded,
      statusChanges: result.statusChanges.length,
      failures: result.failures.length,
    },
  });

  return result;
}

/**
 * Closes a tree's overdue periods without a new observation.
 *
 * For the case where a member's check-in was genuinely impossible — a flood, a
 * hospital stay, a bug of ours — and holding missed periods against them would
 * be unjust. Explicitly pays nothing: the months still earn no credits, because
 * no observation was made. It only clears the standing so the tree stops being
 * treated as neglected.
 */
async function forgivePeriods({ databases, user, body, config }) {
  const id = str(body.treeId, 64);
  if (!id) throw new Rejected('bad_request', 'treeId is required.');
  const reason = requireReason(body);
  const tree = await getOr404(databases, COL.trees, id, 'tree');

  const closed = await markPeriodsRecovered(databases, { treeId: id, verificationId: '' });
  if (closed.closed === 0) {
    throw new Rejected('already_decided', 'That tree has no overdue periods.');
  }

  await databases.updateDocument(DB, COL.trees, id, {
    consecutiveMisses: 0,
    status: ['at_risk', 'missed'].includes(tree.status) ? 'alive' : tree.status,
  });

  await notify(databases, {
    userId: tree.ownerId,
    title: 'Missed check-ins cleared',
    body: `${reason} ${tree.nickname || tree.speciesName || 'Your tree'} is back in good standing. Those months still earn no credits.`,
    type: 'verify_result',
    refId: id,
    deepLink: `dhara://tree/${id}`,
  });

  await logAction(databases, user, {
    action: 'tree.forgive',
    targetType: 'tree',
    targetId: id,
    detail: { user: tree.ownerId, reason, periods: closed.periodKeys, credits: 0 },
  });

  return { treeId: id, cleared: closed.closed, periodKeys: closed.periodKeys, credits: 0 };
}

export const WRITE_ROUTES = {
  '/admin/review/decide': decide,
  '/admin/user/ban': setBan,
  '/admin/flag/resolve': resolveFlag,
  '/admin/feedback/reply': replyFeedback,
  '/admin/redemption/update': updateRedemption,
  '/admin/config/list': configList,
  '/admin/config/set': configSet,
  '/admin/tree/close': closeTree,
  '/admin/tree/health': setTreeHealth,
  '/admin/tree/forgive': forgivePeriods,
  '/admin/trees/sweep': sweepTrees,
};

export { closeTree, setTreeHealth, forgivePeriods };
