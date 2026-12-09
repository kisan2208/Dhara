import { useState, type ReactNode } from 'react';

import { PAGE_SIZE, useList } from '../hooks';
import { api } from '../lib/appwrite';
import { messageOf } from '../lib/api';
import { formatDate, ms, percent, refTypeLabel, share, shortId, timeAgo } from '../lib/format';
import { recheckSkipLabel, recheckSummary, sweepSummary } from '../lib/tracking';
import type { ConfigItem, Inspection, RecheckResult, Stats, SweepResult } from '../lib/types';
import { Empty, ErrorBox, PageHeader, Pager, Pill, Spinner, useLoad, useToast } from '../ui';

export function AiConfig() {
  return (
    <>
      <PageHeader title="AI check and settings" />
      <Health />
      <Settings />
      <Sweep />
      <Recheck />
      <Inspections />
    </>
  );
}

function Health() {
  const { data: s, error, loading, reload } = useLoad(() => api.call<Stats>('/admin/stats'), []);
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (loading && !s) return <Spinner label="Loading model health" />;
  if (!s) return null;
  const ai = s.ai;
  const models = Object.entries(ai.byModel);

  return (
    <section aria-labelledby="health">
      <h2 id="health">Model health · last {ai.windowDays} days</h2>
      <p className="muted lead">
        Using <strong>{ai.model || 'no model'}</strong>
        {ai.enabled ? '' : ' (the check is switched off)'}. If the model cannot answer, new photos are{' '}
        <strong>{ai.onUnavailable === 'review' ? 'held for review' : 'allowed through on the older checks'}</strong>.
        Check-in photos are{' '}
        <strong>{ai.identityEnabled ? 'compared with the tree’s own earlier photos' : 'not compared with the tree’s earlier photos'}</strong>.
      </p>
      {models.length === 0 ? (
        <Empty title="No AI checks recorded yet." hint="They appear here as members plant trees and check in." />
      ) : (
        <div className="table-wrap">
          <table aria-label="Model health">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className="num">Calls</th>
                <th scope="col" className="num">Unavailable</th>
                <th scope="col" className="num">Average answer</th>
              </tr>
            </thead>
            <tbody>
              {models.map(([name, m]) => (
                <tr key={name}>
                  <th scope="row" className="mono">{name}</th>
                  <td className="num">{m.calls}</td>
                  <td className={`num${m.unavailable > 0 ? ' bad' : ''}`}>{m.unavailable} ({share(m.unavailable, m.calls)})</td>
                  <td className="num">{ms(m.avgLatencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * The settings whose default is doing real work, and what it is doing.
 *
 * The page renders whatever /admin/config/list returns, so a new key appears
 * here without any change to this file. These four get a sentence anyway,
 * because each one has a default that an administrator would otherwise be
 * reasonable to change and wrong to.
 */
const NOTES: Record<string, ReactNode> = {
  'tree.register_credits': (
    <>
      <strong>Zero on purpose, and it should stay zero.</strong> A planted sapling is scarce — the member had
      to plant it. A mature tree is not: there is one outside every window, so paying for a photograph of one
      is unbounded, and nobody would even have to cheat to collect it. The reward for an existing tree is the
      monthly check-in credit, which takes turning up at the tree every month for a year. Any figure above
      zero here has no ceiling.
    </>
  ),
  'tree.duplicate_radius_m': (
    <>
      How far around a registration to look for a tree already on the books. Wider than the minimum tree
      spacing by design: an accepted GPS fix can be 20 m out, so two honest registrations of one tree can read
      15 m apart. Narrowing this lets the same tree be registered twice and earn twice every month after that.
    </>
  ),
  'tree.register_require_angles': (
    <>
      One view of a full-grown tree is not enough to recognise it again next month. These photographs are the
      tree&apos;s identity record for the rest of the programme; lowering this to 1 makes every later check-in
      harder to judge, for everyone who registers after the change.
    </>
  ),
  'vision.recheck_enabled': (
    <>
      <strong>The one place credits are paid without a person agreeing.</strong> When the model cannot answer
      and the setting above holds submissions, an outage fills the review queue with check-ins nothing is
      wrong with — nobody looked at them, that is all. This re-asks the model about those, and approves the
      ones that pass. It only ever touches submissions held <em>solely</em> because the model was unreachable:
      a doubtful photo match, a condition worth seeing, a thin trust score or a far GPS fix all still go to
      you. It never rejects anything and never docks anyone&apos;s trust score. Turning it off costs nobody
      credits, it just means you clear those holds by hand — and a member whose check-in is still held when
      their next window opens has lost that month, because a missed month cannot be paid later.
    </>
  ),
  'vision.identity_uncertain_action': (
    <>
      <strong>Setting this to <code>approve</code> weakens a safety rule.</strong> The rule is that an
      uncertain photo comparison is never approved automatically. On <code>review</code> every uncertain
      comparison reaches a person. On <code>approve</code> uncertain routine check-ins pay without anyone
      looking — a fuller queue traded for a thinner check, which is a real choice to make with your eyes open.
      It never affects a recovery: nobody has seen those trees for months, which is exactly where a
      substitution would be slipped in, so they are held either way.
    </>
  ),
};

function Settings() {
  const { data, error, loading, reload } = useLoad(() => api.call<{ items: ConfigItem[] }>('/admin/config/list'), []);
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (loading && !data) return <Spinner label="Loading settings" />;
  if (!data) return null;

  const ORDER = ['vision', 'tree', 'fraud', 'redeem'];
  const groups = new Map<string, ConfigItem[]>();
  for (const item of data.items) {
    const g = item.key.split('.')[0];
    groups.set(g, [...(groups.get(g) ?? []), item]);
  }
  const ordered = [...groups.entries()].sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]));
  const TITLES: Record<string, string> = { vision: 'AI photo check', tree: 'Trees', fraud: 'Fraud rules', redeem: 'Redemptions' };

  return (
    <section aria-labelledby="settings">
      <h2 id="settings">Settings</h2>
      <p className="muted lead">
        Changes apply to new submissions straight away and are recorded in the audit log. Values outside the safe
        range are refused.
      </p>
      {ordered.map(([g, items]) => (
        <fieldset key={g} className="settings-group">
          <legend>{TITLES[g] ?? g}</legend>
          {items.map((item) => (
            <SettingRow key={item.key} item={item} onSaved={reload} />
          ))}
        </fieldset>
      ))}
    </section>
  );
}

function SettingRow({ item, onSaved }: { item: ConfigItem; onSaved(): void }) {
  const toast = useToast();
  const [value, setValue] = useState(item.value);
  const [busy, setBusy] = useState(false);
  const dirty = value !== item.value;
  const { spec } = item;
  const id = `cfg-${item.key}`;

  async function save() {
    setBusy(true);
    try {
      await api.call('/admin/config/set', { key: item.key, value });
      toast(`${spec.label} updated.`);
      onSaved();
    } catch (e) {
      toast(messageOf(e), true);
      setValue(item.value);
    } finally {
      setBusy(false);
    }
  }

  let control;
  if (spec.type === 'bool') {
    control = (
      <select id={id} value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="true">On</option>
        <option value="false">Off</option>
      </select>
    );
  } else if (spec.type === 'enum') {
    control = (
      <select id={id} value={value} onChange={(e) => setValue(e.target.value)}>
        {spec.options?.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else if (spec.type === 'string') {
    control = <input id={id} type="text" className="wide" value={value} onChange={(e) => setValue(e.target.value)} />;
  } else {
    control = (
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={spec.type === 'float' ? 0.05 : 1}
        min={spec.min}
        max={spec.max}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    );
  }

  return (
    <div className={`setting${NOTES[item.key] ? ' setting-explained' : ''}`}>
      <div>
        <label htmlFor={id}>{spec.label}</label>
        <div className="muted small">
          {item.key}
          {spec.min !== undefined && spec.max !== undefined ? ` · ${spec.min} to ${spec.max}` : ''}
        </div>
        {/* The seeded description, which was being fetched and thrown away. */}
        {item.description && <div className="muted small">{item.description}</div>}
        {NOTES[item.key] && <p className="setting-note">{NOTES[item.key]}</p>}
      </div>
      <div className="setting-control">
        {control}
        <button type="button" className="btn btn-small btn-primary" disabled={!dirty || busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

/**
 * Runs the missed-window sweep by hand.
 *
 * The same code the schedule runs, for a catch-up after an outage or to see
 * what it would do. Safe to rerun: what it writes is keyed on the period, so
 * ten runs in an hour produce what one run produces.
 */
function Sweep() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SweepResult | null>(null);

  async function run() {
    setBusy(true);
    try {
      const out = await api.call<SweepResult>('/admin/trees/sweep', {});
      setResult(out);
      toast(sweepSummary(out));
    } catch (e) {
      toast(messageOf(e), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="sweep">
      <h2 id="sweep">Missed check-in windows</h2>
      <p className="muted lead">
        Finds the check-in windows that closed with nothing submitted, records what was missed and nudges the
        members whose trees need them. It already runs on a schedule; this is for a catch-up after an outage.
      </p>
      <div className="card">
        <p>
          <strong>It moves no credits.</strong> A missed month is the absence of an event, so there is nothing
          to pay and nothing to take back. Running it cannot change anyone&apos;s balance.
        </p>
        <p className="warn-text">
          It is not a rehearsal. Pressing this records missed periods, may move trees to at risk or missed,
          and sends the reminders that are due.
        </p>
        <p className="muted small">
          Safe to run twice: each missed period is recorded once however many times this runs, and reminders
          are keyed to the tree and period, so a catch-up cannot nudge anybody twice. Recorded in the audit
          log against your account.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={run} disabled={busy}>
            {busy ? 'Sweeping…' : 'Run missed-window sweep now'}
          </button>
        </div>

        {result && (
          <>
            <p className="mt" role="status">
              <strong>{sweepSummary(result)}</strong>
            </p>
            <dl className="facts">
              <dt>Ran</dt>
              <dd>
                {formatDate(result.startedAt)}
                {result.done ? '' : ' · more trees left to check'}
              </dd>
              {result.statusChanges.length > 0 && (
                <>
                  <dt>Trees moved</dt>
                  <dd>
                    <ul className="plain">
                      {result.statusChanges.slice(0, 20).map((c) => (
                        <li key={c.treeId}>
                          <span className="mono">{shortId(c.treeId, 10)}</span> {c.from} → {c.to}
                        </li>
                      ))}
                    </ul>
                    {result.statusChanges.length > 20 && (
                      <span className="muted small">and {result.statusChanges.length - 20} more</span>
                    )}
                  </dd>
                </>
              )}
              {result.recordedPeriods.length > 0 && (
                <>
                  <dt>Periods recorded</dt>
                  <dd>
                    <ul className="plain">
                      {result.recordedPeriods.slice(0, 20).map((r) => (
                        <li key={r.treeId}>
                          <span className="mono">{shortId(r.treeId, 10)}</span> {r.periods.join(', ')}
                        </li>
                      ))}
                    </ul>
                  </dd>
                </>
              )}
              {Object.keys(result.reminders).length > 0 && (
                <>
                  <dt>Reminders sent</dt>
                  <dd>
                    {Object.entries(result.reminders)
                      .map(([stage, n]) => `${n} ${stage}`)
                      .join(' · ')}
                  </dd>
                </>
              )}
              {result.truncated.length > 0 && (
                <>
                  <dt>Gaps too long to walk in one pass</dt>
                  <dd className="mono small">{result.truncated.slice(0, 20).map((id) => shortId(id, 10)).join(', ')}</dd>
                </>
              )}
            </dl>

            {/* One tree failing must not hide behind a successful-looking run:
                the next sweep picks it up again, but somebody should know. */}
            {result.failures.length > 0 && (
              <div className="error-box" role="alert">
                <span>
                  {result.failures.length} tree{result.failures.length === 1 ? '' : 's'} could not be processed:{' '}
                  {result.failures
                    .slice(0, 5)
                    .map((f) => `${shortId(f.treeId, 10) || 'listing'} (${f.error})`)
                    .join('; ')}
                  . The next run will try them again.
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Re-asks the model about check-ins it could not answer for, by hand.
 *
 * The same pass the nightly run makes. Offered as a button because the moment
 * an operator wants it is the moment they have watched the provider come back
 * up, which is not 03:15.
 */
function Recheck() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RecheckResult | null>(null);

  async function run() {
    setBusy(true);
    try {
      const out = await api.call<RecheckResult>('/admin/trees/recheck', {});
      setResult(out);
      toast(recheckSummary(out));
    } catch (e) {
      toast(messageOf(e), true);
    } finally {
      setBusy(false);
    }
  }

  const skipped = Object.entries(result?.skipped ?? {});

  return (
    <section aria-labelledby="recheck">
      <h2 id="recheck">Check-ins the model could not answer for</h2>
      <p className="muted lead">
        When the model is unreachable and settings say to hold submissions, an outage fills your queue with
        check-ins nothing is wrong with. This asks the model again about those, and approves the ones that
        pass. It already runs nightly; this is for the moment the provider comes back.
      </p>
      <div className="card">
        <p className="warn-text">
          <strong>This one pays credits.</strong> Every approval here goes through the same path and the same
          ledger key as your own approve button, so nothing can be paid twice — but these approvals happen
          without anyone looking at the photo.
        </p>
        <p>
          It only touches check-ins held <strong>solely</strong> because the model was unreachable. A doubtful
          photo match, a condition worth seeing, a thin trust score, a far GPS fix — any of those and the
          submission stays with you. It never rejects anything and never docks a trust score.
        </p>
        <p className="muted small">
          Safe to run twice: a check-in it has already approved is out of scope on the next pass, and the
          ledger key would refuse a second payment regardless. Each approval is recorded in the audit log
          against <span className="mono">system</span>, not against you — the log distinguishes a person
          approving a check-in from a machine clearing one.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={run} disabled={busy}>
            {busy ? 'Asking the model…' : 'Re-ask the model now'}
          </button>
        </div>

        {result && (
          <>
            <p className="mt" role="status">
              <strong>{recheckSummary(result)}</strong>
            </p>
            <dl className="facts">
              <dt>Ran</dt>
              <dd>
                {formatDate(result.startedAt)}
                {result.done ? '' : ' · more held check-ins left to examine'}
              </dd>
              {result.eligible > 0 && (
                <>
                  <dt>Eligible to be re-asked</dt>
                  <dd>
                    {result.eligible} of {result.scanned}
                  </dd>
                </>
              )}
              {result.resolved.length > 0 && (
                <>
                  <dt>Answered, and still for you</dt>
                  <dd>
                    {/* The model finally had an opinion and it was not a pass.
                        These are the rows worth opening first: the reason on
                        them is now a finding rather than an outage notice. */}
                    <ul className="plain">
                      {result.resolved.slice(0, 20).map((r) => (
                        <li key={r.id}>
                          <span className="mono">{shortId(r.id, 10)}</span> {r.reasons.join(', ')}
                        </li>
                      ))}
                    </ul>
                    {result.resolved.length > 20 && (
                      <span className="muted small">and {result.resolved.length - 20} more</span>
                    )}
                  </dd>
                </>
              )}
              {result.stillUnavailable > 0 && (
                <>
                  <dt>Model still could not answer</dt>
                  <dd>
                    {result.stillUnavailable} left exactly as they were. Try again once the provider is back.
                  </dd>
                </>
              )}
              {skipped.length > 0 && (
                <>
                  <dt>Left for you on purpose</dt>
                  <dd>
                    <ul className="plain">
                      {skipped.map(([why, n]) => (
                        <li key={why}>
                          {n} {recheckSkipLabel(why)}
                        </li>
                      ))}
                    </ul>
                  </dd>
                </>
              )}
            </dl>

            {result.failures.length > 0 && (
              <div className="error-box" role="alert">
                <span>
                  {result.failures.length} check-in{result.failures.length === 1 ? '' : 's'} could not be
                  examined:{' '}
                  {result.failures
                    .slice(0, 5)
                    .map((f) => `${shortId(f.id, 10) || 'listing'} (${f.error})`)
                    .join('; ')}
                  . Nothing was paid for them and the next run will try again.
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Inspections() {
  const [refType, setRefType] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useList<Inspection>({
    list: 'inspections',
    filters: refType ? { refType } : {},
    offset,
  });

  return (
    <section aria-labelledby="insp">
      <h2 id="insp">Recent AI checks</h2>
      <div className="filters">
        <label htmlFor="insp-reftype">About</label>
        <select id="insp-reftype" value={refType} onChange={(e) => { setOffset(0); setRefType(e.target.value); }}>
          <option value="">Everything</option>
          <option value="tree_plant">Plantings and registrations</option>
          <option value="tree_verify">Check-ins</option>
          <option value="tree_identity">Photo comparisons</option>
        </select>
      </div>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !data && <Spinner label="Loading checks" />}
      {data && data.items.length === 0 && <Empty title="No checks recorded yet." />}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Recent AI checks">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">What</th>
                <th scope="col">Decision</th>
                <th scope="col" className="num">Confidence</th>
                <th scope="col" className="num">Time</th>
                <th scope="col">Model call</th>
                <th scope="col">Verdict</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.$id}>
                  <td>{timeAgo(r.createdAt)}</td>
                  <td>{refTypeLabel(r.refType)}</td>
                  <td><Pill value={r.action} /></td>
                  <td className="num">{r.status === 'ok' ? percent(r.confidence) : '—'}</td>
                  <td className="num">{ms(r.latencyMs)}{r.attempts > 1 ? ` · ${r.attempts} tries` : ''}</td>
                  <td>
                    <Pill value={r.status} />
                    {r.error && <div className="muted small">{r.error}</div>}
                  </td>
                  <td className="small">{r.verdict || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} limit={PAGE_SIZE} total={data.total} onChange={setOffset} />}
    </section>
  );
}
