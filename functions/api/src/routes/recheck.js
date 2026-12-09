import { Query } from 'node-appwrite';

import { BUCKET, COL, DB, clamp, nowIso, num, str } from '../lib/context.js';
import { flag } from '../lib/ledger.js';
import { logAction } from '../lib/admin.js';
import { recordInspection } from '../lib/inspections.js';
import { approveVerification } from '../lib/review.js';
import { normaliseHealth } from '../lib/health.js';
import { comparePhotos, decideComparison, summariseComparison } from '../lib/identity.js';
import { decide as decideScreen, inspectPhoto, summarise } from '../lib/vision.js';
import { isLowTrust } from './tree.js';

/**
 * Ask the vision model again about check-ins that were only ever held because
 * it could not answer the first time.
 *
 * When `vision.on_unavailable` is `review`, a provider outage does not reject
 * anybody — it puts every check-in made during the outage into the review
 * queue. Those submissions are not suspicious. Nothing was found wrong with
 * them; nothing was *looked at*. Before this task the only way out was an
 * administrator opening each one by hand, and a member whose check-in landed
 * during a bad hour waited on that.
 *
 * The asymmetry that makes this worth automating: a missed month can never be
 * paid retrospectively. If an outage holds a check-in and nobody clears it
 * before the member's next window, the member did everything right and lost a
 * month's credit to our downtime. Re-asking the model costs one inference.
 *
 * What it is emphatically not: a way to clear the review queue. A row is
 * eligible only if the *sole* thing standing against it is that the model was
 * unreachable. Any real finding — a doubtful identity, a condition worth
 * seeing, a far GPS fix, a thin trust score — and it stays where it is, for a
 * person. See `retryable()`.
 *
 * Four properties make it safe to run unattended:
 *
 *   It cannot invent an approval. Approval goes through the same
 *   `approveVerification` an administrator's button calls, with the same
 *   `tree_verify:<treeId>:<monthKey>` idempotency key, so one tree still earns
 *   at most once per calendar month however its check-in was cleared.
 *
 *   It cannot approve what it did not re-examine. Only a model answer of
 *   SAME_TREE_LIKELY with nothing else outstanding approves. A second outage
 *   leaves the row exactly as it found it.
 *
 *   It never rejects and never docks trust. The worst it does to a submission
 *   is replace "we could not check" with the finding it actually got, which is
 *   strictly more for a reviewer to go on than an outage notice. Refusing a
 *   member's work stays a human decision.
 *
 *   It is safe to rerun. Re-reading a row it already approved is a no-op: the
 *   status guard skips it, and the ledger key would refuse the payment anyway.
 */

/**
 * The only two hold reasons a retry is allowed to clear.
 *
 * Both mean the same thing — the model was asked and did not answer — and
 * nothing else in the codebase means that. `ai_unavailable` comes from the
 * single-photograph screen (`onUnavailable`), `identity_unavailable` from the
 * comparison against the original (`onComparisonUnavailable`).
 */
export const RETRYABLE = new Set(['ai_unavailable', 'identity_unavailable']);

/**
 * Was this row held *only* because the model was down?
 *
 * Reads the stored reason string, which is the reasons `verify()` found,
 * space-joined. Three cases deserve their own note:
 *
 *   An empty string is **not** eligible. A check-in with no reasons at all is
 *   held for exactly one other cause — a trust score under
 *   `fraud.trust_score_block_below` — and that is a person's call, not a
 *   retry's. Treating "no reasons recorded" as "nothing wrong" would
 *   auto-approve precisely the accounts the trust gate exists to slow down.
 *
 *   An unrecognised token is not eligible. If a future reason is added and
 *   nobody updates this set, the row is held rather than approved. The
 *   defensive direction costs an administrator a click; the permissive one
 *   pays for something nobody checked.
 *
 *   A low trust score is re-tested separately, in the loop below, because the
 *   reason string does not record that trust contributed to the hold. A row
 *   reading `ai_unavailable` on a thin account looks identical to one on a
 *   spotless account.
 */
export function retryable(rejectReason) {
  const tokens = String(rejectReason ?? '')
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((t) => RETRYABLE.has(t));
}

/** Rows examined per pass, and the page size used to walk them. */
const DEFAULT_LIMIT = 50;
const PAGE = 50;

/** How long after a check-in a machine may still clear it, by default. */
const DEFAULT_MAX_AGE_HOURS = 72;

