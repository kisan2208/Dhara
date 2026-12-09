import { describe, expect, it } from 'vitest';

import {
  approvalMessage,
  baselineFileIds,
  baselinePanels,
  checkInHealthSource,
  comparedFileIds,
  duplicateReview,
  fileIdList,
  healthBreakdown,
  healthTone,
  heightSeries,
  heldForDuplicateCheck,
  identityTone,
  metresBetween,
  originBreakdown,
  panelClass,
  photoComparison,
  splitMissedPeriods,
  recheckSkipLabel,
  recheckSummary,
  sweepSummary,
  toneClass,
  verificationGroups,
} from './tracking';
import type {
  DossierPhotos,
  MissedPeriod,
  RecheckResult,
  SweepResult,
  TrackingStats,
  Tree,
  Verification,
} from './types';

const tracking = (over: Partial<TrackingStats> = {}): TrackingStats => ({
  alive: 10,
  atRisk: 2,
  missed: 1,
  overdue: 3,
  dead: 1,
  awaitingReview: 4,
  byHealth: {
    healthy: 7,
    needs_care: 2,
    damaged: 1,
    leafless_dormant: 4,
    dead_suspected: 1,
    uncertain: 2,
  },
  healthUnknown: 3,
  byCheckInKind: { on_time: 20, late: 4, recovery: 2 },
  missedPeriods: { total: 6, open: 3, recovered: 3 },
  recoveriesAwaitingReview: 1,
  byOrigin: { planted: 14, existing: 3 },
  registrationsAwaitingReview: 2,
  ...over,
});

const tree = (over: Partial<Tree> = {}): Tree => ({
  $id: 't1',
  $createdAt: '2026-10-01T00:00:00.000Z',
  ownerId: 'u1',
  speciesName: 'Neem',
  status: 'pending_review',
  lat: 12.9716,
  lng: 77.5946,
  verificationCount: 0,
  consecutiveMisses: 0,
  creditsVested: 0,
  plantedAt: '2026-10-01T00:00:00.000Z',
  ...over,
});

const photos = (over: Partial<DossierPhotos> = {}): DossierPhotos => ({
  originalFileId: 'plant-1',
  lastApprovedFileId: 'approved-9',
  currentFileId: 'now-10',
  comparedToFileId: 'approved-9',
  bucketId: 'tree_photos',
  ...over,
});

const ver = (over: Partial<Verification> = {}): Verification => ({
  $id: 'v1',
  $createdAt: '2026-10-01T00:00:00.000Z',
  treeId: 't1',
  userId: 'u1',
  monthKey: '2026-10',
  status: 'approved',
  distanceM: 4,
  creditsAwarded: 10,
  verifiedAt: '2026-10-01T00:00:00.000Z',
  ...over,
});

const missed = (periodKey: string, over: Partial<MissedPeriod> = {}): MissedPeriod => ({
  $id: `m-${periodKey}`,
  $createdAt: '2026-10-01T00:00:00.000Z',
  treeId: 't1',
  userId: 'u1',
  periodKey,
  detectedAt: '2026-10-01T00:00:00.000Z',
  ...over,
});

const sweep = (over: Partial<SweepResult> = {}): SweepResult => ({
  startedAt: '2026-10-18T02:00:00.000Z',
  finishedAt: '2026-10-18T02:00:09.000Z',
  scanned: 0,
  recorded: 0,
  recordedPeriods: [],
  statusChanges: [],
  reminders: {},
  failures: [],
  truncated: [],
  cursor: null,
  done: true,
  ...over,
});

const recheckRun = (over: Partial<RecheckResult> = {}): RecheckResult => ({
  startedAt: '2026-10-18T03:15:00.000Z',
  finishedAt: '2026-10-18T03:15:12.000Z',
  scanned: 0,
  eligible: 0,
  approved: 0,
  credits: 0,
  resolved: [],
  stillUnavailable: 0,
  skipped: {},
  failures: [],
  clamped: false,
  cursor: null,
  done: true,
  enabled: true,
  ...over,
});

