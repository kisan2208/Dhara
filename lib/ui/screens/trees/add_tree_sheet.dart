import 'package:flutter/material.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/utils/haptics.dart';
import '../../widgets/common.dart';
import 'plant_tree_screen.dart';
import 'register_tree_screen.dart';

/// The fork between the two ways a tree enters the programme.
///
/// There is no clever way to tell these apart from a photograph — whether a
/// sapling was planted by this member ten minutes ago or by somebody else last
/// year is simply not visible — so the member is asked.
///
/// Which means the rewards have to be stated here, before anybody does the
/// work. Planting pays on registration; registering a tree that was already
/// standing pays nothing, because mature trees are everywhere and paying to
/// photograph one would be unbounded. Burying that until after somebody has
/// walked to a tree and taken two photographs would be a dark pattern, and the
/// honest version costs nothing: the monthly check-in pays the same either way,
/// which is the genuinely appealing part.
Future<void> showAddTreeSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: Colors.black54,
    builder: (_) => const _AddTreeSheet(),
  );
}

class _AddTreeSheet extends StatelessWidget {
  const _AddTreeSheet();

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(20, 22, 20, 18),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(28),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Add a tree',
                style: TextStyle(
                  fontSize: 19,
                  fontWeight: FontWeight.w800,
                  color: AppColors.forest,
                ),
              ),
              const SizedBox(height: 6),
              const Text(
                'Both kinds are tracked the same way, and both earn the same '
                'credits for every monthly check-in.',
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.45,
                  fontWeight: FontWeight.w500,
                  color: AppColors.inkSoft,
                ),
              ),
              const SizedBox(height: 20),

              _Option(
                emoji: '\u{1F331}',
                tint: AppColors.green,
                title: 'I just planted it',
                body:
                    'A new sapling you have put in the ground. Earns credits '
                    'straight away, then every month it survives.',
                badge: 'Earns now',
                onTap: () {
                  Haptics.press();
                  Navigator.of(context).pop();
                  PlantTreeScreen.push(context);
                },
              ),
              const SizedBox(height: 12),
              _Option(
                emoji: '\u{1F333}',
                tint: AppColors.info,
                title: 'It was already growing here',
                body:
                    'Any tree already standing — young, full-grown or old. '
                    'Registering it earns nothing; the monthly check-ins do.',
                badge: 'No credits to register',
                onTap: () {
                  Haptics.press();
                  Navigator.of(context).pop();
                  RegisterTreeScreen.push(context);
                },
              ),

              const SizedBox(height: 16),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(
                    Icons.info_outline_rounded,
                    size: 14,
                    color: AppColors.inkFaint,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Pick the one that is true. We check photographs against '
                      'the claim, and a full-grown tree logged as a new '
                      'planting goes to a person to look at.',
                      style: TextStyle(
                        fontSize: 11,
                        height: 1.4,
                        fontWeight: FontWeight.w500,
                        color: AppColors.inkFaint,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: TextButton(
                  onPressed: () {
                    Haptics.tap();
                    Navigator.of(context).pop();
                  },
                  child: const Text('Cancel'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Option extends StatelessWidget {
  const _Option({
    required this.emoji,
    required this.tint,
    required this.title,
    required this.body,
    required this.badge,
    required this.onTap,
  });

  final String emoji;
  final Color tint;
  final String title;
  final String body;
  final String badge;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      onTap: onTap,
      padding: const EdgeInsets.all(15),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: tint.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Center(
              child: Text(emoji, style: const TextStyle(fontSize: 21)),
            ),
          ),
          const SizedBox(width: 13),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        title,
                        style: const TextStyle(
                          fontSize: 14.5,
                          fontWeight: FontWeight.w800,
                          color: AppColors.forest,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    StatusPill(label: badge, color: tint, compact: true),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  body,
                  style: const TextStyle(
                    fontSize: 12,
                    height: 1.45,
                    fontWeight: FontWeight.w500,
                    color: AppColors.inkSoft,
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
