import { normaliseHealth, needsReviewForHealth } from './health.js';
import {
  resolveProvider,
  mimeOf,
  modelKey,
  modelNum as numOr,
  requestCompletion,
  unfence,
} from './vision.js';

/**
 * Is this the same physical tree, and how is it doing?
 *
 * The planting photograph is the permanent reference for a tree's identity.
 * Every later check-in is compared against it, and against the most recent
 * photo that actually passed review, so a tree is tracked by continuous
 * evidence rather than by a single row in a table.
 *
 * What this is not: proof. Two photographs of the same sapling eleven months
 * apart can look nothing alike — it grew, it was pruned, the season turned, the
 * angle changed. And two neem saplings in the same housing block can look
 * identical. So this module answers with a graded verdict and a confidence, and
 * anything short of a clear match is handed to a person. The honest claim is
 * "consistent with", never "is".
 *
 *   strong        Several stable features line up: trunk form, branch
 *                 structure, the ground, fixed objects nearby.
 *   possible      Broadly consistent, nothing that rules it out, nothing
 *                 distinctive enough to rely on.
 *   inconclusive  The photo cannot support a comparison at all.
 *   different      Something positively contradicts it — a different setting,
 *                 a different species, a different mature size.
 *
 * Deliberately separate from the perceptual hash. A pHash answers "is this the
 * same *image*", which is a duplicate-submission question; using it as identity
 * evidence would reward a member for photographing their tree from the exact
 * same spot and punish one who walked round it. pHash stays on fraud duty.
 */

/**
 * The four answers this check is allowed to give.
 *
 * Named as the requirement names them. There is deliberately no "probably the
 * same" tier that approves: the rule is that an uncertain identity match is
 * never approved automatically, and a tier between "likely" and "uncertain"
 * exists only to be quietly treated as the former.
 *
 *   SAME_TREE_LIKELY          Several stable features agree: trunk form and
 *                             taper, branch structure and scars, the shape of
 *                             the ground, fixed objects around it.
 *   DIFFERENT_TREE_SUSPECTED  Something positively contradicts it — a different
 *                             setting, a different species, a different mature
 *                             size. Not merely an absence of evidence.
 *   UNCERTAIN                 The photographs are usable but the comparison
 *                             settles nothing.
 *   INSUFFICIENT_IMAGE        The photograph itself cannot support a
 *                             comparison: too close, too dark, too blurred, no
 *                             trunk or surroundings in frame.
 *
 * The last two are separated because they call for different things from the
 * member. `INSUFFICIENT_IMAGE` has a remedy they can act on — stand back, get
 * the trunk and the ground in frame — where `UNCERTAIN` does not.
 */
export const IDENTITY_VERDICTS = [
  'SAME_TREE_LIKELY',
  'DIFFERENT_TREE_SUSPECTED',
  'UNCERTAIN',
  'INSUFFICIENT_IMAGE',
];

/**
 * How each verdict reads to a member or a reviewer.
 *
 * Every one of these is phrased as an observation about photographs, never as a
 * finding about the tree. The model compares images; it does not establish
 * identity, and wording that implied otherwise would be the system claiming
 * something it cannot support.
 */
export const IDENTITY_LABELS = {
  SAME_TREE_LIKELY: 'Consistent with the registered tree',
  DIFFERENT_TREE_SUSPECTED: 'May not be the registered tree',
  UNCERTAIN: 'Could not tell whether this is the same tree',
  INSUFFICIENT_IMAGE: 'The photo cannot support a comparison',
};

/** The caveat that has to travel with any identity verdict shown to a person. */
export const IDENTITY_CAVEAT =
  'A photo comparison is evidence, not proof. Trees change with growth, '
  + 'pruning and season, and two trees of one species can look alike.';

/**
 * Whether the tree appears to have grown since the reference photograph.
 *
 * Serves the growth-comparison part of lifecycle monitoring. Kept separate from
 * the height a member types in: this is what the photographs show, that is what
 * somebody measured, and the two disagreeing is worth seeing.
 */
export const GROWTH_OBSERVATIONS = ['grown', 'unchanged', 'smaller', 'unclear'];