describe('identityTone', () => {
  it('colours a verdict by what it should do to a reviewer', () => {
    expect(identityTone('SAME_TREE_LIKELY')).toBe('good');
    expect(identityTone('DIFFERENT_TREE_SUSPECTED')).toBe('bad');
  });

  // The absence of evidence is not evidence against the member, so a
  // comparison that settled nothing is a caution rather than a failure.
  it('treats an uncertain comparison as a caution, not a failure', () => {
    expect(identityTone('UNCERTAIN')).toBe('warn');
    expect(identityTone('UNCERTAIN')).not.toBe(identityTone('DIFFERENT_TREE_SUSPECTED'));
  });

  // An unusable photograph says nothing whatever about the tree. Amber on both
  // would tell a reviewer the tree is in doubt when only the frame is.
  it('separates an unusable photo from a comparison that settled nothing', () => {
    expect(identityTone('INSUFFICIENT_IMAGE')).toBe('info');
    expect(identityTone('INSUFFICIENT_IMAGE')).not.toBe(identityTone('UNCERTAIN'));
  });

  it('stays neutral when nothing was compared', () => {
    expect(identityTone('')).toBe('neutral');
    expect(identityTone(undefined)).toBe('neutral');
    expect(identityTone('mystery')).toBe('neutral');
  });

  // The vocabulary changed wholesale. A stored value from the old one must
  // reach the grey "nothing was compared" tone rather than borrow a colour.
  it('gives a retired verdict no colour at all', () => {
    for (const old of ['strong', 'possible', 'inconclusive', 'different']) {
      expect(identityTone(old)).toBe('neutral');
    }
  });

  it('reserves green for the only verdict that supports approving', () => {
    const greens = [
      'SAME_TREE_LIKELY',
      'DIFFERENT_TREE_SUSPECTED',
      'UNCERTAIN',
      'INSUFFICIENT_IMAGE',
      '',
    ].filter((v) => identityTone(v) === 'good');
    expect(greens).toEqual(['SAME_TREE_LIKELY']);
  });
});

describe('healthTone', () => {
  it('reserves red for the condition that needs a decision', () => {
    expect(healthTone('dead_suspected')).toBe('bad');
    expect(healthTone('needs_care')).toBe('warn');
    expect(healthTone('damaged')).toBe('warn');
    expect(healthTone('healthy')).toBe('good');
  });

  // The confusion with the worst consequence. A dormant tree is a living tree
  // that earns; reproducing any part of the "possibly dead" colour on it would
  // rebuild in the interface exactly the mistake the two labels prevent.
  it('keeps a leafless tree well away from the colour of a dead one', () => {
    expect(healthTone('leafless_dormant')).toBe('info');
    expect(healthTone('leafless_dormant')).not.toBe(healthTone('dead_suspected'));
    expect(healthTone('leafless_dormant')).not.toBe('bad');
    expect(healthTone('leafless_dormant')).not.toBe('warn');
  });

  it('stays neutral for an unreadable photo and for nothing at all', () => {
    expect(healthTone('uncertain')).toBe('neutral');
    expect(healthTone('')).toBe('neutral');
    expect(healthTone(undefined)).toBe('neutral');
  });
});

describe('comparedFileIds', () => {
  // The server joins the references with a comma, so a tree with both a
  // planting photo and a newer approved one stores two ids in this one field.
  // Treating it as a single id asks /admin/photo for a file called "a,b" and
  // tells the reviewer a photo that exists no longer does.
  it('reads every reference the model was shown', () => {
    expect(comparedFileIds('plant-1,approved-9')).toEqual(['plant-1', 'approved-9']);
    expect(comparedFileIds('plant-1')).toEqual(['plant-1']);
  });

  it('tolerates spacing and empty fragments', () => {
    expect(comparedFileIds(' plant-1 , , approved-9 ')).toEqual(['plant-1', 'approved-9']);
  });

  it('returns nothing when no comparison was made', () => {
    expect(comparedFileIds('')).toEqual([]);
    expect(comparedFileIds(undefined)).toEqual([]);
    expect(comparedFileIds(null)).toEqual([]);
  });
});

