import 'dart:math' as math;

import 'package:confetti/confetti.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_motion.dart';
import '../../core/utils/haptics.dart';
import 'common.dart';
import 'motion.dart';

/// The payoff sheet shown after anything that earns credits.
///
/// Also handles the "accepted but held for review" case, which is not a failure:
/// the submission counted, the credits are simply withheld until a human looks.
/// Conflating that with an error would make honest users think they lost work.
Future<void> showAwardSheet(
  BuildContext context, {
  required String title,
  required int credits,
  String emoji = '\u{1F331}',
  String message = '',
  List<String> reasons = const [],
  bool needsReview = false,
  int streakBonus = 0,
  int? balance,
  String actionLabel = 'Nice',
}) {
  if (needsReview) {
    Haptics.warn();
  } else if (credits > 0) {
    Haptics.celebrate();
  } else {
    Haptics.success();
  }

  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: Colors.black54,
    builder: (_) => _AwardSheet(
      title: title,
      credits: credits,
      emoji: emoji,
      message: message,
      reasons: reasons,
      needsReview: needsReview,
      streakBonus: streakBonus,
      balance: balance,
      actionLabel: actionLabel,
    ),
  );
}

class _AwardSheet extends StatefulWidget {
  const _AwardSheet({
    required this.title,
    required this.credits,
    required this.emoji,
    required this.message,
    required this.reasons,
    required this.needsReview,
    required this.streakBonus,
    required this.balance,
    required this.actionLabel,
  });

  final String title;
  final int credits;
  final String emoji;
  final String message;
  final List<String> reasons;
  final bool needsReview;
  final int streakBonus;
  final int? balance;
  final String actionLabel;

  @override
  State<_AwardSheet> createState() => _AwardSheetState();
}

class _AwardSheetState extends State<_AwardSheet> {
  late final ConfettiController _confetti;
  bool _started = false;

  bool get _celebrating => !widget.needsReview && widget.credits > 0;

  @override
  void initState() {
    super.initState();
    _confetti = ConfettiController(duration: const Duration(seconds: 2));
  }

