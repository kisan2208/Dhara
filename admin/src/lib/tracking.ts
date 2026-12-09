/**
 * Shaping for the tree-tracking screens: the stat strip, the health
 * breakdown, the photo comparison, the check-in record and the sweep report.
 *
 * Kept out of the components so each rule can be stated once and tested
 * without a browser. Tested in tracking.test.ts.
 */

import { periodKeyLabel, plural } from './format';
import type {
  DossierPhotos,
  HealthLabel,
  HeightPoint,
  MissedPeriod,
  OriginLabel,
  PillTone,
  RecheckResult,
  SweepResult,
  TrackingStats,
  Tree,
  TreeOrigin,
  Verification,
} from './types';

// ---------------------------------------------------------------------------
// Tone for the verdict and condition pills
// ---------------------------------------------------------------------------

/**
 * Colour for an identity verdict.
 *
 * `SAME_TREE_LIKELY` is green because it supports approving, not because it
 * proves anything. `DIFFERENT_TREE_SUSPECTED` is red because it is the one
 * verdict that should stop a reviewer — something positively contradicts the
 * registered tree, rather than merely failing to confirm it.
 *
 * The two in between are deliberately different colours. `UNCERTAIN` is amber:
 * the photographs were usable and the comparison settled nothing, which is a
 * caution and not evidence against the member. `INSUFFICIENT_IMAGE` is blue,
 * because it says nothing whatever about the tree — the frame is the problem,
 * and the member can fix it by standing back. Amber on both would tell a
 * reviewer the tree is in doubt when only the photograph is.
 */
export function identityTone(verdict: string | undefined | null): PillTone {
  switch (String(verdict ?? '')) {
    case 'SAME_TREE_LIKELY':
      return 'good';
    case 'DIFFERENT_TREE_SUSPECTED':
      return 'bad';
    case 'UNCERTAIN':
      return 'warn';
    case 'INSUFFICIENT_IMAGE':
      return 'info';
    default:
      return 'neutral';
  }
}

/**
 * Colour for a condition.
 *
 * Amber means the tree needs attention; red means a person needs to decide
 * something. `uncertain` is grey: an unreadable photo is not bad news, it is
 * no news.
 *
 * `leafless_dormant` is blue, and the distance between that and the red of
 * `dead_suspected` is the point. A bare tree in February is a living tree, it
 * earns, and it needs nobody's attention; giving it any shade of the colour
 * that means "possibly dead" would reproduce in the interface exactly the
 * confusion the two labels exist to prevent.
 */
export function healthTone(status: string | undefined | null): PillTone {
  switch (String(status ?? '')) {
    case 'healthy':
      return 'good';
    case 'needs_care':
    case 'damaged':
      return 'warn';
    case 'leafless_dormant':
      return 'info';
    case 'dead_suspected':
      return 'bad';
    default:
      return 'neutral';
  }
}

/**
 * Colour for a plain-text condition or verdict, where a pill would be wrong.
 *
 * The pills in this panel capitalise and are sized for one short status word,
 * so a label that is a sentence ("Possibly dead — needs a look") is written as
 * text instead and takes its colour from here.
 */
export function toneClass(tone: PillTone): string {
  switch (tone) {
    case 'bad':
      return 'bad';
    case 'warn':
      return 'warn-text';
    case 'neutral':
      return 'muted';
    default:
      return '';
  }
}

/**
 * The tint on an assessment panel.
 *
 * Only a verdict that should stop a reviewer gets the red panel, and only one
 * that supports approving gets the green one. Everything in between is plain,
 * so a panel's colour can never imply more than the verdict inside it says.
 */
export function panelClass(tone: PillTone): string {
  return `ai ${tone === 'bad' ? 'ai-bad' : tone === 'good' ? 'ai-good' : 'ai-neutral'}`;
}

// ---------------------------------------------------------------------------
// Dashboard and strip figures
// ---------------------------------------------------------------------------

export interface HealthCount {
  status: HealthLabel | '';
  count: number;
}

