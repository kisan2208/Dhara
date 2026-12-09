/**
 * Measuring whether any of the photo checks actually work.
 *
 * None of this trains anything. There is no model to train in this repository:
 * the photo checks are prompts sent to a hosted general-purpose vision model,
 * and Google's pretrained ML Kit labeller on the device. This module is the
 * apparatus for finding out how well that performs — and it is built so that
 * the answer can be unflattering.
 *
 * Three design choices make it honest rather than reassuring:
 *
 *   A floor on sample size. A rate computed from four examples is noise with a
 *   percent sign on it. Below [MIN_SAMPLE] the figure is withheld and the
 *   shortfall is reported instead, so a thin category reads as "not measured"
 *   rather than as 100%.
 *
 *   No headline without the breakdown. Every rate is reported per tree
 *   category as well as overall. A system that reads saplings well and mature
 *   trees badly has a respectable average, and that average is the thing most
 *   likely to be quoted — so [report] refuses to produce an overall figure
 *   without the per-category figures beside it.
 *
 *   Held-out identities only. Scoring a comparison on a tree whose photographs
 *   were used to tune the prompt measures the tuning, not the method. Rows
 *   marked `split: 'train'` are excluded from every rate and counted
 *   separately.
 *
 * The one number that matters most is the false match rate: a different tree
 * accepted as the registered one. That is the failure that pays credits for a
 * tree nobody is looking after, and it is reported first and never averaged
 * into a combined "accuracy".
 */

/**
 * Fewest observations before a rate is published.
 *
 * Twenty is not a statistical guarantee; it is the point below which the figure
 * is obviously meaningless. The same instinct as the five-member floor on the
 * impact report: better to say nothing than to say something unsupported.
 */
export const MIN_SAMPLE = 20;

/** The categories a result is broken down by, so no weakness hides in an average. */
export const CATEGORIES = ['sapling', 'young', 'mature', 'old', 'unknown'];

/** The two workflows, scored apart because they are different problems. */
export const WORKFLOWS = ['NEW_TREE_PLANTING', 'EXISTING_TREE_REGISTRATION'];

/**
 * A rate, or an honest refusal to state one.
 *
 * `{ value: null, n, short: true }` means "not enough to say". Callers print the
 * shortfall; nobody prints `null` as a zero.
 */
export function rate(hits, n, { minSample = MIN_SAMPLE } = {}) {
  const total = Math.max(0, Math.round(n));
  const good = Math.max(0, Math.round(hits));
  if (total < minSample) {
    return { value: null, n: total, hits: good, short: true, need: minSample - total };
  }
  return { value: total === 0 ? null : good / total, n: total, hits: good, short: false, need: 0 };
}

/** Formats a rate for a person, without ever inventing a number. */
export function formatRate(r) {
  if (!r || r.short) {
    return `not measured (${r?.n ?? 0} of ${MIN_SAMPLE} needed)`;
  }
  if (r.value === null) return 'not measured (no cases)';
  return `${(r.value * 100).toFixed(1)}% (${r.hits}/${r.n})`;
}

/**
 * Scores the same-tree comparison.
 *
 * Each case is `{ sameTree: boolean, verdict, category, split }` where verdict
 * is one of the four identity answers.
 *
 * The two error rates are kept apart because they cost different things:
 *
 *   falseMatch   A different tree accepted as the registered one. This pays
 *                credits for a tree nobody is tending, and it is the failure
 *                the whole check exists to prevent.
 *   falseReject  The real tree called a different one. This accuses an honest
 *                member, and sends them to a review queue.
 *
 * Both are computed over decided cases only. An UNCERTAIN answer is neither
 * right nor wrong — it is a referral to a person — so folding it into either
 * rate would flatter the model by letting it dodge. It is reported as
 * `referred`, which is the operational cost of the caution.
 */
