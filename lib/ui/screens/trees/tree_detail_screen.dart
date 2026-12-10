import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../../core/config/env.dart';
import '../../../core/services/media.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/formatters.dart';
import '../../../core/utils/growth.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/tree.dart';
import '../../../state/trees_controller.dart';
import '../../widgets/common.dart';
import '../../widgets/motion.dart';
import '../../widgets/tree_care_widgets.dart';
import '../../widgets/tree_map.dart';
import '../../widgets/tree_tracking_widgets.dart';
import 'recover_tree_screen.dart';
import 'trees_screen.dart';
import 'verify_tree_screen.dart';

/// One tree: its condition, where it stands, what it earned, and every month it
/// was or was not checked in on.
///
/// Driven by `/tree/history` rather than a direct query, because the months
/// this tree missed are only readable through the function — and a timeline
/// that shows submissions but not the gaps between them is the version that let
/// people believe nothing had happened.
class TreeDetailScreen extends ConsumerWidget {
  const TreeDetailScreen({super.key, required this.treeId});

  final String treeId;

  static Future<void> push(BuildContext context, String treeId) {
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => TreeDetailScreen(treeId: treeId)),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tree = ref.watch(treeByIdProvider(treeId));
    final loading = ref.watch(treesControllerProvider).isLoading;

    if (tree == null) {
      return Scaffold(
        backgroundColor: AppColors.canvas,
        appBar: AppBar(title: const Text('Tree')),
        body: loading
            ? const Center(child: CircularProgressIndicator())
            : const EmptyState(
                emoji: '\u{1F50D}',
                title: 'Tree not found',
                message: 'This tree is no longer in your list.',
              ),
      );
    }

