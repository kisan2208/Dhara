import 'package:equatable/equatable.dart';

enum TreeStatus {
  pendingReview('pending_review', 'In review'),
  alive('alive', 'Alive'),
  atRisk('at_risk', 'Needs check-in'),
  missed('missed', 'Check-in missed'),
  dead('dead', 'Lost'),
  rejected('rejected', 'Rejected');

  const TreeStatus(this.wire, this.label);
  final String wire;
  final String label;

  static TreeStatus parse(Object? v) => TreeStatus.values.firstWhere(
        (s) => s.wire == v,
        orElse: () => TreeStatus.pendingReview,
      );

  bool get countsAsLiving =>
      this == TreeStatus.alive || this == TreeStatus.atRisk;
}

/// How the tree itself is doing, as distinct from whether its paperwork is up
/// to date.
///
/// [TreeStatus] answers "is this member keeping up with check-ins"; this
/// answers "is the tree alive and well". They move independently: a tree can be
/// `healthy` and `missed` at the same time, and conflating the two is what made
/// an overdue tree read as a dead one.
///
/// [unknown] is the honest state for the many rows written before the health
/// assessment existed. It is not a synonym for [uncertain], which is a verdict
/// the assessor actually reached.
///
/// [leaflessDormant] is the one that matters most to get right. A tree bare of
/// leaves in February is the normal state of a deciduous species and of many
/// Indian trees in the dry season — it is alive, it earns, and reading it as
/// [deadSuspected] would end a member's earning on a tree that is about to come
/// back into leaf. The two are kept apart here, in `treeHealthStyle`, and in
/// `HEALTH_STATUSES` server-side.
enum TreeHealth {
  healthy('healthy', 'Healthy'),
  needsCare('needs_care', 'Needs care'),
  damaged('damaged', 'Damaged'),
  leaflessDormant('leafless_dormant', 'Bare of leaves (dormant)'),
  deadSuspected('dead_suspected', 'May be dead'),
  uncertain('uncertain', 'Unclear'),
  unknown('', 'Not assessed');

  const TreeHealth(this.wire, this.label);
  final String wire;
  final String label;

  /// What a member may report about their own tree. Mirrors `USER_CONDITIONS`
  /// in functions/api/src/lib/health.js, in the same order — the server drops
  /// anything outside this list rather than guessing at it.
  ///
  /// [uncertain] is deliberately absent: it is a verdict an assessor reaches
  /// about a photograph, not something the person standing at the tree has to
  /// say about it.
  static const userSelectable = [
    TreeHealth.healthy,
    TreeHealth.needsCare,
    TreeHealth.damaged,
    TreeHealth.leaflessDormant,
    TreeHealth.deadSuspected,
  ];

  /// The server stores this as a plain string rather than an enum attribute so
  /// a further label can ship without a migration, which means an unrecognised
  /// value can arrive. It reads as [unknown] instead of throwing.
  static TreeHealth parse(Object? v) => TreeHealth.values.firstWhere(
        (h) => h.wire == v,
        orElse: () => TreeHealth.unknown,
      );

  bool get isAssessed => this != TreeHealth.unknown;

  /// Worth drawing the owner's attention to, as opposed to merely recorded.
  ///
  /// [leaflessDormant] is not here: out of season that is what a healthy tree
  /// looks like, and flagging it would make winter look like a die-off.
  bool get isConcerning =>
      this == TreeHealth.damaged || this == TreeHealth.deadSuspected;

  /// Conditions the server never acts on automatically, so a submission
  /// carrying one waits for a person. Mirrors `HEALTH_NEEDS_REVIEW`.
  ///
  /// Only ever used to word a prompt honestly before someone reports something.
  /// Whether a submission is actually held is the server's answer, and arrives
  /// as `needsReview`.
  bool get holdsForReview =>
      this == TreeHealth.deadSuspected || this == TreeHealth.uncertain;

  /// The sentence shown beside the label. Mirrors `healthMessage()`.
  String get message => switch (this) {
        TreeHealth.healthy => 'Looking healthy.',
        TreeHealth.needsCare => 'This tree looks like it needs some care.',
        TreeHealth.damaged => 'This tree looks damaged.',
        TreeHealth.leaflessDormant =>
          'Bare of leaves, which is normal out of season. The trunk and '
              'branches look like a living tree.',
        TreeHealth.deadSuspected =>
          'We could not see signs of life. Someone will review the photo '
              'before anything changes.',
        TreeHealth.uncertain =>
          'We could not read the condition from this photo.',
        TreeHealth.unknown => '',
      };
}

