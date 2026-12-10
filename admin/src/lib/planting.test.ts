import { describe, expect, it } from 'vitest';

import { ApiError } from './api';
import { formatDate } from './format';
import {
  EMPTY_REPLY,
  PAGE_LIMIT,
  PLANTING_STATUSES,
  STATUS_FILTERS,
  answerLabel,
  checkReplyForm,
  formFromRequest,
  fromLocalInput,
  isPlantingStatus,
  memberPlace,
  mergeRequests,
  nextStep,
  pinText,
  preferredWindow,
  problemOf,
  requestsBody,
  statusLabel,
  statusTone,
  stepClass,
  toLocalInput,
} from './planting';
import type { PlantingRequest, PlantingStatus } from './types';

const now = new Date('2026-11-27T10:00:00.000Z');

const request = (over: Partial<PlantingRequest> = {}): PlantingRequest => ({
  id: 'req-1',
  status: 'open',
  userName: 'Asha',
  addressLabel: 'Jayanagar 4th Block, Bengaluru',
  note: 'Any evening is fine.',
  createdAt: '2026-11-25T06:00:00.000Z',
  ...over,
});

describe('statuses', () => {
  it('knows exactly the six the server accepts', () => {
    expect([...PLANTING_STATUSES]).toEqual([
      'open',
      'scheduled',
      'confirmed',
      'declined',
      'completed',
      'cancelled',
    ]);
  });

  it('recognises its own statuses and nothing else', () => {
    for (const s of PLANTING_STATUSES) expect(isPlantingStatus(s)).toBe(true);
    expect(isPlantingStatus('')).toBe(false);
    expect(isPlantingStatus('Open')).toBe(false);
    expect(isPlantingStatus('planted')).toBe(false);
    expect(isPlantingStatus(undefined)).toBe(false);
  });

  it('says who each status is waiting on', () => {
    expect(statusLabel('open')).toMatch(/waiting for a reply/i);
    expect(statusLabel('scheduled')).toMatch(/member/i);
    expect(statusLabel('confirmed')).toMatch(/confirmed/i);
    expect(statusLabel('declined')).toMatch(/another slot/i);
    expect(statusLabel('completed')).toMatch(/done/i);
    expect(statusLabel('cancelled')).toMatch(/withdrew|withdrawn/i);
  });

  it('shows a status it does not know rather than hiding the row', () => {
    expect(statusLabel('postponed_again')).toBe('Postponed again');
    expect(statusLabel('')).toBe('—');
  });

  it('colours the two statuses waiting on the NGO the same', () => {
    expect(statusTone('open')).toBe('warn');
    expect(statusTone('declined')).toBe('warn');
  });

  it('does not ask for attention while the member is deciding', () => {
    expect(statusTone('scheduled')).toBe('info');
  });

  it('is green once the member has agreed and once it is done', () => {
    expect(statusTone('confirmed')).toBe('good');
    expect(statusTone('completed')).toBe('good');
  });

  it('leaves a withdrawn or unknown request grey', () => {
    expect(statusTone('cancelled')).toBe('neutral');
    expect(statusTone('something_new')).toBe('neutral');
    expect(statusTone(null)).toBe('neutral');
  });
});

describe('STATUS_FILTERS', () => {
  it('offers every status once, and everything last', () => {
    expect(STATUS_FILTERS.map((f) => f.value)).toEqual([...PLANTING_STATUSES, '']);
  });

  it('labels each one in the words the rest of the page uses', () => {
    for (const f of STATUS_FILTERS) {
      expect(f.label).toBe(f.value === '' ? 'Everything' : statusLabel(f.value));
    }
  });
});

describe('requestsBody', () => {
  it('asks for the server default page size', () => {
    expect(requestsBody('open')).toEqual({ limit: PAGE_LIMIT, status: 'open' });
    expect(PAGE_LIMIT).toBeLessThanOrEqual(50);
  });

  it('sends no status for "everything", which the server reads as no filter', () => {
    expect(requestsBody('')).toEqual({ limit: PAGE_LIMIT });
  });

  it('drops a status the server would refuse as bad_request', () => {
    expect(requestsBody('nonsense')).toEqual({ limit: PAGE_LIMIT });
    expect(requestsBody(undefined)).toEqual({ limit: PAGE_LIMIT });
  });

  it('carries a cursor only when there is one', () => {
    expect(requestsBody('open', 'req-9')).toEqual({ limit: PAGE_LIMIT, status: 'open', cursor: 'req-9' });
    expect(requestsBody('open', null)).toEqual({ limit: PAGE_LIMIT, status: 'open' });
    expect(requestsBody('open', '')).toEqual({ limit: PAGE_LIMIT, status: 'open' });
  });
});

