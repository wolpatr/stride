import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stride/app/local_data_deletion.dart';
import 'package:stride/core/diagnostics/diagnostics_service.dart';
import 'package:stride/core/models/auth_session.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/features/activity/repositories/local_activity_repository.dart';
import 'package:stride/features/watch/models/watch_link_status.dart';
import 'package:stride/features/watch/models/watch_session_handoff.dart';
import 'package:stride/features/watch/models/watch_settings.dart';
import 'package:stride/features/watch/models/watch_transport_event.dart';
import 'package:stride/features/watch/repositories/watch_ingestion_ledger.dart';
import 'package:stride/features/watch/services/watch_companion_service.dart';
import 'package:stride/features/watch/services/watch_session_ingestion_service.dart';
import 'package:stride/features/watch/services/watch_transport_adapter.dart';

import '../../../helpers/fake_preferences_store.dart';
import '../../../helpers/recording_controller_factory.dart';
import '../../../helpers/recording_diagnostics.dart';
import '../../../helpers/sqlite_local_activity_repository.dart';

/// In-memory [WatchTransportAdapter] that records acknowledgements and lets a
/// test push transport events.
class FakeWatchTransport implements WatchTransportAdapter {
  FakeWatchTransport({
    this.handoffs = const [],
    this.status = WatchLinkStatus.connected,
    this.failDrain = false,
    this.failDiscard = false,
  });

  final controller = StreamController<WatchTransportEvent>.broadcast();
  List<WatchSessionHandoff> handoffs;
  WatchLinkStatus status;
  bool failDrain;
  bool failDiscard;

  final List<String> acknowledged = <String>[];
  final _firstAcknowledgement = Completer<void>();
  int drainCount = 0;
  int discardCount = 0;
  bool disposed = false;

  /// When set, each drain waits on it before answering, so a test can make a
  /// request arrive while a drain is in flight.
  Completer<void>? drainGate;

  /// Completes once the first handoff is acknowledged, so a test can wait for
  /// a sync started by an event, whose ingestion does real file I/O.
  Future<void> get firstAcknowledgement => _firstAcknowledgement.future;

  @override
  Stream<WatchTransportEvent> get events => controller.stream;

  @override
  Future<List<WatchSessionHandoff>> drainPendingHandoffs() async {
    drainCount++;
    final snapshot = handoffs;
    final gate = drainGate;
    if (gate != null) {
      await gate.future;
    }
    if (failDrain) {
      throw StateError('drain failed');
    }
    return snapshot;
  }

  final List<WatchSettings> publishedSettings = <WatchSettings>[];
  bool failPublish = false;

  @override
  Future<void> publishSettings(WatchSettings settings) async {
    if (failPublish) {
      throw StateError('publish failed');
    }
    publishedSettings.add(settings);
  }

  @override
  Future<void> acknowledgeHandoff(String sessionId) async {
    acknowledged.add(sessionId);
    if (!_firstAcknowledgement.isCompleted) _firstAcknowledgement.complete();
  }

  @override
  Future<void> discardAllHandoffs() async {
    discardCount++;
    final gate = drainGate;
    if (gate != null) {
      await gate.future;
    }
    if (failDiscard) {
      throw StateError('discard failed');
    }
    acknowledged.addAll(handoffs.map((handoff) => handoff.sessionId));
    handoffs = [];
  }