describe('fileIdList', () => {
  it('reads a registration set of several angles', () => {
    expect(fileIdList('a,b,c,d')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reads a single id as a list of one', () => {
    expect(fileIdList('only-one')).toEqual(['only-one']);
  });

  it('returns nothing for an empty or missing field', () => {
    expect(fileIdList('')).toEqual([]);
    expect(fileIdList('   ')).toEqual([]);
    expect(fileIdList(undefined)).toEqual([]);
    expect(fileIdList(null)).toEqual([]);
  });

  // A field written by a loop that joined an array with a trailing empty slot,
  // or truncated at the column's 256 characters mid-id. Neither may become a
  // request for a photo called "" or a blank panel.
  it('survives a malformed field', () => {
    expect(fileIdList(',,a,,b,')).toEqual(['a', 'b']);
    expect(fileIdList(',')).toEqual([]);
    expect(fileIdList(' , a ,')).toEqual(['a']);
  });

  // A planted tree stores its one photo as both plantPhotoFileId and the whole
  // of baselinePhotoFileIds. One frame under two captions is worse than one.
  it('drops a repeated id, keeping the first position', () => {
    expect(fileIdList('a,b,a')).toEqual(['a', 'b']);
  });
});

describe('baselineFileIds', () => {
  it('reads a registration’s several angles, primary first', () => {
    expect(
      baselineFileIds({ plantPhotoFileId: 'front', baselinePhotoFileIds: 'front,side,back' }),
    ).toEqual(['front', 'side', 'back']);
  });

  // The primary reference is what every later check-in is measured against, so
  // it leads whether or not the stored set happens to mention it.
  it('puts the primary reference first even when the set omits it', () => {
    expect(baselineFileIds({ plantPhotoFileId: 'front', baselinePhotoFileIds: 'side,back' })).toEqual([
      'front',
      'side',
      'back',
    ]);
  });

  // A tree registered before the attribute existed has the one photo and not
  // the other. Dropping back to nothing would hide the only photograph of it.
  it('falls back to the primary reference when there is no stored set', () => {
    expect(baselineFileIds({ plantPhotoFileId: 'front' })).toEqual(['front']);
    expect(baselineFileIds({ plantPhotoFileId: 'front', baselinePhotoFileIds: '' })).toEqual(['front']);
  });

  it('reads a stored set on a tree with no primary reference', () => {
    expect(baselineFileIds({ baselinePhotoFileIds: 'side,back' })).toEqual(['side', 'back']);
  });

  it('returns nothing for a tree with no photos at all', () => {
    expect(baselineFileIds({})).toEqual([]);
    expect(baselineFileIds(null)).toEqual([]);
    expect(baselineFileIds(undefined)).toEqual([]);
  });
});

describe('baselinePanels', () => {
  it('captions the primary view as the reference and the rest as angles', () => {
    const panels = baselinePanels(
      { plantPhotoFileId: 'front', baselinePhotoFileIds: 'front,side' },
      'This registration',
    );
    expect(panels.map((p) => p.fileId)).toEqual(['front', 'side']);
    expect(panels[0].title).toBe('This registration · primary view');
    expect(panels[1].title).toBe('This registration · view 2');
    for (const p of panels) expect(p.caption.length).toBeGreaterThan(0);
  });

  it('gives every panel a key of its own, so two sets can render side by side', () => {
    const panels = baselinePanels({ baselinePhotoFileIds: 'a,b,c' }, 'Mine');
    expect(new Set(panels.map((p) => p.key)).size).toBe(3);
  });

  it('returns nothing for a tree with no photographs', () => {
    expect(baselinePanels({}, 'This registration')).toEqual([]);
    expect(baselinePanels(null, 'This registration')).toEqual([]);
  });
});

describe('heldForDuplicateCheck', () => {
  // Read from the row's own reasons, not from duplicateOfTreeId, which is empty
  // when a registration is held with no candidate tree to name.
  it('recognises each reason a registration is held over a nearby tree', () => {
    expect(heldForDuplicateCheck('duplicate_tree_suspected')).toBe(true);
    expect(heldForDuplicateCheck('duplicate_same_owner_nearby')).toBe(true);
    expect(heldForDuplicateCheck('duplicate_check_uncertain')).toBe(true);
  });

  it('finds a duplicate reason among others', () => {
    expect(heldForDuplicateCheck('ai_low_confidence duplicate_check_uncertain health_uncertain')).toBe(true);
  });

  it('says no when the hold was about something else', () => {
    expect(heldForDuplicateCheck('ai_low_confidence health_uncertain')).toBe(false);
    expect(heldForDuplicateCheck('origin_stage_mismatch')).toBe(false);
    expect(heldForDuplicateCheck('')).toBe(false);
    expect(heldForDuplicateCheck(undefined)).toBe(false);
  });

  // An older row holds a sentence rather than codes. "This is a duplicate
  // photo of another tree" must not be mistaken for the code.
  it('does not match a code inside a sentence', () => {
    expect(heldForDuplicateCheck('We think this duplicate_tree_suspected-ish photo is reused')).toBe(false);
  });
});

describe('metresBetween', () => {
  // The same haversine the server uses, because the duplicate decision's
  // distance is not stored on the row — only the candidate and the confidence.
  it('measures two nearby positions to within a metre of the server', () => {
    const d = metresBetween({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9718, lng: 77.5946 });
    expect(d).not.toBeNull();
    expect(d!).toBeGreaterThan(21);
    expect(d!).toBeLessThan(23);
  });

  it('measures a position against itself as nothing', () => {
    expect(metresBetween({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 })).toBe(0);
  });

  // Zero metres apart is exactly what a reviewer must not be told about a tree
  // whose position nobody recorded.
  it('refuses to answer when a coordinate is missing', () => {
    expect(metresBetween({ lat: 12.9716 }, { lat: 12.9716, lng: 77.5946 })).toBeNull();
    expect(metresBetween({ lat: 12.9716, lng: 77.5946 }, null)).toBeNull();
    expect(metresBetween(null, null)).toBeNull();
    expect(metresBetween({ lat: Number.NaN, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 })).toBeNull();
  });
});

describe('duplicateReview', () => {
  const subject = tree({
    $id: 'new-1',
    plantPhotoFileId: 'new-front',
    baselinePhotoFileIds: 'new-front,new-side',
    duplicateOfTreeId: 'old-1',
    duplicateConfidence: 0.42,
    lat: 12.9716,
    lng: 77.5946,
  });
  const candidate = tree({
    $id: 'old-1',
    status: 'alive',
    plantPhotoFileId: 'old-front',
    baselinePhotoFileIds: 'old-front,old-side',
    lat: 12.9717,
    lng: 77.5946,
  });

  it('pairs both sets of baselines, the registration under review first', () => {
    const out = duplicateReview(subject, candidate);
    expect(out.subject.map((p) => p.fileId)).toEqual(['new-front', 'new-side']);
    expect(out.candidate.map((p) => p.fileId)).toEqual(['old-front', 'old-side']);
  });

  it('carries the distance and the confidence, which mean little apart', () => {
    const out = duplicateReview(subject, candidate);
    expect(out.confidence).toBe(0.42);
    expect(Math.round(out.distanceM!)).toBe(11);
    expect(out.candidateTreeId).toBe('old-1');
  });

  // The candidate is read from its own dossier, so there is a render before it
  // arrives. The registration's own photos must show in the meantime.
  it('shows the registration before the other tree has loaded', () => {
    const out = duplicateReview(subject, null);
    expect(out.subject).toHaveLength(2);
    expect(out.candidate).toEqual([]);
    expect(out.distanceM).toBeNull();
    expect(out.confidence).toBe(0.42);
  });

  it('reports no confidence rather than a zero it invented', () => {
    const out = duplicateReview(tree({ duplicateOfTreeId: 'old-1' }), candidate);
    expect(out.confidence).toBe(0);
  });

  it('survives being asked about nothing', () => {
    const out = duplicateReview(null, null);
    expect(out).toEqual({
      subject: [],
      candidate: [],
      distanceM: null,
      confidence: 0,
      candidateTreeId: '',
    });
  });
});

describe('originBreakdown', () => {
  it('counts the two workflows apart, planted first', () => {
    expect(originBreakdown(tracking())).toEqual([
      { origin: 'planted', count: 14 },
      { origin: 'existing', count: 3 },
    ]);
  });

  // "0 registered" is a useful thing to have seen on the day registration
  // ships, and a row that appears only when non-zero is one nobody notices.
  it('keeps both rows at zero', () => {
    expect(originBreakdown(tracking({ byOrigin: { planted: 0, existing: 0 } }))).toEqual([
      { origin: 'planted', count: 0 },
      { origin: 'existing', count: 0 },
    ]);
  });

  // A panel deployed ahead of the function gets no byOrigin at all, and must
  // not render NaN on the dashboard.
  it('reads a missing figure as zero rather than as nothing', () => {
    const partial = { ...tracking(), byOrigin: undefined } as unknown as TrackingStats;
    expect(originBreakdown(partial)).toEqual([
      { origin: 'planted', count: 0 },
      { origin: 'existing', count: 0 },
    ]);
  });
});

describe('toneClass', () => {
  it('colours plain text the way the pills do', () => {
    expect(toneClass('bad')).toBe('bad');
    expect(toneClass('warn')).toBe('warn-text');
    expect(toneClass('neutral')).toBe('muted');
  });

  it('leaves good and info text in the ordinary ink', () => {
    expect(toneClass('good')).toBe('');
    expect(toneClass('info')).toBe('');
  });
});

describe('panelClass', () => {
  it('tints a panel red only for a verdict that should stop a reviewer', () => {
    expect(panelClass('bad')).toBe('ai ai-bad');
  });

  it('tints a panel green only for a verdict that supports approving', () => {
    expect(panelClass('good')).toBe('ai ai-good');
  });

  // A warn or info verdict is not good news, so it must not borrow the green
  // panel and read as one.
  it('leaves everything in between plain', () => {
    expect(panelClass('warn')).toBe('ai ai-neutral');
    expect(panelClass('info')).toBe('ai ai-neutral');
    expect(panelClass('neutral')).toBe('ai ai-neutral');
  });
});

describe('healthBreakdown', () => {
  it('lists the conditions worst first and ends with the unassessed', () => {
    expect(healthBreakdown(tracking())).toEqual([
      { status: 'dead_suspected', count: 1 },
      { status: 'damaged', count: 1 },
      { status: 'needs_care', count: 2 },
      { status: 'leafless_dormant', count: 4 },
      { status: 'healthy', count: 7 },
      { status: 'uncertain', count: 2 },
      { status: '', count: 3 },
    ]);
  });

  // Having both on one table is what lets a reader see whether February is
  // being read as a die-off, so neither may be left out of it.
  it('counts leafless trees apart from suspected deaths', () => {
    const rows = healthBreakdown(tracking());
    const statuses = rows.map((r) => r.status);
    expect(statuses).toContain('leafless_dormant');
    expect(statuses).toContain('dead_suspected');
    expect(rows.find((r) => r.status === 'leafless_dormant')?.count).toBe(4);
    expect(rows.find((r) => r.status === 'dead_suspected')?.count).toBe(1);
  });

  // A row that only appears when it is non-zero is a row nobody notices on the
  // day it stops being zero.
  it('keeps every condition in the list at zero', () => {
    const rows = healthBreakdown(
      tracking({
        byHealth: {
          healthy: 0,
          needs_care: 0,
          damaged: 0,
          leafless_dormant: 0,
          dead_suspected: 0,
          uncertain: 0,
        },
        healthUnknown: 0,
      }),
    );
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.count === 0)).toBe(true);
  });

  // A server that renames or drops a label must not make the panel render NaN.
  it('reads a missing label as zero rather than as nothing', () => {
    const partial = { ...tracking(), byHealth: { healthy: 4 } } as unknown as TrackingStats;
    expect(healthBreakdown(partial)).toEqual([
      { status: 'dead_suspected', count: 0 },
      { status: 'damaged', count: 0 },
      { status: 'needs_care', count: 0 },
      { status: 'leafless_dormant', count: 0 },
      { status: 'healthy', count: 4 },
      { status: 'uncertain', count: 0 },
      { status: '', count: 3 },
    ]);
  });
});

