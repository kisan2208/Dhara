/**
 * The vocabulary for a tree's observed condition.
 *
 * Stored as a plain string rather than an Appwrite enum on purpose: an enum
 * attribute cannot be widened in place, so adding a sixth label later would
 * fail to write on every project provisioned before that change. Validation
 * lives here instead, where it can grow.
 *
 * The labels are deliberately about what a photograph can show. Nothing here
 * claims to know whether a tree is dead — `dead_suspected` is a request for a
 * closer look, not a finding, and only an audited admin decision writes the
 * `dead` tree status.
 */

export const HEALTH_STATUSES = [
  // Foliage and structure look sound.
  'healthy',
  // Alive but struggling: wilting, yellowing, dry soil, visible neglect.
  'needs_care',
  // Physical harm: broken stem, stripped bark, browsing, fire or flood damage.
  'damaged',
  // Bare of leaves, but with the structure of a living tree — the normal
  // winter state of a deciduous tree, and of several Indian species in the dry
  // season. Kept separate from `dead_suspected` because conflating them is the
  // single most damaging mistake available here: a leafless neem in February
  // would be written off as dead, ending a member's earning on a tree that is
  // about to come back into leaf.
  //
  // Telling dormancy and death apart from one photograph is genuinely
  // unreliable, which is why neither label is ever acted on automatically: this
  // one earns, that one goes to a person.
  'leafless_dormant',
  // No living foliage visible, no sign of life in the structure, or the tree
  // appears to be gone. Never acted on by itself — it routes to a person.
  'dead_suspected',
  // The photo cannot support any of the above.
  'uncertain',
];

/** What a member may report about their own tree, in the app's own words. */
export const USER_CONDITIONS = [
  'healthy',
  'needs_care',
  'damaged',
  'leafless_dormant',
  'dead_suspected',
];

/**
 * Conditions that must never be acted on automatically.
 *
 * `dead_suspected` because writing off a tree on one ambiguous frame is the
 * single most damaging mistake this system could make — it would end a
 * member's earning on a tree that is merely leafless in winter.
 * `uncertain` because an unreadable photo is not evidence of anything.
 */
export const HEALTH_NEEDS_REVIEW = ['dead_suspected', 'uncertain'];

export function isHealthStatus(value) {
  return HEALTH_STATUSES.includes(String(value ?? ''));
}

/**
 * Coerces whatever arrived into a label this system recognises.
 *
 * Returns `''` for nothing at all, which readers treat as "never assessed" —
 * distinct from `uncertain`, which means a look was taken and settled nothing.
 */
export function normaliseHealth(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return '';
  if (isHealthStatus(raw)) return raw;

  // Common near-misses from a language model asked for one of six words.
  const aliases = {
    good: 'healthy',
    fine: 'healthy',
    thriving: 'healthy',
    alive: 'healthy',
    poor: 'needs_care',
    stressed: 'needs_care',
    unhealthy: 'needs_care',
    dying: 'needs_care',
    wilting: 'needs_care',
    broken: 'damaged',
    // Bare of leaves is dormancy unless there is more to go on. Mapping these
    // to `dead_suspected` would make winter look like a die-off.
    leafless: 'leafless_dormant',
    bare: 'leafless_dormant',
    dormant: 'leafless_dormant',
    defoliated: 'leafless_dormant',
    deciduous: 'leafless_dormant',
    dead: 'dead_suspected',
    deceased: 'dead_suspected',
    missing: 'dead_suspected',
    gone: 'dead_suspected',
    unknown: 'uncertain',
    unclear: 'uncertain',
  };
  return aliases[raw] ?? 'uncertain';
}

export function needsReviewForHealth(status) {
  return HEALTH_NEEDS_REVIEW.includes(normaliseHealth(status));
}

/**
 * Strict version, for a value a person chose from a fixed list.
 *
 * Returns `''` for anything unrecognised instead of guessing. [normaliseHealth]
 * is deliberately forgiving because it reads a language model's answer, where
 * refusing an off-script word would cost an honest member their check-in. An
 * administrator picking from five options is the opposite case: an unrecognised
 * value there means a broken client, and quietly turning it into `uncertain`
 * would overwrite a sound reading with a meaningless one.
 *
 * Case and separators are still tolerated, so "Needs Care" is accepted.
 */
export function exactHealth(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return isHealthStatus(raw) ? raw : '';
}

/** A short sentence a member can read, for each label. */
export function healthMessage(status) {
  switch (normaliseHealth(status)) {
    case 'healthy':
      return 'Looking healthy.';
    case 'needs_care':
      return 'This tree looks like it needs some care.';
    case 'damaged':
      return 'This tree looks damaged.';
    case 'leafless_dormant':
      return 'Bare of leaves, which is normal out of season. The trunk and '
        + 'branches look like a living tree.';
    case 'dead_suspected':
      return 'We could not see signs of life. Someone will review the photo '
        + 'before anything changes.';
    case 'uncertain':
      return 'We could not read the condition from this photo.';
    default:
      return '';
  }
}