describe('mergeRequests', () => {
  it('keeps the pages in the order the server sent them', () => {
    const merged = mergeRequests(
      [request({ id: 'a' }), request({ id: 'b' })],
      [request({ id: 'c' })],
    );
    expect(merged.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('shows a row once when paging reads it twice', () => {
    const merged = mergeRequests(
      [request({ id: 'a' }), request({ id: 'b' })],
      [request({ id: 'b', status: 'scheduled' }), request({ id: 'c' })],
    );
    expect(merged.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the newest copy of a row read twice', () => {
    const merged = mergeRequests([request({ id: 'a', status: 'open' })], [request({ id: 'a', status: 'scheduled' })]);
    expect(merged[0].status).toBe('scheduled');
  });

  it('copes with nothing loaded yet', () => {
    expect(mergeRequests(null, undefined)).toEqual([]);
    expect(mergeRequests([], [])).toEqual([]);
  });
});

describe('nextStep', () => {
  it('offers a reply exactly where the server allows one', () => {
    const replies = PLANTING_STATUSES.filter((s) => nextStep(s).action === 'reply');
    expect(replies).toEqual(['open', 'scheduled', 'declined']);
  });

  it('offers completion only from confirmed', () => {
    const completes = PLANTING_STATUSES.filter((s) => nextStep(s).action === 'complete');
    expect(completes).toEqual(['confirmed']);
  });

  it('spells out that a declined slot needs another one proposed', () => {
    const step = nextStep('declined');
    expect(step.label).toMatch(/propose another slot/i);
    expect(step.hint).toMatch(/next step/i);
    expect(step.tone).toBe('warn');
  });

  it('asks for a reply on an untouched request', () => {
    expect(nextStep('open').label).toMatch(/reply/i);
    expect(nextStep('open').hint).toMatch(/nobody has answered/i);
  });

  it('says to wait while the member decides', () => {
    expect(nextStep('scheduled').hint).toMatch(/has not answered/i);
    expect(nextStep('scheduled').tone).toBe('info');
  });

  it('invites the member to register the tree once the planting is done', () => {
    expect(nextStep('completed').hint).toMatch(/register the planted tree/i);
  });

  it('never suggests the arrangement itself pays the member', () => {
    for (const s of PLANTING_STATUSES) {
      const step = nextStep(s);
      // Credits are mentioned in one place only, and only as what registering
      // the tree earns afterwards.
      if (/credit/i.test(step.hint)) expect(step.hint).toMatch(/register the planted tree/i);
      expect(step.label).not.toMatch(/credit/i);
    }
  });

  it('gives a finished or withdrawn request no button', () => {
    for (const s of ['completed', 'cancelled'] as const) {
      expect(nextStep(s).action).toBe('none');
      expect(nextStep(s).label).toBe('');
    }
    expect(nextStep('cancelled').hint).toMatch(/withdrew/i);
  });

  it('offers nothing for a status it does not know', () => {
    const step = nextStep('postponed');
    expect(step).toEqual({ action: 'none', label: '', hint: '', tone: 'neutral' });
  });

  it('gives every action a button to press', () => {
    for (const s of PLANTING_STATUSES) {
      const step = nextStep(s);
      expect(step.label.length > 0).toBe(step.action !== 'none');
    }
  });
});

describe('stepClass', () => {
  it('colours a line that is asking for something, greys one that is not', () => {
    expect(stepClass(nextStep('declined'))).toBe('small warn-text');
    expect(stepClass(nextStep('cancelled'))).toBe('small muted');
    // Green and blue have no text class of their own, so they read as ordinary
    // grey rather than as untinted body copy.
    expect(stepClass(nextStep('confirmed'))).toBe('small muted');
    expect(stepClass(nextStep('scheduled'))).toBe('small muted');
  });
});

describe('answerLabel', () => {
  it('reads the member\u2019s answer as a person would say it', () => {
    expect(answerLabel('accepted')).toBe('Will be there');
    expect(answerLabel('declined')).toBe('Cannot make that slot');
  });

  it('says nothing when a fresh reply cleared the old answer', () => {
    expect(answerLabel('')).toBe('');
    expect(answerLabel(undefined)).toBe('');
  });

  it('shows an answer it does not know', () => {
    expect(answerLabel('maybe_later')).toBe('Maybe later');
  });
});

describe('preferredWindow', () => {
  const from = '2026-12-01T09:00:00.000Z';
  const to = '2026-12-14T09:00:00.000Z';

  it('reads both ends as a range', () => {
    expect(preferredWindow(from, to, now)).toBe(`${formatDate(from, now)} to ${formatDate(to, now)}`);
  });

  it('reads one end as an open window', () => {
    expect(preferredWindow(from, undefined, now)).toBe(`From ${formatDate(from, now)}`);
    expect(preferredWindow(undefined, to, now)).toBe(`By ${formatDate(to, now)}`);
  });

  it('treats no preference as an answer, not as missing data', () => {
    expect(preferredWindow(undefined, undefined, now)).toBe('No preference given');
    expect(preferredWindow('', '', now)).toBe('No preference given');
  });
});

describe('memberPlace', () => {
  it('leads with the address a person can read out', () => {
    expect(memberPlace(request({ lat: 12.97, lng: 77.59 }))).toBe('Jayanagar 4th Block, Bengaluru');
  });

  it('names the pin when that is all there is', () => {
    expect(memberPlace({ addressLabel: '', lat: 12.97, lng: 77.59 })).toBe('Shared a map pin');
    expect(memberPlace({ lat: 12.97, lng: 77.59 })).toBe('Shared a map pin');
  });

  it('does not call half a pin a location', () => {
    expect(memberPlace({ lat: 12.97 })).toBe('No place given');
    expect(memberPlace({})).toBe('No place given');
  });
});

describe('pinText', () => {
  it('prints a pin to about a metre, short enough to read out', () => {
    expect(pinText(12.971598765, 77.594562222)).toBe('12.97160, 77.59456');
    expect(pinText(12, 77)).toBe('12.00000, 77.00000');
  });

  it('prints nothing for half a pin or none at all', () => {
    expect(pinText(12.97, undefined)).toBe('');
    expect(pinText(undefined, 77.59)).toBe('');
    expect(pinText(undefined, undefined)).toBe('');
    expect(pinText(Number.NaN, 77.59)).toBe('');
  });
});

describe('local time conversion', () => {
  it('round-trips through a datetime-local value', () => {
    const iso = '2026-12-05T04:30:00.000Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });

  it('treats empty and unreadable values as no time', () => {
    expect(toLocalInput(undefined)).toBe('');
    expect(toLocalInput('nope')).toBe('');
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('not a date')).toBeNull();
    expect(fromLocalInput(undefined)).toBeNull();
  });
});

describe('checkReplyForm', () => {
  const good = {
    ...EMPTY_REPLY,
    siteAddress: 'Cubbon Park, near the bandstand',
    meetingAt: toLocalInput('2026-12-01T09:00:00.000Z'),
    meetingPoint: 'Main gate',
    replyNotes: ' Bring water ',
  };

  const problem = (patch: Partial<typeof good>) => {
    const checked = checkReplyForm({ ...good, ...patch }, now);
    return 'error' in checked ? checked.error : '';
  };

  it('builds what the server expects, trimmed', () => {
    const checked = checkReplyForm(good, now);
    expect(checked).toEqual({
      payload: {
        siteAddress: 'Cubbon Park, near the bandstand',
        meetingAt: '2026-12-01T09:00:00.000Z',
        meetingPoint: 'Main gate',
        replyNotes: 'Bring water',
      },
    });
  });

  it('leaves the pin out entirely when none was given', () => {
    const checked = checkReplyForm(good, now);
    expect('payload' in checked && 'siteLat' in checked.payload).toBe(false);
  });

  it('sends a complete pin as numbers', () => {
    const checked = checkReplyForm({ ...good, siteLat: ' 12.9716 ', siteLng: '77.5946' }, now);
    expect('payload' in checked && checked.payload.siteLat).toBe(12.9716);
    expect('payload' in checked && checked.payload.siteLng).toBe(77.5946);
  });

  it('refuses half a pin rather than letting the server guess', () => {
    expect(problem({ siteLat: '12.9716' })).toMatch(/both numbers/i);
    expect(problem({ siteLng: '77.5946' })).toMatch(/both numbers/i);
  });

  it('refuses a pin that is not two numbers', () => {
    expect(problem({ siteLat: 'near the gate', siteLng: '77.5946' })).toMatch(/two numbers/i);
  });

  it('refuses a pin outside the world', () => {
    expect(problem({ siteLat: '91', siteLng: '77.5946' })).toMatch(/outside the world/i);
    expect(problem({ siteLat: '12.97', siteLng: '181' })).toMatch(/outside the world/i);
  });

  it('accepts the edges of the world', () => {
    const checked = checkReplyForm({ ...good, siteLat: '-90', siteLng: '180' }, now);
    expect('payload' in checked).toBe(true);
  });

  it('says what is wrong, one thing at a time', () => {
    expect(problem({ siteAddress: '  ' })).toMatch(/planting site/i);
    expect(problem({ siteAddress: 'ab' })).toMatch(/planting site/i);
    expect(problem({ meetingAt: '' })).toMatch(/date and time/i);
    expect(problem({ meetingPoint: '' })).toMatch(/where to meet/i);
  });

  it('refuses a meeting time in the past, as the server does', () => {
    expect(problem({ meetingAt: toLocalInput('2026-11-20T09:00:00.000Z') })).toMatch(/future/i);
    expect(problem({ meetingAt: toLocalInput(now.toISOString()) })).toMatch(/future/i);
  });

  it('refuses a meeting time more than a year away, as the server does', () => {
    expect(problem({ meetingAt: toLocalInput('2028-01-01T09:00:00.000Z') })).toMatch(/more than a year/i);
  });

  it('reports the missing address before the malformed pin', () => {
    // The field order is the reading order, so nobody is sent to fix the
    // second problem on a form that will fail on the first.
    expect(problem({ siteAddress: '', siteLat: '12.97' })).toMatch(/planting site/i);
  });

  it('cuts text to the lengths the server stores', () => {
    const long = 'x'.repeat(400);
    const checked = checkReplyForm({ ...good, siteAddress: long, meetingPoint: long, replyNotes: 'y'.repeat(600) }, now);
    expect('payload' in checked && checked.payload.siteAddress.length).toBe(256);
    expect('payload' in checked && checked.payload.meetingPoint.length).toBe(256);
    expect('payload' in checked && checked.payload.replyNotes.length).toBe(500);
  });
});

describe('formFromRequest', () => {
  it('starts a new slot from what was sent, minus the time', () => {
    const form = formFromRequest({
      siteAddress: 'Cubbon Park',
      meetingPoint: 'Main gate',
      replyNotes: 'Bring water',
      siteLat: 12.9716,
      siteLng: 77.5946,
    });
    expect(form).toEqual({
      siteAddress: 'Cubbon Park',
      meetingAt: '',
      meetingPoint: 'Main gate',
      siteLat: '12.9716',
      siteLng: '77.5946',
      replyNotes: 'Bring water',
    });
  });

  it('carries no pin when the request has none', () => {
    expect(formFromRequest({ siteAddress: 'Cubbon Park' })).toEqual({
      ...EMPTY_REPLY,
      siteAddress: 'Cubbon Park',
    });
  });

  it('copes with a request nobody has replied to', () => {
    expect(formFromRequest({})).toEqual(EMPTY_REPLY);
  });
});

describe('problemOf', () => {
  it('turns each refusal into something to do about it', () => {
    const text = (code: string) => problemOf(new ApiError(code, 'server wording'));
    expect(text('site_required')).toMatch(/planting site/i);
    expect(text('meeting_point_required')).toMatch(/where to meet/i);
    expect(text('invalid_time')).toMatch(/future/i);
    expect(text('invalid_location')).toMatch(/both numbers/i);
    expect(text('invalid_state')).toMatch(/reload/i);
    expect(text('not_found')).toMatch(/no longer exists/i);
    expect(text('forbidden')).toMatch(/ngo access/i);
  });

  it('repeats what the server said about anything else', () => {
    expect(problemOf(new ApiError('server_error', 'Something gave way.'))).toBe('Something gave way.');
  });

  it('falls back to the panel\u2019s usual wording for anything not thrown by the API', () => {
    expect(problemOf(new Error('Failed to fetch'))).toMatch(/no connection/i);
    expect(problemOf('nope')).toBe('Something went wrong.');
  });
});

describe('the console never promises credits', () => {
  it('keeps credits out of every status and filter label', () => {
    const strings = [
      ...PLANTING_STATUSES.map((s) => statusLabel(s)),
      ...STATUS_FILTERS.map((f) => f.label),
      ...(['accepted', 'declined'] as const).map((a) => answerLabel(a)),
    ];
    for (const s of strings) expect(s).not.toMatch(/credit/i);
  });

  it('describes a completed request as an arrangement, not a payment', () => {
    const statuses: PlantingStatus[] = ['completed'];
    for (const s of statuses) expect(statusLabel(s)).not.toMatch(/earn|paid|credit/i);
  });
});
