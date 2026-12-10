import test from 'node:test';
import assert from 'node:assert/strict';

import { Rejected } from './context.js';
import {
  ACTIVE_STATUSES,
  MAX_ACTIVE,
  STATUSES,
  TRANSITIONS,
  readPaging,
  transition,
  validateReply,
  validateRequest,
  view,
} from './planting.js';

/**
 * The rules of a planting request, with no database in the way.
 *
 * Two sides of one conversation write to the same row — the member asking, the
 * NGO answering — so the thing worth protecting is that neither can move the
 * request somewhere the other does not expect. The state machine is the whole
 * agreement, and these tests are what stop it being widened by accident.
 */

const NOW = new Date('2026-06-01T10:00:00Z');
const day = (n) => new Date(NOW.getTime() + n * 24 * 3600 * 1000).toISOString();

// ---------------------------------------------------------------------------
// A member's request
// ---------------------------------------------------------------------------

test('a map pin alone is enough to ask', () => {
  const { value, error } = validateRequest({ lat: 19.19, lng: 72.84 }, NOW);
  assert.equal(error, undefined);
  assert.equal(value.lat, 19.19);
  assert.equal(value.lng, 72.84);
});

test('a typed address alone is enough to ask', () => {
  const { value, error } = validateRequest({ addressLabel: 'Malad West, Mumbai' }, NOW);
  assert.equal(error, undefined);
  assert.equal(value.addressLabel, 'Malad West, Mumbai');
  assert.equal(value.lat, null);
});

test('neither a pin nor an address is refused, because nobody could find them', () => {
  const { error } = validateRequest({ note: 'I have space in my garden' }, NOW);
  assert.equal(error.code, 'location_required');
});

test('a numeric string pin is accepted, since that is what a form sends', () => {
  const { value, error } = validateRequest({ lat: '19.19', lng: '72.84' }, NOW);
  assert.equal(error, undefined);
  assert.equal(value.lat, 19.19);
});

test('half a pin is refused rather than read as zero', () => {
  // Treating the missing half as 0 would place the site in the Gulf of Guinea
  // and send somebody to the wrong continent.
  assert.equal(validateRequest({ lat: 19.19 }, NOW).error.code, 'invalid_location');
  assert.equal(validateRequest({ lng: 72.84 }, NOW).error.code, 'invalid_location');
  assert.equal(validateRequest({ lat: 19.19, lng: 'abc' }, NOW).error.code, 'invalid_location');
});

test('a pin outside the world is refused', () => {
  assert.equal(validateRequest({ lat: 91, lng: 0 }, NOW).error.code, 'invalid_location');
  assert.equal(validateRequest({ lat: 0, lng: 181 }, NOW).error.code, 'invalid_location');
});

test('a preferred window is optional', () => {
  const { value, error } = validateRequest({ addressLabel: 'Malad West' }, NOW);
  assert.equal(error, undefined);
  assert.equal(value.preferredFrom, null);
  assert.equal(value.preferredTo, null);
});

test('a window that ends before it starts is refused', () => {
  const { error } = validateRequest(
    { addressLabel: 'Malad West', preferredFrom: day(10), preferredTo: day(3) },
    NOW,
  );
  assert.equal(error.code, 'invalid_dates');
});

test('a window already past is refused, with a day of slack', () => {
  // A request made late on the last day of the window is not stale.
  assert.equal(
    validateRequest({ addressLabel: 'Malad West', preferredTo: day(-0.5) }, NOW).error,
    undefined,
  );
  assert.equal(
    validateRequest({ addressLabel: 'Malad West', preferredTo: day(-5) }, NOW).error.code,
    'invalid_dates',
  );
});

test('a window longer than six months is refused', () => {
  const { error } = validateRequest(
    { addressLabel: 'Malad West', preferredFrom: day(1), preferredTo: day(200) },
    NOW,
  );
  assert.equal(error.code, 'invalid_dates');
});

test('an unparseable date is refused rather than silently dropped', () => {
  const { error } = validateRequest({ addressLabel: 'Malad West', preferredFrom: 'soon' }, NOW);
  assert.equal(error.code, 'invalid_dates');
});

// ---------------------------------------------------------------------------
// The NGO's reply
// ---------------------------------------------------------------------------

const goodReply = {
  siteAddress: 'Pawan Baug Road open plot, Malad West',
  meetingAt: day(7),
  meetingPoint: 'Main gate of the park',
};

test('a complete reply passes', () => {
  const { value, error } = validateReply(goodReply, NOW);
  assert.equal(error, undefined);
  assert.equal(value.siteAddress, goodReply.siteAddress);
  assert.equal(value.meetingPoint, 'Main gate of the park');
  assert.equal(value.siteLat, null, 'a site pin is optional');
});

test('a site address is required, because a pin alone is not directions', () => {
  const { error } = validateReply({ ...goodReply, siteAddress: '' }, NOW);
  assert.equal(error.code, 'site_required');
});

test('a meeting point is required, because an address is not a place to stand', () => {
  const { error } = validateReply({ ...goodReply, meetingPoint: '' }, NOW);
  assert.equal(error.code, 'meeting_point_required');
});

