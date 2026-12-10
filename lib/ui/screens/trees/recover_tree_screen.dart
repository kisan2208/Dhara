import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/config/env.dart';
import '../../../core/services/location.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/tree.dart';
import '../../../state/trees_controller.dart';
import '../../widgets/camera_capture.dart';
import '../../widgets/celebrate.dart';
import '../../widgets/common.dart';
import '../../widgets/motion.dart';
import '../../widgets/tree_tracking_widgets.dart';

/// Bringing a tree that has missed check-ins back onto its schedule.
///
/// The mechanics are the monthly check-in's: stand at the tree, photograph it,
/// let the server judge it. What this screen adds is the truth about the gap.
/// Inactivity never killed the tree — only an admin decision can close one —
/// so an overdue tree is always presented as recoverable, however long it has
/// been. What recovery cannot do is pay for the months that were missed. That
/// is said before the photo is taken, not after the credits fail to appear.
class RecoverTreeScreen extends ConsumerStatefulWidget {
  const RecoverTreeScreen({
    super.key,
    required this.tree,
    this.capture = CameraCaptureScreen.push,
  });

  final Tree tree;

  @visibleForTesting
  final PhotoCapture capture;

  static Future<void> push(BuildContext context, Tree tree) {
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => RecoverTreeScreen(tree: tree)),
    );
  }

  @override
  ConsumerState<RecoverTreeScreen> createState() => _RecoverTreeScreenState();
}

class _RecoverTreeScreenState extends ConsumerState<RecoverTreeScreen> {
  final _height = TextEditingController();
  final _conditionNote = TextEditingController();
  final _growthNote = TextEditingController();

  /// What the owner says they can see. Kept separate from whatever the photo
  /// check concludes: an honest "damaged" is worth more than a guess, and the
  /// server records the two side by side rather than reconciling them.
  TreeHealth _condition = TreeHealth.healthy;

  LocationFix? _fix;
  double? _distance;
  double? _accuracy;
  bool _locating = false;
  String? _locationError;
  bool _submitting = false;

  Tree get _tree => widget.tree;

  @override
  void initState() {
    super.initState();
    if (_tree.heightCm > 0) _height.text = '${_tree.heightCm}';
    WidgetsBinding.instance.addPostFrameCallback((_) => _acquireFix());
  }

  @override
  void dispose() {
    _height.dispose();
    _conditionNote.dispose();
    _growthNote.dispose();
    super.dispose();
  }

  bool get _inRadius =>
      _distance != null && _distance! <= Tunables.verifyRadiusM;

  bool get _accurateEnough =>
      _accuracy != null && _accuracy! <= Tunables.maxGpsAccuracyM;

  bool get _canCapture => _inRadius && _accurateEnough && !_submitting;

