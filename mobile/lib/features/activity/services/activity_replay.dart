import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:latlong2/latlong.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/l10n/app_localizations.dart';

export 'package:stride/features/activity/models/activity_route_model.dart'
    show chartXForSample, chartXForSplit, nearestSampleForChartX, replayChartX;

/// Playback speed multipliers offered by the replay controls.
const List<int> replaySpeeds = [1, 2, 4, 8];

/// The plain, non-reactive replay playback state machine.
@immutable
class ReplayState {
  const ReplayState({
    required this.elapsedMs,
    required this.durationMs,
    required this.playing,
    required this.speed,
  });

  final double elapsedMs;
  final double durationMs;
  final bool playing;
  final int speed;

  ReplayState copyWith({
    double? elapsedMs,
    double? durationMs,
    bool? playing,
    int? speed,
  }) {
    return ReplayState(
      elapsedMs: elapsedMs ?? this.elapsedMs,
      durationMs: durationMs ?? this.durationMs,
      playing: playing ?? this.playing,
      speed: speed ?? this.speed,
    );
  }
}

/// The interpolated route position and metric values at a replay time.
typedef LocatedReplaySample = LocatedRouteSample;

/// One formatted HUD row shown during replay.
class ReplayHudRow {
  const ReplayHudRow({required this.label, required this.value});

  final String label;
  final String value;
}

/// A playhead update emitted for HUD, chart and map selection sync.
class ReplayPlayhead {
  const ReplayPlayhead({
    required this.elapsedMs,
    required this.sampleIndex,
    required this.splitIndex,
    required this.source,
  });

  final double elapsedMs;
  final int sampleIndex;
  final int? splitIndex;
  final ReplaySeekSource source;
}

/// Source of a playhead update: replay controls/playback or a chart/map seek.
enum ReplaySeekSource { user, external }

/// The timeline duration of a route, in milliseconds.
double replayDurationMs(List<RouteSample> samples) {
  if (samples.isEmpty) {
    return 0;
  }
  return math.max(0, samples.last.offsetMs).toDouble();
}

/// Builds a fresh paused replay state for a duration.
ReplayState createReplayState(double durationMs) => ReplayState(
  elapsedMs: 0,
  durationMs: math.max(0, durationMs),
  playing: false,
  speed: 1,
);

/// Starts playback, restarting from the beginning when at the end.
ReplayState playReplay(ReplayState state) {
  if (state.durationMs <= 0) {
    return state;
  }
  final atEnd = state.elapsedMs >= state.durationMs;
  return state.copyWith(elapsedMs: atEnd ? 0 : state.elapsedMs, playing: true);
}

/// Pauses playback.
ReplayState pauseReplay(ReplayState state) =>
    state.playing ? state.copyWith(playing: false) : state;

/// Changes the playback speed multiplier.
ReplayState setReplaySpeed(ReplayState state, int speed) =>
    state.copyWith(speed: speed);

/// Seeks the playhead, clamped to the activity timeline.
ReplayState seekReplay(ReplayState state, double elapsedMs) {
  final target = elapsedMs.isFinite ? elapsedMs : 0.0;
  return state.copyWith(
    elapsedMs: target.clamp(0.0, state.durationMs).toDouble(),
  );
}

/// Advances the playhead by wall-clock delta times speed, stopping at the end.
ReplayState advanceReplay(ReplayState state, double deltaMs) {
  if (!state.playing) {
    return state;
  }
  final next = math.min(
    state.durationMs,
    state.elapsedMs + math.max(0, deltaMs) * state.speed,
  );
  return state.copyWith(elapsedMs: next, playing: next < state.durationMs);
}

/// Seeks the playhead to a split's elapsed time.
ReplayState jumpReplayToSplit(ReplayState state, RouteSplit split) =>
    seekReplay(state, split.elapsedSeconds * 1000);

/// Locates the interpolated route position and metric values at a replay time.
LocatedReplaySample? locateReplaySample(
  List<RouteSample> samples,
  double elapsedMs, {
  List<int> breaks = const [],
}) => locateRouteSampleAt(samples, elapsedMs, breaks);

/// A route's travelled and remaining runs at a replay time.
class ReplayRouteGeometry {
  const ReplayRouteGeometry({required this.travelled, required this.remaining});

  static const ReplayRouteGeometry empty = ReplayRouteGeometry(
    travelled: [],
    remaining: [],
  );

  final List<List<LatLng>> travelled;
  final List<List<LatLng>> remaining;
}

class _ReplaySegment {
  const _ReplaySegment({
    required this.start,
    required this.end,
    required this.points,
  });

  final int start;
  final int end;
  final List<LatLng> points;
}

