import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import { MonthBars } from '../charts';
import { messageOf } from '../lib/api';
import { api } from '../lib/appwrite';
import {
  IDENTITY_CAVEAT,
  checkInKindLabel,
  compactNumber,
  evidenceNotes,
  explainIdentityEvidence,
  explainReasons,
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
  originLabel,
  overdueLabel,
  percent,
  periodKeyLabel,
  plural,
  shortId,
  timeAgo,
} from '../lib/format';
import {
  approvalMessage,
  baselinePanels,
  checkInHealthSource,
  comparedFileIds,
  duplicateReview,
  healthTone,
  heightSeries,
  identityTone,
  panelClass,
  photoComparison,
  splitMissedPeriods,
  toneClass,
  verificationGroups,
} from '../lib/tracking';
import type { Dossier, HealthLabel, MissedPeriod, Verification } from '../lib/types';
import {
  Empty,
  ErrorBox,
  PageHeader,
  Photo,
  PhotoButton,
  Pill,
  ReasonDialog,
  Spinner,
  useLoad,
  useToast,
} from '../ui';

const HEALTH_OPTIONS: HealthLabel[] = [
  'healthy',
  'needs_care',
  'damaged',
  'leafless_dormant',
  'dead_suspected',
  'uncertain',
];

interface DecideResult {
  credits: number;
  recoveredPeriods?: string[];
}

/** Which confirmation dialog is open, if any. */
type Ask = 'reject' | 'reject-tree' | 'close' | 'reopen' | 'forgive' | 'health' | null;

