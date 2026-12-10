/**
 * Shaping for the NGO planting console: what a request's status means, what
 * the staff member is expected to do next, and the rules of the reply form.
 *
 * Kept out of the page for the usual reason — each rule is stated once and
 * tested without a browser. Tested in planting.test.ts.
 *
 * The server validates every reply again. This exists so a typo is caught
 * before the round trip, in words naming the field on this form; it is not a
 * second authority on what is acceptable.
 *
 * Nothing here pays anything. Arranging a planting moves no credits: the
 * member earns when they register the tree they planted.
 */

import { ApiError, messageOf } from './api';
import { formatDate, humanise, mapsUrl } from './format';
import { toneClass } from './tracking';
import type { PillTone, PlantingRequest, PlantingStatus } from './types';

/** The six statuses the server knows, in the order staff work through them. */
export const PLANTING_STATUSES: readonly PlantingStatus[] = [
  'open',
  'scheduled',
  'confirmed',
  'declined',
  'completed',
  'cancelled',
];

export function isPlantingStatus(value: unknown): value is PlantingStatus {
  return typeof value === 'string' && (PLANTING_STATUSES as readonly string[]).includes(value);
}

/**
 * A status in plain words.
 *
 * Each one says who the request is waiting on, because that is the only thing
 * a staff member scanning the list needs from it. A status this build does not
 * know is shown as it was sent rather than hidden, so a row from a newer
 * server is still visible to whoever can act on it.
 */
export function statusLabel(status: string | undefined | null): string {
  switch (String(status ?? '')) {
    case 'open':
      return 'Waiting for a reply';
    case 'scheduled':
      return 'Waiting for the member to answer';
    case 'confirmed':
      return 'Confirmed by the member';
    case 'declined':
      return 'Declined — needs another slot';
    case 'completed':
      return 'Planting done';
    case 'cancelled':
      return 'Withdrawn by the member';
    default:
      return humanise(status);
  }
}

/**
 * Colour for the status pill.
 *
 * Amber is "this one is waiting on us", which is true of both `open` and
 * `declined` — a declined slot is not bad news, it is work. `scheduled` is
 * blue because the ball is with the member and there is nothing to do but
 * wait, and grey is for a request nobody has to think about again.
 */
export function statusTone(status: string | undefined | null): PillTone {
  switch (String(status ?? '')) {
    case 'open':
    case 'declined':
      return 'warn';
    case 'scheduled':
      return 'info';
    case 'confirmed':
    case 'completed':
      return 'good';
    default:
      return 'neutral';
  }
}

export interface StatusFilter {
  /** Empty means every status, which the server reads as no filter at all. */
  value: PlantingStatus | '';
  label: string;
}

/** The filter menu: every status, then everything at once. */
export const STATUS_FILTERS: readonly StatusFilter[] = [
  ...PLANTING_STATUSES.map((value) => ({ value, label: statusLabel(value) })),
  { value: '' as const, label: 'Everything' },
];

/** The server's own default, and its cap is 50. */
export const PAGE_LIMIT = 25;

export interface RequestsBody {
  limit: number;
  status?: PlantingStatus;
  cursor?: string;
}

/**
 * The body for one page of the inbox.
 *
 * An unrecognised status is dropped rather than forwarded: the server refuses
 * anything outside its six with `bad_request`, which would turn "show me
 * everything" into an error message.
 */
export function requestsBody(status: string | undefined | null, cursor?: string | null): RequestsBody {
  const body: RequestsBody = { limit: PAGE_LIMIT };
  if (isPlantingStatus(status)) body.status = status;
  if (cursor) body.cursor = cursor;
  return body;
}

/**
 * Pages joined into one list, newest first as the server sent them.
 *
 * De-duplicated by id, keeping the row's first position and its latest
 * contents. Paging walks a collection that staff are changing as they read it,
 * so a row can genuinely arrive twice — and a repeated key here would be a
 * React fault on a page somebody is in the middle of using.
 */
export function mergeRequests(
  first: readonly PlantingRequest[] | null | undefined,
  rest: readonly PlantingRequest[] | null | undefined,
): PlantingRequest[] {
  const byId = new Map<string, PlantingRequest>();
  for (const row of [...(first ?? []), ...(rest ?? [])]) {
    if (row?.id) byId.set(row.id, row);
  }
  return [...byId.values()];
}

export interface NextStep {
  /** The one thing this row offers to do. */
  action: 'reply' | 'complete' | 'none';
  /** The button's words. Empty when there is no button. */
  label: string;
  /** What is expected, of us or of the member. */
  hint: string;
  tone: PillTone;
}

/**
 * What to do about a request, from its status alone.
 *
 * A row offers at most one action, because at most one is legal: the server
 * accepts a reply only from `open`, `scheduled` or `declined`, and a
 * completion only from `confirmed`. Offering a button that the server would
 * refuse would be an invitation to a `invalid_state` error.
 *
 * The declined wording is deliberate. A member saying they cannot make a slot
 * is the one state that stalls silently — nothing is broken, nobody is told,
 * and the request simply sits there — so it says outright that proposing
 * another time is the next step.
 */
