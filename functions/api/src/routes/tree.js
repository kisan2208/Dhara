import { randomInt } from 'node:crypto';
import { ID, Query, Permission, Role } from 'node-appwrite';
import {
  BUCKET,
  COL,
  DB,
  Rejected,
  clamp,
  distanceM,
  geohash,
  monthKey,
  nowIso,
  num,
  str,
} from '../lib/context.js';
import { award, bumpStats, checkAndStorePhash, flag, notify } from '../lib/ledger.js';
import { decide, inspectPhoto, onUnavailable, summarise } from '../lib/vision.js';
import {
  checkBaselineConsistency,
  comparePhotos,
  decideComparison,
  onComparisonUnavailable,
  summariseComparison,
} from '../lib/identity.js';
import { USER_CONDITIONS, needsReviewForHealth, normaliseHealth } from '../lib/health.js';
import {
  UNKNOWN_SPECIES_CODE,
  isUnknownSpecies,
  normaliseMaturity,
  originMatchesStage,
} from '../lib/maturity.js';
import { checkForDuplicate } from '../lib/duplicates.js';
import { recordInspection } from '../lib/inspections.js';
import {
  assertOwnedPhoto,
  enforceSubmissionRate,
  fileAlreadyUsed,
  requirePhash,
  treeIdForPhoto,
} from '../lib/uploads.js';
import { computeStreak } from '../lib/streak.js';
import {
  listMissedPeriods,
  markPeriodsRecovered,
  processMissedPeriods,
  summariseMissed,
} from '../lib/missed.js';
import {
  addMonthsUtc,
  classifyCheckIn,
  nextWindowAfter,
  periodKeyOf,
  tuning,
} from '../lib/tree_schedule.js';

const MARKER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function markerCode() {
  let out = 'DT-';
  for (let i = 0; i < 8; i++) {
    out += MARKER_ALPHABET[randomInt(MARKER_ALPHABET.length)];
  }
  return out;
}

/**
 * The rest of the GPS reading, made safe to write.
 *
 * Values are clamped into the ranges the schema declares rather than validated
 * and rejected. A device that reports a nonsense altitude or a negative speed
 * (geolocator uses -1 for "unknown" on some platforms) should not cost a user a
 * legitimately planted tree — but a float outside an attribute's min/max fails
 * the whole document write, so it cannot be passed through untouched either.
 */
function gpsDetail(body) {
  const detail = {
    altitudeM: clamp(num(body.altitudeM, 0), -1000, 10000),
    altitudeAccuracyM: clamp(num(body.altitudeAccuracyM, 0), 0, 10000),
    headingDeg: clamp(num(body.headingDeg, 0), 0, 360),
    speedMps: clamp(num(body.speedMps, 0), 0, 1000),
  };

  // The device's own clock, so a claim rather than a fact. Deliberately stored
  // as given and never reconciled against server time: the two disagreeing is
  // itself worth having, and overwriting it with `now` would erase the only
  // evidence of a tampered clock. Dropped entirely if it is not a real date,
  // because an unwritable value would fail the plant.
  const capturedAt = new Date(str(body.fixCapturedAt));
  const ms = capturedAt.getTime();
  const plausible =
    Number.isFinite(ms) &&
    ms > Date.UTC(2000, 0, 1) &&
    ms < Date.UTC(2100, 0, 1);
  if (plausible) detail.fixCapturedAt = capturedAt.toISOString();

  return detail;
}

/**
 * The free checks on a location reading: is it real, is it honest, is it sharp.
 *
 * Split out from the photo checks and run first because all three are local
 * comparisons costing nothing, while the photo checks cost a model call and a
 * stored hash. Failing here therefore spends nothing and, crucially, stores
 * nothing — so a refused submission cannot consume the member's month.
 */
async function screenLocation({
  databases,
  user,
  config,
  lat,
  lng,
  accuracyM,
  mocked,
  refType,
  refId,
}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    throw new Rejected('no_location', 'We could not read your location. Try again outdoors.');
  }
  // Out-of-range coordinates cannot be a real fix, and would fail the float
  // bounds the schema declares anyway.
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Rejected('no_location', 'That location reading is not valid. Try again outdoors.');
  }

  // A mocked fix is disqualifying on its own: it means a spoofing app is
  // active, so no other signal from this device can be trusted.
  if (mocked) {
    await flag(databases, {
      userId: user.$id,
      kind: 'mock_location',
      severity: 'critical',
      detail: 'Mock location provider active',
      refType,
      refId,
      trustScoreDelta: -25,
    });
    throw new Rejected(
      'mock_location',
      'Your device is reporting a fake location. Turn off any GPS spoofing app and try again.',
    );
  }

  const maxAccuracy = num(config['tree.max_gps_accuracy_m'], 20);
  if (accuracyM > maxAccuracy) {
    throw new Rejected(
      'poor_gps_accuracy',
      `Waiting for a better GPS signal (need ${maxAccuracy} m or better, currently ${Math.round(accuracyM)} m). Step into the open.`,
    );
  }
}

/**
 * The photo checks: has this image been used before, and what is in it.
 *
 * Every one of these runs server-side against the stored upload. The client
 * performs its own first purely so it can show a helpful message before
 * uploading, and its `plantConfidence` is a hint that can be anything a patched
 * APK wants — it is never what decides whether credits are paid.
 */
