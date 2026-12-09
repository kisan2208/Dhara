import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/services/api.dart';
import '../core/services/location.dart';
import '../core/services/media.dart';
import '../core/services/vision.dart';
import '../data/models/tree.dart';
import '../data/repository.dart';
import 'auth_controller.dart';

/// Outcome of a plant or check-in submission.
///
/// `needsReview` is not a failure: the submission was accepted but routed to
/// manual review, so credits are withheld rather than denied. The UI has to
/// distinguish that from an outright rejection, which arrives as [ApiFailure].
class TreeSubmission {
  const TreeSubmission({
    required this.creditsAwarded,
    required this.needsReview,
    this.reasons = const [],
    this.streakBonus = 0,
    this.streak = 0,
    this.balance,
    this.vestedCount = 0,
    this.vestingMonths = 12,
    this.treeId,
    this.kind = TreeVerificationKind.unknown,
    this.identityVerdict = IdentityVerdict.none,
    this.identityConfidence = 0,
    this.healthStatus = TreeHealth.unknown,
    this.missedPeriods = 0,
    this.recoveredPeriods = const [],
  });

  final int creditsAwarded;
  final bool needsReview;
  final List<String> reasons;
  final int streakBonus;
  final int streak;
  final int? balance;
  final int vestedCount;
  final int vestingMonths;
  final String? treeId;

  /// What the server decided this submission was. The client asked for one of
  /// two routes; this is the answer, and it is what the UI reports.
  final TreeVerificationKind kind;

  final IdentityVerdict identityVerdict;
  final double identityConfidence;
  final TreeHealth healthStatus;

  /// Periods still outstanding after this submission.
  final int missedPeriods;

  /// The 'YYYY-MM' keys this submission closed. Never a list of months that
  /// earned anything: a recovery pays for the current month only.
  final List<String> recoveredPeriods;

  int get totalCredits => creditsAwarded + streakBonus;

  bool get isFullyVested => vestedCount >= vestingMonths;

  bool get isRecovery => kind == TreeVerificationKind.recovery;

  /// Approved and paid. Deliberately not "not a failure": a held submission is
  /// neither, and treating it as success is how a user came to believe credits
  /// had landed when they had not.
  bool get isApproved => !needsReview;
}

/// What the duplicate check made of a registration.
///
/// Mirrors the outcomes in functions/api/src/lib/duplicates.js. [duplicate]
/// never reaches this type: the server refuses that one outright, and it
/// arrives as an [ApiFailure] with code `tree_already_registered`.
enum DuplicateOutcome {
  clear('clear'),
  review('review'),
  duplicate('duplicate');

  const DuplicateOutcome(this.wire);
  final String wire;

  /// Absent or unrecognised reads as [clear], because this field only ever
  /// refines the wording of an outcome `needsReview` has already decided. It is
  /// never the thing that decides whether a registration was held.
  static DuplicateOutcome parse(Object? v) =>
      DuplicateOutcome.values.firstWhere(
        (o) => o.wire == v,
        orElse: () => DuplicateOutcome.clear,
      );
}

/// Outcome of registering a tree that was already standing.
///
/// A sibling of [TreeSubmission] rather than the same type, because the two
/// answer different questions. A check-in reports what it earned; this reports
/// what was recorded — and `creditsAwarded` is 0 by design
/// (`tree.register_credits`), so there is no payout to describe. The reward for
/// an existing tree is the monthly check-in, which starts next month.
class TreeRegistration {
  const TreeRegistration({
    required this.creditsAwarded,
    required this.needsReview,
    this.treeId,
    this.reasons = const [],
    this.balance,
    this.maturity = TreeMaturity.none,
    this.speciesObserved = '',
    this.duplicateOutcome = DuplicateOutcome.clear,
    this.duplicateTreeId = '',
    this.duplicateCandidates = 0,
    this.duplicateCompared = 0,
    this.nextVerifyAfter,
    this.verifyWindowEnd,
    this.workflow = '',
  });

  /// Whatever the server actually awarded, which is the only figure the app may
  /// show. Zero in every configuration shipped so far.
  final int creditsAwarded;

  final bool needsReview;
  final String? treeId;
  final List<String> reasons;
  final int? balance;

  /// What the photographs suggested about the tree's age, and what species the
  /// model thought it was. Both recorded beside the member's answers, never
  /// over them.
  final TreeMaturity maturity;
  final String speciesObserved;

  final DuplicateOutcome duplicateOutcome;
  final String duplicateTreeId;
  final int duplicateCandidates;
  final int duplicateCompared;