List<_ReplaySegment> _parseSegments(ActivityRouteModel route) {
  final samples = route.samples;
  final breaks = route.breaks;
  final starts = breaks.isNotEmpty && breaks.first == 0
      ? breaks
      : [0, ...breaks];
  final segments = <_ReplaySegment>[];
  for (var segmentIndex = 0; segmentIndex < starts.length; segmentIndex++) {
    final start = starts[segmentIndex];
    final end = segmentIndex + 1 < starts.length
        ? starts[segmentIndex + 1]
        : samples.length;
    if (end <= start) {
      continue;
    }
    final points = <LatLng>[];
    for (var index = start; index < end; index++) {
      final sample = samples[index];
      if (sample.lat.isFinite && sample.lng.isFinite) {
        points.add(LatLng(sample.lat, sample.lng));
      }
    }
    if (points.isNotEmpty) {
      segments.add(_ReplaySegment(start: start, end: end, points: points));
    }
  }
  return segments;
}

bool _samePoint(LatLng a, LatLng b) =>
    a.latitude == b.latitude && a.longitude == b.longitude;

void _pushPoint(List<LatLng> run, LatLng point) {
  if (run.isEmpty || !_samePoint(run.last, point)) {
    run.add(LatLng(point.latitude, point.longitude));
  }
}

ReplayRouteGeometry _buildGeometry(
  List<_ReplaySegment> segments,
  LocatedReplaySample located,
  LatLng position,
) {
  final travelled = <List<LatLng>>[];
  final remaining = <List<LatLng>>[];
  for (final segment in segments) {
    final points = segment.points;
    if (located.index >= segment.end) {
      if (points.length >= 2) {
        travelled.add(points);
      }
      continue;
    }
    if (located.nextIndex <= segment.start) {
      if (points.length >= 2) {
        remaining.add(points);
      }
      continue;
    }
    final localIndex = (located.index - segment.start).clamp(
      -1,
      segment.end - segment.start - 1,
    );
    final localNext = (located.nextIndex - segment.start).clamp(
      0,
      segment.end - segment.start,
    );
    final travelledRun = <LatLng>[];
    for (
      var offset = 0;
      offset <= localIndex && offset < points.length;
      offset++
    ) {
      _pushPoint(travelledRun, points[offset]);
    }
    if (located.ratio > 0) {
      _pushPoint(travelledRun, position);
    }
    if (travelledRun.length >= 2) {
      travelled.add(travelledRun);
    }
    final remainingRun = <LatLng>[];
    if (located.ratio > 0) {
      _pushPoint(remainingRun, position);
    } else if (localIndex >= 0 && localIndex < points.length) {
      _pushPoint(remainingRun, points[localIndex]);
    }
    for (var offset = localNext; offset < points.length; offset++) {
      _pushPoint(remainingRun, points[offset]);
    }
    if (remainingRun.length >= 2) {
      remaining.add(remainingRun);
    }
  }
  return ReplayRouteGeometry(travelled: travelled, remaining: remaining);
}

/// Prepared geometry builder for one route: parses its segments once.
class ReplayGeometryBuilder {
  ReplayGeometryBuilder(ActivityRouteModel route)
    : _route = route,
      _segments = _parseSegments(route);

  final ActivityRouteModel _route;
  final List<_ReplaySegment> _segments;

  ReplayRouteGeometry call(double elapsedMs, [LatLng? overridePoint]) {
    final located = locateRouteSampleAt(
      _route.samples,
      elapsedMs,
      _route.breaks,
    );
    if (located == null) {
      return ReplayRouteGeometry.empty;
    }
    final position = overridePoint ?? LatLng(located.lat, located.lng);
    return _buildGeometry(_segments, located, position);
  }
}

/// Prepares a reusable geometry builder for one route.
ReplayGeometryBuilder prepareReplayGeometry(ActivityRouteModel route) =>
    ReplayGeometryBuilder(route);

/// Finds the split being traversed at a replay time.
int? currentSplitIndex(ActivityRouteModel route, double elapsedMs) {
  if (route.splits.isEmpty) {
    return null;
  }
  final timeSeconds = elapsedMs / 1000;
  for (var index = 0; index < route.splits.length; index++) {
    if (route.splits[index].elapsedSeconds >= timeSeconds - 1e-6) {
      return index;
    }
  }
  return route.splits.length - 1;
}

bool _sameSample(RouteSample a, RouteSample b) =>
    a.lat == b.lat &&
    a.lng == b.lng &&
    a.offsetMs == b.offsetMs &&
    a.distance == b.distance &&
    a.chartDistance == b.chartDistance &&
    a.elevation == b.elevation &&
    a.speed == b.speed &&
    a.pace == b.pace &&
    a.heartRate == b.heartRate;