async function screenPhoto({
  databases,
  storage,
  user,
  config,
  plantConfidence,
  phash,
  refType,
  refId,
  photoFileId,
  declaredSpecies = '',
  isVerify = false,
  // 'plant' | 'register' | 'verify'. Decides which questions the model is
  // asked; a registration is never asked about freshly dug soil.
  intent = null,
  // Set by a caller that has already checked ownership of every file it is
  // about to screen, so the lookup is not repeated per photo.
  ownershipChecked = false,
  log = () => {},
}) {
  const reasons = [];

  // The hash and the file id both arrive in the request body, so neither is
  // believed until it has been checked against what the server can see.
  requirePhash(phash);
  if (!ownershipChecked) {
    await assertOwnedPhoto(storage, {
      bucketId: BUCKET.treePhotos,
      fileId: photoFileId,
      userId: user.$id,
    });
  }
  if (await fileAlreadyUsed(databases, { userId: user.$id, fileId: photoFileId, refType, refId })) {
    throw new Rejected(
      'photo_already_used',
      'That photo has already been used. Take a fresh one of the tree as it looks today.',
    );
  }
  const minConfidence = num(config['tree.plant_confidence_min'], 0.55);
  const phashThreshold = num(config['fraud.phash_hamming_threshold'], 8);

  // Perceptual hash: catches re-uploads and internet photos. Runs before the
  // model because it is a local database lookup — no point paying for an
  // inference on a photo that is already disqualified.
  //
  // This answers "is this the same *image*", which is a reuse question. It is
  // never read as evidence about which tree is pictured: that would reward
  // photographing a tree from the identical spot every month and penalise
  // walking round it. Identity is judged separately, in lib/identity.js.
  const dup = await checkAndStorePhash(databases, {
    phash,
    userId: user.$id,
    refType,
    refId,
    fileId: photoFileId,
    threshold: phashThreshold,
  });

  if (dup.duplicate) {
    await flag(databases, {
      userId: user.$id,
      kind: 'duplicate_photo',
      severity: dup.sameUser ? 'high' : 'critical',
      detail: `hamming ${dup.nearest} vs ${dup.matchRef}`,
      refType,
      refId,
      trustScoreDelta: dup.sameUser ? -15 : -30,
    });
    throw new Rejected(
      'duplicate_photo',
      'That photo has already been used. Take a fresh one of the tree as it looks today.',
      { nearest: dup.nearest },
    );
  }

  // Ask the server-side model what is actually in the photo. This is the
  // authority on the contents of the frame.
  //
  // When the model has no opinion (no key, outage, daily free-tier cap,
  // timeout) `vision.on_unavailable` decides: `approve` rides on the GPS +
  // pHash + ML Kit checks above, `review` holds the submission for a person.
  // Turning the check off in config is a deliberate choice and adds no reason.
  const { verdict, meta } = await inspectPhoto({
    storage,
    bucketId: BUCKET.treePhotos,
    fileId: photoFileId,
    declaredSpecies,
    isVerify,
    intent: intent ?? (isVerify ? 'verify' : 'plant'),
    config,
    log,
  });

  const ai =
    meta.status === 'ok'
      ? decide(verdict, config)
      : meta.status === 'skipped'
        ? { action: 'approve', reasons: [], confidence: 0 }
        : onUnavailable(config);

  // Logged before any rejection is thrown, so refused photos are recorded too.
  // A skipped check (turned off in config) made no call and is not logged.
  if (meta.status !== 'skipped') {
    await recordInspection(
      databases,
      { userId: user.$id, refType, refId, fileId: photoFileId, meta, verdict, ai },
      log,
    );
  }

  if (ai.action === 'reject') {
    const screenPhotoFlag = ai.reasons.includes('ai_screen_photo');
    await flag(databases, {
      userId: user.$id,
      // Reusing the existing enum values deliberately: Appwrite cannot widen an
      // enum attribute in place, so a new `kind` here would fail to write on
      // any project provisioned before this change.
      kind: screenPhotoFlag ? 'manual_report' : 'not_a_plant',
      severity: 'high',
      detail: `ai rejected: ${summarise(verdict)}`,
      refType,
      refId,
      trustScoreDelta: -20,
    });
    throw new Rejected(
      screenPhotoFlag ? 'ai_screen_photo' : 'ai_not_a_plant',
      screenPhotoFlag
        ? 'That looks like a photo of a screen rather than a real tree. Take a fresh photo of the plant itself.'
        : 'We could not find a real plant in that photo. Get the whole sapling in frame with the ground visible.',
      { confidence: ai.confidence },
    );
  }

  reasons.push(...ai.reasons);

  // ML Kit label check: is there a plant in frame at all? Only a review signal
  // now — the server's own verdict above is what carries weight.
  if (plantConfidence > 0 && plantConfidence < minConfidence) {
    await flag(databases, {
      userId: user.$id,
      kind: 'not_a_plant',
      severity: 'medium',
      detail: `client confidence ${plantConfidence.toFixed(2)}`,
      refType,
      refId,
    });
    if (!verdict) reasons.push('We could not clearly see a plant in that photo.');
  }

  return {
    reasons,
    phashNearest: dup.nearest,
    aiVerdict: summarise(verdict),
    aiConfidence: ai.confidence,
    aiModel: meta.status === 'ok' ? meta.model : '',
    // What the model read off the photo, for the caller to record beside the
    // member's own choices rather than over them.
    observedSpecies: verdict?.species ?? '',
    maturity: verdict?.maturity ?? '',
    health: verdict?.health ?? '',
    healthConfidence: verdict?.healthConfidence ?? 0,
    healthEvidence: verdict?.healthEvidence ?? [],
  };
}

/**
 * Creates the tree under an id derived from its photograph.
 *
 * One upload can therefore register one tree: sending the same request again,
 * or reusing the photo for a second spot, hits the database's duplicate-id
 * refusal instead of paying a second planting credit.
 */
async function createTreeOnce(databases, id, data, permissions) {
  try {
    return await databases.createDocument(DB, COL.trees, id, data, permissions);
  } catch (e) {
    if (e?.code === 409) {
      throw new Rejected(
        'photo_already_used',
        'That photo has already registered a tree. Check My Trees, or take a new photo for another tree.',
      );
    }
    throw e;
  }
}