  /// When the first check-in opens. This is the reward, and it is the only
  /// thing here that pays.
  final DateTime? nextVerifyAfter;
  final DateTime? verifyWindowEnd;

  /// The server's own name for the path this took, `EXISTING_TREE_REGISTRATION`.
  final String workflow;

  bool get isApproved => !needsReview;

  /// Held because something nearby looked like it might be the same tree. Its
  /// own outcome: the registration was accepted, and what happens next is a
  /// person comparing two sets of photographs.
  bool get heldAsPossibleDuplicate =>
      needsReview && duplicateOutcome == DuplicateOutcome.review;

  factory TreeRegistration.fromMap(Map<String, dynamic> data) {
    final tree = data['tree'];
    final duplicate = data['duplicate'];
    final dup = duplicate is Map<String, dynamic>
        ? duplicate
        : const <String, dynamic>{};

    return TreeRegistration(
      creditsAwarded: _int(data['creditsAwarded']),
      needsReview: data['needsReview'] == true,
      treeId: tree is Map<String, dynamic> ? tree[r'$id'] as String? : null,
      reasons: _strings(data['reasons']),
      balance: data['balance'] is num ? _int(data['balance']) : null,
      maturity: TreeMaturity.parse(data['maturity']),
      speciesObserved: (data['speciesObserved'] ?? '') as String,
      duplicateOutcome: DuplicateOutcome.parse(dup['outcome']),
      duplicateTreeId: (dup['treeId'] ?? '') as String,
      duplicateCandidates: _int(dup['candidates']),
      duplicateCompared: _int(dup['compared']),
      nextVerifyAfter: _date(data['nextVerifyAfter']),
      verifyWindowEnd: _date(data['verifyWindowEnd']),
      workflow: (data['workflow'] ?? '') as String,
    );
  }
}

/// One tree's full record, straight from `/tree/history`.
///
/// Kept as its own type rather than three loose lists because the timeline, the
/// missed periods and whether a check-in is possible are only meaningful
/// together — and because `canCheckIn` is the server's answer, which the client
/// must not re-derive.
class TreeHistory {
  const TreeHistory({
    this.tree,
    this.verifications = const [],
    this.missedPeriods = const [],
    this.canCheckIn = false,
    this.checkInKind = TreeVerificationKind.unknown,
    this.blockedReason = '',
    this.nextVerifyAfter,
    this.verifyWindowEnd,
    this.totalMissed = 0,
    this.openMissed = 0,
    this.recoveredMissed = 0,
    this.openPeriodKeys = const [],
    this.firstMissedPeriodKey = '',
    this.lastMissedPeriodKey = '',
  });

  /// The server's copy of the tree, which may be fresher than the list cache.
  final Tree? tree;

  final List<TreeVerification> verifications;
  final List<TreeMissedPeriod> missedPeriods;

  final bool canCheckIn;
  final TreeVerificationKind checkInKind;

  /// Why a check-in is not possible: 'window_not_open' before the window opens,
  /// 'recovery_window_passed' once the tree is too far gone for the recovery
  /// route. Empty when [canCheckIn] is true.
  final String blockedReason;

  final DateTime? nextVerifyAfter;
  final DateTime? verifyWindowEnd;

  final int totalMissed;
  final int openMissed;
  final int recoveredMissed;
  final List<String> openPeriodKeys;
  final String firstMissedPeriodKey;
  final String lastMissedPeriodKey;

  /// Only the check-ins that were approved, newest first. The timeline shows
  /// everything; credits and growth may only be read from these.
  List<TreeVerification> get approved => verifications
      .where((v) => v.status == VerificationStatus.approved)
      .toList(growable: false);

  int get creditsEarned =>
      approved.fold(0, (sum, v) => sum + v.creditsAwarded);

  List<TreeMissedPeriod> get openPeriods =>
      missedPeriods.where((p) => p.isOpen).toList(growable: false);

  List<TreeMissedPeriod> get recoveredPeriods =>
      missedPeriods.where((p) => p.recovered).toList(growable: false);

  /// The recovery that is on offer, if any. A tree past the recovery window is
  /// the one case where an overdue tree has nothing the owner can do alone.
  bool get recoveryWindowPassed => blockedReason == 'recovery_window_passed';

