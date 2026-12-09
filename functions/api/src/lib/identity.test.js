import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  IDENTITY_CAVEAT,
  IDENTITY_LABELS,
  IDENTITY_VERDICTS,
  buildComparePrompt,
  comparePhotos,
  decideComparison,
  onComparisonUnavailable,
  parseComparison,
  summariseComparison,
} from './identity.js';
import {
  HEALTH_STATUSES,
  exactHealth,
  healthMessage,
  isHealthStatus,
  needsReviewForHealth,
  normaliseHealth,
} from './health.js';
import { JPEG, fakeStorage } from './fake_appwrite.js';

const good = {
  identity: 'SAME_TREE_LIKELY',
  identityConfidence: 0.9,
  identityEvidence: ['same forked trunk', 'same kerb behind it'],
  treePresent: true,
  health: 'healthy',
  healthConfidence: 0.85,
  healthEvidence: ['full green canopy'],
  isRealPhoto: true,
  concerns: [],
};

const comparison = (over = {}) => parseComparison({ ...good, ...over });

// ---------------------------------------------------------------------------
// Health vocabulary
// ---------------------------------------------------------------------------

test('the six health labels are the ones the schema documents', () => {
  assert.deepEqual(HEALTH_STATUSES, [
    'healthy', 'needs_care', 'damaged', 'leafless_dormant', 'dead_suspected', 'uncertain',
  ]);
  for (const s of HEALTH_STATUSES) assert.ok(isHealthStatus(s));
  assert.equal(isHealthStatus('splendid'), false);
});

test('nothing at all is distinct from uncertain', () => {
  // '' means never assessed; 'uncertain' means a look was taken and settled
  // nothing. The UI says different things for each.
  assert.equal(normaliseHealth(''), '');
  assert.equal(normaliseHealth(null), '');
  assert.equal(normaliseHealth(undefined), '');
  assert.equal(normaliseHealth('uncertain'), 'uncertain');
});

test('a model answering off-script is mapped, not trusted blindly', () => {
  assert.equal(normaliseHealth('Healthy'), 'healthy');
  assert.equal(normaliseHealth('NEEDS CARE'), 'needs_care');
  assert.equal(normaliseHealth('needs-care'), 'needs_care');
  assert.equal(normaliseHealth('thriving'), 'healthy');
  assert.equal(normaliseHealth('wilting'), 'needs_care');
  assert.equal(normaliseHealth('broken'), 'damaged');
  // "dead" from a model is only ever a suspicion.
  assert.equal(normaliseHealth('dead'), 'dead_suspected');
  assert.equal(normaliseHealth('gone'), 'dead_suspected');
  // Anything unrecognised is uncertain, never a confident label.
  assert.equal(normaliseHealth('purple'), 'uncertain');
  assert.equal(normaliseHealth(42), 'uncertain');
});

test('bare of leaves is dormancy, not death', () => {
  // The single most damaging confusion available: a leafless neem in February
  // read as dead would end a member's earning on a tree about to come back
  // into leaf.
  for (const word of ['leafless', 'bare', 'dormant', 'defoliated', 'deciduous']) {
    assert.equal(normaliseHealth(word), 'leafless_dormant', word);
  }
  assert.notEqual(normaliseHealth('leafless'), 'dead_suspected');
  // And it earns, where a suspected death does not.
  assert.equal(needsReviewForHealth('leafless_dormant'), false);
  assert.equal(needsReviewForHealth('dead_suspected'), true);
});

test('only a suspected death or an unreadable photo forces a review', () => {
  assert.equal(needsReviewForHealth('dead_suspected'), true);
  assert.equal(needsReviewForHealth('uncertain'), true);
  assert.equal(needsReviewForHealth('healthy'), false);
  assert.equal(needsReviewForHealth('needs_care'), false);
  assert.equal(needsReviewForHealth('damaged'), false);
});

test('the strict reader refuses what the forgiving one would guess at', () => {
  // A reviewer picks from five options; an unrecognised value there is a
  // broken client, not something to coerce into "uncertain" and overwrite a
  // sound reading with.
  for (const s of HEALTH_STATUSES) assert.equal(exactHealth(s), s);
  assert.equal(exactHealth('Needs Care'), 'needs_care', 'case and spacing are still fine');
  assert.equal(exactHealth('needs-care'), 'needs_care');
  for (const bad of ['splendid', 'dead', 'thriving', '', null, undefined, 42, 'DEAD!!']) {
    assert.equal(exactHealth(bad), '', String(bad));
  }
  // The forgiving one, by contrast, maps rather than refuses.
  assert.equal(normaliseHealth('thriving'), 'healthy');
  assert.equal(normaliseHealth('splendid'), 'uncertain');
});

