import 'dart:math' as math;

import 'package:latlong2/latlong.dart';
import 'package:stride/core/utils/gpx_document_builder.dart';
import 'package:stride/features/activity/models/recording_lap.dart';
import 'package:stride/features/activity/services/geo_distance.dart';

/// The server's default bound for an activity's stream samples. The mobile map
/// asks for this many points instead of the endpoint's full 10,000-point
/// default: enough for a smooth route, replay and chart at phone sizes without
/// pulling a long activity's full resolution.
const int activityStreamMaxPoints = 2000;

/// An activity's samples on one timeline, one channel aligned with
/// [offsetsMs].
///
/// A channel is `null` when the activity has none or the server masked it for
/// the viewer; an element is `null` where a sample has no value. This mirrors
/// the `ActivitySamplesRead` API contract.
class ActivityStreams {
  const ActivityStreams({
    required this.offsetsMs,
    this.latitude,
    this.longitude,
    this.elevation,
    this.heartRate,
    this.power,
    this.cadence,
    this.speed,
    this.pace,
    this.temperature,
    this.distance,
    this.sourceBreaks,
  });

  /// Each sample's time in milliseconds from the activity start.
  final List<int> offsetsMs;
  final List<double?>? latitude;
  final List<double?>? longitude;
  final List<double?>? elevation;
  final List<double?>? heartRate;
  final List<double?>? power;
  final List<double?>? cadence;
  final List<double?>? speed;
  final List<double?>? pace;
  final List<double?>? temperature;
  final List<double?>? distance;

  /// Indices in the downsampled timeline where a recording segment (a pause
  /// boundary in a local GPX) starts, when known.
  final List<int>? sourceBreaks;

  static const ActivityStreams empty = ActivityStreams(offsetsMs: []);

  bool get isEmpty => offsetsMs.isEmpty;

  int get length => offsetsMs.length;

  /// Parses the `ActivitySamplesRead` wire shape (snake_case channels).
  factory ActivityStreams.fromApiJson(Map<String, dynamic> json) {
    final rawOffsets = json['offsets_ms'];
    final offsets = <int>[];
    if (rawOffsets is List) {
      for (final value in rawOffsets) {
        if (value is num && value.isFinite) {
          offsets.add(value.round());
        }
      }
    }
    final count = offsets.length;
    return ActivityStreams(
      offsetsMs: offsets,
      latitude: _doubleChannel(json['latitude'], count),
      longitude: _doubleChannel(json['longitude'], count),
      elevation: _doubleChannel(json['elevation'], count),
      heartRate: _doubleChannel(json['heart_rate'], count),
      power: _doubleChannel(json['power'], count),
      cadence: _doubleChannel(json['cadence'], count),
      speed: _doubleChannel(json['speed'], count),
      pace: _doubleChannel(json['pace'], count),
      temperature: _doubleChannel(json['temperature'], count),
      distance: _doubleChannel(json['distance'], count),
    );
  }