  factory TreeHistory.fromMap(Map<String, dynamic> data) {
    final summary = data['summary'];
    final map = summary is Map<String, dynamic> ? summary : const {};
    final rawTree = data['tree'];

    return TreeHistory(
      tree: rawTree is Map<String, dynamic> ? Tree.fromMap(rawTree) : null,
      verifications: _rows(data['verifications'], TreeVerification.fromMap),
      missedPeriods: _rows(data['missedPeriods'], TreeMissedPeriod.fromMap),
      canCheckIn: data['canCheckIn'] == true,
      checkInKind: TreeVerificationKind.parse(data['checkInKind']),
      blockedReason: (data['blockedReason'] ?? '') as String,
      nextVerifyAfter: _date(data['nextVerifyAfter']),
      verifyWindowEnd: _date(data['verifyWindowEnd']),
      totalMissed: _int(map['total']),
      openMissed: _int(map['open']),
      recoveredMissed: _int(map['recovered']),
      openPeriodKeys: _strings(map['openPeriodKeys']),
      firstMissedPeriodKey: (map['firstMissedPeriodKey'] ?? '') as String,
      lastMissedPeriodKey: (map['lastMissedPeriodKey'] ?? '') as String,
    );
  }
}

final speciesProvider = FutureProvider<List<Species>>(
  (ref) => ref.watch(repositoryProvider).species(),
);

/// Verification history for one tree.
final treeVerificationsProvider =
    FutureProvider.family<List<TreeVerification>, String>(
  (ref, treeId) => ref.watch(repositoryProvider).verifications(treeId),
);

/// One tree's timeline, missed periods and check-in eligibility.
///
/// Goes through the function rather than three direct queries because the
/// missed-period rows are the part a client cannot assemble on its own, and
/// because `canCheckIn` has to be the server's answer — a client that decided
/// for itself would disagree with it the moment a clock drifted.
///
/// `retry: null` for the same reason as [forecastProvider]: Riverpod 3 would
/// otherwise retry a failure ten times over about forty seconds, and the detail
/// screen would sit on a shimmer that whole time instead of saying what went
/// wrong and offering the retry itself.
final treeHistoryProvider = FutureProvider.family<TreeHistory, String>(
  (ref, treeId) async {
    final data = await ref.watch(apiProvider).treeHistory(treeId);
    return TreeHistory.fromMap(data);
  },
  retry: (_, _) => null,
);

class TreesController extends AsyncNotifier<List<Tree>> {
  @override
  Future<List<Tree>> build() async {
    final userId = ref.watch(currentUserIdProvider);
    if (userId == null) return const [];
    return ref.watch(repositoryProvider).myTrees(userId);
  }

  Future<void> refresh() async {
    state = AsyncValue.data(await build());
  }

  /// Registers a newly planted tree.
  ///
  /// The photo is uploaded before the API call because the server needs a
  /// stored file to hash and audit. If the call is then rejected the orphaned
  /// file is harmless: it is private to the user and never referenced.
  Future<TreeSubmission> plant({
    required String photoPath,
    required LocationFix fix,
    required String speciesCode,
    required String nickname,
    int heightCm = 0,
  }) async {
    final userId = ref.read(currentUserIdProvider);
    if (userId == null) {
      throw const ApiFailure('not_signed_in', 'Please sign in again.');
    }

    final check = await ref.read(visionProvider).checkPlant(photoPath);
    final uploaded = await ref.read(mediaServiceProvider).processAndUpload(
          path: photoPath,
          userId: userId,
          prefix: 'plant',
        );

    final data = await ref.read(apiProvider).plantTree(
          speciesCode: speciesCode,
          nickname: nickname,
          lat: fix.lat,
          lng: fix.lng,
          accuracyM: fix.accuracyM,
          photoFileId: uploaded.fileId,
          phash: uploaded.phash,
          mocked: fix.isMocked,
          addressLabel: fix.address,
          plantConfidence: check.confidence,
          heightCm: heightCm,
          labels: check.labels,
          altitudeM: fix.altitudeM,
          altitudeAccuracyM: fix.altitudeAccuracyM,
          headingDeg: fix.headingDeg,
          speedMps: fix.speedMps,
          fixCapturedAt: fix.capturedAt,
        );

    await _settle();

    final tree = data['tree'];
    return TreeSubmission(
      creditsAwarded: _int(data['creditsAwarded']),
      needsReview: data['needsReview'] == true,
      reasons: _strings(data['reasons']),
      balance: data['balance'] is num ? _int(data['balance']) : null,
      treeId: tree is Map<String, dynamic> ? tree[r'$id'] as String? : null,
    );
  }