/**
 * Conditions in the order a reader cares about them, worst first, ending with
 * the trees nobody has assessed.
 *
 * Every label is listed even at zero: "0 possibly dead" is a useful thing to
 * have seen, and a row that only appears when it is non-zero makes the figure
 * easy to miss when it starts mattering.
 *
 * `leafless_dormant` sits between `needs_care` and `healthy` because that is
 * where it belongs on a worst-first list: a dormant tree is a well tree out of
 * season, not a problem. Having it on the same table as `dead_suspected` is
 * what lets a reader see at a glance whether February is being read as a
 * die-off.
 */
export function healthBreakdown(tracking: TrackingStats): HealthCount[] {
  const by = tracking.byHealth;
  const order: HealthLabel[] = [
    'dead_suspected',
    'damaged',
    'needs_care',
    'leafless_dormant',
    'healthy',
    'uncertain',
  ];
  return [
    ...order.map((status) => ({ status, count: by?.[status] ?? 0 })),
    { status: '' as const, count: tracking.healthUnknown ?? 0 },
  ];
}

export interface OriginCount {
  origin: OriginLabel;
  count: number;
}

/**
 * The two registration workflows, counted apart.
 *
 * Reported separately rather than as one "trees" figure because they are paid
 * differently at the start and identically thereafter, and a single total hides
 * both facts. Planted first: it is the older workflow and the larger number on
 * every project that predates registration.
 */
