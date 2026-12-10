import 'dart:convert';

import 'package:appwrite/appwrite.dart';
import 'package:appwrite/models.dart' as models;
import 'package:dhara/core/services/api.dart';
import 'package:dhara/core/services/appwrite.dart';
import 'package:dhara/core/services/location.dart';
import 'package:dhara/data/models/planting_request.dart';
import 'package:dhara/data/models/tree.dart';
import 'package:dhara/state/auth_controller.dart';
import 'package:dhara/state/planting_controller.dart';
import 'package:dhara/state/trees_controller.dart';
import 'package:dhara/ui/screens/trees/planting_detail_screen.dart';
import 'package:dhara/ui/screens/trees/planting_request_screen.dart';
import 'package:dhara/ui/screens/trees/planting_requests_screen.dart';
import 'package:dhara/ui/screens/trees/trees_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';

import 'support/fake_location_backend.dart';

/// The member's side of a planting request.
///
/// Two things here are worth a test of their own and would be easy to lose in a
/// later tidy-up:
///
///  - **It earns nothing.** A request is help finding a place, not a payout.
///    The copy has to say so, and has to keep saying that the monthly check-in
///    is what pays, because that is true of every other tree in the app.
///  - **A confirmed request cannot be cancelled from the app.** The NGO is
///    expecting this person at a place and a time; the server refuses the move
///    (`TRANSITIONS.cancel`), so a button offering it would be a lie that ends
///    in an `invalid_state` error.

/// A request as the server sends it: absent fields are omitted entirely, never
/// sent as blanks, so every optional value here is left out unless given.
Map<String, dynamic> wire({
  String id = 'r1',
  String status = 'open',
  String createdAt = '2026-12-01T09:00:00.000Z',
  double? lat,
  double? lng,
  String? addressLabel,
  String? note,
  String? preferredFrom,
  String? preferredTo,
  double? siteLat,
  double? siteLng,
  String? siteAddress,
  String? meetingAt,
  String? meetingPoint,
  String? replyNotes,
  String? repliedAt,
  String? userResponse,
  String? respondedAt,
}) => {
  'id': id,
  'status': status,
  'createdAt': createdAt,
  'lat': ?lat,
  'lng': ?lng,
  'addressLabel': ?addressLabel,
  'note': ?note,
  'preferredFrom': ?preferredFrom,
  'preferredTo': ?preferredTo,
  'siteLat': ?siteLat,
  'siteLng': ?siteLng,
  'siteAddress': ?siteAddress,
  'meetingAt': ?meetingAt,
  'meetingPoint': ?meetingPoint,
  'replyNotes': ?replyNotes,
  'repliedAt': ?repliedAt,
  'userResponse': ?userResponse,
  'respondedAt': ?respondedAt,
};

PlantingRequest request({
  String id = 'r1',
  PlantingStatus status = PlantingStatus.open,
  String addressLabel = 'Indiranagar, Bengaluru',
  String siteAddress = '',
  DateTime? meetingAt,
  String meetingPoint = '',
  String replyNotes = '',
  String note = '',
  DateTime? preferredFrom,
  DateTime? preferredTo,
  double? siteLat,
  double? siteLng,
  String userResponse = '',
  DateTime? respondedAt,
}) => PlantingRequest(
  id: id,
  status: status,
  createdAt: DateTime(2026, 12, 1, 9),
  addressLabel: addressLabel,
  note: note,
  preferredFrom: preferredFrom,
  preferredTo: preferredTo,
  siteAddress: siteAddress,
  siteLat: siteLat,
  siteLng: siteLng,
  meetingAt: meetingAt,
  meetingPoint: meetingPoint,
  replyNotes: replyNotes,
  userResponse: userResponse,
  respondedAt: respondedAt,
);

/// A scheduled request: the NGO has answered and nobody has replied yet.
PlantingRequest scheduled({String id = 'r1'}) => request(
  id: id,
  status: PlantingStatus.scheduled,
  siteAddress: 'Agara Lake park, Bengaluru',
  meetingAt: DateTime(2026, 12, 12, 9, 30),
  meetingPoint: 'Main gate of the park',
  replyNotes: 'Bring water if you can.',
);

// --- Doubles ---------------------------------------------------------------

class _Account extends Fake implements Account {
  @override
  dynamic noSuchMethod(Invocation i) {
    if (i.memberName == #createJWT) {
      return Future.value(models.Jwt(jwt: 'token'));
    }
    return super.noSuchMethod(i);
  }
}

/// Records what reached the wire, and answers with [replies] in turn.
class _Functions extends Fake implements Functions {
  _Functions(this.replies);

  final List<String> replies;
  final paths = <String>[];
  final bodies = <Map<String, dynamic>>[];