  /// Registers a tree that was already standing.
  ///
  /// The same shape as [plant] and deliberately a separate method: the server
  /// has two routes because the checks differ, and a single method with an
  /// `isExisting` flag would make the call site read as though one thing were
  /// happening.
  ///
  /// [photoPaths] is ordered, and the order is kept all the way through: the
  /// first photograph becomes the primary reference the tree is recognised by
  /// every month afterwards. Each is processed and uploaded in turn, because
  /// the server hashes and inspects every one of them.
  ///
  /// Awards nothing, and this method has no way to pretend otherwise: it
  /// reports the server's `creditsAwarded`, which is 0.
  Future<TreeRegistration> registerExisting({
    required List<String> photoPaths,
    required LocationFix fix,
    required String speciesCode,
    required String nickname,
    int heightCm = 0,
    String condition = '',
    String conditionNote = '',
  }) async {
    final userId = ref.read(currentUserIdProvider);
    if (userId == null) {
      throw const ApiFailure('not_signed_in', 'Please sign in again.');
    }
    if (photoPaths.isEmpty) {
      throw const ApiFailure(
        'missing_photo',
        'A photo of the tree is required.',
      );
    }

    // Only the primary view goes through the on-device labeller. It is a hint
    // the server may ignore, and running it over six photos would cost seconds
    // for nothing.
    final check = await ref.read(visionProvider).checkPlant(photoPaths.first);

    final media = ref.read(mediaServiceProvider);
    final fileIds = <String>[];
    final phashes = <String>[];
    for (final path in photoPaths) {
      final uploaded = await media.processAndUpload(
        path: path,
        userId: userId,
        prefix: 'register',
      );
      fileIds.add(uploaded.fileId);
      phashes.add(uploaded.phash);
    }

    final data = await ref.read(apiProvider).registerTree(
          speciesCode: speciesCode,
          nickname: nickname,
          lat: fix.lat,
          lng: fix.lng,
          accuracyM: fix.accuracyM,
          photoFileIds: fileIds,
          phashes: phashes,
          mocked: fix.isMocked,
          addressLabel: fix.address,
          plantConfidence: check.confidence,
          heightCm: heightCm,
          condition: condition,
          conditionNote: conditionNote,
          altitudeM: fix.altitudeM,
          altitudeAccuracyM: fix.altitudeAccuracyM,
          headingDeg: fix.headingDeg,
          speedMps: fix.speedMps,
          fixCapturedAt: fix.capturedAt,
        );

    await _settle();

    return TreeRegistration.fromMap(data);
  }