    final style = treeStatusStyle(tree.status);
    final history = ref.watch(treeHistoryProvider(treeId));
    // The tree row itself is already loaded, so a failed history read costs the
    // timeline and the missed months — not the condition, the photos, the map
    // or the credits. Those stay on screen rather than being replaced by a
    // full-page error for a call that only adds to them.
    final record = history.value;

    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(treeVerificationsProvider(treeId));
          ref.invalidate(treeHistoryProvider(treeId));
          await ref.read(treesControllerProvider.notifier).refresh();
        },
        color: AppColors.green,
        child: CustomScrollView(
          slivers: [
            SliverAppBar(
              pinned: true,
              expandedHeight: 250,
              backgroundColor: AppColors.forest,
              foregroundColor: Colors.white,
              flexibleSpace: FlexibleSpaceBar(
                title: Text(
                  tree.displayName,
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                background: _PlantPhoto(fileId: tree.plantPhotoFileId),
              ),
            ),

            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 20, 20, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        StatusPill(
                          label: tree.status.label,
                          color: style.color,
                          icon: style.icon,
                        ),
                        const SizedBox(width: 8),
                        Text(
                          tree.speciesName,
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                            color: AppColors.inkSoft,
                          ),
                        ),
                      ],
                    ).animate().fadeIn().gated,

                    if (tree.rejectReason case final reason?
                        when reason.isNotEmpty) ...[
                      const SizedBox(height: 14),
                      _NoteBox(text: reason, tint: AppColors.danger),
                    ],

                    const SizedBox(height: 18),
                    _VestingCard(tree: tree),

                    const SizedBox(height: 14),
                    _FactsCard(tree: tree),

                    const SizedBox(height: 14),
                    HealthCard(
                      health: tree.health,
                      confidence: tree.healthConfidence,
                      assessedAt: tree.healthAssessedAt,
                      source: tree.healthSource,
                      evidence: _evidenceOf(record),
                    ),

                    const SizedBox(height: 14),
                    PhotoComparison(
                      plantPhotoFileId: tree.plantPhotoFileId,
                      latestPhotoFileId: tree.lastApprovedPhotoFileId,
                      plantedAt: tree.plantedAt,
                      latestAt: tree.lastApprovedAt,
                      verdict: tree.identityVerdict,
                    ),

                    const SizedBox(height: 14),
                    _IdentityCard(tree: tree),

                    const SizedBox(height: 14),
                    _LocationCard(tree: tree),

                    TreeCareCard(tree: tree),

                    if (record != null)
                      GrowthCard(points: growthPoints(record.verifications)),

                    if (record != null && record.missedPeriods.isNotEmpty) ...[
                      const SizedBox(height: 14),
                      MissedPeriodsCard(periods: record.missedPeriods),
                    ],

                    if (tree.recoveryCount > 0) ...[
                      const SizedBox(height: 14),
                      _RecoveryCard(tree: tree, record: record),
                    ],

                    if (record != null) ...[
                      const SizedBox(height: 14),
                      _EarnedCard(tree: tree, record: record),
                    ],

                    // One action, and only the one the tree needs. An open
                    // window wins over a gap: checking in now is also what
                    // closes the gap.
                    if (tree.isVerifiable) ...[
                      const SizedBox(height: 16),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: () {
                            Haptics.press();
                            VerifyTreeScreen.push(context, tree);
                          },
                          icon: const Icon(Icons.camera_alt_rounded, size: 18),
                          label: const Text('Check in now'),
                          style: FilledButton.styleFrom(
                            minimumSize: const Size.fromHeight(52),
                          ),
                        ),
                      ),
                    ] else if (tree.isRecoverable) ...[
                      const SizedBox(height: 16),
                      _RecoverAction(tree: tree, record: record),
                    ],
                  ],
                ),
              ),
            ),

            const SliverToBoxAdapter(
              child: SectionHeader(title: 'Tracking timeline'),
            ),

            ...switch (history) {
              AsyncError(:final error) => [
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 20),
                      child: ErrorRetry(
                        message: friendlyMessage(error),
                        onRetry: () =>
                            ref.invalidate(treeHistoryProvider(treeId)),
                      ),
                    ),
                  ),
                ],
              AsyncLoading() => const [
                  SliverToBoxAdapter(child: LoadingList(count: 2, height: 72)),
                ],
              AsyncValue(:final value) => _timeline(value),
            },

            const SliverToBoxAdapter(child: SizedBox(height: 40)),
          ],
        ),
      ),
    );
  }

  /// The evidence lines from the newest submission that produced any.
  ///
  /// Stored on the verification rather than the tree, so the card has to reach
  /// back for it. Freeform server text, split on newlines because that is how
  /// the function joins it.
  List<String> _evidenceOf(TreeHistory? record) {
    if (record == null) return const [];
    for (final row in record.verifications) {
      if (row.healthEvidence.trim().isNotEmpty) {
        return row.healthEvidence
            .split('\n')
            .map((s) => s.trim())
            .where((s) => s.isNotEmpty)
            .toList();
      }
    }
    return const [];
  }

  /// Submissions and missed months in one list, newest first.
  ///
  /// Merged rather than shown as two sections because the order is the point: a
  /// gap followed by a recovery only reads correctly if the gap is in the same
  /// column, at the right place.
  List<Widget> _timeline(TreeHistory? record) {
    final rows = record?.verifications ?? const <TreeVerification>[];
    final missed = record?.missedPeriods ?? const <TreeMissedPeriod>[];

    if (rows.isEmpty && missed.isEmpty) {
      return [
        const SliverToBoxAdapter(
          child: Padding(
            padding: EdgeInsets.fromLTRB(20, 0, 20, 0),
            child: DharaCard(
              child: Text(
                'No check-ins yet. The first one is due a month after planting.',
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.45,
                  fontWeight: FontWeight.w500,
                  color: AppColors.inkSoft,
                ),
              ),
            ),
          ),
        ),
      ];
    }

    final events = <_Event>[
      for (final row in rows) _SubmissionEvent(row),
      for (final row in missed) _MissedEvent(row),
    ]..sort((a, b) => b.at.compareTo(a.at));

    return [
      SliverPadding(
        padding: const EdgeInsets.symmetric(horizontal: 20),
        sliver: SliverList.separated(
          itemCount: events.length,
          separatorBuilder: (_, _) => const SizedBox(height: 10),
          itemBuilder: (context, i) => switch (events[i]) {
            _SubmissionEvent(:final row) => _VerificationRow(row: row),
            _MissedEvent(:final row) => _MissedRow(row: row),
          }
              .animate(delay: (45 * i).ms)
              .fadeIn()
              .slideY(begin: 0.1, end: 0).gated,
        ),
      ),
    ];
  }
}

