/** Shapes returned by the `api` function's /admin/ and /ngo/ routes. */

export interface ListResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

interface Doc {
  $id: string;
  $createdAt: string;
  $updatedAt?: string;
}

/**
 * A tree's observed condition. The empty string is "never assessed", which is
 * not the same as `uncertain`: that one means somebody looked and the photo
 * settled nothing.
 *
 * `dead_suspected` is a request for a human look, never a finding. Only
 * /admin/tree/close moves a tree to the `dead` status.
 *
 * `leafless_dormant` is bare of leaves but alive — the normal winter and dry
 * season state. It is a separate label from `dead_suspected` because the two
 * look alike in one photograph and confusing them is the mistake with the
 * worst consequence: a leafless neem in February written off as dead ends a
 * member's earning on a tree about to come back into leaf. It earns and does
 * not route to review.
 */
export type TreeHealth =
  | ''
  | 'healthy'
  | 'needs_care'
  | 'damaged'
  | 'leafless_dormant'
  | 'dead_suspected'
  | 'uncertain';

/** The six labels the server will accept on /admin/tree/health. */
export type HealthLabel = Exclude<TreeHealth, ''>;

/**
 * What a photo comparison concluded.
 *
 * Evidence about photographs, not an identification of a tree: two photos of
 * one tree a year apart can look like two trees, and two saplings of one
 * species can look like one. The server's vocabulary, verbatim, so a value
 * stored on a row and a value shown in the panel cannot drift apart.
 *
 * `UNCERTAIN` and `INSUFFICIENT_IMAGE` are separate because they ask different
 * things of the member: an unusable photo has a remedy (stand back, get the
 * trunk and the ground in frame) where an inconclusive comparison does not.
 */
export type IdentityVerdict =
  | ''
  | 'SAME_TREE_LIKELY'
  | 'DIFFERENT_TREE_SUSPECTED'
  | 'UNCERTAIN'
  | 'INSUFFICIENT_IMAGE';

/**
 * How the tree entered the programme.
 *
 * `planted` earns the planting credit. `existing` earns nothing for the
 * registration and the same monitoring credit per check-in thereafter. A row
 * written before the attribute existed carries no value, and reads as
 * `planted`: the programme was planting-only until then.
 */
export type TreeOrigin = '' | 'planted' | 'existing';

export type OriginLabel = Exclude<TreeOrigin, ''>;

/**
 * Roughly how old the tree looks, from the photograph. Coarse on purpose: a
 * photograph supports "sapling or mature tree" far better than an age.
 */
export type MaturityStage = '' | 'sapling' | 'young' | 'mature' | 'old' | 'unknown';

/**
 * How the tree compares in size with its reference photograph.
 *
 * Kept apart from the height a member types in: this is what the photographs
 * showed, that is what somebody measured, and the two disagreeing is worth
 * seeing.
 */
export type GrowthObservation = '' | 'grown' | 'unchanged' | 'smaller' | 'unclear';

export type CheckInKind = '' | 'on_time' | 'late' | 'recovery';

export type CheckInKindLabelled = Exclude<CheckInKind, ''>;

export interface TrackingStats {
  alive: number;
  atRisk: number;
  missed: number;
  /** at_risk + missed: the trees carrying open missed periods. */
  overdue: number;
  dead: number;
  awaitingReview: number;
  byHealth: Record<HealthLabel, number>;
  /** Trees with no condition on record: planted before the check, or never checked in. */
  healthUnknown: number;
  byCheckInKind: Record<CheckInKindLabelled, number>;
  missedPeriods: { total: number; open: number; recovered: number };
  recoveriesAwaitingReview: number;
  /** The two registration workflows, counted apart. */
  byOrigin: Record<OriginLabel, number>;
  /**
   * Existing-tree registrations waiting on a person, held for any reason — a
   * suspected duplicate, an unusable photo, a low trust score.
   *
   * Counted by origin and status rather than by asking whether
   * duplicateOfTreeId is set, which would both overcount (the field is null on
   * every row predating it) and undercount (it is empty when a registration is
   * held with no candidate tree to name).
   */
  registrationsAwaitingReview: number;
}

