import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { plant, register, verify } from './tree.js';
import { JPEG, fakeDb } from '../lib/fake_appwrite.js';
import { decideDuplicate, nearbyTrees } from '../lib/duplicates.js';
import {
  MATURITY_STAGES,
  TREE_ORIGINS,
  isUnknownSpecies,
  normaliseMaturity,
  normaliseOrigin,
  originMatchesStage,
} from '../lib/maturity.js';
import { buildPrompt } from '../lib/vision.js';

/**
 * EXISTING_TREE_REGISTRATION, and how it is kept apart from planting.
 *
 * The thing under test above all else: registering a tree that was already
 * standing pays nothing. A planted sapling is scarce — somebody had to plant
 * it. A mature tree is not, so a credit for photographing one would be
 * unbounded, and the resulting fraud would not even require deceit.
 */

const USER = { $id: 'u1', email: 'asha@example.com', labels: [] };
const OTHER = { $id: 'u2', email: 'ben@example.com', labels: [] };

const profile = (over = {}) => ({
  $id: 'u1', userId: 'u1', name: 'Asha', email: 'asha@example.com',
  creditsAvailable: 0, creditsLifetime: 0, creditsSpent: 0, xp: 0, level: 1,
  treesPlanted: 0, treesAlive: 0, co2OffsetGrams: 0, streakCount: 0,
  longestStreak: 0, trustScore: 100, isBanned: false, ...over,
});

const species = [
  { $id: 'neem', code: 'neem', name: 'Neem', creditsPerVerification: 12, co2PerYearGrams: 21000 },
  { $id: 'other', code: 'other', name: 'Other', creditsPerVerification: 8, co2PerYearGrams: 15000 },
];

const CONFIG = {
  'tree.plant_credits': 5,
  'tree.register_credits': 0,
  'tree.credits_per_verification': 10,
  'tree.verify_radius_m': 30,
  'tree.max_gps_accuracy_m': 20,
  'tree.min_spacing_m': 3,
  'tree.duplicate_radius_m': 25,
  'tree.register_require_angles': 2,
  'tree.verify_window_days': 7,
  'tree.late_grace_days': 7,
  'tree.vesting_months': 12,
  'tree.plant_confidence_min': 0.55,
  'fraud.phash_hamming_threshold': 8,
  'fraud.trust_score_block_below': 40,
  'vision.retry_delay_ms': 1,
};

/**
 * Storage that tags each file's bytes with its own id.
 *
 * So a mocked model can tell *which* photographs it was shown. Registration
 * asks two different comparison questions — "is this already on the books"
 * against a neighbour's baseline, and "do these angles show one tree" against
 * its own — and one canned answer for both cannot test either properly.
 */
/** The member whose request is being handled, so their uploads are theirs. */
let uploader = 'u1';

const storage = {
  // What Storage reports for a file the app uploaded: read access for its
  // owner and nobody else.
  getFile: async (_bucket, fileId) => {
    await Promise.resolve();
    if (String(fileId).startsWith('missing')) {
      throw Object.assign(new Error('not found'), { code: 404 });
    }
    return { $id: fileId, $permissions: [`read("user:${uploader}")`] };
  },
  getFileDownload: async (_bucket, fileId) => {
    await Promise.resolve();
    return Buffer.concat([Buffer.from(JPEG), Buffer.from(`#${fileId}#`, 'ascii')]);
  },
};

const PHOTO_OK = {
  isPlant: true, isRealPhoto: true, isFreshlyPlanted: false,
  maturity: 'mature', species: 'Neem', speciesMatches: true,
  confidence: 0.9, concerns: [],
};

const SAME_TREE = {
  identity: 'SAME_TREE_LIKELY', identityConfidence: 0.9,
  identityEvidence: ['same forked trunk'], treePresent: true, growth: 'unchanged',
  health: 'healthy', healthConfidence: 0.85, healthEvidence: ['full canopy'],
  isRealPhoto: true, concerns: [],
};

const DIFFERENT_TREE = { ...SAME_TREE, identity: 'DIFFERENT_TREE_SUSPECTED', identityConfidence: 0.88 };

/**
 * Answers every model call, routing by which photographs were actually sent.
 *
 *   photo     the single-photograph check (contents, species, age, condition)
 *   baseline  "do these angles show one tree", asked of the tree's own views
 *   identity  "is this already registered", asked against a neighbour's photo
 *
 * The baseline question defaults to agreement because that is the honest
 * default for two views of one tree, and the duplicate question defaults to
 * disagreement so a test that does not care about duplicates is not held by
 * one. `prompts` records what the model was shown.
 */
function visionMock({
  photo = PHOTO_OK,
  identity = DIFFERENT_TREE,
  baseline = SAME_TREE,
  own = ['angle-a', 'angle-b'],
} = {}) {
  const prompts = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const content = body.messages[0].content;
    const text = content.find((p) => p.type === 'text').text;
    prompts.push(text);

    let payload = photo;
    if (text.includes('REFERENCE')) {
      const shown = content
        .filter((p) => p.type === 'image_url')
        .flatMap((p) => {
          const raw = Buffer.from(p.image_url.url.split(',')[1], 'base64').toString('ascii');
          return [...raw.matchAll(/#([^#]+)#/g)].map((m) => m[1]);
        });
      // Every photograph is one this submission supplied, so the question is
      // whether its own angles agree. Otherwise a neighbour's baseline is in
      // the frame and the question is whether this tree is already on the books.
      payload = shown.length && shown.every((id) => own.includes(id)) ? baseline : identity;
    }

    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    };
  };
  return prompts;
}

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;
let clockOn = false;