/// One entry in the merged timeline.
sealed class _Event {
  const _Event();

  DateTime get at;
}

class _SubmissionEvent extends _Event {
  const _SubmissionEvent(this.row);

  final TreeVerification row;

  @override
  DateTime get at => row.verifiedAt;
}

class _MissedEvent extends _Event {
  const _MissedEvent(this.row);

  final TreeMissedPeriod row;

  /// Dated by when the window closed, which is when the month was actually
  /// missed. `detectedAt` is when a sweeper noticed, and after an outage that
  /// can be weeks later — ordering by it would file the gap in the wrong place.
  @override
  DateTime get at =>
      row.windowClosedAt ?? row.month ?? row.detectedAt ?? DateTime(1970);
}

class _PlantPhoto extends ConsumerWidget {
  const _PlantPhoto({required this.fileId});

  final String? fileId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final id = fileId;

    final fallback = Container(
      color: AppColors.forest,
      child: const Center(
        child: Text('\u{1F333}', style: TextStyle(fontSize: 62)),
      ),
    );

    return Stack(
      fit: StackFit.expand,
      children: [
        if (id == null || id.isEmpty)
          fallback
        else
          ref.watch(photoBytesProvider('${Buckets.treePhotos}/$id')).when(
                loading: () => Container(color: AppColors.forestDeep),
                error: (_, _) => fallback,
                data: (bytes) => Image.memory(
                  bytes,
                  fit: BoxFit.cover,
                  gaplessPlayback: true,
                ),
              ),
        // Keeps the app bar title readable over a bright photo.
        const DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Colors.black54, Colors.transparent, Colors.black87],
              stops: [0, 0.45, 1],
            ),
          ),
          child: SizedBox.expand(),
        ),
      ],
    );
  }
}