export async function plant({ databases, storage, user, body, config, log }) {
  const lat = num(body.lat, NaN);
  const lng = num(body.lng, NaN);
  const accuracyM = num(body.accuracyM, 999);
  const mocked = body.mocked === true;
  const photoFileId = str(body.photoFileId, 64);
  const phash = str(body.phash, 32);
  const speciesCode = str(body.speciesCode, 48) || 'other';
  const plantConfidence = clamp(num(body.plantConfidence, 0), 0, 1);

  if (!photoFileId) {
    throw new Rejected('missing_photo', 'A photo of the planted sapling is required.');
  }

  const profile = await databases.getDocument(DB, COL.profiles, user.$id);
  if (profile.isBanned) {
    throw new Rejected('account_suspended', 'This account is suspended.');
  }
  await enforceSubmissionRate(databases, { userId: user.$id, config });

  // Every upload gets a distinct fileId, which keeps all earlier plant photos
  // inside the duplicate comparison while still letting a retry of this exact
  // upload through. A constant here would disable duplicate detection.
  const refId = photoFileId;

  await screenLocation({
    databases,
    user,
    config,
    lat,
    lng,
    accuracyM,
    mocked,
    refType: 'tree_plant',
    refId,
  });

  // Two trees cannot occupy the same spot. Geohash prefix keeps this a bounded
  // query: precision 7 is roughly a 150 m cell. Checked before the photo work
  // because it is one indexed read, where the photo checks cost a model call.
  const minSpacing = num(config['tree.min_spacing_m'], 3);
  const cell = geohash(lat, lng, 7);
  const nearby = await databases.listDocuments(DB, COL.trees, [
    Query.startsWith('geohash', cell),
    Query.limit(100),
  ]);

  for (const other of nearby.documents) {
    const d = distanceM(lat, lng, other.lat, other.lng);
    if (d < minSpacing) {
      const mine = other.ownerId === user.$id;
      throw new Rejected(
        'too_close',
        mine
          ? `You already registered "${other.nickname || other.speciesName}" ${Math.round(d)} m away. Trees must be at least ${minSpacing} m apart.`
          : `Another member already registered a tree ${Math.round(d)} m from here.`,
        { distanceM: Math.round(d) },
      );
    }
  }

  const screen = await screenPhoto({
    databases,
    storage,
    user,
    config,
    plantConfidence,
    phash,
    refType: 'tree_plant',
    refId,
    photoFileId,
    declaredSpecies: speciesCode,
    isVerify: false,
    intent: 'plant',
    log,
  });

  const species = await loadSpecies(databases, speciesCode);
  const vestingMonths = num(config['tree.vesting_months'], 12);
  const now = new Date();
  const options = tuning(config);

  // The first check-in opens next month, so credits vest over time rather than
  // paying out up front. addMonthsUtc rather than setUTCMonth: the latter
  // overflows, so a tree planted on the 31st had its first window land in the
  // month after next and February was skipped entirely.
  const first = nextWindowAfter(now, options);

  const needsReview =
    screen.reasons.length > 0 ||
    (profile.trustScore ?? 100) < num(config['fraud.trust_score_block_below'], 40);

  const tree = await createTreeOnce(
    databases,
    treeIdForPhoto(photoFileId),
    {
      ownerId: user.$id,
      speciesCode,
      speciesName: species?.name || 'Tree',
      nickname: str(body.nickname, 64),
      lat,
      lng,
      geohash: geohash(lat, lng, 9),
      accuracyM,
      addressLabel: str(body.addressLabel, 256),
      ...gpsDetail(body),
      origin: 'planted',
      plantPhotoFileId: photoFileId,
      plantPhash: phash,
      baselinePhotoFileIds: photoFileId,
      plantedAt: nowIso(),
      status: needsReview ? 'pending_review' : 'alive',
      rejectReason: needsReview ? screen.reasons.join(' ') : '',
      verificationCount: 0,
      consecutiveMisses: 0,
      heightCm: Math.max(0, Math.round(num(body.heightCm, 0))),
      creditsVested: 0,
      creditsPending: 0,
      vestingMonths,
      nextVerifyAfter: first.opensAt.toISOString(),
      verifyWindowEnd: first.closesAt.toISOString(),
      mockLocationDetected: false,
      deviceIntegrityOk: true,
      markerCode: markerCode(),
      aiVerdict: screen.aiVerdict,
      aiConfidence: screen.aiConfidence,
      aiModel: screen.aiModel,
      // The planting photo is both the first observation and the permanent
      // identity reference, so it is also the newest approved evidence until a
      // check-in replaces it.
      lastApprovedPhotoFileId: needsReview ? '' : photoFileId,
      lastApprovedAt: needsReview ? null : nowIso(),
      missedPeriods: 0,
      recoveryCount: 0,
      healthStatus: normaliseHealth(screen.health),
      healthConfidence: screen.health ? screen.healthConfidence : 0,
      healthAssessedAt: screen.health ? nowIso() : null,
      healthSource: screen.health ? 'ai' : '',
      identityVerdict: '',
      identityConfidence: 0,
      maturity: normaliseMaturity(screen.maturity),
      speciesObserved: str(screen.observedSpecies, 64),
      speciesConfidence: screen.aiConfidence ?? 0,
    },
    [Permission.read(Role.user(user.$id))],
  );

  const plantCredits = num(config['tree.plant_credits'], 5);
  let result = { applied: false, balance: profile.creditsAvailable ?? 0 };

  if (!needsReview && plantCredits > 0) {
    result = await award(databases, {
      userId: user.$id,
      delta: plantCredits,
      source: 'tree_plant',
      refId: tree.$id,
      idempotencyKey: `tree_plant:${tree.$id}`,
      note: `Planted ${species?.name || 'a tree'}`,
      stats: { treesPlanted: 1, treesAlive: 1 },
      config,
    });
  } else {
    await bumpStats(databases, user.$id, { treesPlanted: 1 });
  }

  await notify(databases, {
    userId: user.$id,
    title: needsReview ? 'Tree submitted for review' : 'Tree registered',
    body: needsReview
      ? 'Our team will take a look shortly. You will hear back within 48 hours.'
      : `Come back after ${first.opensAt.toDateString()} for your first check-in.`,
    type: 'verify_result',
    refId: tree.$id,
    deepLink: `dhara://tree/${tree.$id}`,
  });

  return {
    tree,
    workflow: 'NEW_TREE_PLANTING',
    creditsAwarded: result.applied ? plantCredits : 0,
    balance: result.balance,
    needsReview,
    reasons: screen.reasons,
  };
}

/**
 * EXISTING_TREE_REGISTRATION — a tree that was already standing.
 *
 * The second of the two workflows, and a different thing from planting. There
 * is no planting moment to verify, no fresh soil to look for, and no reason to
 * expect a sapling: the tree may be thirty years old, hollow, leafless or
 * damaged, and recording it accurately in that state is the whole point.
 *
 * What it deliberately does not do: pay. `tree.register_credits` is 0, and
 * should stay 0. A planted sapling is scarce — the member had to plant it. A
 * mature tree is not: there is one outside every window, so a credit for
 * photographing one is unbounded free money, and the fraud would not even be
 * fraud. The reward for an existing tree is the monthly monitoring credit,
 * earned the same way a planted tree earns it, which requires turning up at the
 * tree every month for a year.
 *
 * Identity rests on a set of baseline photographs from different angles rather
 * than a single planting shot, because a mature tree photographed from one side
 * is genuinely hard to re-identify from the other.
 */
