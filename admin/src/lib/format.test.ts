import { describe, expect, it } from 'vitest';

import {
  IDENTITY_CAVEAT,
  actionLabel,
  biggest,
  checkInKindLabel,
  compactNumber,
  evidenceNotes,
  explainIdentityEvidence,
  explainReasons,
  formatMass,
  explainVerdict,
  formatDate,
  growthLabel,
  healthLabel,
  healthSourceNote,
  humanise,
  identityHoldNote,
  identityLabel,
  identityShort,
  mapsUrl,
  maturityLabel,
  ms,
  originLabel,
  originShort,
  overdueLabel,
  percent,
  periodKeyLabel,
  plural,
  refTypeLabel,
  share,
  shortId,
  timeAgo,
} from './format';

const now = new Date('2026-10-17T12:00:00.000Z');

describe('timeAgo', () => {
  it('reads recent times naturally', () => {
    expect(timeAgo('2026-10-17T11:59:50.000Z', now)).toBe('just now');
    expect(timeAgo('2026-10-17T11:30:00.000Z', now)).toBe('30 min ago');
    expect(timeAgo('2026-10-17T09:00:00.000Z', now)).toBe('3 h ago');
    expect(timeAgo('2026-10-15T12:00:00.000Z', now)).toBe('2 days ago');
    expect(timeAgo('2026-10-16T13:00:00.000Z', now)).toBe('23 h ago');
    expect(timeAgo('2026-10-16T12:00:00.000Z', now)).toBe('1 day ago');
  });

  it('treats the future as just now rather than negative', () => {
    expect(timeAgo('2026-10-17T13:00:00.000Z', now)).toBe('just now');
  });

  it('survives missing and invalid input', () => {
    expect(timeAgo(undefined, now)).toBe('—');
    expect(timeAgo('not a date', now)).toBe('—');
  });
});

describe('formatDate', () => {
  it('shows a dash for missing or invalid dates', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('nope')).toBe('—');
  });

  it('omits the year only within the current year', () => {
    expect(formatDate('2026-03-05T10:00:00.000Z', now)).not.toMatch(/2026/);
    expect(formatDate('2024-03-05T10:00:00.000Z', now)).toMatch(/2024/);
  });
});

describe('numbers', () => {
  it('formats percentages and guards non-numbers', () => {
    expect(percent(0.923)).toBe('92%');
    expect(percent(0.9234, 1)).toBe('92.3%');
    expect(percent(undefined)).toBe('—');
    expect(percent(Number.NaN)).toBe('—');
  });

  it('computes a share without dividing by zero', () => {
    expect(share(1, 4)).toBe('25%');
    expect(share(0, 0)).toBe('—');
  });

  it('formats latency', () => {
    expect(ms(912)).toBe('912 ms');
    expect(ms(2534)).toBe('2.5 s');
    expect(ms(0)).toBe('—');
    expect(ms(undefined)).toBe('—');
  });

  it('formats counts with Indian grouping', () => {
    expect(compactNumber(1234567)).toBe('12,34,567');
    expect(compactNumber(undefined)).toBe('—');
  });
});

describe('text', () => {
  it('turns codes into readable labels', () => {
    expect(humanise('pending_review')).toBe('Pending review');
    expect(humanise('ai_screen_photo')).toBe('Ai screen photo');
    expect(humanise('')).toBe('—');
    expect(humanise(undefined)).toBe('—');
  });

  it('shortens long ids only', () => {
    expect(shortId('abcdef0123456789')).toBe('abcdef01…');
    expect(shortId('short')).toBe('short');
    expect(shortId(undefined)).toBe('');
  });
});

