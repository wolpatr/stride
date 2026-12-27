import 'package:stride/core/location/location_settings.dart';
import 'package:stride/core/location/location_types.dart';
import 'package:stride/core/services/platform/location_platform_adapter.dart';

class LocationService {
  LocationService({LocationPlatformAdapter? platformAdapter})
    : _platformAdapter =
          platformAdapter ?? const GeolocatorLocationPlatformAdapter();

  final LocationPlatformAdapter _platformAdapter;

  /// Check if location services are enabled
  Future<bool> isLocationServiceEnabled() async {
    return _platformAdapter.isLocationServiceEnabled();
  }

  /// Check location permission status
  Future<LocationAccess> checkPermission() async {
    return _platformAdapter.checkPermission();
  }

  /// Request location permission
  Future<LocationAccess> requestPermission() async {
    return _platformAdapter.requestPermission();
  }

  /// Whether granted location access is precise or approximate.
  Future<LocationPrecision> getLocationAccuracy() {
    return _platformAdapter.getLocationAccuracy();
  }

  /// Asks the user to allow precise location; returns the resulting precision.
  Future<LocationPrecision> requestPreciseAccuracy() {
    return _platformAdapter.requestPreciseAccuracy();
  }

  /// Get current position
  /// Returns null if permission is denied or location service is disabled.
  /// Pass [promptForPermission] false to check access without prompting again.
  Future<LocationFix?> getCurrentPosition({
    bool promptForPermission = true,
  }) async {
    // Every platform call can throw (e.g. a PlatformException from the
    // permission or service channels), so the whole flow is guarded.
    try {
      if (!await isLocationServiceEnabled()) {
        return null;
      }

      var permission = await checkPermission();
      if (permission == LocationAccess.denied && promptForPermission) {
        permission = await requestPermission();
      }
      if (permission == LocationAccess.denied ||
          permission == LocationAccess.deniedForever) {
        return null;
      }

      return await _platformAdapter.getCurrentPosition();
    } catch (_) {
      return null;
    }
  }

  /// Positions for the map while it is in the foreground.
  Stream<LocationFix> getPositionStream() {
    return _platformAdapter.getPositionStream(
      distanceFilterMeters: LocationDistanceFilters.mapMeters,
    );
  }

  /// Opens the system page for device-wide location services.
  Future<bool> openLocationSettings() async {
    return _platformAdapter.openLocationSettings();
  }

  /// Open app settings (useful when permission is permanently denied)
  Future<bool> openAppSettings() async {
    return _platformAdapter.openAppSettings();
  }
}