export interface Stats {
  users: { total: number; banned: number };
  trees: { total: number; byStatus: Record<string, number> };
  verifications: { total: number; byStatus: Record<string, number> };
  credits: { lifetimeIssued: number; spent: number; sampled: number; approximate: boolean };
  co2: { offsetGrams: number; sampled: number; approximate: boolean };
  queue: { trees: number; verifications: number };
  open: { flags: number; feedback: number; redemptions: number };
  tracking: TrackingStats;
  ai: AiStats;
}

export interface AiStats {
  windowDays: number;
  total: number;
  approve: number;
  review: number;
  reject: number;
  unavailable: number;
  avgLatencyMs: number;
  byModel: Record<string, { calls: number; unavailable: number; avgLatencyMs: number }>;
  enabled: boolean;
  model: string;
  onUnavailable: 'approve' | 'review';
  /** Whether new check-in photos are compared against the tree's own photos. */
  identityEnabled: boolean;
}

export interface QueueItem {
  kind: 'tree' | 'verification';
  id: string;
  createdAt: string;
  userId: string;
  userName: string;
  userEmail: string;
  trustScore: number | null;
  isBanned: boolean;
  title: string;
  treeId?: string;
  photoFileId?: string;
  lat?: number;
  lng?: number;
  accuracyM?: number;
  addressLabel?: string;
  distanceM?: number;
  heightCm?: number;
  reason?: string;
  aiVerdict?: string;
  aiConfidence?: number;
  aiModel?: string;
  // Below here: check-in items only. Tree items never carry these, so every
  // reader must treat them as absent rather than as a zero or an empty verdict.
  /** The permanent identity reference: the photo taken when the tree was registered. */
  originalPhotoFileId?: string;
  /** The newest photo that passed review, which is the other image the AI compared. */
  previousPhotoFileId?: string;
  checkInKind?: CheckInKind;
  isLate?: boolean;
  missedPeriodsBefore?: number;
  identityVerdict?: IdentityVerdict;
  identityConfidence?: number;
  identityEvidence?: string;
  healthStatus?: TreeHealth;
  healthConfidence?: number;
  healthEvidence?: string;
  /** What the member said about their own tree, kept apart from what the model concluded. */
  userCondition?: string;
  conditionNote?: string;
  growthNote?: string;
  treeStatus?: string;
  treeHeightCm?: number;
  treeVerificationCount?: number;
}

export interface QueueResult {
  items: QueueItem[];
  counts: { trees: number; verifications: number };
}

export interface Profile extends Doc {
  userId: string;
  name: string;
  email: string;
  creditsAvailable: number;
  creditsLifetime: number;
  creditsSpent: number;
  xp: number;
  level: number;
  treesPlanted: number;
  treesAlive: number;
  streakCount: number;
  trustScore: number;
  isBanned: boolean;
  banReason?: string;
  lastActiveAt?: string;
}