function at(isoString) {
  const ms = new Date(isoString).getTime();
  if (clockOn) mock.timers.setTime(ms);
  else {
    mock.timers.enable({ apis: ['Date'], now: ms });
    clockOn = true;
  }
}

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
  visionMock();
});

afterEach(() => {
  mock.timers.reset();
  clockOn = false;
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
});

const SPOT = { lat: 12.9716, lng: 77.5946 };

const ctxFor = (db, { user = USER, body = {}, config = CONFIG } = {}) => ({
  databases: (uploader = user.$id, db), storage, user, body, config, log: () => {},
});

const registerBody = (over = {}) => ({
  speciesCode: 'neem',
  nickname: 'The old neem',
  ...SPOT,
  accuracyM: 8,
  photoFileIds: ['angle-a', 'angle-b'],
  phashes: ['aaaa111122223333', 'bbbb444455556666'],
  mocked: false,
  plantConfidence: 0.9,
  heightCm: 900,
  ...over,
});

const freshDb = (over = {}) => fakeDb({ profiles: [profile(over.profile)], species, ...over.extra });
const ledger = (db) => db.rows('credit_ledger');
const treeRow = (db, id) => db.cols.trees.get(id);

// ---------------------------------------------------------------------------
// The vocabularies
// ---------------------------------------------------------------------------

test('origin is a closed set, and anything unrecognised falls to the stricter one', () => {
  assert.deepEqual(TREE_ORIGINS, ['planted', 'existing']);
  assert.equal(normaliseOrigin('existing'), 'existing');
  assert.equal(normaliseOrigin('EXISTING'), 'existing');
  // Falling to 'planted' demands planting evidence. Falling the other way
  // would let a malformed request skip that check.
  for (const bad of ['', null, 'found', 'wild', 42]) {
    assert.equal(normaliseOrigin(bad), 'planted', String(bad));
  }
});

test('maturity covers the whole range of trees, not just saplings', () => {
  assert.deepEqual(MATURITY_STAGES, ['sapling', 'young', 'mature', 'old', 'unknown']);
  assert.equal(normaliseMaturity('seedling'), 'sapling');
  assert.equal(normaliseMaturity('juvenile'), 'young');
  assert.equal(normaliseMaturity('full-grown'), 'mature');
  assert.equal(normaliseMaturity('ancient'), 'old');
  // Off-script becomes unknown rather than being stored as written.
  assert.equal(normaliseMaturity('enormous'), 'unknown');
  // Absent is distinct from unknown: the question was not asked.
  assert.equal(normaliseMaturity(''), '');
});

test('nobody plants a full-grown tree, and that combination is questioned', () => {
  assert.equal(originMatchesStage('planted', 'sapling'), true);
  assert.equal(originMatchesStage('planted', 'young'), true);
  assert.equal(originMatchesStage('planted', 'mature'), false);
  assert.equal(originMatchesStage('planted', 'old'), false);
  // An existing tree may be any age at all.
  for (const stage of MATURITY_STAGES) {
    assert.equal(originMatchesStage('existing', stage), true, stage);
  }
  // And an unreadable photo never contradicts anything.
  assert.equal(originMatchesStage('planted', 'unknown'), true);
  assert.equal(originMatchesStage('planted', ''), true);
});

test('an unidentified species has somewhere to go without inventing a row', () => {
  assert.equal(isUnknownSpecies(''), true);
  assert.equal(isUnknownSpecies('other'), true);
  assert.equal(isUnknownSpecies(null), true);
  assert.equal(isUnknownSpecies('neem'), false);
});

// ---------------------------------------------------------------------------
// The prompt is no longer about saplings
// ---------------------------------------------------------------------------

test('a registration is never asked about freshly dug soil', () => {
  // The bug this fixes: the prompt used to assert "this is a newly planted
  // sapling, so freshly disturbed soil is expected" for every submission.
  // Pointed at a thirty-year-old peepal the honest answer was "no", which read
  // as failed planting evidence.
  const reg = buildPrompt('Neem', false, 'register');
  assert.doesNotMatch(reg, /isFreshlyPlanted/);
  assert.doesNotMatch(reg, /newly planted sapling/);
  assert.match(reg, /already growing when the member registered it/);
  assert.match(reg, /Do NOT\s*\n?\s*expect disturbed soil/);
  assert.match(reg, /any size or age/);

  // Planting still asks, because there it is the evidence.
  const plantPrompt = buildPrompt('Neem', false, 'plant');
  assert.match(plantPrompt, /isFreshlyPlanted/);
  assert.match(plantPrompt, /freshly disturbed soil are expected/);
});