describe('explainVerdict', () => {
  it('reads a full verdict, including values that contain spaces', () => {
    expect(
      explainVerdict('conf=0.90 plant=true real=true species=Neem (Azadirachta indica) match=true concerns=blurry edge; low light'),
    ).toEqual([
      'A plant is visible',
      'Looks like a real photo',
      'Looks like: Neem (Azadirachta indica)',
      'Matches the species chosen',
      'Concerns: blurry edge; low light',
    ]);
  });

  it('explains a rejected graphic in plain words', () => {
    expect(explainVerdict('conf=1.00 plant=false real=false')).toEqual([
      'No plant visible',
      'Not a real photo (screen, print or graphic)',
    ]);
  });

  it('copes with unknowns, empties and unfamiliar keys', () => {
    expect(explainVerdict('conf=0.40 plant=? real=? future=thing')).toEqual(['Plant: unclear', 'Photo: unclear']);
    expect(explainVerdict('')).toEqual([]);
    expect(explainVerdict(undefined)).toEqual([]);
    expect(explainVerdict('free text with no pairs')).toEqual([]);
  });
});

describe('mapsUrl', () => {
  it('builds a link from real coordinates', () => {
    expect(mapsUrl(12.97, 77.59)).toContain('mlat=12.97');
  });

  it('returns null rather than a broken link', () => {
    expect(mapsUrl(undefined, 77)).toBeNull();
    expect(mapsUrl(Number.NaN, 77)).toBeNull();
  });
});

describe('explainReasons', () => {
  it('turns reason codes into readable text, in order', () => {
    expect(explainReasons('ai_species_mismatch ai_low_confidence')).toEqual([
      'The plant does not look like the species chosen',
      'The AI was not confident about the photo',
    ]);
  });

  it('falls back to a readable form for a code it does not know', () => {
    expect(explainReasons('brand_new_code')).toEqual(['Brand new code']);
  });

  it('leaves an older sentence exactly as written', () => {
    expect(explainReasons('We could not clearly see a plant in that photo.')).toEqual([
      'We could not clearly see a plant in that photo.',
    ]);
  });

  it('returns nothing for an empty reason', () => {
    expect(explainReasons('')).toEqual([]);
    expect(explainReasons(undefined)).toEqual([]);
  });

  // Every tracking reason code must read as something a person can act on. A
  // code falling through to humanise() would show a reviewer "Identity
  // different tree", which reads as a finding rather than as a doubt.
  it('explains every identity code as doubt about the photo, not a finding about the tree', () => {
    expect(explainReasons('identity_different_tree')).toEqual([
      'The photo may not be the same tree that was registered',
    ]);
    expect(explainReasons('identity_uncertain')).toEqual([
      'The comparison could not tell whether this is the same tree',
    ]);
    expect(explainReasons('identity_insufficient_image')).toEqual([
      'The photo cannot support a comparison — too close, too dark or missing the trunk and surroundings',
    ]);
    expect(explainReasons('identity_low_confidence')).toEqual([
      'The AI was not confident about the comparison with the earlier photos',
    ]);
    expect(explainReasons('identity_unavailable')).toEqual(['The photo comparison could not be made']);
  });

  // An unusable photograph has a remedy the member can act on, so the text has
  // to say what to do about it rather than only that something was wrong.
  it('tells the member what to do about an unusable photo', () => {
    expect(explainReasons('identity_insufficient_image')[0]).toMatch(/too close|too dark|trunk/i);
  });

  // Registering one tree twice earns the monitoring credit twice every month
  // afterwards, so each of these has to name the nearby tree as the question.
  it('explains the duplicate-registration codes as a question about a nearby tree', () => {
    expect(explainReasons('duplicate_tree_suspected')).toEqual([
      'A tree already registered nearby looks like this same tree',
    ]);
    expect(explainReasons('duplicate_same_owner_nearby')).toEqual([
      'This member already has a tree registered within a few metres',
    ]);
    expect(explainReasons('duplicate_check_uncertain')).toEqual([
      'The comparison with the nearby tree settled nothing either way',
    ]);
  });

  it('explains a declared origin that the photograph contradicts', () => {
    expect(explainReasons('origin_stage_mismatch')).toEqual([
      'Registered as newly planted, but the tree looks full-grown',
    ]);
  });

  // The vocabulary changed. A stored row still carrying a retired code must
  // read as something rather than vanish, even if only as its own words.
  it('still shows a retired code rather than dropping it', () => {
    expect(explainReasons('identity_inconclusive')).toEqual(['Identity inconclusive']);
    expect(explainReasons('identity_not_strong')).toEqual(['Identity not strong']);
  });

  it('explains the condition codes as a request for a person, not a verdict', () => {
    expect(explainReasons('health_dead_suspected')).toEqual([
      'No living foliage was visible, so a person needs to look',
    ]);
    expect(explainReasons('health_uncertain')).toEqual(['The condition could not be read from the photo']);
    expect(explainReasons('ai_no_tree_in_frame')).toEqual(['The AI could not find a tree in the frame']);
  });

  it('attributes a reported condition to the member who reported it', () => {
    expect(explainReasons('reported_damaged')).toEqual(['The member reported this tree as damaged']);
    expect(explainReasons('reported_dead_suspected')).toEqual(['The member reported this tree as dead or gone']);
  });

  it('reads a real combination of tracking codes', () => {
    expect(explainReasons('identity_uncertain health_dead_suspected reported_dead_suspected')).toEqual([
      'The comparison could not tell whether this is the same tree',
      'No living foliage was visible, so a person needs to look',
      'The member reported this tree as dead or gone',
    ]);
  });

  it('reads a real combination of registration codes', () => {
    expect(explainReasons('duplicate_check_uncertain duplicate_same_owner_nearby')).toEqual([
      'The comparison with the nearby tree settled nothing either way',
      'This member already has a tree registered within a few metres',
    ]);
  });
});

