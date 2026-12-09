import { useState } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../lib/appwrite';
import { messageOf } from '../lib/api';
import {
  IDENTITY_CAVEAT,
  checkInKindLabel,
  evidenceNotes,
  explainIdentityEvidence,
  explainReasons,
  explainVerdict,
  healthLabel,
  healthSourceNote,
  identityHoldNote,
  identityLabel,
  identityShort,
  mapsUrl,
  percent,
  plural,
  timeAgo,
} from '../lib/format';
import {
  approvalMessage,
  checkInHealthSource,
  healthTone,
  heldForDuplicateCheck,
  identityTone,
  panelClass,
  photoComparison,
  toneClass,
} from '../lib/tracking';
import type { QueueItem, QueueResult } from '../lib/types';
import { Empty, ErrorBox, PageHeader, Photo, Pill, ReasonDialog, Spinner, useLoad, useToast } from '../ui';

interface DecideResult {
  credits: number;
  recoveredPeriods?: string[];
}

export function Queue() {
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.call<QueueResult>('/admin/queue'), []);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<QueueItem | null>(null);

  const items = (data?.items ?? []).filter((i) => !gone.has(i.id));

  async function decide(item: QueueItem, decision: 'approve' | 'reject', reason = '') {
    setBusy(item.id);
    try {
      const out = await api.call<DecideResult>('/admin/review/decide', {
        kind: item.kind,
        id: item.id,
        decision,
        reason,
      });
      setGone((g) => new Set(g).add(item.id));
      toast(
        decision === 'approve'
          ? approvalMessage(out, item.userName || 'the member')
          : 'Rejected. The member has been told why.',
      );
    } catch (e) {
      toast(messageOf(e), true);
      // Something changed under us (another admin, or it was decided already).
      reload();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Review queue">
        <button type="button" className="btn" onClick={() => { setGone(new Set()); reload(); }} disabled={loading}>
          Refresh
        </button>
      </PageHeader>

      <p className="muted lead">
        Submissions held for a person to look at. Approving pays the credits through the normal ledger, so it
        cannot pay twice.
      </p>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading the queue" />}
      {data && items.length === 0 && <Empty title="Nothing waiting." hint="New held submissions appear here." />}

      <ul className="cards">
        {items.map((item) => (
          // A check-in is judged by comparing photographs, so its card gives the
          // full width to the comparison instead of one narrow column.
          <li key={item.id} className={`card review${item.kind === 'verification' ? ' review-stack' : ''}`}>
            <div className="review-photo">
              {item.kind === 'verification' ? <Comparison item={item} /> : (
                <Photo fileId={item.photoFileId} alt={`Photo for ${item.title}`} />
              )}
            </div>

            <div className="review-body">
              <div className="review-head">
                <h2>{item.title}</h2>
                <Pill value={item.kind === 'tree' ? 'new tree' : 'check-in'} tone="info" />
                {item.kind === 'verification' && item.checkInKind && (
                  <Pill
                    value={checkInKindLabel(item.checkInKind)}
                    tone={item.checkInKind === 'on_time' ? 'good' : 'warn'}
                  />
                )}
                <span className="muted">{timeAgo(item.createdAt)}</span>
              </div>

              <p className="who">
                <strong>{item.userName || 'Unknown member'}</strong>
                {item.userEmail && <span className="muted"> · {item.userEmail}</span>}
                {item.trustScore !== null && (
                  <span className={item.trustScore < 60 ? 'bad' : 'muted'}> · trust {item.trustScore}</span>
                )}
              </p>

              {item.isBanned && (
                <div className="error-box" role="alert">
                  This account is suspended. Approving will fail until you restore it on the Users page.
                </div>
              )}

              {item.kind === 'tree' && <DuplicateNotice item={item} />}
              {item.kind === 'verification' && <IdentityPanel item={item} />}
              {item.kind === 'verification' && <HealthPanel item={item} />}
              <AiPanel item={item} />

              <dl className="facts">
                {item.reason && (
                  <>
                    <dt>Held because</dt>
                    <dd>{explainReasons(item.reason).join('. ')}</dd>
                  </>
                )}
                {item.kind === 'verification' && (
                  <>
                    <dt>This check-in</dt>
                    <dd>
                      {checkInKindLabel(item.checkInKind)}
                      {item.isLate ? ' · after the window closed' : ''}
                      {(item.missedPeriodsBefore ?? 0) > 0
                        ? ` · ${plural(item.missedPeriodsBefore ?? 0, 'period')} already missed`
                        : ' · nothing outstanding'}
                    </dd>
                    <dt>The tree</dt>
                    <dd>
                      {item.treeStatus ? <Pill value={item.treeStatus} /> : '—'}
                      <span className="muted">
                        {' '}
                        {plural(item.treeVerificationCount ?? 0, 'approved check-in')}
                        {item.treeHeightCm ? ` · last measured ${item.treeHeightCm} cm` : ''}
                      </span>
                    </dd>
                  </>
                )}
                {typeof item.heightCm === 'number' && item.heightCm > 0 && (
                  <>
                    <dt>Height given</dt>
                    <dd>{item.heightCm} cm</dd>
                  </>
                )}
                {typeof item.accuracyM === 'number' && (
                  <>
                    <dt>GPS accuracy</dt>
                    <dd>±{Math.round(item.accuracyM)} m</dd>
                  </>
                )}
                {typeof item.distanceM === 'number' && (
                  <>
                    <dt>Distance from tree</dt>
                    <dd>{Math.round(item.distanceM)} m</dd>
                  </>
                )}
                {item.addressLabel && (
                  <>
                    <dt>Place</dt>
                    <dd>{item.addressLabel}</dd>
                  </>
                )}
                {mapsUrl(item.lat, item.lng) && (
                  <>
                    <dt>Location</dt>
                    <dd>
                      <a href={mapsUrl(item.lat, item.lng)!} target="_blank" rel="noreferrer noopener">
                        Open on map
                      </a>
                    </dd>
                  </>
                )}
              </dl>

              <div className="actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy === item.id}
                  onClick={() => decide(item, 'approve')}
                >
                  {busy === item.id ? 'Working…' : 'Approve'}
                </button>
                <button type="button" className="btn btn-danger-outline" disabled={busy === item.id} onClick={() => setRejecting(item)}>
                  Reject…
                </button>
                {/* The card carries what the queue knows; the dossier carries
                    the tree's whole history, which is what a doubtful case
                    actually turns on. */}
                {(item.treeId || item.kind === 'tree') && (
                  <Link
                    className="btn"
                    to={item.kind === 'verification' ? `/trees/${item.treeId}?v=${item.id}` : `/trees/${item.id}`}
                  >
                    Open the full record
                  </Link>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>

      <ReasonDialog
        open={rejecting !== null}
        title={rejecting?.kind === 'verification' ? 'Reject this check-in?' : 'Reject this tree?'}
        description={
          <>
            <p>The member sees this reason, so keep it short and kind.</p>
            {rejecting?.kind === 'verification' && (
              <p className="warn-text">
                A rejected check-in uses up that month&apos;s check-in for the tree. They cannot submit another
                for the same month.
              </p>
            )}
          </>
        }
        confirmLabel="Reject"
        danger
        onCancel={() => setRejecting(null)}
        onConfirm={async (reason) => {
          const item = rejecting;
          setRejecting(null);
          if (item) await decide(item, 'reject', reason);
        }}
      />
    </>
  );
}

/** The photos the comparison was made from, side by side. */
function Comparison({ item }: { item: QueueItem }) {
  const panels = photoComparison({
    originalFileId: item.originalPhotoFileId ?? '',
    lastApprovedFileId: item.previousPhotoFileId ?? '',
    currentFileId: item.photoFileId ?? '',
    comparedToFileId: '',
    bucketId: 'tree_photos',
  });

  if (panels.length <= 1) {
    return <Photo fileId={item.photoFileId} alt={`Photo for ${item.title}`} />;
  }

  return (
    <div className="photo-compare">
      {panels.map((p) => (
        <figure key={p.key}>
          <Photo fileId={p.fileId} alt={`${p.title}: ${item.title}`} />
          <figcaption>
            <strong>{p.title}</strong>
            <span className="muted small">{p.caption}</span>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

function IdentityPanel({ item }: { item: QueueItem }) {
  const tone = identityTone(item.identityVerdict);
  const notes = explainIdentityEvidence(item.identityEvidence);
  const hold = identityHoldNote(item.identityVerdict);

  if (!item.identityVerdict) {
    return (
      <div className="ai ai-none">
        <strong>Photo comparison</strong>
        <span className="muted"> — no comparison was made (it was unavailable or switched off).</span>
      </div>
    );
  }

  return (
    <div className={panelClass(tone)}>
      <div className="ai-head">
        <strong>Photo comparison</strong>
        <Pill value={identityShort(item.identityVerdict)} tone={tone} />
        <span className="muted"> confidence {percent(item.identityConfidence)}</span>
      </div>
      <p className="small">{identityLabel(item.identityVerdict)}</p>
      {/* On every panel with a verdict: a reviewer skimming must not be able to
          read one as an identification of the tree. */}
      <p className="caveat">{IDENTITY_CAVEAT}</p>
      {/* Why this one reached a person at all. Without it an "approve" on an
          uncertain comparison looks like overriding a judgement rather than
          making the one the rule asks for. */}
      {hold && <p className="muted small">{hold}</p>}
      {notes.length > 0 && (
        <ul className="ai-list">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A registration held because something nearby looked like the same tree.
 *
 * The queue payload carries the reason codes but not `duplicateOfTreeId`, the
 * confidence or the candidate's photographs, so this says what the hold is and
 * sends the reviewer to the record that has the two baselines side by side.
 * Answering "are these the same tree?" from one photograph and a sentence is
 * not something a reviewer should be asked to do.
 */
function DuplicateNotice({ item }: { item: QueueItem }) {
  if (!heldForDuplicateCheck(item.reason)) return null;
  return (
    <div className="ai ai-neutral">
      <div className="ai-head">
        <strong>Possibly already registered</strong>
        <Pill value="nearby tree" tone="warn" />
      </div>
      <p className="small">
        A tree already on the books is close enough to be the same one. One tree registered twice earns the
        monitoring credit twice every month after this, so the question is worth a careful look.
      </p>
      <ul className="ai-list">
        {explainReasons(item.reason).map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
      <p className="muted small">
        Open the full record to see this registration&apos;s baseline photographs beside the baseline of the
        tree it may duplicate, with the distance between them.
      </p>
    </div>
  );
}

function HealthPanel({ item }: { item: QueueItem }) {
  const tone = healthTone(item.healthStatus);
  const reported = item.userCondition ?? '';
  const notes = evidenceNotes(item.healthEvidence);

  return (
    <div className={panelClass(tone)}>
      <div className="ai-head">
        <strong>Condition</strong>
        <span className={toneClass(tone)}>{healthLabel(item.healthStatus)}</span>
        <span className="muted">
          {/* A member's own report carries no model confidence, and printing a
              zero would make an honest report look worthless. */}
          {healthSourceNote(checkInHealthSource(item), item.healthConfidence)}
        </span>
      </div>
      {item.healthStatus === 'dead_suspected' && (
        <p className="caveat">
          A request for a person to look, not a finding. Rejecting this check-in does not mark the tree dead —
          only confirming it on the tree&apos;s own record does that. Out of season, check whether this is
          simply a leafless tree: the trunk and branches of a dormant tree look like a living tree&apos;s.
        </p>
      )}
      {/* Said out loud because the obvious reading of a bare tree in a review
          queue is that something is wrong with it. Nothing is. */}
      {item.healthStatus === 'leafless_dormant' && (
        <p className="muted small">
          Bare of leaves but alive — the normal winter and dry-season state. This condition earns and is not
          why this check-in is here; the reasons it is held are listed below.
        </p>
      )}
      {notes.length > 0 && (
        <ul className="ai-list">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {(reported || item.conditionNote || item.growthNote) && (
        <dl className="facts">
          {reported && (
            <>
              <dt>Member reported</dt>
              <dd>{healthLabel(reported)}</dd>
            </>
          )}
          {item.conditionNote && (
            <>
              <dt>Their note</dt>
              <dd>{item.conditionNote}</dd>
            </>
          )}
          {item.growthNote && (
            <>
              <dt>Growth note</dt>
              <dd>{item.growthNote}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function AiPanel({ item }: { item: QueueItem }) {
  if (!item.aiVerdict && item.aiConfidence === undefined) {
    return (
      <div className="ai ai-none">
        <strong>AI check</strong>
        <span className="muted"> — did not run on this one (it was unavailable or switched off).</span>
      </div>
    );
  }
  const reasons = explainVerdict(item.aiVerdict);
  return (
    <div className="ai">
      <div className="ai-head">
        <strong>AI check</strong>
        <span className="muted">
          {' '}
          confidence {percent(item.aiConfidence)}
          {item.aiModel ? ` · ${item.aiModel}` : ''}
        </span>
      </div>
      {reasons.length ? (
        <ul className="ai-list">
          {reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">No details recorded.</p>
      )}
    </div>
  );
}