test('a registration is told that an ailing or leafless tree is not a problem', () => {
  const reg = buildPrompt('Neem', false, 'register');
  assert.match(reg, /old, hollow, leafless or damaged is not a problem/);
  assert.match(reg, /recording an ailing tree accurately is the point/);
});

test('every prompt asks for maturity, and allows no species at all', () => {
  for (const intent of ['plant', 'register', 'verify']) {
    const p = buildPrompt('Neem', false, intent);
    assert.match(p, /- maturity:/, intent);
    for (const stage of MATURITY_STAGES) assert.match(p, new RegExp(stage), `${intent}/${stage}`);
  }
  // A wrong species is recorded against the tree for its whole life, so no
  // answer has to be an available answer.
  assert.match(buildPrompt('', false, 'register'), /has not named a species/);
  assert.match(buildPrompt('', false, 'register'), /empty string/);
  assert.match(buildPrompt('', false, 'register'), /wrong species is worse than no species/);
});

test('the two-argument form still behaves as it did', () => {
  assert.match(buildPrompt('Neem', false), /freshly disturbed soil/);
  assert.match(buildPrompt('Neem', true), /periodic check-in/);
});

// ---------------------------------------------------------------------------
// Registering an existing tree
// ---------------------------------------------------------------------------

test('registering an existing tree records it, begins monitoring, and pays nothing', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');

  const out = await register(ctxFor(db, { body: registerBody() }));

  assert.equal(out.workflow, 'EXISTING_TREE_REGISTRATION');
  assert.equal(out.needsReview, false);
  assert.equal(out.creditsAwarded, 0);
  assert.equal(out.maturity, 'mature');

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.origin, 'existing');
  assert.equal(t.status, 'alive');
  assert.equal(t.maturity, 'mature');
  assert.equal(t.heightCm, 900);
  assert.equal(t.registeredAt, '2026-03-04T09:00:00.000Z');
  // The baseline is the set of angles; the first is the primary reference.
  assert.equal(t.plantPhotoFileId, 'angle-a');
  assert.equal(t.baselinePhotoFileIds, 'angle-a,angle-b');
  assert.equal(t.lastApprovedPhotoFileId, 'angle-a');
  // Monitoring starts on the same schedule a planted tree gets.
  assert.equal(t.nextVerifyAfter, '2026-04-04T09:00:00.000Z');
  assert.equal(t.verifyWindowEnd, '2026-04-11T09:00:00.000Z');

  // Not one credit, and not one ledger row.
  assert.equal(ledger(db).length, 0);
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 0);
  assert.equal(db.cols.profiles.get('u1').creditsLifetime, 0);
});

test('an existing tree is counted as alive but never as planted', async () => {
  // treesPlanted is a claim about what the member did. They did not plant it.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await register(ctxFor(db, { body: registerBody() }));

  const p = db.cols.profiles.get('u1');
  assert.equal(p.treesPlanted, 0);
  assert.equal(p.treesAlive, 1);
});

test('planting still pays, and the two workflows are told apart in the result', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const planted = await plant(
    ctxFor(db, {
      body: {
        speciesCode: 'neem', nickname: 'Sapling', ...SPOT, accuracyM: 8,
        photoFileId: 'p1', phash: 'cccc777788889999', mocked: false, plantConfidence: 0.9,
      },
      config: CONFIG,
    }),
  );

  assert.equal(planted.workflow, 'NEW_TREE_PLANTING');
  assert.equal(planted.creditsAwarded, 5);
  assert.equal(treeRow(db, planted.tree.$id).origin, 'planted');
  assert.equal(ledger(db).length, 1);
  assert.equal(ledger(db)[0].idempotencyKey, `tree_plant:${planted.tree.$id}`);
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 1);
});

test('an existing tree earns from monitoring, exactly as a planted one does', async () => {
  // The reward is there; it just has to be turned up for.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(ctxFor(db, { body: registerBody() }));
  const id = out.tree.$id;
  assert.equal(ledger(db).length, 0);

  visionMock({ identity: SAME_TREE });
  at('2026-04-06T09:00:00Z');
  const checkIn = await verify(
    ctxFor(db, {
      body: {
        treeId: id, ...SPOT, accuracyM: 8, photoFileId: 'month-1',
        phash: 'dddd111122223333', mocked: false, heightCm: 910, plantConfidence: 0.9,
      },
    }),
  );

  assert.equal(checkIn.needsReview, false);
  assert.equal(checkIn.creditsAwarded, 12, 'the species monitoring rate');
  const paid = ledger(db).filter((r) => r.source === 'tree_verify');
  assert.equal(paid.length, 1);
  assert.equal(paid[0].idempotencyKey, `tree_verify:${id}:2026-04`);
  // Monitoring is keyed separately from planting, so the two can never collide.
  assert.ok(!ledger(db).some((r) => r.idempotencyKey.startsWith('tree_plant:')));
});