  /// Builds bounded streams from the timed track segments of a local GPX file.
  ///
  /// Distance, speed and pace are derived from consecutive GPS fixes; elevation
  /// and heart rate come from the file when present. Tracks longer than
  /// [maxPoints] are sampled evenly, keeping the first and last fix, so a long
  /// recording never loads every point into the map and replay.
  factory ActivityStreams.fromGpxTrack(
    List<List<GpxTrackPoint>> segments, {
    int maxPoints = activityStreamMaxPoints,
  }) {
    final samples = <_GpxSample>[];
    for (var segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
      for (final point in segments[segmentIndex]) {
        samples.add(_GpxSample(segment: segmentIndex, point: point));
      }
    }
    if (samples.isEmpty) {
      return empty;
    }

    var firstTime = samples.first.point.time;
    for (final sample in samples) {
      if (sample.point.time.isBefore(firstTime)) {
        firstTime = sample.point.time;
      }
    }
    final offsets = <int>[
      for (final sample in samples)
        math.max(0, sample.point.time.difference(firstTime).inMilliseconds),
    ];
    final fullDistance = List<double?>.filled(samples.length, null);
    final fullSpeed = List<double?>.filled(samples.length, null);
    var runningDistance = 0.0;
    for (var i = 0; i < samples.length; i++) {
      final current = samples[i];
      if (i > 0 && samples[i - 1].segment == current.segment) {
        final previous = samples[i - 1];
        final step = greatCircleMeters(
          LatLng(previous.point.latitude, previous.point.longitude),
          LatLng(current.point.latitude, current.point.longitude),
        );
        runningDistance += step;
        final dt = (offsets[i] - offsets[i - 1]) / 1000.0;
        if (dt > 0 && step.isFinite) {
          final speed = step / dt;
          if (speed.isFinite && speed >= 0) {
            fullSpeed[i] = speed;
            fullSpeed[i - 1] ??= speed;
          }
        }
      }
      fullDistance[i] = runningDistance;
    }

    final selected = _sampleIndices(samples.length, maxPoints);
    final count = selected.length;
    final lat = <double?>[];
    final lng = <double?>[];
    final elevation = <double?>[];
    final heartRate = <double?>[];
    final power = <double?>[];
    final cadence = <double?>[];
    final speed = <double?>[];
    final pace = <double?>[];
    final distance = <double?>[];
    final selectedOffsets = <int>[];
    final breaks = <int>[];
    int? previousSegment;
    for (var selectedIndex = 0; selectedIndex < count; selectedIndex++) {
      final index = selected[selectedIndex];
      final sample = samples[index];
      final point = sample.point;
      selectedOffsets.add(offsets[index]);
      lat.add(point.latitude);
      lng.add(point.longitude);
      elevation.add(point.elevationMeters);
      heartRate.add(point.heartRate?.toDouble());
      power.add(point.powerWatts?.toDouble());
      cadence.add(point.cadence?.toDouble());
      final sampleSpeed = fullSpeed[index];
      speed.add(sampleSpeed);
      pace.add(sampleSpeed != null && sampleSpeed > 0 ? 1 / sampleSpeed : null);
      distance.add(fullDistance[index]);
      if (previousSegment != sample.segment) {
        breaks.add(selectedIndex);
        previousSegment = sample.segment;
      }
    }

    return ActivityStreams(
      offsetsMs: selectedOffsets,
      latitude: lat,
      longitude: lng,
      elevation: elevation,
      heartRate: heartRate,
      power: power,
      cadence: cadence,
      speed: speed,
      pace: pace,
      distance: distance,
      sourceBreaks: breaks,
    );
  }

  /// Builds streams from a coordinate-only route (a GPX without timed points
  /// or a test route), spreading points evenly over [durationMs].
  factory ActivityStreams.syntheticFromSegments(
    List<List<LatLng>> segments, {
    required int durationMs,
    int maxPoints = activityStreamMaxPoints,
  }) {
    final points = <LatLng>[];
    final segmentStarts = <int>{};
    for (final segment in segments) {
      if (segment.isEmpty) {
        continue;
      }
      segmentStarts.add(points.length);
      points.addAll(segment);
    }
    if (points.isEmpty) {
      return empty;
    }
    final flat = _sampleIndices(points.length, maxPoints);
    final selectedPoints = <LatLng>[];
    final lat = <double?>[];
    final lng = <double?>[];
    final offsets = <int>[];
    final distance = <double?>[];
    final speed = <double?>[];
    final pace = <double?>[];
    final breaks = <int>[];
    var runningDistance = 0.0;
    var previousPoint = points[flat.first];
    int? previousOriginal;
    final total = math.max(0, durationMs);
    for (var selectedIndex = 0; selectedIndex < flat.length; selectedIndex++) {
      final originalIndex = flat[selectedIndex];
      final point = points[originalIndex];
      if (selectedIndex > 0 && originalIndex != previousOriginal! + 1) {
        // Skipped points: accumulate their distance too so the route stays
        // continuous.
        for (
          var skipped = previousOriginal + 1;
          skipped <= originalIndex;
          skipped++
        ) {
          runningDistance += greatCircleMeters(previousPoint, points[skipped]);
          previousPoint = points[skipped];
        }
      } else if (selectedIndex > 0) {
        runningDistance += greatCircleMeters(previousPoint, point);
        previousPoint = point;
      }
      final offset = flat.length == 1
          ? 0
          : (total * selectedIndex / (flat.length - 1)).round();
      final previousOffset = offsets.isEmpty ? 0 : offsets.last;
      final dt = (offset - previousOffset) / 1000.0;
      final delta = selectedIndex == 0
          ? 0.0
          : greatCircleMeters(selectedPoints.last, point);
      final sampleSpeed = selectedIndex > 0 && dt > 0 ? delta / dt : null;
      selectedPoints.add(point);
      lat.add(point.latitude);
      lng.add(point.longitude);
      offsets.add(offset);
      distance.add(runningDistance);
      speed.add(sampleSpeed);
      pace.add(sampleSpeed != null && sampleSpeed > 0 ? 1 / sampleSpeed : null);
      if (segmentStarts.contains(originalIndex) &&
          (breaks.isEmpty || breaks.last != selectedIndex)) {
        breaks.add(selectedIndex);
      }
      previousOriginal = originalIndex;
      previousPoint = point;
    }
    if (breaks.isEmpty) {
      breaks.add(0);
    }
    return ActivityStreams(
      offsetsMs: offsets,
      latitude: lat,
      longitude: lng,
      distance: distance,
      speed: speed,
      pace: pace,
      sourceBreaks: breaks,
    );
  }