export interface Tree extends Doc {
  ownerId: string;
  speciesCode?: string;
  speciesName: string;
  nickname?: string;
  status: string;
  lat: number;
  lng: number;
  accuracyM?: number;
  addressLabel?: string;
  plantPhotoFileId?: string;
  verificationCount: number;
  consecutiveMisses: number;
  heightCm?: number;
  vestingMonths?: number;
  creditsVested: number;
  plantedAt: string;
  lastVerifiedAt?: string;
  rejectReason?: string;
  aiVerdict?: string;
  aiConfidence?: number;
  aiModel?: string;
  // The two registration workflows. Optional for the same reason as the
  // tracking fields below: these were added to a collection that already held
  // rows, so a tree registered before the change has no value for any of them.
  /** How it entered the programme. Absent reads as `planted`. */
  origin?: TreeOrigin;
  /**
   * When an existing tree was registered. Only the registration workflow
   * writes it, so a planted tree has none and `plantedAt` is the date to show.
   */
  registeredAt?: string;
  /** How old the tree looked in the photograph, as the model read it. */
  maturity?: MaturityStage;
  /** The model's species guess, kept beside the member's own choice, not over it. */
  speciesObserved?: string;
  speciesConfidence?: number;
  /**
   * The baseline views identity is measured against, comma-joined. One id for a
   * planted tree, several for a registered one — a mature tree photographed
   * from one side is hard to recognise from the other. Parse it with
   * `baselineFileIds`; handing the raw string to a photo component asks
   * /admin/photo for a file called "a,b".
   */
  baselinePhotoFileIds?: string;
  /** The tree this registration may duplicate, when a candidate was named. */
  duplicateOfTreeId?: string;
  /** How sure the photo comparison was about that candidate. */
  duplicateConfidence?: number;
  // Tracking. All optional: these were added to a collection that already held
  // rows, so an older tree has no value for any of them.
  healthStatus?: TreeHealth;
  healthConfidence?: number;
  healthAssessedAt?: string;
  /** Who produced the condition above — a model, a reviewer, or the member. */
  healthSource?: '' | 'ai' | 'admin' | 'user';
  lastApprovedPhotoFileId?: string;
  /** Only moves on an approval, unlike lastVerifiedAt which moves on every submission. */
  lastApprovedAt?: string;
  /** Lifetime count. consecutiveMisses is the one that resets on recovery. */
  missedPeriods?: number;
  recoveryCount?: number;
  lastRecoveredAt?: string;
  lastMissedPeriodKey?: string;
  identityVerdict?: IdentityVerdict;
  identityConfidence?: number;
  /** Written only by an audited admin decision. Inactivity alone never sets these. */
  closedAt?: string;
  closedReason?: string;
}

export interface Verification extends Doc {
  treeId: string;
  userId: string;
  monthKey: string;
  status: string;
  photoFileId?: string;
  lat?: number;
  lng?: number;
  accuracyM?: number;
  distanceM: number;
  heightCm?: number;
  creditsAwarded: number;
  rejectReason?: string;
  aiVerdict?: string;
  aiConfidence?: number;
  aiModel?: string;
  verifiedAt: string;
  kind?: CheckInKind;
  isLate?: boolean;
  /** Frozen at submission, so the timeline still reads right after a recovery resets the counters. */
  missedPeriodsBefore?: number;
  /** The scheduled period this answers, which is not always the month it arrived in. */
  periodKey?: string;
  healthStatus?: TreeHealth;
  healthConfidence?: number;
  healthEvidence?: string;
  identityVerdict?: IdentityVerdict;
  identityConfidence?: number;
  identityEvidence?: string;
  identityModel?: string;
  /** The exact photo this one was compared against. */
  comparedToFileId?: string;
  /** What the photographs showed about size, beside the height the member typed in. */
  growthObserved?: GrowthObservation;
  /** How old the tree looked in this photograph. */
  maturity?: MaturityStage;
  userCondition?: string;
  conditionNote?: string;
  growthNote?: string;
}

/**
 * One calendar period whose check-in window closed with nothing submitted.
 *
 * These rows are the durable record; the counters on the tree are caches of
 * them. A row is never deleted — the history of the miss is the point — so a
 * recovery marks it `recovered` instead.
 */
export interface MissedPeriod extends Doc {
  treeId: string;
  userId: string;
  /** 'YYYY-MM'. */
  periodKey: string;
  windowOpenedAt?: string;
  windowClosedAt?: string;
  detectedAt: string;
  /** Which miss this was in the unbroken run. */
  consecutiveIndex?: number;
  recovered?: boolean;
  recoveredAt?: string;
  recoveryVerificationId?: string;
  treeStatusAfter?: string;
}

// ---------------------------------------------------------------------------
// The one-tree review surface (/admin/tree/dossier)
// ---------------------------------------------------------------------------

export interface DossierPhotos {
  originalFileId: string;
  lastApprovedFileId: string;
  /** The submission in question. Empty unless a check-in is focused. */
  currentFileId: string;
  comparedToFileId: string;
  bucketId: string;
}

export interface DossierOwner {
  userId: string;
  name: string;
  email: string;
  trustScore: number | null;
  isBanned: boolean;
  treesPlanted: number;
  treesAlive: number;
  streakCount: number;
  creditsLifetime: number;
}

export interface HeightPoint {
  at: string;
  heightCm: number;
  monthKey: string;
}