describe('healthLabel', () => {
  it('names each condition', () => {
    expect(healthLabel('healthy')).toBe('Healthy');
    expect(healthLabel('needs_care')).toBe('Needs care');
    expect(healthLabel('damaged')).toBe('Damaged');
    expect(healthLabel('uncertain')).toBe('Condition unclear');
  });

  // Only an admin decision makes a tree dead, so this label must read as a
  // request for a human look rather than as a finding.
  it('frames a suspected death as something to look at', () => {
    expect(healthLabel('dead_suspected')).toBe('Possibly dead — needs a look');
    expect(healthLabel('dead_suspected')).not.toMatch(/^Dead$/);
  });

  // The confusion with the worst consequence: a leafless neem in February read
  // as dead ends a member's earning on a tree about to come back into leaf. The
  // label has to say "alive" out loud, and cannot be mistaken for the other.
  it('names a leafless tree as alive, and nothing like a dead one', () => {
    expect(healthLabel('leafless_dormant')).toBe('Leafless but alive — normal out of season');
    expect(healthLabel('leafless_dormant')).toMatch(/alive/i);
    expect(healthLabel('leafless_dormant')).not.toMatch(/dead|dying|possibly dead/i);
    expect(healthLabel('leafless_dormant')).not.toBe(healthLabel('dead_suspected'));
  });

  it('gives all six conditions a label of its own', () => {
    const labels = [
      'healthy',
      'needs_care',
      'damaged',
      'leafless_dormant',
      'dead_suspected',
      'uncertain',
    ].map(healthLabel);
    expect(new Set(labels).size).toBe(6);
    expect(labels).not.toContain('Not assessed');
  });

  it('distinguishes never assessed from assessed-and-unclear', () => {
    expect(healthLabel('')).toBe('Not assessed');
    expect(healthLabel(undefined)).toBe('Not assessed');
    expect(healthLabel(null)).toBe('Not assessed');
    expect(healthLabel('uncertain')).not.toBe(healthLabel(''));
  });

  it('does not invent a meaning for a label it does not know', () => {
    expect(healthLabel('thriving')).toBe('Not assessed');
  });
});

