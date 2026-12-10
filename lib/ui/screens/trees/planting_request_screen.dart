import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/services/api.dart';
import '../../../core/services/location.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/formatters.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/planting_request.dart';
import '../../../state/planting_controller.dart';
import '../../widgets/common.dart';
import '../../widgets/gps_stamp.dart';
import '../../widgets/motion.dart';

/// Asks the partner NGO for a place to plant.
///
/// A place is required, because the whole point is that somebody has to find
/// this person — but a pin is not demanded. Plenty of members would rather type
/// their area than switch location on, and the NGO only needs to know roughly
/// where to look.
///
/// Nothing here earns anything, and the screen says so before the member fills
/// it in. What pays is the tree: it earns when it goes in the ground, and then
/// every month its check-in is approved.
class PlantingRequestScreen extends ConsumerStatefulWidget {
  const PlantingRequestScreen({super.key});

  static Future<void> push(BuildContext context) {
    Haptics.press();
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => const PlantingRequestScreen()),
    );
  }

  @override
  ConsumerState<PlantingRequestScreen> createState() =>
      _PlantingRequestScreenState();
}

class _PlantingRequestScreenState extends ConsumerState<PlantingRequestScreen> {
  final _address = TextEditingController();
  final _note = TextEditingController();

  /// The pin, when the member has shared one. Kept as the whole fix rather
  /// than a pair of doubles so the stamp card below can show exactly what is
  /// about to be sent to another organisation.
  LocationFix? _fix;

  DateTime? _from;
  DateTime? _to;

  bool _locating = false;
  bool _sending = false;

  /// Set when the server refused because this member already has three live
  /// requests. Kept on screen rather than flashed in a snackbar: it is the one
  /// refusal where filling the form in again will not help.
  String? _refused;

  @override
  void initState() {
    super.initState();
    // The submit button's caption answers "why can I not send this?", and the
    // answer changes with every character typed into the address field.
    _address.addListener(_addressChanged);
  }

  @override
  void dispose() {
    _address.removeListener(_addressChanged);
    _address.dispose();
    _note.dispose();
    super.dispose();
  }

  void _addressChanged() => setState(() {});

  /// Why the request cannot be sent, or null when it can.
  ///
  /// The same pattern as the register and plant screens: a disabled control has
  /// to say what it is waiting for, next to itself, or it reads as broken. The
  /// rules themselves live in [plantingRequestProblem] so they can be checked
  /// against the server's own copy without a widget.
  String? get _blocker {
    if (_sending) return null;
    if (_locating) {
      return 'Finding where you are. Sending now would leave the pin out, so '
          'give it a few seconds \u2014 or type an area instead.';
    }
    return plantingRequestProblem(
      lat: _fix?.lat,
      lng: _fix?.lng,
      address: _address.text,
      from: _from,
      to: _to,
    );
  }

  bool get _canSend => _blocker == null && !_sending;

  /// What the button says. The caption underneath carries the whole reason;
  /// this only has to keep a dead button from reading as a broken one.
  String get _label {
    if (_sending) return 'Sending\u2026';
    if (_locating) return 'Finding you\u2026';
    if (_blocker == null) return 'Send request';
    // A place is the only thing actually required, so if that is settled the
    // problem is the dates.
    return _fix == null && _address.text.trim().length < 3
        ? 'Add a place first'
        : 'Check the dates';
  }