/// What a photo comparison concluded about whether this is the registered tree.
///
/// Evidence about photographs, never a finding about the tree. The model is a
/// general-purpose hosted vision model with no notion of *your* trees (see
/// docs/dhara-ai-dataset-spec.md §1): it compares two images, which is a far
/// weaker thing than identifying a tree. Every label here is therefore phrased
/// as an observation, and [caveat] travels with all of them.
///
/// None of these rejects anything by itself. [differentTreeSuspected] holds a
/// submission for a person, and so do the two uncertain answers.
enum IdentityVerdict {
  sameTreeLikely('SAME_TREE_LIKELY', 'Consistent with the registered tree'),
  differentTreeSuspected(
    'DIFFERENT_TREE_SUSPECTED',
    'May not be the registered tree',
  ),
  uncertain('UNCERTAIN', 'Could not tell whether this is the same tree'),
  insufficientImage('INSUFFICIENT_IMAGE', 'The photo cannot support a comparison'),
  none('', 'Not assessed');

  const IdentityVerdict(this.wire, this.label);
  final String wire;
  final String label;

  /// Mirrors `IDENTITY_CAVEAT` in functions/api/src/lib/identity.js. Shown
  /// wherever a verdict is, because the verdict on its own reads as a finding.
  static const caveat =
      'A photo comparison is evidence, not proof. Trees change with growth, '
      'pruning and season, and two trees of one species can look alike.';

  /// Tolerant of case and separators, because these are plain strings on the
  /// row rather than an enum attribute. An unrecognised value reads as [none] —
  /// "not assessed" claims nothing, where quietly promoting it to a match would
  /// let an unreadable verdict approve a payout.
  static IdentityVerdict parse(Object? v) {
    final raw = v is String
        ? v.trim().toUpperCase().replaceAll(RegExp(r'[\s-]+'), '_')
        : '';
    return IdentityVerdict.values.firstWhere(
      (i) => i.wire == raw,
      orElse: () => IdentityVerdict.none,
    );
  }

  bool get isCompared => this != IdentityVerdict.none;

  /// Something the member can actually do about it, where there is one.
  ///
  /// [insufficientImage] is the only verdict with a remedy: the photograph
  /// itself was unusable. [uncertain] means the photos were fine and the
  /// comparison settled nothing, so there is nothing to ask of them.
  String get remedy => this == IdentityVerdict.insufficientImage
      ? 'Stand back far enough to get the trunk and the ground around it in '
          'frame, then take the photo again.'
      : '';
}

/// How the tree entered the programme.
///
/// A declaration, not an inference: whether a sapling was planted by this
/// member this morning or by somebody else last year is not reliably visible in
/// a photograph. Mirrors `TREE_ORIGINS`.
enum TreeOrigin {
  planted('planted', 'Planted'),
  existing('existing', 'Already here');

  const TreeOrigin(this.wire, this.label);
  final String wire;
  final String label;

  /// Anything unrecognised — including absent — reads as [planted]. That is the
  /// schema default, so every row written before this attribute existed is
  /// correct: the programme was planting-only until then.
  static TreeOrigin parse(Object? v) => TreeOrigin.values.firstWhere(
        (o) => o.wire == v,
        orElse: () => TreeOrigin.planted,
      );

  bool get wasPlanted => this == TreeOrigin.planted;

  String get sentence => switch (this) {
        TreeOrigin.planted =>
          'You planted this tree and photographed it on the day.',
        TreeOrigin.existing =>
          'This tree was already standing when you registered it. Registering '
              'it earned nothing \u2014 its monthly check-ins earn exactly '
              'what any other tree\u2019s do.',
      };
}

/// Roughly how old the tree looks, from the photographs.
///
/// Coarse on purpose: a photograph supports "sapling or mature tree" far better
/// than an age in years. Mirrors `MATURITY_STAGES`.
///
/// [unclear] and [none] are different answers. [unclear] is the assessor
/// looking and declining to say; [none] is nothing having looked at all.
enum TreeMaturity {
  sapling('sapling', 'Sapling'),
  young('young', 'Young tree'),
  mature('mature', 'Mature tree'),
  old('old', 'Old tree'),
  unclear('unknown', 'Age unclear'),
  none('', 'Not assessed');