  static List<int> _sampleIndices(int count, int maxPoints) {
    if (count <= 0) {
      return const [];
    }
    final budget = math.max(2, maxPoints);
    if (count <= budget) {
      return [for (var i = 0; i < count; i++) i];
    }
    final step = (count - 1) / (budget - 1);
    final indices = <int>{};
    for (var i = 0; i < budget; i++) {
      indices.add((i * step).round());
    }
    return indices.toList()..sort();
  }

  static List<double?>? _doubleChannel(Object? value, int length) {
    if (value is! List) {
      return null;
    }
    final result = List<double?>.filled(length, null);
    final limit = math.min(length, value.length);
    for (var i = 0; i < limit; i++) {
      final item = value[i];
      if (item is num && item.isFinite) {
        result[i] = item.toDouble();
      }
    }
    return result;
  }
}

class _GpxSample {
  const _GpxSample({required this.segment, required this.point});

  final int segment;
  final GpxTrackPoint point;
}

/// One lap of an activity as the server returns it, reduced to the fields the
/// map, splits chart and tooltips need.
class ActivityLap {
  const ActivityLap({
    this.id = '',
    this.totalDistance,
    this.totalElapsedTime,
    this.totalTimerTime,
    this.enhancedAvgPace,
    this.enhancedAvgSpeed,
    this.totalAscent,
    this.avgHeartRate,
    this.avgCadence,
    this.totalCycles,
    this.intensity,
  });

  factory ActivityLap.fromApiJson(Map<String, dynamic> json) {
    return ActivityLap(
      id: json['id'] is String ? json['id'] as String : '',
      totalDistance: _doubleOf(json['total_distance']),
      totalElapsedTime: _doubleOf(json['total_elapsed_time']),
      totalTimerTime: _doubleOf(json['total_timer_time']),
      enhancedAvgPace: _doubleOf(json['enhanced_avg_pace']),
      enhancedAvgSpeed: _doubleOf(json['enhanced_avg_speed']),
      totalAscent: _doubleOf(json['total_ascent']),
      avgHeartRate: _intOf(json['avg_heart_rate']),
      avgCadence: _intOf(json['avg_cadence']),
      totalCycles: _intOf(json['total_cycles']),
      intensity: json['intensity'] is String
          ? json['intensity'] as String
          : null,
    );
  }

  /// Converts a locally stored manual lap to the server lap shape.
  factory ActivityLap.fromRecordingLap(RecordingLap lap) {
    final speed = lap.averageSpeedMetersPerSecond;
    return ActivityLap(
      id: 'lap-${lap.number}',
      totalDistance: lap.distanceMeters,
      totalElapsedTime: lap.durationSeconds.toDouble(),
      totalTimerTime: lap.durationSeconds.toDouble(),
      enhancedAvgSpeed: speed,
      enhancedAvgPace: speed != null && speed > 0 ? 1 / speed : null,
    );
  }

  final String id;
  final double? totalDistance;
  final double? totalElapsedTime;
  final double? totalTimerTime;
  final double? enhancedAvgPace;
  final double? enhancedAvgSpeed;
  final double? totalAscent;
  final int? avgHeartRate;
  final int? avgCadence;
  final int? totalCycles;
  final String? intensity;

  static double? _doubleOf(Object? value) =>
      value is num && value.isFinite ? value.toDouble() : null;

  static int? _intOf(Object? value) =>
      value is num && value.isFinite ? value.round() : null;
}

/// Per-field privacy flags that gate the activity map, mirroring the server's
/// `ActivityPrivacy` switches. Owners bypass them.
class ActivityMapPrivacy {
  const ActivityMapPrivacy({
    this.hideMap = false,
    this.hideHr = false,
    this.hideElevation = false,
    this.hideSpeed = false,
    this.hidePace = false,
    this.hideLaps = false,
  });

  factory ActivityMapPrivacy.fromApiJson(Map<String, dynamic>? json) {
    if (json == null) {
      return const ActivityMapPrivacy();
    }
    bool flag(String key) => json[key] == true;
    return ActivityMapPrivacy(
      hideMap: flag('hide_map'),
      hideHr: flag('hide_hr'),
      hideElevation: flag('hide_elevation'),
      hideSpeed: flag('hide_speed'),
      hidePace: flag('hide_pace'),
      hideLaps: flag('hide_laps'),
    );
  }

  static const ActivityMapPrivacy allVisible = ActivityMapPrivacy();

  final bool hideMap;
  final bool hideHr;
  final bool hideElevation;
  final bool hideSpeed;
  final bool hidePace;
  final bool hideLaps;
}
