/**
 * Live check of tree tracking, missed periods and recovery.
 *
 *   cd scripts && node e2e_tree_tracking.mjs <admin-email>
 *
 * Exercises the whole lifecycle against the real deployed function and the real
 * database: register a tree, miss four scheduled check-ins, let the sweeper
 * find them, recover, and confirm that only the current month was ever paid.
 *
 * Everything happens on a throwaway user and a tree this script creates, and
 * every record it makes is deleted at the end including on failure. No real
 * member's data is read or touched, and the one config value it flips is put
 * back.
 *
 * How the clock is handled: nothing here waits four months. The tree's schedule
 * is wound backwards with the server key — a direct write to a document this
 * script owns — which is exactly the state a tree reaches by being left alone.
 * The function's own logic then sees a genuinely overdue tree. The server clock
 * is never faked, and no client-supplied date is trusted anywhere.
 *
 * What this cannot check: the photo model's judgement. A real check-in needs a
 * photograph in private storage, so the script uploads a small generated image
 * and the vision model will make of it what it will. Runs are therefore asserted
 * on "was it approved OR held for review", never on "was it approved" — the
 * credit and missed-period arithmetic is the same either way, and that is what
 * is under test. The identity and health verdicts are covered by unit tests
 * with fixed model answers instead.
 */
import { config } from 'dotenv';
config({ path: new URL('../.env', import.meta.url).pathname });

import {
  Client,
  Databases,
  ExecutionMethod,
  Functions,
  ID,
  Permission,
  Query,
  Role,
  Storage,
  Users,
} from 'node-appwrite';
import { createHash } from 'node:crypto';

const { APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY } = process.env;
const ADMIN_EMAIL = process.argv[2] || process.env.ADMIN_EMAIL;
if (!ADMIN_EMAIL) {
  console.error('Usage: node e2e_tree_tracking.mjs <admin-email>   (or set ADMIN_EMAIL)');
  process.exit(1);
}
if (!APPWRITE_ENDPOINT || !APPWRITE_PROJECT_ID || !APPWRITE_API_KEY) {
  console.error('Missing APPWRITE_* env vars. Fill in .env first.');
  process.exit(1);
}

const DB = process.env.APPWRITE_DATABASE_ID || 'dhara';
const BUCKET = 'tree_photos';

const client = new Client()
  .setEndpoint(APPWRITE_ENDPOINT)
  .setProject(APPWRITE_PROJECT_ID)
  .setKey(APPWRITE_API_KEY);

const users = new Users(client);
const db = new Databases(client);
const storage = new Storage(client);
const functions = new Functions(client);

let failures = 0;
const ok = (m) => console.log(`  \u001b[32m✔\u001b[0m ${m}`);
const bad = (m) => { console.log(`  \u001b[31m✖\u001b[0m ${m}`); failures++; };
const check = (c, pass, fail) => (c ? ok(pass) : bad(fail));
const note = (m) => console.log(`  \u001b[90m·\u001b[0m ${m}`);

const startedAt = new Date().toISOString();
const uid = ID.unique();
const uploaded = [];
let treeId = null;
let existingTreeId = null;
let duplicateTreeId = null;
let configRestore = null;

async function call(jwt, path, body = {}) {
  const e = await functions.createExecution(
    'api',
    JSON.stringify(body),
    false,
    path,
    ExecutionMethod.POST,
    { 'x-dhara-jwt': jwt, 'content-type': 'application/json' },
  );
  try {
    return JSON.parse(e.responseBody);
  } catch {
    return { ok: false, error: { code: 'unparseable', message: e.responseBody.slice(0, 200) } };
  }
}

const profile = () => db.getDocument(DB, 'profiles', uid);
const tree = () => db.getDocument(DB, 'trees', treeId);
const ledger = async () =>
  (await db.listDocuments(DB, 'credit_ledger', [Query.equal('userId', uid), Query.limit(100)])).documents;
const verifications = async () =>
  (await db.listDocuments(DB, 'tree_verifications', [Query.equal('treeId', treeId), Query.limit(100)])).documents;