  /// Monthly check-in. The 30 m proof-of-presence rule is enforced server-side;
  /// the client checks distance first only to avoid a pointless upload.
  Future<TreeSubmission> verify({
    required String treeId,
    required String photoPath,
    required LocationFix fix,
    required int heightCm,
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) =>
      _submit(
        treeId: treeId,
        photoPath: photoPath,
        fix: fix,
        heightCm: heightCm,
        recovery: false,
        condition: condition,
        conditionNote: conditionNote,
        growthNote: growthNote,
      );

  /// Check-in on a tree that has already missed at least one period.
  ///
  /// Identical mechanics to [verify] — the same radius rule, the same upload,
  /// the same server authority. What differs is only which route is called, and
  /// the server decides the real kind regardless. The missed months earn
  /// nothing: an approved recovery pays the current month and no more.
  Future<TreeSubmission> recover({
    required String treeId,
    required String photoPath,
    required LocationFix fix,
    required int heightCm,
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) =>
      _submit(
        treeId: treeId,
        photoPath: photoPath,
        fix: fix,
        heightCm: heightCm,
        recovery: true,
        condition: condition,
        conditionNote: conditionNote,
        growthNote: growthNote,
      );

  Future<TreeSubmission> _submit({
    required String treeId,
    required String photoPath,
    required LocationFix fix,
    required int heightCm,
    required bool recovery,
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) async {
    final userId = ref.read(currentUserIdProvider);
    if (userId == null) {
      throw const ApiFailure('not_signed_in', 'Please sign in again.');
    }

    final check = await ref.read(visionProvider).checkPlant(photoPath);
    final uploaded = await ref.read(mediaServiceProvider).processAndUpload(
          path: photoPath,
          userId: userId,
          prefix: recovery ? 'recover' : 'verify',
        );

    final api = ref.read(apiProvider);
    final call = recovery ? api.recoverTree : api.verifyTree;
    final data = await call(
      treeId: treeId,
      lat: fix.lat,
      lng: fix.lng,
      accuracyM: fix.accuracyM,
      photoFileId: uploaded.fileId,
      phash: uploaded.phash,
      mocked: fix.isMocked,
      heightCm: heightCm,
      plantConfidence: check.confidence,
      labels: check.labels,
      condition: condition,
      conditionNote: conditionNote,
      growthNote: growthNote,
    );

    await _settle();
    ref.invalidate(treeVerificationsProvider(treeId));
    // The timeline, the missed periods and the next window all moved. Without
    // this the detail screen keeps showing the gap the user just closed.
    ref.invalidate(treeHistoryProvider(treeId));

    final identity = data['identity'];
    final health = data['health'];

    return TreeSubmission(
      creditsAwarded: _int(data['creditsAwarded']),
      needsReview: data['needsReview'] == true,
      reasons: _strings(data['reasons']),
      streakBonus: _int(data['streakBonus']),
      streak: _int(data['streak']),
      balance: data['balance'] is num ? _int(data['balance']) : null,
      vestedCount: _int(data['vestedCount']),
      vestingMonths: _int(data['vestingMonths'], 12),
      treeId: treeId,
      // The server's own classification, not the route that was called.
      kind: TreeVerificationKind.parse(data['kind']),
      identityVerdict: IdentityVerdict.parse(
        identity is Map<String, dynamic> ? identity['verdict'] : null,
      ),
      identityConfidence: identity is Map<String, dynamic>
          ? _dbl(identity['confidence'])
          : 0,
      healthStatus: TreeHealth.parse(
        health is Map<String, dynamic> ? health['status'] : null,
      ),
      missedPeriods: _int(data['missedPeriods']),
      recoveredPeriods: _strings(data['recoveredPeriods']),
    );
  }

  /// Credits moved, so the cached profile and tree rows are both stale.
  Future<void> _settle() async {
    await refresh();
    await ref.read(authControllerProvider.notifier).refreshProfile();
  }
}

final treesControllerProvider =
    AsyncNotifierProvider<TreesController, List<Tree>>(TreesController.new);

/// One tree, selected from the loaded list.
///
/// Deliberately a selector rather than its own fetch: the detail screen then
/// updates itself when a check-in refreshes the list, with no invalidation to
/// remember and no second read of a row the app already holds.
final treeByIdProvider = Provider.family<Tree?, String>((ref, treeId) {
  final trees = ref.watch(treesControllerProvider).value;
  if (trees == null) return null;
  for (final tree in trees) {
    if (tree.id == treeId) return tree;
  }
  return null;
});

/// Trees whose check-in window is open right now, soonest deadline first.
final treesDueProvider = Provider<List<Tree>>((ref) {
  final trees = ref.watch(treesControllerProvider).value ?? const <Tree>[];
  final due = trees.where((t) => t.isVerifiable).toList()
    ..sort((a, b) {
      final x = a.verifyWindowEnd;
      final y = b.verifyWindowEnd;
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return x.compareTo(y);
    });
  return due;
});

/// Trees that have already missed a period and can still be recovered, longest
/// gap first.
///
/// Deliberately disjoint from [treesDueProvider] in intent rather than in
/// membership: a tree inside its window that is also behind appears in both,
/// because it has two honest things to say. The card picks one action.
final treesOverdueProvider = Provider<List<Tree>>((ref) {
  final trees = ref.watch(treesControllerProvider).value ?? const <Tree>[];
  final overdue = trees.where((t) => t.isRecoverable).toList()
    ..sort((a, b) {
      final byMisses = b.consecutiveMisses.compareTo(a.consecutiveMisses);
      if (byMisses != 0) return byMisses;
      // Then by how long since anything was approved: null means never, which
      // is the longest gap of all.
      final x = a.lastApprovedAt;
      final y = b.lastApprovedAt;
      if (x == null && y == null) return 0;
      if (x == null) return -1;
      if (y == null) return 1;
      return x.compareTo(y);
    });
  return overdue;
});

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

/// Maps a JSON array of rows, skipping anything that is not an object.
///
/// A single malformed row must not cost the user the rest of their history.
List<T> _rows<T>(Object? v, T Function(Map<String, dynamic>) parse) {
  if (v is! List) return const [];
  return v.whereType<Map<String, dynamic>>().map(parse).toList(growable: false);
}

List<String> _strings(Object? v) {
  if (v is List) {
    return v.whereType<String>().where((s) => s.trim().isNotEmpty).toList();
  }
  return const [];
}
