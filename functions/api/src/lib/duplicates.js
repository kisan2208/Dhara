import { Query } from 'node-appwrite';

import { BUCKET, COL, DB, distanceM, geohash, num } from './context.js';
import { comparePhotos, summariseComparison } from './identity.js';

/**
 * Has this tree already been registered?
 *
 * The fraud vector that arrives with existing-tree registration. A newly
 * planted sapling is scarce — the member had to plant it. A mature tree is not:
 * there is one outside every window, and nothing stops ten people registering
 * the same banyan, or one person registering it ten times from ten angles.
 *
 * Three signals, cheapest first, because the last one costs a model call:
 *
 *   1. Proximity. Two trunks cannot occupy one spot. But `tree.min_spacing_m`
 *      is 3 m, and the programme accepts GPS fixes to 20 m — so two honest
 *      registrations of one tree can read 15 m apart and clear a 3 m test
 *      easily. Proximity alone is nearly useless here, which is why it is used
 *      only to shortlist candidates rather than to decide.
 *
 *   2. Same owner, nearby. Registering a second tree within arm's reach of your
 *      own is not a coincidence worth entertaining.
 *
 *   3. Photo comparison against each candidate's baseline. This is the real
 *      test, and it is the same machinery that answers "is this still the same
 *      tree" at check-in time — asked of a different pair of photographs.
 *
 * Bounded deliberately: at most [maxCandidates] comparisons, nearest first.
 * Each is a model call with a latency and a cost, and an unbounded loop here
 * would make registering a tree in a dense avenue take a minute and spend a
 * day's free-tier quota.
 */

/** Trees in a state where they still occupy their spot. */
const OCCUPYING = ['pending_review', 'alive', 'at_risk', 'missed'];

/**
 * Candidate trees near a point, nearest first.
 *
 * Geohash prefix keeps this bounded: precision 7 is roughly a 150 m cell, which
 * comfortably contains any sane duplicate radius while staying one indexed
 * query rather than a scan.
 */