describe('photoComparison', () => {
  it('offers the three photos a comparison is made from, in time order', () => {
    expect(photoComparison(photos()).map((p) => [p.key, p.fileId])).toEqual([
      ['original', 'plant-1'],
      ['previous', 'approved-9'],
      ['current', 'now-10'],
    ]);
  });

  it('marks the photo the AI actually compared against', () => {
    const panels = photoComparison(photos());
    expect(panels.filter((p) => p.comparedTo).map((p) => p.key)).toEqual(['previous']);
    expect(photoComparison(photos({ comparedToFileId: 'plant-1' })).filter((p) => p.comparedTo).map((p) => p.key)).toEqual([
      'original',
    ]);
  });

  // The usual case from a tree's second check-in onward: the model is shown
  // both references, and the server stores both ids in the one field.
  it('marks both photos when the AI was shown two references', () => {
    const panels = photoComparison(photos({ comparedToFileId: 'plant-1,approved-9' }));
    expect(panels.filter((p) => p.comparedTo).map((p) => p.key)).toEqual(['original', 'previous']);
    expect(panels.find((p) => p.key === 'current')?.comparedTo).toBe(false);
  });

  it('marks nothing when the comparison was not made', () => {
    expect(photoComparison(photos({ comparedToFileId: '' })).some((p) => p.comparedTo)).toBe(false);
  });

  // A tree on its first check-in has the planting photo as its last approved
  // one. Two identical frames labelled differently would read as "nothing has
  // changed since last month" when there is no last month yet.
  it('does not show the planting photo twice', () => {
    const panels = photoComparison(photos({ lastApprovedFileId: 'plant-1' }));
    expect(panels.map((p) => p.key)).toEqual(['original', 'current']);
  });

  it('shows only the tree itself when no check-in is focused', () => {
    expect(photoComparison(photos({ currentFileId: '' })).map((p) => p.key)).toEqual(['original', 'previous']);
  });

  it('skips a photo that was never taken', () => {
    expect(photoComparison(photos({ originalFileId: '', lastApprovedFileId: '' })).map((p) => p.key)).toEqual([
      'current',
    ]);
  });

  // It is the thing under review: a reviewer must always see what they are
  // deciding about, even in the impossible case that it duplicates a reference.
  it('never drops the submission under review', () => {
    const panels = photoComparison(photos({ originalFileId: 'same', lastApprovedFileId: 'same', currentFileId: 'same' }));
    expect(panels.map((p) => p.key)).toEqual(['original', 'current']);
  });

  it('survives a tree with no photos at all', () => {
    expect(
      photoComparison({ originalFileId: '', lastApprovedFileId: '', currentFileId: '', comparedToFileId: '', bucketId: 'tree_photos' }),
    ).toEqual([]);
    expect(photoComparison(null)).toEqual([]);
    expect(photoComparison(undefined)).toEqual([]);
  });

  it('gives every panel a title and a caption', () => {
    for (const panel of photoComparison(photos())) {
      expect(panel.title.length).toBeGreaterThan(0);
      expect(panel.caption.length).toBeGreaterThan(0);
    }
  });

  // There was no planting to photograph. Captioning a registration photograph
  // "when it was planted" states an event that never happened.
  it('names the first panel for how the tree joined', () => {
    expect(photoComparison(photos(), 'existing')[0].title).toBe('When it was registered');
    expect(photoComparison(photos(), 'planted')[0].title).toBe('When it was planted');
  });

  // A tree written before the origin attribute existed is a planted one.
  it('reads an unknown origin as planted', () => {
    expect(photoComparison(photos())[0].title).toBe('When it was planted');
    expect(photoComparison(photos(), '')[0].title).toBe('When it was planted');
  });
});