export function nextStep(status: string | undefined | null): NextStep {
  switch (String(status ?? '')) {
    case 'open':
      return {
        action: 'reply',
        label: 'Reply with a place and time',
        hint: 'Nobody has answered this member yet.',
        tone: 'warn',
      };
    case 'scheduled':
      return {
        action: 'reply',
        label: 'Propose a different slot',
        hint: 'The member has the proposal and has not answered it yet.',
        tone: 'info',
      };
    case 'declined':
      return {
        action: 'reply',
        label: 'Propose another slot',
        hint: 'The member cannot make that slot. Proposing another time is the next step.',
        tone: 'warn',
      };
    case 'confirmed':
      return {
        action: 'complete',
        label: 'Mark the planting complete',
        hint: 'The member will be there. Mark it complete once the tree is in the ground.',
        tone: 'good',
      };
    case 'completed':
      // Says what the member was asked to do next, because the arrangement
      // itself pays nothing and the tree has still to be registered.
      return {
        action: 'none',
        label: '',
        hint: 'Done. The member has been asked to register the planted tree in the app, which is what earns them credits.',
        tone: 'good',
      };
    case 'cancelled':
      return {
        action: 'none',
        label: '',
        hint: 'The member withdrew this request, so there is nothing to arrange.',
        tone: 'neutral',
      };
    default:
      return { action: 'none', label: '', hint: '', tone: 'neutral' };
  }
}

/**
 * The class for the next-step line: coloured when it is asking for something,
 * grey when it is only telling you where things stand.
 */
export function stepClass(step: NextStep): string {
  return `small ${toneClass(step.tone) || 'muted'}`;
}

/** What the member answered about the slot, or an empty string if they have not. */
export function answerLabel(response: string | undefined | null): string {
  switch (String(response ?? '')) {
    case 'accepted':
      return 'Will be there';
    case 'declined':
      return 'Cannot make that slot';
    case '':
      return '';
    default:
      return humanise(response);
  }
}

/**
 * When the member would like to plant.
 *
 * Both ends are optional, and no preference is a real answer rather than
 * missing data — it means the NGO can pick whatever suits them.
 */
export function preferredWindow(
  from: string | undefined | null,
  to: string | undefined | null,
  now: Date = new Date(),
): string {
  const at = (iso: string) => formatDate(iso, now);
  if (from && to) return `${at(from)} to ${at(to)}`;
  if (from) return `From ${at(from)}`;
  if (to) return `By ${at(to)}`;
  return 'No preference given';
}

/**
 * Where to find the member, in one line.
 *
 * The typed address leads when there is one: it is what a person reads out to
 * a driver. The pin is mentioned on its own only when there is nothing else,
 * and the page links to it either way.
 */
export function memberPlace(
  request: Pick<PlantingRequest, 'addressLabel' | 'lat' | 'lng'>,
): string {
  const typed = String(request.addressLabel ?? '').trim();
  if (typed) return typed;
  // The server requires a place of some kind, so this last case should not
  // arrive. Said plainly rather than left as an empty cell if it ever does.
  return mapsUrl(request.lat, request.lng) ? 'Shared a map pin' : 'No place given';
}

/**
 * A pin as two numbers somebody can read out or type into a car.
 *
 * Five decimals is about a metre, which is finer than any phone's fix and
 * short enough to read aloud; the stored float printed raw is neither. Empty
 * when there is no complete pair, since half a pin points nowhere.
 */
export function pinText(lat: number | undefined, lng: number | undefined): string {
  // Reuses the link's own test, so the numbers are shown exactly when the map
  // link beside them will work.
  if (!mapsUrl(lat, lng)) return '';
  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}

// ---------------------------------------------------------------------------
// The reply form
// ---------------------------------------------------------------------------

