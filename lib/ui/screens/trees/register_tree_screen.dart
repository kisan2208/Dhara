import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/config/env.dart';
import '../../../core/services/api.dart';
import '../../../core/services/location.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/tree.dart';
import '../../../state/trees_controller.dart';
import '../../widgets/camera_capture.dart';
import '../../widgets/celebrate.dart';
import '../../widgets/common.dart';
import '../../widgets/gps_stamp.dart';
import '../../widgets/motion.dart';
import '../../widgets/tree_tracking_widgets.dart';

/// Registering a tree that was already standing — `EXISTING_TREE_REGISTRATION`.
///
/// A different thing from planting, not a variation on it. There is no planting
/// moment to photograph, no fresh soil to look for and no reason to expect a
/// sapling: the tree may be thirty years old, hollow, leafless or damaged, and
/// recording it accurately in that state is the whole point.
///
/// Two things this screen has to be honest about, both before any work is done:
///
///  - **It earns nothing.** `tree.register_credits` is 0. A mature tree is not
///    scarce — there is one outside every window — so paying for a photograph
///    of one would be unbounded. The reward is the monthly check-in, which
///    starts next month and means turning up at the tree. Saying that after the
///    photos were taken would be a dark pattern, so it is said in the entry
///    choice and again at the top here.
///  - **One view is not enough.** A full-grown tree photographed from one side
///    is genuinely hard to recognise from the other, and the identity of this
///    tree rests on the set of baseline views taken now. The server asks for
///    `tree.register_require_angles` of them and refuses a short set.
class RegisterTreeScreen extends ConsumerStatefulWidget {
  const RegisterTreeScreen({
    super.key,
    this.capture = CameraCaptureScreen.push,
  });

  /// The camera. Injectable only so a widget test can reach the three outcomes
  /// a registration can have; see [PhotoCapture]. Never a gallery picker.
  @visibleForTesting
  final PhotoCapture capture;

  static Future<void> push(BuildContext context) {
    Haptics.press();
    return Navigator.of(
      context,
    ).push<void>(MaterialPageRoute(builder: (_) => const RegisterTreeScreen()));
  }

  @override
  ConsumerState<RegisterTreeScreen> createState() => _RegisterTreeScreenState();
}

class _RegisterTreeScreenState extends ConsumerState<RegisterTreeScreen> {
  final _nickname = TextEditingController();
  final _height = TextEditingController();
  final _conditionNote = TextEditingController();

  int _step = 0;

  /// Null means the member has not chosen, which includes choosing "I don't
  /// know" — that is [_unknownSpecies] rather than an absent answer.
  Species? _species;
  bool _unknownSpecies = false;

  /// What the member says they can see. Null until they answer: an absent
  /// condition means "they did not say", which the server treats differently
  /// from an empty one.
  TreeHealth? _condition;

  /// The baseline views, in capture order. The first is the primary reference
  /// the tree will be recognised by every month afterwards, so the order is
  /// preserved all the way to the server.
  final _photos = <String>[];

  /// How many views to ask for. Starts at the client's mirror of the config and
  /// is raised by the server's own answer: `need_more_angles` carries the count
  /// it actually wants, and that is the authority — an operator can change it
  /// without shipping an app.
  int _required = Tunables.registerRequireAngles;

  LocationFix? _fix;
  double? _accuracy;
  bool _locating = false;
  String? _locationError;
  bool _submitting = false;

  /// Set when the server refused because this tree is already on the books.
  /// Kept on screen rather than flashed in a snackbar: it is the one refusal
  /// where the member has to go and do something different.
  String? _alreadyRegistered;

  @override
  void dispose() {
    _nickname.dispose();
    _height.dispose();
    _conditionNote.dispose();
    super.dispose();
  }

  bool get _fixIsGoodEnough =>
      _fix != null && _fix!.accuracyM <= Tunables.maxGpsAccuracyM;

  bool get _hasEnoughAngles => _photos.length >= _required;

  bool get _canSubmit => _fixIsGoodEnough && _hasEnoughAngles && !_submitting;