class _VestingCard extends StatelessWidget {
  const _VestingCard({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final remaining = tree.vestingMonths - tree.verificationCount;

    return DharaCard(
      gradient: AppColors.treeGradient,
      child: Row(
        children: [
          ProgressRing(
            progress: tree.vestingProgress,
            size: 74,
            thickness: 7,
            color: AppColors.lime,
            track: Colors.white.withValues(alpha: 0.22),
            child: Text(
              '${tree.verificationCount}/${tree.vestingMonths}',
              style: const TextStyle(
                color: Colors.white,
                fontSize: 13,
                fontWeight: FontWeight.w900,
              ),
            ),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  tree.isFullyVested ? 'Fully vested' : 'Vesting',
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  tree.isFullyVested
                      ? 'Every credit this tree earned is yours to spend.'
                      : '$remaining more monthly check-in'
                          '${remaining == 1 ? '' : 's'} to unlock the rest.',
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.85),
                    fontSize: 12,
                    height: 1.4,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    _Chip(label: 'Vested', value: tree.creditsVested),
                    const SizedBox(width: 8),
                    _Chip(label: 'Pending', value: tree.creditsPending),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    ).animate(delay: 80.ms).fadeIn().slideY(begin: 0.12, end: 0).gated;
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.label, required this.value});

  final String label;
  final int value;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.16),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(
        '$label $value',
        style: const TextStyle(
          color: Colors.white,
          fontSize: 11,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class _FactsCard extends StatelessWidget {
  const _FactsCard({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final format = DateFormat('d MMM yyyy');

    final rows = <(IconData, String, String)>[
      (
        Icons.event_available_rounded,
        'Planted',
        '${format.format(tree.plantedAt)} \u00B7 ${tree.ageInDays} days ago',
      ),
      if (tree.heightCm > 0)
        (Icons.straighten_rounded, 'Height', '${tree.heightCm} cm'),
      // Two different dates, both worth showing. The approved one is when the
      // tree was last confirmed standing; the attempt date moves on every
      // submission including ones that were held or turned down, and showing
      // only that one read as a successful check-in.
      if (tree.lastApprovedAt case final approved?)
        (
          Icons.verified_rounded,
          'Last approved',
          format.format(approved),
        ),
      if (tree.lastVerifiedAt case final last?)
        (
          Icons.check_circle_outline_rounded,
          'Last attempt',
          format.format(last),
        ),
      if (tree.isVerifiable)
        (Icons.how_to_reg_rounded, 'Check-in', 'Open now'),
      if (!tree.isVerifiable && tree.nextVerifyAfter != null)
        (
          Icons.schedule_rounded,
          'Next check-in',
          format.format(tree.nextVerifyAfter!),
        ),
      if (tree.addressLabel case final address? when address.isNotEmpty)
        (Icons.place_outlined, 'Location', address),
      // The GPS reading this tree was registered with. Shown because it is the
      // evidence behind the registration, and every monthly check-in is measured
      // against it — a user who cannot see it cannot question it.
      (
        Icons.my_location_rounded,
        'Coordinates',
        '${Fmt.latDms(tree.lat)}\n${Fmt.lngDms(tree.lng)}',
      ),
      if (tree.accuracyM > 0)
        (
          Icons.gps_fixed_rounded,
          'Accuracy',
          '\u00B1${tree.accuracyM.toStringAsFixed(1)} m',
        ),
      if (tree.hasAltitude)
        (
          Icons.terrain_rounded,
          'Altitude',
          '${tree.altitudeM.toStringAsFixed(1)} m',
        ),
      // The device's clock at the moment of the fix, which is not the same thing
      // as `plantedAt` above — that one is the server's time and is the
      // authority. Only shown when it adds something: the two agreeing to the
      // minute is the normal case and needs no row of its own.
      if (tree.fixCapturedAt case final captured?
          when captured.difference(tree.plantedAt).abs().inMinutes > 2)
        (Icons.schedule_rounded, 'GPS clock', Fmt.stamp(captured)),
      if (tree.consecutiveMisses > 0)
        (
          Icons.warning_amber_rounded,
          'Missed',
          '${tree.consecutiveMisses} in a row',
        ),
      // Lifetime, which does not fall when a recovery resets the run above. A
      // tree can be "0 in a row" and still have missed three months.
      if (tree.missedPeriods > tree.consecutiveMisses)
        (
          Icons.event_busy_rounded,
          'Missed in total',
          '${tree.missedPeriods} month${tree.missedPeriods == 1 ? '' : 's'}',
        ),
      if (tree.recoveryCount > 0)
        (
          Icons.restart_alt_rounded,
          'Recovered',
          '${tree.recoveryCount} time${tree.recoveryCount == 1 ? '' : 's'}'
              '${tree.lastRecoveredAt == null ? '' : ', last ${format.format(tree.lastRecoveredAt!)}'}',
        ),
      if (tree.closedAt case final closed?)
        (Icons.lock_outline_rounded, 'Closed', format.format(closed)),
    ];

    return DharaCard(
      child: Column(
        children: rows.asMap().entries.map((e) {
          final (icon, label, value) = e.value;
          return Padding(
            padding: EdgeInsets.only(bottom: e.key == rows.length - 1 ? 0 : 13),
            child: Row(
              children: [
                Icon(icon, size: 17, color: AppColors.inkFaint),
                const SizedBox(width: 11),
                Text(
                  label,
                  style: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.inkSoft,
                  ),
                ),
                const Spacer(),
                Flexible(
                  child: Text(
                    value,
                    textAlign: TextAlign.right,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w700,
                      color: AppColors.forest,
                    ),
                  ),
                ),
              ],
            ),
          );
        }).toList(),
      ),
    ).animate(delay: 140.ms).fadeIn().slideY(begin: 0.12, end: 0).gated;
  }
}

class _VerificationRow extends StatelessWidget {
  const _VerificationRow({required this.row});

  final TreeVerification row;

  @override
  Widget build(BuildContext context) {
    final (color, icon, label) = switch (row.status) {
      VerificationStatus.approved => (
          AppColors.green,
          Icons.check_rounded,
          'Approved',
        ),
      VerificationStatus.manualReview => (
          AppColors.amber,
          Icons.hourglass_bottom_rounded,
          'Under review \u00B7 no credits yet',
        ),
      VerificationStatus.rejected => (
          AppColors.danger,
          Icons.close_rounded,
          'Rejected',
        ),
    };

    // A recovery is called a recovery. It is the event a user goes looking for
    // when they want to know whether their gap was ever closed.
    final kindLabel = switch (row.kind) {
      TreeVerificationKind.recovery => 'Recovery',
      TreeVerificationKind.lateCheckIn => 'Late check-in',
      TreeVerificationKind.onTime => '',
      TreeVerificationKind.unknown => '',
    };

    return DharaCard(
      padding: const EdgeInsets.all(14),
      border: row.kind == TreeVerificationKind.recovery,
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Center(
              child: Icon(
                row.kind == TreeVerificationKind.recovery &&
                        row.status == VerificationStatus.approved
                    ? Icons.restart_alt_rounded
                    : icon,
                size: 19,
                color: color,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        DateFormat('MMMM yyyy').format(row.verifiedAt),
                        style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w800,
                          color: AppColors.forest,
                        ),
                      ),
                    ),
                    if (kindLabel.isNotEmpty)
                      StatusPill(
                        label: kindLabel,
                        color: row.kind == TreeVerificationKind.recovery
                            ? AppColors.green
                            : AppColors.amber,
                        compact: true,
                      ),
                  ],
                ),
                const SizedBox(height: 3),
                Text(
                  [
                    label,
                    if (row.health.isAssessed) row.health.label,
                    if (row.distanceM > 0) '${row.distanceM.round()} m away',
                    if (row.heightCm > 0) '${row.heightCm} cm',
                  ].join(' \u00B7 '),
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.inkSoft,
                  ),
                ),
                if (row.conditionNote.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    'You said: ${row.conditionNote}',
                    style: const TextStyle(
                      fontSize: 11,
                      height: 1.4,
                      fontWeight: FontWeight.w500,
                      color: AppColors.inkFaint,
                    ),
                  ),
                ],
                if (row.rejectReason case final reason?
                    when reason.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    reason,
                    style: const TextStyle(
                      fontSize: 11,
                      height: 1.4,
                      fontWeight: FontWeight.w600,
                      color: AppColors.danger,
                    ),
                  ),
                ],
              ],
            ),
          ),
          if (row.creditsAwarded > 0)
            Text(
              '+${row.creditsAwarded}',
              style: const TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w900,
                color: AppColors.green,
              ),
            ),
        ],
      ),
    );
  }
}