export function normaliseGrowth(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (GROWTH_OBSERVATIONS.includes(raw)) return raw;
  const aliases = {
    bigger: 'grown',
    larger: 'grown',
    taller: 'grown',
    growth: 'grown',
    same: 'unchanged',
    none: 'unchanged',
    static: 'unchanged',
    reduced: 'smaller',
    pruned: 'smaller',
    cut: 'smaller',
    shorter: 'smaller',
  };
  return aliases[raw] ?? 'unclear';
}

export function buildComparePrompt({
  speciesName = 'tree',
  monthsSincePlanting = 0,
  missedPeriods = 0,
  isRecovery = false,
} = {}) {
  const gap = Math.max(0, Math.round(monthsSincePlanting));

  return [
    'You are checking whether a photograph shows the same individual tree as an',
    'earlier reference photograph, for a tree-planting rewards programme.',
    'Real credits depend on your answer, so be careful and be honest about doubt.',
    '',
    'Images, in order:',
    '  1. REFERENCE — the original photo taken when the tree was planted.',
    '  2. If a third image is present, this is the most recent photo that passed',
    '     review. Otherwise image 2 is today\'s photo.',
    '  3. TODAY — the photo just submitted, when three images are present.',
    '',
    `The member registered this as a ${speciesName}.`,
    gap > 0
      ? `About ${gap} month${gap === 1 ? '' : 's'} have passed since the reference photo.`
      : 'The reference photo is recent.',
    isRecovery && missedPeriods > 0
      ? `The member missed ${missedPeriods} scheduled check-in${missedPeriods === 1 ? '' : 's'}, so expect a larger change than usual.`
      : '',
    '',
    'Expect genuine change: growth, pruning, seasonal leaf loss, different',
    'weather, different time of day, a different camera angle or distance. None',
    'of those mean it is a different tree. Weigh the things that persist:',
    'trunk form and taper, branch arrangement and scars, leaf shape, the shape',
    'of the ground, walls, kerbs, fences, buildings, paving and other fixed',
    'objects around it.',
    '',
    'Answer these:',
    '- identity: exactly one of "SAME_TREE_LIKELY", "DIFFERENT_TREE_SUSPECTED",',
    '  "UNCERTAIN", "INSUFFICIENT_IMAGE".',
    '  "SAME_TREE_LIKELY" needs several stable features agreeing.',
    '  "DIFFERENT_TREE_SUSPECTED" needs something that positively contradicts',
    '  it — a different setting, species or mature size. An absence of evidence',
    '  is "UNCERTAIN", not a contradiction.',
    '  "INSUFFICIENT_IMAGE" is for when the photograph itself cannot support a',
    '  comparison: too close, too dark, too blurred, or with no trunk and no',
    '  surroundings in frame.',
    '- identityConfidence: 0 to 1, how certain you are of that judgement.',
    '- identityEvidence: up to four short notes naming the specific features',
    '  you compared, each either supporting or contradicting.',
    '- treePresent: is a tree or sapling actually in frame in TODAY\'s photo?',
    '- growth: one of "grown", "unchanged", "smaller", "unclear" — how the tree',
    '  compares in size with the reference photo. Pruning and leaf loss make a',
    '  tree look smaller without it having shrunk; say so in healthEvidence.',
    '- health: one of "healthy", "needs_care", "damaged", "leafless_dormant",',
    '  "dead_suspected", "uncertain", describing TODAY\'s photo only.',
    '  Use "leafless_dormant" when the tree is bare of leaves but the trunk and',
    '  branches look like a living tree — that is the normal winter and dry',
    '  season state of many species, and is NOT the same as dead.',
    '  Use "dead_suspected" only when there is no sign of life in the structure',
    '  itself, or the tree is gone.',
    '- healthConfidence: 0 to 1.',
    '- healthEvidence: up to four short notes on leaves, stem, trunk, branches,',
    '  dryness, visible damage, or anything else you can actually see.',
    '- isRealPhoto: is TODAY\'s photo a photograph of a real scene, rather than',
    '  a photo of a screen, a printed picture, or a generated image?',
    '- concerns: short notes on anything that looks wrong. Empty if nothing.',
    '',
    'Use "UNCERTAIN", "INSUFFICIENT_IMAGE" and "uncertain" freely. Saying you',
    'cannot tell is a useful answer here; guessing is not. Nothing is refused on',
    'your answer alone — an uncertain one sends the submission to a person.',
    '',
    'Reply with ONLY a JSON object with exactly these keys: identity,',
    'identityConfidence, identityEvidence, treePresent, growth, health,',
    'healthConfidence, healthEvidence, isRealPhoto, concerns.',
    'No markdown, no commentary.',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Turns whatever came back into a usable comparison.
 *
 * Tolerant in the same way lib/vision.js is: a missing or malformed field
 * degrades to "unknown" rather than throwing, because a parse failure would
 * otherwise punish an honest member for a model's formatting.
 */
export function parseComparison(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(unfence(raw));
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const bool = (v) => (typeof v === 'boolean' ? v : null);
  const unit = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
  };
  const notes = (v) =>
    Array.isArray(v)
      ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 160)).slice(0, 4)
      : [];

  const verdict = String(data.identity ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');

  return {
    // An unrecognised verdict is UNCERTAIN, never a match: a model that answers
    // off-script must not be able to approve a payout.
    verdict: IDENTITY_VERDICTS.includes(verdict) ? verdict : 'UNCERTAIN',
    confidence: unit(data.identityConfidence),
    evidence: notes(data.identityEvidence),
    treePresent: bool(data.treePresent),
    growth: data.growth === undefined ? '' : normaliseGrowth(data.growth),
    health: normaliseHealth(data.health),
    healthConfidence: unit(data.healthConfidence),
    healthEvidence: notes(data.healthEvidence),
    isRealPhoto: bool(data.isRealPhoto),
    concerns: notes(data.concerns),
  };
}