  @override
  Future<void> dispose() async {
    disposed = true;
    await controller.close();
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory supportDirectory;
  late LocalActivityRepository repository;
  late WatchIngestionLedger ledger;
  late WatchSessionIngestionService ingestion;

  const activeAccount = ConnectionProfile(
    id: 'https://active.test#me',
    origin: 'https://active.test',
    kind: ConnectionKind.selfHosted,
  );
  const otherAccount = ConnectionProfile(
    id: 'https://other.test#someone',
    origin: 'https://other.test',
    kind: ConnectionKind.selfHosted,
  );

  WatchSessionHandoff buildHandoff({
    String sessionId = 'watch_session_1',
    bool isComplete = true,
    List<Object?>? points,
    ConnectionProfile? account,
  }) {
    return WatchSessionHandoff.fromJson({
      'version': WatchSessionHandoff.currentPayloadVersion,
      'source': 'wearOs',
      'session': {
        'localSessionId': sessionId,
        'activityType': 'run',
        'status': isComplete ? 'completed' : 'recording',
        'startedAt': '2026-06-03T09:00:00.000Z',
        'endedAt': '2026-06-03T09:00:05.000Z',
        'connectionOrigin': ?account?.origin,
        'connectionProfileId': ?account?.id,
      },
      'points':
          points ??
          [
            {
              't': '2026-06-03T09:00:00.000Z',
              'lat': 41.0,
              'lon': -8.0,
              'seg': 0,
            },
            {
              't': '2026-06-03T09:00:05.000Z',
              'lat': 41.001,
              'lon': -8.0,
              'seg': 0,
            },
          ],
    });
  }

  const settings = WatchSettings(
    autoPauseEnabled: true,
    autoPauseDelaySeconds: 10,
    measurementSystem: MeasurementSystem.metric,
    splitIntervals: {},
    favoriteActivityTypes: ['run', 'ride', 'walk', 'hike'],
    account: null,
  );
  Future<WatchSettings> readSettings() async => settings;
  Future<ConnectionProfile?> readAccount() async => activeAccount;

  setUp(() async {
    supportDirectory = await Directory.systemTemp.createTemp('watch_companion');
    repository = createTestLocalActivityRepository(supportDirectory);
    ledger = WatchIngestionLedger(preferences: FakePreferencesStore());
    ingestion = WatchSessionIngestionService(
      repository: repository,
      ledger: ledger,
      finalizer: createTestFinalizer(repository),
      watchSavesToHealth: false,
    );
  });

  tearDown(() async {
    if (supportDirectory.existsSync()) {
      await supportDirectory.delete(recursive: true);
    }
  });

  test('publishes the settings the watch apps follow', () async {
    final transport = FakeWatchTransport();
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    await service.publishSettings();

    expect(transport.publishedSettings, [settings]);
    await service.dispose();
  });

  test('publishes the settings again when they change', () async {
    final transport = FakeWatchTransport();
    final changes = ChangeNotifier();
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      settingsChanges: changes,
    );

    changes.notifyListeners();
    await pumpEventQueue();

    expect(transport.publishedSettings, [settings]);
    await service.dispose();
    changes.notifyListeners();
    await pumpEventQueue();
    expect(transport.publishedSettings, [settings]);
  });