export function scoreIdentity(cases = [], { minSample = MIN_SAMPLE } = {}) {
  const held = cases.filter((c) => c.split !== 'train');
  const trained = cases.length - held.length;

  const same = held.filter((c) => c.sameTree === true);
  const different = held.filter((c) => c.sameTree === false);

  const likely = (c) => c.verdict === 'SAME_TREE_LIKELY';
  const suspected = (c) => c.verdict === 'DIFFERENT_TREE_SUSPECTED';
  const decided = (c) => likely(c) || suspected(c);
  const unusable = (c) => c.verdict === 'INSUFFICIENT_IMAGE';

  const sameDecided = same.filter(decided);
  const diffDecided = different.filter(decided);

  const out = {
    // Of the different-tree pairs the check was willing to decide, how many it
    // got wrong in the dangerous direction.
    falseMatch: rate(diffDecided.filter(likely).length, diffDecided.length, { minSample }),
    falseReject: rate(sameDecided.filter(suspected).length, sameDecided.length, { minSample }),
    // Of all same-tree pairs, how many it recognised outright.
    recall: rate(same.filter(likely).length, same.length, { minSample }),
    referred: rate(held.filter((c) => !decided(c)).length, held.length, { minSample }),
    unusableImages: rate(held.filter(unusable).length, held.length, { minSample }),
    cases: held.length,
    excludedForTraining: trained,
    byCategory: {},
  };

  for (const category of CATEGORIES) {
    const inCat = held.filter((c) => (c.category ?? 'unknown') === category);
    const catSame = inCat.filter((c) => c.sameTree === true);
    const catDiff = inCat.filter((c) => c.sameTree === false).filter(decided);
    out.byCategory[category] = {
      falseMatch: rate(catDiff.filter(likely).length, catDiff.length, { minSample }),
      recall: rate(catSame.filter(likely).length, catSame.length, { minSample }),
      cases: inCat.length,
    };
  }

  return out;
}

/**
 * Scores what a single photograph was read as.
 *
 * Each case is `{ expected: {...}, observed: {...}, category, split }`.
 *
 * Species is scored two ways on purpose. `speciesExact` counts only a correct
 * identification; `speciesHonest` also counts an admitted "I cannot tell",
 * because for this programme a declared Unknown is a *correct* outcome — a
 * wrong species is recorded against the tree for its whole life and inflates
 * the CO2 credited for it. A check that says Unknown half the time is doing its
 * job; one that guesses wrong half the time is doing damage.
 */