  /// Fires the confetti once, and only if motion is wanted.
  ///
  /// Not in [initState], because whether to play depends on [MediaQuery] and
  /// the sheet is the most motion-heavy moment in the app — fourteen particles
  /// under gravity is exactly what "reduce motion" is asking us not to do. The
  /// credits, the reasons and the balance all still show; only the party is
  /// cancelled.
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    if (_celebrating && !AppMotion.of(context)) _confetti.play();
  }

  @override
  void dispose() {
    _confetti.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final total = widget.credits + widget.streakBonus;

    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Stack(
          alignment: Alignment.topCenter,
          children: [
            Container(
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(22, 26, 22, 20),
              decoration: BoxDecoration(
                color: AppColors.surface,
                borderRadius: BorderRadius.circular(28),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                        width: 74,
                        height: 74,
                        decoration: BoxDecoration(
                          color: widget.needsReview
                              ? AppColors.amber.withValues(alpha: 0.14)
                              : AppColors.surfaceMuted,
                          shape: BoxShape.circle,
                        ),
                        child: Center(
                          child: Text(
                            widget.needsReview ? '\u{1F50D}' : widget.emoji,
                            style: const TextStyle(fontSize: 33),
                          ),
                        ),
                      )
                      .animate()
                      .scale(
                        duration: const Duration(milliseconds: 450),
                        curve: AppCurve.accent,
                      )
                      .fadeIn(duration: AppDuration.state)
                      .gated,
                  const SizedBox(height: 18),

                  Text(
                        widget.title,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 19,
                          fontWeight: FontWeight.w800,
                          color: AppColors.forest,
                        ),
                      )
                      .animate(delay: 90.ms)
                      .fadeIn()
                      .slideY(begin: 0.2, end: 0)
                      .gated,

                  if (total > 0 && !widget.needsReview) ...[
                    const SizedBox(height: 14),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(
                          '+',
                          style: TextStyle(
                            fontSize: 24,
                            fontWeight: FontWeight.w900,
                            color: AppColors.green.withValues(alpha: 0.7),
                          ),
                        ),
                        AnimatedCounter(
                          value: total,
                          duration: const Duration(milliseconds: 1100),
                          style: const TextStyle(
                            fontSize: 48,
                            height: 1.05,
                            fontWeight: FontWeight.w900,
                            color: AppColors.green,
                          ),
                        ),
                        const Padding(
                          padding: EdgeInsets.only(bottom: 8, left: 6),
                          child: Text(
                            'credits',
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                              color: AppColors.inkSoft,
                            ),
                          ),
                        ),
                      ],
                    ).animate(delay: 150.ms).fadeIn().gated,
                  ],

                  if (widget.streakBonus > 0 && !widget.needsReview) ...[
                    const SizedBox(height: 10),
                    StatusPill(
                          label:
                              '\u{1F525} ${widget.streakBonus} streak bonus included',
                          color: AppColors.amber,
                        )
                        .animate(delay: 320.ms)
                        .fadeIn()
                        .scale(
                          begin: const Offset(0.9, 0.9),
                          curve: Curves.easeOutBack,
                        )
                        .gated,
                  ],

                  if (widget.message.isNotEmpty) ...[
                    const SizedBox(height: 14),
                    Text(
                      widget.message,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 13,
                        height: 1.5,
                        fontWeight: FontWeight.w500,
                        color: AppColors.inkSoft,
                      ),
                    ).animate(delay: 220.ms).fadeIn().gated,
                  ],

                  if (widget.reasons.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    _ReasonBox(reasons: widget.reasons),
                  ],

                  if (widget.balance != null) ...[
                    const SizedBox(height: 18),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.surfaceMuted,
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text(
                            'Available balance',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: AppColors.inkSoft,
                            ),
                          ),
                          Text(
                            '${widget.balance}',
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w900,
                              color: AppColors.forest,
                            ),
                          ),
                        ],
                      ),
                    ).animate(delay: 380.ms).fadeIn().gated,
                  ],

                  const SizedBox(height: 22),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: () {
                        Haptics.tap();
                        Navigator.of(context).pop();
                      },
                      child: Text(widget.actionLabel),
                    ),
                  ).animate(delay: 430.ms).fadeIn().gated,
                ],
              ),
            ),

            if (_celebrating && !AppMotion.of(context))
              ConfettiWidget(
                confettiController: _confetti,
                blastDirection: math.pi / 2,
                emissionFrequency: 0.06,
                numberOfParticles: 14,
                maxBlastForce: 18,
                minBlastForce: 6,
                gravity: 0.28,
                shouldLoop: false,
                colors: const [
                  AppColors.green,
                  AppColors.lime,
                  AppColors.sage,
                  AppColors.amber,
                ],
              ),
          ],
        ),
      ),
    );
  }
}

/// Server reason codes are machine strings; map the ones a user can act on
/// and fall back to a readable form of the code rather than hiding it.
///
/// Top-level rather than private to [_ReasonBox] so a test can assert that
/// every code the server emits has a sentence — the fallback is a last resort,
/// not something a user should be shown.
String reasonText(String code) =>
    _reasonStrings[code] ?? code.replaceAll('_', ' ');