/**
 * The actor recorded in the audit log for an automatic approval.
 *
 * A synthetic id rather than a real administrator's, so the log never implies
 * a person reviewed something a machine cleared. `admin_actions` filters on
 * `adminId` and joins to nothing, so a value outside the user table is safe —
 * and filtering the log by this id is how an operator audits exactly what the
 * scheduler decided.
 */
const SYSTEM = { $id: 'system', email: 'scheduler@dhara' };

export async function recheck({ databases, storage, body = {}, config = {}, log = () => {} }) {
  const limit = Math.round(clamp(num(body.limit, DEFAULT_LIMIT), 1, 500));
  const maxAgeHours = clamp(
    num(config['vision.recheck_max_age_hours'], DEFAULT_MAX_AGE_HOURS),
    1,
    24 * 30,
  );

  const requested = body.now ? new Date(body.now) : new Date();
  if (!Number.isFinite(requested.getTime())) {
    return { ok: false, error: 'invalid now' };
  }
  // Clamped to the present for the same reason the sweep is: a date in the
  // future would age every held row past `maxAgeHours` and quietly make the
  // whole queue ineligible, from one mistyped value.
  const realNow = new Date();
  const now = requested > realNow ? realNow : requested;
  const clamped = now.getTime() !== requested.getTime();
  if (clamped) {
    log(`recheck: "${body.now}" is in the future; using ${now.toISOString()} instead`);
  }

  const result = {
    startedAt: nowIso(),
    scanned: 0,
    eligible: 0,
    approved: 0,
    credits: 0,
    resolved: [],
    stillUnavailable: 0,
    skipped: {},
    failures: [],
    clamped,
    cursor: null,
    done: false,
    enabled: true,
  };

  // An operator must be able to stop machine approvals without a redeploy.
  if (config['vision.recheck_enabled'] === false) {
    result.enabled = false;
    result.done = true;
    result.finishedAt = nowIso();
    log('recheck: disabled by vision.recheck_enabled');
    return result;
  }

  const skip = (why) => {
    result.skipped[why] = (result.skipped[why] ?? 0) + 1;
  };

  // Rows older than this are left for a person. A retry is a courtesy for a
  // submission caught by an outage, not a standing licence to approve the
  // backlog: an outage is measured in hours, so a row that has sat for days
  // was not held by one.
  const oldest = new Date(now.getTime() - maxAgeHours * 3600 * 1000).toISOString();

  let cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : null;

  while (result.scanned < limit) {
    const want = Math.min(PAGE, limit - result.scanned);
    const queries = [
      Query.equal('status', 'manual_review'),
      Query.greaterThanEqual('verifiedAt', oldest),
      Query.orderAsc('$id'),
      Query.limit(want),
    ];
    if (cursor) queries.push(Query.cursorAfter(cursor));

    let page;
    try {
      page = await databases.listDocuments(DB, COL.treeVerifications, queries);
    } catch (e) {
      log(`recheck: listing failed: ${e.message}`);
      result.failures.push({ id: '', error: String(e.message).slice(0, 200) });
      break;
    }

    if (!page.documents.length) {
      result.done = true;
      break;
    }

    for (const row of page.documents) {
      result.scanned++;
      cursor = row.$id;

      try {
        const outcome = await reconsider({ databases, storage, row, config, now, log });
        if (outcome.eligible) result.eligible++;
        if (outcome.skip) skip(outcome.skip);
        if (outcome.stillUnavailable) result.stillUnavailable++;
        if (outcome.approved) {
          result.approved++;
          result.credits += outcome.credits;
        }
        if (outcome.reasons?.length) {
          result.resolved.push({ id: row.$id, reasons: outcome.reasons });
        }
      } catch (e) {
        // One row's failure must not abandon the rest. Nothing here is
        // committed before the approval, so the next run picks it up again.
        log(`recheck: ${row.$id} failed: ${e.message}`);
        result.failures.push({ id: row.$id, error: String(e.message).slice(0, 200) });
      }
    }

    // Compared against `want`, not PAGE: a page cut short by the caller's own
    // budget is not the end of the data, and calling the run complete would
    // throw away the cursor needed to resume it.
    if (page.documents.length < want) {
      result.done = true;
      break;
    }
  }

  result.cursor = result.done ? null : cursor;
  result.finishedAt = nowIso();

  log(
    `recheck: scanned ${result.scanned}, ${result.eligible} eligible, ` +
      `${result.approved} approved (+${result.credits} credits), ` +
      `${result.resolved.length} resolved to a real reason, ` +
      `${result.stillUnavailable} still unavailable, ${result.failures.length} failures`,
  );

  return result;
}