  test('publishes overlapping settings in call order', () async {
    // A sign-out read fast must not be overwritten by the slower read of the
    // account it replaced.
    const signedIn = WatchSettings(
      autoPauseEnabled: true,
      autoPauseDelaySeconds: 10,
      measurementSystem: MeasurementSystem.metric,
      splitIntervals: {},
      favoriteActivityTypes: ['run', 'ride', 'walk', 'hike'],
      account: ConnectionProfile(
        id: 'profile-1',
        origin: 'https://example.test',
        kind: ConnectionKind.selfHosted,
      ),
    );
    final firstRead = Completer<void>();
    var reads = 0;
    final transport = FakeWatchTransport();
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: () async {
        if (++reads == 1) {
          await firstRead.future;
          return signedIn;
        }
        return settings;
      },
      readAccount: readAccount,
    );

    final first = service.publishSettings();
    final second = service.publishSettings();
    await pumpEventQueue();
    firstRead.complete();
    await Future.wait([first, second]);

    expect(transport.publishedSettings, [signedIn, settings]);
    await service.dispose();
  });

  test('a failed settings publish is recorded, not thrown', () async {
    final transport = FakeWatchTransport()..failPublish = true;
    final diagnostics = RecordingDiagnostics();
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      diagnostics: diagnostics,
    );

    await service.publishSettings();

    expect(diagnostics.events, [DiagnosticsEvents.watchSettingsFailed]);
    await service.dispose();
  });

  test('ingests pending sessions and acknowledges them', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    var uploadDrains = 0;
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      onActivitiesIngested: () async => uploadDrains++,
    );

    final summary = await service.syncPendingSessions();

    expect(summary.ingested, 1);
    expect(summary.failed, 0);
    expect(transport.acknowledged, ['watch_session_1']);
    expect(uploadDrains, 1);
    await service.dispose();
  });

  test('does not acknowledge an incomplete session', () async {
    final transport = FakeWatchTransport(
      handoffs: [buildHandoff(isComplete: false)],
    );
    var uploadDrains = 0;
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      onActivitiesIngested: () async => uploadDrains++,
    );

    final summary = await service.syncPendingSessions();

    expect(summary.deferred, 1);
    expect(summary.ingested, 0);
    expect(transport.acknowledged, isEmpty);
    expect(uploadDrains, 0);
    await service.dispose();
  });

  test(
    'acknowledges a session without a route but not an unreadable one',
    () async {
      final transport = FakeWatchTransport(
        handoffs: [
          // Points this app version cannot read.
          buildHandoff(
            sessionId: 'unreadable',
            points: const [
              {'future_schema': true},
            ],
          ),
          // An indoor workout: duration but no route, stored as TCX.
          buildHandoff(sessionId: 'indoor', points: const []),
        ],
      );
      final service = WatchCompanionService(
        transport: transport,
        ingestionService: ingestion,
        readSettings: readSettings,
        readAccount: readAccount,
      );

      final summary = await service.syncPendingSessions();

      expect(summary.deferred, 1);
      expect(summary.ingested, 1);
      expect(summary.skipped, 0);
      expect(transport.acknowledged, ['indoor']);
      await service.dispose();
    },
  );

  test('records no breadcrumbs when nothing is pending', () async {
    final diagnostics = RecordingDiagnostics();
    final service = WatchCompanionService(
      transport: FakeWatchTransport(),
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      diagnostics: diagnostics,
    );

    await service.syncPendingSessions();

    expect(diagnostics.events, isEmpty);
    await service.dispose();
  });

  test('records sync breadcrumbs when sessions are pending', () async {
    final diagnostics = RecordingDiagnostics();
    final service = WatchCompanionService(
      transport: FakeWatchTransport(handoffs: [buildHandoff()]),
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      diagnostics: diagnostics,
    );

    await service.syncPendingSessions();

    expect(
      diagnostics.events,
      containsAllInOrder([
        DiagnosticsEvents.watchSyncStarted,
        DiagnosticsEvents.watchSyncFinished,
      ]),
    );
    await service.dispose();
  });

  test('re-delivery of an ingested session is a duplicate', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    await service.syncPendingSessions();
    final summary = await service.syncPendingSessions();

    expect(summary.ingested, 0);
    expect(summary.duplicates, 1);
    expect(transport.acknowledged, ['watch_session_1', 'watch_session_1']);
    await service.dispose();
  });

  test('an upload-queue failure does not escape the sync', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      onActivitiesIngested: () async => throw StateError('upload failed'),
    );

    final summary = await service.syncPendingSessions();

    expect(summary.ingested, 1);
    expect(transport.acknowledged, ['watch_session_1']);
    await service.dispose();
  });

  test('a transport event error does not escape', () async {
    final transport = FakeWatchTransport();
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    transport.controller.addError(StateError('native failure'));
    await pumpEventQueue();

    expect(transport.drainCount, 0);
    await service.dispose();
  });

  test('a transport failure leaves handoffs queued', () async {
    final transport = FakeWatchTransport(
      handoffs: [buildHandoff()],
      failDrain: true,
    );
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    final summary = await service.syncPendingSessions();

    expect(summary.ingested, 0);
    expect(transport.acknowledged, isEmpty);
    await service.dispose();
  });

  test('acknowledges and drops a handoff for another account', () async {
    final transport = FakeWatchTransport(
      handoffs: [buildHandoff(account: otherAccount)],
    );
    var uploadDrains = 0;
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
      onActivitiesIngested: () async => uploadDrains++,
    );

    final summary = await service.syncPendingSessions();

    expect(summary.ingested, 0);
    expect(summary.skipped, 1);
    expect(transport.acknowledged, ['watch_session_1']);
    expect(await repository.count(), 0);
    expect(uploadDrains, 0);
    await service.dispose();
  });

  test(
    'leaves handoffs queued when the active account cannot be read',
    () async {
      final transport = FakeWatchTransport(
        handoffs: [buildHandoff(account: activeAccount)],
      );
      final diagnostics = RecordingDiagnostics();
      final service = WatchCompanionService(
        transport: transport,
        ingestionService: ingestion,
        readSettings: readSettings,
        readAccount: () async => throw StateError('secure storage failed'),
        diagnostics: diagnostics,
      );

      final summary = await service.syncPendingSessions();

      expect(summary.deferred, 1);
      expect(summary.ingested, 0);
      expect(transport.acknowledged, isEmpty);
      expect(await repository.count(), 0);
      expect(diagnostics.events, contains(DiagnosticsEvents.watchSyncFailed));
      await service.dispose();
    },
  );

  test(
    'drops late handoffs arriving after sign-out deleted local data',
    () async {
      ConnectionProfile? signedIn = activeAccount;
      final queuedToHealth = <String>[];
      final healthIngestion = WatchSessionIngestionService(
        repository: repository,
        ledger: ledger,
        finalizer: createTestFinalizer(
          repository,
          queueHealthSave: (record) async => queuedToHealth.add(record.id),
        ),
        watchSavesToHealth: false,
      );
      final transport = FakeWatchTransport();
      var uploadDrains = 0;
      final service = WatchCompanionService(
        transport: transport,
        ingestionService: healthIngestion,
        readSettings: readSettings,
        readAccount: () async => signedIn,
        onActivitiesIngested: () async => uploadDrains++,
      );
      final deletion = LocalDataDeletion(
        isRecordingInProgress: () => false,
        readActiveProfile: () async => signedIn,
        signOut: () async {
          signedIn = null;
          return true;
        },
        discardWatchSessions: service.discardPendingSessions,
        deleteHealthData: (_) async {},
        deleteActivities: repository.deleteAll,
        clearWatchLedger: ledger.clear,
        clearSyncedData: () async {},
        clearLegacyProfileAliases: () async {},
        clearDiagnostics: () async {},
      );

      await deletion.signOutAndDelete();
      // The watch was out of range during sign-out and delivers only now.
      final forSignedOutAccount = buildHandoff(
        sessionId: 'for_signed_out_account',
        account: activeAccount,
      );
      final withoutAccount = buildHandoff(sessionId: 'without_account');
      transport.handoffs = [forSignedOutAccount, withoutAccount];

      final summary = await service.syncPendingSessions();

      expect(summary.ingested, 0);
      expect(summary.skipped, 2);
      expect(transport.acknowledged, [
        forSignedOutAccount.sessionId,
        withoutAccount.sessionId,
      ]);
      expect(await repository.count(), 0);
      expect(queuedToHealth, isEmpty);
      expect(
        await ledger.contains(
          WatchSessionIngestionService.localActivityIdFor(forSignedOutAccount),
        ),
        isFalse,
      );
      expect(uploadDrains, 0);
      await service.dispose();
    },
  );

  test('concurrent syncs share one run with a single follow-up pass', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    final first = service.syncPendingSessions();
    final second = service.syncPendingSessions();
    final third = service.syncPendingSessions();
    expect(identical(first, second), isTrue);
    expect(identical(first, third), isTrue);

    final summary = await first;

    // The initial pass plus exactly one follow-up, however many requests
    // arrived while it ran. The follow-up sees the same session as a
    // duplicate, never a second activity.
    expect(transport.drainCount, 2);
    expect(summary.ingested, 1);
    expect(summary.duplicates, 1);
    await service.dispose();
  });

  test('a request during a drain schedules a follow-up pass', () async {
    final gate = Completer<void>();
    final transport = FakeWatchTransport()..drainGate = gate;
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    final first = service.syncPendingSessions();
    await pumpEventQueue();
    // The watch queues a session after the running pass read the list.
    transport
      ..handoffs = [buildHandoff()]
      ..drainGate = null;
    transport.controller.add(const WatchTransportEvent.handoffAvailable());
    await pumpEventQueue();
    gate.complete();

    final summary = await first;

    expect(transport.drainCount, 2);
    expect(summary.ingested, 1);
    expect(transport.acknowledged, ['watch_session_1']);
    await service.dispose();
  });

  test('discarding acknowledges every pending session unstored', () async {
    final transport = FakeWatchTransport(
      handoffs: [
        buildHandoff(),
        buildHandoff(sessionId: 'watch_session_2', isComplete: false),
      ],
    );
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    await service.discardPendingSessions();

    expect(transport.acknowledged, ['watch_session_1', 'watch_session_2']);
    expect(await repository.count(), 0);
    await service.dispose();
  });

  test('discarding waits for the sync pass in progress', () async {
    final gate = Completer<void>();
    final transport = FakeWatchTransport(handoffs: [buildHandoff()])
      ..drainGate = gate;
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    final sync = service.syncPendingSessions();
    await pumpEventQueue();
    final discard = service.discardPendingSessions();
    await pumpEventQueue();

    // The discard has not touched the inbox while the sync still holds it.
    expect(transport.drainCount, 1);
    expect(transport.discardCount, 0);

    transport.drainGate = null;
    gate.complete();
    await sync;
    await discard;

    expect(transport.discardCount, 1);
    expect(await repository.count(), 1);
    await service.dispose();
  });

  test('a transport failure fails the discard', () async {
    final service = WatchCompanionService(
      transport: FakeWatchTransport(failDiscard: true),
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    await expectLater(service.discardPendingSessions(), throwsStateError);
    await service.dispose();
  });

  test('a handoff-available event triggers a sync', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    transport.controller.add(const WatchTransportEvent.handoffAvailable());
    // The ingestion writes files, which pumpEventQueue does not wait for.
    await transport.firstAcknowledgement.timeout(const Duration(seconds: 10));

    expect(transport.drainCount, 1);
    expect(transport.acknowledged, ['watch_session_1']);
    await service.dispose();
  });

  test('becoming reachable syncs pending handoffs', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    transport.controller.add(
      const WatchTransportEvent.linkStatusChanged(WatchLinkStatus.connected),
    );
    await pumpEventQueue();

    expect(transport.drainCount, 1);
    await service.dispose();
  });

  test('an unreachable link does not trigger a sync', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    transport.controller.add(
      const WatchTransportEvent.linkStatusChanged(WatchLinkStatus.disconnected),
    );
    await pumpEventQueue();

    expect(transport.drainCount, 0);
    await service.dispose();
  });

  test('dispose stops listening and releases the transport', () async {
    final transport = FakeWatchTransport(handoffs: [buildHandoff()]);
    final service = WatchCompanionService(
      transport: transport,
      ingestionService: ingestion,
      readSettings: readSettings,
      readAccount: readAccount,
    );

    await service.dispose();

    expect(transport.disposed, isTrue);
    expect(await service.syncPendingSessions(), isA<WatchSyncSummary>());
    expect(transport.drainCount, 0);
  });

  test('the unsupported transport is inert', () async {
    const transport = UnsupportedWatchTransport();

    expect(await transport.events.isEmpty, isTrue);
    expect(await transport.drainPendingHandoffs(), isEmpty);
    await transport.acknowledgeHandoff('session_1');
    await transport.discardAllHandoffs();
    await transport.publishSettings(settings);
    await transport.dispose();
  });
}