/**
 * Maps a comparison onto what to do about it.
 *
 * One rule above the others: **an uncertain identity match is never approved
 * automatically.** `UNCERTAIN` and `INSUFFICIENT_IMAGE` both hold the
 * submission for a person, on every path. That is stricter than it was — there
 * used to be a middle tier that passed routine check-ins — and the cost is a
 * fuller review queue, which `vision.identity_uncertain_action` lets an operator
 * trade off with their eyes open. A recovery ignores that switch: nobody has
 * seen the tree for months, which is exactly where a substitution would be
 * slipped in.
 *
 * `DIFFERENT_TREE_SUSPECTED` holds for review rather than rejecting, unless
 * `vision.identity_hard_reject` is deliberately switched on. A year of growth
 * genuinely can read as a different tree, and refusing an honest member on a
 * model's say-so is worse than making them wait for a person.
 *
 * @returns {{action: 'approve'|'review'|'reject', reasons: string[], ...}}
 */
export function decideComparison(comparison, { config = {}, isRecovery = false } = {}) {
  if (!comparison) {
    return { action: 'approve', reasons: [], verdict: '', confidence: 0, health: '' };
  }

  const min = numOr(config['vision.identity_confidence_min'], 0.6);
  const hardReject = config['vision.identity_hard_reject'] === true;
  // Default 'review', which is the rule. 'approve' is an informed choice about
  // queue volume on routine check-ins only.
  const uncertainOnRoutine =
    String(config['vision.identity_uncertain_action'] ?? 'review') === 'approve'
      ? 'approve'
      : 'review';
  const reasons = [];

  const base = {
    verdict: comparison.verdict,
    confidence: comparison.confidence,
    health: comparison.health,
    healthConfidence: comparison.healthConfidence,
    growth: comparison.growth,
  };

  // A photo of a screen is fraud whatever the identity says, and it is the one
  // judgement a model makes reliably. Mirrors lib/vision.js.
  if (comparison.isRealPhoto === false && comparison.confidence >= min && hardReject) {
    return { ...base, action: 'reject', reasons: ['ai_screen_photo'] };
  }
  if (comparison.isRealPhoto === false) reasons.push('ai_screen_photo');

  if (comparison.treePresent === false) reasons.push('ai_no_tree_in_frame');

  switch (comparison.verdict) {
    case 'DIFFERENT_TREE_SUSPECTED':
      reasons.push('identity_different_tree');
      if (hardReject && comparison.confidence >= min) {
        return { ...base, action: 'reject', reasons: [...new Set(reasons)] };
      }
      break;

    case 'INSUFFICIENT_IMAGE':
      // Always held, and never on the operator's switch: this one has a remedy
      // the member can act on, so telling them is the useful outcome.
      reasons.push('identity_insufficient_image');
      break;

    case 'UNCERTAIN':
      if (isRecovery || uncertainOnRoutine === 'review') {
        reasons.push('identity_uncertain');
      }
      break;

    case 'SAME_TREE_LIKELY':
      // Even a likely match is only as good as the confidence behind it.
      if (comparison.confidence < min) reasons.push('identity_low_confidence');
      break;

    default:
      reasons.push('identity_uncertain');
  }

  // A condition that cannot be acted on automatically. Never a rejection: a
  // tree that looks dead still needs a person to confirm it, and a member who
  // honestly photographed a struggling tree has done nothing wrong. A leafless
  // tree is deliberately not here — out of season that is the normal state of a
  // living tree, and holding it would punish winter.
  if (needsReviewForHealth(comparison.health)) {
    reasons.push(
      comparison.health === 'dead_suspected' ? 'health_dead_suspected' : 'health_uncertain',
    );
  }

  return {
    ...base,
    action: reasons.length ? 'review' : 'approve',
    reasons: [...new Set(reasons)],
  };
}