describe('verificationGroups', () => {
  it('splits a record by what was decided', () => {
    const rows = [
      ver({ $id: 'a', status: 'approved' }),
      ver({ $id: 'b', status: 'manual_review' }),
      ver({ $id: 'c', status: 'rejected' }),
      ver({ $id: 'd', status: 'approved' }),
    ];
    const out = verificationGroups(rows);
    expect(out.approved.map((v) => v.$id)).toEqual(['a', 'd']);
    expect(out.held.map((v) => v.$id)).toEqual(['b']);
    expect(out.rejected.map((v) => v.$id)).toEqual(['c']);
    expect(out.other).toEqual([]);
  });

  // Dropping a row the panel does not recognise would make the record a
  // reviewer is reading incomplete without telling them.
  it('keeps a status it does not recognise rather than hiding the row', () => {
    const out = verificationGroups([ver({ $id: 'x', status: 'superseded' })]);
    expect(out.other.map((v) => v.$id)).toEqual(['x']);
  });

  it('keeps the order it was given', () => {
    const out = verificationGroups([ver({ $id: '2' }), ver({ $id: '1' })]);
    expect(out.approved.map((v) => v.$id)).toEqual(['2', '1']);
  });

  it('survives an empty or missing list', () => {
    expect(verificationGroups([])).toEqual({ approved: [], held: [], rejected: [], other: [] });
    expect(verificationGroups(null)).toEqual({ approved: [], held: [], rejected: [], other: [] });
  });
});

