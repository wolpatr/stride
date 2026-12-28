import 'dart:async';
import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/constants/ui_constants.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/core/services/platform/url_launcher_service.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/core/theme/brand_colors.dart';
import 'package:stride/core/utils/dialog_utils.dart';
import 'package:stride/features/activity/controllers/local_activity_history_controller.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/models/local_activity_record.dart';
import 'package:stride/features/activity/models/recording_lap.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/features/activity/services/activity_streams_service.dart';
import 'package:stride/features/activity/services/gpx_route_parser.dart';
import 'package:stride/features/activity/widgets/activity_details_laps.dart';
import 'package:stride/features/activity/widgets/activity_details_summary.dart';
import 'package:stride/features/activity/widgets/activity_replay_panel.dart';
import 'package:stride/features/activity/widgets/activity_route_charts.dart';
import 'package:stride/features/activity/widgets/activity_route_map.dart';
import 'package:stride/features/activity/widgets/activity_stats_formatter_scope.dart';
import 'package:stride/features/activity/widgets/local_activity_delete_dialog.dart';
import 'package:stride/l10n/app_localizations.dart';
import 'package:stride/shared/adaptive/adaptive.dart';
import 'package:stride/shared/layout/readable_content.dart';
import 'package:stride/shared/state/owned_controllers.dart';

class ActivityDetailsScreen extends StatefulWidget {
  const ActivityDetailsScreen({
    super.key,
    required this.recordId,
    required this.urlLauncher,
    this.controller,
    this.createController,
    this.tileServerUrlProvider,
    this.tileAttributionProvider,
    this.vectorStyleUrlProvider,
    this.vectorStyleAttributionProvider,
    this.activityStreamsService,
    this.embedded = false,
    this.onDeleted,
  }) : assert(
         controller != null || createController != null,
         'Pass a controller or a factory for one.',
       );

  final String recordId;

  /// Opens the route preview map's attribution link.
  final UrlLauncherService urlLauncher;

  /// The history screen's controller, so a record opened from there stays in
  /// sync with the list. Otherwise one is built with [createController] and
  /// owned by this screen.
  final LocalActivityHistoryController? controller;
  final LocalActivityHistoryController Function()? createController;

  /// Supplies the tile-server URL for the route map. When null, the map is not
  /// shown (e.g. in tests that do not exercise the map).
  final Future<String> Function()? tileServerUrlProvider;

  /// Resolves the attribution of a custom tile source; null for OpenStreetMap.
  final Future<String?> Function()? tileAttributionProvider;

  /// Resolves the server-provided external vector style URL and attribution.
  final Future<String?> Function()? vectorStyleUrlProvider;
  final Future<String?> Function()? vectorStyleAttributionProvider;

  /// Reads bounded streams and laps of an uploaded record from the API.
  final ActivityStreamsService? activityStreamsService;

  /// Whether this is the details pane beside the history list rather than a
  /// page of its own: it then has no navigation bar of its own.
  final bool embedded;

  /// Called once the record is deleted. When null, the page pops instead.
  final VoidCallback? onDeleted;

  @override
  State<ActivityDetailsScreen> createState() => _ActivityDetailsScreenState();
}