  @override
  dynamic noSuchMethod(Invocation i) {
    if (i.memberName != #createExecution) return super.noSuchMethod(i);
    final path = i.namedArguments[#path] as String? ?? '';
    paths.add(path);
    bodies.add(
      jsonDecode(i.namedArguments[#body] as String) as Map<String, dynamic>,
    );

    final body = replies[paths.length - 1 < replies.length
        ? paths.length - 1
        : replies.length - 1];
    return Future.value(
      models.Execution.fromMap({
        r'$id': 'e${paths.length}',
        r'$createdAt': '2026-12-01T00:00:00.000Z',
        r'$updatedAt': '2026-12-01T00:00:00.000Z',
        r'$permissions': <String>[],
        'resourceId': 'api',
        'resourceType': 'functions',
        'deploymentId': 'd',
        'trigger': 'http',
        'status': body.isEmpty ? 'failed' : 'completed',
        'requestMethod': 'POST',
        'requestPath': path,
        'requestHeaders': <Map<String, dynamic>>[],
        'responseStatusCode': body.isEmpty ? 500 : 200,
        'responseBody': body,
        'responseHeaders': <Map<String, dynamic>>[],
        'logs': '',
        'errors': body.isEmpty ? 'general_unknown' : '',
        'duration': 0.1,
      }),
    );
  }
}

({Api api, _Functions fn}) wireHarness(List<String> replies) {
  final fn = _Functions(replies);
  final container = ProviderContainer(
    overrides: [
      accountProvider.overrideWithValue(_Account()),
      functionsProvider.overrideWithValue(fn),
    ],
  );
  addTearDown(container.dispose);
  return (api: container.read(apiProvider), fn: fn);
}

/// What the controller asked the API for, kept outside the double so a test can
/// read it without having to hold the instance Riverpod built.
class _Calls {
  List<Map<String, dynamic>> mine = [];
  Object? mineFailure;
  Object? writeFailure;

  int mineCalls = 0;
  double? lat;
  double? lng;
  String? addressLabel;
  String? note;
  DateTime? from;
  DateTime? to;
  String? respondId;
  bool? accepted;
  String? cancelId;
}

class _Api extends Api {
  _Api(super.ref, this.log);

  final _Calls log;

  @override
  Future<Map<String, dynamic>> myPlantingRequests() async {
    log.mineCalls++;
    if (log.mineFailure != null) throw log.mineFailure!;
    return {'requests': log.mine};
  }

  @override
  Future<Map<String, dynamic>> requestPlanting({
    double? lat,
    double? lng,
    String addressLabel = '',
    String note = '',
    DateTime? preferredFrom,
    DateTime? preferredTo,
  }) async {
    log
      ..lat = lat
      ..lng = lng
      ..addressLabel = addressLabel
      ..note = note
      ..from = preferredFrom
      ..to = preferredTo;
    if (log.writeFailure != null) throw log.writeFailure!;
    return {
      'request': wire(id: 'new', addressLabel: addressLabel),
    };
  }

  @override
  Future<Map<String, dynamic>> respondToPlanting({
    required String id,
    required bool accept,
  }) async {
    log
      ..respondId = id
      ..accepted = accept;
    if (log.writeFailure != null) throw log.writeFailure!;
    return {
      'request': wire(id: id, status: accept ? 'confirmed' : 'declined'),
    };
  }

  @override
  Future<Map<String, dynamic>> cancelPlanting(String id) async {
    log.cancelId = id;
    if (log.writeFailure != null) throw log.writeFailure!;
    return {
      'request': wire(id: id, status: 'cancelled'),
    };
  }
}

({ProviderContainer container, _Calls log}) controllerHarness({
  String? userId = 'u1',
}) {
  final log = _Calls();
  final container = ProviderContainer(
    overrides: [
      currentUserIdProvider.overrideWithValue(userId),
      apiProvider.overrideWith((ref) => _Api(ref, log)),
    ],
  );
  addTearDown(container.dispose);
  return (container: container, log: log);
}

/// The list as a screen sees it, with the three actions recorded rather than
/// sent. Subclassed so the responses still travel through the real controller's
/// own replace-in-place logic.
class _FakeController extends PlantingController {
  _FakeController(this.rows, {this.failure});

  final List<PlantingRequest> rows;
  final Object? failure;

  final created = <String>[];
  String? respondedTo;
  bool? accepted;
  String? cancelled;

  @override
  Future<List<PlantingRequest>> build() async => rows;

  @override
  Future<PlantingRequest> create({
    double? lat,
    double? lng,
    String addressLabel = '',
    String note = '',
    DateTime? preferredFrom,
    DateTime? preferredTo,
  }) async {
    created.add(addressLabel);
    if (failure != null) throw failure!;
    return request(id: 'new', addressLabel: addressLabel);
  }

  @override
  Future<PlantingRequest> respond(String id, {required bool accept}) async {
    respondedTo = id;
    accepted = accept;
    if (failure != null) throw failure!;
    final updated = request(
      id: id,
      status: accept ? PlantingStatus.confirmed : PlantingStatus.declined,
    );
    state = AsyncData([
      for (final row in rows) row.id == id ? updated : row,
    ]);
    return updated;
  }

  @override
  Future<PlantingRequest> cancel(String id) async {
    cancelled = id;
    if (failure != null) throw failure!;
    final updated = request(id: id, status: PlantingStatus.cancelled);
    state = AsyncData([
      for (final row in rows) row.id == id ? updated : row,
    ]);
    return updated;
  }
}

/// Signed out, so nothing in a header reaches for the network.
class _SignedOut extends AuthController {
  @override
  Future<AuthState> build() async => const AuthSignedOut();
}

class _NoTrees extends TreesController {
  @override
  Future<List<Tree>> build() async => const [];
}

/// Opens the form the way the app does, so its closing `pop` has a route to
/// return to — and one with a [Scaffold], since [ScaffoldMessenger] holds a
/// snack back until there is one on screen to show it over.
class _Opener extends StatelessWidget {
  const _Opener();

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: ElevatedButton(
        onPressed: () => PlantingRequestScreen.push(context),
        child: const Text('open'),
      ),
    ),
  );
}

Future<void> show(
  WidgetTester tester,
  Widget child, {
  List<Override> overrides = const [],
}) async {
  tester.view.physicalSize = const Size(1200, 3200);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(overrides: overrides, child: MaterialApp(home: child)),
  );
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));
}

