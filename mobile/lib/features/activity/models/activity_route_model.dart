import 'dart:math' as math;
import 'dart:ui';

import 'package:latlong2/latlong.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/features/activity/services/geo_distance.dart';
import 'package:stride/l10n/app_localizations.dart';

/// Number of perceptual bins in a route metric gradient.
const int routeGradientBinCount = 6;

/// Colour palette for a route metric gradient, ordered from calm to hot.
class RouteGradientPalette {
  const RouteGradientPalette({
    required this.cool,
    required this.brand,
    required this.goal,
    required this.effort,
    required this.hotMid,
    required this.hot,
  });

  /// Default palette from the Stride design tokens.
  static final RouteGradientPalette defaults = RouteGradientPalette(
    cool: AppThemeTokens.info,
    brand: AppThemeTokens.brand,
    goal: AppThemeTokens.goal,
    effort: AppThemeTokens.effort,
    hotMid: Color.lerp(AppThemeTokens.effort, AppThemeTokens.hr, 0.5)!,
    hot: AppThemeTokens.hr,
  );

  final Color cool;
  final Color brand;
  final Color goal;
  final Color effort;
  final Color hotMid;
  final Color hot;

  List<Color> get colors => [cool, brand, goal, effort, hotMid, hot];
}

/// One positioned, timed and metric-tagged route sample.
class RouteSample {
  const RouteSample({
    required this.lat,
    required this.lng,
    required this.offsetMs,
    this.distance,
    this.chartDistance,
    this.elevation,
    this.speed,
    this.pace,
    this.heartRate,
  });

  final double lat;
  final double lng;
  final int offsetMs;
  final double? distance;
  final double? chartDistance;
  final double? elevation;
  final double? speed;
  final double? pace;
  final double? heartRate;

  LatLng get point => LatLng(lat, lng);
}

/// One split (a device lap or a distance-based automatic split).
class RouteSplit {
  const RouteSplit({
    required this.index,
    required this.sampleIndex,
    required this.point,
    required this.distance,
    required this.elapsedSeconds,
    this.pace,
    this.speed,
    this.hr,
  });

  final int index;
  final int sampleIndex;
  final LatLng point;
  final double? distance;
  final double elapsedSeconds;
  final double? pace;
  final double? speed;
  final double? hr;
}

/// The metric a route gradient colours.
enum RouteGradientMetric { pace, speed, hr }

/// One legend bin of a route metric gradient.
class RouteGradientBin {
  const RouteGradientBin({
    required this.min,
    required this.max,
    required this.label,
    required this.color,
  });

  final double min;
  final double max;
  final String label;
  final Color color;
}

/// One contiguous run of a metric gradient in a single bin.
class RouteGradientSegment {
  const RouteGradientSegment({required this.bin, required this.points});

  final int bin;
  final List<LatLng> points;
}

/// A route metric gradient with its bins and coloured runs.
class RouteGradient {
  const RouteGradient({
    required this.metric,
    required this.segments,
    required this.bins,
    required this.unit,
  });

  final RouteGradientMetric metric;
  final List<RouteGradientSegment> segments;
  final List<RouteGradientBin> bins;
  final String unit;
}

/// A direction chevron placed along the route.
class RouteChevron {
  const RouteChevron({required this.point, required this.bearingRadians});

  final LatLng point;

  /// Compass bearing in radians clockwise from north.
  final double bearingRadians;
}

/// The chart's x-axis basis.
enum RouteChartBasis { distance, time }

/// The rich route map model: samples, pause breaks, splits and gradients.
class ActivityRouteModel {
  const ActivityRouteModel({
    required this.samples,
    required this.breaks,
    required this.splits,
    required this.gradients,
  });

  static const ActivityRouteModel empty = ActivityRouteModel(
    samples: [],
    breaks: [],
    splits: [],
    gradients: {},
  );

  final List<RouteSample> samples;
  final List<int> breaks;
  final List<RouteSplit> splits;
  final Map<RouteGradientMetric, RouteGradient> gradients;

  bool get isEmpty => samples.isEmpty;

  bool get hasChartDistance => samples.any(
    (sample) => sample.chartDistance != null && sample.chartDistance! > 0,
  );
}

/// A formatted tooltip row of a route sample or split.
class RouteTooltipRow {
  const RouteTooltipRow({required this.label, required this.value});

  final String label;
  final String value;
}

/// One bar of the splits chart.
class SplitChartBar {
  const SplitChartBar({
    required this.index,
    required this.value,
    required this.formattedValue,
  });

  final int index;
  final double? value;
  final String formattedValue;
}

/// The data behind the splits bar chart.
class SplitChartData {
  const SplitChartData({
    required this.bars,
    required this.usesPace,
    required this.unit,
  });

  final List<SplitChartBar> bars;
  final bool usesPace;
  final String unit;
}