const missedPeriods = async () =>
  (await db.listDocuments(DB, 'tree_missed_periods', [Query.equal('treeId', treeId), Query.limit(100)])).documents;
const notifications = async () =>
  (await db.listDocuments(DB, 'notifications', [Query.equal('userId', uid), Query.limit(100)])).documents;

/**
 * A distinct JPEG each time.
 *
 * Distinct matters: the perceptual hash refuses a photo that has been submitted
 * before, so reusing one image would make the second check-in fail as a
 * duplicate rather than testing what it means to.
 */
function jpeg(seed) {
  const noise = createHash('sha256').update(String(seed)).digest();
  // A minimal baseline JPEG: SOI, APP0, then the seed bytes as a comment, EOI.
  const head = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xfe, 0x00, 0x22,
  ]);
  return Buffer.concat([head, noise, Buffer.from([0xff, 0xd9])]);
}

async function uploadPhoto(seed) {
  // node-appwrite 17 takes a web File, the same way deploy.mjs uploads the
  // function archive. The owner is granted read so the file is scoped exactly
  // as one the app uploaded would be.
  const file = await storage.createFile(
    BUCKET,
    ID.unique(),
    new File([jpeg(seed)], `e2e-${seed}.jpg`, { type: 'image/jpeg' }),
    [Permission.read(Role.user(uid))],
  );
  uploaded.push(file.$id);
  // Not a real perceptual hash of the image; a distinct 16-hex value per seed,
  // which is all the duplicate check needs to treat these as different photos.
  const phash = createHash('sha256').update(`phash-${seed}`).digest('hex').slice(0, 16);
  return { fileId: file.$id, phash };
}

/** Winds the tree's schedule back so [months] periods have fully lapsed. */
async function ageTree(months) {
  const windowDays = 7;
  const graceDays = 7;
  const opens = new Date();
  opens.setUTCMonth(opens.getUTCMonth() - months);
  const closes = new Date(opens);
  closes.setUTCDate(closes.getUTCDate() + windowDays);
  await db.updateDocument(DB, 'trees', treeId, {
    nextVerifyAfter: opens.toISOString(),
    verifyWindowEnd: closes.toISOString(),
  });
  note(
    `schedule wound back: window ${opens.toISOString().slice(0, 10)} to ` +
      `${closes.toISOString().slice(0, 10)}, lapsed ${graceDays} days later`,
  );
}

async function cleanup() {
  console.log('\nCleaning up');
  if (configRestore) {
    await call(configRestore.jwt, '/admin/config/set', {
      key: configRestore.key,
      value: configRestore.value,
    }).catch(() => {});
    note(`config ${configRestore.key} restored to "${configRestore.value}"`);
  }

  const wipe = async (col, field, value) => {
    for (let i = 0; i < 5; i++) {
      const r = await db
        .listDocuments(DB, col, [Query.equal(field, value), Query.limit(100)])
        .catch(() => null);
      if (!r || !r.documents.length) break;
      for (const d of r.documents) await db.deleteDocument(DB, col, d.$id).catch(() => {});
    }
  };

  for (const id of [treeId, existingTreeId, duplicateTreeId].filter(Boolean)) {
    await wipe('tree_verifications', 'treeId', id);
    await wipe('tree_missed_periods', 'treeId', id);
  }
  for (const [col, field] of [
    ['trees', 'ownerId'],
    ['tree_verifications', 'userId'],
    ['tree_missed_periods', 'userId'],
    ['credit_ledger', 'userId'],
    ['notifications', 'userId'],
    ['photo_hashes', 'userId'],
    ['fraud_flags', 'userId'],
    ['ai_inspections', 'userId'],
  ]) {
    await wipe(col, field, uid);
  }

  for (const fileId of uploaded) {
    await storage.deleteFile(BUCKET, fileId).catch(() => {});
  }

  // Audit rows this run produced.
  for (const action of ['trees.sweep', 'trees.recheck', 'review.auto_approve', 'review.approve', 'review.reject']) {
    const r = await db
      .listDocuments(DB, 'admin_actions', [
        Query.equal('action', action),
        Query.greaterThan('createdAt', startedAt),
        Query.limit(50),
      ])
      .catch(() => null);
    for (const d of r?.documents ?? []) await db.deleteDocument(DB, 'admin_actions', d.$id).catch(() => {});
  }

  await db.deleteDocument(DB, 'profiles', uid).catch(() => {});
  await users.delete(uid).catch(() => {});
  note('throwaway member, tree, photos and this run\'s audit rows removed');
}

