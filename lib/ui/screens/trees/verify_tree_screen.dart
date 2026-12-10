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

/// The monthly check-in: prove you are standing at the tree, then photograph it.
///
/// The client checks the radius before allowing a capture purely to save the
/// user a wasted photo and upload. The server re-checks everything and is the
/// only authority — a patched client gains nothing.
class VerifyTreeScreen extends ConsumerStatefulWidget {
  const VerifyTreeScreen({super.key, required this.tree});

  final Tree tree;

  static Future<void> push(BuildContext context, Tree tree) {
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => VerifyTreeScreen(tree: tree)),
    );
  }

  @override
  ConsumerState<VerifyTreeScreen> createState() => _VerifyTreeScreenState();
}

class _VerifyTreeScreenState extends ConsumerState<VerifyTreeScreen> {
  final _height = TextEditingController();
  final _conditionNote = TextEditingController();

  /// What the owner says they can see, kept separate from whatever the photo
  /// check concludes. Null until they answer: the server reads an absent
  /// condition as "the owner did not say", and defaulting it to healthy would
  /// be putting words in their mouth.
  TreeHealth? _condition;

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
    // The user opened this screen to check in, so start locating immediately.
    WidgetsBinding.instance.addPostFrameCallback((_) => _acquireFix());
  }

  @override
  void dispose() {
    _height.dispose();
    _conditionNote.dispose();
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

    final path = await CameraCaptureScreen.push(
      context,
      title: 'Photograph ${_tree.displayName}',
      hint: 'A fresh photo from where you are standing. Reusing an old photo '
          'will be detected.',
      overlay: _distance == null ? null : DistanceBadge(metres: _distance!),
    );
    if (path == null || !mounted) return;

    setState(() => _submitting = true);

    try {
      final result = await ref.read(treesControllerProvider.notifier).verify(
            treeId: _tree.id,
            photoPath: path,
            fix: fix,
            heightCm: int.tryParse(_height.text.trim()) ?? _tree.heightCm,
            condition: _condition?.wire ?? '',
            conditionNote: _conditionNote.text,
          );

      if (!mounted) return;

      final vested = result.isFullyVested;
      await showAwardSheet(
        context,
        title: result.needsReview
            ? 'Sent for a quick review'
            : vested
                ? 'Fully vested!'
                : 'Check-in recorded',
        credits: result.creditsAwarded,
        streakBonus: result.streakBonus,
        balance: result.balance,
        needsReview: result.needsReview,
        reasons: result.reasons,
        emoji: vested ? '\u{1F389}' : '\u{1F4F8}',
        message: result.needsReview
            ? 'Your check-in counted. Credits are released once it is approved.'
            : vested
                ? 'This tree has completed all ${result.vestingMonths} months. '
                    'Every credit it earned is now fully yours.'
                : 'Month ${result.vestedCount} of ${result.vestingMonths} done. '
                    'See you next month.',
        actionLabel: 'Done',
      );

      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _submitting = false);
      showSnack(context, friendlyMessage(e), isError: true);
      // The server may have measured a different distance than the client did.
      // Re-reading the fix lets the user see that and walk closer.
      _acquireFix();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const Text('Monthly check-in'),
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
              'Walk within ${Tunables.verifyRadiusM.round()} m of the tree, '
              'then take a photo.',
              style: const TextStyle(
                fontSize: 13,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkSoft,
              ),
            ).animate(delay: 80.ms).fadeIn().gated,
            const SizedBox(height: 22),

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
              subtitle:
                  'Optional, and worth answering honestly. A tree bare of '
                  'leaves out of season is dormant, not dead \u2014 say so and '
                  'it counts as the living tree it is.',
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
                helperText: 'Grazed, branch broken, in flower \u2014 whatever '
                    'you can see.',
              ),
            ),

            const SizedBox(height: 18),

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
          ],
        ),
      ),
    );
  }
}