export async function register({ databases, storage, user, body, config, log }) {
  const lat = num(body.lat, NaN);
  const lng = num(body.lng, NaN);
  const accuracyM = num(body.accuracyM, 999);
  const mocked = body.mocked === true;
  const speciesCode = str(body.speciesCode, 48) || UNKNOWN_SPECIES_CODE;
  const plantConfidence = clamp(num(body.plantConfidence, 0), 0, 1);
  const heightCm = Math.max(0, Math.round(num(body.heightCm, 0)));
  const conditionNote = str(body.conditionNote, 512);

  const rawCondition = str(body.condition, 16).toLowerCase();
  const userCondition = USER_CONDITIONS.includes(rawCondition) ? rawCondition : '';

  // One or more baseline views. The first is the primary reference.
  const photos = Array.isArray(body.photoFileIds)
    ? body.photoFileIds.map((id) => str(id, 64)).filter(Boolean).slice(0, 6)
    : [str(body.photoFileId, 64)].filter(Boolean);
  const hashes = Array.isArray(body.phashes)
    ? body.phashes.map((h) => str(h, 32))
    : [str(body.phash, 32)];

  // The same file twice is one angle, not two.
  const seen = new Set();
  const keep = photos.map((id) => (seen.has(id) ? false : (seen.add(id), true)));
  const uniquePhotos = photos.filter((_, i) => keep[i]);
  const uniqueHashes = hashes.filter((_, i) => keep[i] ?? true);
  photos.length = 0;
  photos.push(...uniquePhotos);
  hashes.length = 0;
  hashes.push(...uniqueHashes);

  const wantAngles = Math.max(1, Math.round(num(config['tree.register_require_angles'], 2)));
  if (!photos.length) {
    throw new Rejected('missing_photo', 'A photo of the tree is required.');
  }
  if (photos.length < wantAngles) {
    throw new Rejected(
      'need_more_angles',
      `Take ${wantAngles} photos from different sides of the tree. One view of a `
        + 'full-grown tree is not enough to recognise it again next month.',
      { have: photos.length, need: wantAngles },
    );
  }

  const profile = await databases.getDocument(DB, COL.profiles, user.$id);
  if (profile.isBanned) {
    throw new Rejected('account_suspended', 'This account is suspended.');
  }

  await enforceSubmissionRate(databases, { userId: user.$id, config });
  for (const fileId of photos) {
    await assertOwnedPhoto(storage, {
      bucketId: BUCKET.treePhotos,
      fileId,
      userId: user.$id,
    });
  }

  const refId = photos[0];

  await screenLocation({
    databases,
    user,
    config,
    lat,
    lng,
    accuracyM,
    mocked,
    refType: 'tree_plant',
    refId,
  });

  // Is there already a tree here, and is it this one? Before the photo
  // inspection, because a duplicate is refused outright and there is no point
  // paying for an inspection of a tree already on the books.
  const duplicate = await checkForDuplicate(databases, storage, {
    lat,
    lng,
    ownerId: user.$id,
    photoFileIds: photos,
    speciesName: speciesCode,
    config,
    log,
  });

  if (duplicate.outcome === 'duplicate') {
    const mine = duplicate.comparisons?.find((c) => c.treeId === duplicate.treeId)?.ownerId === user.$id;
    await flag(databases, {
      userId: user.$id,
      kind: 'duplicate_photo',
      severity: mine ? 'high' : 'critical',
      detail: `existing tree already registered as ${duplicate.treeId} (${duplicate.distanceM} m)`,
      refType: 'tree',
      refId: duplicate.treeId,
      trustScoreDelta: mine ? -10 : -25,
    });
    throw new Rejected(
      'tree_already_registered',
      mine
        ? 'You have already registered this tree. Check it in from My Trees instead.'
        : 'This tree is already registered by another member. Pick a different tree.',
      { distanceM: duplicate.distanceM },
    );
  }

  // Every baseline photo is hashed and inspected. A set of angles is the
  // identity record, so a reused or fabricated frame inside the set matters as
  // much as the first one.
  const screens = [];
  for (const [index, fileId] of photos.entries()) {
    screens.push(
      await screenPhoto({
        databases,
        storage,
        user,
        config,
        plantConfidence: index === 0 ? plantConfidence : 0,
        phash: hashes[index] ?? '',
        refType: 'tree_plant',
        refId: fileId,
        photoFileId: fileId,
        declaredSpecies: isUnknownSpecies(speciesCode) ? '' : speciesCode,
        // Not a planting: no fresh soil is expected and none is asked about.
        intent: 'register',
        ownershipChecked: true,
        log,
      }),
    );
  }

  const primary = screens[0];
  const reasons = screens.flatMap((s) => s.reasons);

  // The model's read of age and species, recorded beside the member's choice
  // rather than over it.
  const maturity = normaliseMaturity(primary.maturity);
  if (!originMatchesStage('existing', maturity)) reasons.push('origin_stage_mismatch');

  // Do the baseline photographs actually show one tree?
  //
  // This is the only chance to ask. A tree that joins the programme already
  // standing has no planting moment and no prior photograph, so this set *is*
  // its identity — and every future check-in is compared against it. Two
  // different trees submitted as one tree's baseline would corrupt that
  // permanently and silently.
  const baseline = await checkBaselineConsistency({
    storage,
    bucketId: BUCKET.treePhotos,
    photoFileIds: photos,
    speciesName: isUnknownSpecies(speciesCode) ? '' : speciesCode,
    config,
    log,
  });
  if (!baseline.consistent) {
    reasons.push(...baseline.reasons);
    await flag(databases, {
      userId: user.$id,
      kind: 'manual_report',
      severity: 'medium',
      detail: `baseline angles differ: ${baseline.detail}`,
      refType: 'tree',
      refId: refId,
    });
  }

  // The condition, read off the photograph rather than taken on trust.
  //
  // Without this a registered tree's health was only ever the member's own
  // word for it: a monthly check-in got a model-assessed condition and the
  // registration that started it did not. `dead_suspected` and `uncertain`
  // route to a person on exactly the same terms as at check-in time.
  const observedHealth = normaliseHealth(primary.health);
  const health = observedHealth || normaliseHealth(userCondition);
  const healthSource = observedHealth ? 'ai' : userCondition ? 'user' : '';

  if (observedHealth && needsReviewForHealth(observedHealth)) {
    reasons.push(
      observedHealth === 'dead_suspected' ? 'health_dead_suspected' : 'health_uncertain',
    );
  }

  // The member and the model disagreeing about whether the tree is alive is
  // worth a person's time in either direction — one of them is wrong, and
  // which one matters.
  if (
    userCondition &&
    observedHealth &&
    userCondition !== observedHealth &&
    (needsReviewForHealth(userCondition) || needsReviewForHealth(observedHealth))
  ) {
    reasons.push('condition_disputed');
  }

  const species = await loadSpecies(databases, speciesCode);
  if (duplicate.outcome === 'review') reasons.push(...duplicate.reasons);

  // A member reporting their tree as gone is the one condition that should not
  // simply be filed. Registering a dead tree is either a mistake or an attempt
  // to start a monitoring schedule on something that will never change, and
  // either way a person should see it.
  //
  // `damaged`, `needs_care` and `leafless_dormant` deliberately pass straight
  // through: the programme monitors trees in every condition, and making
  // somebody queue for review because they were honest about a split trunk
  // would teach them to stop being honest.
  if (userCondition === 'dead_suspected') reasons.push('reported_dead_suspected');

  const needsReview =
    reasons.length > 0 ||
    (profile.trustScore ?? 100) < num(config['fraud.trust_score_block_below'], 40);

  const options = tuning(config);
  const now = new Date();
  const first = nextWindowAfter(now, options);

  const tree = await createTreeOnce(
    databases,
    treeIdForPhoto(photos[0]),
    {
      ownerId: user.$id,
      origin: 'existing',
      speciesCode,
      speciesName: species?.name || 'Tree',
      speciesObserved: str(primary.observedSpecies, 64),
      speciesConfidence: primary.aiConfidence ?? 0,
      nickname: str(body.nickname, 64),
      lat,
      lng,
      geohash: geohash(lat, lng, 9),
      accuracyM,
      addressLabel: str(body.addressLabel, 256),
      ...gpsDetail(body),
      // The primary baseline view. Named plantPhotoFileId because it plays the
      // same role every later comparison measures against; for an existing tree
      // it is the registration photograph rather than a planting one.
      plantPhotoFileId: photos[0],
      plantPhash: hashes[0] ?? '',
      baselinePhotoFileIds: photos.join(',').slice(0, 256),
      // The server's clock, for both. There is no witnessed planting date for a
      // tree that was already standing, and accepting a member's claim about
      // when it was planted would be recording a guess as a fact.
      plantedAt: nowIso(),
      registeredAt: nowIso(),
      maturity,
      status: needsReview ? 'pending_review' : 'alive',
      rejectReason: needsReview ? reasons.join(' ') : '',
      verificationCount: 0,
      consecutiveMisses: 0,
      heightCm,
      creditsVested: 0,
      creditsPending: 0,
      vestingMonths: num(config['tree.vesting_months'], 12),
      nextVerifyAfter: first.opensAt.toISOString(),
      verifyWindowEnd: first.closesAt.toISOString(),
      mockLocationDetected: false,
      deviceIntegrityOk: true,
      markerCode: markerCode(),
      aiVerdict: primary.aiVerdict,
      aiConfidence: primary.aiConfidence,
      aiModel: primary.aiModel,
      lastApprovedPhotoFileId: needsReview ? '' : photos[0],
      lastApprovedAt: needsReview ? null : nowIso(),
      missedPeriods: 0,
      recoveryCount: 0,
      healthStatus: health,
      healthConfidence: observedHealth ? primary.healthConfidence : 0,
      healthAssessedAt: health ? nowIso() : null,
      healthSource,
      identityVerdict: '',
      identityConfidence: 0,
      duplicateOfTreeId: duplicate.outcome === 'review' ? duplicate.treeId : '',
      duplicateConfidence: duplicate.outcome === 'review' ? duplicate.confidence : 0,
      duplicateDistanceM: duplicate.outcome === 'review' ? duplicate.distanceM : 0,
    },
    [Permission.read(Role.user(user.$id))],
  );

  // Zero by default, and the ledger is left untouched when it is zero rather
  // than carrying rows worth nothing.
  const registerCredits = Math.max(0, Math.round(num(config['tree.register_credits'], 0)));
  let result = { applied: false, balance: profile.creditsAvailable ?? 0 };

  if (!needsReview && registerCredits > 0) {
    result = await award(databases, {
      userId: user.$id,
      delta: registerCredits,
      // Reuses the planting source because the ledger's `source` is an Appwrite
      // enum and provision.mjs never updates an existing attribute — a new
      // value would simply never appear on a project already provisioned, and
      // then every write using it would fail. The note and the distinct
      // idempotency key are what tell the two apart in an audit.
      source: 'tree_plant',
      refId: tree.$id,
      idempotencyKey: `tree_register:${tree.$id}`,
      note: `Registered an existing ${species?.name || 'tree'}`,
      stats: { treesAlive: 1 },
      config,
    });
  } else if (!needsReview) {
    // Counted as alive, but not as planted: the member did not plant it.
    await bumpStats(databases, user.$id, { treesAlive: 1 });
  }

  await notify(databases, {
    userId: user.$id,
    title: needsReview ? 'Tree submitted for review' : 'Tree registered',
    body: needsReview
      ? 'Our team will take a look shortly. You will hear back within 48 hours.'
      : `Registering an existing tree earns no credits. Check in on it after `
        + `${first.opensAt.toDateString()} and every month after that to start earning.`,
    type: 'verify_result',
    refId: tree.$id,
    deepLink: `dhara://tree/${tree.$id}`,
  });

  return {
    tree,
    workflow: 'EXISTING_TREE_REGISTRATION',
    creditsAwarded: result.applied ? registerCredits : 0,
    balance: result.balance,
    needsReview,
    reasons,
    maturity,
    speciesObserved: str(primary.observedSpecies, 64),
    health: {
      status: health,
      confidence: observedHealth ? primary.healthConfidence : 0,
      source: healthSource,
      evidence: primary.healthEvidence ?? [],
    },
    baseline: {
      angles: photos.length,
      checked: baseline.checked,
      consistent: baseline.consistent,
      verdict: baseline.verdict,
    },
    duplicate: {
      outcome: duplicate.outcome,
      treeId: duplicate.treeId,
      candidates: duplicate.candidates ?? 0,
      compared: duplicate.compared ?? 0,
    },
    nextVerifyAfter: first.opensAt.toISOString(),
    verifyWindowEnd: first.closesAt.toISOString(),
  };
}

