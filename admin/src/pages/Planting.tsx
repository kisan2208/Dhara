import { useEffect, useState } from 'react';

import { messageOf } from '../lib/api';
import { api } from '../lib/appwrite';
import { formatDate, mapsUrl, plural, timeAgo } from '../lib/format';
import {
  EMPTY_REPLY,
  STATUS_FILTERS,
  answerLabel,
  checkReplyForm,
  formFromRequest,
  memberPlace,
  mergeRequests,
  nextStep,
  pinText,
  preferredWindow,
  problemOf,
  requestsBody,
  statusTone,
  stepClass,
  type ReplyForm,
} from '../lib/planting';
import type { PlantingPage, PlantingRequest } from '../lib/types';
import { Empty, ErrorBox, PageHeader, Pill, Spinner, useLoad, useToast } from '../ui';

/**
 * The partner NGO's console: a member wants somewhere to plant, staff answer
 * with a site, a time and a meeting point, and mark the planting done.
 *
 * None of it moves credits. The member earns afterwards, by registering the
 * tree they planted, so every message here points them at that rather than
 * implying the arrangement paid for anything.
 */
export function Planting() {
  const [status, setStatus] = useState<string>('open');
  const first = useLoad(() => api.call<PlantingPage>('/ngo/requests', requestsBody(status)), [status]);

  // The pages after the first, kept apart from them: `useLoad` replaces its
  // data on every reload, and this is what accumulates instead.
  const [rest, setRest] = useState<PlantingRequest[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // A fresh first page voids everything read after it: those rows were fetched
  // against a cursor that no longer points at the same place in the list.
  useEffect(() => {
    setRest([]);
    setPageError(null);
    setCursor(first.data?.nextCursor ?? null);
  }, [first.data]);

  const items = mergeRequests(first.data?.requests, rest);

  async function loadMore() {
    if (!cursor || paging) return;
    setPaging(true);
    setPageError(null);
    try {
      const page = await api.call<PlantingPage>('/ngo/requests', requestsBody(status, cursor));
      setRest((prev) => mergeRequests(prev, page.requests));
      setCursor(page.nextCursor);
    } catch (e) {
      setPageError(messageOf(e));
    } finally {
      setPaging(false);
    }
  }

  return (
    <>
      <PageHeader title="Planting requests">
        <button type="button" className="btn" onClick={() => first.reload()} disabled={first.loading}>
          Refresh
        </button>
      </PageHeader>

      <p className="muted lead">
        Members ask for somewhere to plant a tree. Reply with a site, a time and a meeting point; the member
        then accepts or declines, and you mark the planting complete afterwards. Arranging a planting pays no
        credits — the member earns by registering the tree once it is in the ground.
      </p>

      <div className="filters">
        <label htmlFor="pr-status">Show</label>
        <select
          id="pr-status"
          value={status}
          onChange={(e) => {
            // Dropped here rather than when the new page lands: until it does,
            // the cursor still points into the list being left behind.
            setRest([]);
            setCursor(null);
            setPageError(null);
            setStatus(e.target.value);
          }}
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        {first.data && (
          <span className="muted small">
            {/* "so far" because paging is by cursor: there is no total to quote. */}
            {plural(items.length, 'request')}
            {cursor ? ' so far' : ''}
          </span>
        )}
      </div>

      {first.error && <ErrorBox message={first.error} onRetry={() => first.reload()} />}
      {first.loading && !first.data && <Spinner label="Loading requests" />}
      {first.data && items.length === 0 && (
        <Empty title="Nothing here." hint="New requests from the app arrive waiting for a reply." />
      )}

      <ul className="cards">
        {items.map((r) => (
          <RequestCard key={r.id} item={r} onChanged={() => first.reload()} />
        ))}
      </ul>

      {pageError && <ErrorBox message={pageError} onRetry={() => void loadMore()} />}
      {cursor && (
        <div className="actions">
          <button type="button" className="btn" disabled={paging} onClick={() => void loadMore()}>
            {paging ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </>
  );
}

function RequestCard({ item, onChanged }: { item: PlantingRequest; onChanged(): void }) {
  const toast = useToast();
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);

  const step = nextStep(item.status);
  const memberPin = mapsUrl(item.lat, item.lng);
  const sitePin = mapsUrl(item.siteLat, item.siteLng);
  const answer = answerLabel(item.userResponse);

  async function complete() {
    setBusy(true);
    try {
      await api.call('/ngo/complete', { id: item.id });
      // An invitation, not a payment. Marking the arrangement done earns the
      // member nothing; the tree they photograph where it stands does.
      toast('Marked complete. The member has been asked to register the planted tree in the app.');
    } catch (e) {
      toast(problemOf(e), true);
    } finally {
      setBusy(false);
      // Either way the row is out of date: it either moved on, or the server
      // refused because somebody else had already moved it.
      onChanged();
    }
  }

  return (
    <li className="card">
      <div className="review-head">
        <h2>{item.userName || 'A member'}</h2>
        <Pill value={item.status} tone={statusTone(item.status)} />
        <span className="muted small">asked {timeAgo(item.createdAt)}</span>
      </div>

      {step.hint && <p className={stepClass(step)}>{step.hint}</p>}

      {item.note && <p className="message">{item.note}</p>}

      <dl className="facts">
        <dt>Member is at</dt>
        <dd>
          {memberPlace(item)}
          {memberPin && (
            <>
              {' · '}
              <span className="mono">{pinText(item.lat, item.lng)}</span>{' '}
              <a href={memberPin} target="_blank" rel="noreferrer">
                Open map
              </a>
            </>
          )}
        </dd>

        <dt>Would like</dt>
        <dd>{preferredWindow(item.preferredFrom, item.preferredTo)}</dd>

        {item.siteAddress && (
          <>
            <dt>Site offered</dt>
            <dd>
              {item.siteAddress}
              {sitePin && (
                <>
                  {' · '}
                  <span className="mono">{pinText(item.siteLat, item.siteLng)}</span>{' '}
                  <a href={sitePin} target="_blank" rel="noreferrer">
                    Open map
                  </a>
                </>
              )}
            </dd>

            <dt>Meeting</dt>
            <dd>
              {formatDate(item.meetingAt)} · {item.meetingPoint}
            </dd>

            {item.replyNotes && (
              <>
                <dt>Notes sent</dt>
                <dd>{item.replyNotes}</dd>
              </>
            )}

            <dt>Replied</dt>
            <dd>{timeAgo(item.repliedAt)}</dd>
          </>
        )}

        {answer && (
          <>
            <dt>Member said</dt>
            <dd>
              {answer} · {timeAgo(item.respondedAt)}
            </dd>
          </>
        )}
      </dl>

      {replying && (
        <ReplyPanel
          item={item}
          onSent={() => {
            setReplying(false);
            onChanged();
          }}
          onCancel={() => setReplying(false)}
        />
      )}

      {!replying && step.action !== 'none' && (
        <div className="actions">
          {step.action === 'reply' ? (
            <button type="button" className="btn btn-primary" onClick={() => setReplying(true)}>
              {step.label}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void complete()}>
              {busy ? 'Saving…' : step.label}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function ReplyPanel({
  item,
  onSent,
  onCancel,
}: {
  item: PlantingRequest;
  onSent(): void;
  onCancel(): void;
}) {
  const toast = useToast();
  // A new slot starts from the arrangement already sent, so only the time has
  // to be retyped. A first reply starts from nothing.
  const [form, setForm] = useState<ReplyForm>(() => (item.siteAddress ? formFromRequest(item) : EMPTY_REPLY));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const id = `reply-${item.id}`;
  const set =
    (key: keyof ReplyForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;

    const checked = checkReplyForm(form);
    if ('error' in checked) {
      setProblem(checked.error);
      return;
    }

    setProblem(null);
    setBusy(true);
    try {
      await api.call('/ngo/reply', { id: item.id, ...checked.payload });
      toast('Reply sent. The member has been notified.');
      // No setBusy here: onSent closes the form, and re-enabling a button on
      // its way out is how a reply gets sent twice.
      onSent();
    } catch (err) {
      setProblem(problemOf(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={`Reply to ${item.userName || 'this member'}`}>
      {problem && (
        <div className="error-box" role="alert">
          {problem}
        </div>
      )}

      <label htmlFor={`${id}-site`}>Planting site address</label>
      <input
        id={`${id}-site`}
        className="wide"
        maxLength={256}
        required
        value={form.siteAddress}
        onChange={set('siteAddress')}
      />

      <label htmlFor={`${id}-time`}>Date and time to meet</label>
      <input
        id={`${id}-time`}
        type="datetime-local"
        required
        value={form.meetingAt}
        onChange={set('meetingAt')}
      />

      <label htmlFor={`${id}-point`}>Meeting point</label>
      <input
        id={`${id}-point`}
        className="wide"
        maxLength={256}
        required
        placeholder="For example: main gate of the park"
        value={form.meetingPoint}
        onChange={set('meetingPoint')}
      />

      <label htmlFor={`${id}-lat`}>Site latitude (optional)</label>
      <input id={`${id}-lat`} type="number" step="any" value={form.siteLat} onChange={set('siteLat')} />

      <label htmlFor={`${id}-lng`}>Site longitude (optional)</label>
      <input id={`${id}-lng`} type="number" step="any" value={form.siteLng} onChange={set('siteLng')} />
      <p className="muted small">
        A pin puts the site on the member&rsquo;s map. Give both numbers or neither — half a pin points
        somewhere else entirely.
      </p>

      <label htmlFor={`${id}-notes`}>Notes for the member (optional)</label>
      <textarea id={`${id}-notes`} rows={3} maxLength={500} value={form.replyNotes} onChange={set('replyNotes')} />

      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Sending…' : 'Send to the member'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