/**
 * What to do when the comparison could not be made.
 *
 * Reuses `vision.on_unavailable` rather than inventing a second switch, so an
 * operator has one answer to "what happens when the model is down" instead of
 * two that can disagree. A recovery is the exception: it is held regardless,
 * because the whole point of a recovery check is that nobody has seen this
 * tree for months and an outage is not a reason to take it on trust.
 */
export function onComparisonUnavailable({ config = {}, isRecovery = false } = {}) {
  const hold =
    isRecovery || String(config['vision.on_unavailable'] ?? 'approve') === 'review';
  return {
    action: hold ? 'review' : 'approve',
    reasons: hold ? ['identity_unavailable'] : [],
    verdict: '',
    confidence: 0,
    health: '',
    healthConfidence: 0,
    growth: '',
  };
}

/**
 * Are these two photographs of the same tree?
 *
 * Used on the baseline set at registration, where the two frames are
 * deliberately of different sides of one tree. That makes the calibration
 * unusual and worth stating: **only a confident contradiction counts.**
 *
 * Asking "is this the same tree" of two deliberately different views is a
 * question the comparison is expected to struggle with — the trunk is at a
 * different angle, the background is entirely different, half the canopy is
 * out of frame. `UNCERTAIN` and `INSUFFICIENT_IMAGE` are the *normal* answers
 * here, and treating them as a problem would send almost every honest
 * registration to a review queue.
 *
 * What it does catch is the thing that matters: two photographs of two
 * genuinely different trees submitted as one tree's baseline. That corrupts the
 * permanent reference every later check-in is measured against, and it corrupts
 * it silently — every future comparison would then be against a photograph of
 * something else.
 *
 * @returns {Promise<{consistent: boolean, verdict: string, confidence: number,
 *                    reasons: string[], detail: string, checked: boolean}>}
 */
export async function checkBaselineConsistency({
  storage,
  bucketId,
  photoFileIds = [],
  speciesName = '',
  config = {},
  log = () => {},
}) {
  const none = { consistent: true, verdict: '', confidence: 0, reasons: [], detail: '', checked: false };

  if (config['vision.baseline_consistency'] === false) return none;
  if (photoFileIds.length < 2) return none;

  // Only the first pair. Every additional comparison is another model call, and
  // one contradiction in the set is enough to want a person to look.
  const [first, second] = photoFileIds;

  const { comparison, meta } = await comparePhotos({
    storage,
    bucketId,
    currentFileId: second,
    originalFileId: first,
    speciesName,
    isRecovery: false,
    config,
    log,
  });

  if (meta.status !== 'ok' || !comparison) {
    // Could not check. Not treated as a problem: the baseline is still
    // usable, and holding every registration during a provider outage would
    // punish members for something they cannot see or affect.
    return { ...none, checked: false, detail: meta.error ?? '' };
  }

  const min = numOr(config['vision.identity_confidence_min'], 0.6);
  const contradicted =
    comparison.verdict === 'DIFFERENT_TREE_SUSPECTED' && comparison.confidence >= min;

  return {
    consistent: !contradicted,
    verdict: comparison.verdict,
    confidence: comparison.confidence,
    reasons: contradicted ? ['baseline_angles_differ'] : [],
    detail: summariseComparison(comparison),
    checked: true,
  };
}

/**
 * Compact note stored on the row so a reviewer sees what the model compared.
 */