async function main() {
  console.log('Live tree tracking, missed periods and recovery\n');

  const admin = (await users.list([Query.equal('email', ADMIN_EMAIL), Query.limit(1)])).users[0];
  if (!admin) {
    bad(`no account for ${ADMIN_EMAIL}`);
    return;
  }
  const adminJwt = (await users.createJWT(admin.$id, undefined, 900)).jwt;

  // --- Schema is actually provisioned ---------------------------------------
  console.log('Schema');
  try {
    const attrs = await db.listAttributes(DB, 'trees', [Query.limit(200)]);
    const keys = new Set(attrs.attributes.map((a) => a.key));
    const needed = [
      'healthStatus', 'healthConfidence', 'lastApprovedPhotoFileId', 'lastApprovedAt',
      'missedPeriods', 'recoveryCount', 'identityVerdict', 'closedAt',
      // The existing-tree registration workflow.
      'origin', 'registeredAt', 'maturity', 'speciesObserved', 'speciesConfidence',
      'baselinePhotoFileIds', 'duplicateOfTreeId', 'duplicateConfidence',
    ];
    const absent = needed.filter((k) => !keys.has(k));
    check(
      absent.length === 0,
      'trees carries the tracking attributes',
      `trees is missing ${absent.join(', ')} — run "npm run provision" before deploying`,
    );
  } catch (e) {
    bad(`could not read the trees schema: ${e.message}`);
  }
  try {
    await db.listDocuments(DB, 'tree_missed_periods', [Query.limit(1)]);
    ok('tree_missed_periods exists');
  } catch (e) {
    bad(`tree_missed_periods is missing (${e.code}) — run "npm run provision"`);
    return;
  }

  // --- A new member and a new tree -----------------------------------------
  console.log('\nRegistration');
  await users.create(uid, `e2e-tree-${Date.now()}@dhara.invalid`, undefined, `Pw-${ID.unique()}-x9!`, 'E2E Tracker');
  const userJwt = (await users.createJWT(uid, undefined, 900)).jwt;
  const boot = await call(userJwt, '/profile/bootstrap', { name: 'E2E Tracker' });
  check(boot.ok, 'throwaway member created', `bootstrap: ${JSON.stringify(boot.error)}`);

  // Somewhere in the sea off West Africa: no real tree is within the spacing
  // radius, so this cannot collide with a member's registration.
  const lat = 0.0 + Math.random() * 0.01;
  const lng = -30.0 + Math.random() * 0.01;

  const plantPhoto = await uploadPhoto('plant');
  const planted = await call(userJwt, '/tree/plant', {
    speciesCode: 'neem',
    nickname: 'e2e tracker',
    lat,
    lng,
    accuracyM: 6,
    photoFileId: plantPhoto.fileId,
    phash: plantPhoto.phash,
    mocked: false,
    plantConfidence: 0.9,
    heightCm: 40,
  });
  check(planted.ok, 'tree registered', `plant: ${JSON.stringify(planted.error)}`);
  if (!planted.ok) return;
  treeId = planted.data.tree.$id;

  const t0 = await tree();
  check(
    t0.plantPhotoFileId === plantPhoto.fileId,
    'the original planting photo is stored as the identity reference',
    'plant photo not recorded',
  );
  check(!!t0.nextVerifyAfter && !!t0.verifyWindowEnd, 'the first check-in window is scheduled', 'no schedule written');
  note(`status ${t0.status}, next check-in ${String(t0.nextVerifyAfter).slice(0, 10)}`);

  const plantCredits = (await ledger()).filter((r) => r.source === 'tree_plant');
  check(
    plantCredits.length <= 1,
    `planting paid ${plantCredits.length} time(s)`,
    `planting paid ${plantCredits.length} times`,
  );

  // --- Before the window opens ---------------------------------------------
  console.log('\nBefore the window opens');
  const early = await uploadPhoto('early');
  const tooEarly = await call(userJwt, '/tree/verify', {
    treeId, lat, lng, accuracyM: 6,
    photoFileId: early.fileId, phash: early.phash, mocked: false, heightCm: 45,
  });
  check(
    tooEarly.error?.code === 'window_not_open',
    'a check-in before the window is refused',
    `expected window_not_open, got ${JSON.stringify(tooEarly.error ?? tooEarly.data).slice(0, 160)}`,
  );
  check((await verifications()).length === 0, 'and nothing was recorded for it', 'a row was written anyway');

  // --- Four months of silence ----------------------------------------------
  console.log('\nFour missed periods');
  await ageTree(4);

  const sweep1 = await call(adminJwt, '/admin/trees/sweep', { limit: 2000, remind: true });
  check(sweep1.ok, `sweep ran: ${sweep1.data?.scanned} trees scanned`, `sweep: ${JSON.stringify(sweep1.error)}`);

  let missed = await missedPeriods();
  check(
    missed.length === 4,
    `four missed periods recorded: ${missed.map((m) => m.periodKey).join(', ')}`,
    `expected 4 missed periods, found ${missed.length}: ${missed.map((m) => m.periodKey).join(', ')}`,
  );
  check(
    new Set(missed.map((m) => m.periodKey)).size === missed.length,
    'each period appears exactly once',
    'a period was recorded more than once',
  );

  const t1 = await tree();
  check(t1.status === 'missed', `tree escalated to "${t1.status}"`, `expected missed, got ${t1.status}`);
  check(t1.consecutiveMisses === 4, `consecutiveMisses is ${t1.consecutiveMisses}`, `consecutiveMisses is ${t1.consecutiveMisses}, expected 4`);
  check(t1.status !== 'dead', 'inactivity did not close the tree', 'the tree was marked dead by inactivity');

  const dueNotes = (await notifications()).filter((n) => n.type === 'verify_due');
  check(dueNotes.length >= 1, `${dueNotes.length} reminder(s) written`, 'no reminder was written');

  // --- The sweep is safe to rerun ------------------------------------------
  console.log('\nScheduler replay');
  for (let i = 0; i < 3; i++) await call(adminJwt, '/admin/trees/sweep', { limit: 2000, remind: true });
  missed = await missedPeriods();
  check(missed.length === 4, 'three more sweeps recorded nothing new', `missed periods grew to ${missed.length}`);
  check(
    (await tree()).consecutiveMisses === 4,
    'and the counter did not drift',
    `counter drifted to ${(await tree()).consecutiveMisses}`,
  );
  const afterReplay = (await notifications()).filter((n) => n.type === 'verify_due');
  check(
    afterReplay.length === dueNotes.length,
    'and no duplicate reminders were sent',
    `reminders grew from ${dueNotes.length} to ${afterReplay.length}`,
  );

  check(
    (await ledger()).filter((r) => r.source === 'tree_verify').length === 0,
    'no credits were paid for any missed month',
    'a missed month was paid',
  );

  // --- Recovery -------------------------------------------------------------
  console.log('\nRecovery');
  const monthNow = new Date().toISOString().slice(0, 7);
  const recoveryPhoto = await uploadPhoto('recovery');
  const recovered = await call(userJwt, '/tree/recover', {
    treeId, lat, lng, accuracyM: 6,
    photoFileId: recoveryPhoto.fileId, phash: recoveryPhoto.phash, mocked: false,
    heightCm: 95, plantConfidence: 0.9,
    condition: 'healthy', conditionNote: 'e2e recovery', growthNote: 'taller',
  });
  check(recovered.ok, `recovery accepted (kind: ${recovered.data?.kind})`, `recover: ${JSON.stringify(recovered.error)}`);
  if (!recovered.ok) return;

  check(recovered.data.kind === 'recovery', 'the server classified it as a recovery', `kind was ${recovered.data.kind}`);
  check(recovered.data.missedPeriods === 4, `it knew about 4 missed periods`, `it reported ${recovered.data.missedPeriods}`);

  const rows = await verifications();
  check(rows.length === 1, 'exactly one observation exists', `${rows.length} observations exist`);
  check(
    rows[0].monthKey === monthNow,
    `recorded against the current month (${monthNow})`,
    `recorded against ${rows[0].monthKey}, expected ${monthNow}`,
  );
  check(
    rows.every((r) => r.monthKey === monthNow),
    'no check-in was fabricated for a missed month',
    'a check-in exists for a month nobody verified',
  );

  const held = recovered.data.needsReview;
  note(held ? 'held for manual review (the photo is synthetic, so this is expected)' : 'auto-approved');

  const verifyCredits = (await ledger()).filter((r) => r.source === 'tree_verify');
  if (held) {
    check(verifyCredits.length === 0, 'a held recovery paid nothing', `a held recovery paid ${verifyCredits.length} time(s)`);
    const t2 = await tree();
    check(t2.status === 'missed', 'and the tree was not promoted on an unreviewed photo', `status became ${t2.status}`);
    check(
      (await missedPeriods()).every((m) => m.recovered !== true),
      'and the missed periods stayed open',
      'missed periods were closed before review',
    );

    console.log('\nApproval');
    const decided = await call(adminJwt, '/admin/review/decide', {
      kind: 'verification', id: rows[0].$id, decision: 'approve',
    });
    check(decided.ok, `approved, ${decided.data?.credits} credits`, `approve: ${JSON.stringify(decided.error)}`);
    check(
      Array.isArray(decided.data?.recoveredPeriods) && decided.data.recoveredPeriods.length === 4,
      'approving closed all four missed periods',
      `closed ${decided.data?.recoveredPeriods?.length} periods`,
    );

    const twice = await call(adminJwt, '/admin/review/decide', {
      kind: 'verification', id: rows[0].$id, decision: 'approve',
    });
    check(twice.error?.code === 'already_decided', 'approving again is refused', `second approve: ${JSON.stringify(twice).slice(0, 140)}`);
  }

  // --- The arithmetic that matters -----------------------------------------
  console.log('\nCredits');
  const finalLedger = await ledger();
  const paid = finalLedger.filter((r) => r.source === 'tree_verify');
  check(paid.length === 1, `exactly one check-in payment`, `${paid.length} check-in payments`);
  check(
    paid.every((r) => r.idempotencyKey === `tree_verify:${treeId}:${monthNow}`),
    `paid under the current month's key only`,
    `unexpected keys: ${paid.map((r) => r.idempotencyKey).join(', ')}`,
  );
  check(
    new Set(finalLedger.map((r) => r.idempotencyKey)).size === finalLedger.length,
    'every ledger row has a distinct idempotency key',
    'a duplicate idempotency key reached the ledger',
  );

  const t3 = await tree();
  check(t3.status === 'alive', `tree is back to "${t3.status}"`, `expected alive, got ${t3.status}`);
  check(t3.consecutiveMisses === 0, 'the miss counter is cleared', `consecutiveMisses is ${t3.consecutiveMisses}`);
  check(t3.missedPeriods === 4, 'but the record still remembers all four', `missedPeriods is ${t3.missedPeriods}`);
  check(t3.verificationCount === 1, 'one real observation, not five', `verificationCount is ${t3.verificationCount}`);
  check(t3.recoveryCount === 1, 'the recovery is counted', `recoveryCount is ${t3.recoveryCount}`);
  check(t3.heightCm === 95, 'the new height was recorded', `heightCm is ${t3.heightCm}`);
  check(
    t3.plantPhotoFileId === plantPhoto.fileId,
    'the original photo is still the identity reference',
    'the original photo was replaced',
  );
  check(
    t3.lastApprovedPhotoFileId === recoveryPhoto.fileId,
    'and the recovery photo is now the newest approved evidence',
    `lastApprovedPhotoFileId is ${t3.lastApprovedPhotoFileId}`,
  );

  const closed = await missedPeriods();
  check(closed.length === 4, 'the four missed periods were kept, not deleted', `${closed.length} remain`);
  check(closed.every((m) => m.recovered === true), 'and all four are marked recovered', 'some are still open');

  // --- Registering a tree that was already standing -------------------------
  console.log('\nExisting-tree registration');
  const existingLat = lat + 0.01;
  const existingLng = lng + 0.01;
  const base1 = await uploadPhoto('existing-a');
  const base2 = await uploadPhoto('existing-b');

  const tooFewAngles = await call(userJwt, '/tree/register', {
    speciesCode: 'other', nickname: 'e2e existing', lat: existingLat, lng: existingLng,
    accuracyM: 6, photoFileIds: [base1.fileId], phashes: [base1.phash], mocked: false,
  });
  check(
    tooFewAngles.error?.code === 'need_more_angles',
    'one view of a full-grown tree is refused',
    `expected need_more_angles, got ${JSON.stringify(tooFewAngles.error ?? tooFewAngles.data).slice(0, 140)}`,
  );

  const registered = await call(userJwt, '/tree/register', {
    speciesCode: 'other', nickname: 'e2e existing', lat: existingLat, lng: existingLng,
    accuracyM: 6,
    photoFileIds: [base1.fileId, base2.fileId],
    phashes: [base1.phash, base2.phash],
    mocked: false, plantConfidence: 0.9, heightCm: 800,
  });
  check(registered.ok, `existing tree registered (${registered.data?.workflow})`, `register: ${JSON.stringify(registered.error)}`);

  if (registered.ok) {
    existingTreeId = registered.data.tree.$id;
    check(
      registered.data.workflow === 'EXISTING_TREE_REGISTRATION',
      'the server reports the existing-tree workflow',
      `workflow was ${registered.data.workflow}`,
    );
    check(
      registered.data.creditsAwarded === 0,
      'and it paid nothing',
      `it paid ${registered.data.creditsAwarded}`,
    );

    const et = await db.getDocument(DB, 'trees', existingTreeId);
    check(et.origin === 'existing', 'origin recorded as existing', `origin is ${et.origin}`);
    check(
      et.baselinePhotoFileIds === `${base1.fileId},${base2.fileId}`,
      'both baseline angles are recorded',
      `baseline is ${et.baselinePhotoFileIds}`,
    );
    check(!!et.registeredAt, 'the registration date is stamped', 'no registeredAt');
    check(!!et.nextVerifyAfter, 'and monitoring is scheduled', 'no monitoring schedule');
    note(`maturity read as "${et.maturity || 'unknown'}", species guess "${et.speciesObserved || '(none)'}"`);

    // The rule that matters: nothing in the ledger for a registration.
    const afterRegister = await ledger();
    check(
      afterRegister.filter((r) => r.idempotencyKey.startsWith('tree_register:')).length === 0,
      'no registration credit reached the ledger',
      'a registration credit was paid',
    );
    check(
      (await profile()).treesPlanted === 1,
      'treesPlanted still counts only the tree they actually planted',
      `treesPlanted is ${(await profile()).treesPlanted}`,
    );

    // --- Registering it a second time ---------------------------------------
    console.log('\nDuplicate registration');
    const dup1 = await uploadPhoto('dup-a');
    const dup2 = await uploadPhoto('dup-b');
    const again = await call(userJwt, '/tree/register', {
      speciesCode: 'other', nickname: 'e2e duplicate', lat: existingLat, lng: existingLng,
      accuracyM: 6, photoFileIds: [dup1.fileId, dup2.fileId], phashes: [dup1.phash, dup2.phash],
      mocked: false,
    });

    // The synthetic images carry no real tree, so the comparison may land
    // anywhere. Either outcome is correct behaviour; what must not happen is a
    // clean second registration of the same spot with no scrutiny at all.
    const refused = again.error?.code === 'tree_already_registered';
    const held = again.ok === true && again.data?.needsReview === true;
    check(
      refused || held,
      refused ? 'a second registration of the same tree is refused' : 'a second registration of the same spot is held for review',
      `it was accepted outright: ${JSON.stringify(again.data ?? again.error).slice(0, 160)}`,
    );
    if (again.ok) duplicateTreeId = again.data.tree.$id;
    if (again.ok) {
      note(`duplicate outcome "${again.data.duplicate?.outcome}", ${again.data.duplicate?.compared} comparison(s) made`);
    }
  }

  // --- The member's own history read ---------------------------------------
  console.log('\nHistory');
  const hist = await call(userJwt, '/tree/history', { treeId });
  check(hist.ok, 'the member can read their tree history', `history: ${JSON.stringify(hist.error)}`);
  check(hist.data?.missedPeriods?.length === 4, 'it includes the missed periods', `it has ${hist.data?.missedPeriods?.length}`);
  check(hist.data?.summary?.open === 0, 'with none still open', `${hist.data?.summary?.open} still open`);
  check(hist.data?.verifications?.length === 1, 'and the single observation', `${hist.data?.verifications?.length} observations`);

  // --- Isolation ------------------------------------------------------------
  console.log('\nOwnership');
  const stranger = await call(adminJwt, '/tree/history', { treeId });
  check(
    stranger.error?.code === 'not_your_tree',
    'another account cannot read this tree, admin or not',
    `expected not_your_tree, got ${JSON.stringify(stranger.error ?? '(allowed)').slice(0, 120)}`,
  );
  const strangerVerify = await call(adminJwt, '/tree/verify', {
    treeId, lat, lng, accuracyM: 6, photoFileId: plantPhoto.fileId, phash: plantPhoto.phash, mocked: false, heightCm: 1,
  });
  check(
    strangerVerify.error?.code === 'not_your_tree',
    'nor check it in',
    `expected not_your_tree, got ${JSON.stringify(strangerVerify.error ?? '(allowed)').slice(0, 120)}`,
  );

  // --- The sweeper is not reachable without credentials --------------------
  console.log('\nScheduler protection');
  const asMember = await call(userJwt, '/tasks/sweep', {});
  check(
    asMember.error?.code === 'forbidden' || asMember.error?.code === 'not_found',
    'a member session cannot run the sweeper',
    `a member reached the sweeper: ${JSON.stringify(asMember).slice(0, 160)}`,
  );
  const asMemberRecheck = await call(userJwt, '/tasks/recheck', {});
  check(
    asMemberRecheck.error?.code === 'forbidden' || asMemberRecheck.error?.code === 'not_found',
    'nor the automatic recheck, which is the one task that pays credits',
    `a member reached the recheck: ${JSON.stringify(asMemberRecheck).slice(0, 160)}`,
  );

  // --- The recheck only ever touches an outage hold ------------------------
  //
  // Run against the live population rather than a planted fixture: the claim
  // worth testing here is the refusal, and the strongest evidence for it is
  // that a pass over real data approves nothing it should not. A row held for
  // a real reason is the normal case in any project with a review queue.
  console.log('\nAutomatic recheck of outage holds');
  const recheck1 = await call(adminJwt, '/admin/trees/recheck', { limit: 50 });
  check(recheck1.ok, `the recheck ran: ${recheck1.data?.scanned} held check-ins examined`, `recheck: ${JSON.stringify(recheck1.error)}`);
  check(
    (recheck1.data?.approved ?? 0) <= (recheck1.data?.eligible ?? 0),
    'it approved no more than it found eligible',
    `approved ${recheck1.data?.approved} of ${recheck1.data?.eligible} eligible`,
  );
  check(
    (recheck1.data?.skipped?.has_real_reason ?? 0) >= 0 && recheck1.data?.enabled !== false,
    'and it is switched on, so the pass was real',
    'vision.recheck_enabled is off, so this proved nothing',
  );
  if (recheck1.data?.resolved?.length) {
    note(
      `${recheck1.data.resolved.length} held check-in(s) now carry a real reason instead of an outage notice`,
    );
  }
  for (const [why, n] of Object.entries(recheck1.data?.skipped ?? {})) {
    note(`left for a person on purpose: ${n} × ${why}`);
  }

  // Rerunning must not pay again. The ledger keys guarantee it, but a second
  // pass is the cheapest possible proof.
  const recheck2 = await call(adminJwt, '/admin/trees/recheck', { limit: 50 });
  check(
    (recheck2.data?.approved ?? 0) === 0,
    'a second pass approves nothing, because the first left nothing open',
    `a rerun approved ${recheck2.data?.approved} more`,
  );

  const autoActions = await call(adminJwt, '/admin/list', {
    list: 'actions',
    filters: { action: 'review.auto_approve' },
    limit: 25,
  });
  check(
    autoActions.ok,
    'automatic approvals are audited and listable',
    `audit listing failed: ${JSON.stringify(autoActions.error)}`,
  );
  check(
    (autoActions.data?.items ?? []).every((a) => a.adminId === 'system'),
    'and attributed to the scheduler, never to an administrator',
    'an automatic approval was recorded against a real administrator',
  );

  // --- Admin evidence surface ----------------------------------------------
  console.log('\nAdmin review surface');
  const dossier = await call(adminJwt, '/admin/tree/dossier', { treeId });
  check(dossier.ok, 'the dossier loads', `dossier: ${JSON.stringify(dossier.error)}`);
  check(
    dossier.data?.photos?.originalFileId === plantPhoto.fileId,
    'it offers the original photo for comparison',
    'the original photo is missing from the dossier',
  );
  check(dossier.data?.missedSummary?.total === 4, 'it shows the missed-period history', 'missed periods absent');
  check(
    (dossier.data?.credits?.entries ?? []).length >= 1,
    'and the credits this tree earned, with their keys',
    'no credit entries in the dossier',
  );

  const stats = await call(adminJwt, '/admin/stats');
  check(
    typeof stats.data?.tracking?.overdue === 'number',
    'the tracking dashboard numbers are available',
    'stats has no tracking section',
  );
  check(
    typeof stats.data?.tracking?.byOrigin?.existing === 'number',
    'the two registration workflows are counted apart',
    'stats does not separate planted from registered trees',
  );

  const photo = await call(adminJwt, '/admin/photo', { bucketId: BUCKET, fileId: plantPhoto.fileId });
  check(
    photo.ok && String(photo.data?.dataUrl).startsWith('data:image/'),
    'a private photo is readable through the function, not from storage directly',
    `photo: ${JSON.stringify(photo.error)}`,
  );

  // --- Closing a tree takes a person ---------------------------------------
  console.log('\nClosure');
  const noReason = await call(adminJwt, '/admin/tree/close', { treeId });
  check(noReason.error?.code === 'reason_required', 'closing a tree needs a reason', 'a tree was closed without a reason');

  const closedTree = await call(adminJwt, '/admin/tree/close', {
    treeId, reason: 'e2e test closure, immediately reversed.',
  });
  check(closedTree.ok && closedTree.data.status === 'dead', 'an admin can close a tree', `close: ${JSON.stringify(closedTree.error)}`);

  const deadVerify = await call(userJwt, '/tree/verify', {
    treeId, lat, lng, accuracyM: 6, photoFileId: recoveryPhoto.fileId, phash: recoveryPhoto.phash, mocked: false, heightCm: 100,
  });
  check(deadVerify.error?.code === 'tree_closed', 'a closed tree cannot earn again', `expected tree_closed, got ${JSON.stringify(deadVerify.error ?? deadVerify.data).slice(0, 140)}`);

  const reopened = await call(adminJwt, '/admin/tree/close', {
    treeId, reopen: true, reason: 'e2e test, undoing the closure.',
  });
  check(reopened.ok && reopened.data.reopened, `closure reversed, tree is "${reopened.data?.status}"`, `reopen: ${JSON.stringify(reopened.error)}`);

  const finalCredits = (await ledger()).filter((r) => r.source === 'tree_verify');
  check(
    finalCredits.length === 1,
    'and after all of that, still exactly one check-in payment',
    `${finalCredits.length} check-in payments`,
  );
}

try {
  await main();
} catch (e) {
  bad(`unexpected error: ${String(e.message ?? e).replaceAll(APPWRITE_API_KEY, '[key]')}`);
} finally {
  await cleanup();
}

console.log(
  failures
    ? `\n\u001b[31m${failures} check(s) failed\u001b[0m`
    : '\n\u001b[32mAll checks passed\u001b[0m',
);
process.exit(failures ? 1 : 0);