const _reasonStrings = {
  'low_plant_confidence': 'We could not clearly see a plant in the photo.',
  'duplicate_photo': 'This photo looks like one submitted before.',
  'poor_gps_accuracy': 'The GPS signal was weak.',
  'mocked_location': 'The location looked simulated.',
  'height_shrunk': 'The height entered was lower than last time.',
  'new_account': 'New accounts are checked once before credits are released.',
  'low_trust': 'Recent activity on this account is being reviewed.',
  'height_jump': 'The growth since last month looked unusually large.',
  // Emitted by the server-side vision check in functions/api/src/lib/vision.js.
  'ai_low_confidence':
      'Our checks were not confident about this photo, so a person will look '
      'at it.',
  'ai_not_a_plant':
      'We could not find a real plant in the photo. Get the whole sapling in '
      'frame with the ground visible.',
  'ai_species_mismatch':
      'The plant did not look like the species you picked. Check the species, '
      'or send feedback if we got it wrong.',
  'ai_screen_photo':
      'That looked like a photo of a screen rather than a real tree.',
  'ai_unavailable':
      'Our automatic photo check was not available, so a person will look at '
      'this before credits are released.',
  // Emitted by the photo comparison in functions/api/src/lib/identity.js, which
  // matches the new photo against the baseline photo taken when the tree was
  // registered. Every one of these holds a submission for a person — none of
  // them rejects it on its own, and the wording must not imply otherwise.
  //
  // None of them may imply the model identified the tree either. It compares
  // photographs, which is a weaker thing (docs/dhara-ai-dataset-spec.md §1).
  'identity_different_tree':
      'This may not be the tree you registered. A person will compare the '
      'photos before credits are released \u2014 a comparison is evidence, '
      'not proof.',
  'identity_uncertain':
      'The photos could not settle whether this is the same tree, so a person '
      'will compare them.',
  'identity_insufficient_image':
      'This photo cannot support a comparison. Stand back so the trunk and the '
      'ground around it are both in frame. A person will look at this one.',
  'identity_low_confidence':
      'The photo comparison was not confident enough to confirm on its own, so '
      'a person will check it.',
  'identity_unavailable':
      'The photo comparison was not available, so a person will look at this '
      'before credits are released.',
  'ai_no_tree_in_frame':
      'We could not find a tree in the photo. Stand back far enough to get the '
      'whole tree in frame.',
  // Raised when registering a tree that was already standing, by the duplicate
  // check in functions/api/src/lib/duplicates.js. A tree already on the books
  // would otherwise be paid a monitoring reward twice every month.
  'duplicate_tree_suspected':
      'This looks like a tree that is already registered. A person will '
      'compare the photos.',
  'duplicate_check_uncertain':
      'There is a registered tree nearby and the photos could not settle '
      'whether it is this same one, so a person will compare them.',
  'duplicate_same_owner_nearby':
      'You already have a tree registered a few steps from here. A person will '
      'check whether this is a different one.',
  // The one cross-check between what was claimed and what the photo shows:
  // nobody plants a full-grown tree.
  'origin_stage_mismatch':
      'This looks like a full-grown tree rather than a new planting. A person '
      'will look at it \u2014 if the tree was already there, registering '
      'it as an existing tree is the right thing to do.',
  // Condition findings. A tree in trouble is still a tree: these hold the
  // submission for a person, they do not write the tree off.
  'health_dead_suspected':
      'The tree looks like it may not have survived. A person will look at the '
      'photo — nothing is decided automatically.',
  'health_uncertain':
      'We could not tell what condition the tree is in, so a person will look '
      'at the photo.',
  'reported_damaged':
      'You reported the tree as damaged, so a person will read your note '
      'alongside the photo.',
  'reported_dead_suspected':
      'You reported that the tree may not have survived. A person will look at '
      'this — only a review can close a tree.',
};

class _ReasonBox extends StatelessWidget {
  const _ReasonBox({required this.reasons});

  final List<String> reasons;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.amber.withValues(alpha: 0.09),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: reasons.map((raw) {
          final text = reasonText(raw);
          return Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Padding(
                  padding: EdgeInsets.only(top: 2),
                  child: Icon(
                    Icons.info_outline_rounded,
                    size: 14,
                    color: AppColors.amber,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    text,
                    style: const TextStyle(
                      fontSize: 12,
                      height: 1.4,
                      fontWeight: FontWeight.w600,
                      color: AppColors.inkSoft,
                    ),
                  ),
                ),
              ],
            ),
          );
        }).toList(),
      ),
    ).animate(delay: 280.ms).fadeIn().gated;
  }
}