class _ActivityDetailsScreenState extends State<ActivityDetailsScreen>
    with OwnedControllers {
  late final LocalActivityHistoryController _controller;
  Future<_ActivityMapData?>? _mapDataFuture;
  String? _mapDataKey;
  Future<List<RecordingLap>>? _lapsFuture;
  String? _lapsRecordId;

  final GlobalKey<ActivityReplayPanelState> _replayKey = GlobalKey();
  final ActivityMapReplayController _replayController =
      ActivityMapReplayController();

  ActivityRouteModel? _cachedRouteModel;
  Object? _cachedRouteSource;
  ActivityType? _cachedRouteType;
  MeasurementSystem? _cachedRouteUnits;
  String? _cachedRouteLocale;

  int? _selectedSampleIndex;
  int? _selectedSplitIndex;
  bool _replayEngaged = false;
  double _replayElapsedMs = 0;
  RouteChartBasis? _chartBasis;

  @override
  void initState() {
    super.initState();
    _controller = registerController(
      widget.controller,
      () => widget.createController!(),
    );
    if (widget.controller == null) {
      unawaited(_controller.loadRecord(widget.recordId));
    }
  }

  @override
  void didUpdateWidget(ActivityDetailsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.recordId != widget.recordId) {
      _mapDataFuture = null;
      _mapDataKey = null;
      _lapsFuture = null;
      _lapsRecordId = null;
      _cachedRouteModel = null;
      _cachedRouteSource = null;
      _selectedSampleIndex = null;
      _selectedSplitIndex = null;
      _replayEngaged = false;
      _replayElapsedMs = 0;
      _chartBasis = null;
    }
  }

  @override
  void dispose() {
    _replayController.dispose();
    super.dispose();
  }

  Future<void> _retry(LocalActivityRecord record) async {
    try {
      await _controller.retryUpload(record.id);
    } catch (error) {
      if (!mounted) {
        return;
      }
      await DialogUtils.showErrorDialog(context, error);
    }
  }

  /// Shares the activity file. [origin] is the tapped control's rect in global
  /// coordinates, which the share popover points at on a tablet or an
  /// unfolded foldable.
  Future<void> _export(LocalActivityRecord record, Rect origin) async {
    final l10n = AppLocalizations.of(context)!;
    try {
      await _controller.exportActivityFile(
        record.id,
        subject: l10n.activityExportFileSubject,
        sharePositionOrigin: origin,
      );
    } catch (error) {
      if (!mounted) {
        return;
      }
      await DialogUtils.showErrorDialog(context, error);
    }
  }

  Future<void> _delete(LocalActivityRecord record) async {
    final deleted = await confirmAndDeleteLocalActivity(
      context,
      _controller,
      record.id,
    );
    if (!mounted || !deleted) {
      return;
    }
    if (widget.onDeleted case final onDeleted?) {
      onDeleted();
    } else {
      Navigator.pop(context);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;

    final body = AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final record = _controller.recordById(widget.recordId);
        if (_controller.isLoading && record == null) {
          return const Center(child: AdaptiveLoadingIndicator());
        }
        if (record == null) {
          return _DetailsMessage(message: l10n.activityHistoryDetailsMissing);
        }

        return FutureBuilder<_ActivityMapData?>(
          future: _mapDataFor(record),
          builder: (context, snapshot) {
            final mapData = snapshot.data;
            final formatter = context.statsFormatter;
            final locale = context.numberFormatLocale;
            final routeModel = mapData == null
                ? null
                : _routeModelFor(mapData, record, formatter, locale);
            final activeSplitNumber = _activeSplitNumber(routeModel);
            final replayPanel = mapData == null || routeModel == null
                ? null
                : _replayPanel(record, routeModel);
            final chartCard = mapData == null || routeModel == null
                ? null
                : _chartCard(
                    context,
                    record: record,
                    routeModel: routeModel,
                    formatter: formatter,
                  );
            final details = [
              ActivityDetailsSummary(record: record, controller: _controller),
              if (replayPanel != null) ...[
                const SizedBox(height: UIConstants.paddingStandard),
                replayPanel,
              ],
              const SizedBox(height: UIConstants.paddingStandard),
              FutureBuilder<List<RecordingLap>>(
                future: _lapsFor(record),
                builder: (context, snapshot) => switch (snapshot.data) {
                  final laps? when laps.isNotEmpty => Padding(
                    padding: const EdgeInsets.only(
                      bottom: UIConstants.paddingStandard,
                    ),
                    child: ActivityDetailsLaps(
                      laps: laps,
                      activityType: record.activityType,
                      activeLapNumber: activeSplitNumber,
                      onLapTap: routeModel == null
                          ? null
                          : (lapNumber) => _onLapTap(routeModel, lapNumber),
                    ),
                  ),
                  _ => const SizedBox.shrink(),
                },
              ),
              FutureBuilder<bool>(
                future: _controller.hasActivityFile(record),
                builder: (context, snapshot) {
                  return _ActionsSection(
                    record: record,
                    isBusy: _controller.isBusy(record.id),
                    onRetry:
                        record.uploadStatus ==
                            LocalActivityUploadStatus.uploaded
                        ? null
                        : () => _retry(record),
                    onExport: (snapshot.data ?? false)
                        ? (origin) => _export(record, origin)
                        : null,
                    onDelete: () => _delete(record),
                  );
                },
              ),
              if (chartCard != null) ...[
                const SizedBox(height: UIConstants.paddingStandard),
                chartCard,
              ],
            ];
            return LayoutBuilder(
              builder: (context, constraints) => _layout(
                context,
                width: constraints.maxWidth,
                record: record,
                mapData: mapData,
                routeModel: routeModel,
                details: details,
              ),
            );
          },
        );
      },
    );
    if (widget.embedded) {
      return body;
    }
    return AdaptiveScaffold(
      title: l10n.activityHistoryDetailsTitle,
      body: body,
    );
  }

  /// The route map above the details, or on a wide window the route map
  /// filling one column beside the details.
  Widget _layout(
    BuildContext context, {
    required double width,
    required LocalActivityRecord record,
    required _ActivityMapData? mapData,
    required ActivityRouteModel? routeModel,
    required List<Widget> details,
  }) {
    // As a pane, leave the route's primary scroll controller (status bar tap
    // to scroll to top, keyboard paging) to the history list: the controller
    // supports one scroll view at a time.
    final primary = widget.embedded ? false : null;
    if (mapData == null || width < UIConstants.twoPaneMinWidth) {
      return ListView(
        primary: primary,
        padding: readableContentPadding(context),
        children: [
          if (mapData != null)
            Padding(
              padding: const EdgeInsets.only(
                bottom: UIConstants.paddingStandard,
              ),
              child: _routeMap(context, record, mapData, routeModel),
            ),
          ...details,
        ],
      );
    }
    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: Padding(
            padding: const EdgeInsets.all(UIConstants.paddingStandard),
            child: LayoutBuilder(
              builder: (context, constraints) => _routeMap(
                context,
                record,
                mapData,
                routeModel,
                height: constraints.maxHeight,
              ),
            ),
          ),
        ),
        SizedBox(
          width: UIConstants.listPaneWidth,
          child: ListView(
            primary: primary,
            padding: readableContentPaddingFor(UIConstants.listPaneWidth),
            children: details,
          ),
        ),
      ],
    );
  }

  Widget _routeMap(
    BuildContext context,
    LocalActivityRecord record,
    _ActivityMapData mapData,
    ActivityRouteModel? routeModel, {
    double? height,
  }) {
    final route = routeModel ?? ActivityRouteModel.empty;
    return ActivityRouteMap(
      route: mapData.localRoute,
      routeModel: route,
      activityType: record.activityType,
      tileServerUrl: mapData.tileServerUrl,
      tileAttribution: mapData.tileAttribution,
      vectorStyleUrl: mapData.vectorStyleUrl,
      vectorStyleAttribution: mapData.vectorStyleAttribution,
      urlLauncher: widget.urlLauncher,
      height: height ?? ActivityRouteMap.defaultHeight,
      interactive: true,
      selectedSampleIndex: _selectedSampleIndex,
      selectedSplitIndex: _selectedSplitNumber(routeModel),
      replayController: _replayController,
      onSelectSample: _onMapSelectSample,
      onActivateSample: (index) => _onMapActivateSample(route, index),
      onSelectSplit: (splitNumber) => _onMapSelectSplit(route, splitNumber),
    );
  }

  Widget? _replayPanel(
    LocalActivityRecord record,
    ActivityRouteModel routeModel,
  ) {
    if (routeModel.samples.length < 2) {
      return null;
    }
    return ActivityReplayPanel(
      key: _replayKey,
      activityId: record.id,
      route: routeModel,
      activityType: record.activityType,
      driver: _replayController,
      onPlayhead: _onReplayPlayhead,
    );
  }

  Widget? _chartCard(
    BuildContext context, {
    required LocalActivityRecord record,
    required ActivityRouteModel routeModel,
    required ActivityStatsFormatter formatter,
  }) {
    if (routeModel.samples.length < 2) {
      return null;
    }
    final l10n = AppLocalizations.of(context)!;
    final locale = context.numberFormatLocale;
    final bases = routeModel.hasChartDistance
        ? const [RouteChartBasis.distance, RouteChartBasis.time]
        : const [RouteChartBasis.time];
    final basis = bases.contains(_chartBasis) ? _chartBasis! : bases.first;
    final activeSplitIndex =
        _selectedSplitIndex ??
        (_replayEngaged
            ? currentSplitIndex(routeModel, _replayElapsedMs)
            : null);
    final double? selectedX;
    if (_replayEngaged) {
      selectedX = replayChartX(
        routeModel,
        _replayElapsedMs,
        basis,
        record.activityType,
        formatter.system,
      );
    } else if (_selectedSplitIndex != null) {
      selectedX = chartXForSplit(
        routeModel,
        _selectedSplitIndex,
        basis,
        record.activityType,
        formatter.system,
      );
    } else {
      selectedX = chartXForSample(
        routeModel,
        _selectedSampleIndex,
        basis,
        record.activityType,
        formatter.system,
      );
    }
    final hasElevation = routeModel.samples.any(
      (sample) => sample.elevation != null && sample.elevation!.isFinite,
    );
    final hasSplitsChart =
        buildSplitsChartData(
          routeModel,
          activityType: record.activityType,
          formatter: formatter,
          locale: locale,
        ) !=
        null;
    if (!hasElevation && !hasSplitsChart) {
      return null;
    }
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final brandColors = BrandColors.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(AppThemeTokens.radiusCard),
        border: Border.all(color: brandColors.hairline),
      ),
      child: Padding(
        padding: const EdgeInsets.all(UIConstants.paddingStandard),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (hasElevation && bases.length > 1) ...[
              Wrap(
                spacing: UIConstants.paddingSmall,
                runSpacing: UIConstants.paddingSmall,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    l10n.activityChartBasisLabel,
                    style: theme.textTheme.labelSmall,
                  ),
                  for (final option in bases)
                    Semantics(
                      button: true,
                      selected: basis == option,
                      child: AdaptiveButton(
                        label: option == RouteChartBasis.distance
                            ? l10n.activityChartBasisDistance
                            : l10n.activityChartBasisTime,
                        variant: basis == option
                            ? AdaptiveButtonVariant.primary
                            : AdaptiveButtonVariant.secondary,
                        onPressed: () => setState(() => _chartBasis = option),
                      ),
                    ),
                ],
              ),
              const SizedBox(height: UIConstants.paddingCompact),
            ],
            if (hasElevation)
              ActivityElevationChart(
                route: routeModel,
                activityType: record.activityType,
                basis: basis,
                selectedX: selectedX,
                onSeekX: (x) =>
                    _onElevationSeekX(routeModel, x, basis, record, formatter),
              ),
            if (hasElevation && hasSplitsChart)
              const SizedBox(height: UIConstants.paddingStandard),
            if (hasSplitsChart)
              ActivitySplitsChart(
                route: routeModel,
                activityType: record.activityType,
                selectedSplitIndex: activeSplitIndex,
                onSelectSplit: (index) =>
                    _onSelectSplitIndex(routeModel, index),
              ),
          ],
        ),
      ),
    );
  }

  int? _selectedSplitNumber(ActivityRouteModel? routeModel) {
    final index = _selectedSplitIndex;
    if (routeModel == null || index == null) {
      return null;
    }
    if (index < 0 || index >= routeModel.splits.length) {
      return null;
    }
    return routeModel.splits[index].index;
  }

  int? _activeSplitNumber(ActivityRouteModel? routeModel) {
    if (routeModel == null) {
      return null;
    }
    final index =
        _selectedSplitIndex ??
        (_replayEngaged
            ? currentSplitIndex(routeModel, _replayElapsedMs)
            : null);
    if (index == null || index < 0 || index >= routeModel.splits.length) {
      return null;
    }
    return routeModel.splits[index].index;
  }

  void _onReplayPlayhead(ReplayPlayhead update) {
    if (!mounted) {
      return;
    }
    setState(() {
      _replayEngaged = true;
      _replayElapsedMs = update.elapsedMs;
      if (update.source == ReplaySeekSource.user) {
        _selectedSampleIndex = update.sampleIndex;
        _selectedSplitIndex = update.splitIndex;
      }
    });
  }

  void _seekReplay(
    ActivityRouteModel routeModel,
    double elapsedMs,
    ReplaySeekSource source,
  ) {
    final state = _replayKey.currentState;
    if (state != null) {
      state.seekToElapsed(elapsedMs, source: source);
      return;
    }
    setState(() {
      _replayEngaged = true;
      _replayElapsedMs = elapsedMs;
      if (source == ReplaySeekSource.user) {
        final located = locateReplaySample(
          routeModel.samples,
          elapsedMs,
          breaks: routeModel.breaks,
        );
        if (located != null) {
          _selectedSampleIndex = located.index;
          _selectedSplitIndex = currentSplitIndex(routeModel, elapsedMs);
        }
      }
    });
  }

  void _onMapSelectSample(int? index) {
    setState(() {
      _selectedSampleIndex = index;
      _selectedSplitIndex = null;
    });
  }

  void _onMapActivateSample(ActivityRouteModel routeModel, int index) {
    if (index < 0 || index >= routeModel.samples.length) {
      return;
    }
    setState(() {
      _selectedSampleIndex = index;
      _selectedSplitIndex = null;
    });
    _seekReplay(
      routeModel,
      routeModel.samples[index].offsetMs.toDouble(),
      ReplaySeekSource.external,
    );
  }

  void _onMapSelectSplit(ActivityRouteModel routeModel, int? splitNumber) {
    if (splitNumber == null) {
      setState(() => _selectedSplitIndex = null);
      return;
    }
    final index = routeModel.splits.indexWhere(
      (split) => split.index == splitNumber,
    );
    if (index < 0) {
      return;
    }
    _onSelectSplitIndex(routeModel, index);
  }

  void _onSelectSplitIndex(ActivityRouteModel routeModel, int index) {
    if (index < 0 || index >= routeModel.splits.length) {
      return;
    }
    final split = routeModel.splits[index];
    setState(() {
      _selectedSplitIndex = index;
      _selectedSampleIndex = split.sampleIndex;
    });
    _seekReplay(
      routeModel,
      split.elapsedSeconds * 1000,
      ReplaySeekSource.external,
    );
  }

  void _onLapTap(ActivityRouteModel routeModel, int lapNumber) {
    final index = routeModel.splits.indexWhere(
      (split) => split.index == lapNumber,
    );
    if (index < 0) {
      return;
    }
    _onSelectSplitIndex(routeModel, index);
  }

  void _onElevationSeekX(
    ActivityRouteModel routeModel,
    double x,
    RouteChartBasis basis,
    LocalActivityRecord record,
    ActivityStatsFormatter formatter,
  ) {
    final sampleIndex = nearestSampleForChartX(
      routeModel,
      x,
      basis,
      record.activityType,
      formatter.system,
    );
    if (sampleIndex == null ||
        sampleIndex < 0 ||
        sampleIndex >= routeModel.samples.length) {
      return;
    }
    setState(() {
      _selectedSampleIndex = sampleIndex;
      _selectedSplitIndex = null;
    });
    _seekReplay(
      routeModel,
      routeModel.samples[sampleIndex].offsetMs.toDouble(),
      ReplaySeekSource.external,
    );
  }

  /// Memoizes the route data load per record so scrolling and controller
  /// notifications do not re-read and re-parse the file or re-fetch streams on
  /// every rebuild. The key includes the upload status and server activity id
  /// so the data re-evaluates after upload or cleanup.
  Future<_ActivityMapData?> _mapDataFor(LocalActivityRecord record) {
    final key =
        '${record.id}:${record.uploadStatus.name}:${record.serverActivityId ?? ''}';
    if (_mapDataKey != key || _mapDataFuture == null) {
      _mapDataKey = key;
      _mapDataFuture = _loadMapData(record);
    }
    return _mapDataFuture!;
  }

  /// Memoizes the laps per record: they are stored once, when the recording
  /// is saved, so rebuilds need not read them again.
  Future<List<RecordingLap>> _lapsFor(LocalActivityRecord record) {
    if (_lapsRecordId != record.id || _lapsFuture == null) {
      _lapsRecordId = record.id;
      _lapsFuture = _controller.loadLaps(record);
    }
    return _lapsFuture!;
  }

  ActivityRouteModel _routeModelFor(
    _ActivityMapData data,
    LocalActivityRecord record,
    ActivityStatsFormatter formatter,
    String locale,
  ) {
    if (_cachedRouteModel != null &&
        identical(_cachedRouteSource, data) &&
        _cachedRouteType == record.activityType &&
        _cachedRouteUnits == formatter.system &&
        _cachedRouteLocale == locale) {
      return _cachedRouteModel!;
    }
    final model = buildActivityRouteModel(
      streams: data.streams,
      activityType: record.activityType,
      laps: data.laps,
      units: formatter.system,
      privacy: data.privacy,
      isOwner: data.isOwner,
      formatter: formatter,
      locale: locale,
    );
    _cachedRouteSource = data;
    _cachedRouteType = record.activityType;
    _cachedRouteUnits = formatter.system;
    _cachedRouteLocale = locale;
    _cachedRouteModel = model;
    return model;
  }

  Future<_ActivityMapData?> _loadMapData(LocalActivityRecord record) async {
    final provider = widget.tileServerUrlProvider;
    if (provider == null) {
      return null;
    }
    final streamsService = widget.activityStreamsService;
    final serverActivityId = record.serverActivityId;
    ActivityStreams? remoteStreams;
    List<ActivityLap>? remoteLaps;
    if (streamsService != null &&
        serverActivityId != null &&
        serverActivityId.isNotEmpty) {
      try {
        final results = await Future.wait<Object?>([
          streamsService.fetchStreams(
            serverActivityId,
            expectedOrigin: record.connectionOrigin,
            expectedProfileId: record.connectionProfileId,
          ),
          streamsService.fetchLaps(
            serverActivityId,
            expectedOrigin: record.connectionOrigin,
            expectedProfileId: record.connectionProfileId,
          ),
        ]);
        remoteStreams = results[0]! as ActivityStreams;
        remoteLaps = results[1]! as List<ActivityLap>;
      } catch (_) {
        remoteStreams = null;
        remoteLaps = null;
      }
    }

    GpxRoute? localRoute;
    ActivityStreams? streams;
    List<ActivityLap> laps = const [];
    final hasRemotePositions =
        remoteStreams != null &&
        !remoteStreams.isEmpty &&
        remoteStreams.latitude != null &&
        remoteStreams.longitude != null &&
        _hasAnyPosition(remoteStreams);
    if (hasRemotePositions) {
      streams = remoteStreams;
      laps = remoteLaps ?? const [];
    } else {
      localRoute = await _controller.loadRoute(record);
      if (localRoute == null) {
        return null;
      }
      final track = localRoute.trackSegments;
      streams = track != null && track.any((segment) => segment.isNotEmpty)
          ? ActivityStreams.fromGpxTrack(track)
          : ActivityStreams.syntheticFromSegments(
              localRoute.segments,
              durationMs: math.max(
                1000,
                record.elapsedDurationSeconds > 0
                    ? record.elapsedDurationSeconds * 1000
                    : (localRoute.points.length - 1) * 1000,
              ),
            );
      // Local recordings use distance-based automatic splits for the map;
      // the stored manual laps stay listed below. Remote streams use the
      // server's laps when available.
      laps = const [];
    }

    final tileServerUrl = await provider();
    final tileAttribution =
        await (widget.tileAttributionProvider?.call() ??
            Future<String?>.value());
    final vectorStyleUrl =
        await (widget.vectorStyleUrlProvider?.call() ??
            Future<String?>.value());
    final vectorStyleAttribution =
        await (widget.vectorStyleAttributionProvider?.call() ??
            Future<String?>.value());
    return _ActivityMapData(
      localRoute: localRoute,
      streams: streams,
      laps: laps,
      tileServerUrl: tileServerUrl,
      tileAttribution: tileAttribution,
      vectorStyleUrl: vectorStyleUrl,
      vectorStyleAttribution: vectorStyleAttribution,
      privacy: ActivityMapPrivacy.allVisible,
      isOwner: true,
    );
  }

  static bool _hasAnyPosition(ActivityStreams streams) {
    final lat = streams.latitude;
    final lng = streams.longitude;
    if (lat == null || lng == null) {
      return false;
    }
    final count = math.min(
      math.min(lat.length, lng.length),
      streams.offsetsMs.length,
    );
    for (var i = 0; i < count; i++) {
      final latitude = lat[i];
      final longitude = lng[i];
      if (latitude != null &&
          longitude != null &&
          latitude.isFinite &&
          longitude.isFinite) {
        return true;
      }
    }
    return false;
  }
}

