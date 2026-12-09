import { Link } from 'react-router-dom';

import { InlineBar } from '../charts';
import { api } from '../lib/appwrite';
import { compactNumber, formatMass, healthLabel, ms, plural, share } from '../lib/format';
import { healthBreakdown } from '../lib/tracking';
import type { Stats } from '../lib/types';
import { ErrorBox, PageHeader, Spinner, useLoad } from '../ui';

function Tile({ label, value, hint, to, tone }: { label: string; value: string; hint?: string; to?: string; tone?: 'warn' }) {
  const body = (
    <>
      <span className="tile-label">{label}</span>
      <span className={`tile-value${tone ? ` tile-${tone}` : ''}`}>{value}</span>
      {hint && <span className="tile-hint">{hint}</span>}
    </>
  );
  return to ? (
    <Link to={to} className="tile tile-link">
      {body}
    </Link>
  ) : (
    <div className="tile">{body}</div>
  );
}

/** The health spread as a share of every tree, worst condition first. */
function Conditions({ s }: { s: Stats }) {
  const rows = healthBreakdown(s.tracking);
  const peak = Math.max(1, ...rows.map((r) => r.count));

  return (
    <div className="table-wrap">
      <table aria-label="Trees by condition">
        <thead>
          <tr>
            <th scope="col">Condition</th>
            <th scope="col" className="num">Trees</th>
            <th scope="col" className="num">Share</th>
            <th scope="col"><span className="sr-only">Compared</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.status || 'unassessed'}>
              <th scope="row">{healthLabel(r.status)}</th>
              <td className="num">{compactNumber(r.count)}</td>
              <td className="num">{share(r.count, s.trees.total)}</td>
              <td className="bar-cell">
                <InlineBar value={r.count} max={peak} label={`${healthLabel(r.status)}: ${r.count} trees`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Dashboard() {
  const { data: s, error, loading, reload } = useLoad(() => api.call<Stats>('/admin/stats'), []);

  return (
    <>
      <PageHeader title="Dashboard">
        <button type="button" className="btn" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </PageHeader>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !s && <Spinner label="Loading the numbers" />}

      {s && (
        <>
          <section aria-labelledby="needs">
            <h2 id="needs">Needs attention</h2>
            <div className="tiles">
              <Tile
                label="Review queue"
                value={compactNumber(s.queue.trees + s.queue.verifications)}
                hint={`${plural(s.queue.trees, 'tree')} · ${plural(s.queue.verifications, 'check-in')}${
                  s.tracking?.registrationsAwaitingReview
                    ? ` · ${s.tracking.registrationsAwaitingReview} of the trees registered, not planted`
                    : ''
                }`}
                to="/queue"
                tone={s.queue.trees + s.queue.verifications > 0 ? 'warn' : undefined}
              />
              <Tile label="Open feedback" value={compactNumber(s.open.feedback)} to="/feedback" tone={s.open.feedback > 0 ? 'warn' : undefined} />
              <Tile label="Unresolved flags" value={compactNumber(s.open.flags)} to="/flags" tone={s.open.flags > 0 ? 'warn' : undefined} />
              <Tile label="Pending redemptions" value={compactNumber(s.open.redemptions)} to="/redemptions" tone={s.open.redemptions > 0 ? 'warn' : undefined} />
            </div>
          </section>

          <section aria-labelledby="community">
            <h2 id="community">Community</h2>
            <div className="tiles">
              <Tile label="Members" value={compactNumber(s.users.total)} hint={`${s.users.banned} suspended`} to="/users" />
              <Tile label="Trees" value={compactNumber(s.trees.total)} hint={`${s.trees.byStatus.alive ?? 0} alive`} to="/trees" />
              <Tile label="Check-ins" value={compactNumber(s.verifications.total)} hint={`${s.verifications.byStatus.approved ?? 0} approved`} to="/trees" />
              <Tile
                label="Credits issued"
                value={compactNumber(s.credits.lifetimeIssued)}
                hint={`${compactNumber(s.credits.spent)} spent${s.credits.approximate ? ' · approximate' : ''}`}
              />
              <Tile
                label="CO₂ credited"
                value={formatMass(s.co2.offsetGrams)}
                hint={`species estimate${s.co2.approximate ? ' · approximate' : ''}`}
              />
            </div>
          </section>

          {/* Guarded rather than assumed: a panel deployed ahead of the
              function would otherwise blank the whole dashboard. */}
          {s.tracking && (
            <>
              <section aria-labelledby="tracking">
                <h2 id="tracking">Tree tracking</h2>
                <div className="tiles">
                  <Tile label="Alive" value={compactNumber(s.tracking.alive)} to="/trees" />
                  <Tile
                    label="Overdue"
                    value={compactNumber(s.tracking.overdue)}
                    hint={`${s.tracking.atRisk} at risk · ${s.tracking.missed} missed`}
                    to="/trees"
                    tone={s.tracking.overdue > 0 ? 'warn' : undefined}
                  />
                  <Tile
                    label="Open missed periods"
                    value={compactNumber(s.tracking.missedPeriods.open)}
                    hint={`${compactNumber(s.tracking.missedPeriods.recovered)} of ${compactNumber(s.tracking.missedPeriods.total)} recovered`}
                    to="/trees"
                  />
                  <Tile
                    label="Recoveries waiting"
                    value={compactNumber(s.tracking.recoveriesAwaitingReview)}
                    hint="check-ins closing a gap"
                    to="/queue"
                    tone={s.tracking.recoveriesAwaitingReview > 0 ? 'warn' : undefined}
                  />
                  <Tile label="Closed as dead" value={compactNumber(s.tracking.dead)} hint="each one an admin decision" to="/trees" />
                  <Tile
                    label="Check-ins on time"
                    value={compactNumber(s.tracking.byCheckInKind.on_time)}
                    hint={`${s.tracking.byCheckInKind.late} late · ${s.tracking.byCheckInKind.recovery} recoveries`}
                  />
                </div>
              </section>

              <section aria-labelledby="origins">
                <h2 id="origins">How the trees joined</h2>
                <p className="muted lead">
                  Two workflows, counted apart. Planting a sapling earns a credit; registering a tree that was
                  already standing earns <strong>nothing</strong> for the registration. After that the two are
                  identical — every approved check-in earns the same monitoring credit whichever way the tree
                  joined, and that is where an existing tree is paid for.
                </p>
                <div className="tiles">
                  <Tile
                    label="Planted"
                    value={compactNumber(s.tracking.byOrigin?.planted ?? 0)}
                    hint="the member planted it"
                    to="/trees"
                  />
                  <Tile
                    label="Already standing"
                    value={compactNumber(s.tracking.byOrigin?.existing ?? 0)}
                    hint="registered, paid nothing to register"
                    to="/trees"
                  />
                  <Tile
                    label="Registrations waiting"
                    value={compactNumber(s.tracking.registrationsAwaitingReview ?? 0)}
                    hint="existing trees held for a person, any reason"
                    to="/queue"
                    tone={(s.tracking.registrationsAwaitingReview ?? 0) > 0 ? 'warn' : undefined}
                  />
                </div>
              </section>

              <section aria-labelledby="condition">
                <h2 id="condition">Condition of the trees</h2>
                <p className="muted lead">
                  What the last photo of each tree showed. &quot;Possibly dead&quot; is a request for someone
                  to look, not a finding — but a tree keeps that condition after it is closed, so{' '}
                  {compactNumber(s.tracking.dead)} of these have already been decided and are not waiting for
                  anybody.
                </p>
                <p className="muted lead">
                  Leafless is counted separately and is not a problem: out of season a bare trunk and branches
                  are what a living tree looks like. Those trees earn their check-ins like any other. If that
                  row is small and &quot;possibly dead&quot; is large in February, the photo check is reading
                  dormancy as death.
                </p>
                <Conditions s={s} />
              </section>
            </>
          )}

          <section aria-labelledby="ai">
            <h2 id="ai">AI photo check · last {s.ai.windowDays} days</h2>
            <div className="tiles">
              <Tile label="Photos checked" value={compactNumber(s.ai.total)} hint={s.ai.enabled ? s.ai.model : 'switched off'} to="/ai" />
              <Tile
                label="Photo comparison"
                value={s.ai.identityEnabled ? 'On' : 'Off'}
                hint="check-ins compared with the tree's own photos"
                to="/ai"
              />
              <Tile label="Approved" value={share(s.ai.approve, s.ai.total)} hint={`${s.ai.approve} photos`} />
              <Tile label="Held for review" value={share(s.ai.review, s.ai.total)} hint={`${s.ai.review} photos`} />
              <Tile label="Rejected" value={share(s.ai.reject, s.ai.total)} hint={`${s.ai.reject} photos`} />
              <Tile
                label="Unavailable"
                value={share(s.ai.unavailable, s.ai.total)}
                hint={`${s.ai.unavailable} calls · then ${s.ai.onUnavailable === 'review' ? 'held for review' : 'allowed through'}`}
                tone={s.ai.unavailable > 0 ? 'warn' : undefined}
                to="/ai"
              />
              <Tile label="Average answer time" value={ms(s.ai.avgLatencyMs)} />
            </div>
          </section>
        </>
      )}
    </>
  );
}