  const TreeMaturity(this.wire, this.label);
  final String wire;
  final String label;

  /// Tolerant in the same shape as `normaliseMaturity()`: nothing at all is
  /// [none], and a value this app has never heard of is [unclear] rather than
  /// [none] — something did look at the photograph, and saying otherwise would
  /// lose that.
  static TreeMaturity parse(Object? v) {
    final raw = v is String
        ? v.trim().toLowerCase().replaceAll(RegExp(r'[\s-]+'), '_')
        : '';
    if (raw.isEmpty) return TreeMaturity.none;
    return TreeMaturity.values.firstWhere(
      (m) => m.wire == raw,
      orElse: () => TreeMaturity.unclear,
    );
  }

  bool get isAssessed => this != TreeMaturity.none;
}

/// What the photographs showed about size since the baseline.
///
/// Kept apart from the height a member types in: this is what the images show,
/// that is what somebody measured, and the two disagreeing is worth seeing.
/// Mirrors `GROWTH_OBSERVATIONS`.
enum GrowthObservation {
  grown('grown', 'Grown since last time'),
  unchanged('unchanged', 'Same size as last time'),
  smaller('smaller', 'Looks smaller'),
  unclear('unclear', 'Size unclear'),
  none('', 'Not assessed');

  const GrowthObservation(this.wire, this.label);
  final String wire;
  final String label;

  static GrowthObservation parse(Object? v) {
    final raw = v is String ? v.trim().toLowerCase() : '';
    if (raw.isEmpty) return GrowthObservation.none;
    return GrowthObservation.values.firstWhere(
      (g) => g.wire == raw,
      orElse: () => GrowthObservation.unclear,
    );
  }

  bool get isAssessed => this != GrowthObservation.none;
}

class Species extends Equatable {
  const Species({
    required this.code,
    required this.name,
    this.scientificName = '',
    this.emoji = '\u{1F333}',
    this.co2PerYearGrams = 0,
    this.creditsPerVerification = 10,
    this.matureHeightCm = 0,
    this.careTip = '',
  });

  final String code;
  final String name;
  final String scientificName;
  final String emoji;
  final int co2PerYearGrams;
  final int creditsPerVerification;
  final int matureHeightCm;
  final String careTip;

  factory Species.fromMap(Map<String, dynamic> m) => Species(
        code: (m['code'] ?? '') as String,
        name: (m['name'] ?? '') as String,
        scientificName: (m['scientificName'] ?? '') as String,
        emoji: (m['emoji'] ?? '\u{1F333}') as String,
        co2PerYearGrams: _int(m['co2PerYearGrams']),
        creditsPerVerification: _int(m['creditsPerVerification'], 10),
        matureHeightCm: _int(m['matureHeightCm']),
        careTip: (m['careTip'] ?? '') as String,
      );

  @override
  List<Object?> get props => [code, name];
}

class Tree extends Equatable {
  const Tree({
    required this.id,
    required this.ownerId,
    required this.speciesCode,
    required this.speciesName,
    required this.lat,
    required this.lng,
    required this.plantedAt,
    required this.status,
    this.nickname,
    this.addressLabel,
    this.plantPhotoFileId,
    this.accuracyM = 0,
    this.verificationCount = 0,
    this.consecutiveMisses = 0,
    this.heightCm = 0,
    this.creditsVested = 0,
    this.creditsPending = 0,
    this.vestingMonths = 12,
    this.nextVerifyAfter,
    this.verifyWindowEnd,
    this.lastVerifiedAt,
    this.rejectReason,
    this.markerCode,
    this.altitudeM = 0,
    this.altitudeAccuracyM = 0,
    this.headingDeg = 0,
    this.speedMps = 0,
    this.fixCapturedAt,
    this.health = TreeHealth.unknown,
    this.healthConfidence = 0,
    this.healthAssessedAt,
    this.healthSource = '',
    this.lastApprovedPhotoFileId,
    this.lastApprovedAt,
    this.missedPeriods = 0,
    this.recoveryCount = 0,
    this.lastRecoveredAt,
    this.lastMissedPeriodKey = '',
    this.identityVerdict = IdentityVerdict.none,
    this.identityConfidence = 0,
    this.closedAt,
    this.closedReason = '',
    this.origin = TreeOrigin.planted,
    this.registeredAt,
    this.maturity = TreeMaturity.none,
    this.speciesObserved = '',
    this.speciesConfidence = 0,
    this.baselinePhotoFileIds = const [],
    this.duplicateOfTreeId = '',
    this.duplicateConfidence = 0,
  });

