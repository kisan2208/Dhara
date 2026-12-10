import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/config/env.dart';
import '../../core/services/location.dart';
import '../../core/services/media.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/haptics.dart';
import '../../data/models/tree.dart';
import 'common.dart';
import 'motion.dart';

/// Colour and icon per health state, shared by the list, the detail screen and
/// the recovery flow.
///
/// Sits alongside `treeStatusStyle`, which does the same job for [TreeStatus],
/// and is deliberately a separate function: the two states are independent, and
/// a single combined style was what made a healthy-but-overdue tree render in
/// the red of a dead one.
///
/// [TreeHealth.leaflessDormant] is deliberately as far from
/// [TreeHealth.deadSuspected] as this palette goes — a different colour and a
/// different icon. A bare tree in February is alive and earning; reading that
/// pill as the dead one is the mistake here with the worst consequence, so the
/// two must not be able to be mistaken for each other at a glance.
({Color color, IconData icon}) treeHealthStyle(
  TreeHealth health,
) => switch (health) {
  TreeHealth.healthy => (color: AppColors.green, icon: Icons.eco_rounded),
  TreeHealth.needsCare => (
    color: AppColors.amber,
    icon: Icons.water_drop_rounded,
  ),
  TreeHealth.damaged => (color: AppColors.danger, icon: Icons.healing_rounded),
  TreeHealth.leaflessDormant => (
    color: AppColors.teal,
    icon: Icons.park_outlined,
  ),
  TreeHealth.deadSuspected => (
    color: AppColors.danger,
    icon: Icons.heart_broken_rounded,
  ),
  TreeHealth.uncertain => (
    color: AppColors.info,
    icon: Icons.help_outline_rounded,
  ),
  TreeHealth.unknown => (color: AppColors.inkFaint, icon: Icons.remove_rounded),
};

/// Colour and icon for a verdict about the photographs.
///
/// Every one of these holds a submission for a person at most; none of them
/// rejects anything, so none is drawn in the red reserved for a refusal except
/// the one that positively contradicts the registered tree.
({Color color, IconData icon}) identityVerdictStyle(IdentityVerdict verdict) =>
    switch (verdict) {
      IdentityVerdict.sameTreeLikely => (
        color: AppColors.green,
        icon: Icons.compare_rounded,
      ),
      IdentityVerdict.differentTreeSuspected => (
        color: AppColors.danger,
        icon: Icons.compare_arrows_rounded,
      ),
      IdentityVerdict.uncertain => (
        color: AppColors.amber,
        icon: Icons.help_outline_rounded,
      ),
      IdentityVerdict.insufficientImage => (
        color: AppColors.info,
        icon: Icons.photo_camera_back_outlined,
      ),
      IdentityVerdict.none => (
        color: AppColors.inkFaint,
        icon: Icons.remove_rounded,
      ),
    };

/// Where a tree came from, as a small marker.
///
/// Only ever a marker: a registered tree is monitored on identical terms and
/// earns identically per check-in, so nothing here may read as a lesser tree.
class TreeOriginPill extends StatelessWidget {
  const TreeOriginPill({super.key, required this.origin, this.compact = false});

  final TreeOrigin origin;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return StatusPill(
      label: origin.label,
      color: origin.wasPlanted ? AppColors.green : AppColors.teal,
      icon: origin.wasPlanted
          ? Icons.yard_rounded
          : Icons.account_tree_outlined,
      compact: compact,
    );
  }
}

/// The tree's condition as a pill. Absent entirely when nothing has assessed
/// it: "Not assessed" on every older tree would be noise on every card.
class TreeHealthPill extends StatelessWidget {
  const TreeHealthPill({super.key, required this.health, this.compact = false});

  final TreeHealth health;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    if (!health.isAssessed) return const SizedBox.shrink();
    final style = treeHealthStyle(health);
    return StatusPill(
      label: health.label,
      color: style.color,
      icon: style.icon,
      compact: compact,
    );
  }
}

/// One stored tree photo, with the app's emoji fallback.
///
/// Buckets are private, so this goes through [photoBytesProvider] rather than a
/// URL — a plain `Image.network` against the bucket renders a 401 as a broken
/// image box.
class TreePhoto extends ConsumerWidget {
  const TreePhoto({
    super.key,
    required this.fileId,
    this.size = 56,
    this.radius = 14,
    this.emojiSize = 24,
  });

