import 'package:material_ui/material_ui.dart';
import 'package:stride/core/services/platform/url_launcher_service.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/services/activity_replay.dart';

/// Map configuration for one activity: the server-provided raster tile source
/// and optional external vector style, with their attributions.
class ActivityMapStyle {
  const ActivityMapStyle({
    required this.tileServerUrl,
    this.tileAttribution,
    this.vectorStyleUrl,
    this.vectorStyleAttribution,
  });

  final String tileServerUrl;
  final String? tileAttribution;

  /// External vector style URL when the server (or user) configured one. The
  /// active map backend decides whether it can render it; the FlutterMap
  /// fallback uses the raster tile source.
  final String? vectorStyleUrl;
  final String? vectorStyleAttribution;

  bool get hasVectorStyle =>
      vectorStyleUrl != null && vectorStyleUrl!.trim().isNotEmpty;
}

/// The data and callbacks an [ActivityMapBackend] renders.
class ActivityMapRenderModel {
  const ActivityMapRenderModel({
    required this.style,
    required this.route,
    required this.replayController,
    required this.urlLauncher,
    required this.interactive,
    required this.selectedSampleIndex,
    required this.selectedSplitIndex,
    required this.selectedMetric,
    this.onSelectSample,
    this.onActivateSample,
    this.onSelectSplit,
  });

  final ActivityMapStyle style;
  final ActivityRouteModel route;
  final ActivityMapReplayController replayController;
  final UrlLauncherService urlLauncher;
  final bool interactive;
  final int? selectedSampleIndex;
  final int? selectedSplitIndex;
  final RouteGradientMetric? selectedMetric;
  final ValueChanged<int?>? onSelectSample;
  final ValueChanged<int>? onActivateSample;
  final ValueChanged<int>? onSelectSplit;
}

/// The thin seam between the activity map widget and its concrete map engine.
///
/// The shipped default is the `flutter_map` raster fallback. A MapLibre-backed
/// Flutter implementation can implement this interface and receive the same
/// route model, style URLs and callbacks without changing the controls,
/// legend, tooltip, replay or chart wiring.
abstract interface class ActivityMapBackend {
  Widget build(BuildContext context, ActivityMapRenderModel model);
}