/// Computes the gap threshold (in milliseconds) beyond which a route breaks
/// into a new segment: three times the median sample spacing, at least 10 s.
double gapThresholdMs(Iterable<int> offsetsMs) {
  final offsets = offsetsMs.toList();
  final spacings = <int>[];
  for (var i = 1; i < offsets.length; i++) {
    final gap = offsets[i] - offsets[i - 1];
    if (gap > 0) {
      spacings.add(gap);
    }
  }
  if (spacings.isEmpty) {
    return 10000;
  }
  spacings.sort();
  final middle = spacings.length ~/ 2;
  final upper = spacings[middle];
  final median = spacings.length.isEven
      ? (spacings[middle - 1] + upper) / 2
      : upper;
  return math.max(10000, 3 * median.toDouble());
}

double? _finiteAt(List<double?>? channel, int index) {
  if (channel == null || index < 0 || index >= channel.length) {
    return null;
  }
  final value = channel[index];
  return value != null && value.isFinite ? value : null;
}

double _quantile(List<double> sorted, double fraction) {
  if (sorted.isEmpty) {
    return double.nan;
  }
  final position = (sorted.length - 1) * fraction;
  final lower = position.floor();
  final upper = math.min(lower + 1, sorted.length - 1);
  final weight = position - lower;
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

double _paceThresholdSeconds(MeasurementSystem units) =>
    units == MeasurementSystem.imperial ? 20 * 1.60934 * 60 : 20 * 60;

bool _plausiblePace(
  double secondsPerMeter,
  ActivityType type,
  MeasurementSystem units,
  ActivityStatsFormatter formatter,
) {
  return secondsPerMeter > 0 &&
      formatter.paceToDisplaySeconds(secondsPerMeter) <=
          _paceThresholdSeconds(units);
}

RouteGradient? _buildGradient({
  required RouteGradientMetric metric,
  required List<RouteSample> samples,
  required List<double?> values,
  required List<int> breaks,
  required String Function(double value) format,
  required String unit,
  required RouteGradientPalette palette,
}) {
  final valid = [
    for (final value in values)
      if (value != null && value.isFinite) value,
  ];
  if (valid.length < 2) {
    return null;
  }
  final sorted = [...valid]..sort();
  final min = sorted.first;
  final max = sorted.last;
  final innerEdges = <double>[];
  for (var step = 1; step < routeGradientBinCount; step++) {
    final edge = _quantile(sorted, step / routeGradientBinCount);
    final previous = innerEdges.isEmpty ? min : innerEdges.last;
    if (edge > previous && edge < max) {
      innerEdges.add(edge);
    }
  }
  final binCount = innerEdges.length + 1;
  final edges = [min, ...innerEdges, max];
  final colors = palette.colors;

  Color colorFor(int bin) {
    if (binCount == 1) {
      return colors[colors.length ~/ 2];
    }
    final paletteBin = metric == RouteGradientMetric.pace
        ? binCount - 1 - bin
        : bin;
    final paletteIndex = (paletteBin * (colors.length - 1) / (binCount - 1))
        .round();
    return colors[paletteIndex.clamp(0, colors.length - 1)];
  }

  final bins = [
    for (var bin = 0; bin < binCount; bin++)
      RouteGradientBin(
        min: edges[bin],
        max: edges[bin + 1],
        label: '${format(edges[bin])}–${format(edges[bin + 1])}',
        color: colorFor(bin),
      ),
  ];

  int binOf(double value) {
    var bin = 0;
    while (bin < innerEdges.length && value > innerEdges[bin]) {
      bin += 1;
    }
    return bin;
  }

  final segments = <RouteGradientSegment>[];
  final starts = breaks.isNotEmpty ? breaks : const [0];
  for (var index = 0; index < starts.length; index++) {
    final start = starts[index];
    final end = index + 1 < starts.length ? starts[index + 1] : samples.length;
    List<LatLng>? currentPoints;
    int? currentBin;
    void flush() {
      final points = currentPoints;
      final bin = currentBin;
      if (points != null && bin != null && points.length >= 2) {
        segments.add(RouteGradientSegment(bin: bin, points: points));
      }
    }

    for (var i = start; i < end && i < samples.length; i++) {
      final sample = samples[i];
      final value = values[i];
      if (value == null || !value.isFinite) {
        flush();
        currentPoints = null;
        currentBin = null;
        continue;
      }
      final bin = binOf(value);
      if (currentPoints == null || currentBin != bin) {
        final previous = currentPoints;
        flush();
        final startPoints = <LatLng>[];
        if (previous != null && previous.isNotEmpty) {
          startPoints.add(previous.last);
        }
        currentPoints = startPoints;
        currentBin = bin;
      }
      currentPoints.add(LatLng(sample.lat, sample.lng));
    }
    flush();
  }
  if (segments.isEmpty) {
    return null;
  }
  return RouteGradient(
    metric: metric,
    segments: segments,
    bins: bins,
    unit: unit,
  );
}

typedef _LocatedRoute = ({int sampleIndex, LatLng point, double offsetMs});

_LocatedRoute? _locateAtDistance(List<RouteSample> samples, double target) {
  if (samples.isEmpty) {
    return null;
  }
  final first = samples.first;
  if (target <= 0) {
    return (
      sampleIndex: 0,
      point: LatLng(first.lat, first.lng),
      offsetMs: first.offsetMs.toDouble(),
    );
  }
  for (var i = 0; i < samples.length; i++) {
    final sample = samples[i];
    final sampleDistance = sample.distance;
    if (sampleDistance != null && sampleDistance >= target) {
      final previous = i > 0 ? samples[i - 1] : null;
      if (previous == null ||
          previous.distance == null ||
          sampleDistance <= previous.distance!) {
        return (
          sampleIndex: i,
          point: LatLng(sample.lat, sample.lng),
          offsetMs: sample.offsetMs.toDouble(),
        );
      }
      final ratio =
          (target - previous.distance!) / (sampleDistance - previous.distance!);
      return (
        sampleIndex: i,
        point: LatLng(
          previous.lat + (sample.lat - previous.lat) * ratio,
          previous.lng + (sample.lng - previous.lng) * ratio,
        ),
        offsetMs:
            previous.offsetMs + (sample.offsetMs - previous.offsetMs) * ratio,
      );
    }
  }
  final last = samples.last;
  return (
    sampleIndex: samples.length - 1,
    point: LatLng(last.lat, last.lng),
    offsetMs: last.offsetMs.toDouble(),
  );
}

_LocatedRoute? _locateAtOffset(List<RouteSample> samples, double targetMs) {
  if (samples.isEmpty) {
    return null;
  }
  final first = samples.first;
  if (targetMs <= first.offsetMs) {
    return (
      sampleIndex: 0,
      point: LatLng(first.lat, first.lng),
      offsetMs: first.offsetMs.toDouble(),
    );
  }
  for (var i = 0; i < samples.length; i++) {
    final sample = samples[i];
    if (sample.offsetMs >= targetMs) {
      final previous = i > 0 ? samples[i - 1] : null;
      if (previous == null || sample.offsetMs <= previous.offsetMs) {
        return (
          sampleIndex: i,
          point: LatLng(sample.lat, sample.lng),
          offsetMs: sample.offsetMs.toDouble(),
        );
      }
      final ratio =
          (targetMs - previous.offsetMs) /
          (sample.offsetMs - previous.offsetMs);
      return (
        sampleIndex: i,
        point: LatLng(
          previous.lat + (sample.lat - previous.lat) * ratio,
          previous.lng + (sample.lng - previous.lng) * ratio,
        ),
        offsetMs:
            previous.offsetMs + (sample.offsetMs - previous.offsetMs) * ratio,
      );
    }
  }
  final last = samples.last;
  return (
    sampleIndex: samples.length - 1,
    point: LatLng(last.lat, last.lng),
    offsetMs: last.offsetMs.toDouble(),
  );
}

double? _averageHr(List<RouteSample> samples, int from, int to) {
  var sum = 0.0;
  var count = 0;
  final start = math.max(0, from);
  final end = math.min(samples.length - 1, to);
  for (var i = start; i <= end; i++) {
    final hr = samples[i].heartRate;
    if (hr != null && hr.isFinite) {
      sum += hr;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

int? _lapNumberFromId(String id) {
  if (!id.startsWith('lap-')) {
    return null;
  }
  final number = int.tryParse(id.substring(4));
  return number != null && number > 0 ? number : null;
}

List<RouteSplit> _splitsFromLaps(
  List<RouteSample> samples,
  List<ActivityLap> laps,
  ({bool pace, bool speed, bool hr, bool distance}) flags,
) {
  final splits = <RouteSplit>[];
  final hasDistance = samples.any((sample) => sample.distance != null);
  var cumulativeDistance = 0.0;
  var cumulativeElapsed = 0.0;
  var previousOffsetMs = samples.isEmpty
      ? 0.0
      : samples.first.offsetMs.toDouble();
  for (final lap in laps) {
    final lapDistance = lap.totalDistance ?? 0;
    final lapElapsed = lap.totalElapsedTime ?? lap.totalTimerTime ?? 0;
    if (lapDistance > 0) {
      cumulativeDistance += lapDistance;
    }
    if (lapElapsed > 0) {
      cumulativeElapsed += lapElapsed;
    }
    if (lapDistance <= 0 || lapElapsed <= 0) {
      if (lapDistance > 0) {
        final baseline = hasDistance
            ? _locateAtDistance(samples, cumulativeDistance)
            : _locateAtOffset(samples, cumulativeElapsed * 1000);
        if (baseline != null) {
          previousOffsetMs = baseline.offsetMs;
        }
      } else if (lapElapsed > 0) {
        final baseline = _locateAtOffset(samples, cumulativeElapsed * 1000);
        if (baseline != null) {
          previousOffsetMs = baseline.offsetMs;
        }
      }
      continue;
    }
    final located = hasDistance
        ? _locateAtDistance(samples, cumulativeDistance)
        : _locateAtOffset(samples, cumulativeElapsed * 1000);
    if (located == null) {
      continue;
    }
    final isRest = lap.intensity == 'rest';
    final rawPace = isRest
        ? null
        : (lap.enhancedAvgPace ??
              (lap.enhancedAvgSpeed != null && lap.enhancedAvgSpeed! > 0
                  ? 1 / lap.enhancedAvgSpeed!
                  : null));
    final rawSpeed = isRest
        ? null
        : (lap.enhancedAvgSpeed ??
              (lap.enhancedAvgPace != null && lap.enhancedAvgPace! > 0
                  ? 1 / lap.enhancedAvgPace!
                  : null));
    final computedSpeed = !isRest && located.offsetMs > previousOffsetMs
        ? lapDistance / ((located.offsetMs - previousOffsetMs) / 1000)
        : null;
    final computedPace = computedSpeed != null && computedSpeed > 0
        ? 1 / computedSpeed
        : null;
    final resolvedPace = rawPace ?? computedPace;
    final resolvedSpeed = rawSpeed ?? computedSpeed;
    previousOffsetMs = located.offsetMs;
    splits.add(
      RouteSplit(
        index: _lapNumberFromId(lap.id) ?? (splits.length + 1),
        sampleIndex: located.sampleIndex,
        point: located.point,
        distance: flags.distance ? cumulativeDistance : null,
        elapsedSeconds: located.offsetMs / 1000,
        pace: flags.pace && resolvedPace != null && resolvedPace > 0
            ? resolvedPace
            : null,
        speed: flags.speed && resolvedSpeed != null && resolvedSpeed > 0
            ? resolvedSpeed
            : null,
        hr: flags.hr ? lap.avgHeartRate?.toDouble() : null,
      ),
    );
  }
  return splits;
}

List<RouteSplit> _automaticSplits(
  List<RouteSample> samples,
  MeasurementSystem units,
  ({bool pace, bool speed, bool hr, bool distance}) flags,
) {
  final distances = [
    for (final sample in samples)
      if (sample.distance != null) sample.distance!,
  ];
  if (distances.length < 2) {
    return const [];
  }
  final maxDistance = distances.reduce(math.max);
  final step = units == MeasurementSystem.imperial ? 1609.344 : 1000.0;
  const tolerance = 1e-6;
  final splits = <RouteSplit>[];
  var previousDistance = 0.0;
  var previousOffsetMs = samples.isEmpty
      ? 0.0
      : samples.first.offsetMs.toDouble();
  var previousIndex = 0;
  for (var target = step; target <= maxDistance + tolerance; target += step) {
    final located = _locateAtDistance(samples, target);
    if (located == null) {
      continue;
    }
    final deltaDistance = target - previousDistance;
    final deltaSeconds = (located.offsetMs - previousOffsetMs) / 1000;
    final speed = deltaSeconds > 0 && deltaDistance > 0
        ? deltaDistance / deltaSeconds
        : null;
    final pace = deltaSeconds > 0 && deltaDistance > 0
        ? deltaSeconds / deltaDistance
        : null;
    splits.add(
      RouteSplit(
        index: splits.length + 1,
        sampleIndex: located.sampleIndex,
        point: located.point,
        distance: flags.distance ? target : null,
        elapsedSeconds: located.offsetMs / 1000,
        pace: flags.pace ? pace : null,
        speed: flags.speed ? speed : null,
        hr: flags.hr
            ? _averageHr(samples, previousIndex, located.sampleIndex)
            : null,
      ),
    );
    previousDistance = target;
    previousOffsetMs = located.offsetMs;
    previousIndex = located.sampleIndex;
  }
  return splits;
}

/// Builds the rich route map model from streams, laps and privacy flags.
///
/// Mirrors the web route model: positions and metrics align on one timeline,
/// pause/time gaps break segments, laps supply splits when present (otherwise
/// automatic 1 km / 1 mi splits), and privacy-hidden channels are nulled out
/// rather than merely hidden by the UI.
ActivityRouteModel buildActivityRouteModel({
  required ActivityStreams? streams,
  required ActivityType activityType,
  required List<ActivityLap>? laps,
  required MeasurementSystem units,
  required ActivityMapPrivacy privacy,
  required bool isOwner,
  required ActivityStatsFormatter formatter,
  required String locale,
  RouteGradientPalette? palette,
}) {
  const empty = ActivityRouteModel.empty;
  if (streams == null ||
      streams.isEmpty ||
      streams.latitude == null ||
      streams.longitude == null) {
    return empty;
  }
  bool canView(bool hidden) => isOwner || !hidden;
  if (!canView(privacy.hideMap)) {
    return empty;
  }
  final showElevation = canView(privacy.hideElevation);
  final showHr = canView(privacy.hideHr);
  final showPaceAndSpeed =
      canView(privacy.hideSpeed) && canView(privacy.hidePace);
  final showSpeed = showPaceAndSpeed;
  final showPace = showPaceAndSpeed;
  final showDistance = showPaceAndSpeed;
  final showLaps = canView(privacy.hideLaps);
  final resolvedPalette = palette ?? RouteGradientPalette.defaults;

  final total = streams.offsetsMs.length;
  final validOffsets = <int>[];
  var runningDistance = 0.0;
  LatLng? previousPoint;
  final fallbackDistances = List<double?>.filled(total, null);
  for (var i = 0; i < total; i++) {
    final lat = _finiteAt(streams.latitude, i);
    final lng = _finiteAt(streams.longitude, i);
    if (lat != null && lng != null) {
      if (showDistance) {
        final point = LatLng(lat, lng);
        if (previousPoint != null) {
          runningDistance += greatCircleMeters(previousPoint, point);
        }
        previousPoint = point;
        fallbackDistances[i] = runningDistance;
      }
      validOffsets.add(streams.offsetsMs[i]);
    }
  }
  if (validOffsets.isEmpty) {
    return empty;
  }
  final threshold = gapThresholdMs(validOffsets);
  final sourceBreaks = streams.sourceBreaks?.toSet() ?? const <int>{};
  final samples = <RouteSample>[];
  final breaks = <int>[];
  var previousOriginalIndex = -1;
  var previousOffset = double.nan;
  void addBreak() {
    if (breaks.isEmpty || breaks.last != samples.length) {
      breaks.add(samples.length);
    }
  }

  for (var i = 0; i < total; i++) {
    final lat = _finiteAt(streams.latitude, i);
    final lng = _finiteAt(streams.longitude, i);
    if (lat == null || lng == null) {
      continue;
    }
    final offsetMs = streams.offsetsMs[i];
    final isFirst = samples.isEmpty;
    final originalGap =
        previousOriginalIndex >= 0 && i - previousOriginalIndex > 1;
    final timeGap = !isFirst && offsetMs - previousOffset > threshold;
    final sourceBreak = !isFirst && sourceBreaks.contains(i);
    if (isFirst || originalGap || timeGap || sourceBreak) {
      addBreak();
    }
    final rawDistance = _finiteAt(streams.distance, i);
    final fallbackDistance = showDistance ? fallbackDistances[i] : null;
    final distance = showDistance ? (rawDistance ?? fallbackDistance) : null;
    final chartDistance = showDistance
        ? (rawDistance ?? fallbackDistance)
        : null;
    final elevation = showElevation ? _finiteAt(streams.elevation, i) : null;
    final speed = showSpeed ? _finiteAt(streams.speed, i) : null;
    final rawPace = showPace ? _finiteAt(streams.pace, i) : null;
    final pace = rawPace != null && rawPace > 0 ? rawPace : null;
    final heartRate = showHr ? _finiteAt(streams.heartRate, i) : null;
    samples.add(
      RouteSample(
        lat: lat,
        lng: lng,
        offsetMs: offsetMs,
        distance: distance,
        chartDistance: chartDistance,
        elevation: elevation,
        speed: speed,
        pace: pace,
        heartRate: heartRate,
      ),
    );
    previousOriginalIndex = i;
    previousOffset = offsetMs.toDouble();
  }

  final flags = (
    pace: showPace,
    speed: showSpeed,
    hr: showHr,
    distance: showDistance,
  );
  final splits = showLaps
      ? (laps != null && laps.isNotEmpty
            ? _splitsFromLaps(samples, laps, flags)
            : _automaticSplits(samples, units, flags))
      : const <RouteSplit>[];

  final gradients = <RouteGradientMetric, RouteGradient>{};
  final usesPace = ActivityStatsFormatter.usesPace(activityType);
  if (usesPace) {
    if (showPace) {
      final values = [
        for (final sample in samples)
          sample.pace != null &&
                  _plausiblePace(sample.pace!, activityType, units, formatter)
              ? sample.pace
              : null,
      ];
      final gradient = _buildGradient(
        metric: RouteGradientMetric.pace,
        samples: samples,
        values: values,
        breaks: breaks,
        format: (value) =>
            formatter.formatPaceClock(formatter.paceToDisplaySeconds(value)),
        unit: formatter.paceUnitSymbol,
        palette: resolvedPalette,
      );
      if (gradient != null) {
        gradients[RouteGradientMetric.pace] = gradient;
      }
    }
  } else if (showSpeed) {
    final values = [for (final sample in samples) sample.speed];
    final gradient = _buildGradient(
      metric: RouteGradientMetric.speed,
      samples: samples,
      values: values,
      breaks: breaks,
      format: (value) => formatter.formatSpeedValue(value, locale: locale),
      unit: formatter.speedUnitSymbol,
      palette: resolvedPalette,
    );
    if (gradient != null) {
      gradients[RouteGradientMetric.speed] = gradient;
    }
  }
  if (showHr) {
    final values = [for (final sample in samples) sample.heartRate];
    final gradient = _buildGradient(
      metric: RouteGradientMetric.hr,
      samples: samples,
      values: values,
      breaks: breaks,
      format: (value) => formatter.formatHeartRateValue(value.round()),
      unit: formatter.heartRateUnitSymbol,
      palette: resolvedPalette,
    );
    if (gradient != null) {
      gradients[RouteGradientMetric.hr] = gradient;
    }
  }

  return ActivityRouteModel(
    samples: samples,
    breaks: breaks,
    splits: splits,
    gradients: gradients,
  );
}

/// Computes direction chevrons along a route, spaced roughly [spacingMeters]
/// apart and capped at [maxCount].
List<RouteChevron> computeRouteChevrons(
  ActivityRouteModel route, {
  double spacingMeters = 150,
  int maxCount = 30,
}) {
  if (route.samples.length < 2 || maxCount <= 0) {
    return const [];
  }
  final starts = route.breaks.isNotEmpty ? route.breaks : const [0];
  final chevrons = <RouteChevron>[];
  for (var segmentIndex = 0; segmentIndex < starts.length; segmentIndex++) {
    final start = starts[segmentIndex];
    final end = segmentIndex + 1 < starts.length
        ? starts[segmentIndex + 1]
        : route.samples.length;
    if (end - start < 2) {
      continue;
    }
    var accumulated = 0.0;
    var nextAt = spacingMeters / 2;
    for (var i = start + 1; i < end; i++) {
      final previous = route.samples[i - 1];
      final current = route.samples[i];
      final from = LatLng(previous.lat, previous.lng);
      final to = LatLng(current.lat, current.lng);
      final step = greatCircleMeters(from, to);
      if (!step.isFinite || step <= 0) {
        continue;
      }
      while (accumulated + step >= nextAt) {
        final ratio = ((nextAt - accumulated) / step).clamp(0.0, 1.0);
        chevrons.add(
          RouteChevron(
            point: LatLng(
              previous.lat + (current.lat - previous.lat) * ratio,
              previous.lng + (current.lng - previous.lng) * ratio,
            ),
            bearingRadians: bearingRadians(from, to),
          ),
        );
        nextAt += spacingMeters;
      }
      accumulated += step;
    }
  }
  if (chevrons.isEmpty) {
    final first = route.samples.first;
    final last = route.samples.last;
    if (first.lat != last.lat || first.lng != last.lng) {
      chevrons.add(
        RouteChevron(
          point: LatLng((first.lat + last.lat) / 2, (first.lng + last.lng) / 2),
          bearingRadians: bearingRadians(
            LatLng(first.lat, first.lng),
            LatLng(last.lat, last.lng),
          ),
        ),
      );
    }
  }
  if (chevrons.length <= maxCount) {
    return chevrons;
  }
  return [
    for (var i = 0; i < maxCount; i++)
      chevrons[(i * chevrons.length / maxCount).floor()],
  ];
}

/// Compass bearing in radians clockwise from north from [from] to [to].
double bearingRadians(LatLng from, LatLng to) {
  final lat1 = from.latitude * math.pi / 180;
  final lat2 = to.latitude * math.pi / 180;
  final deltaLng = (to.longitude - from.longitude) * math.pi / 180;
  final y = math.sin(deltaLng) * math.cos(lat2);
  final x =
      math.cos(lat1) * math.sin(lat2) -
      math.sin(lat1) * math.cos(lat2) * math.cos(deltaLng);
  final angle = math.atan2(y, x);
  return angle < 0 ? angle + 2 * math.pi : angle;
}

/// Builds the formatted tooltip rows of one route sample, omitting hidden
/// channels.
List<RouteTooltipRow> buildSampleTooltipRows(
  RouteSample sample, {
  required ActivityType activityType,
  required ActivityStatsFormatter formatter,
  required AppLocalizations l10n,
  required String locale,
}) {
  final rows = <RouteTooltipRow>[];
  if (sample.distance != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipDistance,
        value: formatter.formatDistance(sample.distance!, locale: locale),
      ),
    );
  }
  rows.add(
    RouteTooltipRow(
      label: l10n.activityMapTooltipElapsed,
      value: formatter.formatDuration((sample.offsetMs / 1000).floor()),
    ),
  );
  if (sample.pace != null && sample.pace! > 0) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipPace,
        value: formatter.formatPace(1 / sample.pace!),
      ),
    );
  }
  if (sample.speed != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipSpeed,
        value: formatter.formatSpeed(sample.speed, locale: locale),
      ),
    );
  }
  if (sample.elevation != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipElevation,
        value: formatter.formatElevation(sample.elevation, locale: locale),
      ),
    );
  }
  if (sample.heartRate != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipHr,
        value: formatter.formatHeartRate(sample.heartRate!.round()),
      ),
    );
  }
  return rows;
}