  /// Why the button cannot be pressed, or null when it can.
  ///
  /// The location card states this in full, but it sits above the photo strip
  /// and is easily scrolled past — which left a member staring at a greyed-out
  /// button labelled "Register this tree" whose only nearby caption talked
  /// about photographs. A disabled control has to say what it is waiting for,
  /// next to itself, or it reads as broken.
  String? get _blocker {
    if (_submitting) return null;
    if (!_hasEnoughAngles) {
      final short = _required - _photos.length;
      return 'Take $short more ${short == 1 ? 'photo' : 'photos'} of this tree.';
    }
    if (_locationError case final message?) return message;
    if (_fix == null) {
      return _locating
          ? 'Finding where you are. This needs a sharp reading, so it can take '
                'a few seconds outdoors.'
          : 'No location yet. Tap Try again on the location card above.';
    }
    if (!_fixIsGoodEnough) {
      return 'The location is only accurate to ±${_fix!.accuracyM.round()} m, and '
          'it has to be within ±${Tunables.maxGpsAccuracyM.round()} m. Step into '
          'the open and give it a moment.';
    }
    return null;
  }

  /// The species code to send. "I don't know" maps to the seeded `other` row,
  /// which carries a conservative CO2 figure — a wrong species would be
  /// recorded against this tree for its whole life.
  String get _speciesCode => _unknownSpecies ? 'other' : _species?.code ?? '';

  bool get _speciesAnswered => _unknownSpecies || _species != null;