class _DetailsMessage extends StatelessWidget {
  const _DetailsMessage({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(UIConstants.paddingStandard),
        child: Text(message, textAlign: TextAlign.center),
      ),
    );
  }
}

class _ActivityMapData {
  const _ActivityMapData({
    required this.localRoute,
    required this.streams,
    required this.laps,
    required this.tileServerUrl,
    this.tileAttribution,
    this.vectorStyleUrl,
    this.vectorStyleAttribution,
    this.privacy = ActivityMapPrivacy.allVisible,
    this.isOwner = true,
  });

  final GpxRoute? localRoute;
  final ActivityStreams? streams;
  final List<ActivityLap> laps;
  final String tileServerUrl;
  final String? tileAttribution;
  final String? vectorStyleUrl;
  final String? vectorStyleAttribution;
  final ActivityMapPrivacy privacy;
  final bool isOwner;
}

class _ActionsSection extends StatelessWidget {
  const _ActionsSection({
    required this.record,
    required this.isBusy,
    required this.onRetry,
    required this.onExport,
    required this.onDelete,
  });

  final LocalActivityRecord record;
  final bool isBusy;
  final VoidCallback? onRetry;

  /// Shares the activity file, given the export control's rect in global
  /// coordinates.
  final ValueChanged<Rect>? onExport;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;