  final String id;
  final String ownerId;
  final String speciesCode;
  final String speciesName;
  final String? nickname;
  final double lat;
  final double lng;
  final double accuracyM;
  final String? addressLabel;
  final String? plantPhotoFileId;
  final DateTime plantedAt;
  final TreeStatus status;
  final String? rejectReason;
  final int verificationCount;
  final int consecutiveMisses;
  final int heightCm;
  final int creditsVested;
  final int creditsPending;
  final int vestingMonths;
  final DateTime? nextVerifyAfter;
  final DateTime? verifyWindowEnd;
  final DateTime? lastVerifiedAt;
  final String? markerCode;

  /// The rest of the GPS reading taken when the tree was registered.
  ///
  /// Zero means "the device did not report it", not a measured zero — see
  /// [hasAltitude]. These are kept for the audit trail rather than any
  /// calculation; nothing in the credit maths reads them.
  final double altitudeM;
  final double altitudeAccuracyM;
  final double headingDeg;
  final double speedMps;

  /// The device clock at the moment of the fix. Distinct from [plantedAt], which
  /// is the server's time and stays the authority.
  final DateTime? fixCapturedAt;

  // --- Condition, missed periods and recovery -------------------------------

  /// How the tree itself is doing. Independent of [status], which only tracks
  /// whether check-ins are up to date.
  final TreeHealth health;
  final double healthConfidence;
  final DateTime? healthAssessedAt;

  /// `ai`, `admin` or `user` — who reached the verdict in [health]. Shown
  /// because "a model guessed" and "a reviewer decided" carry different weight,
  /// and the owner is entitled to know which one they are looking at.
  final String healthSource;

  /// The newest photo that actually passed review.
  ///
  /// [plantPhotoFileId] stays the permanent identity reference; this is the
  /// second image of the pair a comparison is made from. Null on a tree that
  /// has never had a check-in approved.
  final String? lastApprovedPhotoFileId;

  /// When a check-in was last *approved*, as opposed to [lastVerifiedAt], which
  /// moves on every attempt including ones held for review or rejected. Only
  /// this one answers "when do we last know this tree was standing".
  final DateTime? lastApprovedAt;

  /// Lifetime count of periods this tree missed, which never falls. Distinct
  /// from [consecutiveMisses], which resets to zero on a recovery — so a tree
  /// can read "0 in a row" and still have three missed months in its history.
  final int missedPeriods;

  final int recoveryCount;
  final DateTime? lastRecoveredAt;

  /// 'YYYY-MM' of the most recent missed period, or empty if none.
  final String lastMissedPeriodKey;

  /// The last photo comparison against the planting photo. Evidence for a
  /// reviewer, not a decision: see [IdentityVerdict].
  final IdentityVerdict identityVerdict;
  final double identityConfidence;

  /// Set only when a tree is permanently closed, which takes an audited admin
  /// decision. Going quiet never writes these — inactivity is recoverable.
  final DateTime? closedAt;
  final String closedReason;

  // --- Where the tree came from ---------------------------------------------

  /// Planted by this member, or already standing when they registered it.
  ///
  /// Defaults to [TreeOrigin.planted], which is what every row written before
  /// the second workflow existed actually is.
  final TreeOrigin origin;

  /// When an existing tree was registered. Null on a planted tree, where
  /// [plantedAt] is the same moment and means something stronger.
  final DateTime? registeredAt;

  /// Roughly how old the tree looks, as last read off a photograph.
  final TreeMaturity maturity;

  /// The species the model proposed, kept beside [speciesCode] rather than over
  /// it. The member's choice is what the tree is recorded as; this is a second
  /// opinion, and the two disagreeing is worth a look.
  final String speciesObserved;
  final double speciesConfidence;

  /// The baseline views taken at registration, in order. The first is
  /// [plantPhotoFileId] — the primary reference every later comparison is made
  /// against. A planted tree has exactly one; an existing tree has several,
  /// because a full-grown tree photographed from one side is genuinely hard to
  /// recognise from the other.
  final List<String> baselinePhotoFileIds;

  /// The tree this one looked like at registration, if anything nearby did.
  /// Kept even after a reviewer clears it: the near-miss is the useful record.
  final String duplicateOfTreeId;
  final double duplicateConfidence;