  Future<void> _acquireFix() async {
    if (_locating) return;

    setState(() {
      _locating = true;
      _locationError = null;
      _accuracy = null;
    });

    try {
      final fix = await ref
          .read(locationServiceProvider)
          .bestFix(
            targetAccuracyM: 15,
            resolveAddress: true,
            onProgress: (accuracyM, _) {
              if (mounted) setState(() => _accuracy = accuracyM);
            },
          );
      if (!mounted) return;
      setState(() {
        _fix = fix;
        _accuracy = fix.accuracyM;
        _locating = false;
      });
      if (fix.accuracyM <= Tunables.maxGpsAccuracyM) {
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

  /// Takes one more view of the tree, or replaces one already taken.
  Future<void> _captureAngle({int? replacing}) async {
    final index = replacing ?? _photos.length;
    final path = await widget.capture(
      context,
      title: index == 0 ? 'Photograph the whole tree' : 'Now a different side',
      hint: index == 0
          ? 'Stand back far enough to get the trunk and the ground around it '
                'in frame. This one becomes the reference photo.'
          : 'Walk round to another side and photograph it again. Two views of '
                'one tree is what makes it recognisable next month.',
    );
    if (path == null || !mounted) return;

    setState(() {
      if (replacing != null && replacing < _photos.length) {
        _photos[replacing] = path;
      } else {
        _photos.add(path);
      }
      _alreadyRegistered = null;
    });
  }

  Future<void> _submit() async {
    final fix = _fix;
    if (fix == null || !_canSubmit) return;

    setState(() {
      _submitting = true;
      _alreadyRegistered = null;
    });

    try {
      final result = await ref
          .read(treesControllerProvider.notifier)
          .registerExisting(
            photoPaths: List.of(_photos),
            fix: fix,
            speciesCode: _speciesCode,
            nickname: _nickname.text.trim(),
            heightCm: int.tryParse(_height.text.trim()) ?? 0,
            condition: _condition?.wire ?? '',
            conditionNote: _conditionNote.text,
          );

      if (!mounted) return;
      await _showOutcome(result);
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() {
        _submitting = false;

        switch (e.code) {
          // The server wants more views than this build asked for. Its count
          // wins, and the strip below immediately asks for the difference.
          case 'need_more_angles':
            final need = e.details?['need'];
            if (need is num) _required = need.round();

          // Already on the books. The server's message distinguishes the two
          // cases that matter — your own tree, or somebody else's — because
          // only it can see whose it is.
          case 'tree_already_registered':
            _alreadyRegistered = [
              e.message,
              if (e.details?['distanceM'] case final d? when d is num)
                'The registered tree is about ${d.round()} m from where you '
                    'are standing.',
            ].join(' ');
        }
      });

      if (_alreadyRegistered == null) {
        showSnack(context, friendlyMessage(e), isError: true);
      }
      // The server measures its own fix. Re-reading it lets the member see
      // what it saw.
      if (e.code == 'poor_gps_accuracy' || e.code == 'no_location') {
        _acquireFix();
      }
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      setState(() => _submitting = false);
      showSnack(context, friendlyMessage(e), isError: true);
    }
  }

  /// Reports what the server actually did, in its own three outcomes.
  ///
  /// There is no credit figure in any of them, because there is no credit. The
  /// sheet is reused for the shape rather than for the celebration.
  Future<void> _showOutcome(TreeRegistration result) {
    final opens = result.nextVerifyAfter;
    final when = opens == null
        ? 'next month'
        : 'from ${DateFormat('d MMMM').format(opens)}';

    return showAwardSheet(
      context,
      title: result.needsReview ? 'Sent for review' : 'Tree registered',
      credits: result.creditsAwarded,
      balance: result.balance,
      needsReview: result.needsReview,
      reasons: result.reasons,
      emoji: '\u{1F333}',
      message: result.needsReview
          ? [
              if (result.heldAsPossibleDuplicate)
                'Your tree is recorded. Something already registered nearby '
                    'looked like it might be this same tree, so a person will '
                    'compare the photos before it starts earning.'
              else
                'Your tree is recorded, and a person will look at it before it '
                    'starts earning. That usually takes under 48 hours.',
              'Registering earns no credits either way \u2014 the monthly '
                  'check-in is what pays.',
            ].join(' ')
          : 'Registering an existing tree earns no credits. What pays is the '
                'monthly check-in: walk up to this tree $when, and every month '
                'after that, and each approved check-in earns exactly what any '
                'other tree\u2019s does.',
      actionLabel: 'Done',
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const Text('Register a tree'),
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
        child: Column(
          children: [
            _StepBar(step: _step),
            Expanded(child: _step == 0 ? _detailsStep() : _evidenceStep()),
          ],
        ),
      ),
    );
  }

  Widget _detailsStep() {
    final species = ref.watch(speciesProvider);

    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
      children: [
        Text(
          'A tree that is already here',
          style: Theme.of(context).textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ).animate().fadeIn().slideY(begin: 0.2, end: 0).gated,
        const SizedBox(height: 6),
        const Text(
          'Any age, any condition. A hollow banyan and a leafless neem in '
          'February are both exactly what this is for.',
          style: TextStyle(
            fontSize: 13,
            height: 1.45,
            fontWeight: FontWeight.w500,
            color: AppColors.inkSoft,
          ),
        ).animate(delay: 80.ms).fadeIn().gated,

        const SizedBox(height: 18),
        const RegisterRewardCard(),

        const SizedBox(height: 22),
        const Text(
          'What kind of tree is it?',
          style: TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ),
        const SizedBox(height: 6),
        const Text(
          'If you are not sure, say so. A wrong species is recorded against '
          'this tree for as long as it stands, and it changes the CO\u2082 we '
          'credit it with \u2014 "I don\u2019t know" is a better answer than a '
          'guess.',
          style: TextStyle(
            fontSize: 12,
            height: 1.45,
            fontWeight: FontWeight.w500,
            color: AppColors.inkSoft,
          ),
        ),
        const SizedBox(height: 14),

        switch (species) {
          AsyncError(:final error) => ErrorRetry(
            message: friendlyMessage(error),
            onRetry: () => ref.invalidate(speciesProvider),
          ),
          AsyncLoading() => const LoadingList(count: 3, height: 60),
          AsyncValue(:final value) => _SpeciesChoices(
            species: value ?? const [],
            selected: _species,
            unknown: _unknownSpecies,
            onSelect: (s) {
              Haptics.select();
              setState(() {
                _species = s;
                _unknownSpecies = false;
              });
            },
            onUnknown: () {
              Haptics.select();
              setState(() {
                _species = null;
                _unknownSpecies = true;
              });
            },
          ),
        },

        const SizedBox(height: 22),
        TextField(
          controller: _nickname,
          textCapitalization: TextCapitalization.words,
          maxLength: 40,
          decoration: const InputDecoration(
            labelText: 'Give it a name (optional)',
            hintText: 'e.g. the big one on the corner',
            prefixIcon: Icon(Icons.label_outline_rounded),
          ),
        ),
        const SizedBox(height: 6),
        TextField(
          controller: _height,
          keyboardType: TextInputType.number,
          inputFormatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(4),
          ],
          decoration: const InputDecoration(
            labelText: 'Height in cm (optional)',
            helperText: 'A rough guess is fine. Leave it blank for a big tree.',
            prefixIcon: Icon(Icons.straighten_rounded),
          ),
        ),

        const SizedBox(height: 22),
        ConditionPicker(
          value: _condition,
          onChanged: (next) => setState(() => _condition = next),
          subtitle:
              'Optional. An old tree in poor condition is still worth '
              'recording \u2014 being honest about it costs you nothing.',
        ),

        const SizedBox(height: 18),
        TextField(
          controller: _conditionNote,
          maxLines: 3,
          maxLength: 500,
          textCapitalization: TextCapitalization.sentences,
          decoration: const InputDecoration(
            labelText: 'Anything we should know (optional)',
            alignLabelWithHint: true,
            helperText:
                'Whose land it is on, a split trunk, who looks after '
                'it \u2014 whatever is true.',
          ),
        ),

        const SizedBox(height: 24),
        FilledButton(
          onPressed: !_speciesAnswered
              ? null
              : () {
                  Haptics.press();
                  setState(() => _step = 1);
                  _acquireFix();
                },
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
          child: const Text('Next'),
        ),
      ],
    );
  }

  Widget _evidenceStep() {
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
      children: [
        Text(
          'Stand at the tree',
          style: Theme.of(context).textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w800,
            color: AppColors.forest,
          ),
        ).animate().fadeIn().slideY(begin: 0.2, end: 0).gated,
        const SizedBox(height: 6),
        const Text(
          'We record the exact spot. Every monthly check-in is measured '
          'against it, so this is the one reading that has to be sharp.',
          style: TextStyle(
            fontSize: 13,
            height: 1.45,
            fontWeight: FontWeight.w500,
            color: AppColors.inkSoft,
          ),
        ).animate(delay: 80.ms).fadeIn().gated,

        const SizedBox(height: 20),
        GpsAccuracyCard(
          locating: _locating,
          accuracy: _accuracy,
          fix: _fix,
          error: _locationError,
          onRetry: _acquireFix,
        ),

        if (_fix case final fix?) ...[
          const SizedBox(height: 12),
          GpsStampCard(fix: fix, title: 'WHAT GETS RECORDED'),
        ],

        const SizedBox(height: 20),
        _AngleStrip(
          photos: _photos,
          required: _required,
          onAdd: _submitting ? null : () => _captureAngle(),
          onRetake: _submitting
              ? null
              : (index) => _captureAngle(replacing: index),
          onRemove: _submitting
              ? null
              : (index) => setState(() => _photos.removeAt(index)),
        ),

        if (_alreadyRegistered case final message?) ...[
          const SizedBox(height: 16),
          _RefusedCard(message: message),
        ],

        const SizedBox(height: 20),
        const RegisterRewardCard(compact: true),

        const SizedBox(height: 18),
        FilledButton.icon(
          onPressed: _canSubmit ? _submit : null,
          icon: _submitting
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.2,
                    color: Colors.white,
                  ),
                )
              : const Icon(Icons.how_to_reg_rounded, size: 19),
          label: Text(
            _submitting
                ? 'Registering\u2026'
                : !_hasEnoughAngles
                ? 'Take ${_required - _photos.length} more '
                      '${_required - _photos.length == 1 ? 'photo' : 'photos'}'
                : !_fixIsGoodEnough
                ? 'Waiting for a location fix'
                : 'Register this tree',
          ),
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
        ),
        const SizedBox(height: 10),
        // The reason it is disabled when it is, and what the photos are for
        // otherwise. Never both: a caption about evidence sitting under a dead
        // button is what made the location problem look like a photo problem.
        Text(
          _blocker ??
              'The photos have to come from the camera here and now. That is '
                  'what makes them evidence.',
          textAlign: TextAlign.center,
          style: TextStyle(
            fontSize: 11,
            height: 1.45,
            fontWeight: FontWeight.w600,
            // Darker than the usual caption so it reads as something to act
            // on, but not the error red: waiting for a sharper fix is normal,
            // not a fault. A genuine location error is already shown in full
            // by the card above.
            color: _blocker == null ? AppColors.inkFaint : AppColors.inkSoft,
          ),
        ),
        const SizedBox(height: 10),
        Center(
          child: TextButton(
            onPressed: _submitting
                ? null
                : () {
                    Haptics.tap();
                    setState(() => _step = 0);
                  },
            child: const Text('Back'),
          ),
        ),
      ],
    );
  }
}