test('every health label has a sentence a member can read', () => {
  for (const s of HEALTH_STATUSES) assert.ok(healthMessage(s).length > 0, s);
  assert.equal(healthMessage(''), '');
});

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

test('a well-formed answer is read in full', () => {
  const c = comparison();
  assert.equal(c.verdict, 'SAME_TREE_LIKELY');
  assert.equal(c.confidence, 0.9);
  assert.deepEqual(c.evidence, ['same forked trunk', 'same kerb behind it']);
  assert.equal(c.treePresent, true);
  assert.equal(c.health, 'healthy');
  assert.equal(c.isRealPhoto, true);
});

test('markdown-fenced JSON is accepted', () => {
  const c = parseComparison('```json\n{"identity":"UNCERTAIN","identityConfidence":0.5}\n```');
  assert.equal(c.verdict, 'UNCERTAIN');
  assert.equal(c.confidence, 0.5);
});

test('an unrecognised verdict is UNCERTAIN, never a match', () => {
  // A model that answers off-script must not be able to approve a payout.
  for (const bad of ['definitely', 'yes', 'same', '', null, 42, 'LIKELY_ISH']) {
    assert.equal(parseComparison({ identity: bad }).verdict, 'UNCERTAIN', String(bad));
  }
});

test('the verdict is case and separator insensitive for the words it knows', () => {
  assert.equal(parseComparison({ identity: 'same_tree_likely' }).verdict, 'SAME_TREE_LIKELY');
  assert.equal(parseComparison({ identity: ' Different-Tree-Suspected ' }).verdict, 'DIFFERENT_TREE_SUSPECTED');
  assert.equal(parseComparison({ identity: 'insufficient image' }).verdict, 'INSUFFICIENT_IMAGE');
});

test('the four verdicts are exactly the ones the requirement names', () => {
  assert.deepEqual(IDENTITY_VERDICTS, [
    'SAME_TREE_LIKELY', 'DIFFERENT_TREE_SUSPECTED', 'UNCERTAIN', 'INSUFFICIENT_IMAGE',
  ]);
  // Every one has wording for a person, and none of it claims the model
  // identified the tree.
  for (const v of IDENTITY_VERDICTS) {
    assert.ok(IDENTITY_LABELS[v], v);
    assert.doesNotMatch(IDENTITY_LABELS[v].toLowerCase(), /\bproven\b|\bconfirmed\b|\bidentified\b/, v);
  }
  assert.match(IDENTITY_CAVEAT, /evidence, not proof/);
});

test('growth is read, and an off-script word is unclear rather than invented', () => {
  assert.equal(parseComparison({ ...good, growth: 'grown' }).growth, 'grown');
  assert.equal(parseComparison({ ...good, growth: 'taller' }).growth, 'grown');
  assert.equal(parseComparison({ ...good, growth: 'pruned' }).growth, 'smaller');
  assert.equal(parseComparison({ ...good, growth: 'sideways' }).growth, 'unclear');
  // Absent means the question was not asked, which is not the same as unclear.
  assert.equal(parseComparison(good).growth, '');
});

test('missing fields degrade to unknown rather than throwing', () => {
  const c = parseComparison({});
  assert.equal(c.verdict, 'UNCERTAIN');
  assert.equal(c.confidence, 0);
  assert.equal(c.treePresent, null);
  assert.equal(c.isRealPhoto, null);
  assert.equal(c.health, '');
  assert.deepEqual(c.evidence, []);
});

test('confidence is clamped and junk becomes zero', () => {
  assert.equal(parseComparison({ identityConfidence: 5 }).confidence, 1);
  assert.equal(parseComparison({ identityConfidence: -3 }).confidence, 0);
  assert.equal(parseComparison({ identityConfidence: 'high' }).confidence, 0);
  assert.equal(parseComparison({ healthConfidence: 99 }).healthConfidence, 1);
});

test('evidence is bounded in count and length', () => {
  const c = parseComparison({
    identityEvidence: ['a', 'b', 'c', 'd', 'e', 'f', 7, null, '  '],
    healthEvidence: ['x'.repeat(500)],
  });
  assert.equal(c.evidence.length, 4);
  assert.deepEqual(c.evidence, ['a', 'b', 'c', 'd']);
  assert.equal(c.healthEvidence[0].length, 160);
});