test('one view of a full-grown tree is not enough to register it', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await assert.rejects(
    register(ctxFor(db, { body: registerBody({ photoFileIds: ['only-one'], phashes: ['aaaa111122223333'] }) })),
    (e) => e.code === 'need_more_angles' && e.details.need === 2,
  );
  assert.equal(db.count('trees'), 0);

  await assert.rejects(
    register(ctxFor(db, { body: registerBody({ photoFileIds: [], phashes: [] }) })),
    (e) => e.code === 'missing_photo',
  );
});

test('the number of required angles is configurable', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(
    ctxFor(db, {
      body: registerBody({ photoFileIds: ['one'], phashes: ['aaaa111122223333'] }),
      config: { ...CONFIG, 'tree.register_require_angles': 1 },
    }),
  );
  assert.equal(out.needsReview, false);
  assert.equal(treeRow(db, out.tree.$id).baselinePhotoFileIds, 'one');
});

test('every baseline angle is hashed and inspected, not just the first', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await register(ctxFor(db, { body: registerBody() }));

  // One stored hash per angle, so a reused frame anywhere in the set is caught.
  const hashes = db.rows('photo_hashes');
  assert.equal(hashes.length, 2);
  assert.deepEqual(hashes.map((h) => h.fileId).sort(), ['angle-a', 'angle-b']);
  // And one inspection per angle.
  const inspected = db.rows('ai_inspections').filter((r) => r.refType === 'tree_plant');
  assert.equal(inspected.length, 2);
});

test('a reused photograph among the angles is refused', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await assert.rejects(
    register(
      ctxFor(db, {
        body: registerBody({ phashes: ['aaaa111122223333', 'aaaa111122223333'] }),
      }),
    ),
    (e) => e.code === 'duplicate_photo',
  );
  assert.equal(db.count('trees'), 0);
});

test('an unidentifiable species is recorded as Other, with the guess kept beside it', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, species: 'possibly a ficus', speciesMatches: null } });

  const out = await register(ctxFor(db, { body: registerBody({ speciesCode: '' }) }));

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.speciesCode, 'other');
  assert.equal(t.speciesName, 'Other');
  // The model's guess is recorded, not promoted over the member's choice: a
  // wrong species inflates the CO2 credited for that tree for its whole life.
  assert.equal(t.speciesObserved, 'possibly a ficus');
  assert.equal(out.needsReview, false);
});

test('an honestly ailing tree registers without a trip through review', async () => {
  // The programme monitors trees in every condition. Making somebody queue
  // because they were honest about a split trunk teaches them to stop being
  // honest.
  for (const condition of ['damaged', 'needs_care', 'leafless_dormant']) {
    const db = freshDb();
    at('2026-03-04T09:00:00Z');
    const out = await register(
      ctxFor(db, { body: registerBody({ condition, conditionNote: 'split trunk' }) }),
    );
    assert.equal(out.needsReview, false, condition);
    assert.equal(treeRow(db, out.tree.$id).status, 'alive', condition);
    assert.equal(treeRow(db, out.tree.$id).healthStatus, condition);
    assert.equal(treeRow(db, out.tree.$id).healthSource, 'user');
  }
});

test('registering a tree reported as gone reaches a person', async () => {
  // Either a mistake or an attempt to start a monitoring schedule on something
  // that will never change.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(
    ctxFor(db, { body: registerBody({ condition: 'dead_suspected' }) }),
  );
  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('reported_dead_suspected'));
  assert.equal(treeRow(db, out.tree.$id).status, 'pending_review');
});

test('a leafless tree can be registered without being held', async () => {
  // Registering a bare tree in winter is normal and must not cost the member
  // a trip through the review queue.
  const db = freshDb();
  at('2026-01-10T09:00:00Z');
  const out = await register(ctxFor(db, { body: registerBody({ condition: 'leafless_dormant' }) }));
  assert.equal(out.needsReview, false);
  assert.equal(treeRow(db, out.tree.$id).healthStatus, 'leafless_dormant');
});

test('a mocked location or a bad fix refuses a registration and stores nothing', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');

  for (const [body, code] of [
    [{ mocked: true }, 'mock_location'],
    [{ accuracyM: 90 }, 'poor_gps_accuracy'],
    [{ lat: 0, lng: 0 }, 'no_location'],
    [{ lat: 999 }, 'no_location'],
  ]) {
    await assert.rejects(
      register(ctxFor(db, { body: registerBody(body) })),
      (e) => e.code === code,
      JSON.stringify(body),
    );
  }
  assert.equal(db.count('trees'), 0);
  assert.equal(db.count('photo_hashes'), 0, 'nothing stored for a refused attempt');
});

test('a suspended account cannot register a tree', async () => {
  const db = freshDb({ profile: { isBanned: true } });
  at('2026-03-04T09:00:00Z');
  await assert.rejects(
    register(ctxFor(db, { body: registerBody() })),
    (e) => e.code === 'account_suspended',
  );
  assert.equal(db.count('trees'), 0);
});

test('a non-plant photograph is refused', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, isPlant: false, confidence: 0.95 } });
  await assert.rejects(
    register(ctxFor(db, { body: registerBody() })),
    (e) => e.code === 'ai_not_a_plant',
  );
  assert.equal(db.count('trees'), 0);
});

// ---------------------------------------------------------------------------
// Duplicate registration — the fraud vector existing trees bring
// ---------------------------------------------------------------------------

