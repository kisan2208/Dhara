import test from 'node:test';
import assert from 'node:assert/strict';

import { PLANTING_ROUTES, cancel, mine, request, respond } from './planting.js';
import { NGO_ROUTES, complete, reply, requests, whoami } from './ngo.js';
import { canUseNgoArea, isNgoPath, requireNgo } from '../lib/ngo.js';
import { fakeDb } from '../lib/fake_appwrite.js';

/**
 * Planting requests end to end: a member asks, the NGO answers, the member
 * confirms.
 *
 * Two accounts write to one row, which is the whole risk. So the tests here
 * are mostly about what each side *cannot* do: a member cannot write the
 * NGO's half or read somebody else's request, and an NGO account cannot reach
 * anything where credits move.
 *
 * Nothing in this feature pays anything, and a test below holds that line —
 * it would be an easy thing to "improve" later, and it would mean paying for a
 * conversation rather than a tree.
 */

const MEMBER = { $id: 'u1', name: 'Asha', email: 'asha@example.com', labels: [] };
const OTHER = { $id: 'u2', name: 'Ben', email: 'ben@example.com', labels: [] };
const NGO = { $id: 'n1', name: 'Vriksha', email: 'ngo@example.com', labels: ['ngo'] };
const ADMIN = { $id: 'a1', name: 'Root', email: 'root@example.com', labels: ['admin'] };

const NOW = Date.now();
const day = (n) => new Date(NOW + n * 24 * 3600 * 1000).toISOString();

const ASK = { addressLabel: 'Malad West, Mumbai', note: 'Space for three saplings' };
const ANSWER = {
  siteAddress: 'Open plot, Pawan Baug Road',
  meetingAt: day(7),
  meetingPoint: 'Main gate of the park',
};

const db = () => fakeDb({ planting_requests: [] });
const row = (d, id) => d.rows('planting_requests').find((r) => r.$id === id);
const notes = (d) => d.rows('notifications');

async function ask(d, user = MEMBER, body = ASK) {
  const { request: r } = await request({ databases: d, user, body, log: () => {} });
  return r;
}

// ---------------------------------------------------------------------------
// Who may reach the NGO area
// ---------------------------------------------------------------------------

test('every NGO handler is mounted under /ngo/, which is where the gate is', () => {
  // The handlers do not re-check the label, so one mounted elsewhere would be
  // open to any signed-in member.
  for (const path of Object.keys(NGO_ROUTES)) {
    assert.ok(isNgoPath(path), `${path} is outside the gated prefix`);
  }
});

test('member planting routes are not under /ngo/', () => {
  for (const path of Object.keys(PLANTING_ROUTES)) {
    assert.equal(isNgoPath(path), false);
  }
});

test('the ngo label opens the NGO area and an ordinary account does not', () => {
  assert.equal(canUseNgoArea(NGO), true);
  assert.equal(canUseNgoArea(MEMBER), false);
  assert.throws(() => requireNgo(MEMBER), (e) => e.code === 'forbidden');
  assert.equal(requireNgo(NGO), NGO);
});

test('an administrator may see what the NGO sees', () => {
  // So somebody can look when a member says a reply never arrived.
  assert.equal(canUseNgoArea(ADMIN), true);
});

test('the refusal says nothing about who does have access', async () => {
  await assert.rejects(
    async () => requireNgo(MEMBER),
    (e) => {
      assert.equal(e.message, 'This area is for our partner NGO only.');
      assert.ok(!/label|ngo:|admin/.test(e.message.replace('NGO', '')));
      return true;
    },
  );
});

test('whoami names the role without leaking the label mechanism', async () => {
  const out = await whoami({ user: NGO });
  assert.deepEqual(out, { id: 'n1', email: 'ngo@example.com', name: 'Vriksha', role: 'ngo' });
});

// ---------------------------------------------------------------------------
// A member asking
// ---------------------------------------------------------------------------

test('a request is stored open, owned, and acknowledged', async () => {
  const d = db();
  const r = await ask(d);

  assert.equal(r.status, 'open');
  assert.equal(r.addressLabel, 'Malad West, Mumbai');
  // The owner's id is not echoed back to them; they know who they are.
  assert.equal('userId' in r, false);

  const stored = row(d, r.id);
  assert.equal(stored.userId, 'u1');
  assert.equal(stored.userName, 'Asha');
  assert.ok(stored.$permissions.some((p) => p.includes('read') && p.includes('u1')));
  assert.ok(
    !stored.$permissions.some((p) => p.includes('update') || p.includes('write')),
    'the owner must not be able to write their own status',
  );

  assert.match(notes(d).at(-1).title, /Request sent/);
});

test('a pin is stored with a geohash so the inbox can be grouped by area', async () => {
  const d = db();
  const r = await ask(d, MEMBER, { lat: 19.1932, lng: 72.8478 });
  const stored = row(d, r.id);
  assert.equal(stored.lat, 19.1932);
  assert.ok(stored.geohash && stored.geohash.length > 0);
});

