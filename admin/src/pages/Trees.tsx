import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { PAGE_SIZE, useList } from '../hooks';
import { api } from '../lib/appwrite';
import {
  checkInKindLabel,
  compactNumber,
  explainReasons,
  formatDate,
  healthLabel,
  healthSourceNote,
  humanise,
  identityLabel,
  identityShort,
  maturityLabel,
  originLabel,
  originShort,
  percent,
  periodKeyLabel,
  shortId,
} from '../lib/format';
import { healthTone, identityTone, toneClass } from '../lib/tracking';
import type { HealthLabel, MissedPeriod, OriginLabel, Stats, Tree, Verification } from '../lib/types';
import { Empty, ErrorBox, PageHeader, Pager, PhotoButton, Pill, Spinner, useLoad } from '../ui';

const TREE_STATUSES = ['', 'pending_review', 'alive', 'at_risk', 'missed', 'dead', 'rejected'];
const VER_STATUSES = ['', 'manual_review', 'approved', 'rejected'];
const VER_KINDS = ['', 'on_time', 'late', 'recovery'];
const HEALTHS: ('' | HealthLabel)[] = [
  '',
  'healthy',
  'needs_care',
  'damaged',
  'leafless_dormant',
  'dead_suspected',
  'uncertain',
];
const ORIGINS: ('' | OriginLabel)[] = ['', 'planted', 'existing'];

type Tab = 'trees' | 'checkins' | 'missed';

export function Trees() {
  const [tab, setTab] = useState<Tab>('trees');

  return (
    <>
      <PageHeader title="Trees" />
      <TrackingStrip />

      <div className="tabs" role="tablist" aria-label="Trees, check-ins or missed periods">
        <TabButton tab="trees" current={tab} onSelect={setTab}>Trees</TabButton>
        <TabButton tab="checkins" current={tab} onSelect={setTab}>Check-ins</TabButton>
        <TabButton tab="missed" current={tab} onSelect={setTab}>Missed periods</TabButton>
      </div>

      {tab === 'trees' && <TreeTable />}
      {tab === 'checkins' && <CheckinTable />}
      {tab === 'missed' && <MissedTable />}
    </>
  );
}

function TabButton({
  tab,
  current,
  onSelect,
  children,
}: {
  tab: Tab;
  current: Tab;
  onSelect(t: Tab): void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={current === tab}
      className={`tab${current === tab ? ' tab-on' : ''}`}
      onClick={() => onSelect(tab)}
    >
      {children}
    </button>
  );
}

/** How the whole population is keeping up, above the table of individuals. */
function TrackingStrip() {
  const { data: s, error, reload } = useLoad(() => api.call<Stats>('/admin/stats'), []);

  // A failed stats read must not hide the tables below it, which are the point
  // of the page and load separately.
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  // Guarded rather than assumed: a panel deployed ahead of the function would
  // otherwise blank this page instead of showing the tables.
  if (!s?.tracking) return null;
  const t = s.tracking;

  return (
    <dl className="stat-strip">
      <Stat label="Alive" value={compactNumber(t.alive)} />
      <Stat
        label="Planted"
        value={compactNumber(t.byOrigin?.planted ?? 0)}
        hint="member planted it"
      />
      <Stat
        label="Already standing"
        value={compactNumber(t.byOrigin?.existing ?? 0)}
        hint="registered, paid nothing to register"
      />
      <Stat label="At risk" value={compactNumber(t.atRisk)} tone={t.atRisk > 0 ? 'warn' : undefined} />
      <Stat label="Missed" value={compactNumber(t.missed)} tone={t.missed > 0 ? 'warn' : undefined} />
      <Stat label="Overdue" value={compactNumber(t.overdue)} hint="at risk + missed" tone={t.overdue > 0 ? 'warn' : undefined} />
      <Stat label="Closed as dead" value={compactNumber(t.dead)} />
      <Stat label="Awaiting review" value={compactNumber(t.awaitingReview)} tone={t.awaitingReview > 0 ? 'warn' : undefined} />
      <Stat
        label="Registrations waiting"
        value={compactNumber(t.registrationsAwaitingReview ?? 0)}
        hint="existing trees, any reason"
        tone={(t.registrationsAwaitingReview ?? 0) > 0 ? 'warn' : undefined}
      />
      <Stat
        label="Recoveries waiting"
        value={compactNumber(t.recoveriesAwaitingReview)}
        tone={t.recoveriesAwaitingReview > 0 ? 'warn' : undefined}
      />
      <Stat
        label="Open missed periods"
        value={compactNumber(t.missedPeriods.open)}
        hint={`${compactNumber(t.missedPeriods.recovered)} recovered`}
      />
    </dl>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'warn' }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>
        <span className={`stat-value${tone ? ` tile-${tone}` : ''}`}>{value}</span>
        {hint && <span className="muted small"> {hint}</span>}
      </dd>
    </div>
  );
}