export function originBreakdown(tracking: TrackingStats): OriginCount[] {
  const by = tracking.byOrigin;
  return (['planted', 'existing'] as const).map((origin) => ({
    origin,
    count: by?.[origin] ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Photo comparison
// ---------------------------------------------------------------------------

export interface PhotoPanel {
  key: 'original' | 'previous' | 'current';
  fileId: string;
  title: string;
  caption: string;
  /** The photo the AI actually compared this submission against. */
  comparedTo: boolean;
}

/**
 * A comma-joined list of file ids, as the server stores them.
 *
 * Two fields arrive in this shape: `comparedToFileId` on a check-in, because a
 * tree with both a planting photo and a newer approved one is compared against
 * both, and `baselinePhotoFileIds` on a tree, because an existing-tree
 * registration records several angles. Treating either as a single id asks
 * /admin/photo for a file called "a,b" and tells the reviewer a photo that
 * exists no longer does.
 *
 * Duplicates are dropped, keeping first position: a planted tree stores its one
 * photo as both `plantPhotoFileId` and the whole of `baselinePhotoFileIds`, and
 * showing one frame twice under two captions is worse than showing it once.
 */
export function fileIdList(raw: string | undefined | null): string[] {
  const seen = new Set<string>();
  for (const part of String(raw ?? '').split(',')) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}

/** The reference photos the model was shown for one check-in. */
export const comparedFileIds = fileIdList;

/**
 * The baseline views a tree's identity is measured against.
 *
 * `plantPhotoFileId` is the primary reference and leads, whether or not it also
 * appears in the stored set — a tree registered before `baselinePhotoFileIds`
 * existed has the one and not the other, and dropping back to an empty list
 * there would hide the only photograph of the tree.
 */
export function baselineFileIds(
  tree: Pick<Tree, 'baselinePhotoFileIds' | 'plantPhotoFileId'> | null | undefined,
): string[] {
  const primary = String(tree?.plantPhotoFileId ?? '').trim();
  return fileIdList([primary, tree?.baselinePhotoFileIds ?? ''].filter(Boolean).join(','));
}

/**
 * The photos to show side by side for one tree.
 *
 * The last approved photo is dropped when it is the planting photo, which is
 * the normal case for a tree on its first check-in: two identical frames
 * labelled differently would read as "nothing has changed since last month"
 * when in truth there is no last month yet.
 *
 * The first panel is named for how the tree joined. For a tree that was already
 * standing there was no planting to photograph, and captioning its registration
 * photograph "when it was planted" would state a date and an event that never
 * happened.
 *
 * The submission is never dropped for being a duplicate. It is the thing under
 * review, and a reviewer must always see what they are deciding about.
 */
export function photoComparison(
  photos: DossierPhotos | null | undefined,
  origin: TreeOrigin = '',
): PhotoPanel[] {
  if (!photos) return [];
  const compared = new Set(comparedFileIds(photos.comparedToFileId));
  const panels: PhotoPanel[] = [];

  const add = (key: PhotoPanel['key'], fileId: string, title: string, caption: string) => {
    if (!fileId) return;
    panels.push({ key, fileId, title, caption, comparedTo: compared.has(fileId) });
  };

  add(
    'original',
    photos.originalFileId,
    origin === 'existing' ? 'When it was registered' : 'When it was planted',
    'The permanent reference for this tree.',
  );
  if (photos.lastApprovedFileId !== photos.originalFileId) {
    add(
      'previous',
      photos.lastApprovedFileId,
      'Last approved',
      'The newest photo that passed review.',
    );
  }
  add('current', photos.currentFileId, 'This submission', 'The photo being reviewed.');

  return panels;
}

// ---------------------------------------------------------------------------
// Duplicate registration review
// ---------------------------------------------------------------------------

/**
 * The reason codes that mean a registration was held over a nearby tree.
 *
 * Read from the row's own `rejectReason` rather than inferred from
 * `duplicateOfTreeId`, which is empty when a registration is held with no
 * candidate tree to name — the same-owner-nearby signal fires without one.
 */
export const DUPLICATE_REASONS = [
  'duplicate_tree_suspected',
  'duplicate_same_owner_nearby',
  'duplicate_check_uncertain',
] as const;

/** Whether a stored reason string says the hold was about a nearby tree. */
export function heldForDuplicateCheck(reason: string | undefined | null): boolean {
  const tokens = new Set(String(reason ?? '').trim().split(/\s+/));
  return DUPLICATE_REASONS.some((code) => tokens.has(code));
}

/**
 * Metres between two recorded positions, by the same haversine the server uses.
 *
 * Computed here because the duplicate decision's distance is not stored on the
 * tree row — only the candidate's id and the confidence are. Both positions
 * are, so this is the recorded evidence rather than a new claim, and it returns
 * null rather than 0 when either coordinate is missing: zero metres apart is
 * exactly what a reviewer must not be told about a tree whose position nobody
 * has.
 */
export function metresBetween(
  a: { lat?: number; lng?: number } | null | undefined,
  b: { lat?: number; lng?: number } | null | undefined,
): number | null {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  if (!ok(a?.lat) || !ok(a?.lng) || !ok(b?.lat) || !ok(b?.lng)) return null;

  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export interface BaselinePanel {
  key: string;
  fileId: string;
  title: string;
  caption: string;
}

/**
 * One tree's baseline views, captioned for a side-by-side comparison.
 *
 * The first is the primary reference every later check-in is measured against;
 * the rest are the other angles a registration recorded, which exist because a
 * mature tree photographed from one side is genuinely hard to recognise from
 * the other.
 */
export function baselinePanels(
  tree: Pick<Tree, 'baselinePhotoFileIds' | 'plantPhotoFileId'> | null | undefined,
  label: string,
): BaselinePanel[] {
  return baselineFileIds(tree).map((fileId, i) => ({
    key: `${label}-${i}-${fileId}`,
    fileId,
    title: i === 0 ? `${label} · primary view` : `${label} · view ${i + 1}`,
    caption:
      i === 0
        ? 'The reference every later photo is compared against.'
        : 'Another angle recorded at registration.',
  }));
}

export interface DuplicateReview {
  /** Baselines of the registration under review. */
  subject: BaselinePanel[];
  /** Baselines of the tree it may duplicate. Empty until that tree is loaded. */
  candidate: BaselinePanel[];
  /** Straight-line metres between the two recorded positions, or null. */
  distanceM: number | null;
  /** How sure the photo comparison was. Zero when none was made. */
  confidence: number;
  candidateTreeId: string;
}

/**
 * Everything the "are these two the same tree?" question needs, in one shape.
 *
 * The reviewer's whole job here is to look at two sets of photographs and
 * decide, so the panels are returned paired and ordered rather than left to the
 * page to assemble. Distance and confidence travel with them because neither
 * means much alone: 2 m apart with a 0.9 confidence is one tree, 24 m apart
 * with a 0.3 is an avenue.
 */
export function duplicateReview(
  subject: Tree | null | undefined,
  candidate: Tree | null | undefined,
): DuplicateReview {
  return {
    subject: baselinePanels(subject, 'This registration'),
    candidate: candidate ? baselinePanels(candidate, 'Tree already on the books') : [],
    distanceM: metresBetween(subject, candidate),
    confidence:
      typeof subject?.duplicateConfidence === 'number' && Number.isFinite(subject.duplicateConfidence)
        ? subject.duplicateConfidence
        : 0,
    candidateTreeId: String(subject?.duplicateOfTreeId ?? ''),
  };
}

// ---------------------------------------------------------------------------
// The check-in record
// ---------------------------------------------------------------------------

export interface VerificationGroups {
  approved: Verification[];
  held: Verification[];
  rejected: Verification[];
  /** Any status this panel does not know about, so no row can go unseen. */
  other: Verification[];
}

/**
 * Splits a tree's check-ins by what was decided about each.
 *
 * The `other` bucket exists because a row whose status this build does not
 * recognise must still appear: silently dropping it would make the record a
 * reviewer is reading incomplete without saying so.
 */
export function verificationGroups(rows: readonly Verification[] | null | undefined): VerificationGroups {
  const out: VerificationGroups = { approved: [], held: [], rejected: [], other: [] };
  for (const row of rows ?? []) {
    if (row.status === 'approved') out.approved.push(row);
    else if (row.status === 'manual_review') out.held.push(row);
    else if (row.status === 'rejected') out.rejected.push(row);
    else out.other.push(row);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Missed periods
// ---------------------------------------------------------------------------

export interface MissedSplit {
  /** Still owed, oldest first: the oldest gap is the one that decides the status. */
  open: MissedPeriod[];
  /** Closed by an approved recovery, newest first. */
  recovered: MissedPeriod[];
}

export function splitMissedPeriods(rows: readonly MissedPeriod[] | null | undefined): MissedSplit {
  const open: MissedPeriod[] = [];
  const recovered: MissedPeriod[] = [];
  for (const row of rows ?? []) (row.recovered === true ? recovered : open).push(row);

  const byPeriod = (a: MissedPeriod, b: MissedPeriod) => String(a.periodKey).localeCompare(String(b.periodKey));
  open.sort(byPeriod);
  recovered.sort((a, b) => byPeriod(b, a));
  return { open, recovered };
}

// ---------------------------------------------------------------------------
// Height history
// ---------------------------------------------------------------------------

export interface HeightSeries {
  months: string[];
  values: number[];
}

/**
 * Approved height readings as a month series for the bar chart.
 *
 * De-duplicated by month, keeping the latest reading, and sorted by month.
 * The server already returns at most one approved check-in per month, but the
 * chart keys its bars by month, so a repeated key here would be a React
 * duplicate-key fault on a page a reviewer is in the middle of using.
 */
export function heightSeries(history: readonly HeightPoint[] | null | undefined): HeightSeries {
  const byMonth = new Map<string, HeightPoint>();
  for (const point of history ?? []) {
    const month = String(point.monthKey ?? '');
    if (!month) continue;
    const seen = byMonth.get(month);
    if (!seen || String(point.at) >= String(seen.at)) byMonth.set(month, point);
  }

  const months = [...byMonth.keys()].sort();
  return {
    months,
    values: months.map((m) => {
      const cm = byMonth.get(m)?.heightCm;
      return typeof cm === 'number' && Number.isFinite(cm) ? cm : 0;
    }),
  };
}

// ---------------------------------------------------------------------------
// Review decisions
// ---------------------------------------------------------------------------

/**
 * Who produced the condition recorded on one check-in.
 *
 * A check-in row carries no source field, so it is derived: the model wrote
 * healthStatus when it had an opinion, and otherwise the label came from what
 * the member said about their own tree. Getting this wrong prints an honest
 * report as a zero-confidence machine verdict, because a member's report is
 * stored with no confidence at all.
 */
export function checkInHealthSource(row: {
  healthStatus?: string;
  userCondition?: string;
} | null | undefined): '' | 'ai' | 'user' {
  if (row?.healthStatus) return 'ai';
  if (row?.userCondition) return 'user';
  return '';
}

/**
 * What to tell a reviewer after an approval.
 *
 * Approving pays through the same ledger idempotency key as the normal path,
 * so approving something already paid pays nothing again. That has to read as
 * "already paid" rather than as a silent success, or a reviewer chasing a
 * missing payment will approve it repeatedly expecting a different answer.
 */
export function approvalMessage(
  result: { credits: number; recoveredPeriods?: string[] },
  who = '',
): string {
  const paid =
    result.credits > 0
      ? `${result.credits} credits paid${who ? ` to ${who}` : ''}.`
      : 'No new credits (already paid).';
  const recovered = result.recoveredPeriods ?? [];
  const cleared = recovered.length ? ` Cleared ${recovered.map(periodKeyLabel).join(', ')}.` : '';
  return `Approved. ${paid}${cleared}`;
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/**
 * What a sweep run did, in one line.
 *
 * Deliberately says nothing about credits, because a sweep moves none. The
 * page states that separately rather than this summary implying it either way.
 */
export function sweepSummary(result: SweepResult): string {
  const reminders = Object.values(result.reminders ?? {}).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
  const parts = [
    `${plural(result.scanned ?? 0, 'tree')} checked`,
    `${plural(result.recorded ?? 0, 'missed period')} recorded`,
    `${plural(result.statusChanges?.length ?? 0, 'tree')} moved`,
  ];
  if (reminders > 0) parts.push(`${plural(reminders, 'reminder')} sent`);
  if (result.failures?.length) parts.push(plural(result.failures.length, 'failure'));
  // A bounded pass stops cleanly rather than being killed halfway, so an
  // unfinished run is normal and the operator needs to know to run it again.
  if (!result.done) parts.push('stopped early, run it again to continue');
  return parts.join(' · ');
}

/**
 * What a recheck pass did, in one line.
 *
 * Leads with what it approved, because that is the part that moved credits and
 * the only part an operator needs to react to. States the credit figure even
 * when it is zero: "nothing was approved" is the reassuring answer and should
 * not have to be inferred from an absence.
 */
export function recheckSummary(result: RecheckResult): string {
  if (result.enabled === false) return 'Automatic rechecks are turned off (vision.recheck_enabled).';

  const parts = [
    `${plural(result.scanned ?? 0, 'held check-in')} examined`,
    `${result.approved ?? 0} approved`,
    `${result.credits ?? 0} credits paid`,
  ];
  if (result.resolved?.length) {
    parts.push(`${plural(result.resolved.length, 'answered and still held', 'answered and still held')}`);
  }
  if (result.stillUnavailable) parts.push(`${result.stillUnavailable} still unanswered`);
  if (result.failures?.length) parts.push(plural(result.failures.length, 'failure'));
  if (!result.done) parts.push('stopped early, run it again to continue');
  return parts.join(' · ');
}

/**
 * Why rows were passed over, in words rather than reason codes.
 *
 * Each of these is a submission the recheck deliberately left for a person, so
 * an operator reading a pass that approved nothing can see that it declined on
 * purpose rather than failing quietly.
 */
export const RECHECK_SKIP_LABELS: Record<string, string> = {
  has_real_reason: 'held for a reason of their own, not an outage',
  low_trust: 'on accounts below the trust threshold',
  no_photo: 'with no photo to re-examine',
  tree_gone: 'whose tree no longer exists',
  tree_not_tracked: 'whose tree is closed or awaiting review',
  no_baseline: 'whose tree has no original photo to compare against',
  check_disabled: 'whose check is switched off in settings',
  nothing_to_recheck: 'with a holding reason nothing here re-examines',
  decided_meanwhile: 'decided by someone while the model was thinking',
  row_gone: 'deleted while the pass was running',
};

export function recheckSkipLabel(key: string): string {
  return RECHECK_SKIP_LABELS[key] ?? key.replace(/_/g, ' ');
}
