import 'dart:math' as math;

import 'package:flutter/gestures.dart' show PointerHoverEvent;
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/constants/map_constants.dart';
import 'package:stride/core/constants/ui_constants.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/core/theme/brand_colors.dart';
import 'package:stride/features/activity/map/activity_map_style.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/l10n/app_localizations.dart';
import 'package:stride/shared/map/map_tile_layer.dart';

/// Default activity map backend: the existing `flutter_map` raster map with the
/// route casing, base line, optional metric gradient, direction chevrons,
/// start/finish/split markers and replay overlays drawn as vector layers on
/// top of the server-provided tile source.
class FlutterMapActivityBackend implements ActivityMapBackend {
  const FlutterMapActivityBackend();

  @override
  Widget build(BuildContext context, ActivityMapRenderModel model) {
    return _FlutterMapActivityBackendBody(model: model);
  }
}

class _FlutterMapActivityBackendBody extends StatefulWidget {
  const _FlutterMapActivityBackendBody({required this.model});

  final ActivityMapRenderModel model;

  @override
  State<_FlutterMapActivityBackendBody> createState() =>
      _FlutterMapActivityBackendBodyState();
}

class _FlutterMapActivityBackendBodyState
    extends State<_FlutterMapActivityBackendBody> {
  static const double _routeHitRadiusPx = 28;

  final MapController _mapController = MapController();
  bool _mapReady = false;
  LatLng? _pendingFollow;
  int? _lastHoverSample;

  ActivityMapReplayController get _replay => widget.model.replayController;

  @override
  void initState() {
    super.initState();
    _replay.position.addListener(_onReplayPosition);
    _replay.recenterSignal.addListener(_onRecenterRequested);
  }

  @override
  void didUpdateWidget(_FlutterMapActivityBackendBody oldWidget) {
    super.didUpdateWidget(oldWidget);
    final oldReplay = oldWidget.model.replayController;
    if (oldReplay != _replay) {
      oldReplay.position.removeListener(_onReplayPosition);
      oldReplay.recenterSignal.removeListener(_onRecenterRequested);
      _replay.position.addListener(_onReplayPosition);
      _replay.recenterSignal.addListener(_onRecenterRequested);
    }
    if (oldWidget.model.selectedSplitIndex !=
        widget.model.selectedSplitIndex) {
      _lastHoverSample = null;
    }
    final oldRoute = oldWidget.model.route;
    final newRoute = widget.model.route;
    if (!identical(oldRoute, newRoute) &&
        (oldRoute.samples.length != newRoute.samples.length ||
            oldRoute.samples.isEmpty ||
            newRoute.samples.isEmpty ||
            oldRoute.samples.first.lat != newRoute.samples.first.lat ||
            oldRoute.samples.first.lng != newRoute.samples.first.lng ||
            oldRoute.samples.last.lat != newRoute.samples.last.lat ||
            oldRoute.samples.last.lng != newRoute.samples.last.lng)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          _fitRoute();
        }
      });
    }
  }

  @override
  void dispose() {
    _replay.position.removeListener(_onReplayPosition);
    _replay.recenterSignal.removeListener(_onRecenterRequested);
    _mapController.dispose();
    super.dispose();
  }

  void _onReplayPosition() {
    final update = _replay.position.value;
    if (update == null || !update.follow) {
      return;
    }
    if (!_mapReady) {
      _pendingFollow = update.point;
      return;
    }
    _mapController.move(update.point, _mapController.camera.zoom);
  }

  void _onRecenterRequested() {
    final position = _replay.position.value;
    final geometry = _replay.routeGeometry.value;
    if (position != null && geometry != null) {
      _moveTo(position.point);
    } else {
      _fitRoute();
    }
  }

  void _moveTo(LatLng point) {
    if (!_mapReady) {
      _pendingFollow = point;
      return;
    }
    _mapController.move(point, _mapController.camera.zoom);
  }

  void _fitRoute() {
    if (!_mapReady) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _mapReady) {
          _fitRoute();
        }
      });
      return;
    }
    final points = _routeBoundsPoints(widget.model.route);
    if (points.isEmpty) {
      _mapController.move(
        const LatLng(
          MapConstants.defaultLatitude,
          MapConstants.defaultLongitude,
        ),
        MapConstants.initialLoadZoom,
      );
      return;
    }
    if (points.length == 1 ||
        points.every(
          (point) =>
              point.latitude == points.first.latitude &&
              point.longitude == points.first.longitude,
        )) {
      _mapController.move(points.first, 16);
      return;
    }
    _mapController.fitCamera(
      CameraFit.bounds(
        bounds: LatLngBounds.fromPoints(points),
        padding: const EdgeInsets.all(UIConstants.paddingLarge),
        maxZoom: 17,
      ),
    );
  }

  List<LatLng> _routeBoundsPoints(ActivityRouteModel route) => [
    for (final sample in route.samples) LatLng(sample.lat, sample.lng),
    for (final split in route.splits) split.point,
  ];

  MapOptions _mapOptions(List<LatLng> points) {
    final interactive = widget.model.interactive;
    final interaction = interactive
        ? const InteractionOptions(
            flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
          )
        : const InteractionOptions(flags: InteractiveFlag.none);
    final hasBounds =
        points.length >= 2 &&
        !points.every(
          (point) =>
              point.latitude == points.first.latitude &&
              point.longitude == points.first.longitude,
        );
    if (!hasBounds) {
      return MapOptions(
        initialCenter: points.isEmpty
            ? const LatLng(
                MapConstants.defaultLatitude,
                MapConstants.defaultLongitude,
              )
            : points.first,
        initialZoom: points.isEmpty
            ? MapConstants.initialLoadZoom
            : MapConstants.initialLoadZoom,
        minZoom: MapConstants.minZoom,
        maxZoom: MapConstants.maxZoom,
        interactionOptions: interaction,
        onTap: interactive ? _onMapTap : null,
        onPointerHover: interactive ? _onMapHover : null,
        onMapReady: _onMapReady,
      );
    }
    return MapOptions(
      initialCameraFit: CameraFit.bounds(
        bounds: LatLngBounds.fromPoints(points),
        padding: const EdgeInsets.all(UIConstants.paddingLarge),
        maxZoom: 17,
      ),
      minZoom: MapConstants.minZoom,
      maxZoom: MapConstants.maxZoom,
      interactionOptions: interaction,
      onTap: interactive ? _onMapTap : null,
      onPointerHover: interactive ? _onMapHover : null,
      onMapReady: _onMapReady,
    );
  }

  void _onMapReady() {
    _mapReady = true;
    final pending = _pendingFollow;
    if (pending != null) {
      _pendingFollow = null;
      _mapController.move(pending, _mapController.camera.zoom);
    }
  }

  void _onMapTap(TapPosition tapPosition, LatLng point) {
    final route = widget.model.route;
    if (!widget.model.interactive || route.samples.isEmpty) {
      return;
    }
    final nearest = nearestRouteSampleIndex(
      route.samples,
      point.latitude,
      point.longitude,
    );
    final relative = tapPosition.relative;
    if (nearest == null || relative == null || !_mapReady) {
      return;
    }
    if (!_isNearRoute(route.samples, nearest, relative)) {
      return;
    }
    widget.model.onSelectSample?.call(nearest);
    widget.model.onActivateSample?.call(nearest);
  }

  void _onMapHover(PointerHoverEvent event, LatLng point) {
    final route = widget.model.route;
    if (!widget.model.interactive || route.samples.isEmpty || !_mapReady) {
      return;
    }
    final nearest = nearestRouteSampleIndex(
      route.samples,
      point.latitude,
      point.longitude,
    );
    if (nearest == null) {
      _clearHover();
      return;
    }
    if (nearest == _lastHoverSample &&
        _isNearRoute(route.samples, nearest, event.localPosition)) {
      return;
    }
    if (!_isNearRoute(route.samples, nearest, event.localPosition)) {
      _clearHover();
      return;
    }
    _lastHoverSample = nearest;
    widget.model.onSelectSample?.call(nearest);
  }

  void _clearHover() {
    if (_lastHoverSample == null) {
      return;
    }
    _lastHoverSample = null;
    widget.model.onSelectSample?.call(null);
  }

  void _selectSplit(int splitNumber) {
    _lastHoverSample = null;
    widget.model.onSelectSplit?.call(splitNumber);
  }

  bool _isNearRoute(List<RouteSample> samples, int nearest, Offset position) {
    final camera = _mapController.camera;
    final first = math.max(0, nearest - 2);
    final last = math.min(samples.length - 1, nearest + 2);
    Offset project(int index) {
      final sample = samples[index];
      return camera.latLngToScreenOffset(LatLng(sample.lat, sample.lng));
    }

    var best = (project(first) - position).distance;
    for (var index = first; index < last; index++) {
      final distance = _distanceToSegment(
        position,
        project(index),
        project(index + 1),
      );
      if (distance < best) {
        best = distance;
      }
    }
    return best <= _routeHitRadiusPx;
  }

  static double _distanceToSegment(Offset point, Offset a, Offset b) {
    final ab = b - a;
    final lengthSquared = ab.dx * ab.dx + ab.dy * ab.dy;
    if (lengthSquared <= 0) {
      return (point - a).distance;
    }
    final ap = point - a;
    final t = ((ap.dx * ab.dx + ap.dy * ab.dy) / lengthSquared).clamp(0.0, 1.0);
    final closest = a + Offset(ab.dx * t, ab.dy * t);
    return (point - closest).distance;
  }

  List<Polyline<Object>> _polylines(
    BuildContext context,
    ReplayRouteGeometry? geometry,
  ) {
    final route = widget.model.route;
    final brandColors = BrandColors.of(context);
    final brand = brandColors.brand;
    if (geometry != null) {
      return [
        for (final run in geometry.remaining)
          if (run.length >= 2)
            Polyline<Object>(
              points: run,
              strokeWidth: 4,
              color: brand.withValues(alpha: 0.35),
            ),
        for (final run in geometry.travelled)
          if (run.length >= 2)
            Polyline<Object>(points: run, strokeWidth: 6, color: brand),
      ];
    }
    final segments = _routeSegments(route);
    final polylines = <Polyline<Object>>[
      for (final segment in segments)
        if (segment.length >= 2)
          Polyline<Object>(
            points: segment,
            strokeWidth: 8,
            color: brandColors.brandMid,
          ),
      for (final segment in segments)
        if (segment.length >= 2)
          Polyline<Object>(points: segment, strokeWidth: 5, color: brand),
    ];
    final metric = widget.model.selectedMetric;
    final gradient = metric == null ? null : route.gradients[metric];
    if (gradient != null) {
      for (final segment in gradient.segments) {
        if (segment.points.length >= 2 &&
            segment.bin >= 0 &&
            segment.bin < gradient.bins.length) {
          polylines.add(
            Polyline<Object>(
              points: segment.points,
              strokeWidth: 5,
              color: gradient.bins[segment.bin].color,
            ),
          );
        }
      }
    }
    return polylines;
  }

  List<List<LatLng>> _routeSegments(ActivityRouteModel route) {
    if (route.samples.isEmpty) {
      return const [];
    }
    final starts = route.breaks.isNotEmpty && route.breaks.first == 0
        ? route.breaks
        : [0, ...route.breaks];
    final segments = <List<LatLng>>[];
    for (var index = 0; index < starts.length; index++) {
      final start = starts[index];
      final end = index + 1 < starts.length
          ? starts[index + 1]
          : route.samples.length;
      if (end <= start) {
        continue;
      }
      final points = [
        for (var i = start; i < end && i < route.samples.length; i++)
          LatLng(route.samples[i].lat, route.samples[i].lng),
      ];
      if (points.isNotEmpty) {
        segments.add(points);
      }
    }
    return segments;
  }

  List<Marker> _staticMarkers(
    BuildContext context,
    ReplayRouteGeometry? geometry,
  ) {
    final route = widget.model.route;
    if (route.samples.isEmpty) {
      return const [];
    }
    final l10n = AppLocalizations.of(context)!;
    final brandColors = BrandColors.of(context);
    final replayActive = geometry != null;
    final markers = <Marker>[];
    final start = route.samples.first;
    final finish = route.samples.last;
    markers.add(
      Marker(
        point: LatLng(start.lat, start.lng),
        width: 48,
        height: 48,
        child: Semantics(
          container: true,
          label: l10n.activityMapStart,
          child: Center(child: _EndpointMarker(color: brandColors.goal)),
        ),
      ),
    );
    if (finish.lat != start.lat || finish.lng != start.lng) {
      markers.add(
        Marker(
          point: LatLng(finish.lat, finish.lng),
          width: 48,
          height: 48,
          child: Semantics(
            container: true,
            label: l10n.activityMapFinish,
            child: Center(child: _EndpointMarker(color: brandColors.hr)),
          ),
        ),
      );
    }
    if (!replayActive) {
      for (final chevron in computeRouteChevrons(route)) {
        markers.add(
          Marker(
            point: chevron.point,
            width: 22,
            height: 22,
            child: IgnorePointer(
              child: Transform.rotate(
                angle: chevron.bearingRadians - math.pi / 2,
                child: const Icon(
                  Icons.chevron_right,
                  size: 18,
                  color: AppThemeTokens.brandLight,
                ),
              ),
            ),
          ),
        );
      }
    }
    for (final split in route.splits) {
      final selected = widget.model.selectedSplitIndex == split.index;
      markers.add(
        Marker(
          point: split.point,
          width: 48,
          height: 48,
          child: Semantics(
            container: true,
            button: true,
            selected: selected,
            label: l10n.activityMapSplit(split.index),
            onTap: () => _selectSplit(split.index),
            excludeSemantics: true,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => _selectSplit(split.index),
              child: Center(
                child: _SplitMarker(
                  number: split.index,
                  color: selected ? brandColors.effort : brandColors.brand,
                  selected: selected,
                ),
              ),
            ),
          ),
        ),
      );
    }
    final selectedIndex = widget.model.selectedSampleIndex;
    if (selectedIndex != null &&
        selectedIndex >= 0 &&
        selectedIndex < route.samples.length) {
      final selected = route.samples[selectedIndex];
      markers.add(
        Marker(
          point: LatLng(selected.lat, selected.lng),
          width: 24,
          height: 24,
          child: IgnorePointer(
            child: Center(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: brandColors.brand,
                  shape: BoxShape.circle,
                  border: Border.all(color: Colors.white, width: 2.5),
                ),
                child: const SizedBox.square(dimension: 13),
              ),
            ),
          ),
        ),
      );
    }
    return markers;
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final points = _routeBoundsPoints(model.route);
    return MouseRegion(
      onExit: (_) => _clearHover(),
      child: FlutterMap(
        mapController: _mapController,
        options: _mapOptions(points),
        children: [
          ...buildMapTileLayers(
            tileServerUrl: model.style.tileServerUrl,
            attribution: model.style.tileAttribution,
            urlLauncher: model.urlLauncher,
          ),
          ValueListenableBuilder<ReplayRouteGeometry?>(
            valueListenable: _replay.routeGeometry,
            builder: (context, geometry, _) =>
                PolylineLayer<Object>(polylines: _polylines(context, geometry)),
          ),
          ValueListenableBuilder<ReplayRouteGeometry?>(
            valueListenable: _replay.routeGeometry,
            builder: (context, geometry, _) =>
                MarkerLayer(markers: _staticMarkers(context, geometry)),
          ),
          ValueListenableBuilder<ReplayMapPosition?>(
            valueListenable: _replay.position,
            builder: (context, position, _) => MarkerLayer(
              markers: [
                if (position != null)
                  Marker(
                    point: position.point,
                    width: 40,
                    height: 40,
                    child: IgnorePointer(
                      child: Semantics(
                        container: true,
                        label: AppLocalizations.of(
                          context,
                        )!.activityReplayMarker,
                        child: Center(
                          child: _ReplayMarker(
                            color: BrandColors.of(context).brand,
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _EndpointMarker extends StatelessWidget {
  const _EndpointMarker({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: color,
        shape: BoxShape.circle,
        border: Border.all(color: Colors.white, width: 3),
      ),
      child: const SizedBox.square(dimension: 18),
    );
  }
}

class _SplitMarker extends StatelessWidget {
  const _SplitMarker({
    required this.number,
    required this.color,
    required this.selected,
  });

  final int number;
  final Color color;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: color,
        shape: BoxShape.circle,
        border: Border.all(color: Colors.white, width: selected ? 3 : 2),
        boxShadow: [
          BoxShadow(
            color: theme.colorScheme.shadow.withValues(alpha: 0.25),
            blurRadius: 3,
            offset: const Offset(0, 1),
          ),
        ],
      ),
      child: SizedBox.square(
        dimension: selected ? 26 : 22,
        child: Center(
          child: Text(
            '$number',
            style: theme.textTheme.labelSmall?.copyWith(
              color: Colors.white,
              height: 1,
            ),
          ),
        ),
      ),
    );
  }
}

class _ReplayMarker extends StatelessWidget {
  const _ReplayMarker({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: color,
        shape: BoxShape.circle,
        border: Border.all(color: Colors.white, width: 3),
        boxShadow: [
          BoxShadow(
            color: Theme.of(context).colorScheme.shadow.withValues(alpha: 0.3),
            blurRadius: 4,
            offset: const Offset(0, 1),
          ),
        ],
      ),
      child: const SizedBox.square(dimension: 20),
    );
  }
}