test('garbage and non-objects yield no comparison at all', () => {
  for (const bad of ['', 'not json', '[1,2]', 'null', null, undefined, 7]) {
    assert.equal(parseComparison(bad), null, String(bad));
  }
});

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

const cfg = {};

test('a likely, confident match on a healthy tree is approved', () => {
  const d = decideComparison(comparison(), { config: cfg });
  assert.equal(d.action, 'approve');
  assert.deepEqual(d.reasons, []);
});

test('an uncertain match is never approved automatically', () => {
  // The rule, stated flatly: uncertainty does not pay. This is stricter than
  // the middle tier it replaced, and the cost is review volume.
  const d = decideComparison(comparison({ identity: 'UNCERTAIN' }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('identity_uncertain'));
});

test('an unusable photograph is held, and says which problem it is', () => {
  // Separated from UNCERTAIN because this one has a remedy the member can act
  // on: stand back and get the trunk and the ground in frame.
  const d = decideComparison(comparison({ identity: 'INSUFFICIENT_IMAGE' }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('identity_insufficient_image'));
  assert.ok(!d.reasons.includes('identity_uncertain'));
});

test('an unusable photograph is held even with the operator switch on approve', () => {
  const d = decideComparison(comparison({ identity: 'INSUFFICIENT_IMAGE' }), {
    config: { 'vision.identity_uncertain_action': 'approve' },
  });
  assert.equal(d.action, 'review');
});

test('a suspected different tree is held for a person by default', () => {
  // A tree genuinely changes over a year, and two saplings of one species can
  // look identical. Refusing an honest member on a model's say-so is worse
  // than making them wait.
  const d = decideComparison(comparison({ identity: 'DIFFERENT_TREE_SUSPECTED' }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('identity_different_tree'));
});

test('a different tree can be refused outright only when that is switched on', () => {
  const d = decideComparison(comparison({ identity: 'DIFFERENT_TREE_SUSPECTED' }), {
    config: { 'vision.identity_hard_reject': true },
  });
  assert.equal(d.action, 'reject');
});

test('a hard reject still needs the confidence threshold met', () => {
  const d = decideComparison(comparison({ identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.2 }), {
    config: { 'vision.identity_hard_reject': true },
  });
  assert.equal(d.action, 'review');
});

test('a likely match below the confidence threshold is held', () => {
  const d = decideComparison(comparison({ identityConfidence: 0.3 }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('identity_low_confidence'));
});

test('an operator may let an uncertain routine check-in through, with their eyes open', () => {
  // The default is review, which is the rule. This switch exists because the
  // review queue is a real operational cost, not because uncertainty is fine.
  const d = decideComparison(comparison({ identity: 'UNCERTAIN' }), {
    config: { 'vision.identity_uncertain_action': 'approve' },
  });
  assert.equal(d.action, 'approve');
});

test('but a recovery ignores that switch entirely', () => {
  // Nobody has seen this tree for months, which is exactly where a substituted
  // tree would be slipped in.
  const d = decideComparison(comparison({ identity: 'UNCERTAIN' }), {
    config: { 'vision.identity_uncertain_action': 'approve' },
    isRecovery: true,
  });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('identity_uncertain'));
});

test('a likely match still clears a recovery', () => {
  const d = decideComparison(comparison(), { config: cfg, isRecovery: true });
  assert.equal(d.action, 'approve');
});

test('a photo of a screen is held, or refused when hard reject is on', () => {
  const screen = comparison({ isRealPhoto: false });
  assert.equal(decideComparison(screen, { config: cfg }).action, 'review');
  assert.ok(decideComparison(screen, { config: cfg }).reasons.includes('ai_screen_photo'));
  assert.equal(
    decideComparison(screen, { config: { 'vision.identity_hard_reject': true } }).action,
    'reject',
  );
});

test('no tree in frame is a reason to look', () => {
  const d = decideComparison(comparison({ treePresent: false }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('ai_no_tree_in_frame'));
});

test('a suspected death is held and is never a rejection', () => {
  // The single most damaging mistake available: writing off a tree that is
  // merely leafless. It must always reach a person.
  const d = decideComparison(comparison({ health: 'dead_suspected', healthConfidence: 0.95 }), {
    config: { 'vision.identity_hard_reject': true },
  });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('health_dead_suspected'));
});

test('an unreadable condition is held', () => {
  const d = decideComparison(comparison({ health: 'uncertain' }), { config: cfg });
  assert.equal(d.action, 'review');
  assert.ok(d.reasons.includes('health_uncertain'));
});

test('a tree that needs care, is damaged or is out of leaf still earns', () => {
  // Being honest about an ailing tree must not cost the member anything, and a
  // bare tree out of season is simply what that species does in that month.
  for (const health of ['needs_care', 'damaged', 'leafless_dormant']) {
    const d = decideComparison(comparison({ health }), { config: cfg });
    assert.equal(d.action, 'approve', health);
  }
});

test('no comparison at all approves, leaving the other checks to decide', () => {
  const d = decideComparison(null, { config: cfg });
  assert.equal(d.action, 'approve');
  assert.deepEqual(d.reasons, []);
});

test('reasons never repeat', () => {
  const d = decideComparison(comparison({ identity: 'DIFFERENT_TREE_SUSPECTED', isRealPhoto: false }), { config: cfg });
  assert.equal(new Set(d.reasons).size, d.reasons.length);
});

// ---------------------------------------------------------------------------
// When the model cannot answer
// ---------------------------------------------------------------------------

test('an outage follows the existing on_unavailable switch for a normal check-in', () => {
  assert.equal(onComparisonUnavailable({ config: {} }).action, 'approve');
  assert.equal(
    onComparisonUnavailable({ config: { 'vision.on_unavailable': 'review' } }).action,
    'review',
  );
});

test('an outage always holds a recovery, whatever the switch says', () => {
  // Nobody has seen this tree for months. An outage is not a reason to take
  // it on trust.
  const d = onComparisonUnavailable({ config: { 'vision.on_unavailable': 'approve' }, isRecovery: true });
  assert.equal(d.action, 'review');
  assert.deepEqual(d.reasons, ['identity_unavailable']);
});

// ---------------------------------------------------------------------------
// Prompt and summary
// ---------------------------------------------------------------------------

test('the prompt names the species, the gap, and asks for bare JSON', () => {
  const p = buildComparePrompt({ speciesName: 'Neem', monthsSincePlanting: 5, missedPeriods: 4, isRecovery: true });
  assert.match(p, /Neem/);
  assert.match(p, /5 months/);
  assert.match(p, /missed 4 scheduled check-ins/);
  assert.match(p, /ONLY a JSON object/);
  // The four verdict words have to be in the prompt or the model cannot use them.
  for (const v of IDENTITY_VERDICTS) assert.match(p, new RegExp(v));
  // And all six health labels, including the one that keeps winter from
  // looking like a die-off.
  for (const h of HEALTH_STATUSES) assert.match(p, new RegExp(h));
  assert.match(p, /NOT the same as dead/);
});

test('the prompt tells the model that growth and pruning are not a different tree', () => {
  const p = buildComparePrompt({ speciesName: 'Neem' });
  assert.match(p, /growth, pruning, seasonal leaf loss/);
  assert.match(p, /absence of evidence\s+is "UNCERTAIN"/);
});

test('one month and no misses reads naturally', () => {
  const p = buildComparePrompt({ speciesName: 'Neem', monthsSincePlanting: 1 });
  assert.match(p, /About 1 month have|About 1 month/);
  assert.doesNotMatch(p, /missed/);
});

test('the summary carries the signals a reviewer needs and is bounded', () => {
  const s = summariseComparison(comparison());
  assert.match(s, /identity=SAME_TREE_LIKELY/);
  assert.match(s, /conf=0\.90/);
  assert.match(s, /health=healthy/);
  assert.match(s, /why=same forked trunk; same kerb behind it/);
  assert.ok(s.length <= 1024);
  assert.equal(summariseComparison(null), '');
});

test('a huge answer cannot produce an oversize summary', () => {
  const s = summariseComparison(
    parseComparison({
      identity: 'SAME_TREE_LIKELY',
      identityEvidence: Array(4).fill('x'.repeat(160)),
      healthEvidence: Array(4).fill('y'.repeat(160)),
      concerns: Array(4).fill('z'.repeat(160)),
    }),
  );
  assert.ok(s.length <= 1024);
});

// ---------------------------------------------------------------------------
// comparePhotos, against a mocked fetch
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

const answer = (content) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
});

const storage = fakeStorage({ original: JPEG, previous: JPEG, current: JPEG });

const run = (over = {}) =>
  comparePhotos({
    storage,
    bucketId: 'tree_photos',
    currentFileId: 'current',
    originalFileId: 'original',
    previousFileId: 'previous',
    speciesName: 'Neem',
    config: { 'vision.retry_delay_ms': 1 },
    log: () => {},
    ...over,
  });

test('a good answer comes back with the provider and model recorded', async () => {
  globalThis.fetch = async () => answer(JSON.stringify(good));
  const { comparison: c, meta } = await run();
  assert.equal(meta.status, 'ok');
  assert.equal(meta.provider, 'openrouter');
  assert.ok(meta.model);
  assert.equal(c.verdict, 'SAME_TREE_LIKELY');
});

test('all three photos are sent, oldest first, as data URIs', async () => {
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return answer(JSON.stringify(good));
  };
  await run();

  const content = body.messages[0].content;
  const images = content.filter((p) => p.type === 'image_url');
  assert.equal(images.length, 3);
  for (const i of images) assert.match(i.image_url.url, /^data:image\/jpeg;base64,/);
  // Reasoning off, as for the other photo check: it spends the whole budget
  // thinking and returns nothing.
  assert.equal(body.reasoning.enabled, false);
  assert.equal(body.temperature, 0);
});