/// What registering an existing tree pays, said plainly and said first.
///
/// Shown in the entry choice, at the top of the form and again beside the
/// button. Three times is deliberate: the one thing a member must not discover
/// afterwards is that the work they just did earned nothing.
class RegisterRewardCard extends StatelessWidget {
  const RegisterRewardCard({super.key, this.compact = false});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      color: AppColors.limeSoft,
      padding: EdgeInsets.all(compact ? 13 : 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(
                Icons.pending_actions_rounded,
                size: 17,
                color: AppColors.forest,
              ),
              const SizedBox(width: 9),
              Expanded(
                child: Text(
                  'This earns 0 credits today',
                  style: TextStyle(
                    fontSize: compact ? 13 : 14,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            'Registering a tree that was already standing pays nothing \u2014 '
            'there is one outside every window, so photographing one is not '
            'the work. What pays is the monthly check-in, starting next month: '
            'walk up to this tree inside its window and it earns the same as '
            'any other tree, every month, for a year.',
            style: TextStyle(
              fontSize: compact ? 11.5 : 12,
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

/// The baseline views taken so far, each reviewable and retakeable.
///
/// A strip rather than a counter because the member has to be able to see what
/// they actually photographed: a blurred or badly framed view is the one that
/// will fail to match next month, and by then it is too late to retake it.
class _AngleStrip extends StatelessWidget {
  const _AngleStrip({
    required this.photos,
    required this.required,
    required this.onAdd,
    required this.onRetake,
    required this.onRemove,
  });

  final List<String> photos;
  final int required;
  final VoidCallback? onAdd;
  final ValueChanged<int>? onRetake;
  final ValueChanged<int>? onRemove;

  static const _maxPhotos = 6;

  @override
  Widget build(BuildContext context) {
    final short = required - photos.length;

    return DharaCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Photos of the tree',
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
              StatusPill(
                label: short > 0
                    ? '${photos.length} of $required'
                    : '${photos.length} taken',
                color: short > 0 ? AppColors.amber : AppColors.green,
                compact: true,
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            short > 0
                ? 'Take at least $required, from different sides. One of them '
                      'should show the trunk and the ground it stands on.'
                : 'These are what this tree will be recognised by at every '
                      'check-in from now on. Retake any that came out badly.',
            style: const TextStyle(
              fontSize: 12,
              height: 1.45,
              fontWeight: FontWeight.w500,
              color: AppColors.inkSoft,
            ),
          ),
          const SizedBox(height: 14),
          if (photos.isEmpty)
            _AddAngleTile(onTap: onAdd, label: 'Take the first photo')
          else
            Column(
              children: [
                for (final (index, path) in photos.indexed)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _AngleRow(
                      index: index,
                      path: path,
                      onRetake: onRetake == null
                          ? null
                          : () => onRetake!(index),
                      // The primary reference cannot be dropped on its own —
                      // removing it would silently promote another view to a
                      // role the member did not choose it for. Retake instead.
                      onRemove: onRemove == null || index == 0
                          ? null
                          : () => onRemove!(index),
                    ),
                  ),
                if (photos.length < _maxPhotos)
                  _AddAngleTile(
                    onTap: onAdd,
                    label: short > 0
                        ? 'Take another \u00B7 $short to go'
                        : 'Add another view',
                  ),
              ],
            ),
        ],
      ),
    );
  }
}

class _AngleRow extends StatelessWidget {
  const _AngleRow({
    required this.index,
    required this.path,
    required this.onRetake,
    required this.onRemove,
  });

  final int index;
  final String path;
  final VoidCallback? onRetake;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        LocalPhoto(path: path, size: 56, radius: 14),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                index == 0 ? 'Reference photo' : 'View ${index + 1}',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w800,
                  color: AppColors.forest,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                index == 0
                    ? 'Every later photo is compared with this one'
                    : 'A different side of the same tree',
                style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: AppColors.inkFaint,
                ),
              ),
            ],
          ),
        ),
        TextButton(onPressed: onRetake, child: const Text('Retake')),
        if (onRemove != null)
          IconButton(
            onPressed: onRemove,
            icon: const Icon(Icons.close_rounded, size: 18),
            color: AppColors.inkFaint,
            tooltip: 'Remove this view',
          ),
      ],
    );
  }
}