/// Unmounts and drains. Longer than LocationService's 18 s sampling budget: a
/// shorter drain leaves its timer pending and the harness fails the test for
/// it, whatever the test was checking.
Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 25));
}

/// The submit button, found by its icon rather than its label: the label states
/// what the form is waiting for, so it changes with the state, and a finder
/// keyed to the words would miss exactly when the button is disabled.
FilledButton sendButton(WidgetTester tester) => tester.widget<FilledButton>(
  find
      .ancestor(
        of: find.byIcon(Icons.send_rounded),
        matching: find.byType(FilledButton),
      )
      .first,
);

void main() {
  group('a request as the server sends it', () {
    test('a brand-new request carries nothing but what was asked', () {
      final r = PlantingRequest.fromMap(
        wire(addressLabel: 'Indiranagar, Bengaluru'),
      );

      expect(r.id, 'r1');
      expect(r.status, PlantingStatus.open);
      expect(r.addressLabel, 'Indiranagar, Bengaluru');
      // Nothing has been replied to, so there is no site, no slot, no notes.
      expect(r.hasReply, isFalse);
      expect(r.siteAddress, '');
      expect(r.meetingAt, isNull);
      expect(r.meetingPoint, '');
      expect(r.replyNotes, '');
      expect(r.preferredFrom, isNull);
      expect(r.preferredTo, isNull);
      expect(r.userResponse, '');
      expect(r.hasPin, isFalse);
      expect(r.hasSitePin, isFalse);
    });

    test('the NGO\u2019s reply parses into a plan', () {
      final r = PlantingRequest.fromMap(
        wire(
          status: 'scheduled',
          siteAddress: 'Agara Lake park',
          siteLat: 12.9,
          siteLng: 77.6,
          meetingAt: '2026-12-12T04:00:00.000Z',
          meetingPoint: 'Main gate',
          replyNotes: 'Bring water',
          repliedAt: '2026-12-02T10:00:00.000Z',
        ),
      );

      expect(r.status, PlantingStatus.scheduled);
      expect(r.hasReply, isTrue);
      expect(r.hasSitePin, isTrue);
      expect(r.meetingPoint, 'Main gate');
      expect(r.repliedAt, isNotNull);
      // Local time, because this is a moment somebody has to turn up at.
      expect(r.meetingAt, DateTime.utc(2026, 12, 12, 4).toLocal());
    });

    test('a reply missing its time is not treated as a plan', () {
      // Both halves of an appointment or neither: a site with no time would
      // put "Place and time ready" above a card with no time on it.
      final r = PlantingRequest.fromMap(
        wire(status: 'scheduled', siteAddress: 'Agara Lake park'),
      );
      expect(r.hasReply, isFalse);
    });

    test('half a pin is no pin', () {
      // The server refuses to store one coordinate without the other, and
      // reading a missing half as zero would drop a pin in the Atlantic.
      expect(PlantingRequest.fromMap(wire(lat: 12.9)).hasPin, isFalse);
      expect(PlantingRequest.fromMap(wire(lng: 77.6)).hasPin, isFalse);
      expect(
        PlantingRequest.fromMap(wire(lat: 12.9, lng: 77.6)).hasPin,
        isTrue,
      );
    });

    test('a row with only the three required fields still parses', () {
      final r = PlantingRequest.fromMap({
        'id': 'r9',
        'status': 'open',
        'createdAt': '2026-12-01T09:00:00.000Z',
      });
      expect(r.id, 'r9');
      expect(r.addressLabel, '');
      expect(r.note, '');
    });

    test('a malformed date reads as absent rather than throwing', () {
      // A list builder is the worst place to discover a bad timestamp.
      final r = PlantingRequest.fromMap(
        wire(meetingAt: 'next tuesday', preferredFrom: ''),
      );
      expect(r.meetingAt, isNull);
      expect(r.preferredFrom, isNull);
      expect(r.hasReply, isFalse);
    });

    test('a missing createdAt does not leave the record undatable', () {
      final r = PlantingRequest.fromMap(const {'id': 'r1', 'status': 'open'});
      expect(r.createdAt, isNotNull);
    });
  });

  group('what a request allows next', () {
    test('every status the server can send is named', () {
      for (final status in PlantingStatus.values) {
        expect(PlantingStatus.parse(status.wire), status, reason: status.wire);
        expect(status.label, isNotEmpty);
      }
    });

    test('an unrecognised status reads as waiting, not as cancelled', () {
      // A status this build has never heard of must not present an Accept
      // button for a slot nobody proposed — nor label a live request dead.
      expect(PlantingStatus.parse('negotiating'), PlantingStatus.open);
      expect(PlantingStatus.parse(null), PlantingStatus.open);
    });

    test('only a scheduled slot is waiting for an answer', () {
      for (final status in PlantingStatus.values) {
        expect(
          request(status: status).needsAnswer,
          status == PlantingStatus.scheduled,
          reason: status.wire,
        );
      }
    });

    // The rule this whole screen hangs on. `TRANSITIONS.cancel` server-side
    // allows open, scheduled and declined and nothing else: the NGO is
    // expecting a confirmed member at a place and a time, so calling off is a
    // conversation, not a button.
    test('a confirmed request cannot be cancelled from the app', () {
      expect(request(status: PlantingStatus.confirmed).canCancel, isFalse);
      expect(request(status: PlantingStatus.open).canCancel, isTrue);
      expect(request(status: PlantingStatus.scheduled).canCancel, isTrue);
      expect(request(status: PlantingStatus.declined).canCancel, isTrue);
      expect(request(status: PlantingStatus.completed).canCancel, isFalse);
      expect(request(status: PlantingStatus.cancelled).canCancel, isFalse);
    });

    test('a finished request stops counting against the live cap', () {
      expect(request(status: PlantingStatus.open).isLive, isTrue);
      expect(request(status: PlantingStatus.declined).isLive, isTrue);
      expect(request(status: PlantingStatus.completed).isLive, isFalse);
      expect(request(status: PlantingStatus.cancelled).isLive, isFalse);
    });
  });

  /// The same rules as `validateRequest` in functions/api/src/lib/planting.js,
  /// checked here so the member hears about a problem while they are still
  /// looking at the field rather than after a round trip.
  group('why a request cannot be sent yet', () {
    final today = DateTime(2026, 12, 1);

    String? problem({
      double? lat,
      double? lng,
      String address = '',
      DateTime? from,
      DateTime? to,
    }) => plantingRequestProblem(
      lat: lat,
      lng: lng,
      address: address,
      from: from,
      to: to,
      now: today,
    );

    test('somewhere to look is the one thing required', () {
      expect(problem(), contains('type an area'));
      // Two characters is not an area, which mirrors the server's minimum.
      expect(problem(address: 'HS'), isNotNull);
      expect(problem(address: 'HSR'), isNull);
    });

    test('a pin alone is enough, because many will not type an address', () {
      expect(problem(lat: 12.9, lng: 77.6), isNull);
    });

    test('half a pin does not count as a place', () {
      expect(problem(lat: 12.9), isNotNull);
    });

    test('a window that closes before it opens is refused', () {
      expect(
        problem(
          address: 'HSR Layout',
          from: DateTime(2026, 12, 20),
          to: DateTime(2026, 12, 10),
        ),
        contains('comes before'),
      );
    });

    test('dates in the past are refused, but today is not the past', () {
      expect(
        problem(address: 'HSR Layout', to: DateTime(2026, 11, 30)),
        contains('from today onwards'),
      );
      expect(problem(address: 'HSR Layout', to: today), isNull);
    });

    test('a window longer than six months is refused', () {
      expect(
        problem(
          address: 'HSR Layout',
          from: today,
          to: today.add(const Duration(days: 200)),
        ),
        contains('six months or less'),
      );
      // The form sends the end of the chosen day, so a window of exactly 180
      // days is already over the server's limit by those last hours. Agreeing
      // with it here saves a round trip that would be refused.
      expect(
        problem(
          address: 'HSR Layout',
          from: today,
          to: today.add(const Duration(days: 180)),
        ),
        contains('six months or less'),
      );
      expect(
        problem(
          address: 'HSR Layout',
          from: today,
          to: today.add(const Duration(days: 179)),
        ),
        isNull,
      );
    });
  });

  group('the four calls on the wire', () {
    const ok = '{"ok":true,"data":{"request":{"id":"r1","status":"open",'
        '"createdAt":"2026-12-01T09:00:00.000Z"}}}';

    test('a request sends the place, the note and the window', () async {
      final t = wireHarness([ok]);
      await t.api.requestPlanting(
        lat: 12.9716,
        lng: 77.5946,
        addressLabel: 'Indiranagar',
        note: 'Two saplings',
        preferredFrom: DateTime.utc(2026, 12, 10),
        preferredTo: DateTime.utc(2026, 12, 20),
      );

      expect(t.fn.paths.single, '/planting/request');
      expect(t.fn.bodies.single['lat'], 12.9716);
      expect(t.fn.bodies.single['addressLabel'], 'Indiranagar');
      expect(t.fn.bodies.single['note'], 'Two saplings');
      // UTC, as with the tree routes: a local-time string would be ambiguous
      // without its offset.
      expect(t.fn.bodies.single['preferredFrom'], endsWith('Z'));
      expect(t.fn.bodies.single['preferredTo'], endsWith('Z'));
    });

    test('a request with no pin sends neither coordinate', () async {
      // The server refuses a half pin with `invalid_location`, so a missing
      // one is left out entirely rather than sent as a null half.
      final t = wireHarness([ok]);
      await t.api.requestPlanting(addressLabel: 'Indiranagar');

      expect(t.fn.bodies.single.containsKey('lat'), isFalse);
      expect(t.fn.bodies.single.containsKey('lng'), isFalse);
    });

    test('an answer is sent as the word the server expects', () async {
      final t = wireHarness([ok, ok]);
      await t.api.respondToPlanting(id: 'r1', accept: true);
      await t.api.respondToPlanting(id: 'r1', accept: false);

      expect(t.fn.paths, ['/planting/respond', '/planting/respond']);
      expect(t.fn.bodies.first, {'id': 'r1', 'response': 'accept'});
      expect(t.fn.bodies.last, {'id': 'r1', 'response': 'decline'});
    });

    test('a cancel names the request and nothing else', () async {
      final t = wireHarness([ok]);
      await t.api.cancelPlanting('r1');
      expect(t.fn.paths.single, '/planting/cancel');
      expect(t.fn.bodies.single, {'id': 'r1'});
    });

    test('creating a request is never retried blindly', () async {
      // A repeat of a call that had landed would put a second request in the
      // NGO's inbox and spend one of the three the member is allowed.
      final t = wireHarness(['']);
      await expectLater(
        t.api.requestPlanting(addressLabel: 'Indiranagar'),
        throwsA(isA<ApiFailure>()),
      );
      expect(t.fn.paths.length, 1);
    });

    test('reading my requests survives a cold function runtime', () async {
      final t = wireHarness(['', '{"ok":true,"data":{"requests":[]}}']);
      expect(await t.api.myPlantingRequests(), {'requests': <dynamic>[]});
      expect(t.fn.paths, ['/planting/mine', '/planting/mine']);
    });
  });

  group('the list of my requests', () {
    test('signed out reads as empty without asking the server', () async {
      // The count derived from this list is watched by a card on the Trees
      // tab, and an error there would offer a retry to somebody with nothing
      // to retry.
      final t = controllerHarness(userId: null);
      expect(await t.container.read(plantingControllerProvider.future), isEmpty);
      expect(t.log.mineCalls, 0);
    });

    test('the server\u2019s order is kept, newest first', () async {
      final t = controllerHarness();
      t.log.mine = [
        wire(id: 'new', createdAt: '2026-12-05T09:00:00.000Z'),
        wire(id: 'old', createdAt: '2026-11-01T09:00:00.000Z'),
      ];

      final rows = await t.container.read(plantingControllerProvider.future);
      expect(rows.map((r) => r.id), ['new', 'old']);
    });

    test('a row that is not a request object is skipped, not fatal', () async {
      final t = controllerHarness();
      t.log.mine = [wire()];
      final container = ProviderContainer(
        overrides: [
          currentUserIdProvider.overrideWithValue('u1'),
          apiProvider.overrideWith((ref) => _Api(ref, t.log)),
        ],
      );
      addTearDown(container.dispose);

      expect(
        (await container.read(plantingControllerProvider.future)).single.id,
        'r1',
      );
    });

    test('a new request goes to the top of the list it already holds',
        () async {
      final t = controllerHarness();
      t.log.mine = [wire(id: 'old')];
      final notifier = t.container.read(plantingControllerProvider.notifier);
      await t.container.read(plantingControllerProvider.future);

      final made = await notifier.create(
        lat: 12.9,
        lng: 77.6,
        addressLabel: 'Indiranagar',
        note: 'hello',
      );

      expect(made.id, 'new');
      expect(t.log.addressLabel, 'Indiranagar');
      expect(t.log.lat, 12.9);
      expect(
        t.container.read(plantingControllerProvider).value!.map((r) => r.id),
        ['new', 'old'],
      );
    });

    test('an answer replaces the request in place', () async {
      final t = controllerHarness();
      t.log.mine = [wire(id: 'a', status: 'scheduled'), wire(id: 'b')];
      final notifier = t.container.read(plantingControllerProvider.notifier);
      await t.container.read(plantingControllerProvider.future);

      await notifier.respond('a', accept: true);

      expect(t.log.respondId, 'a');
      expect(t.log.accepted, isTrue);
      final rows = t.container.read(plantingControllerProvider).value!;
      // The order is when each was asked for, which answering does not change.
      expect(rows.map((r) => r.id), ['a', 'b']);
      expect(rows.first.status, PlantingStatus.confirmed);
    });

    test('a cancel stores the status the server decided', () async {
      final t = controllerHarness();
      t.log.mine = [wire(id: 'a')];
      final notifier = t.container.read(plantingControllerProvider.notifier);
      await t.container.read(plantingControllerProvider.future);

      await notifier.cancel('a');

      expect(t.log.cancelId, 'a');
      expect(
        t.container.read(plantingControllerProvider).value!.single.status,
        PlantingStatus.cancelled,
      );
    });

    test('a reply without a request object is reported, not parsed', () async {
      final t = controllerHarness();
      final notifier = t.container.read(plantingControllerProvider.notifier);
      await t.container.read(plantingControllerProvider.future);
      t.log.writeFailure = const ApiFailure('invalid_state', 'Too late.');

      await expectLater(
        notifier.respond('a', accept: true),
        throwsA(isA<ApiFailure>()),
      );
    });

    test('a failed reload keeps the list that is already on screen', () async {
      // This is wired to a pull-to-refresh over a request somebody may be
      // reading the meeting point of.
      final t = controllerHarness();
      t.log.mine = [wire(id: 'a')];
      final notifier = t.container.read(plantingControllerProvider.notifier);
      await t.container.read(plantingControllerProvider.future);

      t.log.mineFailure = const ApiFailure('function_error', 'Server error.');
      await notifier.refresh();

      expect(
        t.container.read(plantingControllerProvider).value!.single.id,
        'a',
      );
    });

    test('only a scheduled slot counts as waiting on the member', () async {
      final t = controllerHarness();
      t.log.mine = [
        wire(id: 'a', status: 'scheduled'),
        wire(id: 'b', status: 'scheduled'),
        wire(id: 'c', status: 'open'),
        wire(id: 'd', status: 'confirmed'),
        wire(id: 'e', status: 'declined'),
      ];
      await t.container.read(plantingControllerProvider.future);

      expect(t.container.read(plantingNeedingAnswerProvider), 2);
    });

    test('one request is selectable out of the loaded list', () async {
      final t = controllerHarness();
      t.log.mine = [wire(id: 'a'), wire(id: 'b')];
      await t.container.read(plantingControllerProvider.future);

      expect(t.container.read(plantingRequestProvider('b'))!.id, 'b');
      expect(t.container.read(plantingRequestProvider('zz')), isNull);
    });
  });

  group('the form', () {
    late FakeLocationBackend phone;

    setUp(() {
      phone = FakeLocationBackend();
      phone.permission = LocationPermission.whileInUse;
    });

    List<Override> overrides(_FakeController controller) => [
      locationServiceProvider.overrideWithValue(
        LocationService(backend: phone),
      ),
      plantingControllerProvider.overrideWith(() => controller),
    ];

    testWidgets('says plainly that asking earns nothing, and what does pay', (
      tester,
    ) async {
      // The one sentence most likely to be lost in a tidy-up. A planting
      // request moves no credits; the tree earns once it is in the ground and
      // then on every approved monthly check-in, like every other tree.
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(_FakeController(const [])),
      );

      expect(
        find.textContaining('Asking costs nothing and earns nothing'),
        findsOneWidget,
      );
      expect(find.textContaining('check in on it every month'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('the send button is dead until there is somewhere to look', (
      tester,
    ) async {
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(_FakeController(const [])),
      );

      expect(sendButton(tester).onPressed, isNull);
      // A disabled control has to say what it is waiting for, next to itself,
      // or it reads as broken.
      expect(find.text('Add a place first'), findsOneWidget);
      expect(
        find.textContaining('type an area so the NGO can find you'),
        findsOneWidget,
      );
      // And the standing privacy note is not shown alongside the reason: a
      // caption about who can see this, under a dead button, explains nothing.
      expect(find.textContaining('visible to the partner NGO'), findsNothing);
      await finish(tester);
    });

    testWidgets('a typed area is enough to send', (tester) async {
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(_FakeController(const [])),
      );

      await tester.enterText(find.byType(TextField).first, 'Indiranagar');
      await tester.pump();

      expect(sendButton(tester).onPressed, isNotNull);
      expect(find.text('Send request'), findsOneWidget);
      expect(find.textContaining('visible to the partner NGO'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('"Use my location" pins a coarse fix and that is enough', (
      tester,
    ) async {
      // Deliberately looser than a tree check-in: the NGO only has to find the
      // member, and a reading this quick is all that needs.
      phone.readings = [() => pos(accuracy: 42)];
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(_FakeController(const [])),
      );

      await tester.tap(find.text('Use my location'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(find.textContaining('Location pinned'), findsOneWidget);
      expect(find.textContaining('within 42 m'), findsOneWidget);
      // Shown rather than hidden: the member is handing this reading to
      // another organisation.
      expect(find.text('WHAT THE NGO SEES'), findsOneWidget);
      expect(sendButton(tester).onPressed, isNotNull);
      await finish(tester);
    });

    testWidgets('a refused location is survivable, because typing works', (
      tester,
    ) async {
      phone.serviceEnabled = false;
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(_FakeController(const [])),
      );

      await tester.tap(find.text('Use my location'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(
        find.text('Turn on location services to continue.'),
        findsOneWidget,
      );
      // The button is back, not stuck on "Finding you".
      expect(find.text('Use my location'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('sending passes on what was typed, then leaves', (
      tester,
    ) async {
      final controller = _FakeController(const []);
      await show(tester, const _Opener(), overrides: overrides(controller));
      await tester.tap(find.text('open'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      await tester.enterText(find.byType(TextField).first, 'Indiranagar');
      await tester.pump();
      await tester.tap(find.text('Send request'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(controller.created, ['Indiranagar']);
      expect(find.byType(PlantingRequestScreen), findsNothing);
      expect(
        find.textContaining('The NGO will reply with a place and a time'),
        findsOneWidget,
      );
      await finish(tester);
    });

    testWidgets('the cap on live requests stays on screen', (tester) async {
      // The one refusal where filling the form in again will not help: the
      // member has to cancel one or wait, and a snackbar would be gone before
      // they had read it.
      final controller = _FakeController(
        const [],
        failure: const ApiFailure(
          'too_many_requests',
          'You already have 3 requests in progress. Wait for a reply, or '
              'cancel one first.',
        ),
      );
      await show(
        tester,
        const PlantingRequestScreen(),
        overrides: overrides(controller),
      );

      await tester.enterText(find.byType(TextField).first, 'Indiranagar');
      await tester.pump();
      await tester.tap(find.text('Send request'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(
        find.textContaining('You already have 3 requests in progress'),
        findsOneWidget,
      );
      expect(find.byType(PlantingRequestScreen), findsOneWidget);
      await finish(tester);
    });
  });

  group('the list screen', () {
    testWidgets('shows each request with the state it is in', (tester) async {
      await show(
        tester,
        const PlantingRequestsScreen(),
        overrides: [
          plantingControllerProvider.overrideWith(
            () => _FakeController([
              scheduled(id: 'a'),
              request(id: 'b', addressLabel: 'HSR Layout'),
            ]),
          ),
        ],
      );

      expect(find.text('Place and time ready'), findsOneWidget);
      expect(find.text('Waiting for the NGO'), findsOneWidget);
      expect(find.textContaining('Agara Lake park'), findsOneWidget);
      // The weekday, because that is what people plan around.
      expect(find.textContaining('Sat, 12 Dec 2026'), findsOneWidget);
      expect(find.text('Tap to confirm or decline'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('an empty list invites a request without promising credits', (
      tester,
    ) async {
      await show(
        tester,
        const PlantingRequestsScreen(),
        overrides: [
          plantingControllerProvider.overrideWith(
            () => _FakeController(const []),
          ),
        ],
      );

      expect(find.text('No requests yet'), findsOneWidget);
      expect(find.textContaining('Planting is what earns'), findsOneWidget);
      expect(find.text('Request a place'), findsWidgets);
      await finish(tester);
    });

    testWidgets('a request opens its own screen', (tester) async {
      await show(
        tester,
        const PlantingRequestsScreen(),
        overrides: [
          plantingControllerProvider.overrideWith(
            () => _FakeController([scheduled()]),
          ),
        ],
      );

      await tester.tap(find.byType(PlantingRequestCard));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.byType(PlantingDetailScreen), findsOneWidget);
      await finish(tester);
    });
  });

  group('one request', () {
    Future<_FakeController> open(
      WidgetTester tester,
      List<PlantingRequest> rows, {
      String id = 'r1',
    }) async {
      final controller = _FakeController(rows);
      await show(
        tester,
        PlantingDetailScreen(requestId: id),
        overrides: [
          plantingControllerProvider.overrideWith(() => controller),
        ],
      );
      return controller;
    }

    testWidgets('a proposed slot shows the plan and offers both answers', (
      tester,
    ) async {
      await open(tester, [scheduled()]);

      expect(find.text('Agara Lake park, Bengaluru'), findsOneWidget);
      expect(find.textContaining('9:30 AM'), findsOneWidget);
      expect(find.text('Main gate of the park'), findsOneWidget);
      expect(find.text('Bring water if you can.'), findsOneWidget);
      expect(find.text('I will be there'), findsOneWidget);
      expect(find.text('I cannot make this time'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('accepting tells the server the member will come', (
      tester,
    ) async {
      final controller = await open(tester, [scheduled()]);

      await tester.tap(find.text('I will be there'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(controller.respondedTo, 'r1');
      expect(controller.accepted, isTrue);
      // The screen reads the shared list, so it now shows the new state.
      expect(find.text('Confirmed'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('declining asks first, since it gives up a booked slot', (
      tester,
    ) async {
      final controller = await open(tester, [scheduled()]);

      await tester.tap(find.text('I cannot make this time'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('Cannot make this time?'), findsOneWidget);
      expect(controller.accepted, isNull);

      await tester.tap(find.text('Go back'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(controller.respondedTo, isNull);

      await tester.tap(find.text('I cannot make this time'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.text('Decline this time'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(controller.respondedTo, 'r1');
      expect(controller.accepted, isFalse);
      await finish(tester);
    });

    testWidgets('a confirmed request offers no cancel, and says why', (
      tester,
    ) async {
      // Mirrors the server: `cancel` is illegal from `confirmed`, so offering
      // the button would end in an `invalid_state` error after the member had
      // already decided they were not going.
      await open(tester, [
        request(
          status: PlantingStatus.confirmed,
          siteAddress: 'Agara Lake park, Bengaluru',
          meetingAt: DateTime(2026, 12, 12, 9, 30),
          meetingPoint: 'Main gate of the park',
        ),
      ]);

      expect(find.text('Cancel this request'), findsNothing);
      expect(find.text('I will be there'), findsNothing);
      expect(find.textContaining('cannot be called off from the app'),
          findsOneWidget);
      await finish(tester);
    });

    testWidgets('an unanswered request can be cancelled, after a check', (
      tester,
    ) async {
      final controller = await open(tester, [request()]);

      expect(find.text('I will be there'), findsNothing);
      await tester.tap(find.text('Cancel this request'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('Cancel this request?'), findsOneWidget);
      await tester.tap(find.text('Cancel request'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(controller.cancelled, 'r1');
      await finish(tester);
    });

    testWidgets('a declined slot says the NGO was asked for another', (
      tester,
    ) async {
      await open(tester, [
        request(
          status: PlantingStatus.declined,
          userResponse: 'declined',
          respondedAt: DateTime(2026, 12, 6),
        ),
      ]);

      expect(find.textContaining('propose another one'), findsOneWidget);
      // The member's own answer stays on the record, with its date.
      expect(find.textContaining('Declined'), findsOneWidget);
      expect(find.text('Your last answer'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('a planted request points at the tree, which is what earns', (
      tester,
    ) async {
      await open(tester, [request(status: PlantingStatus.completed)]);

      expect(find.text('Add your tree'), findsOneWidget);
      expect(find.textContaining('that is what earns'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('a request that is no longer in the list says so', (
      tester,
    ) async {
      await open(tester, const [], id: 'gone');
      expect(find.text('Request not found'), findsOneWidget);
      await finish(tester);
    });
  });

  group('the way in from the Trees tab', () {
    List<Override> treesTab(List<PlantingRequest> requests) => [
      authControllerProvider.overrideWith(_SignedOut.new),
      treesControllerProvider.overrideWith(_NoTrees.new),
      speciesProvider.overrideWith((ref) async => const <Species>[]),
      plantingControllerProvider.overrideWith(
        () => _FakeController(requests),
      ),
    ];

    testWidgets('offers a way to ask when nothing is waiting', (tester) async {
      // Shown even with no trees: somebody with nowhere to plant is exactly
      // who this is for.
      await show(tester, const TreesScreen(), overrides: treesTab(const []));

      expect(find.text('Need a place to plant?'), findsOneWidget);
      expect(
        find.textContaining('partner NGO will suggest a spot'),
        findsOneWidget,
      );
      await finish(tester);
    });

    testWidgets('says so when a slot is waiting for an answer', (tester) async {
      // The only place a reply gets noticed: the request itself lives two taps
      // away, and a slot nobody answers is a planting nobody turns up to.
      await show(
        tester,
        const TreesScreen(),
        overrides: treesTab([scheduled()]),
      );

      expect(find.text('A planting place is ready for you'), findsOneWidget);
      expect(find.text('Tap to confirm the time, or ask for another.'),
          findsOneWidget);
      await finish(tester);
    });

    testWidgets('counts them when more than one is waiting', (tester) async {
      await show(
        tester,
        const TreesScreen(),
        overrides: treesTab([scheduled(id: 'a'), scheduled(id: 'b')]),
      );

      expect(find.text('2 planting places are ready for you'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('a confirmed request is not still asking for an answer', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        overrides: treesTab([request(status: PlantingStatus.confirmed)]),
      );

      expect(find.text('Need a place to plant?'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('tapping it opens the list of requests', (tester) async {
      await show(tester, const TreesScreen(), overrides: treesTab(const []));

      await tester.tap(find.text('Need a place to plant?'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.byType(PlantingRequestsScreen), findsOneWidget);
      await finish(tester);
    });
  });
}
