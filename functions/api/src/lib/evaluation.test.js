import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CATEGORIES,
  MIN_SAMPLE,
  formatRate,
  rate,
  report,
  scoreDetection,
  scoreIdentity,
} from './evaluation.js';

/** n cases of one shape, enough to clear the sample floor. */
const many = (n, shape) => Array.from({ length: n }, (_, i) => ({ ...shape, id: `c${i}` }));

// ---------------------------------------------------------------------------
// Refusing to state a number it does not have
// ---------------------------------------------------------------------------

test('a rate below the sample floor is withheld rather than printed', () => {
  const r = rate(4, 4);
  assert.equal(r.value, null);
  assert.equal(r.short, true);
  assert.equal(r.need, MIN_SAMPLE - 4);
  // Four out of four is 100%, and saying so would be the lie this prevents.
  assert.match(formatRate(r), /not measured/);
  assert.doesNotMatch(formatRate(r), /100/);
});

test('a rate at the floor is published', () => {
  const r = rate(15, MIN_SAMPLE);
  assert.equal(r.short, false);
  assert.equal(r.value, 15 / MIN_SAMPLE);
  assert.match(formatRate(r), /75\.0%/);
});

test('no cases at all is not zero per cent', () => {
  const r = rate(0, 0);
  assert.equal(r.value, null);
  assert.match(formatRate(r), /not measured/);
});

