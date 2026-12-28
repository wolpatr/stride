import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:stride/core/auth/auth_service.dart';
import 'package:stride/core/auth/auth_session_store.dart';
import 'package:stride/core/auth/secure_storage_service.dart';
import 'package:stride/core/config/api_endpoints.dart';
import 'package:stride/core/config/app_config.dart';
import 'package:stride/core/network/api_client.dart';
import 'package:stride/core/network/base_http_client.dart';
import 'package:stride/features/sync/repositories/sqflite_sync_store.dart';
import 'package:stride/features/sync/repositories/sync_repository.dart';
import 'package:stride/features/sync/services/sync_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(sqfliteFfiInit);

  setUp(() {
    FlutterSecureStorage.setMockInitialValues(<String, String>{});
  });

  Future<({SecureStorageService storage, String profileId})>
  seedSession() async {
    final storage = SecureStorageService();
    await AuthSessionStore(storage: storage).saveSession(
      origin: 'https://example.test',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      sessionId: 'session-1',
      accountId: '42',
      expiresInSeconds: 3600,
    );
    final profile = await AuthSessionStore(storage: storage)
        .getConnectionProfile();
    return (storage: storage, profileId: profile!.id);
  }

  SyncRepository repositoryFor(
    SecureStorageService storage,
    List<Uri> requests,
    Future<http.Response> Function(http.Request request) handler, {
    required String databasePath,
  }) {
    final sessionStore = AuthSessionStore(storage: storage);
    final apiClient = ApiClient(
      storage: storage,
      sessionStore: sessionStore,
      authService: AuthService(storage: storage, sessionStore: sessionStore),
      baseClient: BaseHttpClient(
        httpClient: MockClient((request) async {
          requests.add(request.url);
          return handler(request);
        }),
      ),
      config: const AppConfig(),
    );
    return SyncRepository(
      service: SyncService(
        apiClient: apiClient,
        endpoints: const ApiEndpoints(),
      ),
      store: SqfliteSyncStore(
        databaseFactory: databaseFactoryFfi,
        databasePath: databasePath,
      ),
      activeConnectionProfile: sessionStore.getConnectionProfile,
      now: () => DateTime.utc(2026, 12, 24, 12),
    );
  }

  test('walks every page, keeps the cursor and stores changes', () async {
    final dir = await Directory.systemTemp.createTemp('stride_sync_');
    addTearDown(() => dir.deleteSync(recursive: true));
    final dbPath = '${dir.path}/sync.db';
    final session = await seedSession();
    final requests = <Uri>[];
    final repository = repositoryFor(session.storage, requests, (
      request,
    ) async {
      expect(request.headers['Authorization'], 'Bearer access-1');
      if (!request.url.queryParameters.containsKey('cursor')) {
        return http.Response(
          jsonEncode({
            'changes': [
              {
                'type': 'activity',
                'id': 'a1',
                'changed_at': '2026-12-24T10:00:00Z',
                'record': {'id': 'a1', 'name': 'Run'},
              },
            ],
            'next_cursor': 'page-2',
            'has_more': true,
          }),
          200,
        );
      }
      expect(request.url.queryParameters['cursor'], 'page-2');
      return http.Response(
        jsonEncode({
          'changes': [
            {
              'type': 'gear',
              'id': 'g1',
              'changed_at': '2026-12-24T10:05:00Z',
              'record': {'id': 'g1', 'name': 'Shoes'},
            },
          ],
          'next_cursor': 'page-3',
          'has_more': false,
        }),
        200,
      );
    }, databasePath: dbPath);

    await repository.syncNow();

    expect(requests, hasLength(2));
    expect(requests.first.path, '/api/v1/sync');
    expect(requests.first.queryParameters['num_records'], '200');
    expect(await repository.readCursor(profileId: session.profileId), 'page-3');
    expect(
      await repository.listRecords(profileId: session.profileId),
      hasLength(2),
    );

    // The next sync starts from the stored cursor and applies deletions.
    requests.clear();
    final second = repositoryFor(session.storage, requests, (request) async {
      expect(request.url.queryParameters['cursor'], 'page-3');
      return http.Response(
        jsonEncode({
          'changes': [
            {
              'type': 'activity',
              'id': 'a1',
              'changed_at': '2026-12-24T11:00:00Z',
              'record': null,
            },
          ],
          'next_cursor': 'page-4',
          'has_more': false,
        }),
        200,
      );
    }, databasePath: dbPath);
    await second.syncNow();
    expect(requests.single.path, '/api/v1/sync');
    expect(await second.readCursor(profileId: session.profileId), 'page-4');
  });

  test('discards the copy and restarts on sync-expired', () async {
    final dir = await Directory.systemTemp.createTemp('stride_sync_');
    addTearDown(() => dir.deleteSync(recursive: true));
    final dbPath = '${dir.path}/sync.db';
    final session = await seedSession();
    final store = SqfliteSyncStore(
      databaseFactory: databaseFactoryFfi,
      databasePath: dbPath,
    );
    await store.applyPage(
      profileId: session.profileId,
      changes: const [],
      nextCursor: 'old-cursor',
      updatedAt: DateTime.utc(2026, 12, 1),
    );
    final requests = <Uri>[];
    var calls = 0;
    final sessionStore = AuthSessionStore(storage: session.storage);
    final apiClient = ApiClient(
      storage: session.storage,
      sessionStore: sessionStore,
      authService: AuthService(
        storage: session.storage,
        sessionStore: sessionStore,
      ),
      baseClient: BaseHttpClient(
        httpClient: MockClient((request) async {
          requests.add(request.url);
          calls++;
          if (calls == 1) {
            expect(request.url.queryParameters['cursor'], 'old-cursor');
            return http.Response(
              jsonEncode({
                'type': 'urn:stride:error:sync-expired',
                'title': 'Sync cursor expired',
                'status': 410,
              }),
              410,
              headers: {'content-type': 'application/problem+json'},
            );
          }
          expect(request.url.queryParameters.containsKey('cursor'), isFalse);
          return http.Response(
            jsonEncode({
              'changes': <Object?>[],
              'next_cursor': 'fresh-cursor',
              'has_more': false,
            }),
            200,
          );
        }),
      ),
      config: const AppConfig(),
    );
    final repository = SyncRepository(
      service: SyncService(
        apiClient: apiClient,
        endpoints: const ApiEndpoints(),
      ),
      store: store,
      activeConnectionProfile: sessionStore.getConnectionProfile,
    );

    await repository.syncNow();

    expect(requests, hasLength(2));
    expect(
      await repository.readCursor(profileId: session.profileId),
      'fresh-cursor',
    );
  });

  test(
    'deleting local data during a sync keeps the fetched page out',
    () async {
      final dir = await Directory.systemTemp.createTemp('stride_sync_');
      addTearDown(() => dir.deleteSync(recursive: true));
      final dbPath = '${dir.path}/sync.db';
      final session = await seedSession();
      final store = SqfliteSyncStore(
        databaseFactory: databaseFactoryFfi,
        databasePath: dbPath,
      );
      final requests = <Uri>[];
      final response = Completer<http.Response>();
      final sessionStore = AuthSessionStore(storage: session.storage);
      final apiClient = ApiClient(
        storage: session.storage,
        sessionStore: sessionStore,
        authService: AuthService(
          storage: session.storage,
          sessionStore: sessionStore,
        ),
        baseClient: BaseHttpClient(
          httpClient: MockClient((request) {
            requests.add(request.url);
            return response.future;
          }),
        ),
        config: const AppConfig(),
      );
      final repository = SyncRepository(
        service: SyncService(
          apiClient: apiClient,
          endpoints: const ApiEndpoints(),
        ),
        store: store,
        activeConnectionProfile: sessionStore.getConnectionProfile,
      );

      final sync = repository.syncNow();
      while (requests.isEmpty) {
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
      await repository.clearAll();
      response.complete(
        http.Response(
          jsonEncode({
            'changes': [
              {
                'type': 'activity',
                'id': 'a1',
                'changed_at': '2026-12-24T10:00:00Z',
                'record': {'id': 'a1', 'name': 'Run'},
              },
            ],
            'next_cursor': 'page-1',
            'has_more': false,
          }),
          200,
        ),
      );
      await sync;

      expect(
        await repository.readCursor(profileId: session.profileId),
        isNull,
      );
      expect(
        await repository.listRecords(profileId: session.profileId),
        isEmpty,
      );
    },
  );

  test(
    'a sync started after deleting local data starts a fresh walk',
    () async {
      final dir = await Directory.systemTemp.createTemp('stride_sync_');
      addTearDown(() => dir.deleteSync(recursive: true));
      final dbPath = '${dir.path}/sync.db';
      final session = await seedSession();
      final store = SqfliteSyncStore(
        databaseFactory: databaseFactoryFfi,
        databasePath: dbPath,
      );
      final requests = <Uri>[];
      final firstResponse = Completer<http.Response>();
      final secondResponse = Completer<http.Response>();
      final secondStarted = Completer<void>();
      var calls = 0;
      addTearDown(() {
        if (!firstResponse.isCompleted) {
          firstResponse.complete(http.Response('{}', 500));
        }
        if (!secondResponse.isCompleted) {
          secondResponse.complete(http.Response('{}', 500));
        }
      });
      final sessionStore = AuthSessionStore(storage: session.storage);
      final apiClient = ApiClient(
        storage: session.storage,
        sessionStore: sessionStore,
        authService: AuthService(
          storage: session.storage,
          sessionStore: sessionStore,
        ),
        baseClient: BaseHttpClient(
          httpClient: MockClient((request) {
            requests.add(request.url);
            calls++;
            if (calls == 1) {
              return firstResponse.future;
            }
            if (calls == 2) {
              secondStarted.complete();
              return secondResponse.future;
            }
            return Future.value(http.Response('{}', 500));
          }),
        ),
        config: const AppConfig(),
      );
      final repository = SyncRepository(
        service: SyncService(
          apiClient: apiClient,
          endpoints: const ApiEndpoints(),
        ),
        store: store,
        activeConnectionProfile: sessionStore.getConnectionProfile,
      );

      final first = repository.syncNow();
      while (requests.isEmpty) {
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
      await repository.clearAll();
      final second = repository.syncNow();
      final started = await Future.any<bool>([
        secondStarted.future.then((_) => true),
        Future<bool>.delayed(
          const Duration(milliseconds: 200),
          () => false,
        ),
      ]);
      firstResponse.complete(
        http.Response(
          jsonEncode({
            'changes': [
              {
                'type': 'activity',
                'id': 'stale',
                'changed_at': '2026-12-24T10:00:00Z',
                'record': {'id': 'stale', 'name': 'Stale'},
              },
            ],
            'next_cursor': 'stale-cursor',
            'has_more': false,
          }),
          200,
        ),
      );
      await first;
      expect(started, isTrue);
      expect(requests, hasLength(2));

      // The stale walk settling must not drop the fresh walk from in-flight.
      final third = repository.syncNow();
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(requests, hasLength(2));
      secondResponse.complete(
        http.Response(
          jsonEncode({
            'changes': [
              {
                'type': 'activity',
                'id': 'a1',
                'changed_at': '2026-12-24T11:00:00Z',
                'record': {'id': 'a1', 'name': 'Run'},
              },
            ],
            'next_cursor': 'fresh-cursor',
            'has_more': false,
          }),
          200,
        ),
      );
      await Future.wait([second, third]);

      expect(
        await repository.readCursor(profileId: session.profileId),
        'fresh-cursor',
      );
      final records = await repository.listRecords(
        profileId: session.profileId,
      );
      expect(records.map((record) => record.id), ['a1']);
    },
  );

  test('does nothing without an active session', () async {
    final requests = <Uri>[];
    final storage = SecureStorageService();
    final repository = repositoryFor(
      storage,
      requests,
      (_) async => fail('no request expected'),
      databasePath: inMemoryDatabasePath,
    );
    await repository.syncNow();
    expect(requests, isEmpty);
  });
}
