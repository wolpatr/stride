import 'package:stride/core/models/app_exception.dart';
import 'package:stride/features/health/models/health_workout_save.dart';
import 'package:stride/features/health/services/health_workout_save_adapter.dart';

/// Records what is asked of it; failures are set by the test.
class FakeHealthWorkoutSaveAdapter implements HealthWorkoutSaveAdapter {
  bool healthHasHeartRate = false;
  bool heartRateReadFails = false;
  AppException? saveError;
  Future<void> Function()? onSave;
  int attempts = 0;
  (DateTime, DateTime)? heartRateRange;
  final List<HealthWorkoutSave> saved = [];

  @override
  bool get isSupported => true;

  @override
  Future<bool> hasHeartRate({
    required DateTime start,
    required DateTime end,
  }) async {
    heartRateRange = (start, end);
    if (heartRateReadFails) throw StateError('no read access');
    return healthHasHeartRate;
  }

  @override
  Future<void> save(HealthWorkoutSave workout) async {
    attempts++;
    final beforeSave = onSave;
    if (beforeSave != null) await beforeSave();
    final error = saveError;
    if (error != null) throw error;
    saved.add(workout);
  }
}