class _AddAngleTile extends StatelessWidget {
  const _AddAngleTile({required this.onTap, required this.label});

  final VoidCallback? onTap;
  final String label;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      child: OutlinedButton.icon(
        onPressed: onTap,
        icon: const Icon(Icons.camera_alt_rounded, size: 18),
        label: Text(label),
        style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
      ),
    );
  }
}

/// The species list, plus the answer that is not a species.
class _SpeciesChoices extends StatelessWidget {
  const _SpeciesChoices({
    required this.species,
    required this.selected,
    required this.unknown,
    required this.onSelect,
    required this.onUnknown,
  });

  final List<Species> species;
  final Species? selected;
  final bool unknown;
  final ValueChanged<Species> onSelect;
  final VoidCallback onUnknown;

  @override
  Widget build(BuildContext context) {
    // 'other' is the seeded catalogue row an unidentified tree goes to. It is
    // offered once, as "I don't know", rather than twice under two names.
    final named = species
        .where((s) => s.code != 'other')
        .toList(growable: false);

    return Column(
      children: [
        for (final s in named)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _Choice(
              title: s.name,
              subtitle: s.scientificName.isNotEmpty
                  ? s.scientificName
                  : '${s.creditsPerVerification} credits per check-in',
              emoji: s.emoji,
              selected: !unknown && selected?.code == s.code,
              onTap: () => onSelect(s),
            ),
          ),
        _Choice(
          title: 'I don\u2019t know',
          subtitle:
              'Recorded as an unidentified tree, with a cautious '
              'CO\u2082 figure',
          emoji: '\u{2753}',
          selected: unknown,
          onTap: onUnknown,
        ),
      ],
    );
  }
}