test('a likely match on any candidate is a duplicate', () => {
  const d = decideDuplicate({
    comparisons: [
      { treeId: 'a', verdict: 'UNCERTAIN', confidence: 0.4, distanceM: 4 },
      { treeId: 'b', verdict: 'SAME_TREE_LIKELY', confidence: 0.91, distanceM: 9 },
    ],
  });
  assert.equal(d.outcome, 'duplicate');
  assert.equal(d.treeId, 'b');
});

test('the most confident match wins when several look the same', () => {
  const d = decideDuplicate({
    comparisons: [
      { treeId: 'a', verdict: 'SAME_TREE_LIKELY', confidence: 0.7, distanceM: 2 },
      { treeId: 'b', verdict: 'SAME_TREE_LIKELY', confidence: 0.95, distanceM: 20 },
    ],
  });
  assert.equal(d.treeId, 'b');
});

test('an uncertain comparison is never read as "not a duplicate"', () => {
  // Two registrations of one tree that the model cannot tell apart is exactly
  // what a person needs to see: resolving it as clear would pay a monitoring
  // reward twice for one tree, every month, forever.
  const d = decideDuplicate({
    comparisons: [{ treeId: 'a', verdict: 'UNCERTAIN', confidence: 0.3, distanceM: 6 }],
  });
  assert.equal(d.outcome, 'review');
  assert.ok(d.reasons.includes('duplicate_check_uncertain'));
});

test('an unusable photograph of a nearby tree also goes to a person', () => {
  const d = decideDuplicate({
    comparisons: [{ treeId: 'a', verdict: 'INSUFFICIENT_IMAGE', confidence: 0.2, distanceM: 6 }],
  });
  assert.equal(d.outcome, 'review');
});

test('proximity to your own tree matters only when the photos settle nothing', () => {
  // With no comparison to go on, a second registration within arm's reach of
  // your own goes to a person.
  const blind = decideDuplicate({ comparisons: [], sameOwnerNearby: true });
  assert.equal(blind.outcome, 'review');
  assert.ok(blind.reasons.includes('duplicate_same_owner_nearby'));

  // So does an uncertain one.
  const unsure = decideDuplicate({
    comparisons: [{ treeId: 'a', verdict: 'UNCERTAIN', confidence: 0.3, distanceM: 3 }],
    sameOwnerNearby: true,
  });
  assert.equal(unsure.outcome, 'review');
  assert.ok(unsure.reasons.includes('duplicate_same_owner_nearby'));
});

test('two different trees of one member, metres apart, is an avenue and not a fraud', () => {
  // The ordinary case for anyone planting seriously. Holding every one of
  // these for review would punish exactly the members doing the most.
  const d = decideDuplicate({
    comparisons: [{ treeId: 'a', verdict: 'DIFFERENT_TREE_SUSPECTED', confidence: 0.9, distanceM: 3 }],
    sameOwnerNearby: true,
  });
  assert.equal(d.outcome, 'clear');
  assert.deepEqual(d.reasons, []);
});

test('nothing nearby is cleared', () => {
  assert.equal(decideDuplicate({}).outcome, 'clear');
  assert.equal(decideDuplicate({ comparisons: [] }).outcome, 'clear');
});

test('registering a tree somebody else already registered is refused', async () => {
  const db = fakeDb({
    profiles: [profile(), profile({ $id: 'u2', userId: 'u2', name: 'Ben' })],
    species,
  });
  at('2026-03-04T09:00:00Z');
  const first = await register(ctxFor(db, { body: registerBody() }));

  // Ben photographs the same tree, ten metres off because his GPS is worse.
  visionMock({ identity: SAME_TREE });
  await assert.rejects(
    register(
      ctxFor(db, {
        user: OTHER,
        body: registerBody({
          lat: SPOT.lat + 0.00009,
          photoFileIds: ['ben-a', 'ben-b'],
          phashes: ['1111aaaabbbbcccc', '2222ddddeeeeffff'],
        }),
      }),
    ),
    (e) => e.code === 'tree_already_registered',
  );

  assert.equal(db.count('trees'), 1, 'still just the one tree');
  const flag = db.rows('fraud_flags').find((f) => f.kind === 'duplicate_photo');
  assert.equal(flag.severity, 'critical', 'another member claiming it is the serious case');
  assert.equal(flag.refId, first.tree.$id);
});

test('registering your own tree twice is refused, and told so plainly', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await register(ctxFor(db, { body: registerBody() }));

  visionMock({ identity: SAME_TREE });
  await assert.rejects(
    register(
      ctxFor(db, {
        body: registerBody({
          photoFileIds: ['again-a', 'again-b'],
          phashes: ['3333aaaabbbbcccc', '4444ddddeeeeffff'],
        }),
      }),
    ),
    (e) => e.code === 'tree_already_registered' && /already registered this tree/.test(e.message),
  );
  const flag = db.rows('fraud_flags').find((f) => f.kind === 'duplicate_photo');
  assert.equal(flag.severity, 'high', 'own duplicate is milder than claiming another member\'s');
  assert.equal(db.cols.profiles.get('u1').trustScore, 90);
});