/**
 * A credit movement traceable to this tree. The idempotency key is shown
 * because it is the thing that makes a second approval unable to pay twice.
 */
export interface CreditEntry {
  delta: number;
  source: string;
  note: string;
  occurredAt: string;
  idempotencyKey: string;
}

export interface Dossier {
  tree: Tree;
  /** The check-in being reviewed, when the dossier was opened on one. */
  focus: Verification | null;
  photos: DossierPhotos;
  owner: DossierOwner | null;
  verifications: Verification[];
  missedPeriods: MissedPeriod[];
  missedSummary: { total: number; open: number; openPeriodKeys: string[] };
  /** Approved readings only: a height on a held submission is not accepted as true. */
  heightHistory: HeightPoint[];
  flags: Flag[];
  unresolvedFlags: number;
  credits: { entries: CreditEntry[]; total: number };
  counts: { approved: number; held: number; rejected: number; recoveries: number };
}

/**
 * What one missed-window sweep did. It moves no credits: a missed period is
 * the absence of an event, so there is nothing to pay and nothing to reclaim.
 */
export interface SweepResult {
  startedAt: string;
  finishedAt: string;
  scanned: number;
  recorded: number;
  recordedPeriods: { treeId: string; periods: string[] }[];
  statusChanges: { treeId: string; from: string; to: string }[];
  /** Reminder stage name to how many were sent. */
  reminders: Record<string, number>;
  failures: { treeId: string; error: string }[];
  /** Trees whose gap was longer than the sweep walks in one pass. */
  truncated: string[];
  /** Where to resume when `done` is false. */
  cursor: string | null;
  done: boolean;
}

/**
 * What one recheck pass did.
 *
 * Unlike the sweep this one *does* move credits, which is why every field
 * below distinguishes a submission it approved from one it merely looked at.
 * `approved` is the only count that cost anything.
 */
export interface RecheckResult {
  startedAt: string;
  finishedAt: string;
  /** Held check-ins read this pass. */
  scanned: number;
  /** Of those, the ones held only by an outage and so eligible to be re-asked. */
  eligible: number;
  approved: number;
  credits: number;
  /** Rows where the model finally answered, and the answer was not a pass. */
  resolved: { id: string; reasons: string[] }[];
  /** Rows where the model was still unreachable, left exactly as found. */
  stillUnavailable: number;
  /** Why rows were passed over, by reason. */
  skipped: Record<string, number>;
  failures: { id: string; error: string }[];
  /** True when a `now` in the future was pulled back to the present. */
  clamped: boolean;
  cursor: string | null;
  done: boolean;
  /** False when `vision.recheck_enabled` is off, in which case nothing ran. */
  enabled: boolean;
}

export interface Flag extends Doc {
  userId: string;
  kind: string;
  severity: string;
  detail?: string;
  refType?: string;
  refId?: string;
  trustScoreDelta: number;
  resolved: boolean;
  resolution?: string;
  createdAt: string;
}

export interface Feedback extends Doc {
  userId: string;
  category: string;
  message: string;
  screenshotFileId?: string;
  refType?: string;
  refId?: string;
  appVersion?: string;
  platform?: string;
  deviceModel?: string;
  status: string;
  adminReply?: string;
  createdAt: string;
}

export interface Redemption extends Doc {
  userId: string;
  rewardTitle: string;
  type: string;
  creditsSpent: number;
  faceValueInr: number;
  status: string;
  voucherCode?: string;
  failureReason?: string;
  requestedAt: string;
}

export interface Inspection extends Doc {
  userId: string;
  refType?: string;
  refId?: string;
  provider: string;
  model: string;
  latencyMs: number;
  attempts: number;
  status: string;
  error?: string;
  action: string;
  confidence: number;
  verdict?: string;
  createdAt: string;
}

export interface AdminAction extends Doc {
  adminId: string;
  adminEmail?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  createdAt: string;
}

export interface ConfigSpec {
  type: 'bool' | 'int' | 'float' | 'enum' | 'string';
  min?: number;
  max?: number;
  options?: string[];
  label: string;
}

export interface ConfigItem {
  key: string;
  value: string;
  description?: string;
  spec: ConfigSpec;
}