describe('identityLabel', () => {
  // The server's own wording. These sentences are the one place the system's
  // claim about itself is made, and a second set phrased differently in the
  // panel would be a second claim.
  it('uses the server’s wording for each verdict', () => {
    expect(identityLabel('SAME_TREE_LIKELY')).toBe('Consistent with the registered tree');
    expect(identityLabel('DIFFERENT_TREE_SUSPECTED')).toBe('May not be the registered tree');
    expect(identityLabel('UNCERTAIN')).toBe('Could not tell whether this is the same tree');
    expect(identityLabel('INSUFFICIENT_IMAGE')).toBe('The photo cannot support a comparison');
  });

  // Two photos of one tree a year apart can look different and two saplings of
  // one species can look identical, so no label may claim the model knows
  // which tree it is looking at. §6 of the dataset spec: not that the system
  // identifies trees — it compares photographs, and the result is evidence.
  it('never claims the tree was identified', () => {
    for (const v of [
      'SAME_TREE_LIKELY',
      'DIFFERENT_TREE_SUSPECTED',
      'UNCERTAIN',
      'INSUFFICIENT_IMAGE',
      '',
    ]) {
      expect(identityLabel(v)).not.toMatch(/identified|identifies|confirmed|verified|proven|proof|match(ed|es)?\b/i);
      expect(identityShort(v)).not.toMatch(/identified|confirmed|verified|proven|proof|match/i);
    }
  });

  // "Consistent with" is the honest claim; "is the registered tree" is not.
  it('phrases even the strongest verdict as consistency, not identity', () => {
    expect(identityLabel('SAME_TREE_LIKELY')).toMatch(/consistent with/i);
    expect(identityLabel('SAME_TREE_LIKELY')).not.toMatch(/\bis the registered tree\b/i);
  });

  it('gives all four verdicts a label of its own', () => {
    const labels = [
      'SAME_TREE_LIKELY',
      'DIFFERENT_TREE_SUSPECTED',
      'UNCERTAIN',
      'INSUFFICIENT_IMAGE',
    ].map(identityLabel);
    expect(new Set(labels).size).toBe(4);
    expect(labels).not.toContain('Not compared');
  });

  // UNCERTAIN is about the comparison; INSUFFICIENT_IMAGE is about the frame.
  // They ask different things of the member and must not read alike.
  it('separates a comparison that settled nothing from a photo that could not be used', () => {
    expect(identityLabel('UNCERTAIN')).not.toBe(identityLabel('INSUFFICIENT_IMAGE'));
    expect(identityLabel('INSUFFICIENT_IMAGE')).toMatch(/photo/i);
  });

  it('says so when no comparison was made', () => {
    expect(identityLabel('')).toBe('Not compared');
    expect(identityLabel(undefined)).toBe('Not compared');
    expect(identityLabel('something_else')).toBe('Not compared');
  });

  // The vocabulary changed wholesale. A row still carrying an old value must
  // not be shown a label belonging to the new one.
  it('reads a retired verdict as not compared rather than guessing', () => {
    for (const old of ['strong', 'possible', 'inconclusive', 'different']) {
      expect(identityLabel(old)).toBe('Not compared');
    }
  });
});

describe('identityShort', () => {
  it('fits each verdict into the words a pill has room for', () => {
    expect(identityShort('SAME_TREE_LIKELY')).toBe('consistent');
    expect(identityShort('DIFFERENT_TREE_SUSPECTED')).toBe('may differ');
    expect(identityShort('UNCERTAIN')).toBe('could not tell');
    expect(identityShort('INSUFFICIENT_IMAGE')).toBe('photo unusable');
    expect(identityShort('')).toBe('not compared');
  });

  // The stored values are SCREAMING_SNAKE and would shout a conclusion the
  // comparison has not reached.
  it('never shows the raw stored value', () => {
    for (const v of ['SAME_TREE_LIKELY', 'DIFFERENT_TREE_SUSPECTED', 'UNCERTAIN', 'INSUFFICIENT_IMAGE']) {
      expect(identityShort(v)).not.toBe(v);
      expect(identityShort(v)).not.toMatch(/[A-Z_]{4,}/);
    }
  });
});