  Future<void> _acquireFix() async {
    if (_locating) return;

    setState(() {
      _locating = true;
      _locationError = null;
    });

    try {
      final service = ref.read(locationServiceProvider);
      final fix = await service.bestFix(
        targetAccuracyM: 15,
        onProgress: (accuracyM, _) {
          if (mounted) setState(() => _accuracy = accuracyM);
        },
      );

      final distance = service.distanceBetween(
        fix.lat,
        fix.lng,
        _tree.lat,
        _tree.lng,
      );

      if (!mounted) return;
      setState(() {
        _fix = fix;
        _accuracy = fix.accuracyM;
        _distance = distance;
        _locating = false;
      });

      if (distance <= Tunables.verifyRadiusM && _accurateEnough) {
        Haptics.success();
      } else {
        Haptics.warn();
      }
    } on LocationFailure catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() {
        _locating = false;
        _locationError = e.message;
      });
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() {
        _locating = false;
        _locationError = friendlyMessage(e);
      });
    }
  }

  Future<void> _captureAndSubmit() async {
    final fix = _fix;
    if (fix == null || !_canCapture) return;

    final path = await widget.capture(
      context,
      title: 'Photograph ${_tree.displayName}',
      hint:
          'A fresh photo of the same tree, from where you are standing. Get '
          'the whole tree in frame, with the trunk and the ground visible.',
      overlay: _distance == null ? null : DistanceBadge(metres: _distance!),
    );
    if (path == null || !mounted) return;

    setState(() => _submitting = true);

    try {
      final result = await ref
          .read(treesControllerProvider.notifier)
          .recover(
            treeId: _tree.id,
            photoPath: path,
            fix: fix,
            heightCm: int.tryParse(_height.text.trim()) ?? _tree.heightCm,
            condition: _condition.wire,
            conditionNote: _conditionNote.text,
            growthNote: _growthNote.text,
          );

      if (!mounted) return;
      await _showOutcome(result);
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _submitting = false);
      showSnack(context, friendlyMessage(e), isError: true);
      // The server measures its own distance. Re-reading the fix lets the user
      // see what it saw and walk closer.
      _acquireFix();
    }
  }

  /// Reports what actually happened, in the server's three states.
  ///
  /// Held for review is its own outcome, not a quiet success: no credits have
  /// moved, and saying otherwise is what left people believing they had been
  /// paid. A rejection is reported as a rejection — it arrives as an
  /// [ApiFailure] and never reaches here.
  Future<void> _showOutcome(TreeSubmission result) {
    final recovered = result.recoveredPeriods.length;

    return showAwardSheet(
      context,
      title: result.needsReview
          ? 'Sent for review'
          : result.creditsAwarded > 0
          ? 'Back on track'
          : 'Check-in recorded',
      credits: result.creditsAwarded,
      streakBonus: result.streakBonus,
      balance: result.balance,
      needsReview: result.needsReview,
      reasons: result.reasons,
      emoji: '\u{1F331}',
      message: result.needsReview
          ? 'Your photo is with a reviewer. No credits have been added yet \u2014 '
                'they are released only if it is approved, usually within 48 '
                'hours. Nothing more is needed from you.'
          : [
              if (recovered > 0)
                recovered == 1
                    ? 'One missed month is closed.'
                    : '$recovered missed months are closed.',
              if (result.creditsAwarded > 0)
                'This month is paid. The missed months earn nothing \u2014 they '
                    'never do.'
              else
                'The missed months earn nothing, and this month had already '
                    'been counted.',
              'Your monthly check-ins carry on from here as normal.',
            ].join(' '),
      actionLabel: 'Done',
    );
  }

  @override
  Widget build(BuildContext context) {
    final history = ref.watch(treeHistoryProvider(_tree.id));

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const Text('Recover this tree'),
        leading: IconButton(
          tooltip: 'Back',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: _submitting
              ? null
              : () {
                  Haptics.tap();
                  Navigator.of(context).pop();
                },
        ),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
          children: [
            Text(
              _tree.displayName,
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ).animate().fadeIn().slideY(begin: 0.2, end: 0).gated,
            const SizedBox(height: 6),
            Text(
              _tree.sinceLastApproved == null
                  ? 'This tree has never had a check-in approved.'
                  : 'Last approved check-in '
                        '${sinceLabel(_tree.sinceLastApproved!)}.',
              style: const TextStyle(
                fontSize: 13,
                height: 1.45,
                fontWeight: FontWeight.w600,
                color: AppColors.inkSoft,
              ),
            ).animate(delay: 60.ms).fadeIn().gated,

            const SizedBox(height: 18),
            const _WhatRecoveryDoes(),

            const SizedBox(height: 14),
            PhotoComparison(
              plantPhotoFileId: _tree.plantPhotoFileId,
              latestPhotoFileId: _tree.lastApprovedPhotoFileId,
              plantedAt: _tree.plantedAt,
              latestAt: _tree.lastApprovedAt,
              verdict: _tree.identityVerdict,
              origin: _tree.origin,
            ),

            // The gap itself, from the server's own rows. A failure here loses
            // the month-by-month list, not the ability to recover: the flow
            // below works without it.
            ...switch (history) {
              AsyncData(:final value) when value.missedPeriods.isNotEmpty => [
                const SizedBox(height: 14),
                MissedPeriodsCard(periods: value.missedPeriods),
              ],
              AsyncLoading() => const [
                SizedBox(height: 14),
                LoadingList(count: 1, height: 96),
              ],
              _ => const <Widget>[],
            },

            const SizedBox(height: 20),
            const _Steps(),

            const SizedBox(height: 20),
            ProximityCard(
              locating: _locating,
              distance: _distance,
              accuracy: _accuracy,
              error: _locationError,
              inRadius: _inRadius,
              accurateEnough: _accurateEnough,
              onRetry: _acquireFix,
            ),

            const SizedBox(height: 20),
            TextField(
              controller: _height,
              keyboardType: TextInputType.number,
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(3),
              ],
              decoration: InputDecoration(
                labelText: 'Height in cm',
                prefixIcon: const Icon(Icons.straighten_rounded),
                helperText: _tree.heightCm > 0
                    ? 'Last recorded: ${_tree.heightCm} cm'
                    : 'Roughly how tall is it now?',
              ),
            ),

            const SizedBox(height: 22),
            ConditionPicker(
              value: _condition,
              onChanged: (next) => setState(() => _condition = next),
            ),

            const SizedBox(height: 18),
            TextField(
              controller: _conditionNote,
              maxLines: 3,
              maxLength: 500,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'Anything a reviewer should know (optional)',
                alignLabelWithHint: true,
                helperText:
                    'Grazed, branch broken, replanted nearby \u2014 '
                    'whatever you can see.',
              ),
            ),

            const SizedBox(height: 12),
            TextField(
              controller: _growthNote,
              maxLines: 2,
              maxLength: 500,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'How has it grown? (optional)',
                alignLabelWithHint: true,
              ),
            ),

            const SizedBox(height: 10),
            FilledButton.icon(
              onPressed: _canCapture ? _captureAndSubmit : null,
              icon: _submitting
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2.2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.camera_alt_rounded, size: 19),
              label: Text(_submitting ? 'Submitting\u2026' : 'Take the photo'),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
              ),
            ),
            const SizedBox(height: 10),
            const Text(
              'The photo has to come from the camera here and now. That is what '
              'makes it evidence.',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 11,
                height: 1.45,
                fontWeight: FontWeight.w600,
                color: AppColors.inkFaint,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The three facts people get wrong about recovery, stated before they spend
/// effort on it.
class _WhatRecoveryDoes extends StatelessWidget {
  const _WhatRecoveryDoes();

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      color: AppColors.limeSoft,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: const [
          Text(
            'What recovering does',
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
          SizedBox(height: 10),
          _Point(
            icon: Icons.check_circle_outline_rounded,
            text:
                'Your tree is still yours. Going quiet never marks a tree '
                'lost \u2014 only a reviewer can close one.',
          ),
          _Point(
            icon: Icons.block_rounded,
            text:
                'The months you missed earn nothing. They cannot be paid '
                'later, by this or anything else.',
          ),
          _Point(
            icon: Icons.restart_alt_rounded,
            text:
                'An approved recovery pays this month and puts you back on '
                'the monthly schedule from here.',
          ),
          _Point(
            icon: Icons.schedule_rounded,
            text:
                'It may be approved straight away or held for a person to '
                'check. Credits land only once it is approved.',
            last: true,
          ),
        ],
      ),
    );
  }
}

class _Point extends StatelessWidget {
  const _Point({required this.icon, required this.text, this.last = false});

  final IconData icon;
  final String text;
  final bool last;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: last ? 0 : 9),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(icon, size: 15, color: AppColors.green),
          ),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              text,
              style: const TextStyle(
                fontSize: 12,
                height: 1.45,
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

class _Steps extends StatelessWidget {
  const _Steps();

  @override
  Widget build(BuildContext context) {
    const steps = [
      'Walk up to the tree, within 30 m.',
      'Take a photo with the whole tree in frame.',
      'Tell us what condition it is in, honestly.',
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          'How to recover it',
          style: TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ),
        const SizedBox(height: 10),
        ...steps.asMap().entries.map(
          (e) => Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 20,
                  height: 20,
                  decoration: BoxDecoration(
                    color: AppColors.green.withValues(alpha: 0.13),
                    shape: BoxShape.circle,
                  ),
                  child: Center(
                    child: Text(
                      '${e.key + 1}',
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w900,
                        color: AppColors.green,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(
                      e.value,
                      style: const TextStyle(
                        fontSize: 12.5,
                        height: 1.4,
                        fontWeight: FontWeight.w600,
                        color: AppColors.inkSoft,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