export async function nearbyTrees(databases, { lat, lng, radiusM, excludeTreeId = '' }) {
  const cell = geohash(lat, lng, 7);
  let found;
  try {
    found = await databases.listDocuments(DB, COL.trees, [
      Query.startsWith('geohash', cell),
      Query.limit(100),
    ]);
  } catch (e) {
    console.error('duplicate shortlist failed', e.message);
    return [];
  }

  return found.documents
    .filter((t) => t.$id !== excludeTreeId)
    // A tree that was rejected or confirmed gone is not occupying its spot any
    // more, so re-registering there is legitimate.
    .filter((t) => OCCUPYING.includes(t.status))
    .map((t) => ({ tree: t, distanceM: distanceM(lat, lng, t.lat, t.lng) }))
    .filter((c) => c.distanceM <= radiusM)
    .sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Decides what a set of candidate comparisons means.
 *
 * Pure, so the whole decision table is testable without a model or a database.
 *
 *   duplicate   One candidate came back as likely the same tree.
 *   review      Something is close enough to be worth a person's time: the same
 *               member registering twice nearby, or an uncertain comparison.
 *   clear       Nothing nearby resembles it.
 *
 * An uncertain comparison is never treated as "no duplicate". Two registrations
 * of one tree that the model cannot tell apart is precisely the case a person
 * needs to see, and resolving it as clear would pay a monitoring reward twice
 * for one tree every month thereafter.
 */
export function decideDuplicate({ comparisons = [], sameOwnerNearby = false } = {}) {
  const likely = comparisons.filter((c) => c.verdict === 'SAME_TREE_LIKELY');
  if (likely.length) {
    const best = likely.sort((a, b) => b.confidence - a.confidence)[0];
    return {
      outcome: 'duplicate',
      treeId: best.treeId,
      confidence: best.confidence,
      distanceM: best.distanceM,
      reasons: ['duplicate_tree_suspected'],
    };
  }

  const unclear = comparisons.filter(
    (c) => c.verdict === 'UNCERTAIN' || c.verdict === 'INSUFFICIENT_IMAGE',
  );
  const reasons = [];
  if (unclear.length) reasons.push('duplicate_check_uncertain');

  // Proximity to the member's own tree only matters when the photographs did
  // not settle it. Two different trees five metres apart in one garden is an
  // avenue, a hedge or a grove — the ordinary case — and holding every one of
  // those for review would punish exactly the members doing the most planting.
  // It is a signal of last resort, for when there is nothing better.
  if (sameOwnerNearby && (unclear.length || comparisons.length === 0)) {
    reasons.push('duplicate_same_owner_nearby');
  }

  if (reasons.length) {
    const nearest = [...comparisons].sort((a, b) => a.distanceM - b.distanceM)[0];
    return {
      outcome: 'review',
      treeId: nearest?.treeId ?? '',
      confidence: nearest?.confidence ?? 0,
      distanceM: nearest?.distanceM ?? 0,
      reasons,
    };
  }

  return { outcome: 'clear', treeId: '', confidence: 0, distanceM: 0, reasons: [] };
}

/**
 * Runs the duplicate check for a registration.
 *
 * Never throws: a failure to check is reported as `review` rather than as
 * `clear`, so an outage in the comparison provider cannot become a way to
 * register the same tree repeatedly.
 */
export async function checkForDuplicate(
  databases,
  storage,
  {
    lat,
    lng,
    ownerId,
    photoFileIds = [],
    speciesName = '',
    config = {},
    maxCandidates = 3,
    log = () => {},
  },
) {
  const radiusM = num(config['tree.duplicate_radius_m'], 25);
  const candidates = await nearbyTrees(databases, { lat, lng, radiusM });

  if (!candidates.length) {
    return { outcome: 'clear', treeId: '', confidence: 0, distanceM: 0, reasons: [], candidates: 0 };
  }

  const sameOwnerNearby = candidates.some((c) => c.tree.ownerId === ownerId);
  const primary = photoFileIds[0] ?? '';

  if (!primary) {
    // Nothing to compare with. The proximity signal alone decides, and it
    // decides toward a person.
    return {
      ...decideDuplicate({ comparisons: [], sameOwnerNearby: true }),
      candidates: candidates.length,
    };
  }

  const comparisons = [];
  for (const candidate of candidates.slice(0, maxCandidates)) {
    const reference = candidate.tree.plantPhotoFileId;
    if (!reference) continue;

    const { comparison, meta } = await comparePhotos({
      storage,
      bucketId: BUCKET.treePhotos,
      // The roles are reversed from a check-in: the already-registered tree's
      // baseline is the reference, and the photo being registered is "today".
      currentFileId: primary,
      originalFileId: reference,
      previousFileId: candidate.tree.lastApprovedPhotoFileId || '',
      speciesName,
      isRecovery: false,
      config,
      log,
    });

    if (meta.status === 'skipped') {
      // The comparison is switched off. Proximity is all there is, so a tree
      // this close goes to a person.
      return {
        ...decideDuplicate({ comparisons: [], sameOwnerNearby: true }),
        candidates: candidates.length,
      };
    }

    comparisons.push({
      treeId: candidate.tree.$id,
      ownerId: candidate.tree.ownerId,
      distanceM: Math.round(candidate.distanceM),
      // An unavailable comparison reads as UNCERTAIN, which routes to review.
      // Reading it as "not a duplicate" would turn a provider outage into a
      // way of registering one tree many times.
      verdict: comparison?.verdict ?? 'UNCERTAIN',
      confidence: comparison?.confidence ?? 0,
      detail: summariseComparison(comparison),
    });
  }

  return {
    ...decideDuplicate({ comparisons, sameOwnerNearby }),
    candidates: candidates.length,
    compared: comparisons.length,
    comparisons,
  };
}