describe('splitMissedPeriods', () => {
  const rows = [
    missed('2026-05', { recovered: true, recoveredAt: '2026-06-02T00:00:00.000Z' }),
    missed('2026-09'),
    missed('2026-07'),
    missed('2026-03', { recovered: true, recoveredAt: '2026-04-02T00:00:00.000Z' }),
  ];

  it('puts the oldest open period first, because that is the one that decides the status', () => {
    expect(splitMissedPeriods(rows).open.map((r) => r.periodKey)).toEqual(['2026-07', '2026-09']);
  });

  it('puts the most recent recovery first', () => {
    expect(splitMissedPeriods(rows).recovered.map((r) => r.periodKey)).toEqual(['2026-05', '2026-03']);
  });

  // An older row written before the flag existed is still owed, so it must not
  // be counted as recovered on the strength of a missing field.
  it('treats a row with no recovered flag as still open', () => {
    const out = splitMissedPeriods([missed('2026-08'), missed('2026-09', { recovered: false })]);
    expect(out.open.map((r) => r.periodKey)).toEqual(['2026-08', '2026-09']);
    expect(out.recovered).toEqual([]);
  });

  it('survives an empty or missing list', () => {
    expect(splitMissedPeriods([])).toEqual({ open: [], recovered: [] });
    expect(splitMissedPeriods(undefined)).toEqual({ open: [], recovered: [] });
  });
});