  final String? fileId;
  final double size;
  final double radius;
  final double emojiSize;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final id = fileId;

    final fallback = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: AppColors.surfaceMuted,
        borderRadius: BorderRadius.circular(radius),
      ),
      child: Center(
        child: Text('\u{1F333}', style: TextStyle(fontSize: emojiSize)),
      ),
    );

    if (id == null || id.isEmpty) return fallback;

    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: ref
          .watch(photoBytesProvider('${Buckets.treePhotos}/$id'))
          .when(
            loading: () => fallback,
            // A photo the owner can no longer read must not take the card with it.
            error: (_, _) => fallback,
            data: (bytes) => Image.memory(
              bytes,
              width: size,
              height: size,
              fit: BoxFit.cover,
              gaplessPlayback: true,
            ),
          ),
    );
  }
}

/// The baseline photo beside the newest approved one.
///
/// The caption is load-bearing rather than decoration. Two photographs of a
/// sapling a year apart can look like two different plants, and this pair is
/// what a reviewer compares — so the screen says plainly that it is evidence
/// and that no amount of resemblance decides anything by itself.
class PhotoComparison extends StatelessWidget {
  const PhotoComparison({
    super.key,
    required this.plantPhotoFileId,
    required this.latestPhotoFileId,
    this.plantedAt,
    this.latestAt,
    this.verdict = IdentityVerdict.none,
    this.origin = TreeOrigin.planted,
    this.height = 150,
  });

  final String? plantPhotoFileId;
  final String? latestPhotoFileId;
  final DateTime? plantedAt;
  final DateTime? latestAt;
  final IdentityVerdict verdict;

  /// Decides what the first frame is called. On a tree that was already
  /// standing there is no planting photograph, and labelling the registration
  /// shot as one would be recording a date nobody witnessed.
  final TreeOrigin origin;

  final double height;

  @override
  Widget build(BuildContext context) {
    final format = DateFormat('MMM yyyy');
    final hasLatest =
        latestPhotoFileId != null && latestPhotoFileId!.isNotEmpty;
    final style = identityVerdictStyle(verdict);

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Then and now',
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
          const SizedBox(height: 12),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: _Framed(
                  label: origin.wasPlanted ? 'When planted' : 'When registered',
                  sub: plantedAt == null ? '' : format.format(plantedAt!),
                  fileId: plantPhotoFileId,
                  height: height,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: hasLatest
                    ? _Framed(
                        label: 'Last approved',
                        sub: latestAt == null ? '' : format.format(latestAt!),
                        fileId: latestPhotoFileId,
                        height: height,
                      )
                    : _AwaitingPhoto(height: height),
              ),
            ],
          ),
          if (verdict.isCompared) ...[
            const SizedBox(height: 12),
            StatusPill(
              label: verdict.label,
              color: style.color,
              icon: style.icon,
              compact: true,
            ),
            if (verdict.remedy.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                verdict.remedy,
                style: const TextStyle(
                  fontSize: 11.5,
                  height: 1.45,
                  fontWeight: FontWeight.w700,
                  color: AppColors.inkSoft,
                ),
              ),
            ],
            const SizedBox(height: 12),
            const Text(
              IdentityVerdict.caveat,
              style: TextStyle(
                fontSize: 10.5,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkFaint,
              ),
            ),
          ] else ...[
            const SizedBox(height: 12),
            const Text(
              'These two photos are the evidence a reviewer compares. They are '
              'not proof on their own \u2014 a young tree changes a lot in a '
              'year, and only a person decides what the pair shows.',
              style: TextStyle(
                fontSize: 10.5,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkFaint,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _Framed extends StatelessWidget {
  const _Framed({
    required this.label,
    required this.sub,
    required this.fileId,
    required this.height,
  });

  final String label;
  final String sub;
  final String? fileId;
  final double height;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: double.infinity,
          height: height,
          child: TreePhoto(
            fileId: fileId,
            size: height,
            radius: 14,
            emojiSize: 34,
          ),
        ),
        const SizedBox(height: 7),
        Text(
          label,
          style: const TextStyle(
            fontSize: 11.5,
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ),
        if (sub.isNotEmpty)
          Text(
            sub,
            style: const TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w600,
              color: AppColors.inkFaint,
            ),
          ),
      ],
    );
  }
}