/// Builds the formatted tooltip rows of one split marker.
List<RouteTooltipRow> buildSplitTooltipRows(
  RouteSplit split, {
  required ActivityType activityType,
  required ActivityStatsFormatter formatter,
  required AppLocalizations l10n,
  required String locale,
}) {
  final rows = <RouteTooltipRow>[];
  if (split.distance != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipDistance,
        value: formatter.formatDistance(split.distance!, locale: locale),
      ),
    );
  }
  rows.add(
    RouteTooltipRow(
      label: l10n.activityMapTooltipElapsed,
      value: formatter.formatDuration(split.elapsedSeconds.floor()),
    ),
  );
  if (split.pace != null && split.pace! > 0) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipPace,
        value: formatter.formatPace(1 / split.pace!),
      ),
    );
  }
  if (split.speed != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipSpeed,
        value: formatter.formatSpeed(split.speed, locale: locale),
      ),
    );
  }
  if (split.hr != null) {
    rows.add(
      RouteTooltipRow(
        label: l10n.activityMapTooltipHr,
        value: formatter.formatHeartRate(split.hr!.round()),
      ),
    );
  }
  return rows;
}

/// Builds the splits chart data; returns null when there are no splits or no
/// visible pace/speed value.
SplitChartData? buildSplitsChartData(
  ActivityRouteModel route, {
  required ActivityType activityType,
  required ActivityStatsFormatter formatter,
  String? locale,
}) {
  if (route.splits.isEmpty) {
    return null;
  }
  final usesPace = ActivityStatsFormatter.usesPace(activityType);
  final bars = <SplitChartBar>[];
  var hasFinite = false;
  for (final split in route.splits) {
    double? value;
    String formatted;
    if (usesPace) {
      final pace = split.pace;
      if (pace != null && pace > 0) {
        value = formatter.paceToDisplaySeconds(pace);
        formatted = formatter.formatPace(1 / pace);
        hasFinite = hasFinite || value.isFinite;
      } else {
        formatted = '-';
      }
    } else {
      final speed = split.speed;
      if (speed != null) {
        value = formatter.speedToDisplay(speed);
        formatted = formatter.formatSpeed(speed, locale: locale);
        hasFinite = hasFinite || value.isFinite;
      } else {
        formatted = '-';
      }
    }
    bars.add(
      SplitChartBar(
        index: split.index,
        value: value,
        formattedValue: formatted,
      ),
    );
  }
  if (!hasFinite) {
    return null;
  }
  return SplitChartData(
    bars: bars,
    usesPace: usesPace,
    unit: usesPace ? formatter.paceUnitSymbol : formatter.speedUnitSymbol,
  );
}