test('a genuinely different tree nearby registers normally', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await register(ctxFor(db, { body: registerBody() }));

  // Five metres along the same avenue, and visibly a different tree.
  visionMock({ identity: DIFFERENT_TREE, own: ['two-a', 'two-b'] });
  const second = await register(
    ctxFor(db, {
      body: registerBody({
        lat: SPOT.lat + 0.000045,
        nickname: 'The other neem',
        photoFileIds: ['two-a', 'two-b'],
        phashes: ['5555aaaabbbbcccc', '6666ddddeeeeffff'],
      }),
    }),
  );

  assert.equal(second.needsReview, false);
  assert.equal(second.duplicate.outcome, 'clear');
  assert.ok(second.duplicate.candidates >= 1, 'it did look');
  assert.equal(db.count('trees'), 2);
});

test('a duplicate check that cannot run holds the registration rather than passing it', async () => {
  // Otherwise a provider outage becomes a way to register one tree repeatedly.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  await register(ctxFor(db, { body: registerBody() }));

  const out = await register(
    ctxFor(db, {
      body: registerBody({
        lat: SPOT.lat + 0.00005,
        photoFileIds: ['x-a', 'x-b'],
        phashes: ['7777aaaabbbbcccc', '8888ddddeeeeffff'],
      }),
      config: { ...CONFIG, 'vision.identity_enabled': false },
    }),
  );

  assert.equal(out.needsReview, true);
  assert.equal(out.duplicate.outcome, 'review');
  assert.equal(treeRow(db, out.tree.$id).status, 'pending_review');
  assert.equal(treeRow(db, out.tree.$id).duplicateOfTreeId, '');
  assert.equal(ledger(db).length, 0);
});

test('a rejected or closed tree stops occupying its spot', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const first = await register(ctxFor(db, { body: registerBody() }));
  await db.updateDocument('dhara', 'trees', first.tree.$id, { status: 'rejected' });

  // Same spot, same tree, and now legitimately registerable.
  visionMock({ identity: SAME_TREE });
  const again = await register(
    ctxFor(db, {
      body: registerBody({ photoFileIds: ['r-a', 'r-b'], phashes: ['9999aaaabbbbcccc', 'aaabddddeeeeffff'] }),
    }),
  );
  assert.equal(again.needsReview, false);
  assert.equal(again.duplicate.outcome, 'clear');
});

test('the duplicate search is bounded, however crowded the avenue', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');

  // Six trees already registered within the radius.
  for (let i = 0; i < 6; i++) {
    await db.createDocument('dhara', 'trees', `t${i}`, {
      ownerId: 'u9', status: 'alive', lat: SPOT.lat + i * 0.00002, lng: SPOT.lng,
      geohash: '', plantPhotoFileId: `base-${i}`, speciesCode: 'neem', speciesName: 'Neem',
      plantedAt: '2026-01-01T00:00:00.000Z',
    });
  }
  // The shortlist is by geohash prefix; give them the right cell.
  for (let i = 0; i < 6; i++) {
    const { geohash } = await import('../lib/context.js');
    await db.updateDocument('dhara', 'trees', `t${i}`, {
      geohash: geohash(SPOT.lat + i * 0.00002, SPOT.lng, 9),
    });
  }

  const prompts = visionMock({ identity: DIFFERENT_TREE });
  const out = await register(ctxFor(db, { body: registerBody() }));

  // Three duplicate comparisons, not six, plus the one that checks the
  // submission's own two angles against each other.
  const comparisons = prompts.filter((p) => p.includes('REFERENCE'));
  assert.equal(comparisons.length, 4);
  assert.equal(out.duplicate.candidates, 6);
  assert.equal(out.duplicate.compared, 3);
});

test('nearby trees come back nearest first, and only the ones still standing', async () => {
  const { geohash } = await import('../lib/context.js');
  const make = (id, offset, status) => ({
    $id: id, ownerId: 'u9', status, lat: SPOT.lat + offset, lng: SPOT.lng,
    geohash: geohash(SPOT.lat + offset, SPOT.lng, 9),
  });
  const db = fakeDb({
    trees: [
      make('far', 0.0005, 'alive'),
      make('near', 0.00002, 'alive'),
      make('gone', 0.00003, 'dead'),
      make('refused', 0.00004, 'rejected'),
      make('mid', 0.0001, 'at_risk'),
    ],
  });

  const found = await nearbyTrees(db, { lat: SPOT.lat, lng: SPOT.lng, radiusM: 25 });
  assert.deepEqual(found.map((c) => c.tree.$id), ['near', 'mid']);
  assert.ok(found[0].distanceM < found[1].distanceM);
});

// ---------------------------------------------------------------------------
// The rule that must hold whatever happens
// ---------------------------------------------------------------------------