test('a request with nowhere to go is refused', async () => {
  const d = db();
  await assert.rejects(
    () => request({ databases: d, user: MEMBER, body: { note: 'please' }, log: () => {} }),
    (e) => e.code === 'location_required',
  );
  assert.equal(d.count('planting_requests'), 0);
});

test('a fourth live request is refused, and finished ones do not count', async () => {
  const d = db();
  for (let i = 0; i < 3; i++) await ask(d);

  await assert.rejects(
    () => request({ databases: d, user: MEMBER, body: ASK, log: () => {} }),
    (e) => e.code === 'too_many_requests',
  );

  // Cancelling one frees a slot: the cap is about the NGO's inbox, not a
  // lifetime quota.
  const open = d.rows('planting_requests')[0];
  await cancel({ databases: d, user: MEMBER, body: { id: open.$id } });
  const fourth = await ask(d);
  assert.equal(fourth.status, 'open');
});

test('the cap is advisory: a failed count must not block an honest request', async () => {
  const d = db();
  const logged = [];
  d.listDocuments = async () => {
    throw new Error('index not ready');
  };

  const r = await request({
    databases: d,
    user: MEMBER,
    body: ASK,
    log: (m) => logged.push(String(m)),
  });

  assert.equal(r.request.status, 'open');
  assert.ok(logged.some((l) => l.includes('cap check failed')));
});

test('a member sees only their own requests', async () => {
  const d = db();
  await ask(d, MEMBER);
  await ask(d, OTHER);

  const out = await mine({ databases: d, user: MEMBER });
  assert.equal(out.requests.length, 1);
  assert.equal(out.requests[0].addressLabel, 'Malad West, Mumbai');
});

test("somebody else's request reads as not found, not as forbidden", async () => {
  const d = db();
  const r = await ask(d, MEMBER);

  // A "forbidden" would confirm the id is real.
  await assert.rejects(
    () => cancel({ databases: d, user: OTHER, body: { id: r.id } }),
    (e) => e.code === 'not_found',
  );
  assert.equal(row(d, r.id).status, 'open');
});

// ---------------------------------------------------------------------------
// The NGO answering
// ---------------------------------------------------------------------------

test('a reply schedules the request and tells the member where to be', async () => {
  const d = db();
  const r = await ask(d);

  const out = await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });

  assert.equal(out.request.status, 'scheduled');
  assert.equal(out.request.meetingPoint, 'Main gate of the park');
  assert.equal(row(d, r.id).repliedBy, 'n1');

  const note = notes(d).at(-1);
  assert.equal(note.userId, 'u1');
  assert.match(note.title, /A planting place is ready/);
  assert.match(note.body, /Main gate of the park/);
  assert.equal(note.deepLink, `dhara://planting/${r.id}`);

  // Audited, like every other staff action.
  const action = d.rows('admin_actions').at(-1);
  assert.equal(action.action, 'planting.reply');
  assert.equal(action.targetType, 'planting_request');
  assert.equal(action.adminId, 'n1');
});

/**
 * Every link the app is given has to be one the app can follow.
 *
 * These first shipped as a bare `/planting/<id>` path, copied from an older
 * codebase whose parser was path-based. This app keys on the scheme, so the
 * link parsed to null and every planting notification was silently
 * untappable — nothing failed, the chevron just never appeared. Asserting the
 * scheme here is what stops that coming back from the server side.
 */
test('every notification link uses the scheme the app parses', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } });
  await complete({ databases: d, user: NGO, body: { id: r.id } });

  const linked = notes(d).filter((n) => n.deepLink);
  assert.ok(linked.length >= 3, 'the member is given links to follow');
  for (const n of linked) {
    assert.match(
      n.deepLink,
      /^dhara:\/\/planting\/[A-Za-z0-9]+$/,
      `"${n.deepLink}" is not a link this app can parse`,
    );
  }
});

test('a malformed reply changes nothing', async () => {
  const d = db();
  const r = await ask(d);

  await assert.rejects(
    () => reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER, meetingAt: day(-2) } }),
    (e) => e.code === 'invalid_time',
  );
  assert.equal(row(d, r.id).status, 'open');
});

test('a cancelled request is reported as such, not as a bad meeting time', async () => {
  // The state is checked before the fields. Telling the NGO their time is
  // malformed, when the member withdrew an hour ago, sends them to fix the
  // wrong thing.
  const d = db();
  const r = await ask(d);
  await cancel({ databases: d, user: MEMBER, body: { id: r.id } });

  await assert.rejects(
    () => reply({ databases: d, user: NGO, body: { id: r.id, siteAddress: '', meetingAt: '' } }),
    (e) => e.code === 'invalid_state',
  );
});