double _distanceDisplayValue(
  double meters,
  ActivityType activityType,
  MeasurementSystem units,
) {
  final formatterSystem = units;
  if (activityType.group == ActivityTypeGroup.water) {
    return formatterSystem == MeasurementSystem.imperial
        ? meters / (UnitConversions.metersPerFoot * 3)
        : meters;
  }
  return formatterSystem == MeasurementSystem.imperial
      ? UnitConversions.metersToMiles(meters)
      : UnitConversions.metersToKilometers(meters);
}

/// Chart x value for a sample on the chosen basis (minutes for time, display
/// distance for distance).
double? chartXForSample(
  ActivityRouteModel route,
  int? index,
  RouteChartBasis basis,
  ActivityType activityType,
  MeasurementSystem units,
) {
  if (index == null || index < 0 || index >= route.samples.length) {
    return null;
  }
  final sample = route.samples[index];
  if (basis == RouteChartBasis.distance) {
    return sample.chartDistance == null
        ? null
        : _distanceDisplayValue(sample.chartDistance!, activityType, units);
  }
  return sample.offsetMs / 60000;
}

/// Chart x value for a split on the chosen basis.
double? chartXForSplit(
  ActivityRouteModel route,
  int? index,
  RouteChartBasis basis,
  ActivityType activityType,
  MeasurementSystem units,
) {
  if (index == null || index < 0 || index >= route.splits.length) {
    return null;
  }
  final split = route.splits[index];
  if (basis == RouteChartBasis.distance) {
    final distance = split.distance;
    return distance == null
        ? null
        : _distanceDisplayValue(distance, activityType, units);
  }
  return split.elapsedSeconds / 60;
}

