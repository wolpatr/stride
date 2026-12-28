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
  int _generation = 0;
  Future<bool>? _inFlight;
  int _inFlightGeneration = -1;

  /// Whether session reads and the normal app are blocked for this process
  /// until the pending wipe completes.
  bool get isWipePending => _wipePending;

  /// Wipes secure storage on a fresh iOS install or while a previous wipe is
  /// pending, then records the install. Returns whether a wipe ran.
  ///
  /// Concurrent calls share one attempt. A timed-out or failed attempt is
  /// invalidated by [blockSessionUntilWiped], so the next call starts a new
  /// attempt that the stale one cannot undo.
  Future<bool> run() {
    final inFlight = _inFlight;
    if (inFlight != null && _inFlightGeneration == _generation) {
      return inFlight;
    }
    final generation = ++_generation;
    late final Future<bool> attempt;
    attempt = _run(generation).whenComplete(() {
      if (identical(_inFlight, attempt)) {
        _inFlight = null;
      }
    });
    _inFlight = attempt;
    _inFlightGeneration = generation;
    return attempt;
  }

  Future<bool> _run(int generation) async {
    if ((_platform ?? defaultTargetPlatform) != TargetPlatform.iOS) {
      return false;
    }
    bool isCurrent() => generation == _generation;
    final pending = await _preferences.isFreshInstallWipePending();
    if (!isCurrent()) {
      return false;
    }
    final fresh = pending || await _preferences.isFreshInstall();
    if (!isCurrent()) {
      return false;
    }
    if (!fresh) {
      await _preferences.markInstalled();
      if (!isCurrent()) {
        return false;
      }
      _setWipePending(false);
      return false;
    }
    _setWipePending(true);
    if (!pending) {
      await _preferences.markFreshInstallWipePending();
      if (!isCurrent()) {
        return false;
      }
    }
    await _secureStorage.resetAll();
    if (!isCurrent()) {
      return false;
    }
    await _preferences.markInstalled();
    if (!isCurrent()) {
      return false;
    }
    await _preferences.clearFreshInstallWipePending();
    if (!isCurrent()) {
      return false;
    }
    _setWipePending(false);
    return true;
  }

  /// Keeps the session blocked for this process when a wipe attempt failed or
  /// timed out, until a new [run] completes successfully. Any attempt still in
  /// flight is invalidated so it can no longer wipe storage or unblock reads.
  void blockSessionUntilWiped() {
    if ((_platform ?? defaultTargetPlatform) != TargetPlatform.iOS) {
      return;
    }
    _generation++;
    _setWipePending(true);
  }

  void _setWipePending(bool pending) {
    _wipePending = pending;
    _secureStorage.setFreshInstallWipePending(pending);
  }
}