test('a missing rate formats without throwing', () => {
  assert.match(formatRate(null), /not measured/);
  assert.match(formatRate(undefined), /not measured/);
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

const sameCase = (verdict, over = {}) => ({ sameTree: true, verdict, category: 'mature', ...over });
const diffCase = (verdict, over = {}) => ({ sameTree: false, verdict, category: 'mature', ...over });

test('a false match is a different tree accepted, and nothing else', () => {
  const cases = [
    ...many(10, diffCase('SAME_TREE_LIKELY')),
    ...many(10, diffCase('DIFFERENT_TREE_SUSPECTED')),
  ];
  const s = scoreIdentity(cases);
  assert.equal(s.falseMatch.value, 0.5);
  assert.equal(s.falseMatch.n, 20);
});

test('an uncertain answer is counted as a referral, not as a right or wrong one', () => {
  // Folding referrals into either error rate would let the model dodge: answer
  // UNCERTAIN to everything and both rates read zero.
  const cases = [
    ...many(20, diffCase('UNCERTAIN')),
    ...many(20, diffCase('SAME_TREE_LIKELY')),
  ];
  const s = scoreIdentity(cases);
  // Only the twenty it was willing to decide count toward the error rate.
  assert.equal(s.falseMatch.n, 20);
  assert.equal(s.falseMatch.value, 1);
  // And the caution is reported as its own cost.
  assert.equal(s.referred.value, 0.5);
});

test('answering UNCERTAIN to everything scores no accuracy, not perfect accuracy', () => {
  const s = scoreIdentity([...many(20, sameCase('UNCERTAIN')), ...many(20, diffCase('UNCERTAIN'))]);
  assert.equal(s.falseMatch.value, null, 'nothing was decided, so there is no rate');
  assert.equal(s.recall.value, 0, 'and it recognised none of the real ones');
  assert.equal(s.referred.value, 1);
});

test('a false rejection is the real tree accused, and is tracked apart', () => {
  const cases = [
    ...many(5, sameCase('DIFFERENT_TREE_SUSPECTED')),
    ...many(15, sameCase('SAME_TREE_LIKELY')),
  ];
  const s = scoreIdentity(cases);
  assert.equal(s.falseReject.value, 0.25);
  assert.equal(s.recall.value, 0.75);
});

test('unusable photographs are counted so the cause of referrals is visible', () => {
  const s = scoreIdentity([
    ...many(10, sameCase('INSUFFICIENT_IMAGE')),
    ...many(10, sameCase('SAME_TREE_LIKELY')),
  ]);
  assert.equal(s.unusableImages.value, 0.5);
});

test('trees used to tune the prompt are excluded, and the exclusion is reported', () => {
  // Scoring a comparison on a tree whose photos shaped the prompt measures the
  // tuning, not the method.
  const cases = [
    ...many(20, diffCase('SAME_TREE_LIKELY', { split: 'train' })),
    ...many(20, diffCase('DIFFERENT_TREE_SUSPECTED', { split: 'test' })),
  ];
  const s = scoreIdentity(cases);
  assert.equal(s.cases, 20);
  assert.equal(s.excludedForTraining, 20);
  assert.equal(s.falseMatch.value, 0, 'the training failures did not flatter it');
});

test('every category is broken out, so a weakness cannot hide in the average', () => {
  // The system reads saplings perfectly and mature trees not at all. The
  // average is respectable, and the average is what gets quoted.
  const cases = [
    ...many(20, diffCase('DIFFERENT_TREE_SUSPECTED', { category: 'sapling' })),
    ...many(20, diffCase('SAME_TREE_LIKELY', { category: 'mature' })),
  ];
  const s = scoreIdentity(cases);
  assert.equal(s.falseMatch.value, 0.5, 'the flattering overall figure');
  assert.equal(s.byCategory.sapling.falseMatch.value, 0);
  assert.equal(s.byCategory.mature.falseMatch.value, 1, 'and the truth underneath it');
});

test('a category with no cases reads as absent, not as perfect', () => {
  const s = scoreIdentity(many(20, diffCase('DIFFERENT_TREE_SUSPECTED', { category: 'sapling' })));
  assert.equal(s.byCategory.old.cases, 0);
  assert.equal(s.byCategory.old.falseMatch.value, null);
  for (const c of CATEGORIES) assert.ok(s.byCategory[c], c);
});

test('scoring nothing produces no rates and does not throw', () => {
  const s = scoreIdentity([]);
  assert.equal(s.cases, 0);
  assert.equal(s.falseMatch.value, null);
  assert.equal(s.recall.value, null);
});

// ---------------------------------------------------------------------------
// Detection, species and condition
// ---------------------------------------------------------------------------

const det = (expected, observed, over = {}) => ({ expected, observed, category: 'mature', ...over });

test('detection is scored in both directions', () => {
  const s = scoreDetection([
    ...many(10, det({ isPlant: true }, { isPlant: true })),
    ...many(10, det({ isPlant: true }, { isPlant: false })),
    ...many(20, det({ isPlant: false }, { isPlant: true })),
  ]);
  assert.equal(s.detection.value, 0.5, 'half the real trees were seen');
  assert.equal(s.falsePositiveDetection.value, 1, 'and it saw a tree in every wall');
});

test('an admitted Unknown species counts as honest, not as a hit', () => {
  // For this programme a declared Unknown is a correct outcome: a wrong species
  // is recorded against the tree for its whole life.
  const s = scoreDetection([
    ...many(10, det({ species: 'Neem' }, { species: 'Neem' })),
    ...many(5, det({ species: 'Neem' }, { species: '' })),
    ...many(5, det({ species: 'Neem' }, { species: 'Mango' })),
  ]);
  assert.equal(s.speciesExact.value, 0.5, 'half identified');
  assert.equal(s.speciesHonest.value, 0.75, 'three quarters either right or honest');
  assert.equal(s.speciesWrong.value, 0.25, 'and a quarter stated and wrong');
});

test('species matching ignores case and padding', () => {
  const s = scoreDetection(many(20, det({ species: 'Neem' }, { species: '  neem ' })));
  assert.equal(s.speciesExact.value, 1);
});

test('a dormant tree read as dead is singled out', () => {
  // The confusion with the worst consequence: it ends a member's earning on a
  // tree that is about to come back into leaf.
  const s = scoreDetection([
    ...many(5, det({ health: 'leafless_dormant' }, { health: 'dead_suspected' })),
    ...many(15, det({ health: 'leafless_dormant' }, { health: 'leafless_dormant' })),
  ]);
  assert.equal(s.dormantReadAsDead.value, 0.25);
  assert.equal(s.health.value, 0.75);
});

test('maturity is scored, because that is what sapling bias would show up in', () => {
  const s = scoreDetection([
    ...many(10, det({ maturity: 'sapling' }, { maturity: 'sapling' })),
    ...many(10, det({ maturity: 'old' }, { maturity: 'sapling' })),
  ]);
  assert.equal(s.maturity.value, 0.5);
});

test('training rows are excluded here too', () => {
  const s = scoreDetection([
    ...many(20, det({ isPlant: true }, { isPlant: false }, { split: 'train' })),
    ...many(20, det({ isPlant: true }, { isPlant: true }, { split: 'test' })),
  ]);
  assert.equal(s.detection.value, 1);
  assert.equal(s.excludedForTraining, 20);
});

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

test('a thin category is named as unmeasured rather than quietly omitted', () => {
  const identity = scoreIdentity([
    ...many(20, diffCase('DIFFERENT_TREE_SUSPECTED', { category: 'mature' })),
    ...many(3, diffCase('SAME_TREE_LIKELY', { category: 'old' })),
  ]);
  const r = report({ workflow: 'EXISTING_TREE_REGISTRATION', identity, detection: scoreDetection([]) });

  assert.ok(r.caveats.some((c) => c.includes('old')), 'the thin category is named');
  assert.ok(r.caveats.some((c) => c.includes('sapling')), 'the absent ones too');
});

test('the report never claims the system can identify trees', () => {
  // However good the numbers are. That takes field testing over seasons.
  const identity = scoreIdentity(many(200, diffCase('DIFFERENT_TREE_SUSPECTED')));
  const detection = scoreDetection(many(200, det({ isPlant: true, species: 'Neem' }, { isPlant: true, species: 'Neem' })));
  const r = report({ workflow: 'EXISTING_TREE_REGISTRATION', identity, detection });

  const prose = [...r.claims, ...r.caveats].join(' ').toLowerCase();
  assert.ok(prose.includes('not a claim that the system can identify'));
  assert.ok(prose.includes('field testing'));
  for (const word of ['reliably identifies', 'proven', 'guaranteed']) {
    assert.ok(!prose.includes(word), word);
  }
});

test('the caveat survives a perfect score', () => {
  const identity = scoreIdentity([
    ...many(100, diffCase('DIFFERENT_TREE_SUSPECTED')),
    ...many(100, sameCase('SAME_TREE_LIKELY')),
  ]);
  assert.equal(identity.falseMatch.value, 0);
  assert.equal(identity.recall.value, 1);
  const r = report({ workflow: 'NEW_TREE_PLANTING', identity, detection: scoreDetection([]) });
  assert.ok(r.caveats.length > 0, 'a perfect score is still a sample, not a proof');
});

test('an unrecognised workflow is called out', () => {
  const r = report({ workflow: 'SOMETHING_ELSE', identity: scoreIdentity([]), detection: scoreDetection([]) });
  assert.ok(r.caveats.some((c) => c.includes('SOMETHING_ELSE')));
});

test('the two workflows are reported separately', () => {
  const a = report({ workflow: 'NEW_TREE_PLANTING', identity: scoreIdentity([]), detection: scoreDetection([]) });
  const b = report({ workflow: 'EXISTING_TREE_REGISTRATION', identity: scoreIdentity([]), detection: scoreDetection([]) });
  assert.equal(a.workflow, 'NEW_TREE_PLANTING');
  assert.equal(b.workflow, 'EXISTING_TREE_REGISTRATION');
});