/// Chart x value of the replay playhead on the chosen basis.
double? replayChartX(
  ActivityRouteModel route,
  double elapsedMs,
  RouteChartBasis basis,
  ActivityType activityType,
  MeasurementSystem units,
) {
  if (basis == RouteChartBasis.time) {
    return elapsedMs / 60000;
  }
  final located = locateRouteSampleAt(route.samples, elapsedMs, route.breaks);
  if (located == null || located.chartDistance == null) {
    return null;
  }
  return _distanceDisplayValue(located.chartDistance!, activityType, units);
}

/// Finds the route sample nearest a chart x value.
int? nearestSampleForChartX(
  ActivityRouteModel route,
  double x,
  RouteChartBasis basis,
  ActivityType activityType,
  MeasurementSystem units,
) {
  if (route.samples.isEmpty || !x.isFinite) {
    return null;
  }
  var bestIndex = 0;
  var bestDelta = double.infinity;
  for (var index = 0; index < route.samples.length; index++) {
    final sample = route.samples[index];
    double? sampleX;
    if (basis == RouteChartBasis.distance) {
      sampleX = sample.chartDistance == null
          ? null
          : _distanceDisplayValue(sample.chartDistance!, activityType, units);
    } else {
      sampleX = sample.offsetMs / 60000;
    }
    if (sampleX == null) {
      continue;
    }
    final delta = (sampleX - x).abs();
    if (delta < bestDelta) {
      bestDelta = delta;
      bestIndex = index;
    }
  }
  return bestDelta == double.infinity ? null : bestIndex;
}