  bool get hasAltitude => altitudeM != 0 || altitudeAccuracyM > 0;

  /// The date this tree joined the programme, whichever way it joined.
  DateTime get joinedAt => registeredAt ?? plantedAt;

  /// Whether the model's species guess says anything the member's choice does
  /// not. An agreeing guess is not worth screen space.
  bool get speciesGuessDiffers {
    final guess = speciesObserved.trim().toLowerCase();
    if (guess.isEmpty) return false;
    return guess != speciesName.trim().toLowerCase() &&
        guess != speciesCode.trim().toLowerCase();
  }

  factory Tree.fromMap(Map<String, dynamic> m) => Tree(
        id: (m[r'$id'] ?? '') as String,
        ownerId: (m['ownerId'] ?? '') as String,
        speciesCode: (m['speciesCode'] ?? 'other') as String,
        speciesName: (m['speciesName'] ?? 'Tree') as String,
        nickname: m['nickname'] as String?,
        lat: _dbl(m['lat']),
        lng: _dbl(m['lng']),
        accuracyM: _dbl(m['accuracyM']),
        addressLabel: m['addressLabel'] as String?,
        plantPhotoFileId: m['plantPhotoFileId'] as String?,
        plantedAt: _date(m['plantedAt']) ?? DateTime.now(),
        status: TreeStatus.parse(m['status']),
        rejectReason: m['rejectReason'] as String?,
        verificationCount: _int(m['verificationCount']),
        consecutiveMisses: _int(m['consecutiveMisses']),
        heightCm: _int(m['heightCm']),
        creditsVested: _int(m['creditsVested']),
        creditsPending: _int(m['creditsPending']),
        vestingMonths: _int(m['vestingMonths'], 12),
        nextVerifyAfter: _date(m['nextVerifyAfter']),
        verifyWindowEnd: _date(m['verifyWindowEnd']),
        lastVerifiedAt: _date(m['lastVerifiedAt']),
        markerCode: m['markerCode'] as String?,
        altitudeM: _dbl(m['altitudeM']),
        altitudeAccuracyM: _dbl(m['altitudeAccuracyM']),
        headingDeg: _dbl(m['headingDeg']),
        speedMps: _dbl(m['speedMps']),
        fixCapturedAt: _date(m['fixCapturedAt']),
        health: TreeHealth.parse(m['healthStatus']),
        healthConfidence: _dbl(m['healthConfidence']),
        healthAssessedAt: _date(m['healthAssessedAt']),
        healthSource: (m['healthSource'] ?? '') as String,
        lastApprovedPhotoFileId: m['lastApprovedPhotoFileId'] as String?,
        lastApprovedAt: _date(m['lastApprovedAt']),
        missedPeriods: _int(m['missedPeriods']),
        recoveryCount: _int(m['recoveryCount']),
        lastRecoveredAt: _date(m['lastRecoveredAt']),
        lastMissedPeriodKey: (m['lastMissedPeriodKey'] ?? '') as String,
        identityVerdict: IdentityVerdict.parse(m['identityVerdict']),
        identityConfidence: _dbl(m['identityConfidence']),
        closedAt: _date(m['closedAt']),
        closedReason: (m['closedReason'] ?? '') as String,
        origin: TreeOrigin.parse(m['origin']),
        registeredAt: _date(m['registeredAt']),
        maturity: TreeMaturity.parse(m['maturity']),
        speciesObserved: (m['speciesObserved'] ?? '') as String,
        speciesConfidence: _dbl(m['speciesConfidence']),
        baselinePhotoFileIds: _ids(m['baselinePhotoFileIds']),
        duplicateOfTreeId: (m['duplicateOfTreeId'] ?? '') as String,
        duplicateConfidence: _dbl(m['duplicateConfidence']),
      );

  String get displayName =>
      (nickname != null && nickname!.trim().isNotEmpty) ? nickname! : speciesName;

  /// Credits only vest as the tree survives, so a fraudster would have to
  /// maintain a fake tree for a full year to earn out.
  double get vestingProgress =>
      (verificationCount / vestingMonths).clamp(0.0, 1.0);

  bool get isFullyVested => verificationCount >= vestingMonths;

  /// True when the monthly window is open right now.
  bool get isVerifiable {
    if (!status.countsAsLiving && status != TreeStatus.missed) return false;
    final now = DateTime.now();
    final opens = nextVerifyAfter;
    if (opens == null) return true;
    if (now.isBefore(opens)) return false;
    final closes = verifyWindowEnd;
    if (closes != null && now.isAfter(closes)) return false;
    return true;
  }

