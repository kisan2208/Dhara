/** Small, pure formatting helpers. Tested in format.test.ts. */

export function formatDate(iso: string | undefined | null, now: Date = new Date()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';

  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** "3 min ago", "2 days ago". Future times read as "just now". */
export function timeAgo(iso: string | undefined | null, now: Date = new Date()): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';

  const s = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return formatDate(iso, now);
}

/** 0.923 -> "92%". Anything that is not a finite number reads as a dash. */
export function percent(value: number | undefined | null, digits = 0): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

/** A share, guarding against an empty denominator. */
export function share(part: number, whole: number, digits = 0): string {
  return whole > 0 ? percent(part / whole, digits) : '—';
}

export function ms(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
}

/** "pending_review" -> "Pending review". */
export function humanise(code: string | undefined | null): string {
  const s = String(code ?? '').replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '—';
}

export function shortId(id: string | undefined | null, n = 8): string {
  const s = String(id ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function compactNumber(n: number | undefined | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN');
}

/**
 * Grams as the most readable unit: "820 g", "4.5 kg", "37 kg", "1.2 t".
 * Whole numbers once a figure is past ten, because a decimal on an estimate
 * this rough suggests precision it does not have.
 */
export function formatMass(grams: number | undefined | null): string {
  if (typeof grams !== 'number' || !Number.isFinite(grams) || grams < 0) return '—';
  if (grams < 1000) return `${Math.round(grams)} g`;
  const kg = grams / 1000;
  if (kg < 1000) {
    const text = kg >= 10 ? String(Math.round(kg)) : kg.toFixed(1).replace(/\.0$/, '');
    return `${text} kg`;
  }
  const t = kg / 1000;
  const text = t >= 10 ? String(Math.round(t)) : t.toFixed(1).replace(/\.0$/, '');
  return `${text} t`;
}

export function mapsUrl(lat: number | undefined, lng: number | undefined): string | null {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`;
}

/**
 * The server stores what the AI said as "conf=0.90 plant=true real=true
 * species=Neem (Azadirachta indica) match=true concerns=a; b". Accurate, but
 * not something a reviewer should have to decode. Values can contain spaces, so
 * a token runs until the next `key=`.
 */
export function explainVerdict(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const out: string[] = [];

  for (const m of raw.matchAll(/(\w+)=(.*?)(?=\s\w+=|$)/g)) {
    const key = m[1];
    const value = m[2].trim();
    switch (key) {
      case 'plant':
        out.push(value === 'true' ? 'A plant is visible' : value === 'false' ? 'No plant visible' : 'Plant: unclear');
        break;
      case 'real':
        out.push(value === 'true' ? 'Looks like a real photo' : value === 'false' ? 'Not a real photo (screen, print or graphic)' : 'Photo: unclear');
        break;
      case 'species':
        out.push(`Looks like: ${value}`);
        break;
      case 'match':
        out.push(value === 'true' ? 'Matches the species chosen' : value === 'false' ? 'Does not match the species chosen' : 'Species match: unclear');
        break;
      case 'concerns':
        if (value) out.push(`Concerns: ${value}`);
        break;
      default:
        break; // conf is shown separately, as a percentage
    }
  }
  return out;
}

const REASON_TEXT: Record<string, string> = {
  ai_low_confidence: 'The AI was not confident about the photo',
  ai_not_a_plant: 'The AI could not find a real plant',
  ai_species_mismatch: 'The plant does not look like the species chosen',
  ai_screen_photo: 'The AI thinks this is a photo of a screen or print',
  ai_unavailable: 'The AI check was unavailable',
  ai_no_tree_in_frame: 'The AI could not find a tree in the frame',
  // Identity is a comparison between photographs, so every one of these is
  // phrased as doubt about the photo rather than a finding about the tree.
  identity_different_tree: 'The photo may not be the same tree that was registered',
  identity_uncertain: 'The comparison could not tell whether this is the same tree',
  identity_insufficient_image:
    'The photo cannot support a comparison — too close, too dark or missing the trunk and surroundings',
  identity_low_confidence: 'The AI was not confident about the comparison with the earlier photos',
  identity_unavailable: 'The photo comparison could not be made',
  // Registering a tree that was already standing. The question is whether this
  // tree is already on the books, which earns twice for one tree every month
  // thereafter if it slips through.
  duplicate_tree_suspected: 'A tree already registered nearby looks like this same tree',
  duplicate_same_owner_nearby: 'This member already has a tree registered within a few metres',
  duplicate_check_uncertain: 'The comparison with the nearby tree settled nothing either way',
  origin_stage_mismatch: 'Registered as newly planted, but the tree looks full-grown',
  health_dead_suspected: 'No living foliage was visible, so a person needs to look',
  health_uncertain: 'The condition could not be read from the photo',
  // What the member said about their own tree. A reason to look, never a
  // reason to pay less: they have done nothing wrong by reporting honestly.
  reported_damaged: 'The member reported this tree as damaged',
  reported_dead_suspected: 'The member reported this tree as dead or gone',
};

/**
 * The server stores why a submission was held as space-joined codes
 * ("ai_species_mismatch ai_low_confidence") or, for older rows, a sentence.
 * Codes become readable text; anything else is shown as it was written.
 */
export function explainReasons(raw: string | undefined | null): string[] {
  const text = (raw ?? '').trim();
  if (!text) return [];
  const tokens = text.split(/\s+/);
  if (tokens.every((t) => /^[a-z]+(_[a-z]+)+$/.test(t))) {
    return tokens.map((t) => REASON_TEXT[t] ?? humanise(t));
  }
  return [text];
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------
// Tree tracking
// ---------------------------------------------------------------------------

/**
 * A tree's condition in words a reviewer can act on.
 *
 * `dead_suspected` reads as a request rather than a finding, because that is
 * what it is: no automatic path writes off a tree. `leafless_dormant` is the
 * label that keeps it honest — a bare tree in February is the normal state of a
 * living one, and it is named for what it is so that nobody reads the two as
 * the same thing. An empty value means nobody and nothing has assessed this
 * tree yet, which is not the same as `uncertain`.
 */
export function healthLabel(status: string | undefined | null): string {
  switch (String(status ?? '')) {
    case 'healthy':
      return 'Healthy';
    case 'needs_care':
      return 'Needs care';
    case 'damaged':
      return 'Damaged';
    case 'leafless_dormant':
      return 'Leafless but alive — normal out of season';
    case 'dead_suspected':
      return 'Possibly dead — needs a look';
    case 'uncertain':
      return 'Condition unclear';
    default:
      return 'Not assessed';
  }
}

/**
 * What a photo comparison concluded.
 *
 * The server's own wording, because these sentences are the one place the
 * system's claim about itself is made, and a second set phrased differently in
 * the panel would be a second claim. Every one describes the photographs: the
 * model compares images, it does not establish which tree it is looking at.
 * One tree photographed a year apart can look like two, and two saplings of a
 * species can look like one.
 */
export function identityLabel(verdict: string | undefined | null): string {
  switch (String(verdict ?? '')) {
    case 'SAME_TREE_LIKELY':
      return 'Consistent with the registered tree';
    case 'DIFFERENT_TREE_SUSPECTED':
      return 'May not be the registered tree';
    case 'UNCERTAIN':
      return 'Could not tell whether this is the same tree';
    case 'INSUFFICIENT_IMAGE':
      return 'The photo cannot support a comparison';
    default:
      return 'Not compared';
  }
}

/**
 * The same verdict in the two or three words a pill has room for.
 *
 * The stored values are SCREAMING_SNAKE and would shout a conclusion the
 * comparison has not reached. These are deliberately flat, and like the full
 * labels none of them says the tree was identified.
 */
export function identityShort(verdict: string | undefined | null): string {
  switch (String(verdict ?? '')) {
    case 'SAME_TREE_LIKELY':
      return 'consistent';
    case 'DIFFERENT_TREE_SUSPECTED':
      return 'may differ';
    case 'UNCERTAIN':
      return 'could not tell';
    case 'INSUFFICIENT_IMAGE':
      return 'photo unusable';
    default:
      return 'not compared';
  }
}

/** The one-line caveat shown with any identity assessment. */
export const IDENTITY_CAVEAT =
  'A photo comparison is evidence, not proof. Trees change with growth, '
  + 'pruning and season, and two trees of one species can look alike.';

/**
 * What an `UNCERTAIN` or `INSUFFICIENT_IMAGE` verdict does to a submission.
 *
 * There is no longer a tier that quietly passes. `UNCERTAIN` always holds a
 * recovery — nobody has seen the tree for months, which is where a substitution
 * would be slipped in — and holds a routine check-in too unless an operator has
 * set `vision.identity_uncertain_action` to `approve`. `INSUFFICIENT_IMAGE` is
 * held on every path and is not on that switch, because it has a remedy the
 * member can act on.
 */
export function identityHoldNote(verdict: string | undefined | null): string {
  switch (String(verdict ?? '')) {
    case 'UNCERTAIN':
      return 'An uncertain comparison is always held on a recovery, and on a routine check-in '
        + 'unless an operator has set it to approve. Nothing passes on this verdict by itself.';
    case 'INSUFFICIENT_IMAGE':
      return 'Always held, on every path and whatever the settings say. The member can act on '
        + 'this one: standing back far enough to get the trunk and the surroundings in frame fixes it.';
    default:
      return '';
  }
}

/**
 * How the tree entered the programme.
 *
 * Both workflows earn the same monitoring credit per check-in. The difference
 * is at the start: planting earns a credit, registering a tree that was already
 * standing earns nothing.
 */
export function originLabel(origin: string | undefined | null): string {
  switch (String(origin ?? '')) {
    case 'existing':
      return 'Already standing';
    // A row written before the origin attribute existed carries no value. It
    // reads as planted because that is what it is: the programme was
    // planting-only until existing-tree registration shipped.
    case 'planted':
    default:
      return 'Planted by the member';
  }
}

/** The same thing in the words a pill or a column has room for. */
export function originShort(origin: string | undefined | null): string {
  return String(origin ?? '') === 'existing' ? 'registered' : 'planted';
}

/**
 * Roughly how old the tree looked in the photograph.
 *
 * Coarse because a photograph supports "sapling or mature tree" far better
 * than it supports an age, and nothing is paid on this figure.
 */
export function maturityLabel(stage: string | undefined | null): string {
  switch (String(stage ?? '')) {
    case 'sapling':
      return 'Sapling';
    case 'young':
      return 'Young tree';
    case 'mature':
      return 'Mature tree';
    case 'old':
      return 'Old tree';
    case 'unknown':
      return 'Age unclear';
    default:
      return '—';
  }
}

/**
 * How the tree compares in size with its reference photograph.
 *
 * `smaller` is not an accusation: pruning and leaf loss make a tree look
 * smaller without it having shrunk, which is why the label says what was seen
 * rather than what it means.
 */
export function growthLabel(growth: string | undefined | null): string {
  switch (String(growth ?? '')) {
    case 'grown':
      return 'Looks bigger than the reference photo';
    case 'unchanged':
      return 'Looks about the same size';
    case 'smaller':
      return 'Looks smaller — pruning or leaf loss can do this';
    case 'unclear':
      return 'Size could not be compared';
    default:
      return '—';
  }
}

/**
 * The server stores what the comparison model said as
 * "identity=SAME_TREE_LIKELY conf=0.90 present=true real=true health=healthy
 * healthConf=0.80 growth=grown why=a; b cond=c; d concerns=e". Values can
 * contain spaces, so a token runs until the next `key=` — the same shape as
 * explainVerdict parses.
 *
 * The verdict and both confidences are left out: the panel shows those beside
 * the list, and repeating them here would read as two separate findings.
 */
export function explainIdentityEvidence(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const out: string[] = [];

  for (const m of raw.matchAll(/(\w+)=(.*?)(?=\s\w+=|$)/g)) {
    const key = m[1];
    const value = m[2].trim();
    switch (key) {
      case 'present':
        out.push(
          value === 'true'
            ? 'A tree is visible in the frame'
            : value === 'false'
              ? 'No tree visible in the frame'
              : 'Tree in frame: unclear',
        );
        break;
      case 'real':
        out.push(
          value === 'true'
            ? 'Looks like a real photo'
            : value === 'false'
              ? 'Not a real photo (screen, print or graphic)'
              : 'Photo: unclear',
        );
        break;
      case 'health':
        if (value && value !== '?') out.push(`Condition seen: ${healthLabel(value)}`);
        break;
      // Only written when the model had something to say about size. Dropping
      // it would lose the growth half of lifecycle monitoring from the one
      // place a reviewer reads what was compared.
      case 'growth':
        if (value && value !== '?') out.push(`Size: ${growthLabel(value).toLowerCase()}`);
        break;
      case 'why':
        if (value) out.push(`Features compared: ${value}`);
        break;
      case 'cond':
        if (value) out.push(`Condition noted: ${value}`);
        break;
      case 'concerns':
        if (value) out.push(`Concerns: ${value}`);
        break;
      default:
        break; // identity, conf and healthConf are shown beside this list
    }
  }
  return out;
}

/**
 * Who produced the condition on record, and how sure they were.
 *
 * A member's own report is stored with a zero confidence, because no model
 * produced it. Printing that as "confidence 0%" would present an honest report
 * about their own tree as a worthless machine guess.
 */
export function healthSourceNote(
  source: string | undefined | null,
  confidence: number | undefined | null,
): string {
  switch (String(source ?? '')) {
    case 'admin':
      return 'set by a reviewer';
    case 'user':
      return 'reported by the member';
    case 'ai':
      return `AI confidence ${percent(confidence)}`;
    default:
      return '';
  }
}

/**
 * The short notes the model wrote about a tree's condition, stored joined by
 * "; ". Split back into a list so each observation reads as its own line
 * rather than as one run-on sentence.
 */
export function evidenceNotes(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whether a check-in arrived on schedule, after the window, or after a gap. */
export function checkInKindLabel(kind: string | undefined | null): string {
  switch (String(kind ?? '')) {
    case 'on_time':
      return 'On time';
    case 'late':
      return 'Late';
    case 'recovery':
      return 'Recovery';
    default:
      return '—';
  }
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * "2026-02" -> "February 2026". A key that is not in that shape is shown
 * exactly as stored rather than hidden, so a bad row is visible to whoever can
 * fix it instead of reading as an ordinary month.
 */
export function periodKeyLabel(key: string | undefined | null): string {
  const raw = String(key ?? '').trim();
  if (!raw) return '—';
  const m = /^(\d{4})-(\d{2})$/.exec(raw);
  if (!m) return raw;
  const name = MONTH_NAMES[Number(m[2]) - 1];
  return name ? `${name} ${m[1]}` : raw;
}

/**
 * How far behind a tree is, from its count of open missed periods.
 *
 * "Overdue" rather than "missed": the months are not yet written off, because
 * an approved recovery check-in can still close them.
 */
export function overdueLabel(openPeriods: number | undefined | null): string {
  const n = typeof openPeriods === 'number' && Number.isFinite(openPeriods) ? Math.max(0, Math.round(openPeriods)) : 0;
  return n === 0 ? 'Up to date' : `${plural(n, 'month')} overdue`;
}

/** What an AI inspection row was about. */
export function refTypeLabel(refType: string | undefined | null): string {
  switch (String(refType ?? '')) {
    // Both registration workflows log under this one: a tree joining the
    // programme, whether the member planted it or it was already standing.
    case 'tree_plant':
      return 'Joining the programme';
    case 'tree_verify':
      return 'Check-in';
    case 'tree_identity':
      return 'Photo comparison';
    default:
      return humanise(refType);
  }
}

/**
 * What an audit row means, for the actions whose code alone would mislead.
 *
 * `tree.forgive` names the zero payment, because the one thing a reader must
 * not conclude from the log is that forgiving a missed month compensated
 * anybody. Anything not listed falls back to its own code made readable.
 */
const ACTION_TEXT: Record<string, string> = {
  'tree.close': 'Confirmed a tree has died',
  'tree.reopen': 'Put a closed tree back in tracking',
  'tree.health': 'Corrected a tree’s recorded condition',
  'tree.forgive': 'Cleared overdue check-ins (paid nothing)',
  'trees.sweep': 'Ran the missed-window sweep',
};

export function actionLabel(action: string | undefined | null): string {
  const code = String(action ?? '');
  return ACTION_TEXT[code] ?? humanise(code.replace('.', ' '));
}

const GROUP_LABELS: Record<string, string> = {
  electricity: 'Electricity',
  cooking: 'Cooking gas',
  transport: 'Road and rail',
  air: 'Flying',
};

/** The largest footprint group's name with its share, e.g. "Flying · 48%". */
export function biggest(groups: Record<string, number>): string {
  const total = Object.values(groups).reduce((s, v) => s + v, 0);
  if (total <= 0) return '—';
  const [key, value] = Object.entries(groups).sort((a, b) => b[1] - a[1])[0];
  return `${GROUP_LABELS[key] ?? key} · ${Math.round((value / total) * 100)}%`;
}