test('no sequence of registrations can pay a planting credit', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');

  for (let i = 0; i < 4; i++) {
    visionMock({ identity: DIFFERENT_TREE, own: [`n${i}-a`, `n${i}-b`] });
    await register(
      ctxFor(db, {
        body: registerBody({
          lat: SPOT.lat + i * 0.001,
          photoFileIds: [`n${i}-a`, `n${i}-b`],
          phashes: [`${i}1aaaabbbbcccc11`, `${i}2ddddeeeeffff22`],
        }),
      }),
    );
  }

  assert.equal(db.count('trees'), 4);
  assert.equal(ledger(db).length, 0, 'four trees registered, nothing paid');
  assert.equal(db.cols.profiles.get('u1').creditsAvailable, 0);
  assert.equal(db.cols.profiles.get('u1').treesPlanted, 0);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 4);
});

test('if an operator does set a registration credit, it is paid once and keyed apart', async () => {
  // Not recommended, and zero by default. But if it is turned on it must obey
  // the same exactly-once rule as everything else, and must not look like a
  // planting award in an audit.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(
    ctxFor(db, { body: registerBody(), config: { ...CONFIG, 'tree.register_credits': 2 } }),
  );

  assert.equal(out.creditsAwarded, 2);
  const rows = ledger(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].idempotencyKey, `tree_register:${out.tree.$id}`);
  assert.ok(!rows[0].idempotencyKey.startsWith('tree_plant:'));
  assert.match(rows[0].note, /Registered an existing/);
});

test('a held registration pays nothing even with a registration credit set', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(
    ctxFor(db, {
      body: registerBody({ condition: 'dead_suspected' }),
      config: { ...CONFIG, 'tree.register_credits': 2 },
    }),
  );
  assert.equal(out.needsReview, true);
  assert.equal(out.creditsAwarded, 0);
  assert.equal(ledger(db).length, 0);
  assert.equal(db.cols.profiles.get('u1').treesAlive, 0, 'not counted alive until reviewed');
});

// ---------------------------------------------------------------------------
// The condition is read off the photograph, not taken on trust
// ---------------------------------------------------------------------------

test('registration asks the model about the condition, not only the member', async () => {
  // Without this a registered tree's health was only ever the member's own
  // word for it: a monthly check-in got a model-assessed condition and the
  // registration that started it did not.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({
    photo: {
      ...PHOTO_OK,
      health: 'needs_care',
      healthConfidence: 0.8,
      healthEvidence: ['yellowing leaves', 'dry soil at the base'],
    },
  });

  const out = await register(ctxFor(db, { body: registerBody() }));

  assert.equal(out.health.status, 'needs_care');
  assert.equal(out.health.source, 'ai');
  assert.ok(out.health.confidence > 0);
  assert.deepEqual(out.health.evidence, ['yellowing leaves', 'dry soil at the base']);

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.healthStatus, 'needs_care');
  assert.equal(t.healthSource, 'ai');
  assert.equal(t.healthAssessedAt, '2026-03-04T09:00:00.000Z');
  // And it still earns: an honestly ailing tree is what the programme is for.
  assert.equal(out.needsReview, false);
});

test('the member supplies the condition only when the model could not', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, health: undefined } });

  const out = await register(ctxFor(db, { body: registerBody({ condition: 'damaged' }) }));
  assert.equal(out.health.status, 'damaged');
  assert.equal(out.health.source, 'user');
  assert.equal(treeRow(db, out.tree.$id).healthConfidence, 0, 'a report is not a measurement');
});

test('a tree the model reads as gone is held, however the member described it', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, health: 'dead_suspected', healthConfidence: 0.9 } });

  const out = await register(ctxFor(db, { body: registerBody({ condition: 'healthy' }) }));

  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('health_dead_suspected'));
  // The member said healthy and the model says gone. One of them is wrong and
  // which one matters, so that disagreement is named too.
  assert.ok(out.reasons.includes('condition_disputed'));
  assert.equal(treeRow(db, out.tree.$id).status, 'pending_review');
});

test('a leafless tree is registered, not held, whoever noticed it', async () => {
  // The confusion with the worst consequence, from both directions.
  for (const [photoHealth, condition] of [
    ['leafless_dormant', ''],
    ['leafless_dormant', 'leafless_dormant'],
    ['', 'leafless_dormant'],
  ]) {
    const db = freshDb();
    at('2026-01-10T09:00:00Z');
    visionMock({ photo: { ...PHOTO_OK, health: photoHealth || undefined } });
    const out = await register(ctxFor(db, { body: registerBody({ condition }) }));
    assert.equal(out.needsReview, false, `${photoHealth}/${condition}`);
    assert.equal(treeRow(db, out.tree.$id).healthStatus, 'leafless_dormant');
  }
});

test('an unreadable condition is held rather than guessed at', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, health: 'uncertain', healthConfidence: 0.2 } });
  const out = await register(ctxFor(db, { body: registerBody() }));
  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('health_uncertain'));
});

test('planting records the condition too, by the same reading', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ photo: { ...PHOTO_OK, maturity: 'sapling', health: 'healthy', healthConfidence: 0.9 } });

  const out = await plant(
    ctxFor(db, {
      body: {
        speciesCode: 'neem', ...SPOT, accuracyM: 8, photoFileId: 'p1',
        phash: 'cccc777788889999', mocked: false, plantConfidence: 0.9,
      },
    }),
  );

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.healthStatus, 'healthy');
  assert.equal(t.healthSource, 'ai');
  assert.ok(t.healthAssessedAt);
});