  Future<void> _useMyLocation() async {
    if (_locating || _sending) return;
    Haptics.press();
    setState(() => _locating = true);

    try {
      // Much looser than a tree check-in, which has to prove the member stood
      // at one particular trunk. This only has to put them in the right
      // neighbourhood, and a 50 m reading arrives in seconds where a 15 m one
      // may never come at all indoors.
      final fix = await ref
          .read(locationServiceProvider)
          .bestFix(
            targetAccuracyM: 50,
            maxSamples: 3,
            budget: const Duration(seconds: 12),
            resolveAddress: true,
          );
      if (!mounted) return;
      Haptics.success();
      setState(() {
        _fix = fix;
        _locating = false;
        // Only fills an empty box, so a pin never overwrites an area the
        // member typed themselves.
        if (_address.text.trim().isEmpty && fix.address != null) {
          _address.text = fix.address!;
        }
      });
    } on LocationFailure catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _locating = false);
      // Not fatal and not kept on screen: typing an area is a complete
      // alternative, and the field is right there.
      showSnack(context, e.message, isError: true);
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _locating = false);
      showSnack(context, friendlyMessage(e), isError: true);
    }
  }

  Future<void> _pickDate({required bool isFrom}) async {
    Haptics.select();
    final today = DateTime.now();
    final first = DateTime(today.year, today.month, today.day);
    final current = isFrom ? _from : _to;

    final picked = await showDatePicker(
      context: context,
      initialDate: current ?? (isFrom ? first : (_from ?? first)),
      // The "Until" picker starts where "From" does: a window that closes
      // before it opens is refused by the server, so it is better not to be
      // offerable at all.
      firstDate: isFrom ? first : (_from ?? first),
      lastDate: first.add(const Duration(days: 365)),
    );
    if (picked == null || !mounted) return;

    setState(() {
      if (isFrom) {
        _from = picked;
        // Drags the end along rather than leaving a window that closes before
        // it opens, which the server refuses with `invalid_dates`.
        if (_to != null && _to!.isBefore(picked)) _to = picked;
      } else {
        _to = picked;
      }
    });
  }

  Future<void> _send() async {
    if (!_canSend) return;
    setState(() {
      _sending = true;
      _refused = null;
    });

    try {
      await ref
          .read(plantingControllerProvider.notifier)
          .create(
            lat: _fix?.lat,
            lng: _fix?.lng,
            addressLabel: _address.text.trim(),
            note: _note.text.trim(),
            preferredFrom: _from,
            // The end of the chosen day, so "until Friday" includes Friday.
            preferredTo: _to == null
                ? null
                : DateTime(_to!.year, _to!.month, _to!.day, 23, 59),
          );

      if (!mounted) return;
      Haptics.success();
      Navigator.of(context).pop();
      showSnack(context, 'Sent. The NGO will reply with a place and a time.');
    } on ApiFailure catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() {
        _sending = false;
        // The cap on live requests. The server's message names the number, so
        // it is shown as written rather than paraphrased here.
        if (e.code == 'too_many_requests') _refused = e.message;
      });
      if (_refused == null) {
        showSnack(context, friendlyMessage(e), isError: true);
      }
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _sending = false);
      showSnack(context, friendlyMessage(e), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const Text('Request a place'),
        leading: IconButton(
          tooltip: 'Back',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: _sending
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
              'Where would you like to plant?',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ).animate().fadeIn().slideY(begin: 0.2, end: 0).gated,
            const SizedBox(height: 6),
            const Text(
              'Tell the NGO roughly where you are. They reply with a planting '
              'site, a date and time, and where to meet.',
              style: TextStyle(
                fontSize: 13,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkSoft,
              ),
            ).animate(delay: 80.ms).fadeIn().gated,

            const SizedBox(height: 18),
            const _RewardNote(),

            const SizedBox(height: 22),
            if (_fix case final fix?) ...[
              _PinnedCard(
                fix: fix,
                onRemove: _sending ? null : () => setState(() => _fix = null),
              ),
              const SizedBox(height: 12),
              // The same card the planting flow uses, for the same reason: the
              // member is about to hand this reading to another organisation,
              // and a coordinate they cannot see is one they cannot dispute.
              GpsStampCard(fix: fix, title: 'WHAT THE NGO SEES'),
            ] else
              OutlinedButton.icon(
                onPressed: _sending || _locating ? null : _useMyLocation,
                icon: _locating
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.my_location_rounded, size: 18),
                label: Text(
                  _locating ? 'Finding you\u2026' : 'Use my location',
                ),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
              ),

            const SizedBox(height: 14),
            TextField(
              controller: _address,
              enabled: !_sending,
              maxLength: 256,
              textCapitalization: TextCapitalization.words,
              decoration: const InputDecoration(
                labelText: 'Area or address',
                hintText: 'For example: Indiranagar, Bengaluru',
                prefixIcon: Icon(Icons.place_outlined),
              ),
            ),

            const SizedBox(height: 6),
            const Text(
              'When suits you? (optional)',
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ),
            const SizedBox(height: 4),
            const Text(
              'Leave these blank and the NGO will suggest a time.',
              style: TextStyle(
                fontSize: 12,
                height: 1.45,
                fontWeight: FontWeight.w500,
                color: AppColors.inkSoft,
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: _DateButton(
                    label: 'From',
                    value: _from,
                    onTap: _sending ? null : () => _pickDate(isFrom: true),
                    onClear: _sending || _from == null
                        ? null
                        : () => setState(() => _from = null),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _DateButton(
                    label: 'Until',
                    value: _to,
                    onTap: _sending ? null : () => _pickDate(isFrom: false),
                    onClear: _sending || _to == null
                        ? null
                        : () => setState(() => _to = null),
                  ),
                ),
              ],
            ),

            const SizedBox(height: 16),
            TextField(
              controller: _note,
              enabled: !_sending,
              minLines: 3,
              maxLines: 5,
              maxLength: 500,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'Anything the NGO should know? (optional)',
                alignLabelWithHint: true,
                hintText: 'How many trees, what space you have, who is coming',
              ),
            ),

            if (_refused case final message?) ...[
              const SizedBox(height: 4),
              _RefusedCard(message: message),
            ],

            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _canSend ? _send : null,
              icon: _sending
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2.2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.send_rounded, size: 18),
              label: Text(_label),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
              ),
            ),
            const SizedBox(height: 10),
            // The reason the button is dead when it is, and who sees this
            // otherwise. Never both: a caption about privacy under a greyed-out
            // button is what leaves people tapping it to find out why.
            Text(
              _blocker ??
                  'Your name and the place you share are visible to the '
                      'partner NGO team.',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 11,
                height: 1.45,
                fontWeight: FontWeight.w600,
                // Darker than the usual caption so it reads as something to
                // act on, but not the error red: an unfinished form is not a
                // fault.
                color: _blocker == null ? AppColors.inkFaint : AppColors.inkSoft,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// What a planting request pays, said before the member fills the form in.
///
/// Nothing. The tree earns on the way in and then on every approved monthly
/// check-in, exactly as any other tree does; finding somewhere to put it is
/// logistics. Said here rather than discovered afterwards.
class _RewardNote extends StatelessWidget {
  const _RewardNote();

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      color: AppColors.limeSoft,
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(
                Icons.handshake_outlined,
                size: 17,
                color: AppColors.forest,
              ),
              SizedBox(width: 9),
              Expanded(
                child: Text(
                  'Asking costs nothing and earns nothing',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          const Text(
            'This is help finding a place, not a credit. What pays is the tree '
            'itself: add it here once it is in the ground, then check in on it '
            'every month and each approved check-in earns the same as any '
            'other tree\u2019s.',
            style: TextStyle(
              fontSize: 12,
              height: 1.45,
              fontWeight: FontWeight.w600,
              color: AppColors.ink,
            ),
          ),
        ],
      ),
    );
  }
}

