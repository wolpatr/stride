import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stride/core/auth/fresh_install_session_guard.dart';
import 'package:stride/core/auth/secure_storage_service.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/services/app_preferences_store.dart';

class _FailingDeleteAllStorage extends Fake implements FlutterSecureStorage {
  @override
  Future<void> deleteAll({
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    throw Exception('keychain unavailable');
  }
}

class _MemoryBackend implements AppPreferencesBackend {
  _MemoryBackend([Map<String, String>? initial]) : values = {...?initial};

  final Map<String, String> values;

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}

class _FailPendingWipeOnceBackend extends _MemoryBackend {
  bool _failed = false;

  @override
  Future<void> write(String key, String value) async {
    if (key == 'stride.fresh_install_wipe_pending' && !_failed) {
      _failed = true;
      throw Exception('preferences unavailable');
    }
    await super.write(key, value);
  }
}

class _BlockingFirstPendingReadBackend extends _MemoryBackend {
  final started = Completer<void>();
  final release = Completer<void>();
  bool _blocked = false;

  @override
  Future<String?> read(String key) async {
    if (key == 'stride.fresh_install_wipe_pending' && !_blocked) {
      _blocked = true;
      started.complete();
      await release.future;
    }
    return super.read(key);
  }
}

class _BlockingDeleteAllStorage extends Fake implements FlutterSecureStorage {
  final started = Completer<void>();
  final release = Completer<void>();
  final Map<String, String> values = {'auth_session_v2': 'session'};
  int deleteAllCalls = 0;