export function scoreDetection(cases = [], { minSample = MIN_SAMPLE } = {}) {
  const held = cases.filter((c) => c.split !== 'train');

  const treePresent = held.filter((c) => c.expected?.isPlant === true);
  const noTree = held.filter((c) => c.expected?.isPlant === false);
  const withSpecies = held.filter((c) => c.expected?.species);
  const withHealth = held.filter((c) => c.expected?.health);
  const withMaturity = held.filter((c) => c.expected?.maturity);

  const sameSpecies = (c) =>
    String(c.observed?.species ?? '').trim().toLowerCase() ===
    String(c.expected?.species ?? '').trim().toLowerCase();
  const saidUnknown = (c) => !String(c.observed?.species ?? '').trim();

  return {
    // Did it see a tree at all? Scored both ways: missing a real tree refuses
    // an honest member, and seeing one in a photo of a wall pays for nothing.
    detection: rate(treePresent.filter((c) => c.observed?.isPlant === true).length, treePresent.length, { minSample }),
    falsePositiveDetection: rate(noTree.filter((c) => c.observed?.isPlant === true).length, noTree.length, { minSample }),
    speciesExact: rate(withSpecies.filter(sameSpecies).length, withSpecies.length, { minSample }),
    speciesHonest: rate(
      withSpecies.filter((c) => sameSpecies(c) || saidUnknown(c)).length,
      withSpecies.length,
      { minSample },
    ),
    speciesWrong: rate(
      withSpecies.filter((c) => !sameSpecies(c) && !saidUnknown(c)).length,
      withSpecies.length,
      { minSample },
    ),
    health: rate(
      withHealth.filter((c) => c.observed?.health === c.expected?.health).length,
      withHealth.length,
      { minSample },
    ),
    // The confusion that matters: a living tree out of leaf read as dead.
    dormantReadAsDead: rate(
      withHealth.filter(
        (c) => c.expected?.health === 'leafless_dormant' && c.observed?.health === 'dead_suspected',
      ).length,
      withHealth.filter((c) => c.expected?.health === 'leafless_dormant').length,
      { minSample },
    ),
    maturity: rate(
      withMaturity.filter((c) => c.observed?.maturity === c.expected?.maturity).length,
      withMaturity.length,
      { minSample },
    ),
    cases: held.length,
    excludedForTraining: cases.length - held.length,
    byCategory: Object.fromEntries(
      CATEGORIES.map((category) => {
        const inCat = held.filter((c) => (c.category ?? 'unknown') === category);
        const catPresent = inCat.filter((c) => c.expected?.isPlant === true);
        const catSpecies = inCat.filter((c) => c.expected?.species);
        const catHealth = inCat.filter((c) => c.expected?.health);
        return [
          category,
          {
            detection: rate(catPresent.filter((c) => c.observed?.isPlant === true).length, catPresent.length, { minSample }),
            speciesExact: rate(catSpecies.filter(sameSpecies).length, catSpecies.length, { minSample }),
            health: rate(
              catHealth.filter((c) => c.observed?.health === c.expected?.health).length,
              catHealth.length,
              { minSample },
            ),
            cases: inCat.length,
          },
        ];
      }),
    ),
  };
}

/**
 * Assembles a report for one workflow, and states plainly what it does not know.
 *
 * `claims` is deliberately conservative: it says what the numbers support, and
 * `caveats` says what they do not. The one thing it will never emit is a claim
 * that the system can identify trees reliably — that takes field testing with
 * real members and real trees over seasons, which no figure computed here can
 * stand in for.
 */
export function report({ workflow, identity, detection, minSample = MIN_SAMPLE } = {}) {
  const caveats = [];
  const claims = [];

  if (!WORKFLOWS.includes(workflow)) caveats.push(`Unrecognised workflow "${workflow}".`);

  const thin = [];
  for (const [name, r] of Object.entries(identity?.byCategory ?? {})) {
    if (r.cases > 0 && r.falseMatch.short) thin.push(name);
  }
  if (thin.length) {
    caveats.push(
      `Too few held-out comparisons to state a false match rate for: ${thin.join(', ')}. `
        + `Each needs ${minSample}.`,
    );
  }
  const missing = CATEGORIES.filter((c) => (identity?.byCategory?.[c]?.cases ?? 0) === 0);
  if (missing.length) {
    caveats.push(
      `No comparisons at all for: ${missing.join(', ')}. `
        + 'A result covering only some categories says nothing about the others.',
    );
  }

  if (identity?.excludedForTraining) {
    claims.push(
      `${identity.excludedForTraining} comparison(s) excluded as prompt-tuning data; `
        + `${identity.cases} scored.`,
    );
  }

  const fm = identity?.falseMatch;
  if (fm && !fm.short && fm.value !== null) {
    claims.push(`False match rate on held-out identities: ${formatRate(fm)}.`);
  }
  const sw = detection?.speciesWrong;
  if (sw && !sw.short && sw.value !== null) {
    claims.push(`Species stated and wrong: ${formatRate(sw)}.`);
  }

  // Never removable, whatever the numbers say.
  caveats.push(
    'These figures describe a general-purpose vision model answering a prompt, '
      + 'on this sample. They are not a claim that the system can identify any '
      + 'given tree, and nothing here substitutes for field testing with real '
      + 'members, real trees and a full year of seasons.',
  );

  return { workflow, identity, detection, claims, caveats, minSample };
}
