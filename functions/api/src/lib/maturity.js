/**
 * Where a tree came from, and roughly how old it looks.
 *
 * Dhara began as a planting programme, and that assumption was baked into the
 * photo check: the prompt told the model "this is a newly planted sapling, so
 * freshly disturbed soil is expected" and asked it whether the ground had been
 * recently dug. Pointed at a thirty-year-old peepal that question is not merely
 * useless, it is actively misleading — the honest answer is "no", which read as
 * a failed planting check.
 *
 * So a tree now says which of two things it is, and the checks follow from that.
 *
 * Strings rather than Appwrite enums, for the reason given in health.js: an
 * enum attribute cannot be widened in place, and `provision.mjs` treats an
 * existing attribute as done, so a seventh stage added later would silently
 * never appear on an already-provisioned project and then fail every write.
 */

/**
 * How the tree entered the programme.
 *
 *   planted   The member planted it and photographed the planting. Earns the
 *             planting credit.
 *   existing  The tree was already standing when the member registered it.
 *             Earns nothing for the registration — see §6 of the reward rules
 *             and `tree.register_credits`.
 *
 * Deliberately not inferred from the photograph. Whether a sapling was planted
 * by this member ten minutes ago or by somebody else last year is not reliably
 * visible, so it is a declaration, and the credit rules are built so that
 * declaring the profitable one is checked rather than trusted.
 */
export const TREE_ORIGINS = ['planted', 'existing'];

export const DEFAULT_ORIGIN = 'planted';

export function normaliseOrigin(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (TREE_ORIGINS.includes(raw)) return raw;
  // Anything unrecognised falls to `planted`, which is the stricter of the two:
  // it demands planting evidence. Falling to `existing` would let a malformed
  // request skip that check.
  return DEFAULT_ORIGIN;
}

/**
 * Roughly how old the tree looks, from the photograph.
 *
 * Coarse on purpose. A photograph supports "sapling or mature tree" far better
 * than it supports an age in years, and a programme that paid out on an
 * estimated age would be inviting an argument it could not win. This is used to
 * pick the right questions to ask about a tree, and to make the evaluation
 * harness able to report accuracy per category — so a system that works on
 * saplings and fails on old trees is visible rather than averaged away.
 */
export const MATURITY_STAGES = [
  // Newly planted or very young: a thin single stem, often staked, usually
  // under about knee to waist height.
  'sapling',
  // Established but still clearly growing: a defined trunk, a small canopy.
  'young',
  // Full-sized for its species: a thick trunk, a developed canopy.
  'mature',
  // Full-sized with age showing: heavy or hollowed trunk, dead limbs,
  // extensive branch structure.
  'old',
  // The photograph does not support a judgement.
  'unknown',
];

export function normaliseMaturity(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return '';
  if (MATURITY_STAGES.includes(raw)) return raw;

  const aliases = {
    seedling: 'sapling',
    sapling_tree: 'sapling',
    new: 'sapling',
    juvenile: 'young',
    adolescent: 'young',
    immature: 'young',
    adult: 'mature',
    full_grown: 'mature',
    fullgrown: 'mature',
    established: 'mature',
    ancient: 'old',
    veteran: 'old',
    aged: 'old',
    elderly: 'old',
  };
  return aliases[raw] ?? 'unknown';
}

/** Stages at which planting evidence could plausibly still be visible. */
export const PLANTABLE_STAGES = ['sapling', 'young'];

/**
 * Whether a declared origin and an observed stage can both be true.
 *
 * A member claiming to have just planted a mature tree is the one combination
 * worth questioning: nobody plants a full-grown peepal, so either the origin is
 * wrong or the photograph is of somebody else's tree. It routes to a person
 * rather than being refused, because transplanting a well-grown sapling is a
 * real thing people do and an honest member should not lose a tree to a model's
 * size estimate.
 */
export function originMatchesStage(origin, stage) {
  const o = normaliseOrigin(origin);
  const s = normaliseMaturity(stage);
  if (o !== 'planted') return true;
  if (!s || s === 'unknown') return true;
  return PLANTABLE_STAGES.includes(s);
}

/** What the member sees for each stage. */
export function maturityLabel(stage) {
  switch (normaliseMaturity(stage)) {
    case 'sapling':
      return 'Sapling';
    case 'young':
      return 'Young tree';
    case 'mature':
      return 'Mature tree';
    case 'old':
      return 'Old tree';
    case 'unknown':
      return 'Age unclear';
    default:
      return '';
  }
}

/**
 * The species code used when nothing can be identified.
 *
 * `other` already exists in the seeded catalogue ("Other", sort order 999) with
 * a conservative CO2 figure, so an unidentified tree has somewhere to go
 * without inventing a row. Returning this rather than guessing is the point:
 * the brief asks for species *or* Unknown, and a wrong species silently
 * inflates the CO2 credited for that tree for its whole life.
 */
export const UNKNOWN_SPECIES_CODE = 'other';

export const isUnknownSpecies = (code) =>
  !code || String(code).trim().toLowerCase() === UNKNOWN_SPECIES_CODE;