/// The pin, once there is one, with a way to take it back.
class _PinnedCard extends StatelessWidget {
  const _PinnedCard({required this.fix, required this.onRemove});

  final LocationFix fix;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      padding: const EdgeInsets.fromLTRB(15, 9, 7, 9),
      child: Row(
        children: [
          const Icon(
            Icons.check_circle_rounded,
            size: 19,
            color: AppColors.green,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'Location pinned \u00B7 within ${fix.accuracyM.round()} m',
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ),
          ),
          TextButton(onPressed: onRemove, child: const Text('Remove')),
        ],
      ),
    );
  }
}

/// A refusal the member has to act on somewhere else, so it stays on screen.
class _RefusedCard extends StatelessWidget {
  const _RefusedCard({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      color: AppColors.danger.withValues(alpha: 0.08),
      border: false,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(
            Icons.error_outline_rounded,
            size: 18,
            color: AppColors.danger,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                fontSize: 12.5,
                height: 1.45,
                fontWeight: FontWeight.w700,
                color: AppColors.ink,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// One end of the preferred window. Shows the chosen day, and clears it.
class _DateButton extends StatelessWidget {
  const _DateButton({
    required this.label,
    required this.value,
    required this.onTap,
    required this.onClear,
  });

  final String label;
  final DateTime? value;
  final VoidCallback? onTap;
  final VoidCallback? onClear;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton(
      onPressed: onTap,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.fromHeight(48),
        padding: const EdgeInsets.symmetric(horizontal: 12),
      ),
      child: Row(
        children: [
          const Icon(Icons.event_rounded, size: 17),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              value == null ? label : '$label ${Fmt.fullDate(value!)}',
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12.5),
            ),
          ),
          if (onClear != null)
            IconButton(
              onPressed: onClear,
              icon: const Icon(Icons.close_rounded, size: 16),
              tooltip: 'Clear $label',
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            ),
        ],
      ),
    );
  }
}