/// Stands in for the second photo on a tree that has never had a check-in
/// approved. Says why the frame is empty instead of leaving a grey box.
class _AwaitingPhoto extends StatelessWidget {
  const _AwaitingPhoto({required this.height});

  final double height;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: double.infinity,
          height: height,
          decoration: BoxDecoration(
            color: AppColors.surfaceMuted,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppColors.outline),
          ),
          child: const Center(
            child: Padding(
              padding: EdgeInsets.all(10),
              child: Text(
                'No approved photo yet',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 11,
                  height: 1.35,
                  fontWeight: FontWeight.w700,
                  color: AppColors.inkFaint,
                ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 7),
        const Text(
          'Next check-in',
          style: TextStyle(
            fontSize: 11.5,
            fontWeight: FontWeight.w800,
            color: AppColors.inkFaint,
          ),
        ),
      ],
    );
  }
}

/// The condition assessment: what was concluded, how sure, when, and by whom.
///
/// "By whom" is shown because `ai` and `admin` are not the same claim, and a
/// member told only "damaged" has no way to know whether to dispute it.
class HealthCard extends StatelessWidget {
  const HealthCard({
    super.key,
    required this.health,
    required this.confidence,
    required this.assessedAt,
    required this.source,
    this.evidence = const [],
  });

  final TreeHealth health;
  final double confidence;
  final DateTime? assessedAt;
  final String source;
  final List<String> evidence;

