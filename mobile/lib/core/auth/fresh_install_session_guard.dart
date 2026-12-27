import 'package:flutter/foundation.dart';
import 'package:stride/core/auth/secure_storage_service.dart';
import 'package:stride/core/services/app_preferences_store.dart';

/// Signs a reinstalled iOS app out.
///
/// iOS keeps keychain items when an app is uninstalled, so a reinstall would
/// otherwise start signed in with the previous account. Preferences are
/// removed on uninstall, which is what tells the two cases apart (see
/// [AppPreferencesStore.isFreshInstall]): an upgrade keeps its preferences and
/// is never signed out.
///
/// Run it before anything reads the session. Other platforms do nothing: the
/// Android keystore data goes with the app.
class FreshInstallSessionGuard {
  FreshInstallSessionGuard({
    required AppPreferencesStore preferences,
    required SecureStorageService secureStorage,
    TargetPlatform? platform,
  }) : _preferences = preferences,
       _secureStorage = secureStorage,
       _platform = platform;

  final AppPreferencesStore _preferences;
  final SecureStorageService _secureStorage;
  final TargetPlatform? _platform;

  bool _wipePending = false;
  Future<bool>? _inFlight;

  /// Whether session reads and the normal app are blocked for this process
  /// until the pending wipe completes.
  bool get isWipePending => _wipePending;

  /// Wipes secure storage on a fresh iOS install or while a previous wipe is
  /// pending, then records the install. Returns whether a wipe ran.
  ///
  /// Concurrent calls share one attempt, so a stalled earlier wipe cannot run
  /// again after a retry completes and wipe a newly stored session.
  Future<bool> run() {
    return _inFlight ??= _run().whenComplete(() {
      _inFlight = null;
    });
  }

  Future<bool> _run() async {
    if ((_platform ?? defaultTargetPlatform) != TargetPlatform.iOS) {
      return false;
    }
    final pending = await _preferences.isFreshInstallWipePending();
    final fresh = pending || await _preferences.isFreshInstall();
    if (!fresh) {
      await _preferences.markInstalled();
      _setWipePending(false);
      return false;
    }
    _setWipePending(true);
    if (!pending) {
      await _preferences.markFreshInstallWipePending();
    }
    await _secureStorage.resetAll();
    await _preferences.markInstalled();
    await _preferences.clearFreshInstallWipePending();
    _setWipePending(false);
    return true;
  }

  /// Keeps the session blocked for this process when a wipe attempt failed or
  /// timed out, until [run] completes successfully.
  void blockSessionUntilWiped() {
    if ((_platform ?? defaultTargetPlatform) != TargetPlatform.iOS) {
      return;
    }
    _setWipePending(true);
  }

  void _setWipePending(bool pending) {
    _wipePending = pending;
    _secureStorage.setFreshInstallWipePending(pending);
  }
}