/// Finds the route sample nearest a geographic position, weighting longitude
/// by latitude.
int? nearestRouteSampleIndex(
  List<RouteSample> samples,
  double lat,
  double lng,
) {
  if (samples.isEmpty) {
    return null;
  }
  final cosLat = math.cos(lat * math.pi / 180);
  var bestIndex = 0;
  var bestDistance = double.infinity;
  for (var index = 0; index < samples.length; index++) {
    final sample = samples[index];
    final dLat = sample.lat - lat;
    final dLng = (sample.lng - lng) * cosLat;
    final distance = dLat * dLat + dLng * dLng;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

/// A located sample's interpolated values, re-exported here for `replayChartX`
/// without creating an import cycle with the replay engine.
typedef LocatedRouteSample = ({
  int index,
  int nextIndex,
  double ratio,
  double elapsedMs,
  double lat,
  double lng,
  double? distance,
  double? chartDistance,
  double? elevation,
  double? speed,
  double? pace,
  double? heartRate,
});

LocatedRouteSample? locateRouteSampleAt(
  List<RouteSample> samples,
  double elapsedMs,
  List<int> breaks,
) {
  if (samples.isEmpty) {
    return null;
  }
  final first = samples.first;
  if (elapsedMs <= first.offsetMs) {
    return _locatedRouteAt(samples, 0, elapsedMs);
  }
  final lastIndex = samples.length - 1;
  final last = samples[lastIndex];
  if (elapsedMs >= last.offsetMs) {
    return _locatedRouteAt(samples, lastIndex, elapsedMs);
  }
  var low = 0;
  var high = lastIndex;
  while (low <= high) {
    final middle = (low + high) ~/ 2;
    final sample = samples[middle];
    if (sample.offsetMs < elapsedMs) {
      low = middle + 1;
    } else if (sample.offsetMs > elapsedMs) {
      high = middle - 1;
    } else {
      return _locatedRouteAt(samples, middle, elapsedMs);
    }
  }
  final nextIndex = low;
  final index = math.max(0, nextIndex - 1);
  final previous = samples[index];
  final next = samples[nextIndex];
  final span = next.offsetMs - previous.offsetMs;
  final rawRatio = span > 0 ? (elapsedMs - previous.offsetMs) / span : 0.0;
  final ratio = rawRatio.clamp(0.0, 1.0);
  final effectiveRatio = breaks.contains(nextIndex) ? 0.0 : ratio;
  return (
    index: index,
    nextIndex: nextIndex,
    ratio: effectiveRatio,
    elapsedMs: elapsedMs,
    lat: previous.lat + (next.lat - previous.lat) * effectiveRatio,
    lng: previous.lng + (next.lng - previous.lng) * effectiveRatio,
    distance: _interpolate(previous.distance, next.distance, effectiveRatio),
    chartDistance: _interpolate(
      previous.chartDistance,
      next.chartDistance,
      effectiveRatio,
    ),
    elevation: _interpolate(previous.elevation, next.elevation, effectiveRatio),
    speed: _interpolate(previous.speed, next.speed, effectiveRatio),
    pace: _interpolate(previous.pace, next.pace, effectiveRatio),
    heartRate: _interpolate(previous.heartRate, next.heartRate, effectiveRatio),
  );
}

LocatedRouteSample _locatedRouteAt(
  List<RouteSample> samples,
  int index,
  double elapsedMs,
) {
  final sample = samples[index];
  return (
    index: index,
    nextIndex: index,
    ratio: 0,
    elapsedMs: elapsedMs,
    lat: sample.lat,
    lng: sample.lng,
    distance: sample.distance,
    chartDistance: sample.chartDistance,
    elevation: sample.elevation,
    speed: sample.speed,
    pace: sample.pace,
    heartRate: sample.heartRate,
  );
}

double? _interpolate(double? a, double? b, double ratio) {
  final aValid = a != null && a.isFinite;
  final bValid = b != null && b.isFinite;
  if (aValid && bValid) {
    return a + (b - a) * ratio;
  }
  if (aValid) {
    return a;
  }
  return bValid ? b : null;
}

/// Converts elevation metres to the chart's display unit.
double elevationToDisplay(double meters, MeasurementSystem units) =>
    units == MeasurementSystem.imperial
    ? UnitConversions.metersToFeet(meters)
    : meters;
