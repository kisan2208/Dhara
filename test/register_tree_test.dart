import 'package:dhara/core/services/api.dart';
import 'package:dhara/core/utils/errors.dart';
import 'package:dhara/data/models/tree.dart';
import 'package:dhara/core/services/location.dart';
import 'package:dhara/state/trees_controller.dart';
import 'package:dhara/ui/screens/trees/add_tree_sheet.dart';
import 'package:dhara/ui/screens/trees/plant_tree_screen.dart';
import 'package:dhara/ui/screens/trees/register_tree_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';

import 'support/fake_location_backend.dart';

/// Registering a tree that was already standing.
///
/// The thing most worth protecting here is the honesty of the reward copy. The
/// member is asked which of the two workflows applies, and the one that pays
/// nothing has to say so *before* they walk to a tree and take two photographs
/// — not after. A test is the only thing that stops that sentence quietly
/// disappearing in a later tidy-up.

Future<void> show(
  WidgetTester tester,
  Widget child, {
  List<Override> overrides = const [],
}) async {
  tester.view.physicalSize = const Size(1200, 3200);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: overrides,
      child: MaterialApp(home: Scaffold(body: child)),
    ),
  );
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));
}

Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  // Longer than LocationService's 18 s sampling budget: a shorter drain leaves
  // its timer pending and the harness fails the test for it.
  await tester.pump(const Duration(seconds: 25));
}

/// A button that opens the sheet, so the sheet is tested in its real context.
class _Opener extends StatelessWidget {
  const _Opener();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: ElevatedButton(
        onPressed: () => showAddTreeSheet(context),
        child: const Text('open'),
      ),
    );
  }
}