  @override
  Widget build(BuildContext context) {
    final style = treeHealthStyle(health);
    final format = DateFormat('d MMM yyyy');

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: style.color.withValues(alpha: 0.13),
                  borderRadius: BorderRadius.circular(13),
                ),
                child: Icon(style.icon, color: style.color, size: 22),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Condition',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: AppColors.inkSoft,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      health.label,
                      style: TextStyle(
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800,
                        color: style.color,
                      ),
                    ),
                  ],
                ),
              ),
              if (health.isAssessed && confidence > 0)
                Text(
                  '${(confidence * 100).round()}% sure',
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w800,
                    color: AppColors.inkFaint,
                  ),
                ),
            ],
          ),
          if (!health.isAssessed) ...[
            const SizedBox(height: 11),
            const Text(
              'Nothing has assessed this tree\u2019s condition yet. Your next '
              'check-in photo is what starts that.',
              style: TextStyle(
                fontSize: 12,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkSoft,
              ),
            ),
          ] else ...[
            const SizedBox(height: 11),
            Text(
              [
                if (assessedAt != null)
                  'Assessed ${format.format(assessedAt!)}',
                switch (source) {
                  'ai' => 'by an automatic photo check',
                  'admin' => 'by a reviewer',
                  'user' => 'from what you reported',
                  _ => '',
                },
              ].where((s) => s.isNotEmpty).join(' \u00B7 '),
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                color: AppColors.inkSoft,
              ),
            ),
            if (evidence.isNotEmpty) ...[
              const Divider(height: 22, color: AppColors.outline),
              ...evidence.map(
                (line) => Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Padding(
                        padding: EdgeInsets.only(top: 3),
                        child: Icon(
                          Icons.circle,
                          size: 5,
                          color: AppColors.inkFaint,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          line,
                          style: const TextStyle(
                            fontSize: 11.5,
                            height: 1.45,
                            fontWeight: FontWeight.w600,
                            color: AppColors.inkSoft,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
            if (health.isConcerning) ...[
              const SizedBox(height: 10),
              const Text(
                'A tree in trouble is still a tree. Nothing is written off '
                'automatically \u2014 only a reviewer can close one.',
                style: TextStyle(
                  fontSize: 11,
                  height: 1.45,
                  fontWeight: FontWeight.w600,
                  color: AppColors.inkFaint,
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

/// Every period this tree's window closed on with nothing submitted.
///
/// Open and recovered rows sit in one list, in order, because the sequence is
/// the story. The note about credits is repeated here rather than only on the
/// recovery screen: this is where someone counts up what they think they are
/// owed.
class MissedPeriodsCard extends StatelessWidget {
  const MissedPeriodsCard({super.key, required this.periods});

  final List<TreeMissedPeriod> periods;

  @override
  Widget build(BuildContext context) {
    if (periods.isEmpty) return const SizedBox.shrink();

    final open = periods.where((p) => p.isOpen).length;
    final format = DateFormat('MMMM yyyy');

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Missed months',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
              StatusPill(
                label: open == 0
                    ? 'All recovered'
                    : '$open open of ${periods.length}',
                color: open == 0 ? AppColors.green : AppColors.amber,
                compact: true,
              ),
            ],
          ),
          const SizedBox(height: 14),
          ...periods.map((p) {
            final month = p.month;
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                children: [
                  Icon(
                    p.recovered
                        ? Icons.check_circle_rounded
                        : Icons.remove_circle_outline_rounded,
                    size: 16,
                    color: p.recovered ? AppColors.green : AppColors.amber,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      month == null ? p.periodKey : format.format(month),
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: AppColors.ink,
                      ),
                    ),
                  ),
                  Text(
                    p.recovered
                        ? p.recoveredAt == null
                              ? 'Recovered'
                              : 'Recovered ${DateFormat('d MMM').format(p.recoveredAt!)}'
                        : 'No check-in',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: p.recovered ? AppColors.green : AppColors.inkFaint,
                    ),
                  ),
                ],
              ),
            );
          }),
          const Text(
            'A missed month never earns credits, before or after a recovery. '
            'Recovering puts the tree back on its schedule so the months ahead '
            'count again.',
            style: TextStyle(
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

/// Live distance to the tree, filling as the user walks toward it.
///
/// Lifted here unchanged from the monthly check-in screen when recovery gained
/// the same step. Both flows prove presence the same way, and two copies of
/// this would drift — the radius and the accuracy floor are the rule the server
/// enforces, and the two screens have to state the same one.
///
/// The client-side check exists only to save a wasted photo and upload. The
/// server re-measures everything and is the only authority.
class ProximityCard extends StatelessWidget {
  const ProximityCard({
    super.key,
    required this.locating,
    required this.distance,
    required this.accuracy,
    required this.error,
    required this.inRadius,
    required this.accurateEnough,
    required this.onRetry,
  });

  final bool locating;
  final double? distance;
  final double? accuracy;
  final String? error;
  final bool inRadius;
  final bool accurateEnough;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    if (error != null) {
      return DharaCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.location_off_rounded,
                  color: AppColors.danger,
                  size: 20,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    error!,
                    style: const TextStyle(
                      fontSize: 13,
                      height: 1.4,
                      fontWeight: FontWeight.w600,
                      color: AppColors.ink,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            OutlinedButton(onPressed: onRetry, child: const Text('Try again')),
          ],
        ),
      );
    }

    final ready = inRadius && accurateEnough;
    final d = distance;

    // Fills as the user closes in, so walking toward the tree gives feedback.
    final progress = d == null
        ? 0.0
        : (1 - (d / (Tunables.verifyRadiusM * 4))).clamp(0.0, 1.0);

    return DharaCard(
      gradient: ready ? AppColors.treeGradient : null,
      child: Column(
        children: [
          Row(
            children: [
              ProgressRing(
                progress: progress,
                size: 62,
                thickness: 6,
                color: ready ? Colors.white : AppColors.amber,
                track: ready
                    ? Colors.white.withValues(alpha: 0.25)
                    : AppColors.surfaceMuted,
                child: locating
                    ? SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.2,
                          color: ready ? Colors.white : AppColors.green,
                        ),
                      )
                    : Icon(
                        ready
                            ? Icons.check_rounded
                            : Icons.directions_walk_rounded,
                        color: ready ? Colors.white : AppColors.amber,
                        size: 24,
                      ),
              ),
              const SizedBox(width: 15),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      locating
                          ? 'Finding you\u2026'
                          : d == null
                          ? 'Location unknown'
                          : ready
                          ? 'You are at the tree'
                          : inRadius
                          ? 'Waiting for a better signal'
                          : 'Walk closer',
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                        color: ready ? Colors.white : AppColors.forest,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      d == null
                          ? 'Hold still for a moment'
                          : '${d.round()} m away'
                                '${accuracy == null ? '' : ' \u00B7 \u00B1${accuracy!.round()} m'}',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: ready
                            ? Colors.white.withValues(alpha: 0.85)
                            : AppColors.inkSoft,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (!locating && !ready) ...[
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: onRetry,
                icon: const Icon(Icons.refresh_rounded, size: 17),
                label: Text(
                  inRadius
                      ? 'Retry \u00B7 need ${Tunables.maxGpsAccuracyM.round()} m accuracy'
                      : 'Recheck my distance',
                ),
              ),
            ),
          ],
        ],
      ),
    ).animate().fadeIn().gated;
  }
}