/// A month that passed with nothing submitted.
///
/// Drawn in the same column as the submissions, and visibly not one of them: an
/// absence is a fact about this tree's record, and a timeline that skipped it
/// left people reading a twelve-month history as unbroken.
class _MissedRow extends StatelessWidget {
  const _MissedRow({required this.row});

  final TreeMissedPeriod row;

  @override
  Widget build(BuildContext context) {
    final month = row.month;
    final tint = row.recovered ? AppColors.green : AppColors.amber;

    return DharaCard(
      padding: const EdgeInsets.all(14),
      color: AppColors.surfaceMuted,
      border: false,
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: tint.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Center(
              child: Icon(Icons.event_busy_rounded, size: 19, color: tint),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  month == null
                      ? row.periodKey
                      : DateFormat('MMMM yyyy').format(month),
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w800,
                    color: AppColors.inkSoft,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  row.recovered
                      ? 'No check-in \u00B7 closed by a recovery'
                              '${row.recoveredAt == null ? '' : ' on ${DateFormat('d MMM yyyy').format(row.recoveredAt!)}'}'
                      : 'No check-in \u00B7 earns nothing',
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.inkFaint,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// What species this is and whether the photos still look like it.
class _IdentityCard extends StatelessWidget {
  const _IdentityCard({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final verdict = tree.identityVerdict;

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Species and identity',
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
          const SizedBox(height: 12),
          _KeyValue(label: 'Species', value: tree.speciesName),
          _KeyValue(label: 'Species code', value: tree.speciesCode),
          if (tree.markerCode case final marker? when marker.isNotEmpty)
            _KeyValue(label: 'Marker', value: marker),
          _KeyValue(
            label: 'Photo match',
            value: verdict.isCompared
                ? '${verdict.label}'
                    '${tree.identityConfidence > 0 ? ' \u00B7 ${(tree.identityConfidence * 100).round()}%' : ''}'
                : 'Not compared yet',
          ),
          const SizedBox(height: 8),
          Text(
            verdict == IdentityVerdict.differentTreeSuspected
                ? 'The last photo did not look like the tree you registered. '
                    'That holds a check-in for a person to look at \u2014 it '
                    'does not decide anything by itself.'
                : 'Each check-in photo is compared with your original one. The '
                    'comparison is evidence for a reviewer, never a verdict on '
                    'its own.',
            style: const TextStyle(
              fontSize: 10.5,
              height: 1.45,
              fontWeight: FontWeight.w500,
              color: AppColors.inkFaint,
            ),
          ),
        ],
      ),
    );
  }
}

/// Where the tree stands, on a map and in numbers.
///
/// The map is centred on the tree rather than on the phone: this screen is
/// about the tree, and it may well be opened from the sofa.
class _LocationCard extends StatelessWidget {
  const _LocationCard({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(6, 4, 6, 10),
            child: Row(
              children: [
                const Expanded(
                  child: Text(
                    'Where it stands',
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w800,
                      color: AppColors.forest,
                    ),
                  ),
                ),
                if (tree.addressLabel case final address?
                    when address.isNotEmpty)
                  Flexible(
                    child: Text(
                      address,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      textAlign: TextAlign.right,
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: AppColors.inkSoft,
                      ),
                    ),
                  ),
              ],
            ),
          ),
          TreeMap(
            me: null,
            center: LatLng(tree.lat, tree.lng),
            trees: [tree],
            height: 200,
            showAccuracyCircle: false,
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(6, 10, 6, 2),
            child: Text(
              '${Fmt.latDms(tree.lat)}  \u00B7  ${Fmt.lngDms(tree.lng)}',
              style: const TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color: AppColors.inkFaint,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Every time this tree came back from a gap.
class _RecoveryCard extends StatelessWidget {
  const _RecoveryCard({required this.tree, required this.record});

  final Tree tree;
  final TreeHistory? record;

  @override
  Widget build(BuildContext context) {
    final format = DateFormat('d MMM yyyy');
    final recoveries = record?.verifications
            .where((v) => v.kind == TreeVerificationKind.recovery)
            .toList() ??
        const <TreeVerification>[];

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Recoveries',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
              StatusPill(
                label: '${tree.recoveryCount}',
                color: AppColors.green,
                icon: Icons.restart_alt_rounded,
                compact: true,
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (recoveries.isEmpty)
            Text(
              tree.lastRecoveredAt == null
                  ? 'This tree has been recovered before.'
                  : 'Last recovered ${format.format(tree.lastRecoveredAt!)}.',
              style: const TextStyle(
                fontSize: 12.5,
                height: 1.45,
                fontWeight: FontWeight.w600,
                color: AppColors.inkSoft,
              ),
            )
          else
            ...recoveries.map(
              (row) => Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  children: [
                    Icon(
                      row.status == VerificationStatus.approved
                          ? Icons.check_circle_rounded
                          : Icons.hourglass_bottom_rounded,
                      size: 15,
                      color: row.status == VerificationStatus.approved
                          ? AppColors.green
                          : AppColors.amber,
                    ),
                    const SizedBox(width: 9),
                    Expanded(
                      child: Text(
                        format.format(row.verifiedAt),
                        style: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          color: AppColors.ink,
                        ),
                      ),
                    ),
                    Text(
                      row.missedPeriodsBefore == 0
                          ? ''
                          : 'after ${row.missedPeriodsBefore} missed',
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: AppColors.inkFaint,
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// What this one tree has actually earned.
///
/// Counted from approved check-ins only, so it can never include a submission
/// still under review. The pending figure is named as pending rather than
/// folded into a single total.
class _EarnedCard extends StatelessWidget {
  const _EarnedCard({required this.tree, required this.record});

  final Tree tree;
  final TreeHistory record;

  @override
  Widget build(BuildContext context) {
    final inReview = record.verifications
        .where((v) => v.status == VerificationStatus.manualReview)
        .length;

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'What this tree earned',
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              _Earned(
                label: 'From check-ins',
                value: record.creditsEarned,
                tint: AppColors.green,
              ),
              _Earned(
                label: 'Vested',
                value: tree.creditsVested,
                tint: AppColors.forest,
              ),
              _Earned(
                label: 'Still vesting',
                value: tree.creditsPending,
                tint: AppColors.amber,
              ),
            ],
          ),
          if (inReview > 0) ...[
            const SizedBox(height: 12),
            Text(
              inReview == 1
                  ? 'One check-in is still under review. Nothing has been '
                      'credited for it yet.'
                  : '$inReview check-ins are still under review. Nothing has '
                      'been credited for them yet.',
              style: const TextStyle(
                fontSize: 11.5,
                height: 1.45,
                fontWeight: FontWeight.w600,
                color: AppColors.inkSoft,
              ),
            ),
          ],
          if (record.totalMissed > 0) ...[
            const SizedBox(height: 8),
            Text(
              '${record.totalMissed} missed month'
              '${record.totalMissed == 1 ? '' : 's'} earned nothing. Missed '
              'months are never paid, before or after a recovery.',
              style: const TextStyle(
                fontSize: 11.5,
                height: 1.45,
                fontWeight: FontWeight.w600,
                color: AppColors.inkFaint,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _Earned extends StatelessWidget {
  const _Earned({
    required this.label,
    required this.value,
    required this.tint,
  });

  final String label;
  final int value;
  final Color tint;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AnimatedCounter(
            value: value,
            style: TextStyle(
              fontSize: 19,
              height: 1,
              fontWeight: FontWeight.w900,
              color: tint,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            label,
            style: const TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w700,
              color: AppColors.inkSoft,
            ),
          ),
        ],
      ),
    );
  }
}

/// The recovery call to action, or the one case where there is not one.
///
/// A tree past the recovery window is the only overdue tree the owner cannot
/// act on alone, and the server says so with `recovery_window_passed`. Every
/// other overdue tree gets the button, however long the gap — going quiet never
/// loses a tree.
class _RecoverAction extends StatelessWidget {
  const _RecoverAction({required this.tree, required this.record});

  final Tree tree;
  final TreeHistory? record;

  @override
  Widget build(BuildContext context) {
    if (record != null && record!.recoveryWindowPassed) {
      return _NoteBox(
        text: 'This tree has been unverified too long to recover from the app. '
            'Send us a note and a person will look at it \u2014 it has not '
            'been written off.',
        tint: AppColors.amber,
      );
    }

    return Column(
      children: [
        _NoteBox(
          text: tree.consecutiveMisses == 1
              ? 'One check-in was missed. Recover the tree and your monthly '
                  'check-ins carry on as normal. That month earns nothing.'
              : '${tree.consecutiveMisses} check-ins were missed. Your tree is '
                  'still yours \u2014 recover it and the months ahead count '
                  'again. The missed ones earn nothing.',
          tint: AppColors.amber,
        ),
        const SizedBox(height: 12),
        SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            onPressed: () {
              Haptics.press();
              RecoverTreeScreen.push(context, tree);
            },
            icon: const Icon(Icons.restart_alt_rounded, size: 18),
            label: const Text('Recover tree'),
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.danger,
              minimumSize: const Size.fromHeight(52),
            ),
          ),
        ),
      ],
    );
  }
}

class _KeyValue extends StatelessWidget {
  const _KeyValue({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: AppColors.inkSoft,
            ),
          ),
          const Spacer(),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.right,
              maxLines: 2,
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: AppColors.forest,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _NoteBox extends StatelessWidget {
  const _NoteBox({required this.text, required this.tint});

  final String text;
  final Color tint;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.09),
        borderRadius: BorderRadius.circular(13),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.info_outline_rounded, size: 16, color: tint),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              text,
              style: const TextStyle(
                fontSize: 12,
                height: 1.4,
                fontWeight: FontWeight.w600,
                color: AppColors.ink,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