void main() {
  late FakeLocationBackend phone;

  setUp(() {
    phone = FakeLocationBackend();
    phone.permission = LocationPermission.whileInUse;
  });

  /// The species picker reads the catalogue, and an unstubbed Appwrite client
  /// leaves a pending timer that fails the test after the tree is disposed.
  /// Both screens behind the sheet load it, so every test here needs it.
  List<Override> located() => [
    locationServiceProvider.overrideWithValue(LocationService(backend: phone)),
    speciesProvider.overrideWith(
      (ref) async => const [
        Species(code: 'neem', name: 'Neem'),
        Species(code: 'peepal', name: 'Peepal'),
        Species(code: 'other', name: 'Other'),
      ],
    ),
  ];

  group('the fork between the two workflows', () {
    testWidgets('offers both, and names the reward for each', (tester) async {
      await show(tester, const _Opener(), overrides: located());
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('I just planted it'), findsOneWidget);
      expect(find.text('It was already growing here'), findsOneWidget);

      // The whole point: the member learns the reward before doing the work.
      expect(find.textContaining('Earns now'), findsOneWidget);
      expect(find.textContaining('No credits to register'), findsOneWidget);
      expect(
        find.textContaining('Registering it earns nothing'),
        findsOneWidget,
      );

      // And that monitoring pays the same either way, which is the appealing
      // part and the reason the honest version costs nothing.
      expect(
        find.textContaining('same credits for every monthly check-in'),
        findsOneWidget,
      );
      await finish(tester);
    });

    testWidgets('warns that the claim is checked against the photographs', (
      tester,
    ) async {
      await show(tester, const _Opener(), overrides: located());
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.textContaining('Pick the one that is true'), findsOneWidget);
      expect(find.textContaining('goes to a person'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('"I just planted it" opens the planting flow', (tester) async {
      await show(tester, const _Opener(), overrides: located());
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      await tester.tap(find.text('I just planted it'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.byType(PlantTreeScreen), findsOneWidget);
      expect(find.byType(RegisterTreeScreen), findsNothing);
      await finish(tester);
    });

    testWidgets('"it was already growing here" opens the registration flow', (
      tester,
    ) async {
      await show(tester, const _Opener(), overrides: located());
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      await tester.tap(find.text('It was already growing here'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.byType(RegisterTreeScreen), findsOneWidget);
      expect(find.byType(PlantTreeScreen), findsNothing);
      await finish(tester);
    });

    testWidgets('cancelling opens neither', (tester) async {
      await show(tester, const _Opener(), overrides: located());
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      await tester.tap(find.text('Cancel'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.byType(PlantTreeScreen), findsNothing);
      expect(find.byType(RegisterTreeScreen), findsNothing);
      await finish(tester);
    });
  });

  group('the registration screen', () {
    testWidgets('states plainly that registering pays nothing', (tester) async {
      await show(tester, const RegisterTreeScreen(), overrides: located());
      // On the first step, before any photograph has been taken.
      expect(find.textContaining('earns 0 credits today'), findsOneWidget);
      expect(find.textContaining('pays nothing'), findsOneWidget);
      // And says what does pay, so the honest version is not just a warning.
      expect(find.textContaining('monthly check-in'), findsOneWidget);
      expect(find.textContaining('same as any other tree'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('invites any age and any condition, not just saplings', (
      tester,
    ) async {
      // The programme was planting-only, and the whole point of this flow is
      // that a hollow banyan and a leafless neem belong in it.
      await show(tester, const RegisterTreeScreen(), overrides: located());
      expect(find.textContaining('Any age, any condition'), findsOneWidget);
      expect(find.textContaining('leafless neem in February'), findsOneWidget);
      await finish(tester);
    });

    testWidgets(
      'offers every condition a member might see, including dormancy',
      (tester) async {
        await show(tester, const RegisterTreeScreen(), overrides: located());
        for (final condition in [
          'Healthy',
          'Needs care',
          'Damaged',
          'Bare of leaves (dormant)',
          'May be dead',
        ]) {
          expect(find.text(condition), findsOneWidget, reason: condition);
        }
        await finish(tester);
      },
    );

    testWidgets('offers "I do not know" for the species', (tester) async {
      // A wrong species is recorded against the tree for its whole life and
      // inflates the CO2 credited for it, so not knowing has to be an option.
      await show(tester, const RegisterTreeScreen(), overrides: located());
      expect(
        find.textContaining('If you are not sure, say so'),
        findsOneWidget,
      );
      // And says why it matters, rather than just offering the option.
      expect(find.textContaining('changes the CO'), findsOneWidget);
      await finish(tester);
    });
  });

  group('the registration result', () {
    TreeRegistration result({
      bool needsReview = false,
      List<String> reasons = const [],
      DuplicateOutcome duplicate = DuplicateOutcome.clear,
    }) => TreeRegistration(
      creditsAwarded: 0,
      needsReview: needsReview,
      treeId: 't1',
      reasons: reasons,
      duplicateOutcome: duplicate,
      workflow: 'EXISTING_TREE_REGISTRATION',
    );

    test('a clean registration pays nothing and is not a review', () {
      final r = result();
      expect(r.creditsAwarded, 0);
      expect(r.needsReview, isFalse);
      expect(r.duplicateOutcome, DuplicateOutcome.clear);
    });

    test('a held registration carries the reasons and still pays nothing', () {
      final r = result(
        needsReview: true,
        reasons: ['duplicate_check_uncertain'],
        duplicate: DuplicateOutcome.review,
      );
      expect(r.needsReview, isTrue);
      expect(r.creditsAwarded, 0);
      expect(r.duplicateOutcome, DuplicateOutcome.review);
    });

    test('the duplicate outcome parses tolerantly', () {
      expect(DuplicateOutcome.parse('clear'), DuplicateOutcome.clear);
      expect(DuplicateOutcome.parse('review'), DuplicateOutcome.review);
      expect(DuplicateOutcome.parse('duplicate'), DuplicateOutcome.duplicate);
      // An unrecognised value reads as `clear`, which is safe here precisely
      // because this field only refines the wording of an outcome that
      // `needsReview` has already decided. It never decides whether a
      // registration was held.
      expect(DuplicateOutcome.parse('banana'), DuplicateOutcome.clear);
      expect(DuplicateOutcome.parse(null), DuplicateOutcome.clear);
    });
  });

  group('the errors the registration flow has to explain', () {
    test('too few angles reads as an instruction, not a failure', () {
      const e = ApiFailure(
        'need_more_angles',
        'Take 2 photos from different sides of the tree. One view of a '
            'full-grown tree is not enough to recognise it again next month.',
        details: {'have': 1, 'need': 2},
      );
      expect(friendlyMessage(e), contains('different sides'));
      expect(friendlyMessage(e), isNot(contains('need_more_angles')));
    });

    test(
      'an already-registered tree distinguishes yours from somebody else\'s',
      () {
        const mine = ApiFailure(
          'tree_already_registered',
          'You have already registered this tree. Check it in from My Trees instead.',
        );
        const theirs = ApiFailure(
          'tree_already_registered',
          'This tree is already registered by another member. Pick a different tree.',
        );
        expect(friendlyMessage(mine), contains('already registered this tree'));
        expect(friendlyMessage(theirs), contains('another member'));
      },
    );
  });

  group('origin and maturity on a tree', () {
    Tree parse(Map<String, dynamic> extra) => Tree.fromMap({
      r'$id': 't1',
      'ownerId': 'u1',
      'speciesCode': 'neem',
      'speciesName': 'Neem',
      'lat': 12.9,
      'lng': 77.6,
      'plantedAt': '2026-03-04T09:00:00.000Z',
      'status': 'alive',
      ...extra,
    });

    test('a tree with no origin reads as planted, which is what it is', () {
      // Every row written before existing-tree registration shipped. The
      // programme was planting-only, so that is not a guess.
      expect(parse(const {}).origin, TreeOrigin.planted);
      expect(parse(const {}).origin.wasPlanted, isTrue);
    });

    test('an existing tree says so', () {
      final t = parse(const {
        'origin': 'existing',
        'registeredAt': '2026-03-04T09:00:00.000Z',
      });
      expect(t.origin, TreeOrigin.existing);
      expect(t.origin.wasPlanted, isFalse);
      expect(t.registeredAt, isNotNull);
    });

    test('an unrecognised origin falls to the stricter one', () {
      // Falling to `existing` would let a malformed row present itself as
      // needing no planting evidence.
      expect(parse(const {'origin': 'found'}).origin, TreeOrigin.planted);
    });

    test(
      'maturity parses across the whole range, and absent is not unknown',
      () {
        expect(
          parse(const {'maturity': 'sapling'}).maturity,
          TreeMaturity.sapling,
        );
        expect(
          parse(const {'maturity': 'mature'}).maturity,
          TreeMaturity.mature,
        );
        expect(parse(const {'maturity': 'old'}).maturity, TreeMaturity.old);
        expect(
          parse(const {'maturity': 'unknown'}).maturity,
          TreeMaturity.unclear,
        );
        // '' means the question was never asked, which is a different thing from
        // having been asked and settling nothing.
        expect(parse(const {}).maturity, TreeMaturity.none);
        expect(
          parse(const {'maturity': 'enormous'}).maturity,
          TreeMaturity.unclear,
        );
      },
    );

    test(
      'the model\'s species guess is kept beside the chosen one, not over it',
      () {
        final t = parse(const {
          'speciesCode': 'other',
          'speciesName': 'Other',
          'speciesObserved': 'possibly a ficus',
          'speciesConfidence': 0.4,
        });
        expect(t.speciesCode, 'other');
        expect(t.speciesName, 'Other');
        expect(t.speciesObserved, 'possibly a ficus');
      },
    );

    test('the baseline angles parse from the comma-joined field', () {
      expect(
        parse(const {'baselinePhotoFileIds': 'a,b,c'}).baselinePhotoFileIds,
        ['a', 'b', 'c'],
      );
      expect(
        parse(const {'baselinePhotoFileIds': 'only'}).baselinePhotoFileIds,
        ['only'],
      );
      expect(parse(const {}).baselinePhotoFileIds, isEmpty);
      // Stray separators must not become empty ids that would be fetched.
      expect(
        parse(const {'baselinePhotoFileIds': 'a,,b,'}).baselinePhotoFileIds,
        ['a', 'b'],
      );
    });
  });

  /// Why a disabled submit button has to explain itself.
  ///
  /// Both screens gate submission on a GPS fix sharp enough to measure next
  /// month's check-in against. The location card says so, but it sits above
  /// the photo strip and scrolls away — so a member who had taken both
  /// photographs met a greyed-out "Register this tree" with a caption
  /// underneath about photographs being evidence. Everything on screen
  /// pointed at the photos; the problem was the fix.
  group('a blocked submit button says what it is waiting for', () {
    testWidgets('counts the photographs still owed on the register screen', (
      tester,
    ) async {
      phone.readings = [() => pos(accuracy: 6)];
      await show(tester, const RegisterTreeScreen(), overrides: located());

      await tester.tap(find.text('Neem'));
      await tester.pump();
      await tester.tap(find.text('Next'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 20));

      // With a clean fix and no photographs, the photographs are the blocker
      // and the button says which, rather than offering to register.
      expect(find.text('Take 2 more photos'), findsOneWidget);
      expect(find.text('Register this tree'), findsNothing);
      expect(
        find.textContaining('Take 2 more photos of this tree.'),
        findsOneWidget,
      );

      // The evidence caption is replaced while blocked, not shown alongside —
      // it is what made a location problem read as a photo problem.
      expect(
        find.textContaining('come from the camera here and now'),
        findsNothing,
      );
      await finish(tester);
    });
  });
}