test('the references that were compared against are recorded for the reviewer', async () => {
  globalThis.fetch = async () => answer(JSON.stringify(good));
  const { meta } = await run();
  assert.equal(meta.comparedTo, 'original,previous');
});

test('with no previous approved photo it compares against the original alone', async () => {
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return answer(JSON.stringify(good));
  };
  const { meta } = await run({ previousFileId: '' });
  assert.equal(body.messages[0].content.filter((p) => p.type === 'image_url').length, 2);
  assert.equal(meta.comparedTo, 'original');
});

test('a previous photo that is the same file as the original is not sent twice', async () => {
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return answer(JSON.stringify(good));
  };
  await run({ previousFileId: 'original' });
  assert.equal(body.messages[0].content.filter((p) => p.type === 'image_url').length, 2);
});

test('an unreadable intermediate photo is dropped, not fatal', async () => {
  globalThis.fetch = async () => answer(JSON.stringify(good));
  const { comparison: c, meta } = await run({ previousFileId: 'missing' });
  assert.equal(meta.status, 'ok');
  assert.equal(c.verdict, 'SAME_TREE_LIKELY');
  assert.equal(meta.comparedTo, 'original');
});

test('a missing original means there is nothing to compare against', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return answer(JSON.stringify(good));
  };
  const { comparison: c, meta } = await run({ originalFileId: 'missing' });
  assert.equal(c, null);
  assert.equal(meta.status, 'unavailable');
  assert.equal(called, false, 'no point paying for a call with no reference');
});