// ---------------------------------------------------------------------------
// Do the baseline angles show one tree?
// ---------------------------------------------------------------------------

test('the submission\'s own angles are compared with each other', async () => {
  // This is the only chance to ask. A tree joining the programme already
  // standing has no planting moment and no prior photograph, so this set *is*
  // its identity, and every future check-in is measured against it.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const prompts = visionMock();
  const out = await register(ctxFor(db, { body: registerBody() }));

  assert.equal(prompts.filter((p) => p.includes('REFERENCE')).length, 1);
  assert.equal(out.baseline.angles, 2);
  assert.equal(out.baseline.checked, true);
  assert.equal(out.baseline.consistent, true);
  assert.equal(out.needsReview, false);
});

test('two different trees submitted as one baseline are held for a person', async () => {
  // The failure this catches corrupts the permanent reference silently: every
  // later comparison would be against a photograph of something else.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ baseline: { ...DIFFERENT_TREE, identityConfidence: 0.9 } });

  const out = await register(ctxFor(db, { body: registerBody() }));

  assert.equal(out.needsReview, true);
  assert.ok(out.reasons.includes('baseline_angles_differ'));
  assert.equal(out.baseline.consistent, false);
  assert.equal(treeRow(db, out.tree.$id).status, 'pending_review');
  assert.ok(db.rows('fraud_flags').some((f) => f.detail.includes('baseline angles differ')));
});

test('an uncertain comparison between two sides is the normal answer, not a problem', async () => {
  // Asking "is this the same tree" of two deliberately different views is a
  // question the comparison is expected to struggle with. Holding on that
  // would send almost every honest registration to a review queue.
  for (const verdict of ['UNCERTAIN', 'INSUFFICIENT_IMAGE']) {
    const db = freshDb();
    at('2026-03-04T09:00:00Z');
    visionMock({ baseline: { ...SAME_TREE, identity: verdict, identityConfidence: 0.3 } });
    const out = await register(ctxFor(db, { body: registerBody() }));
    assert.equal(out.needsReview, false, verdict);
    assert.equal(out.baseline.consistent, true, verdict);
  }
});

test('a contradiction the model is unsure of does not hold the registration', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  visionMock({ baseline: { ...DIFFERENT_TREE, identityConfidence: 0.2 } });
  const out = await register(ctxFor(db, { body: registerBody() }));
  assert.equal(out.needsReview, false);
  assert.equal(out.baseline.consistent, true);
});

test('a single angle has nothing to compare, and is not treated as a failure', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const prompts = visionMock();
  const out = await register(
    ctxFor(db, {
      body: registerBody({ photoFileIds: ['solo'], phashes: ['aaaa111122223333'] }),
      config: { ...CONFIG, 'tree.register_require_angles': 1 },
    }),
  );
  assert.equal(prompts.filter((p) => p.includes('REFERENCE')).length, 0, 'no call made');
  assert.equal(out.baseline.checked, false);
  assert.equal(out.baseline.consistent, true);
  assert.equal(out.needsReview, false);
});

test('a provider outage does not hold every registration', async () => {
  // Punishing members for something they cannot see or affect.
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  const out = await register(ctxFor(db, { body: registerBody() }));
  assert.equal(out.baseline.checked, false);
  assert.equal(out.needsReview, false);
  assert.equal(treeRow(db, out.tree.$id).status, 'alive');
});

test('the baseline check can be switched off without breaking registration', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const prompts = visionMock({ baseline: { ...DIFFERENT_TREE, identityConfidence: 0.95 } });
  const out = await register(
    ctxFor(db, {
      body: registerBody(),
      config: { ...CONFIG, 'vision.baseline_consistency': false },
    }),
  );
  assert.equal(prompts.filter((p) => p.includes('REFERENCE')).length, 0);
  assert.equal(out.baseline.checked, false);
  assert.equal(out.needsReview, false);
});

test('a client cannot declare its own origin, dates or species name', async () => {
  const db = freshDb();
  at('2026-03-04T09:00:00Z');
  const out = await register(
    ctxFor(db, {
      body: registerBody({
        origin: 'planted',
        plantedAt: '2001-01-01T00:00:00.000Z',
        registeredAt: '2001-01-01T00:00:00.000Z',
        speciesName: 'Giant Sequoia',
        status: 'alive',
        verificationCount: 11,
        creditsVested: 9999,
        maturity: 'sapling',
      }),
    }),
  );

  const t = treeRow(db, out.tree.$id);
  assert.equal(t.origin, 'existing', 'the route decides this, not the caller');
  assert.equal(t.plantedAt, '2026-03-04T09:00:00.000Z');
  assert.equal(t.registeredAt, '2026-03-04T09:00:00.000Z');
  assert.equal(t.speciesName, 'Neem', 'from the catalogue, not the request');
  assert.equal(t.verificationCount, 0);
  assert.equal(t.creditsVested, 0);
  assert.equal(t.maturity, 'mature', 'what the photo showed, not what was claimed');
});