/// Shown over the camera so the user can see they are still in range.
class DistanceBadge extends StatelessWidget {
  const DistanceBadge({super.key, required this.metres});

  final double metres;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(
            Icons.check_circle_rounded,
            color: AppColors.lime,
            size: 15,
          ),
          const SizedBox(width: 7),
          Text(
            '${metres.round()} m from your tree',
            style: const TextStyle(
              color: Colors.white,
              fontSize: 12.5,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

/// How long since the last approved check-in, in the plainest words available.
String sinceLabel(Duration d) {
  if (d.inDays >= 60) return '${(d.inDays / 30.4).round()} months ago';
  if (d.inDays >= 30) return 'about a month ago';
  if (d.inDays >= 2) return '${d.inDays} days ago';
  if (d.inDays == 1) return 'yesterday';
  if (d.inHours >= 1) return '${d.inHours} hours ago';
  return 'just now';
}

/// What the owner reports about the tree, from the list the server accepts.
///
/// Shared by the monthly check-in, the recovery flow and registering a tree
/// that was already standing, because all three ask the same question and the
/// list of answers is one list: [TreeHealth.userSelectable], mirroring
/// `USER_CONDITIONS`.
///
/// `dead_suspected` is offered deliberately. Someone whose tree has gone has no
/// honest option otherwise, and hiding it only produces photos of bare ground
/// labelled "healthy". Reporting it holds the submission for a person; it does
/// not close the tree, and the wording says so.
///
/// `leafless_dormant` is offered for the opposite reason: without it, the
/// member of a leafless neem in February has to choose between "healthy",
/// which looks wrong beside the photograph, and "may be dead", which sends a
/// living tree to review.
class ConditionPicker extends StatelessWidget {
  const ConditionPicker({
    super.key,
    required this.value,
    required this.onChanged,
    this.title = 'What condition is it in?',
    this.subtitle = '',
  });

  /// Null where nothing has been chosen yet, which is not the same as
  /// "healthy": the server reads an absent condition as "the owner did not
  /// say", and a default would be putting words in their mouth.
  final TreeHealth? value;

  final ValueChanged<TreeHealth> onChanged;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    final selected = value;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: const TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ),
        if (subtitle.isNotEmpty) ...[
          const SizedBox(height: 5),
          Text(
            subtitle,
            style: const TextStyle(
              fontSize: 12,
              height: 1.45,
              fontWeight: FontWeight.w500,
              color: AppColors.inkSoft,
            ),
          ),
        ],
        const SizedBox(height: 10),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: TreeHealth.userSelectable.map((option) {
            final active = option == selected;
            final style = treeHealthStyle(option);

            return ChoiceChip(
              selected: active,
              onSelected: (_) {
                Haptics.select();
                onChanged(option);
              },
              avatar: Icon(
                style.icon,
                size: 15,
                color: active ? Colors.white : style.color,
              ),
              label: Text(option.label),
              labelStyle: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: active ? Colors.white : AppColors.inkSoft,
              ),
              selectedColor: style.color,
              backgroundColor: AppColors.surface,
              showCheckmark: false,
              side: BorderSide(color: active ? style.color : AppColors.outline),
            );
          }).toList(),
        ),
        if (selected == TreeHealth.deadSuspected) ...[
          const SizedBox(height: 10),
          const Text(
            'Reporting this sends your photo to a person. It does not close the '
            'tree \u2014 and telling us straight away costs you nothing.',
            style: TextStyle(
              fontSize: 11.5,
              height: 1.45,
              fontWeight: FontWeight.w600,
              color: AppColors.inkSoft,
            ),
          ),
        ] else if (selected == TreeHealth.leaflessDormant) ...[
          const SizedBox(height: 10),
          Text(
            '${TreeHealth.leaflessDormant.message} Reporting it does not hold '
            'your check-in by itself.',
            style: const TextStyle(
              fontSize: 11.5,
              height: 1.45,
              fontWeight: FontWeight.w600,
              color: AppColors.inkSoft,
            ),
          ),
        ],
      ],
    );
  }
}