  Duration? get untilVerifyOpens {
    final opens = nextVerifyAfter;
    if (opens == null) return null;
    final d = opens.difference(DateTime.now());
    return d.isNegative ? null : d;
  }

  Duration? get untilWindowCloses {
    final closes = verifyWindowEnd;
    if (closes == null || !isVerifiable) return null;
    final d = closes.difference(DateTime.now());
    return d.isNegative ? null : d;
  }

  // --- What the owner has to do about this tree -----------------------------
  //
  // Four questions that used to be answered by reading [isVerifiable] alone,
  // which is why an overdue tree offered nothing to do: that getter is only
  // ever true while the on-time window is open, and goes false the moment it
  // closes. Recovery is a separate state with its own entry point.

  /// Behind on check-ins: at least one period closed with nothing submitted.
  ///
  /// Reads the server's own counter first and falls back to the status, because
  /// `consecutiveMisses` is zero on an older row the sweeper has not reached
  /// while the status already says `missed`.
  bool get isOverdue =>
      consecutiveMisses > 0 ||
      status == TreeStatus.missed ||
      status == TreeStatus.atRisk;

  /// Overdue and still worth saving.
  ///
  /// Inactivity alone never closes a tree, so this stays true however long the
  /// gap: only an admin decision ([isClosed]) or a registration still awaiting
  /// its first review takes recovery off the table. A tree the owner can still
  /// walk up to must never be presented as lost.
  bool get isRecoverable =>
      isOverdue &&
      status != TreeStatus.dead &&
      status != TreeStatus.rejected &&
      status != TreeStatus.pendingReview;

  /// Something is waiting on the owner right now, by either route.
  bool get needsAction => isVerifiable || isRecoverable;

  /// Permanently finished, by an audited decision rather than by neglect.
  bool get isClosed =>
      status == TreeStatus.dead || status == TreeStatus.rejected;

  /// Whether any future check-in on this tree could still pay.
  ///
  /// Missed months earn nothing, ever, so this is not a statement about the
  /// gap — a recovered tree resumes earning from the month it is recovered in.
  bool get canEverEarnAgain => !isClosed;

  int get ageInDays => DateTime.now().difference(plantedAt).inDays;

  /// How long the tree has gone without an *approved* check-in, or null if it
  /// has never had one. Measured from [lastApprovedAt] rather than
  /// [lastVerifiedAt]: an attempt that was held or rejected proves nothing.
  Duration? get sinceLastApproved {
    final last = lastApprovedAt;
    return last == null ? null : DateTime.now().difference(last);
  }

  @override
  List<Object?> get props => [
        id,
        status,
        verificationCount,
        creditsVested,
        heightCm,
        nextVerifyAfter,
        lastVerifiedAt,
        // The tracking fields the server moves on a check-in or a sweep. Absent
        // from this list, Equatable reports an updated tree as equal to the one
        // in the cached list and the card keeps showing the old condition.
        health,
        healthAssessedAt,
        lastApprovedAt,
        lastApprovedPhotoFileId,
        consecutiveMisses,
        missedPeriods,
        recoveryCount,
        identityVerdict,
        closedAt,
        // Both move on a check-in, so a card that reads either of them has to
        // rebuild when they change.
        maturity,
        origin,
      ];
}

enum VerificationStatus {
  approved('approved'),
  rejected('rejected'),
  manualReview('manual_review');

  const VerificationStatus(this.wire);
  final String wire;

  static VerificationStatus parse(Object? v) =>
      VerificationStatus.values.firstWhere(
        (s) => s.wire == v,
        orElse: () => VerificationStatus.manualReview,
      );
}

/// What kind of check-in a verification was.
///
/// Decided by the server from its own schedule and clock; the client never
/// computes or sends it. [unknown] covers every row written before the field
/// existed, which is most of them — those must read as "a check-in" rather
/// than being mislabelled as on-time.
enum TreeVerificationKind {
  onTime('on_time', 'On-time check-in'),
  // Not `late`: that is a reserved word in Dart and cannot name a member.
  lateCheckIn('late', 'Late check-in'),
  recovery('recovery', 'Recovery'),
  unknown('', 'Check-in');

  const TreeVerificationKind(this.wire, this.label);
  final String wire;
  final String label;