test('a meeting time is required and has to be in the future', () => {
  assert.equal(validateReply({ ...goodReply, meetingAt: '' }, NOW).error.code, 'invalid_time');
  // Otherwise a mistyped year tells a member to turn up yesterday.
  assert.equal(validateReply({ ...goodReply, meetingAt: day(-1) }, NOW).error.code, 'invalid_time');
});

test('a meeting more than a year out is refused', () => {
  const { error } = validateReply({ ...goodReply, meetingAt: day(400) }, NOW);
  assert.equal(error.code, 'invalid_time');
});

test('a site pin is carried through when given, and refused when half given', () => {
  const ok = validateReply({ ...goodReply, siteLat: 19.2, siteLng: 72.85 }, NOW);
  assert.equal(ok.value.siteLat, 19.2);
  assert.equal(validateReply({ ...goodReply, siteLat: 19.2 }, NOW).error.code, 'invalid_location');
});

// ---------------------------------------------------------------------------
// The state machine, which is the whole agreement between the two sides
// ---------------------------------------------------------------------------

test('every transition lands on a real status', () => {
  for (const [action, rule] of Object.entries(TRANSITIONS)) {
    assert.ok(STATUSES.includes(rule.to), `${action} -> ${rule.to} is not a status`);
    for (const from of rule.from) {
      assert.ok(STATUSES.includes(from), `${action} from ${from} is not a status`);
    }
  }
});

test('the happy path runs open -> scheduled -> confirmed -> completed', () => {
  assert.equal(transition('open', 'reply'), 'scheduled');
  assert.equal(transition('scheduled', 'accept'), 'confirmed');
  assert.equal(transition('confirmed', 'complete'), 'completed');
});

test('a declined slot can be answered with another one', () => {
  assert.equal(transition('scheduled', 'decline'), 'declined');
  assert.equal(transition('declined', 'reply'), 'scheduled');
});

test('a member can withdraw while nothing is confirmed', () => {
  for (const from of ['open', 'scheduled', 'declined']) {
    assert.equal(transition(from, 'cancel'), 'cancelled');
  }
});

test('a confirmed planting cannot be cancelled in the app', () => {
  // The NGO is expecting them at a place and a time, so calling off is a
  // conversation rather than a button.
  assert.throws(() => transition('confirmed', 'cancel'), (e) => e instanceof Rejected && e.code === 'invalid_state');
});

test('a finished request is immovable', () => {
  for (const status of ['completed', 'cancelled']) {
    for (const action of Object.keys(TRANSITIONS)) {
      assert.throws(
        () => transition(status, action),
        (e) => e instanceof Rejected,
        `${action} should not be possible on a ${status} request`,
      );
    }
  }
});

test('nothing can be completed before it is confirmed', () => {
  for (const status of ['open', 'scheduled', 'declined']) {
    assert.throws(() => transition(status, 'complete'), (e) => e instanceof Rejected);
  }
});

test('an unknown action is refused rather than treated as a no-op', () => {
  assert.throws(() => transition('open', 'approve'), (e) => e.code === 'bad_request');
});

test('the active statuses are exactly the ones still in play', () => {
  // The cap is counted from this list, so a status leaking into it would let a
  // member be blocked by requests that are already over.
  assert.deepEqual(ACTIVE_STATUSES, ['open', 'scheduled', 'confirmed', 'declined']);
  assert.ok(!ACTIVE_STATUSES.includes('completed'));
  assert.ok(!ACTIVE_STATUSES.includes('cancelled'));
  assert.equal(MAX_ACTIVE, 3);
});

// ---------------------------------------------------------------------------
// What leaves the server
// ---------------------------------------------------------------------------

test('the view is an allow-list, so a new column stays private by default', () => {
  const out = view({
    $id: 'r1',
    userId: 'u1',
    repliedBy: 'ngo1',
    status: 'scheduled',
    siteAddress: 'A plot',
    somethingAddedLater: 'secret',
  });

  assert.equal(out.id, 'r1');
  assert.equal(out.status, 'scheduled');
  assert.equal(out.siteAddress, 'A plot');
  // Neither side of the conversation needs the other's account id.
  assert.equal('userId' in out, false);
  assert.equal('repliedBy' in out, false);
  assert.equal('somethingAddedLater' in out, false);
});

test('absent fields are omitted rather than sent as null', () => {
  const out = view({ $id: 'r1', status: 'open' });
  assert.equal('siteAddress' in out, false);
});

// ---------------------------------------------------------------------------
// The NGO inbox paging
// ---------------------------------------------------------------------------

test('paging defaults are sane and the limit is bounded', () => {
  assert.equal(readPaging({}).limit, 25);
  assert.equal(readPaging({ limit: 500 }).limit, 50);
  assert.equal(readPaging({ limit: 0 }).limit, 1);
  assert.equal(readPaging({ limit: -5 }).limit, 1);
});

test('a status filter has to be a real status', () => {
  assert.equal(readPaging({ status: 'open' }).status, 'open');
  assert.throws(() => readPaging({ status: 'pending' }), (e) => e.code === 'bad_request');
});
