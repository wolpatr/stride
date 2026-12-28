import 'package:flutter_test/flutter_test.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/models/split_interval.dart';
import 'package:stride/features/activity/models/split_settings.dart';

void main() {
  group('SplitSettings', () {
    test('intervalFor gives the default until one is stored', () {
      const settings = SplitSettings();

      expect(settings.intervalFor(ActivityType.run).distanceMeters, 1000);
      expect(settings.intervalFor(ActivityType.ride).distanceMeters, 5000);
      expect(
        settings
            .intervalFor(
              ActivityType.run,
              measurementSystem: MeasurementSystem.imperial,
            )
            .distanceMeters,
        UnitConversions.metersPerMile,
      );
    });

    test('withInterval only replaces the targeted activity type', () {
      final settings = const SplitSettings().withInterval(
        ActivityType.run,
        const SplitInterval(distanceMeters: 5000),
      );

      expect(settings.intervalFor(ActivityType.run).distanceMeters, 5000);
      expect(settings.intervalFor(ActivityType.ride).distanceMeters, 5000);
      expect(settings.intervalFor(ActivityType.walk).distanceMeters, 1000);
    });

    test('storedIntervalFor never substitutes a default', () {
      final settings = const SplitSettings().withInterval(
        ActivityType.run,
        const SplitInterval(distanceMeters: 5000),
      );

      expect(
        settings.storedIntervalFor(ActivityType.run)?.distanceMeters,
        5000,
      );
      expect(settings.storedIntervalFor(ActivityType.ride), isNull);
    });

    test('toJsonString/fromJsonString round-trips settings', () {
      final settings = const SplitSettings().withInterval(
        ActivityType.hike,
        const SplitInterval(unit: SplitIntervalUnit.time, timeSeconds: 900),
      );

      final decoded = SplitSettings.fromJsonString(settings.toJsonString());

      expect(decoded.intervalFor(ActivityType.hike).timeSeconds, 900);
      expect(
        decoded.intervalFor(ActivityType.hike).unit,
        SplitIntervalUnit.time,
      );
    });

    test('fromJsonString falls back to defaults for bad input', () {
      for (final source in [null, '', '{not json', '"a string"', '{}']) {
        expect(
          SplitSettings.fromJsonString(source)
              .storedIntervalFor(ActivityType.run),
          isNull,
          reason: '$source',
        );
      }
    });
  });
}