  @override
  Future<void> deleteAll({
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    deleteAllCalls++;
    if (!started.isCompleted) {
      started.complete();
    }
    await release.future;
    values.clear();
  }

  @override
  Future<String?> read({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => values[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }

  @override
  Future<void> delete({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    values.remove(key);
  }
}

void main() {
  const migrationKey = 'stride.preferences_json_migration_complete';
  const markerKey = 'stride.install_marker';
  const pendingWipeKey = 'stride.fresh_install_wipe_pending';

  late AppPreferencesStore preferences;
  late _MemoryBackend backend;
  late SecureStorageService secureStorage;

  Future<void> setUpStores(Map<String, String> prefs) async {
    FlutterSecureStorage.setMockInitialValues({'auth_session_v2': 'session'});
    backend = _MemoryBackend(prefs);
    preferences = AppPreferencesStore(backend: backend);
    secureStorage = SecureStorageService(preferences: preferences);
  }

  FreshInstallSessionGuard guard(TargetPlatform platform) {
    return FreshInstallSessionGuard(
      preferences: preferences,
      secureStorage: secureStorage,
      platform: platform,
    );
  }

  test('wipes secure storage on a fresh iOS install and marks it', () async {
    await setUpStores({});

    expect(await guard(TargetPlatform.iOS).run(), isTrue);

    expect(await secureStorage.getAuthSession(), isNull);
    expect(backend.values[markerKey], 'true');
  });

  test('keeps the session of an upgrading iOS install', () async {
    await setUpStores({migrationKey: 'true'});

    expect(await guard(TargetPlatform.iOS).run(), isFalse);

    expect(await secureStorage.getAuthSession(), 'session');
    expect(backend.values[markerKey], 'true');
  });

  test('does not wipe again once the marker exists', () async {
    await setUpStores({});
    await guard(TargetPlatform.iOS).run();
    await secureStorage.setAuthSession('new-session');
    // The first preference access after the wipe records the legacy flag too.
    await preferences.read(key: 'anything');

    expect(await guard(TargetPlatform.iOS).run(), isFalse);

    expect(await secureStorage.getAuthSession(), 'new-session');
  });

  test('does nothing on other platforms', () async {
    await setUpStores({});

    expect(await guard(TargetPlatform.android).run(), isFalse);

    expect(await secureStorage.getAuthSession(), 'session');
    expect(backend.values.containsKey(markerKey), isFalse);
  });

  test(
    'blocks reads in-process when the pending marker cannot be written',
    () async {
      FlutterSecureStorage.setMockInitialValues({
        'auth_session_v2': 'session',
      });
      final flakyBackend = _FailPendingWipeOnceBackend();
      final flakyPreferences = AppPreferencesStore(backend: flakyBackend);
      final storage = SecureStorageService(preferences: flakyPreferences);
      final freshGuard = FreshInstallSessionGuard(
        preferences: flakyPreferences,
        secureStorage: storage,
        platform: TargetPlatform.iOS,
      );

      await expectLater(freshGuard.run(), throwsA(isA<Exception>()));

      expect(flakyBackend.values[pendingWipeKey], isNull);
      expect(freshGuard.isWipePending, isTrue);
      await expectLater(
        storage.getAuthSession(),
        throwsA(
          isA<AppException>().having(
            (e) => e.code,
            'code',
            AppErrorCode.secureStorageReadFailed,
          ),
        ),
      );

      expect(await freshGuard.run(), isTrue);

      expect(freshGuard.isWipePending, isFalse);
      expect(await storage.getAuthSession(), isNull);
    },
  );

  test(
    'blockSessionUntilWiped blocks reads without a persisted marker',
    () async {
      await setUpStores({});
      final freshGuard = guard(TargetPlatform.iOS);

      freshGuard.blockSessionUntilWiped();

      expect(backend.values[pendingWipeKey], isNull);
      await expectLater(
        secureStorage.getAuthSession(),
        throwsA(
          isA<AppException>().having(
            (e) => e.code,
            'code',
            AppErrorCode.secureStorageReadFailed,
          ),
        ),
      );
      await expectLater(
        secureStorage.getAccessToken(),
        throwsA(isA<AppException>()),
      );

      expect(await freshGuard.run(), isTrue);

      expect(await secureStorage.getAuthSession(), isNull);
    },
  );

  test('concurrent runs share one wipe attempt', () async {
    final concurrentBackend = _MemoryBackend();
    final concurrentPreferences = AppPreferencesStore(
      backend: concurrentBackend,
    );
    final blockingStorage = _BlockingDeleteAllStorage();
    final storage = SecureStorageService(
      storage: blockingStorage,
      preferences: concurrentPreferences,
    );
    final freshGuard = FreshInstallSessionGuard(
      preferences: concurrentPreferences,
      secureStorage: storage,
      platform: TargetPlatform.iOS,
    );

    final first = freshGuard.run();
    await blockingStorage.started.future;
    final second = freshGuard.run();
    var secondCompleted = false;
    unawaited(
      second.then((_) {
        secondCompleted = true;
      }),
    );
    await pumpEventQueue();

    expect(secondCompleted, isFalse);
    expect(blockingStorage.deleteAllCalls, 1);

    blockingStorage.release.complete();

    expect(await first, isTrue);
    expect(await second, isTrue);
    expect(blockingStorage.deleteAllCalls, 1);

    await storage.setAuthSession('new-session');
    expect(await storage.getAuthSession(), 'new-session');
  });

  test(
    'a retry after a stalled wipe starts a new attempt and ignores the stale one',
    () async {
      FlutterSecureStorage.setMockInitialValues({'auth_session_v2': 'session'});
      final blockingBackend = _BlockingFirstPendingReadBackend();
      final blockingPreferences = AppPreferencesStore(backend: blockingBackend);
      final storage = SecureStorageService(preferences: blockingPreferences);
      final freshGuard = FreshInstallSessionGuard(
        preferences: blockingPreferences,
        secureStorage: storage,
        platform: TargetPlatform.iOS,
      );

      final stalled = freshGuard.run();
      await blockingBackend.started.future;
      freshGuard.blockSessionUntilWiped();
      final retried = freshGuard.run();
      expect(await retried, isTrue);
      await storage.setAuthSession('new-session');

      blockingBackend.release.complete();
      expect(await stalled, isFalse);

      expect(await storage.getAuthSession(), 'new-session');
      expect(freshGuard.isWipePending, isFalse);
      expect(blockingBackend.values[markerKey], 'true');
      expect(blockingBackend.values[pendingWipeKey], isNull);
    },
  );

  test(
    'keeps a failed wipe pending, blocks reads and retries next launch',
    () async {
      await setUpStores({});
      final failingStorage = SecureStorageService(
        storage: _FailingDeleteAllStorage(),
        preferences: preferences,
      );
      final failingGuard = FreshInstallSessionGuard(
        preferences: preferences,
        secureStorage: failingStorage,
        platform: TargetPlatform.iOS,
      );

      await expectLater(failingGuard.run(), throwsA(isA<AppException>()));

      expect(backend.values[pendingWipeKey], 'true');
      expect(failingGuard.isWipePending, isTrue);
      await preferences.read(key: 'theme');
      expect(backend.values[migrationKey], isNull);

      final freshStorage = SecureStorageService(preferences: preferences);
      await expectLater(
        freshStorage.getAuthSession(),
        throwsA(isA<AppException>()),
      );

      expect(await guard(TargetPlatform.iOS).run(), isTrue);

      expect(backend.values[pendingWipeKey], isNull);
      expect(backend.values[markerKey], 'true');
      expect(await freshStorage.getAuthSession(), isNull);
    },
  );
}