  static TreeVerificationKind parse(Object? v) =>
      TreeVerificationKind.values.firstWhere(
        (k) => k.wire == v,
        orElse: () => TreeVerificationKind.unknown,
      );
}

class TreeVerification extends Equatable {
  const TreeVerification({
    required this.id,
    required this.treeId,
    required this.monthKey,
    required this.status,
    required this.verifiedAt,
    this.photoFileId,
    this.distanceM = 0,
    this.heightCm = 0,
    this.creditsAwarded = 0,
    this.rejectReason,
    this.plantConfidence = 0,
    this.kind = TreeVerificationKind.unknown,
    this.isLate = false,
    this.missedPeriodsBefore = 0,
    this.periodKey = '',
    this.health = TreeHealth.unknown,
    this.healthConfidence = 0,
    this.healthEvidence = '',
    this.identityVerdict = IdentityVerdict.none,
    this.identityConfidence = 0,
    this.identityEvidence = '',
    this.identityModel = '',
    this.comparedToFileId,
    this.userCondition = TreeHealth.unknown,
    this.conditionNote = '',
    this.growthNote = '',
    this.growthObserved = GrowthObservation.none,
    this.maturity = TreeMaturity.none,
  });

  final String id;
  final String treeId;
  final String monthKey;
  final VerificationStatus status;
  final DateTime verifiedAt;
  final String? photoFileId;
  final double distanceM;
  final int heightCm;
  final int creditsAwarded;
  final String? rejectReason;
  final double plantConfidence;

  final TreeVerificationKind kind;
  final bool isLate;

  /// How many periods the tree had already missed when this landed. Frozen on
  /// the row so the timeline still reads correctly after a recovery resets the
  /// counters on the tree itself.
  final int missedPeriodsBefore;

  /// The scheduled period this answers, which is not always the month it was
  /// submitted in: a window opening on 28 February closes in March. [monthKey]
  /// stays the submission month because the credit idempotency key is built
  /// from it.
  final String periodKey;

  final TreeHealth health;
  final double healthConfidence;
  final String healthEvidence;

  final IdentityVerdict identityVerdict;
  final double identityConfidence;
  final String identityEvidence;
  final String identityModel;

  /// The photo this one was compared against, so the owner sees the exact pair
  /// the comparison was made from.
  final String? comparedToFileId;

  /// What the owner reported, kept separate from [health], which is what the
  /// assessor concluded. Disagreement between the two is information, not an
  /// error to be smoothed over.
  final TreeHealth userCondition;
  final String conditionNote;
  final String growthNote;

  /// What the photographs showed about size, as against [heightCm], which is
  /// what the member typed. Absent on every row written before the comparison
  /// asked the question.
  final GrowthObservation growthObserved;

  /// How old the tree looked in this photograph.
  final TreeMaturity maturity;

  factory TreeVerification.fromMap(Map<String, dynamic> m) => TreeVerification(
        id: (m[r'$id'] ?? '') as String,
        treeId: (m['treeId'] ?? '') as String,
        monthKey: (m['monthKey'] ?? '') as String,
        status: VerificationStatus.parse(m['status']),
        verifiedAt: _date(m['verifiedAt']) ?? DateTime.now(),
        photoFileId: m['photoFileId'] as String?,
        distanceM: _dbl(m['distanceM']),
        heightCm: _int(m['heightCm']),
        creditsAwarded: _int(m['creditsAwarded']),
        rejectReason: m['rejectReason'] as String?,
        plantConfidence: _dbl(m['plantConfidence']),
        kind: TreeVerificationKind.parse(m['kind']),
        isLate: m['isLate'] == true,
        missedPeriodsBefore: _int(m['missedPeriodsBefore']),
        periodKey: (m['periodKey'] ?? '') as String,
        health: TreeHealth.parse(m['healthStatus']),
        healthConfidence: _dbl(m['healthConfidence']),
        healthEvidence: (m['healthEvidence'] ?? '') as String,
        identityVerdict: IdentityVerdict.parse(m['identityVerdict']),
        identityConfidence: _dbl(m['identityConfidence']),
        identityEvidence: (m['identityEvidence'] ?? '') as String,
        identityModel: (m['identityModel'] ?? '') as String,
        comparedToFileId: m['comparedToFileId'] as String?,
        userCondition: TreeHealth.parse(m['userCondition']),
        conditionNote: (m['conditionNote'] ?? '') as String,
        growthNote: (m['growthNote'] ?? '') as String,
        growthObserved: GrowthObservation.parse(m['growthObserved']),
        maturity: TreeMaturity.parse(m['maturity']),
      );