describe('IDENTITY_CAVEAT', () => {
  // Travels with every verdict shown to a person, and says the two things that
  // make a photo comparison weak evidence rather than a finding.
  it('says a comparison is evidence and not proof', () => {
    expect(IDENTITY_CAVEAT).toMatch(/evidence, not proof/i);
    expect(IDENTITY_CAVEAT).toMatch(/growth/i);
    expect(IDENTITY_CAVEAT).toMatch(/two trees of one species can look alike/i);
  });
});

describe('identityHoldNote', () => {
  // There is no longer a tier that passes quietly. A reviewer approving an
  // uncertain comparison should know they are making the call the rule asks
  // for, not overriding one.
  it('says an uncertain comparison always reaches a person on a recovery', () => {
    const note = identityHoldNote('UNCERTAIN');
    expect(note).toMatch(/recovery/i);
    expect(note).toMatch(/approve/i);
    expect(note).toMatch(/nothing passes/i);
  });

  it('says an unusable photo is held whatever the settings say, and is fixable', () => {
    const note = identityHoldNote('INSUFFICIENT_IMAGE');
    expect(note).toMatch(/always held/i);
    expect(note).toMatch(/whatever the settings/i);
    expect(note).toMatch(/standing back|trunk/i);
  });

  it('says nothing about the verdicts that are not on that rule', () => {
    expect(identityHoldNote('SAME_TREE_LIKELY')).toBe('');
    expect(identityHoldNote('DIFFERENT_TREE_SUSPECTED')).toBe('');
    expect(identityHoldNote('')).toBe('');
    expect(identityHoldNote(undefined)).toBe('');
  });
});

describe('originLabel', () => {
  it('names each workflow for what the member did', () => {
    expect(originLabel('planted')).toBe('Planted by the member');
    expect(originLabel('existing')).toBe('Already standing');
  });

  // A row written before the origin attribute existed carries no value, and
  // the programme was planting-only until registration shipped. Reading it as
  // "already standing" would relabel every tree in the project.
  it('reads a tree with no origin as planted', () => {
    expect(originLabel('')).toBe('Planted by the member');
    expect(originLabel(undefined)).toBe('Planted by the member');
    expect(originLabel(null)).toBe('Planted by the member');
    expect(originLabel('nonsense')).toBe('Planted by the member');
  });

  it('fits both into a column as well', () => {
    expect(originShort('planted')).toBe('planted');
    expect(originShort('existing')).toBe('registered');
    expect(originShort('')).toBe('planted');
    expect(originShort(undefined)).toBe('planted');
  });
});

describe('maturityLabel', () => {
  it('names each stage', () => {
    expect(maturityLabel('sapling')).toBe('Sapling');
    expect(maturityLabel('young')).toBe('Young tree');
    expect(maturityLabel('mature')).toBe('Mature tree');
    expect(maturityLabel('old')).toBe('Old tree');
  });

  // The stage the photograph could not support, which is a real answer and
  // not a missing one.
  it('distinguishes an unclear age from no reading at all', () => {
    expect(maturityLabel('unknown')).toBe('Age unclear');
    expect(maturityLabel('')).toBe('—');
    expect(maturityLabel(undefined)).toBe('—');
    expect(maturityLabel('unknown')).not.toBe(maturityLabel(''));
  });

  // Nothing is paid on this figure, and no label here may read as a measured
  // age in years.
  it('never states an age', () => {
    for (const s of ['sapling', 'young', 'mature', 'old', 'unknown']) {
      expect(maturityLabel(s)).not.toMatch(/\d/);
    }
  });

  it('does not invent a stage it does not know', () => {
    expect(maturityLabel('ancient')).toBe('—');
  });
});

