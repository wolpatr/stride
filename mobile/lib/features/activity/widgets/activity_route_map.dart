import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/constants/map_constants.dart';
import 'package:stride/core/constants/ui_constants.dart';
import 'package:stride/core/services/platform/url_launcher_service.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/features/activity/map/activity_map_style.dart';
import 'package:stride/features/activity/map/flutter_map_activity_backend.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/services/gpx_route_parser.dart';
import 'package:stride/features/activity/widgets/activity_stats_formatter_scope.dart';
import 'package:stride/l10n/app_localizations.dart';
import 'package:stride/shared/adaptive/adaptive.dart';

/// The activity detail route map: the route casing, brand line, optional
/// metric gradient, direction chevrons, start/finish and split markers, plus
/// tap/hover sample selection and the replay overlays.
///
/// The drawing itself lives behind [ActivityMapBackend]; the shipped backend
/// is the `flutter_map` raster fallback, which keeps the server-provided tile
/// URL and attribution working.
class ActivityRouteMap extends StatefulWidget {
  const ActivityRouteMap({
    super.key,
    this.route,
    required this.tileServerUrl,
    required this.urlLauncher,
    this.tileAttribution,
    this.height = defaultHeight,
    this.routeModel,
    this.activityType = ActivityType.other,
    this.interactive = false,
    this.selectedSampleIndex,
    this.selectedSplitIndex,
    this.onSelectSample,
    this.onActivateSample,
    this.onSelectSplit,
    this.replayController,
    this.backend = const FlutterMapActivityBackend(),
  }) : assert(
         route != null || routeModel != null,
         'Pass a GPX route or a built route model.',
       );

  /// The preview's height above the details list.
  static const double defaultHeight = 220;

  /// The stored GPX route of a local recording, used when [routeModel] is not
  /// supplied.
  final GpxRoute? route;

  /// The rich route model with samples, splits and gradients.
  final ActivityRouteModel? routeModel;

  /// The activity type, used to format pace or speed in tooltips.
  final ActivityType activityType;

  final String tileServerUrl;

  /// Attribution of a custom tile source; null shows the OpenStreetMap credit.
  final String? tileAttribution;

  /// Opens the attribution link.
  final UrlLauncherService urlLauncher;
  final double height;

  /// Whether the map responds to pan/zoom/tap and shows its map controls.
  final bool interactive;

  /// Controlled selected route sample index, or `null`.
  final int? selectedSampleIndex;

  /// One-based number of the selected split, or `null`.
  final int? selectedSplitIndex;

  /// Reports a hovered or tapped route sample.
  final ValueChanged<int?>? onSelectSample;

  /// Reports a tapped route sample (the caller seeks the replay playhead).
  final ValueChanged<int>? onActivateSample;

  /// Reports a tapped split marker's one-based number.
  final ValueChanged<int?>? onSelectSplit;

  /// Shared replay notifiers; when null the map keeps its own idle one.
  final ActivityMapReplayController? replayController;

  /// The map engine behind the seam; defaults to the `flutter_map` fallback.
  final ActivityMapBackend backend;

  @override
  State<ActivityRouteMap> createState() => _ActivityRouteMapState();
}

class _ActivityRouteMapState extends State<ActivityRouteMap> {
  RouteGradientMetric? _selectedMetric;
  int? _hoverSampleIndex;
  ActivityMapReplayController? _ownedReplay;

  ActivityMapReplayController get _replay =>
      widget.replayController ??
      (_ownedReplay ??= ActivityMapReplayController());