test('a tree registered without a stored original is reported, not crashed', async () => {
  const { comparison: c, meta } = await run({ originalFileId: '' });
  assert.equal(c, null);
  assert.equal(meta.error, 'no reference photo');
});

test('turning the identity check off skips it without a call', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return answer('{}');
  };
  const { meta } = await run({ config: { 'vision.identity_enabled': false } });
  assert.equal(meta.status, 'skipped');
  assert.equal(called, false);
});

test('turning the whole photo check off also skips the comparison', async () => {
  const { meta } = await run({ config: { 'vision.ai_enabled': false } });
  assert.equal(meta.status, 'skipped');
});

test('a missing key is unavailable and never calls out', async () => {
  delete process.env.OPENROUTER_API_KEY;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return answer('{}');
  };
  const { meta } = await run();
  assert.equal(meta.status, 'unavailable');
  assert.equal(called, false);
});

test('a transient failure is retried once and the second answer is used', async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    if (n === 1) return { ok: false, status: 503, text: async () => 'busy' };
    return answer(JSON.stringify(good));
  };
  const { comparison: c, meta } = await run();
  assert.equal(n, 2);
  assert.equal(meta.status, 'ok');
  assert.equal(c.verdict, 'SAME_TREE_LIKELY');
});

test('a persistent failure reports unavailable rather than guessing', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  const { comparison: c, meta } = await run();
  assert.equal(c, null);
  assert.equal(meta.status, 'unavailable');
  assert.equal(meta.attempts, 2);
});

test('the daily free-model cap is not retried', async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    return { ok: false, status: 429, text: async () => 'free-models-per-day limit reached' };
  };
  const { meta } = await run();
  assert.equal(n, 1);
  assert.match(meta.error, /daily/);
});

test('unparseable model output is unavailable, not a rejection', async () => {
  globalThis.fetch = async () => answer('I think it is probably the same tree');
  const { comparison: c, meta } = await run();
  assert.equal(c, null);
  assert.equal(meta.status, 'unavailable');
});

test('the API key never appears in anything logged', async () => {
  const lines = [];
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  await run({ log: (m) => lines.push(String(m)) });
  assert.ok(lines.length > 0);
  for (const line of lines) assert.doesNotMatch(line, /test-key/);
});