/** An ISO instant as the value a datetime-local input wants, in the viewer's own zone. */
export function toLocalInput(iso: string | undefined | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** What a datetime-local input holds, as an ISO instant. Null when empty or unreadable. */
export function fromLocalInput(value: string | undefined | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface ReplyForm {
  siteAddress: string;
  /** The value of a datetime-local input, so in the staff member's own zone. */
  meetingAt: string;
  meetingPoint: string;
  /** The optional site pin, as typed. Both or neither; the server refuses a half. */
  siteLat: string;
  siteLng: string;
  replyNotes: string;
}

export const EMPTY_REPLY: ReplyForm = {
  siteAddress: '',
  meetingAt: '',
  meetingPoint: '',
  siteLat: '',
  siteLng: '',
  replyNotes: '',
};

export interface ReplyPayload {
  siteAddress: string;
  /** An ISO instant, so the member's phone shows it in their own zone. */
  meetingAt: string;
  meetingPoint: string;
  replyNotes: string;
  /** Sent only as a complete pair, which is the only form the server accepts. */
  siteLat?: number;
  siteLng?: number;
}

export type ReplyCheck = { error: string } | { payload: ReplyPayload };

const MIN_TEXT = 3;
const MAX_ADDRESS = 256;
const MAX_NOTE = 500;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Reads the optional site pin: both numbers, or neither.
 *
 * A half-filled pair is the mistake worth catching here, because its missing
 * half is not zero — a latitude on its own would drop the planting site in the
 * Gulf of Guinea, which is also why the server refuses it outright.
 */
function readPin(latRaw: string, lngRaw: string): { error: string } | { pin: { lat: number; lng: number } | null } {
  const latText = latRaw.trim();
  const lngText = lngRaw.trim();
  if (!latText && !lngText) return { pin: null };
  if (!latText || !lngText) {
    return { error: 'The map pin needs both numbers. Fill in the other one, or clear both.' };
  }

  const lat = Number(latText);
  const lng = Number(lngText);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { error: 'The map pin must be two numbers, for example 12.9716 and 77.5946.' };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: 'That map pin is outside the world. Latitude runs −90 to 90, longitude −180 to 180.' };
  }
  return { pin: { lat, lng } };
}

/**
 * Checks a filled-in reply and builds what the server is sent.
 *
 * One problem at a time, in the order the fields are read, so the person
 * fixing it is never handed a list. Every rule here matches one the server
 * applies; the messages differ only in naming this form's fields.
 */
export function checkReplyForm(form: ReplyForm, now: Date = new Date()): ReplyCheck {
  const siteAddress = form.siteAddress.trim().slice(0, MAX_ADDRESS);
  if (siteAddress.length < MIN_TEXT) {
    return { error: 'Give the planting site as an address people can find.' };
  }

  const located = readPin(form.siteLat, form.siteLng);
  if ('error' in located) return located;

  const meetingAt = fromLocalInput(form.meetingAt);
  if (!meetingAt) return { error: 'Pick a date and time to meet.' };
  const when = new Date(meetingAt).getTime();
  if (when <= now.getTime()) return { error: 'The meeting time has to be in the future.' };
  if (when - now.getTime() > YEAR_MS) return { error: 'That meeting time is more than a year away.' };

  const meetingPoint = form.meetingPoint.trim().slice(0, MAX_ADDRESS);
  if (meetingPoint.length < MIN_TEXT) {
    return { error: 'Say where to meet, for example "main gate of the park".' };
  }

  return {
    payload: {
      siteAddress,
      meetingAt,
      meetingPoint,
      replyNotes: form.replyNotes.trim().slice(0, MAX_NOTE),
      // Omitted rather than sent as nulls when there is no pin: the field is
      // absent on a request that never had one, and that is the shape the
      // server reads as "no pin given".
      ...(located.pin ? { siteLat: located.pin.lat, siteLng: located.pin.lng } : {}),
    },
  };
}

const coordText = (n: number | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? String(n) : '';

/**
 * A form pre-filled from the reply that was already sent, so proposing a new
 * slot starts from the arrangement rather than from nothing.
 *
 * The time is the exception: a declined slot is precisely the thing being
 * replaced, and an unchanged time would be sent straight back to the member
 * who just turned it down. The pin is carried over because the server leaves
 * an earlier one in place when a reply omits it, and showing it is the only
 * way the staff member can see what the request still holds.
 */
export function formFromRequest(
  request: Pick<
    PlantingRequest,
    'siteAddress' | 'meetingPoint' | 'replyNotes' | 'siteLat' | 'siteLng'
  >,
): ReplyForm {
  return {
    siteAddress: request.siteAddress ?? '',
    meetingAt: '',
    meetingPoint: request.meetingPoint ?? '',
    siteLat: coordText(request.siteLat),
    siteLng: coordText(request.siteLng),
    replyNotes: request.replyNotes ?? '',
  };
}

/**
 * The server's refusals, by code, in words that say what to do about them.
 *
 * The server's own sentences have to serve the member's app as well as this
 * panel, so they name neither this form's fields nor the list that is now out
 * of date. A code with no entry here falls back to what the server said, which
 * is always better than a generic apology.
 */
const PROBLEMS: Record<string, string> = {
  site_required: 'Give the planting site as an address people can find.',
  meeting_point_required: 'Say where to meet, for example "main gate of the park".',
  invalid_time: 'The meeting time has to be in the future and less than a year away.',
  invalid_location: 'The map pin needs both numbers, inside the usual ranges, or neither.',
  invalid_state: 'This request has moved on since the list was loaded. Reload it to see where it stands.',
  not_found: 'That request no longer exists. Reload the list.',
  forbidden: 'This account cannot answer planting requests. Ask an administrator to grant it NGO access.',
};

/** What to show a staff member for anything the reply or completion threw. */
export function problemOf(e: unknown): string {
  if (e instanceof ApiError) {
    const known = PROBLEMS[e.code];
    if (known) return known;
  }
  return messageOf(e);
}