/**
 * Re-examine one held check-in.
 *
 * Returns what happened rather than throwing, so one unreadable photo does not
 * stop the pass. Re-runs only the checks that were unavailable: a row held for
 * `identity_unavailable` alone has already been screened, and screening it
 * again would spend an inference to re-derive an answer already on the row.
 */
async function reconsider({ databases, storage, row, config, now, log }) {
  if (!retryable(row.rejectReason)) return { skip: 'has_real_reason' };

  // The reason string cannot tell us whether trust contributed to the hold, so
  // the gate is re-applied rather than inferred. Re-tested at recheck time,
  // not submission time, which is the right moment: if the account has since
  // fallen below the threshold there is now a reason for a person to look.
  if (await isLowTrust(databases, row.userId, config)) return { skip: 'low_trust' };

  if (!row.photoFileId) return { skip: 'no_photo' };

  let tree;
  try {
    tree = await databases.getDocument(DB, COL.trees, row.treeId);
  } catch (e) {
    if (e.code === 404) return { skip: 'tree_gone' };
    throw e;
  }

  // A tree an administrator has since closed, or that is itself awaiting
  // review, is not something a retry should be advancing.
  if (!['alive', 'at_risk', 'missed'].includes(tree.status)) return { skip: 'tree_not_tracked' };

  const held = new Set(
    String(row.rejectReason ?? '')
      .split(/\s+/)
      .filter(Boolean),
  );
  const isRecovery = row.kind === 'recovery';
  const patch = {};
  const reasons = [];
  /** Which of the holding reasons this pass actually re-examined. */
  const examined = new Set();

  // ---- the single-photograph screen: is there a real plant in the frame? ----
  if (held.has('ai_unavailable')) {
    const { verdict, meta } = await inspectPhoto({
      storage,
      bucketId: BUCKET.treePhotos,
      fileId: row.photoFileId,
      declaredSpecies: tree.speciesName || tree.speciesCode,
      isVerify: true,
      intent: 'verify',
      config,
      log,
    });

    // Turned off in config between the hold and now. Nothing was re-examined,
    // so the row keeps waiting for a person — reported distinctly from an
    // outage, because "you switched this off" and "the provider is still down"
    // call for different actions from whoever reads the run.
    if (meta.status === 'skipped') return { eligible: true, skip: 'check_disabled' };
    if (meta.status !== 'ok') return { eligible: true, stillUnavailable: true };
    examined.add('ai_unavailable');

    const ai = decideScreen(verdict, config);
    await recordInspection(
      databases,
      {
        userId: row.userId,
        refType: 'tree_verify',
        refId: `${row.treeId}:${row.monthKey}`,
        fileId: row.photoFileId,
        meta,
        verdict,
        ai,
      },
      log,
    );

    patch.aiVerdict = summarise(verdict);
    patch.aiConfidence = num(ai.confidence, 0);
    patch.aiModel = str(meta.model, 96);

    // A live submission would have been refused outright on `reject`. This row
    // already exists and a machine does not get to refuse it, so the finding
    // is written down at the strength it was found and a person decides.
    // `decide` carries its reason in `reasons` whether it rejected or held, so
    // the two cases differ here only in that neither of them rejects.
    reasons.push(...ai.reasons);
  }

  // ---- the comparison: is this the same tree, and how is it doing? ----
  if (held.has('identity_unavailable')) {
    // Without the original photograph there is nothing to compare against, and
    // there never will be. Named for what it is rather than left to report as
    // an outage: an operator seeing forty rows "still unanswered" when the
    // real cause is missing baselines would go looking at the provider.
    if (!tree.plantPhotoFileId) return { eligible: true, skip: 'no_baseline' };

    const monthsSincePlanting = tree.plantedAt
      ? Math.max(0, (now - new Date(tree.plantedAt)) / (1000 * 60 * 60 * 24 * 30.44))
      : 0;

    const { comparison, meta } = await comparePhotos({
      storage,
      bucketId: BUCKET.treePhotos,
      currentFileId: row.photoFileId,
      // Both references come from the tree row, never from the held
      // submission, so a row cannot nominate a convenient image to be judged
      // against.
      originalFileId: tree.plantPhotoFileId,
      previousFileId: tree.lastApprovedPhotoFileId || '',
      speciesName: tree.speciesName || tree.speciesCode,
      monthsSincePlanting,
      missedPeriods: num(row.missedPeriodsBefore, 0),
      isRecovery,
      config,
      log,
    });

    if (meta.status === 'skipped') return { eligible: true, skip: 'check_disabled' };
    if (meta.status !== 'ok') return { eligible: true, stillUnavailable: true };
    examined.add('identity_unavailable');

    const identity = decideComparison(comparison, { config, isRecovery });
    await recordInspection(
      databases,
      {
        userId: row.userId,
        refType: 'tree_identity',
        refId: `${row.treeId}:${row.monthKey}`,
        fileId: row.photoFileId,
        meta,
        verdict: null,
        ai: { action: identity.action, confidence: identity.confidence },
      },
      log,
    );

    patch.identityVerdict = str(identity.verdict ?? '', 48);
    patch.identityConfidence = num(identity.confidence, 0);
    patch.identityEvidence = str(summariseComparison(comparison), 1024);
    patch.identityModel = str(meta.model, 96);
    patch.comparedToFileId = str(meta.comparedTo, 160);
    if (identity.health) {
      patch.healthStatus = normaliseHealth(identity.health);
      patch.healthConfidence = num(identity.healthConfidence, 0);
      patch.healthEvidence = (comparison?.healthEvidence ?? []).join('; ').slice(0, 1024);
    }
    if (comparison?.growth) patch.growthObserved = comparison.growth;

    // Same as the screen above: `decideComparison` carries its reason whether
    // it rejected or held, and a machine takes the holding half either way.
    reasons.push(...identity.reasons);
  }

  // Every reason that held this row has to have been re-examined before the
  // row can be approved. Today that is guaranteed by `retryable()` agreeing
  // with the two branches above — but if a third retryable reason is ever
  // added and nobody writes a branch for it, this holds the row rather than
  // approving a submission with an unexamined reason against it.
  if (examined.size !== held.size) return { eligible: true, skip: 'nothing_to_recheck' };

  const found = [...new Set(reasons)];

  if (found.length) {
    // Held still, but for the reason it actually has. This also makes the row
    // permanently ineligible for a retry, which is correct: the question has
    // been answered.
    await databases.updateDocument(DB, COL.treeVerifications, row.$id, {
      ...patch,
      status: 'manual_review',
      rejectReason: found.join(' '),
    });

    // Visible to a reviewer, with no trust penalty. The retry exists to give a
    // member the benefit of a check that never ran; using it to dock them for
    // a verdict nobody has reviewed would turn that into a liability. A person
    // deciding this row can still penalise it.
    if (found.includes('identity_different_tree')) {
      await flag(databases, {
        userId: row.userId,
        kind: 'manual_report',
        severity: 'medium',
        detail: `recheck identity doubt: ${patch.identityEvidence ?? ''}`.slice(0, 500),
        refType: 'tree',
        refId: row.treeId,
        trustScoreDelta: 0,
      });
    }

    return { eligible: true, reasons: found };
  }

  // Nothing outstanding. Re-read the row immediately before paying: an
  // administrator may have decided it while the model was thinking, and
  // `approveVerification` trusts its caller about the row being open.
  let fresh;
  try {
    fresh = await databases.getDocument(DB, COL.treeVerifications, row.$id);
  } catch (e) {
    if (e.code === 404) return { eligible: true, skip: 'row_gone' };
    throw e;
  }
  if (fresh.status !== 'manual_review') return { eligible: true, skip: 'decided_meanwhile' };

  // The findings are written first so that an approval which fails partway
  // still leaves the evidence behind for whoever looks next.
  if (Object.keys(patch).length) {
    await databases.updateDocument(DB, COL.treeVerifications, row.$id, patch);
  }

  const outcome = await approveVerification({
    databases,
    ver: { ...fresh, ...patch },
    config,
  });

  await logAction(databases, SYSTEM, {
    action: 'review.auto_approve',
    targetType: 'verification',
    targetId: row.$id,
    detail: {
      user: row.userId,
      tree: row.treeId,
      month: row.monthKey,
      credits: outcome.credits,
      // What was re-asked and what came back, so the log explains itself
      // without a reader having to reconstruct it from the row.
      held: [...held].join(' '),
      verdict: patch.identityVerdict ?? '',
      confidence: patch.identityConfidence ?? 0,
    },
  });

  return { eligible: true, approved: true, credits: outcome.credits };
}

export const RECHECK_ROUTES = {
  '/tasks/recheck': recheck,
};