class _Choice extends StatelessWidget {
  const _Choice({
    required this.title,
    required this.subtitle,
    required this.emoji,
    required this.selected,
    required this.onTap,
  });

  final String title;
  final String subtitle;
  final String emoji;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      onTap: onTap,
      color: selected ? AppColors.limeSoft : AppColors.surface,
      padding: const EdgeInsets.all(13),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: selected
                  ? Colors.white.withValues(alpha: 0.7)
                  : AppColors.surfaceMuted,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Center(
              child: Text(emoji, style: const TextStyle(fontSize: 19)),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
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
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.inkSoft,
                  ),
                ),
              ],
            ),
          ),
          AnimatedScale(
            scale: selected ? 1 : 0,
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOutBack,
            child: const Icon(
              Icons.check_circle_rounded,
              color: AppColors.green,
              size: 21,
            ),
          ),
        ],
      ),
    );
  }
}

/// The server refused: this tree is already registered.
///
/// Its own panel rather than a snackbar, because nothing the member changes on
/// this screen will fix it — they have to check in on the tree they already
/// have, or walk to a different tree.
class _RefusedCard extends StatelessWidget {
  const _RefusedCard({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.danger.withValues(alpha: 0.09),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.block_rounded, size: 19, color: AppColors.danger),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Not registered',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                    color: AppColors.danger,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  message,
                  style: const TextStyle(
                    fontSize: 12,
                    height: 1.45,
                    fontWeight: FontWeight.w600,
                    color: AppColors.ink,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    ).animate().fadeIn().gated;
  }
}

class _StepBar extends StatelessWidget {
  const _StepBar({required this.step});

  final int step;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 18),
      child: Row(
        children: List.generate(2, (i) {
          final done = i <= step;
          return Expanded(
            child: Padding(
              padding: EdgeInsets.only(right: i == 0 ? 8 : 0),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 300),
                height: 5,
                decoration: BoxDecoration(
                  color: done ? AppColors.green : AppColors.outline,
                  borderRadius: BorderRadius.circular(999),
                ),
              ),
            ),
          );
        }),
      ),
    );
  }
}