export function TreeDossier() {
  const toast = useToast();
  const { treeId = '' } = useParams<{ treeId: string }>();
  const [params] = useSearchParams();
  // A check-in may be focused from the queue or the check-ins table. The server
  // derives the tree from it, so the id in the path is only for a clean URL.
  const focusId = params.get('v') ?? '';

  const { data, error, loading, reload } = useLoad(
    () => api.call<Dossier>('/admin/tree/dossier', focusId ? { verificationId: focusId } : { treeId }),
    [treeId, focusId],
  );

  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState(false);
  // Starts unset on purpose. A default would be a condition this reviewer never
  // chose, one click away from being written to the member's record as theirs.
  const [newHealth, setNewHealth] = useState<HealthLabel | ''>('');

  /** Runs one admin call, reporting the server's own message if it refuses. */
  async function run(label: string, call: () => Promise<string>) {
    setBusy(true);
    try {
      toast(await call());
      reload();
    } catch (e) {
      // The server is the authority on whether this was allowed, so its words
      // are what the reviewer needs to read — not a guess made here.
      toast(`${label} failed. ${messageOf(e)}`, true);
    } finally {
      setBusy(false);
    }
  }

  const decide = (decision: 'approve' | 'reject', reason = '') =>
    run(decision === 'approve' ? 'Approving' : 'Rejecting', async () => {
      const out = await api.call<DecideResult>('/admin/review/decide', {
        kind: 'verification',
        id: focusId,
        decision,
        reason,
      });
      if (decision === 'reject') return 'Rejected. The member has been told why.';
      return approvalMessage(out);
    });

  /**
   * The same route, for a tree still waiting to be accepted at all.
   *
   * Decided here as well as from the queue because a held registration is
   * judged on evidence the queue card does not carry — the baselines of the
   * tree it may duplicate, and the distance between the two.
   */
  const decideTree = (treeId: string, decision: 'approve' | 'reject', reason = '') =>
    run(decision === 'approve' ? 'Approving' : 'Rejecting', async () => {
      const out = await api.call<DecideResult>('/admin/review/decide', {
        kind: 'tree',
        id: treeId,
        decision,
        reason,
      });
      if (decision === 'reject') return 'Rejected. The member has been told why.';
      return approvalMessage(out);
    });

  return (
    <>
      <PageHeader title="Tree review">
        <Link to="/trees" className="btn">All trees</Link>
        <button type="button" className="btn" onClick={reload} disabled={loading}>Refresh</button>
      </PageHeader>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading the record" />}

      {data && (
        <>
          <Heading d={data} />

          {data.focus?.status === 'manual_review' && (
            <section className="card" aria-labelledby="decide">
              <h2 id="decide">This check-in is waiting for you</h2>
              <p className="muted">
                Approving pays the credits through the same ledger key as the normal path, so it cannot pay
                twice.
              </p>
              <p className="warn-text">
                A rejected check-in uses up that month&apos;s check-in for this tree. The member cannot submit
                another for the same month.
              </p>
              <div className="actions">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => decide('approve')}>
                  {busy ? 'Working…' : 'Approve'}
                </button>
                <button type="button" className="btn btn-danger-outline" disabled={busy} onClick={() => setAsk('reject')}>
                  Reject…
                </button>
              </div>
            </section>
          )}

          {/* A tree, not a check-in: this one has not been accepted yet. Shown
              without a focused check-in, since a held registration has none. */}
          {!data.focus && data.tree.status === 'pending_review' && (
            <section className="card" aria-labelledby="decide-tree">
              <h2 id="decide-tree">
                {data.tree.origin === 'existing' ? 'This registration is waiting for you' : 'This tree is waiting for you'}
              </h2>
              {data.tree.rejectReason && (
                <ul className="ai-list">
                  {explainReasons(data.tree.rejectReason).map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
              <p className="muted">
                {data.tree.origin === 'existing'
                  ? 'Accepting an existing tree pays nothing for the registration. It starts the monthly '
                    + 'check-in schedule, which is what the member earns from.'
                  : 'Accepting a planting pays the planting credit through the normal ledger key, so it cannot '
                    + 'pay twice.'}
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => decideTree(data.tree.$id, 'approve')}
                >
                  {busy ? 'Working…' : 'Approve'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() => setAsk('reject-tree')}
                >
                  Reject…
                </button>
              </div>
            </section>
          )}

          <Photos d={data} />
          <Registration d={data} />
          <DuplicateCheck d={data} />
          <Assessments d={data} />
          <Where d={data} />
          <Tracking d={data} />
          <Heights d={data} />
          <MissedPeriods d={data} />
          <Member d={data} />
          <MemberFlags d={data} />
          <CheckinRecord d={data} />
          <Credits d={data} />

          <section aria-labelledby="admin-actions">
            <h2 id="admin-actions">Decisions about this tree</h2>
            <p className="muted lead">
              Each of these is recorded in the audit log against your account, and the member is told what
              changed.
            </p>

            <div className="card">
              {/* The correction a reviewer looking at a bare tree in February
                  needs, in one step. Reaching it through the select below means
                  reading six options and picking the right one while looking at
                  a photo captioned "possibly dead"; the mistake that costs a
                  member their tree should not be the easier of the two paths. */}
              {data.tree.healthStatus === 'dead_suspected' && data.tree.status !== 'dead' && (
                <div className="ai ai-neutral">
                  <div className="ai-head">
                    <strong>Is it leafless rather than dead?</strong>
                  </div>
                  <p className="small">
                    Out of season a living tree is bare of leaves, and in one photograph that looks like a dead
                    one. If the trunk and branches look alive, record it as leafless: the tree keeps earning and
                    stays in tracking.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      disabled={busy}
                      onClick={() => {
                        setNewHealth('leafless_dormant');
                        setAsk('health');
                      }}
                    >
                      Record as leafless but alive…
                    </button>
                  </div>
                </div>
              )}

              <div className="setting">
                <div>
                  <label htmlFor="correct-health">Recorded condition</label>
                  <div className="muted small">
                    Now: {healthLabel(data.tree.healthStatus)}
                    {data.tree.healthSource ? ` · set by ${humanise(data.tree.healthSource).toLowerCase()}` : ''}
                  </div>
                </div>
                <div className="setting-control">
                  <select
                    id="correct-health"
                    value={newHealth}
                    onChange={(e) => setNewHealth(e.target.value as HealthLabel | '')}
                  >
                    <option value="">Choose what you saw…</option>
                    {HEALTH_OPTIONS.map((h) => (
                      <option key={h} value={h}>{healthLabel(h)}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={busy || newHealth === ''}
                    onClick={() => setAsk('health')}
                  >
                    Correct…
                  </button>
                </div>
              </div>

              <div className="actions">
                {data.tree.status === 'dead' ? (
                  <button type="button" className="btn" disabled={busy} onClick={() => setAsk('reopen')}>
                    Reopen this tree…
                  </button>
                ) : (
                  <button type="button" className="btn btn-danger-outline" disabled={busy} onClick={() => setAsk('close')}>
                    Confirm this tree has died…
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busy || data.missedSummary.open === 0}
                  onClick={() => setAsk('forgive')}
                >
                  Forgive {plural(data.missedSummary.open, 'overdue month')}…
                </button>
              </div>
              {data.missedSummary.open === 0 && (
                <p className="muted small">Nothing to forgive: this tree has no overdue periods.</p>
              )}
            </div>
          </section>

          <ReasonDialog
            open={ask === 'reject'}
            title="Reject this check-in?"
            description={
              <>
                <p>The member sees this reason, so keep it short and kind.</p>
                <p className="warn-text">
                  A rejected check-in uses up that month&apos;s check-in for this tree.
                </p>
              </>
            }
            confirmLabel="Reject"
            danger
            onCancel={() => setAsk(null)}
            onConfirm={async (reason) => {
              setAsk(null);
              await decide('reject', reason);
            }}
          />

          <ReasonDialog
            open={ask === 'reject-tree'}
            title={data.tree.origin === 'existing' ? 'Reject this registration?' : 'Reject this tree?'}
            description={
              <>
                <p>The member sees this reason, so keep it short and kind.</p>
                {data.tree.duplicateOfTreeId && (
                  <p className="warn-text">
                    If you are rejecting it as a tree we already have, say so: they can check in on the tree
                    they already registered instead, and that is what they should do next.
                  </p>
                )}
              </>
            }
            confirmLabel="Reject"
            danger
            onCancel={() => setAsk(null)}
            onConfirm={async (reason) => {
              setAsk(null);
              await decideTree(data.tree.$id, 'reject', reason);
            }}
          />

          <ReasonDialog
            open={ask === 'close'}
            title="Confirm this tree has died?"
            description={
              <>
                <p>
                  This closes the tree to further check-ins and earning. It is the only thing that marks a tree
                  dead — a model calling a photo &quot;possibly dead&quot; never does.
                </p>
                <p>
                  Credits the member already earned stay theirs. They were paid for observations that really
                  happened.
                </p>
                <p className="muted">You can reopen the tree afterwards if this turns out to be wrong.</p>
              </>
            }
            label="What did you see? The member reads this."
            confirmLabel="Confirm death"
            danger
            onCancel={() => setAsk(null)}
            onConfirm={async (reason) => {
              setAsk(null);
              await run('Closing the tree', async () => {
                await api.call('/admin/tree/close', { treeId: data.tree.$id, reason });
                return 'Tree closed. The member has been told.';
              });
            }}
          />

          <ReasonDialog
            open={ask === 'reopen'}
            title="Put this tree back in tracking?"
            description={
              <p>
                It returns to the standing its missed periods imply, not straight to alive: reopening does not
                mean anybody has seen the tree.
              </p>
            }
            label="Why are you reopening it?"
            confirmLabel="Reopen"
            onCancel={() => setAsk(null)}
            onConfirm={async (reason) => {
              setAsk(null);
              await run('Reopening the tree', async () => {
                const out = await api.call<{ status: string }>('/admin/tree/close', {
                  treeId: data.tree.$id,
                  reason,
                  reopen: true,
                });
                return `Tree reopened as ${humanise(out.status).toLowerCase()}.`;
              });
            }}
          />

          <ReasonDialog
            open={ask === 'forgive'}
            title={`Forgive ${plural(data.missedSummary.open, 'overdue month')}?`}
            description={
              <>
                <p>
                  This clears {data.missedSummary.openPeriodKeys.map(periodKeyLabel).join(', ') || 'the overdue months'}{' '}
                  so the tree stops being treated as neglected.
                </p>
                <p className="warn-text">
                  It pays nothing. Those months earn no credits, because no observation was made. Nobody is
                  compensated by this.
                </p>
                <p className="muted">For a check-in that was genuinely impossible — a flood, a hospital stay, a bug of ours.</p>
              </>
            }
            label="Why are you clearing these? The member reads this."
            confirmLabel="Clear, paying nothing"
            onCancel={() => setAsk(null)}
            onConfirm={async (reason) => {
              setAsk(null);
              await run('Clearing the overdue months', async () => {
                const out = await api.call<{ cleared: number; credits: number }>('/admin/tree/forgive', {
                  treeId: data.tree.$id,
                  reason,
                });
                return `Cleared ${plural(out.cleared, 'overdue month')}. ${out.credits} credits paid.`;
              });
            }}
          />

          <ReasonDialog
            open={ask === 'health'}
            title={`Record this tree as ${healthLabel(newHealth).toLowerCase()}?`}
            description={
              <>
                <p>
                  Changing from <strong>{healthLabel(data.tree.healthStatus)}</strong> to{' '}
                  <strong>{healthLabel(newHealth)}</strong>. The record will show a person made this call, not a
                  model.
                </p>
                {newHealth === 'leafless_dormant' && (
                  <p>
                    Leafless is a living tree out of season. It earns its check-ins like any other condition,
                    and nothing about this tree goes to review for it.
                  </p>
                )}
                <p className="muted">
                  This is only the condition on record. It does not close the tree or change what it has earned.
                </p>
              </>
            }
            label="What did you see?"
            confirmLabel="Save condition"
            onCancel={() => setAsk(null)}
            onConfirm={async (note) => {
              setAsk(null);
              await run('Correcting the condition', async () => {
                await api.call('/admin/tree/health', {
                  treeId: data.tree.$id,
                  healthStatus: newHealth,
                  note,
                });
                return `Recorded as ${healthLabel(newHealth).toLowerCase()}.`;
              });
            }}
          />
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function Heading({ d }: { d: Dossier }) {
  const t = d.tree;
  const existing = t.origin === 'existing';
  return (
    <section aria-labelledby="who">
      <div className="card">
        <div className="review-head">
          <h2 id="who">{t.nickname || t.speciesName || 'Tree'}</h2>
          <Pill value={t.status} />
          <Pill value={existing ? 'already standing' : 'planted'} tone="info" />
          {d.focus && <Pill value={`reviewing ${d.focus.monthKey}`} tone="info" />}
          <span className={toneClass(healthTone(t.healthStatus))}>{healthLabel(t.healthStatus)}</span>
        </div>
        <p className="muted">
          {t.nickname ? `${t.speciesName} · ` : ''}
          {t.addressLabel || 'no address recorded'} ·{' '}
          {existing
            ? `registered ${formatDate(t.registeredAt ?? t.plantedAt)}`
            : `planted ${formatDate(t.plantedAt)}`}
          {t.maturity ? ` · ${maturityLabel(t.maturity).toLowerCase()} in the photo` : ''} ·{' '}
          <span className="mono">{shortId(t.$id, 12)}</span>
        </p>
        {t.status === 'dead' && (
          <div className="error-box" role="status">
            Closed {formatDate(t.closedAt)}
            {t.closedReason ? `: ${t.closedReason}` : ''}. Credits already earned stay with the member.
          </div>
        )}
        <dl className="facts">
          <dt>Check-ins approved</dt>
          <dd>{t.verificationCount} of {t.vestingMonths ?? 12} vesting months</dd>
          <dt>Credits vested</dt>
          <dd>{compactNumber(t.creditsVested)}</dd>
          <dt>Standing</dt>
          <dd>{overdueLabel(d.missedSummary.open)}</dd>
        </dl>
      </div>
    </section>
  );
}

/**
 * How this tree joined the programme, and what the photographs said about it.
 *
 * Stated on every tree rather than only on a registered one: "planted by the
 * member" is the fact that explains why that one was paid a planting credit and
 * this one was not.
 */
function Registration({ d }: { d: Dossier }) {
  const t = d.tree;
  const existing = t.origin === 'existing';
  const baselines = baselinePanels(t, existing ? 'Registration' : 'Planting');

  return (
    <section aria-labelledby="registration">
      <h2 id="registration">How this tree joined</h2>
      <dl className="facts">
        <dt>Workflow</dt>
        <dd>
          {originLabel(t.origin)}
          <span className="muted">
            {existing
              ? ' · the registration earned no credits, by design'
              : ' · the planting earned the planting credit'}
          </span>
        </dd>
        <dt>Earning from here</dt>
        <dd>
          The same monitoring credit per approved check-in as every other tree, whichever workflow it came
          through.
        </dd>
        <dt>Age in the photograph</dt>
        <dd>
          {maturityLabel(t.maturity)}
          <span className="muted"> · what the model read from the photo, not a measured age</span>
        </dd>
        <dt>Species</dt>
        <dd>
          {t.speciesName || '—'}
          <span className="muted"> · chosen by the member</span>
          {t.speciesObserved && (
            <div className="muted small">
              The model saw {t.speciesObserved}
              {typeof t.speciesConfidence === 'number' && t.speciesConfidence > 0
                ? ` · confidence ${percent(t.speciesConfidence)}`
                : ''}
              {t.speciesObserved !== t.speciesName
                ? '. Recorded beside the member’s choice, not over it — a wrong species inflates this tree’s CO₂ for its whole life.'
                : ''}
            </div>
          )}
        </dd>
        {existing && (
          <>
            <dt>Registered</dt>
            <dd>{formatDate(t.registeredAt ?? t.plantedAt)}</dd>
          </>
        )}
      </dl>

      {baselines.length > 1 && (
        <>
          <h3 className="sub">Baseline views ({baselines.length})</h3>
          <p className="muted lead">
            Identity rests on these. A full-grown tree photographed from one side is genuinely hard to
            recognise from the other, so a registration records several angles.
          </p>
          <div className="photo-compare">
            {baselines.map((p) => (
              <figure key={p.key}>
                {/* Parsed from the comma-joined field: handing the raw string to
                    a photo component asks /admin/photo for a file called "a,b". */}
                <Photo bucketId={d.photos.bucketId} fileId={p.fileId} alt={`${p.title}: ${t.speciesName}`} />
                <figcaption>
                  <strong>{p.title}</strong>
                  <span className="muted small">{p.caption}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * "Are these two the same tree?" — the question a held registration asks.
 *
 * The dossier route carries the candidate's id but not its photographs, so the
 * candidate's own dossier is read for them. Two trunks cannot occupy one spot,
 * but the programme accepts GPS fixes to 20 m, so the distance alone decides
 * nothing: the photographs are the evidence, which is why they are the thing
 * this section leads with.
 */
function DuplicateCheck({ d }: { d: Dossier }) {
  const treeId = d.tree.duplicateOfTreeId ?? '';
  const { data: other, error, loading } = useLoad(
    () => (treeId ? api.call<Dossier>('/admin/tree/dossier', { treeId }) : Promise.resolve(null)),
    [treeId],
  );

  if (!treeId) return null;
  const review = duplicateReview(d.tree, other?.tree);

  return (
    <section aria-labelledby="duplicate">
      <h2 id="duplicate">Is this a tree we already have?</h2>
      <div className="error-box" role="alert">
        This registration was held because a tree already on the books nearby may be the same tree. Approving
        a second registration of one tree pays the monitoring credit twice every month from now on.
      </div>
      <dl className="facts">
        <dt>Distance apart</dt>
        <dd>
          {review.distanceM === null ? (
            <span className="muted">one of the two positions was not recorded</span>
          ) : (
            <>
              {Math.round(review.distanceM)} m
              <span className="muted">
                {' '}
                · between the two recorded positions. A GPS fix is accepted up to 20 m out, so two honest
                registrations of one tree can read this far apart.
              </span>
            </>
          )}
        </dd>
        <dt>Comparison confidence</dt>
        <dd>
          {review.confidence > 0 ? percent(review.confidence) : <span className="muted">no comparison recorded</span>}
        </dd>
        <dt>The other tree</dt>
        <dd>
          <Link to={`/trees/${treeId}`}>Open its full record</Link>
          <span className="muted mono small"> · {shortId(treeId, 12)}</span>
          {other?.tree && (
            <div className="muted small">
              {other.tree.nickname || other.tree.speciesName} · {humanise(other.tree.status)} ·{' '}
              {other.tree.ownerId === d.tree.ownerId
                ? 'the same member owns it'
                : 'a different member owns it'}
            </div>
          )}
        </dd>
      </dl>
      <p className="caveat">{IDENTITY_CAVEAT}</p>

      {error && <ErrorBox message={`The tree it may duplicate could not be loaded. ${error}`} />}
      {loading && !other && <Spinner label="Loading the other tree" />}

      <div className="photo-compare">
        {review.subject.map((p) => (
          <figure key={p.key}>
            <Photo bucketId={d.photos.bucketId} fileId={p.fileId} alt={`${p.title}: ${d.tree.speciesName}`} />
            <figcaption>
              <strong>{p.title}</strong>
              <span className="muted small">{p.caption}</span>
            </figcaption>
          </figure>
        ))}
        {review.candidate.map((p) => (
          <figure key={p.key}>
            <Photo
              bucketId={d.photos.bucketId}
              fileId={p.fileId}
              alt={`${p.title}: ${other?.tree.speciesName ?? 'tree'}`}
            />
            <figcaption>
              <strong>{p.title}</strong>
              <span className="muted small">{p.caption}</span>
            </figcaption>
          </figure>
        ))}
      </div>
      {/* Only once the other tree has actually arrived: after a failed load the
          reason there are no photographs is the failure, and saying the tree
          has none would be a different and untrue statement. */}
      {other && !error && review.candidate.length === 0 && (
        <Empty
          title="No baseline photograph on the tree it may duplicate."
          hint="Nothing to compare against here. The distance and the member's other trees are what is left to go on."
        />
      )}
      {d.tree.status === 'pending_review' ? (
        <p className="muted small">
          Decide it at the top of this page, or from the review queue. Rejecting tells the member the tree is
          already registered; approving accepts that these are two different trees.
        </p>
      ) : (
        <p className="muted small">
          Already decided: this tree is {humanise(d.tree.status).toLowerCase()}. The question is kept on the
          record because the answer is what the decision rested on.
        </p>
      )}
    </section>
  );
}

function Photos({ d }: { d: Dossier }) {
  const panels = photoComparison(d.photos, d.tree.origin);
  return (
    <section aria-labelledby="photos">
      <h2 id="photos">The photographs</h2>
      {panels.length === 0 ? (
        <Empty title="No photos on this tree." />
      ) : (
        <div className="photo-compare">
          {panels.map((p) => (
            <figure key={p.key}>
              <Photo bucketId={d.photos.bucketId} fileId={p.fileId} alt={`${p.title}: ${d.tree.speciesName}`} />
              <figcaption>
                <strong>{p.title}</strong>
                {p.comparedTo && <span className="small">What the AI compared against</span>}
                <span className="muted small">{p.caption}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}

function Assessments({ d }: { d: Dossier }) {
  // The focused check-in carries the assessment of the photo under review; with
  // no check-in focused, the tree carries the last one made about it.
  const f = d.focus;
  const verdict = f ? f.identityVerdict : d.tree.identityVerdict;
  const confidence = f ? f.identityConfidence : d.tree.identityConfidence;
  const health = f ? f.healthStatus : d.tree.healthStatus;
  const identityNotes = explainIdentityEvidence(f?.identityEvidence);
  const healthNotes = evidenceNotes(f?.healthEvidence);
  const screenNotes = explainVerdict(f ? f.aiVerdict : d.tree.aiVerdict);

  return (
    <section aria-labelledby="ai">
      <h2 id="ai">What the AI said</h2>
      <div className="two-col">
        <div className={panelClass(identityTone(verdict))}>
          <div className="ai-head">
            <strong>Photo comparison</strong>
            <Pill value={identityShort(verdict)} tone={identityTone(verdict)} />
            <span className="muted">
              {verdict ? `confidence ${percent(confidence)}` : 'no comparison on record'}
              {f?.identityModel ? ` · ${f.identityModel}` : ''}
            </span>
          </div>
          <p className="small">{identityLabel(verdict)}</p>
          {/* Said on every identity panel that has a verdict, because a
              reviewer skimming must not be able to read one as an
              identification of the tree. */}
          {verdict && <p className="caveat">{IDENTITY_CAVEAT}</p>}
          {/* What the verdict did to the submission. There is no tier that
              passes quietly any more, and a reviewer approving an uncertain
              comparison should know they are making the call the rule asks
              for rather than overriding one. */}
          {identityHoldNote(verdict) && <p className="muted small">{identityHoldNote(verdict)}</p>}
          {identityNotes.length > 0 && (
            <ul className="ai-list">
              {identityNotes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
          {f?.comparedToFileId && (
            <p className="muted small">
              Compared against{' '}
              {plural(comparedFileIds(f.comparedToFileId).length, 'earlier photo')} of this tree, marked above.
            </p>
          )}
        </div>

        <div className={panelClass(healthTone(health))}>
          <div className="ai-head">
            <strong>Condition</strong>
            <span className={toneClass(healthTone(health))}>{healthLabel(health)}</span>
            <span className="muted">
              {f
                ? healthSourceNote(checkInHealthSource(f), f.healthConfidence)
                : healthSourceNote(d.tree.healthSource, d.tree.healthConfidence)}
            </span>
          </div>
          {/* Only while the tree is still open: once it is closed the condition
              stays dead_suspected, and repeating the request to look would
              point at a decision that has already been made. */}
          {health === 'dead_suspected' && d.tree.status !== 'dead' && (
            <p className="caveat">
              A request for a person to look, not a finding. Only confirming the death below marks this tree
              dead. Before you do, check whether the tree is merely leafless: out of season that is what a
              living tree looks like, and the correction is one button below.
            </p>
          )}
          {health === 'leafless_dormant' && (
            <p className="muted small">
              Bare of leaves but alive, which is the normal winter and dry-season state. This condition earns
              and sends nothing to review — unlike a suspected death, which it is deliberately not.
            </p>
          )}
          {healthNotes.length > 0 && (
            <ul className="ai-list">
              {healthNotes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
          <dl className="facts">
            {f?.userCondition && (
              <>
                <dt>Member reported</dt>
                <dd>{healthLabel(f.userCondition)}</dd>
              </>
            )}
            {f?.conditionNote && (
              <>
                <dt>Their note</dt>
                <dd>{f.conditionNote}</dd>
              </>
            )}
            {/* What the photographs showed about size, beside the height the
                member typed in. The two disagreeing is worth seeing. */}
            {f?.growthObserved && (
              <>
                <dt>Size in the photo</dt>
                <dd>{growthLabel(f.growthObserved)}</dd>
              </>
            )}
            {f?.maturity && (
              <>
                <dt>Age in the photo</dt>
                <dd>{maturityLabel(f.maturity)}</dd>
              </>
            )}
            {f?.growthNote && (
              <>
                <dt>Growth note</dt>
                <dd>{f.growthNote}</dd>
              </>
            )}
            {d.tree.healthAssessedAt && (
              <>
                <dt>Recorded</dt>
                <dd>
                  {formatDate(d.tree.healthAssessedAt)}
                  {d.tree.healthSource ? ` by ${humanise(d.tree.healthSource).toLowerCase()}` : ''}
                </dd>
              </>
            )}
          </dl>
        </div>
      </div>

      {screenNotes.length > 0 && (
        <div className="ai">
          <div className="ai-head">
            <strong>Photo check</strong>
            <span className="muted"> confidence {percent(f ? f.aiConfidence : d.tree.aiConfidence)}</span>
          </div>
          <ul className="ai-list">
            {screenNotes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      {f?.rejectReason && (
        <div className="ai ai-none">
          <strong>Held or rejected because</strong>
          <ul className="ai-list">
            {explainReasons(f.rejectReason).map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Where({ d }: { d: Dossier }) {
  const f = d.focus;
  const treeLink = mapsUrl(d.tree.lat, d.tree.lng);
  const shotLink = f ? mapsUrl(f.lat, f.lng) : null;

  return (
    <section aria-labelledby="where">
      <h2 id="where">Where</h2>
      <dl className="facts">
        <dt>Registered position</dt>
        <dd>
          {/* Guarded rather than assumed: one row missing a coordinate must not
              blank the whole review surface. */}
          {typeof d.tree.lat === 'number' && typeof d.tree.lng === 'number' ? (
            <span className="mono">{d.tree.lat.toFixed(5)}, {d.tree.lng.toFixed(5)}</span>
          ) : (
            <span className="muted">no position recorded</span>
          )}
          {typeof d.tree.accuracyM === 'number' && d.tree.accuracyM > 0 && (
            <span className="muted"> · ±{Math.round(d.tree.accuracyM)} m when registered</span>
          )}
          {treeLink && (
            <>
              {' · '}
              <a href={treeLink} target="_blank" rel="noreferrer noopener">Open on map</a>
            </>
          )}
        </dd>
        {d.tree.addressLabel && (
          <>
            <dt>Address given</dt>
            <dd>{d.tree.addressLabel}</dd>
          </>
        )}
        {f && (
          <>
            <dt>This submission</dt>
            <dd>
              {typeof f.lat === 'number' && typeof f.lng === 'number' ? (
                <span className="mono">{f.lat.toFixed(5)}, {f.lng.toFixed(5)}</span>
              ) : (
                <span className="muted">no position recorded</span>
              )}
              {shotLink && (
                <>
                  {' · '}
                  <a href={shotLink} target="_blank" rel="noreferrer noopener">Open on map</a>
                </>
              )}
            </dd>
            <dt>GPS accuracy</dt>
            <dd>{typeof f.accuracyM === 'number' ? `±${Math.round(f.accuracyM)} m` : '—'}</dd>
            <dt>Distance from the tree</dt>
            <dd>
              {typeof f.distanceM === 'number' ? `${Math.round(f.distanceM)} m` : '—'}
              {typeof f.accuracyM === 'number' && typeof f.distanceM === 'number' && f.accuracyM > f.distanceM && (
                <span className="muted"> · within the reading&apos;s own error</span>
              )}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function Tracking({ d }: { d: Dossier }) {
  const t = d.tree;
  const f = d.focus;
  return (
    <section aria-labelledby="track">
      <h2 id="track">Keeping up</h2>
      <dl className="facts">
        <dt>Standing</dt>
        <dd>{overdueLabel(d.missedSummary.open)}</dd>
        <dt>Missed periods</dt>
        <dd>
          {d.missedSummary.total} lifetime · {d.missedSummary.open} still open
          {t.consecutiveMisses > 0 && ` · ${t.consecutiveMisses} in a row now`}
        </dd>
        <dt>Recoveries</dt>
        <dd>
          {plural(t.recoveryCount ?? 0, 'recovery', 'recoveries')}
          {t.lastRecoveredAt ? ` · last ${formatDate(t.lastRecoveredAt)}` : ''}
        </dd>
        <dt>Last approved photo</dt>
        <dd>{t.lastApprovedAt ? `${formatDate(t.lastApprovedAt)} (${timeAgo(t.lastApprovedAt)})` : 'none yet'}</dd>
        <dt>Last submission</dt>
        <dd>{t.lastVerifiedAt ? `${formatDate(t.lastVerifiedAt)} (${timeAgo(t.lastVerifiedAt)})` : 'none yet'}</dd>
        {f && (
          <>
            <dt>This check-in</dt>
            <dd>
              {checkInKindLabel(f.kind)}
              {f.isLate ? ' · after the window closed' : ''}
              {f.periodKey ? ` · answers ${periodKeyLabel(f.periodKey)}` : ''}
              {(f.missedPeriodsBefore ?? 0) > 0 && ` · ${f.missedPeriodsBefore} already missed when it arrived`}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function Heights({ d }: { d: Dossier }) {
  const series = heightSeries(d.heightHistory);
  if (series.months.length === 0) {
    return (
      <section aria-labelledby="heights">
        <h2 id="heights">Height</h2>
        <Empty title="No approved height readings yet." hint="A height on a held check-in is not counted here." />
      </section>
    );
  }
  const latest = series.values[series.values.length - 1];
  const first = series.values[0];
  return (
    <section aria-labelledby="heights">
      <h2 id="heights">Height</h2>
      <MonthBars
        title="Height (cm), approved readings only"
        months={series.months}
        values={series.values}
        unit="cm"
        color="var(--info)"
        // A sum of monthly heights would be meaningless; the useful figure is
        // where the tree is now against where it started.
        summary={`${latest} cm now, from ${first} cm · ${plural(series.months.length, 'reading')}`}
      />
    </section>
  );
}

function MissedPeriods({ d }: { d: Dossier }) {
  const { open, recovered } = splitMissedPeriods(d.missedPeriods);
  return (
    <div className="two-col">
      <section aria-labelledby="overdue">
        <h2 id="overdue">Overdue months</h2>
        {open.length === 0 ? (
          <Empty title="Nothing overdue." />
        ) : (
          <PeriodTable rows={open} label="Overdue months" recovered={false} />
        )}
      </section>
      <section aria-labelledby="recovered">
        <h2 id="recovered">Recovered months</h2>
        {recovered.length === 0 ? (
          <Empty title="No recoveries yet." />
        ) : (
          <PeriodTable rows={recovered} label="Recovered months" recovered />
        )}
      </section>
    </div>
  );
}

function PeriodTable({ rows, label, recovered }: { rows: MissedPeriod[]; label: string; recovered: boolean }) {
  return (
    <div className="table-wrap">
      <table aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Period</th>
            <th scope="col" className="num">Run</th>
            <th scope="col">{recovered ? 'Recovered' : 'Noticed'}</th>
            <th scope="col">Tree moved to</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.$id}>
              <th scope="row">{periodKeyLabel(m.periodKey)}</th>
              <td className="num">{m.consecutiveIndex ?? 1}</td>
              <td>{formatDate(recovered ? m.recoveredAt : m.detectedAt)}</td>
              <td>{m.treeStatusAfter ? <Pill value={m.treeStatusAfter} /> : <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Member({ d }: { d: Dossier }) {
  const o = d.owner;
  return (
    <section aria-labelledby="member">
      <h2 id="member">The member</h2>
      {!o ? (
        <Empty title="This tree's owner no longer has a profile." hint={`Owner id ${d.tree.ownerId}`} />
      ) : (
        <div className="card">
          <p className="who">
            <strong>{o.name || 'Unnamed member'}</strong>
            {o.email && <span className="muted"> · {o.email}</span>}
            {o.isBanned && <> · <Pill value="suspended" tone="bad" /></>}
          </p>
          {o.isBanned && (
            <div className="error-box" role="alert">
              This account is suspended. Approving a check-in will fail until you restore it on the Members
              page.
            </div>
          )}
          <dl className="facts">
            <dt>Trust score</dt>
            <dd className={o.trustScore !== null && o.trustScore < 60 ? 'bad' : undefined}>
              {o.trustScore ?? '—'}
            </dd>
            <dt>Trees</dt>
            <dd>{o.treesAlive} alive of {o.treesPlanted} planted</dd>
            <dt>Streak</dt>
            <dd>{plural(o.streakCount, 'month')}</dd>
            <dt>Credits earned</dt>
            <dd>{compactNumber(o.creditsLifetime)} lifetime</dd>
            <dt>Member id</dt>
            <dd className="mono">{o.userId}</dd>
          </dl>
          <div className="actions">
            <Link to="/users" className="btn btn-small">Open Members</Link>
          </div>
        </div>
      )}
    </section>
  );
}

function MemberFlags({ d }: { d: Dossier }) {
  return (
    <section aria-labelledby="flags">
      <h2 id="flags">
        Fraud flags{' '}
        {d.unresolvedFlags > 0 && <span className="bad">· {d.unresolvedFlags} unresolved</span>}
      </h2>
      {d.flags.length === 0 ? (
        <Empty title="No flags against this member." />
      ) : (
        <div className="table-wrap">
          <table aria-label="Fraud flags for this member">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Severity</th>
                <th scope="col">Detail</th>
                <th scope="col">When</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {d.flags.map((f) => (
                <tr key={f.$id}>
                  <th scope="row">{humanise(f.kind)}</th>
                  <td><Pill value={f.severity} /></td>
                  <td className="small">{f.detail || '—'}</td>
                  <td>{formatDate(f.createdAt)}</td>
                  <td>
                    {f.resolved ? (
                      <span className="muted small">Resolved{f.resolution ? `: ${f.resolution}` : ''}</span>
                    ) : (
                      <Pill value="open" tone="warn" />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CheckinRecord({ d }: { d: Dossier }) {
  const groups = verificationGroups(d.verifications);
  return (
    <section aria-labelledby="record">
      <h2 id="record">Every check-in</h2>
      <p className="muted lead">
        {d.counts.approved} approved · {d.counts.held} waiting · {d.counts.rejected} rejected ·{' '}
        {plural(d.counts.recoveries, 'recovery', 'recoveries')} among them
      </p>
      {d.verifications.length === 0 ? (
        <Empty title="No check-ins on this tree yet." />
      ) : (
        <>
          <RecordTable title="Waiting for review" rows={groups.held} treeId={d.tree.$id} focusId={d.focus?.$id} />
          <RecordTable title="Approved" rows={groups.approved} treeId={d.tree.$id} focusId={d.focus?.$id} />
          <RecordTable title="Rejected" rows={groups.rejected} treeId={d.tree.$id} focusId={d.focus?.$id} />
          <RecordTable title="Other" rows={groups.other} treeId={d.tree.$id} focusId={d.focus?.$id} />
        </>
      )}
    </section>
  );
}

function RecordTable({
  title,
  rows,
  treeId,
  focusId,
}: {
  title: string;
  rows: Verification[];
  treeId: string;
  focusId?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <>
      <h3 className="sub">{title} ({rows.length})</h3>
      <div className="table-wrap">
        <table aria-label={`${title} check-ins`}>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Kind</th>
              <th scope="col">Photo comparison</th>
              <th scope="col">Condition</th>
              <th scope="col" className="num">Distance</th>
              <th scope="col" className="num">Height</th>
              <th scope="col" className="num">Credits</th>
              <th scope="col">Submitted</th>
              <th scope="col">Photo</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.$id}>
                <th scope="row">
                  {v.$id === focusId ? (
                    <>
                      {v.monthKey} <Pill value="reviewing" tone="info" />
                    </>
                  ) : (
                    <Link to={`/trees/${treeId}?v=${v.$id}`}>{v.monthKey}</Link>
                  )}
                  {v.rejectReason && <div className="muted small">{explainReasons(v.rejectReason).join('. ')}</div>}
                </th>
                <td>
                  {checkInKindLabel(v.kind)}
                  {v.isLate && v.kind !== 'late' && <div className="muted small">late</div>}
                </td>
                <td>
                  {v.identityVerdict ? (
                    <>
                      <Pill value={identityShort(v.identityVerdict)} tone={identityTone(v.identityVerdict)} />
                      <div className="muted small">evidence only · {percent(v.identityConfidence)}</div>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  <span className={toneClass(healthTone(v.healthStatus))}>{healthLabel(v.healthStatus)}</span>
                  {v.growthObserved && <div className="muted small">{growthLabel(v.growthObserved)}</div>}
                </td>
                <td className="num">{typeof v.distanceM === 'number' ? `${Math.round(v.distanceM)} m` : '—'}</td>
                <td className="num">{v.heightCm ? `${v.heightCm} cm` : '—'}</td>
                <td className="num">{v.creditsAwarded}</td>
                <td>{formatDate(v.verifiedAt)}</td>
                <td><PhotoButton fileId={v.photoFileId} label={`Check-in photo ${v.monthKey}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Credits({ d }: { d: Dossier }) {
  return (
    <section aria-labelledby="credits">
      <h2 id="credits">Credits this tree has moved</h2>
      <p className="muted lead">
        From the ledger itself, not the counter on the tree. The idempotency key is what stops a second
        approval paying for the same month twice.
      </p>
      {d.credits.entries.length === 0 ? (
        <Empty title="Nothing has been paid on this tree." />
      ) : (
        <div className="table-wrap">
          <table aria-label="Credit movements for this tree">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col" className="num">Credits</th>
                <th scope="col">Source</th>
                <th scope="col">Note</th>
                <th scope="col">Idempotency key</th>
              </tr>
            </thead>
            <tbody>
              {d.credits.entries.map((e) => (
                <tr key={e.idempotencyKey || `${e.occurredAt}-${e.delta}`}>
                  <td>{formatDate(e.occurredAt)}</td>
                  <td className={`num${e.delta < 0 ? ' bad' : ''}`}>{e.delta > 0 ? `+${e.delta}` : e.delta}</td>
                  <td>{humanise(e.source)}</td>
                  <td className="small">{e.note || '—'}</td>
                  <td className="mono small">{e.idempotencyKey || '—'}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Total</th>
                <td className="num">{compactNumber(d.credits.total)}</td>
                <td colSpan={3} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