test('the NGO inbox pages with a cursor and filters by status', async () => {
  const d = db();
  const made = [];
  // Five different members, because three live requests is all one member
  // gets — and the inbox is a view across everybody anyway.
  for (let i = 0; i < 5; i++) {
    made.push(await ask(d, { $id: `m${i}`, name: `Member ${i}`, labels: [] }));
  }
  await reply({ databases: d, user: NGO, body: { id: made[0].id, ...ANSWER } });

  const first = await requests({ databases: d, body: { limit: 2 } });
  assert.equal(first.requests.length, 2);
  assert.ok(first.nextCursor, 'there is another page');

  const second = await requests({ databases: d, body: { limit: 10, cursor: first.nextCursor } });
  assert.equal(second.requests.length, 3);
  assert.equal(second.nextCursor, null);

  const scheduled = await requests({ databases: d, body: { status: 'scheduled' } });
  assert.equal(scheduled.requests.length, 1);
});

// ---------------------------------------------------------------------------
// The member answering back
// ---------------------------------------------------------------------------

test('accepting confirms it and tells the NGO', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });

  const out = await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } });

  assert.equal(out.request.status, 'confirmed');
  assert.equal(out.request.userResponse, 'accepted');

  const note = notes(d).at(-1);
  assert.equal(note.userId, 'n1', 'the person who replied hears about it');
  assert.match(note.title, /Planting confirmed/);
});

test('declining frees the NGO to propose another slot, and clears the old answer', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'decline' } });

  assert.equal(row(d, r.id).status, 'declined');

  const again = await reply({
    databases: d,
    user: NGO,
    body: { id: r.id, ...ANSWER, meetingAt: day(14), meetingPoint: 'Library steps' },
  });

  assert.equal(again.request.status, 'scheduled');
  // A fresh slot starts a fresh conversation: leaving the old "declined" on
  // the row would stamp a refusal against a proposal nobody has seen.
  assert.equal(again.request.userResponse, '');
  assert.match(notes(d).at(-1).title, /New planting time proposed/);
  assert.equal(d.rows('admin_actions').at(-1).action, 'planting.reschedule');
});

test('a member cannot answer a request nobody has replied to', async () => {
  const d = db();
  const r = await ask(d);
  await assert.rejects(
    () => respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } }),
    (e) => e.code === 'invalid_state',
  );
});

test('an answer has to be yes or no', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await assert.rejects(
    () => respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'maybe' } }),
    (e) => e.code === 'bad_request',
  );
});

// ---------------------------------------------------------------------------
// Finishing, and what finishing is worth
// ---------------------------------------------------------------------------

test('completing a planting pays nothing and invites the real claim', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } });

  const out = await complete({ databases: d, user: NGO, body: { id: r.id } });
  assert.equal(out.request.status, 'completed');

  // The load-bearing assertion of this whole feature. Arranging a planting is
  // a conversation; the tree earns through /tree/plant once it is in the
  // ground and photographed where it stands.
  assert.equal(d.count('credit_ledger'), 0, 'no credits may move anywhere in this flow');
  assert.equal(d.count('trees'), 0, 'and no tree is conjured from an arrangement');

  assert.match(notes(d).at(-1).body, /Register your tree in the app/);
  // Nor may it *say* it paid. The title is what a member reads on a lock
  // screen, and "+5 credits" there with an empty ledger behind it is the same
  // broken promise as a missing payment.
  const told = notes(d).at(-1);
  assert.ok(
    !/credit/i.test(told.title),
    `the completion notice must not claim credits, got "${told.title}"`,
  );
  assert.equal(d.rows('admin_actions').at(-1).action, 'planting.complete');
});

test('a completed request is finished for both sides', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } });
  await complete({ databases: d, user: NGO, body: { id: r.id } });

  for (const attempt of [
    () => respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'decline' } }),
    () => cancel({ databases: d, user: MEMBER, body: { id: r.id } }),
    () => reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } }),
    () => complete({ databases: d, user: NGO, body: { id: r.id } }),
  ]) {
    await assert.rejects(attempt, (e) => e.code === 'invalid_state');
  }
});

test('a confirmed planting cannot be cancelled from the app', async () => {
  const d = db();
  const r = await ask(d);
  await reply({ databases: d, user: NGO, body: { id: r.id, ...ANSWER } });
  await respond({ databases: d, user: MEMBER, body: { id: r.id, response: 'accept' } });

  await assert.rejects(
    () => cancel({ databases: d, user: MEMBER, body: { id: r.id } }),
    (e) => e.code === 'invalid_state',
  );
});

test('a request that no longer exists is reported, not crashed on', async () => {
  const d = db();
  for (const attempt of [
    () => cancel({ databases: d, user: MEMBER, body: { id: 'nope' } }),
    () => reply({ databases: d, user: NGO, body: { id: 'nope', ...ANSWER } }),
    () => complete({ databases: d, user: NGO, body: { id: 'nope' } }),
  ]) {
    await assert.rejects(attempt, (e) => e.code === 'not_found');
  }
  for (const attempt of [
    () => cancel({ databases: d, user: MEMBER, body: {} }),
    () => reply({ databases: d, user: NGO, body: { ...ANSWER } }),
  ]) {
    await assert.rejects(attempt, (e) => e.code === 'bad_request');
  }
});