export interface PhotoResult {
  dataUrl: string;
  mime: string;
  bytes: number;
}

/** The pill colours, named here so pure helpers can choose one without importing ui.tsx. */
export type PillTone = 'good' | 'warn' | 'bad' | 'info' | 'neutral';

export interface ReportSeriesPoint {
  month: string;
  treesPlanted: number;
  /** Trees that were already standing when a member registered them. */
  treesRegistered: number;
  checkins: number;
  newMembers: number;
  co2CreditedGrams: number;
}

export type FootprintReport =
  | { available: false; minMembers: number }
  | {
      available: true;
      minMembers: number;
      members: number;
      avgMonthKg: number;
      medianMonthKg: number;
      avgYearKg: number;
      groups: { electricity: number; cooking: number; transport: number; air: number };
      trend: { month: string; avgMonthKg: number | null }[];
    };

export interface Report {
  generatedAt: string;
  months: string[];
  capped: { trees: boolean; verifications: boolean; profiles: boolean; footprints: boolean };
  totals: {
    members: number;
    trees: number;
    livingTrees: number;
    acceptedTrees: number;
    survivalRate: number | null;
    approvedCheckins: number;
    co2CreditedGrams: number;
    creditsIssued: number;
    creditsSpent: number;
    /**
     * Kept apart so neither can be quoted as the other. A report that said "we
     * planted fifty trees" about thirty that were growing there already is the
     * claim an impact report must not make.
     */
    treesPlanted: number;
    treesRegistered: number;
  };
  byStatus: Record<string, number>;
  byOrigin: Record<OriginLabel, number>;
  series: ReportSeriesPoint[];
  bySpecies: { code: string; name: string; trees: number; alive: number }[];
  byCity: { city: string; trees: number }[];
  footprint: FootprintReport;
}

// ---------------------------------------------------------------------------
// Planting requests (/ngo/)
// ---------------------------------------------------------------------------

/**
 * Where one request stands.
 *
 *   open ──reply──▶ scheduled ──the member accepts──▶ confirmed ──▶ completed
 *                      │  ▲
 *      the member says │  │ reply again
 *      they cannot     ▼  │
 *                    declined
 *
 * `cancelled` is the member withdrawing while nothing is confirmed. The six
 * are the server's own vocabulary, and the only values it accepts as a filter.
 */
export type PlantingStatus =
  | 'open'
  | 'scheduled'
  | 'confirmed'
  | 'declined'
  | 'completed'
  | 'cancelled';

/**
 * What the member said about the slot that was proposed to them.
 *
 * A fresh reply clears it back to the empty string, because their old answer
 * was about the old slot and showing it against a new proposal would stamp
 * "declined" on something nobody has seen yet.
 */
export type PlantingAnswer = '' | 'accepted' | 'declined';

/**
 * A member's request for somewhere to plant, as the /ngo/ routes return it.
 *
 * Almost everything is optional because the server omits absent fields
 * entirely rather than sending empties. There is deliberately no `userId`: the
 * NGO arranges a planting with a person, and does not need their account id to
 * do it.
 *
 * Nothing on this record is paid for. The planting credit is earned later,
 * when the member registers the tree they planted.
 */
export interface PlantingRequest {
  id: string;
  status: PlantingStatus;
  userName?: string;
  /** Where the member is. A pin, a typed address, or both — the server requires one. */
  lat?: number;
  lng?: number;
  addressLabel?: string;
  note?: string;
  /** When the member would like to plant. Either end may be missing. */
  preferredFrom?: string;
  preferredTo?: string;
  /** The site the NGO offered. Absent until somebody has replied. */
  siteLat?: number;
  siteLng?: number;
  siteAddress?: string;
  meetingAt?: string;
  meetingPoint?: string;
  replyNotes?: string;
  repliedAt?: string;
  userResponse?: PlantingAnswer;
  respondedAt?: string;
  createdAt: string;
  updatedAt?: string;
}

/** One page of the NGO inbox. `nextCursor` is null on the last page. */
export interface PlantingPage {
  requests: PlantingRequest[];
  nextCursor: string | null;
}
