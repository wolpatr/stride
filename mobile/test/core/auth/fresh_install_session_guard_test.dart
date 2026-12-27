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