describe('heightSeries', () => {
  it('reads the readings in month order whatever order they arrived in', () => {
    expect(
      heightSeries([
        { at: '2026-09-02T00:00:00.000Z', heightCm: 60, monthKey: '2026-09' },
        { at: '2026-07-02T00:00:00.000Z', heightCm: 40, monthKey: '2026-07' },
        { at: '2026-08-02T00:00:00.000Z', heightCm: 52, monthKey: '2026-08' },
      ]),
    ).toEqual({ months: ['2026-07', '2026-08', '2026-09'], values: [40, 52, 60] });
  });

  // The chart keys its bars by month, so a repeated month would be a duplicate
  // React key on a page a reviewer is in the middle of using.
  it('keeps one reading per month, the latest', () => {
    expect(
      heightSeries([
        { at: '2026-07-02T00:00:00.000Z', heightCm: 40, monthKey: '2026-07' },
        { at: '2026-07-28T00:00:00.000Z', heightCm: 45, monthKey: '2026-07' },
      ]),
    ).toEqual({ months: ['2026-07'], values: [45] });
  });

  it('ignores a reading with no month to put it in', () => {
    expect(heightSeries([{ at: '2026-07-02T00:00:00.000Z', heightCm: 40, monthKey: '' }])).toEqual({
      months: [],
      values: [],
    });
  });

  it('reads an unusable height as zero rather than drawing NaN', () => {
    const out = heightSeries([
      { at: '2026-07-02T00:00:00.000Z', heightCm: Number.NaN, monthKey: '2026-07' },
      { at: '2026-08-02T00:00:00.000Z', heightCm: 52, monthKey: '2026-08' },
    ]);
    expect(out).toEqual({ months: ['2026-07', '2026-08'], values: [0, 52] });
  });

  it('survives an empty or missing history', () => {
    expect(heightSeries([])).toEqual({ months: [], values: [] });
    expect(heightSeries(null)).toEqual({ months: [], values: [] });
  });
});

describe('checkInHealthSource', () => {
  it('credits the model when the model had an opinion', () => {
    expect(checkInHealthSource({ healthStatus: 'needs_care', userCondition: 'healthy' })).toBe('ai');
  });

  // The member's own words are all there is when the model had nothing to say,
  // and they are stored with no confidence, so the source decides whether a
  // zero gets printed as a confidence.
  it('credits the member when only they reported something', () => {
    expect(checkInHealthSource({ healthStatus: '', userCondition: 'damaged' })).toBe('user');
  });

  it('credits nobody when neither said anything', () => {
    expect(checkInHealthSource({})).toBe('');
    expect(checkInHealthSource({ healthStatus: '', userCondition: '' })).toBe('');
    expect(checkInHealthSource(null)).toBe('');
    expect(checkInHealthSource(undefined)).toBe('');
  });
});

describe('approvalMessage', () => {
  it('names the credits paid and who got them', () => {
    expect(approvalMessage({ credits: 10 }, 'Asha')).toBe('Approved. 10 credits paid to Asha.');
    expect(approvalMessage({ credits: 10 })).toBe('Approved. 10 credits paid.');
  });

  // Approving pays through the same ledger key as the normal path, so a second
  // approval pays nothing. A reviewer chasing a missing payment must be told
  // that, or they will approve it again expecting a different answer.
  it('says why no credits moved rather than reporting a bare success', () => {
    expect(approvalMessage({ credits: 0 })).toBe('Approved. No new credits (already paid).');
  });

  it('names the months a recovery closed, in full', () => {
    expect(approvalMessage({ credits: 10, recoveredPeriods: ['2026-02', '2026-03'] })).toBe(
      'Approved. 10 credits paid. Cleared February 2026, March 2026.',
    );
  });

  it('says nothing about months when none were cleared', () => {
    expect(approvalMessage({ credits: 10, recoveredPeriods: [] })).not.toContain('Cleared');
  });
});