describe('growthLabel', () => {
  it('describes what the photographs showed about size', () => {
    expect(growthLabel('grown')).toBe('Looks bigger than the reference photo');
    expect(growthLabel('unchanged')).toBe('Looks about the same size');
    expect(growthLabel('unclear')).toBe('Size could not be compared');
  });

  // Pruning and leaf loss make a tree look smaller without it having shrunk.
  // A label reading as an accusation would turn honest pruning into a problem.
  it('explains a smaller tree rather than accusing anybody', () => {
    expect(growthLabel('smaller')).toMatch(/pruning|leaf loss/i);
    expect(growthLabel('smaller')).not.toMatch(/shrunk|cut down|removed/i);
  });

  // Every one is phrased as what the photograph looks like, because the
  // measured height is a different figure recorded elsewhere.
  it('phrases each as an appearance, not a measurement', () => {
    for (const g of ['grown', 'unchanged', 'smaller']) {
      expect(growthLabel(g)).toMatch(/looks/i);
      expect(growthLabel(g)).not.toMatch(/\d/);
    }
  });

  it('says nothing when the size was never compared', () => {
    expect(growthLabel('')).toBe('—');
    expect(growthLabel(undefined)).toBe('—');
    expect(growthLabel('sideways')).toBe('—');
  });
});

describe('explainIdentityEvidence', () => {
  it('reads a full note, including values that contain spaces', () => {
    expect(
      explainIdentityEvidence(
        'identity=SAME_TREE_LIKELY conf=0.90 present=true real=true health=healthy healthConf=0.80 ' +
          'growth=grown why=same fork in the trunk; matching wall behind cond=new leaves; dry soil ' +
          'concerns=lower branch not visible',
      ),
    ).toEqual([
      'A tree is visible in the frame',
      'Looks like a real photo',
      'Condition seen: Healthy',
      'Size: looks bigger than the reference photo',
      'Features compared: same fork in the trunk; matching wall behind',
      'Condition noted: new leaves; dry soil',
      'Concerns: lower branch not visible',
    ]);
  });

  // The growth half of lifecycle monitoring. Dropping it would lose the one
  // place a reviewer reads what the comparison said about size.
  it('reads the growth observation the server now writes', () => {
    expect(explainIdentityEvidence('growth=smaller')).toEqual([
      'Size: looks smaller — pruning or leaf loss can do this',
    ]);
    expect(explainIdentityEvidence('growth=unclear')).toEqual(['Size: size could not be compared']);
    expect(explainIdentityEvidence('growth=?')).toEqual([]);
  });

  // The condition vocabulary gained a sixth label, and a note mentioning it
  // must read as the living tree it describes.
  it('reads a leafless condition as the living tree it is', () => {
    expect(explainIdentityEvidence('health=leafless_dormant')).toEqual([
      'Condition seen: Leafless but alive — normal out of season',
    ]);
  });

  // The verdict and both confidences are rendered beside the list, so
  // repeating them here would read as extra, separate findings.
  it('leaves the verdict and the confidences out of the list', () => {
    const out = explainIdentityEvidence(
      'identity=DIFFERENT_TREE_SUSPECTED conf=0.95 healthConf=0.10 present=true',
    );
    expect(out).toEqual(['A tree is visible in the frame']);
  });

  it('copes with keys that are missing entirely', () => {
    expect(explainIdentityEvidence('identity=UNCERTAIN conf=0.55')).toEqual([]);
    expect(explainIdentityEvidence('present=false')).toEqual(['No tree visible in the frame']);
    expect(explainIdentityEvidence('real=false')).toEqual(['Not a real photo (screen, print or graphic)']);
  });

  it('reports what the model could not settle as unclear', () => {
    expect(explainIdentityEvidence('present=? real=? health=?')).toEqual([
      'Tree in frame: unclear',
      'Photo: unclear',
    ]);
  });

  it('skips empty values rather than writing an empty line', () => {
    expect(explainIdentityEvidence('why= cond= concerns=')).toEqual([]);
  });

  it('survives nothing at all and free text', () => {
    expect(explainIdentityEvidence('')).toEqual([]);
    expect(explainIdentityEvidence(undefined)).toEqual([]);
    expect(explainIdentityEvidence(null)).toEqual([]);
    expect(explainIdentityEvidence('the model said it looked fine')).toEqual([]);
  });

  it('ignores a key it has never heard of', () => {
    expect(explainIdentityEvidence('future=thing present=true')).toEqual(['A tree is visible in the frame']);
  });
});