  /// A recovery closed a gap, so it reads differently in the timeline whether
  /// the server labelled it `recovery` or merely `late`.
  bool get closedAGap =>
      kind == TreeVerificationKind.recovery || missedPeriodsBefore > 0;

  @override
  List<Object?> get props => [id, status, creditsAwarded, kind, health];
}

/// One calendar period a tree's check-in window closed on with nothing
/// submitted.
///
/// Written only by the server, and never deleted: a recovery sets [recovered]
/// rather than removing the row, because the gap having happened is the point.
/// Nothing here can pay or claw back — a missed period is the absence of an
/// event.
class TreeMissedPeriod extends Equatable {
  const TreeMissedPeriod({
    required this.id,
    required this.treeId,
    required this.periodKey,
    this.userId = '',
    this.windowOpenedAt,
    this.windowClosedAt,
    this.detectedAt,
    this.consecutiveIndex = 1,
    this.recovered = false,
    this.recoveredAt,
    this.recoveryVerificationId = '',
    this.treeStatusAfter = '',
  });

  final String id;
  final String treeId;
  final String userId;

  /// 'YYYY-MM'.
  final String periodKey;

  final DateTime? windowOpenedAt;
  final DateTime? windowClosedAt;
  final DateTime? detectedAt;

  /// Which miss this was in the unbroken run, so "three months in a row" is
  /// answerable from the rows alone.
  final int consecutiveIndex;

  final bool recovered;
  final DateTime? recoveredAt;
  final String recoveryVerificationId;

  /// The status the tree was moved to when this miss was recorded, so the
  /// ladder it walked is auditable after the fact.
  final String treeStatusAfter;

  factory TreeMissedPeriod.fromMap(Map<String, dynamic> m) => TreeMissedPeriod(
        id: (m[r'$id'] ?? '') as String,
        treeId: (m['treeId'] ?? '') as String,
        userId: (m['userId'] ?? '') as String,
        periodKey: (m['periodKey'] ?? '') as String,
        windowOpenedAt: _date(m['windowOpenedAt']),
        windowClosedAt: _date(m['windowClosedAt']),
        detectedAt: _date(m['detectedAt']),
        consecutiveIndex: _int(m['consecutiveIndex'], 1),
        recovered: m['recovered'] == true,
        recoveredAt: _date(m['recoveredAt']),
        recoveryVerificationId: (m['recoveryVerificationId'] ?? '') as String,
        treeStatusAfter: (m['treeStatusAfter'] ?? '') as String,
      );

  /// Still open: no approved recovery has closed this gap yet.
  bool get isOpen => !recovered;

  /// The month this period refers to, for display. Null if [periodKey] is not
  /// the 'YYYY-MM' the server promises — a malformed key must not crash a
  /// history screen.
  DateTime? get month {
    final parts = periodKey.split('-');
    if (parts.length != 2) return null;
    final year = int.tryParse(parts[0]);
    final month = int.tryParse(parts[1]);
    if (year == null || month == null || month < 1 || month > 12) return null;
    return DateTime(year, month);
  }

  @override
  List<Object?> get props => [id, periodKey, recovered, recoveredAt];
}

int _int(Object? v, [int fallback = 0]) {
  if (v is int) return v;
  if (v is num) return v.round();
  if (v is String) return int.tryParse(v) ?? fallback;
  return fallback;
}

double _dbl(Object? v, [double fallback = 0]) {
  if (v is double) return v;
  if (v is num) return v.toDouble();
  if (v is String) return double.tryParse(v) ?? fallback;
  return fallback;
}

DateTime? _date(Object? v) {
  if (v is String && v.isNotEmpty) return DateTime.tryParse(v);
  return null;
}

/// Splits the comma-joined file-id list the server writes.
///
/// Stored as one string because Appwrite string arrays cannot be widened the
/// way an ordinary attribute can. Order is load-bearing: the first id is the
/// primary reference photograph.
List<String> _ids(Object? v) {
  if (v is List) {
    return v
        .whereType<String>()
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .toList(growable: false);
  }
  if (v is! String || v.trim().isEmpty) return const [];
  return v
      .split(',')
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList(growable: false);
}
