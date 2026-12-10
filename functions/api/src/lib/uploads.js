import { createHash } from 'node:crypto';
import { Query } from 'node-appwrite';

import { COL, DB, Rejected, num } from './context.js';

/**
 * Checks on a photo the caller says they uploaded, made before it is trusted.
 *
 * The app uploads straight to Appwrite Storage and then tells the function the
 * file id. Nothing in that request proves the file is the caller's, was not
 * already used, or cannot be changed after it is judged. These helpers close
 * those gaps using only what Storage and the existing collections already
 * hold: no new attribute, collection or index.
 */

// ---------------------------------------------------------------------------
// Perceptual hash
// ---------------------------------------------------------------------------

/** The app's hash is 64 bits as 16 lower-case hex characters (`PHash.ofBytes`). */
const PHASH = /^[0-9a-f]{16}$/;

/**
 * Refuses a missing or malformed hash.
 *
 * `checkAndStorePhash` treated an empty hash as "nothing to compare", so
 * leaving the field out switched the duplicate check off. The hash itself is
 * still computed by the app, which the server cannot recompute without an image
 * decoder; this only removes the free bypass.
 */
export function requirePhash(phash) {
  if (typeof phash !== 'string' || !PHASH.test(phash)) {
    throw new Rejected(
      'invalid_photo_hash',
      'We could not read that photo. Please take it again and retry.',
    );
  }
  return phash;
}

// ---------------------------------------------------------------------------
// File ownership and permissions
// ---------------------------------------------------------------------------

/**
 * How strictly a file's permissions are judged.
 *
 * `strict` (default): the file may carry exactly one grant, read access for the
 * caller. The app uploads with exactly that, and it means nobody, including the
 * caller, can replace the bytes after the photo has been judged.
 *
 * `lenient`: the caller's own update and delete grants are tolerated. A
 * deployment where Appwrite adds them for the creator would otherwise refuse
 * every upload. Grants to anyone else are refused in both modes.
 */
function mode() {
  return String(process.env.UPLOAD_PERMISSIONS_MODE ?? 'strict').toLowerCase() === 'lenient'
    ? 'lenient'
    : 'strict';
}

const norm = (p) => String(p).replace(/\s+/g, '');

/** What is wrong with a file's permissions for [userId], or null if nothing. */
export function permissionProblem(permissions, userId, how = mode()) {
  const list = Array.isArray(permissions) ? permissions.map(norm) : [];
  const read = norm(`read("user:${userId}")`);

  if (!list.includes(read)) return 'not_owner';

  const allowed = new Set([read]);
  if (how === 'lenient') {
    allowed.add(norm(`update("user:${userId}")`));
    allowed.add(norm(`delete("user:${userId}")`));
  }
  return list.every((p) => allowed.has(p)) ? null : 'extra_grants';
}

/**
 * Confirms [fileId] exists, was uploaded by [userId] and cannot be altered.
 *
 * The file's own permissions are the record of who created it: the app uploads
 * with read access for the signed-in user and nobody else, so a file that does
 * not carry that grant is not theirs. Refusing extra grants also stops a
 * modified app from keeping the right to overwrite a photo after approval.
 */
export async function assertOwnedPhoto(storage, { bucketId, fileId, userId }) {
  let file;
  try {
    file = await storage.getFile(bucketId, fileId);
  } catch (e) {
    if (e?.code === 404) {
      throw new Rejected('photo_not_found', 'That photo is no longer available. Please take it again.');
    }
    throw e;
  }

  const problem = permissionProblem(file?.$permissions, userId);
  if (problem === 'not_owner') {
    throw new Rejected('photo_not_yours', 'That photo was not uploaded from your account.');
  }
  if (problem) {
    throw new Rejected('photo_not_sealed', 'That photo could not be accepted. Please take it again.');
  }
  return file;
}

// ---------------------------------------------------------------------------
// One file, one use
// ---------------------------------------------------------------------------

/**
 * Whether [fileId] has already been put forward for something other than the
 * submission in hand.
 *
 * Every screened photo leaves a `photo_hashes` row carrying its file id, so
 * this reads that record. A row for the *same* (refType, refId) is the same
 * upload being retried and is let through; any other row means the file is
 * being reused, for another tree or another month, and that is refused.
 * Scoped to the caller: ownership is enforced separately, so a file can only
 * ever have been used by its owner.
 */
export async function fileAlreadyUsed(databases, { userId, fileId, refType, refId }) {
  let cursor = null;
  try {
    for (let page = 0; page < 10; page++) {
      const queries = [
        Query.equal('userId', userId),
        Query.orderAsc('$id'),
        Query.limit(100),
      ];
      if (cursor) queries.push(Query.cursorAfter(cursor));
      const res = await databases.listDocuments(DB, COL.photoHashes, queries);
      for (const row of res.documents) {
        if (row.fileId === fileId && !(row.refType === refType && row.refId === refId)) {
          return true;
        }
      }
      if (res.documents.length < 100) break;
      cursor = res.documents[res.documents.length - 1].$id;
    }
  } catch (e) {
    // A failed lookup must not cost an honest member their submission. The
    // deterministic tree id and the ledger keys still hold the line.
    console.error('file reuse lookup failed', e?.message);
  }
  return false;
}

/**
 * A tree id derived from the photo that registers it.
 *
 * The database refuses a second document with the same id, so one upload can
 * register one tree however many times the request is sent, with no new index.
 * 35 hex characters plus a letter prefix fits Appwrite's 36-character limit and
 * its rule that an id may not start with a special character.
 */
export function treeIdForPhoto(fileId) {
  return `t${createHash('sha256').update(`tree:${fileId}`).digest('hex').slice(0, 35)}`;
}

// ---------------------------------------------------------------------------
// Per-member rate limit
// ---------------------------------------------------------------------------

/**
 * Caps how many photo inspections one member can cause in an hour.
 *
 * Every tree submission can cost a vision-model call, and when the free tier
 * runs out the default is to approve without it, so unlimited submissions are a
 * way of switching the AI check off. Counted from `ai_inspections`, which
 * already records each call with a (userId, createdAt) index.
 *
 * Default 60 an hour: a six-photo registration costs about seven inspections.
 * Override with `tree.submissions_per_hour` in app_config or the
 * `TREE_SUBMISSIONS_PER_HOUR` function variable.
 */
export async function enforceSubmissionRate(databases, { userId, config = {} }) {
  const limit = Math.max(
    1,
    Math.round(
      num(config['tree.submissions_per_hour'], num(process.env.TREE_SUBMISSIONS_PER_HOUR, 60)),
    ),
  );
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  let used = 0;
  try {
    const res = await databases.listDocuments(DB, COL.aiInspections, [
      Query.equal('userId', userId),
      Query.greaterThan('createdAt', since),
      Query.limit(limit + 1),
    ]);
    used = res.documents.length;
  } catch (e) {
    console.error('submission rate lookup failed', e?.message);
    return;
  }

  if (used >= limit) {
    throw new Rejected(
      'rate_limited',
      'Too many photo submissions in the last hour. Please try again a little later.',
      { limitPerHour: limit },
    );
  }
}