export function summariseComparison(comparison) {
  if (!comparison) return '';
  const parts = [
    `identity=${comparison.verdict}`,
    `conf=${comparison.confidence.toFixed(2)}`,
    `present=${comparison.treePresent ?? '?'}`,
    `real=${comparison.isRealPhoto ?? '?'}`,
    `health=${comparison.health || '?'}`,
    `healthConf=${comparison.healthConfidence.toFixed(2)}`,
  ];
  if (comparison.growth) parts.push(`growth=${comparison.growth}`);
  if (comparison.evidence.length) parts.push(`why=${comparison.evidence.join('; ')}`);
  if (comparison.healthEvidence.length) parts.push(`cond=${comparison.healthEvidence.join('; ')}`);
  if (comparison.concerns.length) parts.push(`concerns=${comparison.concerns.join('; ')}`);
  return parts.join(' ').slice(0, 1024);
}

/**
 * Downloads the reference photos and today's photo and asks the model to
 * compare them.
 *
 * The reference images come from storage with the server key, never from
 * anything the client sent, so a caller cannot nominate a convenient photo to
 * be compared against. Never throws; reports `status: 'unavailable'` instead,
 * and the caller applies [onComparisonUnavailable].
 */
export async function comparePhotos({
  storage,
  bucketId,
  currentFileId,
  originalFileId,
  previousFileId = '',
  speciesName = '',
  monthsSincePlanting = 0,
  missedPeriods = 0,
  isRecovery = false,
  config = {},
  log = () => {},
}) {
  const provider = resolveProvider();
  const model = String(config['vision.model'] || provider.defaultModel);
  const meta = {
    status: 'unavailable',
    provider: provider.name,
    model,
    latencyMs: 0,
    attempts: 0,
    error: '',
    comparedTo: '',
  };

  if (config['vision.identity_enabled'] === false || config['vision.ai_enabled'] === false) {
    meta.status = 'skipped';
    return { comparison: null, meta };
  }
  if (!currentFileId || !originalFileId) {
    // Nothing to compare against. A tree registered before the original photo
    // was kept, or a malformed call.
    meta.error = 'no reference photo';
    return { comparison: null, meta };
  }
  if (!modelKey()) {
    meta.error = `${provider.keyVar} not set`;
    log(`identity: ${meta.error}`);
    return { comparison: null, meta };
  }

  const timeoutMs = numOr(config['vision.timeout_ms'], 12000);
  const retryDelayMs = numOr(config['vision.retry_delay_ms'], 1200);
  const started = Date.now();

  // The previous approved photo is a bonus, not a requirement: on a tree's
  // first check-in there is not one yet, and on an old tree it may have been
  // removed. Only the original is load-bearing.
  const wanted = [originalFileId];
  if (previousFileId && previousFileId !== originalFileId) wanted.push(previousFileId);
  wanted.push(currentFileId);

  let payload;
  try {
    const images = [];
    for (const fileId of wanted) {
      try {
        const raw = new Uint8Array(await storage.getFileDownload(bucketId, fileId));
        images.push({ fileId, b64: Buffer.from(raw).toString('base64'), mime: mimeOf(raw) });
      } catch (e) {
        // Today's photo and the original are both essential; a missing
        // intermediate one simply drops out of the comparison.
        if (fileId === currentFileId || fileId === originalFileId) throw e;
        log(`identity: skipped unreadable reference ${fileId}: ${e.message}`);
      }
    }
    if (images.length < 2) throw new Error('fewer than two readable photos');

    meta.comparedTo = images
      .slice(0, images.length - 1)
      .map((i) => i.fileId)
      .join(',');

    payload = JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 1600,
      // See vision.js: an OpenRouter-only field, omitted elsewhere.
      ...(provider.isOpenRouter ? { reasoning: { enabled: false } } : {}),
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: buildComparePrompt({
                speciesName,
                monthsSincePlanting,
                missedPeriods,
                isRecovery,
              }),
            },
            ...images.map((i) => ({
              type: 'image_url',
              image_url: { url: `data:${i.mime};base64,${i.b64}` },
            })),
          ],
        },
      ],
    });
  } catch (e) {
    meta.error = `could not read photos: ${e.message}`;
    log(`identity: ${meta.error}`);
    return { comparison: null, meta };
  }

  const comparison = await requestCompletion({
    payload,
    model,
    timeoutMs,
    retryDelayMs,
    parse: parseComparison,
    meta,
    log,
  });

  meta.latencyMs = Date.now() - started;
  if (comparison) {
    meta.status = 'ok';
    meta.error = '';
  }
  return { comparison, meta };
}