/** The monthly check-in. */
export async function verify(ctx) {
  return checkIn({ ...ctx, intent: 'verify' });
}

/**
 * The same observation, submitted after one or more periods were missed.
 *
 * A separate route so the app can offer an honest, differently worded flow —
 * but it runs the same code and the server decides what kind of check-in this
 * actually is. A client cannot claim a recovery to lower the bar, nor claim a
 * normal check-in to avoid the stricter identity test.
 */
export async function recover(ctx) {
  return checkIn({ ...ctx, intent: 'recovery' });
}

async function checkIn({ databases, storage, user, body, config, log, intent }) {
  const treeId = str(body.treeId, 64);
  const lat = num(body.lat, NaN);
  const lng = num(body.lng, NaN);
  const accuracyM = num(body.accuracyM, 999);
  const mocked = body.mocked === true;
  const photoFileId = str(body.photoFileId, 64);
  const phash = str(body.phash, 32);
  const plantConfidence = clamp(num(body.plantConfidence, 0), 0, 1);
  const heightCm = Math.max(0, Math.round(num(body.heightCm, 0)));
  const conditionNote = str(body.conditionNote, 512);
  const growthNote = str(body.growthNote, 512);

  // What the member says about the tree, kept separate from what the model
  // concluded. An unrecognised value is dropped rather than trusted.
  const rawCondition = str(body.condition, 16).toLowerCase();
  const userCondition = USER_CONDITIONS.includes(rawCondition) ? rawCondition : '';

  if (!treeId) throw new Rejected('missing_tree', 'Which tree is this for?');
  if (!photoFileId) throw new Rejected('missing_photo', 'A fresh photo is required.');

  let tree;
  try {
    tree = await databases.getDocument(DB, COL.trees, treeId);
  } catch (e) {
    if (e.code === 404) throw new Rejected('tree_not_found', 'That tree no longer exists.');
    throw e;
  }

  // Ownership is checked against the JWT-resolved user, never a body field.
  if (tree.ownerId !== user.$id) {
    await flag(databases, {
      userId: user.$id,
      kind: 'manual_report',
      severity: 'high',
      detail: `attempted ${intent} of foreign tree ${treeId}`,
      refType: 'tree',
      refId: treeId,
      trustScoreDelta: -20,
    });
    throw new Rejected('not_your_tree', 'That tree belongs to someone else.');
  }

  if (['dead', 'rejected'].includes(tree.status)) {
    throw new Rejected('tree_closed', 'This tree is no longer being tracked.');
  }
  if (tree.status === 'pending_review') {
    throw new Rejected('tree_in_review', 'This tree is still being reviewed.');
  }

  await enforceSubmissionRate(databases, { userId: user.$id, config });

  const now = new Date();
  const key = monthKey(now);
  const options = tuning(config);

  // The unique index on (treeId, monthKey) is the real guard; this read just
  // produces a friendlier message.
  //
  // Only a submission that actually counted blocks a retry. A hard rejection
  // must never consume the month, or one bad GPS fix would cost the user a
  // check-in and push the tree toward being marked missed.
  const already = await databases.listDocuments(DB, COL.treeVerifications, [
    Query.equal('treeId', treeId),
    Query.equal('monthKey', key),
    Query.equal('status', ['approved', 'manual_review']),
    Query.limit(1),
  ]);
  if (already.documents.length) {
    throw new Rejected(
      'already_verified',
      'You have already checked in on this tree this month. Come back next month.',
    );
  }

  // Bring the tree's missed-period record up to date before judging anything.
  //
  // Done here, not only on a schedule, so a member's standing is correct even
  // if the scheduled sweep has never run, is behind, or failed last night. It
  // is idempotent, so doing it in both places costs nothing and the two can
  // never disagree.
  const swept = await processMissedPeriods(databases, { tree, now, config, log });
  if (swept.status && swept.status !== tree.status) tree = { ...tree, status: swept.status };
  tree = {
    ...tree,
    consecutiveMisses: swept.consecutiveMisses,
    missedPeriods: swept.missedPeriods,
    ...(swept.window
      ? {
          nextVerifyAfter: swept.window.opensAt.toISOString(),
          verifyWindowEnd: swept.window.closesAt.toISOString(),
        }
      : {}),
  };

  const decision = classifyCheckIn({
    tree,
    now,
    config,
    // The sweep above already folded newly detected periods into this count,
    // so passing it again would double it.
    missedCount: swept.consecutiveMisses,
  });

  if (!decision.allowed) {
    if (decision.code === 'window_not_open') {
      const opensAt = decision.window?.opensAt ?? new Date(tree.nextVerifyAfter);
      throw new Rejected('window_not_open', `Check-in opens ${opensAt.toDateString()}.`, {
        opensAt: opensAt.toISOString(),
      });
    }
    if (decision.code === 'recovery_window_passed') {
      throw new Rejected(
        'recovery_window_passed',
        `This tree has been unverified for more than ${options.recoveryMaxMonths} months. ` +
          'Send us a message from the You tab and someone will look at it with you.',
        { missedPeriods: decision.totalMissed },
      );
    }
    throw new Rejected(decision.code ?? 'not_verifiable', 'This tree cannot be checked in right now.');
  }

  const kind = decision.kind;
  const isRecovery = kind === 'recovery';
  // Scoped to the month, so last month's photo of this same tree is still
  // compared against (reuse is the cheat this check exists to catch) while a
  // retry inside the current month is exempt.
  const refId = `${treeId}:${key}`;

  await screenLocation({
    databases,
    user,
    config,
    lat,
    lng,
    accuracyM,
    mocked,
    refType: 'tree_verify',
    refId,
  });

  // Proof of presence: the member must physically be at the tree. Checked
  // before the photo work because it is arithmetic, and a failure here must
  // leave nothing behind — no stored hash, no consumed month, no model spend.
  //
  // The registered coordinates are the reference and are never replaced by a
  // submitted reading, so a member cannot walk a tree to a new location.
  const radius = num(config['tree.verify_radius_m'], 30);
  const distance = distanceM(lat, lng, tree.lat, tree.lng);

  if (distance > radius) {
    await flag(databases, {
      userId: user.$id,
      kind: 'out_of_radius',
      severity: 'medium',
      detail: `${Math.round(distance)} m from tree`,
      refType: 'tree',
      refId: treeId,
    });

    // Deliberately no tree_verifications row: the unique index on
    // (treeId, monthKey) would then reject the user's corrected retry. The
    // fraud_flags entry above is the durable record of this attempt.
    throw new Rejected(
      'out_of_radius',
      `You are ${Math.round(distance)} m away. Stand within ${radius} m of the tree to check in.`,
      { distanceM: Math.round(distance), radiusM: radius },
    );
  }

  const screen = await screenPhoto({
    databases,
    storage,
    user,
    config,
    plantConfidence,
    phash,
    refType: 'tree_verify',
    refId,
    photoFileId,
    declaredSpecies: tree.speciesName || tree.speciesCode,
    isVerify: true,
    log,
  });

  // Is this the same tree, and how is it doing?
  //
  // Compared against the original planting photo — the permanent reference —
  // and against the newest photo that passed review. Both file IDs come from
  // the tree row, never from the request, so a caller cannot nominate a
  // convenient image to be compared against.
  const monthsSincePlanting = tree.plantedAt
    ? Math.max(0, (now - new Date(tree.plantedAt)) / (1000 * 60 * 60 * 24 * 30.44))
    : 0;

  const { comparison, meta: idMeta } = await comparePhotos({
    storage,
    bucketId: BUCKET.treePhotos,
    currentFileId: photoFileId,
    originalFileId: tree.plantPhotoFileId,
    previousFileId: tree.lastApprovedPhotoFileId || '',
    speciesName: tree.speciesName || tree.speciesCode,
    monthsSincePlanting,
    missedPeriods: decision.totalMissed,
    isRecovery,
    config,
    log,
  });

  const identity =
    idMeta.status === 'ok'
      ? decideComparison(comparison, { config, isRecovery })
      : idMeta.status === 'skipped'
        ? { action: 'approve', reasons: [], verdict: '', confidence: 0, health: '', healthConfidence: 0 }
        : onComparisonUnavailable({ config, isRecovery });

  if (idMeta.status !== 'skipped') {
    await recordInspection(
      databases,
      {
        userId: user.$id,
        refType: 'tree_identity',
        refId,
        fileId: photoFileId,
        meta: idMeta,
        verdict: null,
        ai: { action: identity.action, confidence: identity.confidence },
      },
      log,
    );
  }

  if (identity.action === 'reject') {
    await flag(databases, {
      userId: user.$id,
      kind: 'manual_report',
      severity: 'high',
      detail: `identity rejected: ${summariseComparison(comparison)}`,
      refType: 'tree',
      refId: treeId,
      trustScoreDelta: -20,
    });
    throw new Rejected(
      'identity_different_tree',
      'That does not look like the tree you registered. Photograph the same tree, or send us a message if we have this wrong.',
      { confidence: identity.confidence },
    );
  }

  if (identity.reasons.includes('identity_different_tree')) {
    // Held rather than refused, but recorded: a pattern of these on one
    // account is what a reviewer needs to see.
    await flag(databases, {
      userId: user.$id,
      kind: 'manual_report',
      severity: 'medium',
      detail: `identity doubt: ${summariseComparison(comparison)}`,
      refType: 'tree',
      refId: treeId,
    });
  }

  const reasons = [...screen.reasons, ...identity.reasons];

  // What the member reported is a reason to look, never a reason to pay less.
  // Somebody honestly reporting their tree as damaged or gone should reach a
  // person, not be quietly approved.
  if (userCondition === 'dead_suspected' || userCondition === 'damaged') {
    reasons.push(`reported_${userCondition}`);
  }

  const species = await loadSpecies(databases, tree.speciesCode);
  const perVerification = num(
    species?.creditsPerVerification,
    num(config['tree.credits_per_verification'], 10),
  );

  const needsReview = reasons.length > 0 || (await isLowTrust(databases, user.$id, config));

  const status = needsReview ? 'manual_review' : 'approved';
  const creditsAwarded = needsReview ? 0 : perVerification;

  // The model's read of the condition, falling back to the member's report
  // when the model had no opinion. Recorded on every submission, approved or
  // not: an observation is evidence regardless of whether it earns.
  const healthStatus = normaliseHealth(identity.health || userCondition);
  const healthConfidence = identity.health ? identity.healthConfidence ?? 0 : 0;

  let record;
  try {
    record = await databases.createDocument(
      DB,
      COL.treeVerifications,
      ID.unique(),
      {
        treeId,
        userId: user.$id,
        monthKey: key,
        periodKey: decision.periodKey,
        kind,
        isLate: kind === 'late',
        missedPeriodsBefore: decision.totalMissed,
        photoFileId,
        phash,
        lat,
        lng,
        accuracyM,
        distanceM: distance,
        labels: JSON.stringify(body.labels ?? []).slice(0, 1024),
        plantConfidence,
        heightCm,
        status,
        rejectReason: reasons.join(' '),
        creditsAwarded,
        mockLocationDetected: false,
        deviceIntegrityOk: true,
        phashDistanceToNearest: screen.phashNearest,
        aiVerdict: screen.aiVerdict,
        aiConfidence: screen.aiConfidence,
        aiModel: screen.aiModel,
        healthStatus,
        healthConfidence,
        healthEvidence: (comparison?.healthEvidence ?? []).join('; ').slice(0, 1024),
        identityVerdict: identity.verdict ?? '',
        identityConfidence: identity.confidence ?? 0,
        identityEvidence: summariseComparison(comparison),
        identityModel: idMeta.status === 'ok' ? idMeta.model : '',
        comparedToFileId: str(idMeta.comparedTo, 160),
        userCondition,
        conditionNote,
        growthNote,
        growthObserved: comparison?.growth ?? '',
        maturity: normaliseMaturity(screen.maturity),
        verifiedAt: nowIso(),
      },
      [Permission.read(Role.user(user.$id))],
    );
  } catch (e) {
    // Lost a concurrent double-submit race.
    if (e.code === 409) {
      throw new Rejected(
        'already_verified',
        'That check-in was already recorded this month.',
      );
    }
    throw e;
  }

  // Advance the schedule one calendar month from now, with a fresh window.
  const next = nextWindowAfter(now, options);
  const verificationCount = (tree.verificationCount ?? 0) + (needsReview ? 0 : 1);

  const patch = {
    verificationCount,
    heightCm: heightCm > 0 ? heightCm : tree.heightCm ?? 0,
    creditsVested: (tree.creditsVested ?? 0) + creditsAwarded,
    // Last attempt, which is what this field has always meant. The approval
    // date is tracked separately below.
    lastVerifiedAt: nowIso(),
    nextVerifyAfter: next.opensAt.toISOString(),
    verifyWindowEnd: next.closesAt.toISOString(),
    identityVerdict: identity.verdict ?? '',
    identityConfidence: identity.confidence ?? 0,
    healthStatus,
    healthConfidence,
    healthAssessedAt: nowIso(),
    healthSource: identity.health ? 'ai' : userCondition ? 'user' : '',
  };

  if (!needsReview) {
    // Only an approved observation clears the slate. A held submission has not
    // been accepted as true yet, so resetting the miss count here would let an
    // unreviewed photo promote a tree back to `alive` on its own.
    patch.status = 'alive';
    patch.consecutiveMisses = 0;
    patch.lastApprovedAt = nowIso();
    patch.lastApprovedPhotoFileId = photoFileId;
    if (isRecovery) {
      patch.recoveryCount = (tree.recoveryCount ?? 0) + 1;
      patch.lastRecoveredAt = nowIso();
    }
  }

  await databases.updateDocument(DB, COL.trees, treeId, patch);

  // Close the open missed periods. The rows stay — that the tree went unseen
  // is part of its history — but nothing is backfilled and nothing is paid for
  // the months themselves.
  let recoveredPeriods = [];
  if (!needsReview && isRecovery) {
    const closed = await markPeriodsRecovered(databases, {
      treeId,
      verificationId: record.$id,
      // An observation accounts for its own month and everything before it,
      // never for a period that lapsed afterwards.
      upToPeriodKey: decision.periodKey,
      now,
      log,
    });
    recoveredPeriods = closed.periodKeys;
  }

  let balance = null;
  let streak = 0;
  let bonus = 0;

  if (!needsReview) {
    const profile = await databases.getDocument(DB, COL.profiles, user.$id);
    streak = computeStreak(profile.lastVerifyAt, profile.streakCount ?? 0, now);

    const co2 = Math.round(num(species?.co2PerYearGrams, 18000) / 12);

    const result = await award(databases, {
      userId: user.$id,
      delta: perVerification,
      source: 'tree_verify',
      refId: record.$id,
      // Calendar month of the submission, so one tree earns at most once per
      // month however it got approved — and the months that were missed can
      // never be paid, because no submission exists to key them to.
      idempotencyKey: `tree_verify:${treeId}:${key}`,
      note: `Check-in for ${tree.nickname || tree.speciesName}`,
      stats: { co2OffsetGrams: co2 },
      config,
    });
    balance = result.balance;

    await databases.updateDocument(DB, COL.profiles, user.$id, {
      streakCount: streak,
      longestStreak: Math.max(streak, profile.longestStreak ?? 0),
      lastVerifyAt: nowIso(),
    });

    // Streak bonus at 3, 6, 12 months. A gap resets the streak to 1, so months
    // nobody checked in for cannot carry anyone toward a bonus.
    if ([3, 6, 12].includes(streak)) {
      bonus = streak * 10;
      const bonusResult = await award(databases, {
        userId: user.$id,
        delta: bonus,
        source: 'streak_bonus',
        refId: record.$id,
        idempotencyKey: `streak:${user.$id}:${streak}`,
        note: `${streak} month streak`,
        config,
      });
      if (bonusResult.applied) balance = bonusResult.balance;
      else bonus = 0;
    }
  }

  await notify(databases, {
    userId: user.$id,
    title: needsReview
      ? isRecovery
        ? 'Recovery under review'
        : 'Check-in under review'
      : `+${creditsAwarded} credits`,
    body: needsReview
      ? 'We will confirm this within 48 hours. Credits are released once it is approved.'
      : isRecovery
        ? `${tree.nickname || tree.speciesName} is back on track. Next check-in ${next.opensAt.toDateString()}.`
        : `${tree.nickname || tree.speciesName} is looking good. Next check-in ${next.opensAt.toDateString()}.`,
    type: 'verify_result',
    refId: treeId,
    deepLink: `dhara://tree/${treeId}`,
  });

  return {
    verification: record,
    kind,
    creditsAwarded,
    streakBonus: bonus,
    streak,
    balance,
    needsReview,
    reasons,
    distanceM: Math.round(distance),
    vestedCount: verificationCount,
    vestingMonths: tree.vestingMonths ?? 12,
    identity: {
      verdict: identity.verdict ?? '',
      confidence: identity.confidence ?? 0,
      evidence: comparison?.evidence ?? [],
    },
    health: {
      status: healthStatus,
      confidence: healthConfidence,
      evidence: comparison?.healthEvidence ?? [],
    },
    missedPeriods: decision.totalMissed,
    recoveredPeriods,
    nextVerifyAfter: next.opensAt.toISOString(),
    verifyWindowEnd: next.closesAt.toISOString(),
  };
}