/// How sharp the current GPS fix is, and whether it is sharp enough to submit.
///
/// Shared by the two flows that register a tree, which both need a reading
/// accurate enough for the server to accept and neither of which has a
/// registered location to measure a distance against yet. [ProximityCard] is
/// the other half of this, for the flows that do.
///
/// The accuracy floor is the server's rule (`tree.max_gps_accuracy_m`); this
/// only saves a wasted photo and upload.
class GpsAccuracyCard extends StatelessWidget {
  const GpsAccuracyCard({
    super.key,
    required this.locating,
    required this.accuracy,
    required this.fix,
    required this.error,
    required this.onRetry,
  });

  final bool locating;
  final double? accuracy;
  final LocationFix? fix;
  final String? error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    if (error != null) {
      return DharaCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.location_off_rounded,
                  color: AppColors.danger,
                  size: 20,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    error!,
                    style: const TextStyle(
                      fontSize: 13,
                      height: 1.4,
                      fontWeight: FontWeight.w600,
                      color: AppColors.ink,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                OutlinedButton(
                  onPressed: onRetry,
                  child: const Text('Try again'),
                ),
                const SizedBox(width: 10),
                TextButton(
                  onPressed: () => const LocationService().openSettings(),
                  child: const Text('Open settings'),
                ),
              ],
            ),
          ],
        ),
      );
    }

    final good = fix != null && fix!.accuracyM <= Tunables.maxGpsAccuracyM;
    final shown = accuracy;

    return DharaCard(
      gradient: good ? AppColors.treeGradient : null,
      child: Column(
        children: [
          Row(
            children: [
              SizedBox(
                width: 26,
                height: 26,
                child: locating
                    ? CircularProgressIndicator(
                        strokeWidth: 2.4,
                        color: good ? Colors.white : AppColors.green,
                      )
                    : Icon(
                        good
                            ? Icons.check_circle_rounded
                            : Icons.location_searching_rounded,
                        color: good ? Colors.white : AppColors.amber,
                        size: 24,
                      ),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      locating
                          ? 'Getting a precise fix\u2026'
                          : good
                          ? 'Location locked'
                          : 'Signal not precise enough',
                      style: TextStyle(
                        fontSize: 14.5,
                        fontWeight: FontWeight.w800,
                        color: good ? Colors.white : AppColors.forest,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      shown == null
                          ? 'Hold still for a moment'
                          : 'Accurate to about ${shown.round()} m',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: good
                            ? Colors.white.withValues(alpha: 0.85)
                            : AppColors.inkSoft,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (fix?.address case final address?) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                Icon(
                  Icons.place_outlined,
                  size: 15,
                  color: good ? Colors.white70 : AppColors.inkFaint,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    address,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: good ? Colors.white70 : AppColors.inkSoft,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (!locating && !good && fix != null) ...[
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: onRetry,
                icon: const Icon(Icons.refresh_rounded, size: 17),
                label: Text(
                  'Retry \u00B7 need '
                  '${Tunables.maxGpsAccuracyM.round()} m or better',
                ),
              ),
            ),
          ],
        ],
      ),
    ).animate().fadeIn().gated;
  }
}

/// A photograph still on the device, before it has been uploaded.
///
/// Distinct from [TreePhoto], which fetches from the private bucket by file id.
/// The registration flow needs this one: a member reviewing the angles they
/// have just taken is looking at files that exist nowhere but the camera's
/// cache, and showing them a spinner for a photo already on the disk in front
/// of them would be absurd.
///
/// A missing file degrades to the placeholder rather than throwing. The capture
/// cache is cleared by the OS without warning, and a member who backgrounded
/// the app mid-registration should see "retake" rather than a crash.
class LocalPhoto extends StatelessWidget {
  const LocalPhoto({
    super.key,
    required this.path,
    this.size = 56,
    this.radius = 14,
  });

  final String path;
  final double size;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: AppColors.surfaceMuted,
        borderRadius: BorderRadius.circular(radius),
      ),
      child: Center(
        child: Icon(
          Icons.image_not_supported_outlined,
          size: size * 0.4,
          color: AppColors.inkFaint,
        ),
      ),
    );

    final file = File(path);
    if (path.isEmpty || !file.existsSync()) return placeholder;

    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: Image.file(
        file,
        width: size,
        height: size,
        fit: BoxFit.cover,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => placeholder,
      ),
    );
  }
}