describe('healthSourceNote', () => {
  it('reports a model’s own confidence as the model’s', () => {
    expect(healthSourceNote('ai', 0.82)).toBe('AI confidence 82%');
  });

  it('credits a reviewer rather than quoting a confidence', () => {
    expect(healthSourceNote('admin', 1)).toBe('set by a reviewer');
  });

  // A member's report is stored with a zero confidence because no model made
  // it. "Confidence 0%" would present an honest report about their own tree as
  // a worthless machine guess.
  it('never prints a confidence for a member’s own report', () => {
    expect(healthSourceNote('user', 0)).toBe('reported by the member');
    expect(healthSourceNote('user', 0)).not.toMatch(/0%|confidence/i);
  });

  it('says nothing when nothing is on record', () => {
    expect(healthSourceNote('', 0)).toBe('');
    expect(healthSourceNote(undefined, undefined)).toBe('');
    expect(healthSourceNote('mystery', 0.5)).toBe('');
  });
});

describe('evidenceNotes', () => {
  it('splits the model’s notes back into separate observations', () => {
    expect(evidenceNotes('new leaves on the upper stem; soil looks dry; no visible damage')).toEqual([
      'new leaves on the upper stem',
      'soil looks dry',
      'no visible damage',
    ]);
  });

  it('reads a single note as one line', () => {
    expect(evidenceNotes('foliage is full and green')).toEqual(['foliage is full and green']);
  });

  it('drops empty fragments rather than writing a blank line', () => {
    expect(evidenceNotes('one;; two;')).toEqual(['one', 'two']);
  });

  it('returns nothing when the model wrote nothing', () => {
    expect(evidenceNotes('')).toEqual([]);
    expect(evidenceNotes(undefined)).toEqual([]);
    expect(evidenceNotes(null)).toEqual([]);
    expect(evidenceNotes('   ')).toEqual([]);
  });
});

describe('checkInKindLabel', () => {
  it('names each kind of check-in', () => {
    expect(checkInKindLabel('on_time')).toBe('On time');
    expect(checkInKindLabel('late')).toBe('Late');
    expect(checkInKindLabel('recovery')).toBe('Recovery');
  });

  it('shows a dash for an older row that has no kind', () => {
    expect(checkInKindLabel('')).toBe('—');
    expect(checkInKindLabel(undefined)).toBe('—');
    expect(checkInKindLabel('weekly')).toBe('—');
  });
});

describe('periodKeyLabel', () => {
  it('writes a period key out in full', () => {
    expect(periodKeyLabel('2026-02')).toBe('February 2026');
    expect(periodKeyLabel('2026-01')).toBe('January 2026');
    expect(periodKeyLabel('2025-12')).toBe('December 2025');
  });

  // Shown as stored rather than hidden: a malformed key is a data fault, and
  // whoever can fix it needs to be able to see it.
  it('shows a malformed key exactly as it was stored', () => {
    expect(periodKeyLabel('2026-13')).toBe('2026-13');
    expect(periodKeyLabel('2026-00')).toBe('2026-00');
    expect(periodKeyLabel('2026-2')).toBe('2026-2');
    expect(periodKeyLabel('February')).toBe('February');
    expect(periodKeyLabel('2026-02-14')).toBe('2026-02-14');
  });

  it('shows a dash when there is no key', () => {
    expect(periodKeyLabel('')).toBe('—');
    expect(periodKeyLabel(undefined)).toBe('—');
    expect(periodKeyLabel(null)).toBe('—');
  });
});