    return AdaptiveListSection(
      header: l10n.activityHistoryActions,
      children: [
        if (isBusy)
          const Padding(
            padding: EdgeInsets.all(UIConstants.paddingStandard),
            child: Center(child: AdaptiveLoadingIndicator()),
          )
        else ...[
          if (onRetry != null)
            AdaptiveListTile(
              leading: const AdaptiveIcon(
                materialIcon: Icons.refresh,
                cupertinoIcon: CupertinoIcons.refresh,
              ),
              title: l10n.activityRetryUpload,
              onTap: onRetry,
            ),
          if (onExport case final onExport?)
            Builder(
              builder: (tileContext) => AdaptiveListTile(
                leading: const AdaptiveIcon(
                  materialIcon: Icons.ios_share,
                  cupertinoIcon: CupertinoIcons.share,
                ),
                title: l10n.activityExportFile,
                onTap: () => onExport(_globalRectOf(tileContext)),
              ),
            ),
          AdaptiveListTile(
            leading: const AdaptiveIcon(
              materialIcon: Icons.delete_outline,
              cupertinoIcon: CupertinoIcons.delete,
            ),
            title: l10n.activityDeleteLocal,
            destructive: true,
            onTap: onDelete,
          ),
        ],
      ],
    );
  }
}

/// The rect [context]'s widget occupies, in global coordinates.
Rect _globalRectOf(BuildContext context) {
  final box = context.findRenderObject()! as RenderBox;
  return box.localToGlobal(Offset.zero) & box.size;
}