bool _sameSplit(RouteSplit a, RouteSplit b) =>
    a.index == b.index &&
    a.sampleIndex == b.sampleIndex &&
    a.point == b.point &&
    a.distance == b.distance &&
    a.elapsedSeconds == b.elapsedSeconds &&
    a.pace == b.pace &&
    a.speed == b.speed &&
    a.hr == b.hr;

/// Whether two route models carry identical replay content.
bool sameReplayRouteContent(ActivityRouteModel? a, ActivityRouteModel? b) {
  if (a == null || b == null) {
    return a == null && b == null;
  }
  if (identical(a, b)) {
    return true;
  }
  if (a.samples.length != b.samples.length ||
      a.breaks.length != b.breaks.length ||
      a.splits.length != b.splits.length) {
    return false;
  }
  for (var i = 0; i < a.samples.length; i++) {
    if (!_sameSample(a.samples[i], b.samples[i])) {
      return false;
    }
  }
  for (var i = 0; i < a.breaks.length; i++) {
    if (a.breaks[i] != b.breaks[i]) {
      return false;
    }
  }
  for (var i = 0; i < a.splits.length; i++) {
    if (!_sameSplit(a.splits[i], b.splits[i])) {
      return false;
    }
  }
  return true;
}

/// Builds the current-stat HUD rows, omitting privacy-hidden channels.
List<ReplayHudRow> buildReplayHudRows(
  LocatedReplaySample located, {
  required ActivityType activityType,
  required ActivityStatsFormatter formatter,
  required AppLocalizations l10n,
  required String locale,
}) {
  final rows = <ReplayHudRow>[
    ReplayHudRow(
      label: l10n.activityReplayElapsed,
      value: formatter.formatDuration(
        math.max(0, located.elapsedMs / 1000).floor(),
      ),
    ),
  ];
  if (located.distance != null) {
    rows.add(
      ReplayHudRow(
        label: l10n.activityReplayDistance,
        value: formatter.formatDistance(located.distance!, locale: locale),
      ),
    );
  }
  final usesPace = ActivityStatsFormatter.usesPace(activityType);
  if (usesPace && located.pace != null && located.pace! > 0) {
    rows.add(
      ReplayHudRow(
        label: l10n.activityReplayPace,
        value: formatter.formatPace(1 / located.pace!),
      ),
    );
  } else if (!usesPace && located.speed != null) {
    rows.add(
      ReplayHudRow(
        label: l10n.activityReplaySpeed,
        value: formatter.formatSpeed(located.speed, locale: locale),
      ),
    );
  }
  if (located.elevation != null) {
    rows.add(
      ReplayHudRow(
        label: l10n.activityReplayElevation,
        value: formatter.formatElevation(located.elevation, locale: locale),
      ),
    );
  }
  if (located.heartRate != null) {
    rows.add(
      ReplayHudRow(
        label: l10n.activityReplayHeartRate,
        value: formatter.formatHeartRate(located.heartRate!.round()),
      ),
    );
  }
  return rows;
}

/// A replay position update for the map seam.
@immutable
class ReplayMapPosition {
  const ReplayMapPosition({
    required this.point,
    required this.follow,
    required this.animate,
  });

  final LatLng point;
  final bool follow;
  final bool animate;
}

/// Imperative map driver that replay calls without reactive re-renders.
abstract interface class ReplayMapDriver {
  /// Moves (or clears) the playhead marker on the map.
  void setPosition(LatLng? point, {bool follow = true, bool animate = false});

  /// Replaces (or clears) the travelled/remaining replay route on the map.
  void setRoute(ReplayRouteGeometry? route);

  /// Re-fits the camera to the whole route when replay is disengaged.
  void recenter();
}

/// The map's replay state, exposed through value notifiers so marker frames
/// and geometry buckets update only their own map layers.
class ActivityMapReplayController implements ReplayMapDriver {
  final ValueNotifier<ReplayMapPosition?> position = ValueNotifier(null);
  final ValueNotifier<ReplayRouteGeometry?> routeGeometry = ValueNotifier(null);
  final ValueNotifier<int> recenterSignal = ValueNotifier(0);

  @override
  void setPosition(LatLng? point, {bool follow = true, bool animate = false}) {
    position.value = point == null
        ? null
        : ReplayMapPosition(point: point, follow: follow, animate: animate);
  }

  @override
  void setRoute(ReplayRouteGeometry? route) {
    routeGeometry.value = route;
  }

  @override
  void recenter() {
    recenterSignal.value += 1;
  }

  void dispose() {
    position.dispose();
    routeGeometry.dispose();
    recenterSignal.dispose();
  }
}