describe('sweepSummary', () => {
  it('reports a run that found nothing to do', () => {
    expect(sweepSummary(sweep())).toBe('0 trees checked · 0 missed periods recorded · 0 trees moved');
  });

  it('agrees with its own counts', () => {
    expect(
      sweepSummary(
        sweep({
          scanned: 1,
          recorded: 1,
          statusChanges: [{ treeId: 't1', from: 'alive', to: 'at_risk' }],
        }),
      ),
    ).toBe('1 tree checked · 1 missed period recorded · 1 tree moved');
  });

  it('counts the reminders it sent across every stage', () => {
    expect(sweepSummary(sweep({ scanned: 40, reminders: { due: 3, overdue: 2 } }))).toContain('5 reminders sent');
  });

  it('stays silent about reminders when none were sent', () => {
    expect(sweepSummary(sweep({ scanned: 40, reminders: {} }))).not.toContain('reminder');
  });

  it('names the failures, which one tree hitting a problem must not hide', () => {
    expect(sweepSummary(sweep({ scanned: 9, failures: [{ treeId: 't1', error: 'timeout' }] }))).toContain('1 failure');
  });

  // A bounded pass stops cleanly rather than being killed halfway, so an
  // unfinished run is normal and the operator has to know to run it again.
  it('says when there is more left to do', () => {
    expect(sweepSummary(sweep({ scanned: 500, done: false, cursor: 'tree-500' }))).toContain(
      'stopped early, run it again to continue',
    );
  });

  // A sweep moves no credits. Saying anything about payment here would invite
  // exactly the wrong conclusion.
  it('says nothing about credits', () => {
    expect(sweepSummary(sweep({ scanned: 10, recorded: 4 })).toLowerCase()).not.toContain('credit');
  });
});

describe('recheckSummary', () => {
  it('reports a pass that found nothing to re-ask about', () => {
    expect(recheckSummary(recheckRun())).toBe('0 held check-ins examined · 0 approved · 0 credits paid');
  });

  // The figure an operator checks first, so it is stated even when it is zero
  // rather than left to be inferred from an absence.
  it('always states what it paid', () => {
    expect(recheckSummary(recheckRun({ scanned: 12, eligible: 4 }))).toContain('0 credits paid');
  });

  it('agrees with its own counts', () => {
    expect(
      recheckSummary(recheckRun({ scanned: 1, eligible: 1, approved: 1, credits: 10 })),
    ).toBe('1 held check-in examined · 1 approved · 10 credits paid');
  });

  it('separates the ones that now have a real finding against them', () => {
    const out = recheckSummary(
      recheckRun({
        scanned: 3,
        eligible: 3,
        approved: 1,
        credits: 10,
        resolved: [{ id: 'v2', reasons: ['identity_different_tree'] }],
      }),
    );
    expect(out).toContain('1 answered and still held');
  });

  it('says when the model was still unreachable', () => {
    expect(recheckSummary(recheckRun({ scanned: 5, eligible: 5, stillUnavailable: 5 }))).toContain(
      '5 still unanswered',
    );
  });

  it('names the failures, which one bad row must not hide', () => {
    expect(
      recheckSummary(recheckRun({ scanned: 9, failures: [{ id: 'v1', error: 'write failed' }] })),
    ).toContain('1 failure');
  });

  it('says when there is more left to do', () => {
    expect(recheckSummary(recheckRun({ scanned: 50, done: false, cursor: 'v50' }))).toContain(
      'stopped early, run it again to continue',
    );
  });

  // Running a pass that is switched off must not read as a pass that found
  // nothing: the first calls for changing a setting, the second for nothing.
  it('says plainly when it is turned off rather than reporting zeroes', () => {
    const out = recheckSummary(recheckRun({ enabled: false }));
    expect(out).toContain('turned off');
    expect(out).toContain('vision.recheck_enabled');
    expect(out).not.toContain('examined');
  });
});

describe('recheckSkipLabel', () => {
  // Each of these is a submission the pass declined on purpose. An operator
  // looking at a run that approved nothing has to be able to see that.
  it('explains why a check-in was left alone, in words', () => {
    expect(recheckSkipLabel('has_real_reason')).toContain('not an outage');
    expect(recheckSkipLabel('low_trust')).toContain('trust threshold');
    expect(recheckSkipLabel('decided_meanwhile')).toContain('while the model was thinking');
    expect(recheckSkipLabel('check_disabled')).toContain('switched off');
  });

  it('falls back to a readable form of an unknown reason', () => {
    expect(recheckSkipLabel('some_new_reason')).toBe('some new reason');
  });
});