  @override
  void didUpdateWidget(covariant ActivityRouteMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedSplitIndex != widget.selectedSplitIndex ||
        oldWidget.selectedSampleIndex != widget.selectedSampleIndex) {
      _hoverSampleIndex = null;
    }
  }

  @override
  void dispose() {
    _ownedReplay?.dispose();
    super.dispose();
  }

  ActivityRouteModel _fallbackRouteModel(BuildContext context) {
    final route = widget.route;
    if (route == null) {
      return ActivityRouteModel.empty;
    }
    final streams = switch (route.trackSegments) {
      final track? when track.any((segment) => segment.isNotEmpty) =>
        ActivityStreams.fromGpxTrack(track),
      _ => ActivityStreams.syntheticFromSegments(
        route.segments,
        durationMs: math.max(1000, (route.points.length - 1) * 1000),
      ),
    };
    final formatter = context.statsFormatter;
    return buildActivityRouteModel(
      streams: streams,
      activityType: widget.activityType,
      laps: const [],
      units: formatter.system,
      privacy: ActivityMapPrivacy.allVisible,
      isOwner: true,
      formatter: formatter,
      locale: context.numberFormatLocale,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final route = widget.routeModel ?? _fallbackRouteModel(context);
    final availableMetrics = [
      for (final metric in const [
        RouteGradientMetric.pace,
        RouteGradientMetric.speed,
        RouteGradientMetric.hr,
      ])
        if (route.gradients[metric] case final gradient?
            when gradient.bins.isNotEmpty)
          metric,
    ];
    final activeMetric = availableMetrics.contains(_selectedMetric)
        ? _selectedMetric
        : null;
    final activeGradient = activeMetric == null
        ? null
        : route.gradients[activeMetric];
    final style = ActivityMapStyle(
      tileServerUrl: widget.tileServerUrl,
      tileAttribution: widget.tileAttribution,
    );
    final renderModel = ActivityMapRenderModel(
      style: style,
      route: route,
      replayController: _replay,
      urlLauncher: widget.urlLauncher,
      interactive: widget.interactive,
      selectedSampleIndex: widget.selectedSampleIndex,
      selectedSplitIndex: widget.selectedSplitIndex,
      selectedMetric: activeMetric,
      onSelectSample: (index) {
        if (!mounted) {
          return;
        }
        setState(() => _hoverSampleIndex = index);
        widget.onSelectSample?.call(index);
      },
      onActivateSample: (index) {
        widget.onActivateSample?.call(index);
      },
      onSelectSplit: (splitNumber) {
        if (mounted) {
          setState(() => _hoverSampleIndex = null);
        }
        widget.onSelectSplit?.call(splitNumber);
      },
    );

    final tooltip = _buildTooltip(context, l10n, route);
    return ClipRRect(
      borderRadius: BorderRadius.circular(AppThemeTokens.radiusCard),
      child: SizedBox(
        height: widget.height,
        child: Stack(
          fit: StackFit.expand,
          children: [
            Semantics(
              container: true,
              image: true,
              label: l10n.activityRouteMapSemanticsLabel,
              child: widget.backend.build(context, renderModel),
            ),
            if (widget.interactive && availableMetrics.isNotEmpty)
              Positioned(
                top: UIConstants.paddingCompact,
                left: UIConstants.paddingCompact,
                right: 56,
                child: Align(
                  alignment: Alignment.topLeft,
                  child: Wrap(
                    spacing: UIConstants.paddingSmall,
                    runSpacing: UIConstants.paddingSmall,
                    children: [
                      _MapPill(
                        label: l10n.activityMapMetricPlain,
                        selected: activeMetric == null,
                        onTap: () => setState(() => _selectedMetric = null),
                      ),
                      for (final metric in availableMetrics)
                        _MapPill(
                          label: _metricLabel(l10n, metric),
                          selected: activeMetric == metric,
                          onTap: () => setState(() => _selectedMetric = metric),
                        ),
                    ],
                  ),
                ),
              ),
            if (widget.interactive)
              Positioned(
                top: UIConstants.paddingCompact,
                right: UIConstants.paddingCompact,
                child: _MapIconButton(
                  label: l10n.activityMapRecenter,
                  icon: const AdaptiveIcon(
                    materialIcon: Icons.my_location,
                    cupertinoIcon: CupertinoIcons.location,
                    size: 20,
                  ),
                  onTap: _replay.recenter,
                ),
              ),
            if (activeGradient != null && tooltip == null)
              Positioned(
                left: UIConstants.paddingCompact,
                right: UIConstants.paddingCompact,
                bottom: MapAttributionConstants.height + 4,
                child: IgnorePointer(
                  child: Align(
                    alignment: Alignment.bottomLeft,
                    child: _GradientLegend(
                      metricLabel: _metricLabel(l10n, activeGradient.metric),
                      unit: activeGradient.unit,
                      bins: activeGradient.bins,
                    ),
                  ),
                ),
              ),
            if (tooltip != null)
              Positioned(
                left: UIConstants.paddingCompact,
                right: UIConstants.paddingCompact,
                bottom: MapAttributionConstants.height + 4,
                child: IgnorePointer(
                  child: Align(
                    alignment: Alignment.bottomLeft,
                    child: _MapTooltipCard(
                      rows: tooltip,
                      semanticsLabel: l10n.activityMapTooltipSemanticsLabel,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  List<RouteTooltipRow>? _buildTooltip(
    BuildContext context,
    AppLocalizations l10n,
    ActivityRouteModel route,
  ) {
    if (!widget.interactive) {
      return null;
    }
    final formatter = context.statsFormatter;
    final locale = context.numberFormatLocale;
    final hover = _hoverSampleIndex;
    if (hover != null && hover >= 0 && hover < route.samples.length) {
      return buildSampleTooltipRows(
        route.samples[hover],
        activityType: widget.activityType,
        formatter: formatter,
        l10n: l10n,
        locale: locale,
      );
    }
    final selectedSplitNumber = widget.selectedSplitIndex;
    if (selectedSplitNumber != null) {
      final split = route.splits
          .where((split) => split.index == selectedSplitNumber)
          .firstOrNull;
      if (split != null) {
        return buildSplitTooltipRows(
          split,
          activityType: widget.activityType,
          formatter: formatter,
          l10n: l10n,
          locale: locale,
        );
      }
    }
    final selected = widget.selectedSampleIndex;
    if (selected != null && selected >= 0 && selected < route.samples.length) {
      return buildSampleTooltipRows(
        route.samples[selected],
        activityType: widget.activityType,
        formatter: formatter,
        l10n: l10n,
        locale: locale,
      );
    }
    return null;
  }

  String _metricLabel(AppLocalizations l10n, RouteGradientMetric metric) {
    return switch (metric) {
      RouteGradientMetric.pace => l10n.activityStreamsPace,
      RouteGradientMetric.speed => l10n.activityStreamsSpeed,
      RouteGradientMetric.hr => l10n.activityStreamsHeartRate,
    };
  }
}

class _MapPill extends StatelessWidget {
  const _MapPill({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      onTap: onTap,
      excludeSemantics: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(
            minHeight: kMinInteractiveDimension,
            minWidth: kMinInteractiveDimension,
          ),
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: selected
                  ? colors.primary
                  : colors.surface.withValues(alpha: 0.88),
              borderRadius: BorderRadius.circular(AppThemeTokens.radiusCard),
              border: Border.all(color: colors.outlineVariant),
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: UIConstants.paddingCompact,
                vertical: UIConstants.paddingSmall,
              ),
              child: Center(
                widthFactor: 1,
                child: Text(
                  label,
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: selected ? colors.onPrimary : colors.onSurface,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _MapIconButton extends StatelessWidget {
  const _MapIconButton({
    required this.label,
    required this.icon,
    required this.onTap,
  });

  final String label;
  final Widget icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      button: true,
      label: label,
      onTap: onTap,
      excludeSemantics: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: SizedBox.square(
          dimension: kMinInteractiveDimension,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: colors.surface.withValues(alpha: 0.88),
              shape: BoxShape.circle,
              border: Border.all(color: colors.outlineVariant),
            ),
            child: Center(child: icon),
          ),
        ),
      ),
    );
  }
}

class _GradientLegend extends StatelessWidget {
  const _GradientLegend({
    required this.metricLabel,
    required this.unit,
    required this.bins,
  });

  final String metricLabel;
  final String unit;
  final List<RouteGradientBin> bins;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: l10n.activityMapLegendSemanticsLabel,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: colors.surface.withValues(alpha: 0.9),
          borderRadius: BorderRadius.circular(AppThemeTokens.radiusInput),
          border: Border.all(color: colors.outlineVariant),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: UIConstants.paddingCompact,
            vertical: UIConstants.paddingSmall,
          ),
          child: Wrap(
            spacing: UIConstants.paddingCompact,
            runSpacing: UIConstants.paddingSmall,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                l10n.activityMapLegendTitle(metricLabel, unit),
                style: theme.textTheme.labelSmall?.copyWith(
                  color: colors.onSurface,
                ),
              ),
              for (final bin in bins)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DecoratedBox(
                      decoration: BoxDecoration(
                        color: bin.color,
                        shape: BoxShape.circle,
                      ),
                      child: const SizedBox.square(dimension: 10),
                    ),
                    const SizedBox(width: 4),
                    Text(
                      bin.label,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: colors.onSurfaceVariant,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MapTooltipCard extends StatelessWidget {
  const _MapTooltipCard({required this.rows, required this.semanticsLabel});

  final List<RouteTooltipRow> rows;
  final String semanticsLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      liveRegion: true,
      label: semanticsLabel,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 300),
        child: DecoratedBox(
          key: const ValueKey('activityMapTooltip'),
          decoration: BoxDecoration(
            color: colors.surface.withValues(alpha: 0.94),
            borderRadius: BorderRadius.circular(AppThemeTokens.radiusInput),
            border: Border.all(color: colors.outlineVariant),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: UIConstants.paddingCompact,
              vertical: UIConstants.paddingSmall,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final row in rows)
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        row.label,
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: colors.onSurfaceVariant,
                        ),
                      ),
                      const SizedBox(width: UIConstants.paddingCompact),
                      Flexible(
                        child: Text(
                          row.value,
                          style: theme.textTheme.labelSmall?.copyWith(
                            color: colors.onSurface,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ),
                    ],
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