describe('overdueLabel', () => {
  it('agrees with the number of open periods', () => {
    expect(overdueLabel(1)).toBe('1 month overdue');
    expect(overdueLabel(2)).toBe('2 months overdue');
    expect(overdueLabel(11)).toBe('11 months overdue');
  });

  it('says a tree with nothing open is up to date', () => {
    expect(overdueLabel(0)).toBe('Up to date');
  });

  it('never reports a negative or missing count as overdue', () => {
    expect(overdueLabel(-3)).toBe('Up to date');
    expect(overdueLabel(undefined)).toBe('Up to date');
    expect(overdueLabel(Number.NaN)).toBe('Up to date');
  });
});

describe('refTypeLabel', () => {
  it('names what an AI check was about', () => {
    // Both registration workflows log under tree_plant, so this cannot say
    // "planting": half the rows under it are trees that were already standing.
    expect(refTypeLabel('tree_plant')).toBe('Joining the programme');
    expect(refTypeLabel('tree_verify')).toBe('Check-in');
    expect(refTypeLabel('tree_identity')).toBe('Photo comparison');
  });

  it('falls back to the code made readable', () => {
    expect(refTypeLabel('feedback_media')).toBe('Feedback media');
    expect(refTypeLabel('')).toBe('—');
    expect(refTypeLabel(undefined)).toBe('—');
  });
});

describe('actionLabel', () => {
  it('spells out what each tracking decision did', () => {
    expect(actionLabel('tree.close')).toBe('Confirmed a tree has died');
    expect(actionLabel('tree.reopen')).toBe('Put a closed tree back in tracking');
    expect(actionLabel('tree.health')).toBe('Corrected a tree’s recorded condition');
    expect(actionLabel('trees.sweep')).toBe('Ran the missed-window sweep');
  });

  // A reader of the log must not be able to conclude that forgiving a missed
  // month compensated anybody, because it pays nothing.
  it('says that forgiving paid nothing', () => {
    expect(actionLabel('tree.forgive')).toBe('Cleared overdue check-ins (paid nothing)');
  });

  it('falls back to the code made readable', () => {
    expect(actionLabel('config.set')).toBe('Config set');
    expect(actionLabel('review.approve')).toBe('Review approve');
    expect(actionLabel('')).toBe('—');
    expect(actionLabel(undefined)).toBe('—');
  });
});

describe('formatMass', () => {
  it('picks the unit that reads best', () => {
    expect(formatMass(0)).toBe('0 g');
    expect(formatMass(820)).toBe('820 g');
    expect(formatMass(999.4)).toBe('999 g');
    expect(formatMass(1000)).toBe('1 kg');
    expect(formatMass(4500)).toBe('4.5 kg');
    expect(formatMass(37000)).toBe('37 kg');
    expect(formatMass(999000)).toBe('999 kg');
    expect(formatMass(1_200_000)).toBe('1.2 t');
    expect(formatMass(25_000_000)).toBe('25 t');
  });

  it('drops a pointless .0', () => {
    expect(formatMass(2000)).toBe('2 kg');
    expect(formatMass(3_000_000)).toBe('3 t');
  });

  it('shows a dash for anything that is not a real amount', () => {
    expect(formatMass(undefined)).toBe('—');
    expect(formatMass(null)).toBe('—');
    expect(formatMass(Number.NaN)).toBe('—');
    expect(formatMass(-5)).toBe('—');
  });
});

describe('plural', () => {
  it('agrees with the count', () => {
    expect(plural(1, 'tree')).toBe('1 tree');
    expect(plural(0, 'tree')).toBe('0 trees');
    expect(plural(2, 'check-in')).toBe('2 check-ins');
    expect(plural(3, 'person', 'people')).toBe('3 people');
  });
});

describe('biggest', () => {
  it('names the largest group and its share', () => {
    expect(biggest({ electricity: 36, cooking: 10, transport: 34, air: 76 })).toBe('Flying · 49%');
  });

  it('copes with ties, unknown groups and nothing at all', () => {
    expect(biggest({ electricity: 50, cooking: 50 })).toMatch(/50%/);
    expect(biggest({ mystery: 10 })).toBe('mystery · 100%');
    expect(biggest({ electricity: 0, air: 0 })).toBe('—');
    expect(biggest({})).toBe('—');
  });
});