/**
 * Everything the app needs to show one tree's full history.
 *
 * A single round trip rather than three client queries, because the timeline,
 * the missed periods and the credits it earned are only meaningful together —
 * and because the missed-period rows have to be read through the function for
 * a tree the caller owns, not queried blind.
 */
export async function history({ databases, user, body, config }) {
  const treeId = str(body.treeId, 64);
  if (!treeId) throw new Rejected('missing_tree', 'Which tree is this for?');

  let tree;
  try {
    tree = await databases.getDocument(DB, COL.trees, treeId);
  } catch (e) {
    if (e.code === 404) throw new Rejected('tree_not_found', 'That tree no longer exists.');
    throw e;
  }
  if (tree.ownerId !== user.$id) {
    throw new Rejected('not_your_tree', 'That tree belongs to someone else.');
  }

  const [verifications, missed] = await Promise.all([
    databases.listDocuments(DB, COL.treeVerifications, [
      Query.equal('treeId', treeId),
      Query.orderDesc('verifiedAt'),
      Query.limit(60),
    ]),
    listMissedPeriods(databases, treeId),
  ]);

  const now = new Date();
  const decision = classifyCheckIn({
    tree,
    now,
    config,
    missedCount: missed.filter((row) => row.recovered !== true).length,
  });

  return {
    tree,
    verifications: verifications.documents,
    missedPeriods: missed,
    summary: summariseMissed(missed),
    canCheckIn: decision.allowed,
    checkInKind: decision.kind,
    blockedReason: decision.allowed ? '' : (decision.code ?? ''),
    nextVerifyAfter: decision.window?.opensAt?.toISOString() ?? null,
    verifyWindowEnd: decision.window?.closesAt?.toISOString() ?? null,
  };
}

/** Consecutive calendar months, tolerating a same-month repeat. */
export async function isLowTrust(databases, userId, config) {
  try {
    const profile = await databases.getDocument(DB, COL.profiles, userId);
    return (profile.trustScore ?? 100) < num(config['fraud.trust_score_block_below'], 40);
  } catch {
    return false;
  }
}

async function loadSpecies(databases, code) {
  try {
    return await databases.getDocument(DB, COL.species, code);
  } catch {
    return null;
  }
}

export { addMonthsUtc, periodKeyOf };