function Select({
  id,
  label,
  value,
  options,
  onChange,
  allLabel = 'All',
  format = humanise,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly string[];
  onChange(v: string): void;
  allLabel?: string;
  format?(v: string): string;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o ? format(o) : allLabel}
          </option>
        ))}
      </select>
    </>
  );
}

/** The dossier link every row carries, so any row can be drilled into. */
function DossierLink({ treeId, verificationId, children }: { treeId: string; verificationId?: string; children: ReactNode }) {
  return (
    <Link to={verificationId ? `/trees/${treeId}?v=${verificationId}` : `/trees/${treeId}`}>{children}</Link>
  );
}

function TreeTable() {
  const [status, setStatus] = useState('');
  const [health, setHealth] = useState('');
  const [origin, setOrigin] = useState('');
  // Typed, not picked: the panel has no species catalogue of its own, and the
  // owner is an id a reviewer arrives with from somewhere else.
  const [speciesCode, setSpeciesCode] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [typedSpecies, setTypedSpecies] = useState('');
  const [typedOwner, setTypedOwner] = useState('');
  const [offset, setOffset] = useState(0);

  const { data, error, loading, reload } = useList<Tree>({
    list: 'trees',
    filters: {
      ...(status ? { status } : {}),
      ...(health ? { healthStatus: health } : {}),
      ...(origin ? { origin } : {}),
      ...(speciesCode ? { speciesCode } : {}),
      ...(ownerId ? { ownerId } : {}),
    },
    offset,
  });

  const reset = () => setOffset(0);
  /**
   * The registrations the stat strip counts: existing trees still held. Set as
   * two ordinary filters so the server does the narrowing and the pager's total
   * is the real one.
   */
  const showHeldRegistrations = () => {
    reset();
    setOrigin('existing');
    setStatus('pending_review');
  };
  const onHeldRegistrations = origin === 'existing' && status === 'pending_review';

  return (
    <>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          reset();
          setSpeciesCode(typedSpecies.trim());
          setOwnerId(typedOwner.trim());
        }}
      >
        <Select id="tree-status" label="Status" value={status} options={TREE_STATUSES} onChange={(v) => { reset(); setStatus(v); }} />
        <Select
          id="tree-origin"
          label="How it joined"
          value={origin}
          options={ORIGINS}
          onChange={(v) => { reset(); setOrigin(v); }}
          allLabel="Either workflow"
          format={originLabel}
        />
        <Select
          id="tree-health"
          label="Condition"
          value={health}
          options={HEALTHS}
          onChange={(v) => { reset(); setHealth(v); }}
          allLabel="Any condition"
          format={healthLabel}
        />
        <label htmlFor="tree-species">Species code</label>
        <input id="tree-species" type="text" value={typedSpecies} placeholder="e.g. neem" onChange={(e) => setTypedSpecies(e.target.value)} />
        <label htmlFor="tree-owner">Owner id</label>
        <input id="tree-owner" type="text" className="mono" value={typedOwner} onChange={(e) => setTypedOwner(e.target.value)} />
        <button type="submit" className="btn">Apply</button>
        <button
          type="button"
          className={`btn${onHeldRegistrations ? ' btn-primary' : ''}`}
          onClick={showHeldRegistrations}
          aria-pressed={onHeldRegistrations}
        >
          Registrations waiting on a person
        </button>
      </form>

      {onHeldRegistrations && (
        <p className="muted lead">
          Existing-tree registrations held for review. A row naming a tree it may duplicate is marked below;
          open it to see the two sets of baseline photographs side by side.
        </p>
      )}

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading trees" />}
      {data && data.items.length === 0 && <Empty title="No trees match." />}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Trees">
            <thead>
              <tr>
                <th scope="col">Tree</th>
                <th scope="col">Status</th>
                <th scope="col">Condition</th>
                <th scope="col">Age in the photo</th>
                <th scope="col" className="num">Progress</th>
                <th scope="col" className="num">Missed</th>
                <th scope="col">Photo comparison</th>
                <th scope="col">Last approved</th>
                <th scope="col">Owner</th>
                <th scope="col">Photo</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.$id}>
                  <th scope="row">
                    <DossierLink treeId={t.$id}>{t.nickname || t.speciesName}</DossierLink>
                    <div className="muted small">{t.nickname ? t.speciesName : t.addressLabel}</div>
                    <div className="muted small">{originShort(t.origin)}</div>
                  </th>
                  <td>
                    <Pill value={t.status} />
                    {/* Readable text, not the raw codes: a reviewer should not
                        have to decode "duplicate_check_uncertain". */}
                    {t.rejectReason && (
                      <div className="muted small">{explainReasons(t.rejectReason).join('. ')}</div>
                    )}
                    {t.duplicateOfTreeId && (
                      <div className="warn-text small">
                        May duplicate{' '}
                        <DossierLink treeId={t.duplicateOfTreeId}>{shortId(t.duplicateOfTreeId, 10)}</DossierLink>
                        {typeof t.duplicateConfidence === 'number' && t.duplicateConfidence > 0
                          ? ` · ${percent(t.duplicateConfidence)}`
                          : ''}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={toneClass(healthTone(t.healthStatus))}>{healthLabel(t.healthStatus)}</span>
                    {healthSourceNote(t.healthSource, t.healthConfidence) && (
                      <div className="muted small">{healthSourceNote(t.healthSource, t.healthConfidence)}</div>
                    )}
                  </td>
                  <td>
                    {maturityLabel(t.maturity)}
                    {/* The model's guess, never over the member's own choice. */}
                    {t.speciesObserved && t.speciesObserved !== t.speciesName && (
                      <div className="muted small">AI saw {t.speciesObserved}</div>
                    )}
                  </td>
                  <td className="num">{t.verificationCount}/{t.vestingMonths ?? 12}</td>
                  <td className="num">
                    {t.missedPeriods ?? 0}
                    {t.consecutiveMisses > 0 && <div className="muted small">{t.consecutiveMisses} in a row</div>}
                  </td>
                  <td>
                    {t.identityVerdict ? (
                      <>
                        <Pill value={identityShort(t.identityVerdict)} tone={identityTone(t.identityVerdict)} />
                        <div className="muted small">{identityLabel(t.identityVerdict)}</div>
                        <div className="muted small">evidence only · {percent(t.identityConfidence)}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    {formatDate(t.lastApprovedAt)}
                    <div className="muted small">
                      {t.origin === 'existing'
                        ? `registered ${formatDate(t.registeredAt ?? t.plantedAt)}`
                        : `planted ${formatDate(t.plantedAt)}`}
                    </div>
                  </td>
                  <td className="mono" title={t.ownerId}>{shortId(t.ownerId)}</td>
                  <td><PhotoButton fileId={t.plantPhotoFileId} label={`Photo of ${t.nickname || t.speciesName}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} />}
    </>
  );
}

function CheckinTable() {
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [health, setHealth] = useState('');
  const [offset, setOffset] = useState(0);

  const { data, error, loading, reload } = useList<Verification>({
    list: 'verifications',
    filters: {
      ...(status ? { status } : {}),
      ...(kind ? { kind } : {}),
      ...(health ? { healthStatus: health } : {}),
    },
    offset,
  });

  const reset = () => setOffset(0);

  return (
    <>
      <div className="filters">
        <Select id="ver-status" label="Status" value={status} options={VER_STATUSES} onChange={(v) => { reset(); setStatus(v); }} />
        <Select
          id="ver-kind"
          label="Kind"
          value={kind}
          options={VER_KINDS}
          onChange={(v) => { reset(); setKind(v); }}
          allLabel="Any kind"
          format={checkInKindLabel}
        />
        <Select
          id="ver-health"
          label="Condition"
          value={health}
          options={HEALTHS}
          onChange={(v) => { reset(); setHealth(v); }}
          allLabel="Any condition"
          format={healthLabel}
        />
      </div>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading check-ins" />}
      {data && data.items.length === 0 && <Empty title="No check-ins match." />}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Check-ins">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Kind</th>
                <th scope="col">Status</th>
                <th scope="col">Photo comparison</th>
                <th scope="col">Condition</th>
                <th scope="col" className="num">Distance</th>
                <th scope="col" className="num">Credits</th>
                <th scope="col">Submitted</th>
                <th scope="col">Photo</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((v) => (
                <tr key={v.$id}>
                  <th scope="row">
                    <DossierLink treeId={v.treeId} verificationId={v.$id}>{v.monthKey}</DossierLink>
                    {v.periodKey && v.periodKey !== v.monthKey && (
                      <div className="muted small">for {periodKeyLabel(v.periodKey)}</div>
                    )}
                    <div className="muted small mono" title={v.treeId}>tree {shortId(v.treeId)}</div>
                  </th>
                  <td>
                    {v.kind ? <Pill value={checkInKindLabel(v.kind)} tone={v.kind === 'on_time' ? 'good' : 'warn'} /> : <span className="muted">—</span>}
                    {v.isLate && v.kind !== 'late' && <div className="muted small">after the window</div>}
                    {(v.missedPeriodsBefore ?? 0) > 0 && (
                      <div className="muted small">{v.missedPeriodsBefore} missed before this</div>
                    )}
                  </td>
                  <td>
                    <Pill value={v.status} />
                    {v.rejectReason && (
                      <div className="muted small">{explainReasons(v.rejectReason).join('. ')}</div>
                    )}
                  </td>
                  <td>
                    {v.identityVerdict ? (
                      <>
                        <Pill value={identityShort(v.identityVerdict)} tone={identityTone(v.identityVerdict)} />
                        <div className="muted small">{identityLabel(v.identityVerdict)}</div>
                        <div className="muted small">evidence only · {percent(v.identityConfidence)}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <span className={toneClass(healthTone(v.healthStatus))}>{healthLabel(v.healthStatus)}</span>
                    {v.userCondition && v.userCondition !== v.healthStatus && (
                      <div className="muted small">member said {healthLabel(v.userCondition).toLowerCase()}</div>
                    )}
                  </td>
                  <td className="num">{Math.round(v.distanceM)} m</td>
                  <td className="num">{v.creditsAwarded}</td>
                  <td>{formatDate(v.verifiedAt)}</td>
                  <td><PhotoButton fileId={v.photoFileId} label={`Check-in photo ${v.monthKey}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} />}
    </>
  );
}

const RECOVERED = ['all', 'open', 'recovered'] as const;
type Recovered = (typeof RECOVERED)[number];

function MissedTable() {
  const [show, setShow] = useState<Recovered>('open');
  const [periodKey, setPeriodKey] = useState('');
  const [typedPeriod, setTypedPeriod] = useState('');
  const [offset, setOffset] = useState(0);

  const { data, error, loading, reload } = useList<MissedPeriod>({
    list: 'missed',
    filters: {
      ...(show === 'all' ? {} : { recovered: show === 'recovered' }),
      ...(periodKey ? { periodKey } : {}),
    },
    offset,
  });

  return (
    <>
      <p className="muted lead">
        One row for every calendar period whose check-in window closed with nothing submitted. These months
        never earn credits; an approved recovery closes the gap without paying for it.
      </p>

      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setPeriodKey(typedPeriod.trim());
        }}
      >
        <label htmlFor="missed-show">Show</label>
        <select id="missed-show" value={show} onChange={(e) => { setOffset(0); setShow(e.target.value as Recovered); }}>
          <option value="open">Still open</option>
          <option value="recovered">Recovered</option>
          <option value="all">All</option>
        </select>
        <label htmlFor="missed-period">Period</label>
        <input
          id="missed-period"
          type="text"
          value={typedPeriod}
          placeholder="YYYY-MM"
          inputMode="numeric"
          onChange={(e) => setTypedPeriod(e.target.value)}
        />
        <button type="submit" className="btn">Apply</button>
      </form>

      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading missed periods" />}
      {data && data.items.length === 0 && (
        <Empty title={show === 'open' ? 'Nothing overdue.' : 'No missed periods match.'} />
      )}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Missed periods">
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Tree</th>
                <th scope="col" className="num">Run</th>
                <th scope="col">Window closed</th>
                <th scope="col">Noticed</th>
                <th scope="col">Tree moved to</th>
                <th scope="col">Recovered</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((m) => (
                <tr key={m.$id}>
                  <th scope="row">
                    <DossierLink treeId={m.treeId}>{periodKeyLabel(m.periodKey)}</DossierLink>
                  </th>
                  <td className="mono" title={m.treeId}>{shortId(m.treeId)}</td>
                  <td className="num">{m.consecutiveIndex ?? 1}</td>
                  <td>{formatDate(m.windowClosedAt)}</td>
                  <td>{formatDate(m.detectedAt)}</td>
                  <td>{m.treeStatusAfter ? <Pill value={m.treeStatusAfter} /> : <span className="muted">—</span>}</td>
                  <td>
                    {m.recovered ? (
                      <>
                        <Pill value="recovered" tone="good" />
                        <div className="muted small">{formatDate(m.recoveredAt)}</div>
                      </>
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
      {data && <Pager offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} />}
    </>
  );
}
