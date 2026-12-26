import type { ChartRenderOptions } from '@/composables/useChartProvider'
import type {
  GeoPoint,
  MapActivityRoute,
  MapGradient,
  MapGradientBin,
  MapGradientMetric,
  MapGradientSegment,
  MapSample,
  MapSplit,
} from '@/composables/useMapProvider'
import type { UnitKey } from '@/i18n'

import type { Activity, ActivityLap, ActivityStreams, ActivityType } from '../types'

import { themeColor } from '@/lib/themeColor'
import { formatFixed, formatNumber } from '@/utils/formatNumber'

import { activityTypeUsesPace } from './activityType'
import {
  distanceToDisplay,
  formatDistance,
  formatElevation,
  formatHmsDuration,
  formatPace,
  formatPaceClock,
  formatSpeed,
  paceToDisplaySeconds,
  paceUnitLabel,
  speedToDisplay,
  speedUnitLabel,
  type FormattedMetric,
  type Units,
} from './format'
import { canViewField } from './privacy'
import { gapThresholdMs, paceThresholdSeconds } from './streams'

/** Number of perceptual bins in a route metric gradient. */
export const GRADIENT_BIN_COUNT = 6
/** Palette for the metric gradient, ordered from the calmest to the hottest colour. */
const GRADIENT_PALETTE = [
  themeColor('--color-info'),
  themeColor('--color-brand'),
  themeColor('--color-goal'),
  themeColor('--color-effort'),
  themeColor('--color-hr-zone-4'),
  themeColor('--color-hr'),
] as const

/** A formatted tooltip row of a route sample or split. */
export interface RouteTooltipRow {
  /** i18n key of the row label. */
  labelKey: string
  /** Formatted value, unit included. */
  value: string
}

/** Computes the haversine distance in metres between two points. */
function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const radius = 6_371_000
  const toRad = Math.PI / 180
  const dLat = (b.lat - a.lat) * toRad
  const dLng = (b.lng - a.lng) * toRad
  const lat1 = a.lat * toRad
  const lat2 = b.lat * toRad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * radius * Math.asin(Math.sqrt(h))
}

/** Returns a finite channel value at an index, or `null`. */
function finiteAt(channel: (number | null)[] | null | undefined, index: number): number | null {
  const value = channel?.[index]
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null
}

/** Formats a metric with its unit for a tooltip row. */
function withUnit(metric: FormattedMetric, unitLabel: (unit: UnitKey) => string): string {
  return metric.value === '--' || metric.unit === null
    ? metric.value
    : `${metric.value} ${unitLabel(metric.unit)}`
}

/** Quantile of a sorted numeric array. */
function quantile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) {
    return Number.NaN
  }
  const pos = (sorted.length - 1) * fraction
  const lower = Math.floor(pos)
  const upper = Math.min(lower + 1, sorted.length - 1)
  const weight = pos - lower
  return (
    (sorted[lower] ?? Number.NaN) +
    ((sorted[upper] ?? Number.NaN) - (sorted[lower] ?? Number.NaN)) * weight
  )
}

/** Whether a pace is plausible enough for the route gradient (slower than the pace threshold is noise). */
function plausiblePace(secondsPerMeter: number, type: ActivityType, units: Units): boolean {
  return (
    secondsPerMeter > 0 &&
    paceToDisplaySeconds(secondsPerMeter, type, units) <= paceThresholdSeconds(type, units)
  )
}

/** Chooses roughly equal-count bins and builds the gradient segments for one metric. */
function buildGradient(
  metric: MapGradientMetric,
  samples: readonly MapSample[],
  values: readonly (number | null)[],
  breaks: readonly number[],
  format: (value: number) => string,
  unit: string,
): MapGradient | null {
  const valid = values.filter((value): value is number => value !== null && Number.isFinite(value))
  if (valid.length < 2) {
    return null
  }
  const sorted = [...valid].sort((a, b) => a - b)
  const min = sorted[0]!
  const max = sorted[sorted.length - 1]!
  const innerEdges: number[] = []
  for (let step = 1; step < GRADIENT_BIN_COUNT; step += 1) {
    const edge = quantile(sorted, step / GRADIENT_BIN_COUNT)
    const previous = innerEdges[innerEdges.length - 1] ?? min
    if (edge > previous && edge < max) {
      innerEdges.push(edge)
    }
  }
  const binCount = innerEdges.length + 1
  const edges = [min, ...innerEdges, max]
  const colorFor = (bin: number): string => {
    if (binCount === 1) {
      return GRADIENT_PALETTE[Math.floor(GRADIENT_PALETTE.length / 2)]!
    }
    const paletteBin = metric === 'pace' ? binCount - 1 - bin : bin
    const paletteIndex = Math.round((paletteBin * (GRADIENT_PALETTE.length - 1)) / (binCount - 1))
    return GRADIENT_PALETTE[paletteIndex] ?? GRADIENT_PALETTE[0]!
  }
  const bins: MapGradientBin[] = Array.from({ length: binCount }, (_, bin) => ({
    min: edges[bin] ?? min,
    max: edges[bin + 1] ?? max,
    label: `${format(edges[bin] ?? min)}–${format(edges[bin + 1] ?? max)}`,
    color: colorFor(bin),
  }))
  const binOf = (value: number): number => {
    let bin = 0
    while (bin < innerEdges.length && value > innerEdges[bin]!) {
      bin += 1
    }
    return bin
  }
  const segments: MapGradientSegment[] = []
  const starts = breaks.length > 0 ? breaks : [0]
  starts.forEach((start, index) => {
    const end = starts[index + 1] ?? samples.length
    let current: MapGradientSegment | null = null
    for (let i = start; i < end; i += 1) {
      const sample = samples[i]
      const value = values[i]
      if (!sample || value === null || value === undefined || !Number.isFinite(value)) {
        if (current && current.points.length >= 2) {
          segments.push(current)
        }
        current = null
        continue
      }
      const bin = binOf(value)
      if (!current || current.bin !== bin) {
        let startPoints: GeoPoint[] = []
        if (current) {
          if (current.points.length >= 2) {
            segments.push(current)
          }
          const lastPoint = current.points[current.points.length - 1]
          if (lastPoint) {
            startPoints = [{ lat: lastPoint.lat, lng: lastPoint.lng }]
          }
        }
        current = { bin, points: startPoints }
      }
      current.points.push({ lat: sample.lat, lng: sample.lng })
    }
    if (current && current.points.length >= 2) {
      segments.push(current)
    }
  })
  if (segments.length === 0) {
    return null
  }
  return { metric, segments, bins, unit }
}

/** Locates the route position at a cumulative distance, interpolating between samples. */
function locateAtDistance(
  samples: readonly MapSample[],
  target: number,
): { sampleIndex: number; point: GeoPoint; offsetMs: number } | null {
  if (samples.length === 0) {
    return null
  }
  const first = samples[0]!
  if (target <= 0) {
    return { sampleIndex: 0, point: { lat: first.lat, lng: first.lng }, offsetMs: first.offsetMs }
  }
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!
    if (sample.distance !== null && sample.distance >= target) {
      const previous = samples[i - 1]
      if (!previous || previous.distance === null || sample.distance <= previous.distance) {
        return {
          sampleIndex: i,
          point: { lat: sample.lat, lng: sample.lng },
          offsetMs: sample.offsetMs,
        }
      }
      const ratio = (target - previous.distance) / (sample.distance - previous.distance)
      return {
        sampleIndex: i,
        point: {
          lat: previous.lat + (sample.lat - previous.lat) * ratio,
          lng: previous.lng + (sample.lng - previous.lng) * ratio,
        },
        offsetMs: previous.offsetMs + (sample.offsetMs - previous.offsetMs) * ratio,
      }
    }
  }
  const last = samples[samples.length - 1]!
  return {
    sampleIndex: samples.length - 1,
    point: { lat: last.lat, lng: last.lng },
    offsetMs: last.offsetMs,
  }
}

/** Locates the route position at a cumulative elapsed time, interpolating between samples. */
function locateAtOffset(
  samples: readonly MapSample[],
  targetMs: number,
): { sampleIndex: number; point: GeoPoint; offsetMs: number } | null {
  if (samples.length === 0) {
    return null
  }
  const first = samples[0]!
  if (targetMs <= first.offsetMs) {
    return { sampleIndex: 0, point: { lat: first.lat, lng: first.lng }, offsetMs: first.offsetMs }
  }
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!
    if (sample.offsetMs >= targetMs) {
      const previous = samples[i - 1]
      if (!previous || sample.offsetMs <= previous.offsetMs) {
        return {
          sampleIndex: i,
          point: { lat: sample.lat, lng: sample.lng },
          offsetMs: sample.offsetMs,
        }
      }
      const ratio = (targetMs - previous.offsetMs) / (sample.offsetMs - previous.offsetMs)
      return {
        sampleIndex: i,
        point: {
          lat: previous.lat + (sample.lat - previous.lat) * ratio,
          lng: previous.lng + (sample.lng - previous.lng) * ratio,
        },
        offsetMs: previous.offsetMs + (sample.offsetMs - previous.offsetMs) * ratio,
      }
    }
  }
  const last = samples[samples.length - 1]!
  return {
    sampleIndex: samples.length - 1,
    point: { lat: last.lat, lng: last.lng },
    offsetMs: last.offsetMs,
  }
}

/** Average heart rate over a sample range, or `null` when none is available. */
function averageHr(samples: readonly MapSample[], from: number, to: number): number | null {
  let sum = 0
  let count = 0
  for (let i = Math.max(0, from); i <= Math.min(samples.length - 1, to); i += 1) {
    const hr = samples[i]?.heartRate
    if (hr !== null && hr !== undefined && Number.isFinite(hr)) {
      sum += hr
      count += 1
    }
  }
  return count > 0 ? sum / count : null
}

/** Builds splits from the activity's laps when present and visible. */
function splitsFromLaps(
  samples: readonly MapSample[],
  laps: readonly ActivityLap[],
  flags: { pace: boolean; speed: boolean; hr: boolean },
): MapSplit[] {
  const splits: MapSplit[] = []
  const hasDistance = samples.some((sample) => sample.distance !== null)
  let cumulativeDistance = 0
  let cumulativeElapsed = 0
  let previousOffsetMs = samples[0]?.offsetMs ?? 0
  for (const lap of laps) {
    const lapDistance = lap.totalDistance ?? 0
    const lapElapsed = lap.totalElapsedTime ?? lap.totalTimerTime ?? 0
    if (lapDistance > 0) {
      cumulativeDistance += lapDistance
    }
    if (lapElapsed > 0) {
      cumulativeElapsed += lapElapsed
    }
    if (lapDistance <= 0 || lapElapsed <= 0) {
      if (lapDistance > 0) {
        const baseline = hasDistance
          ? locateAtDistance(samples, cumulativeDistance)
          : locateAtOffset(samples, cumulativeElapsed * 1000)
        if (baseline) {
          previousOffsetMs = baseline.offsetMs
        }
      } else if (lapElapsed > 0) {
        const baseline = locateAtOffset(samples, cumulativeElapsed * 1000)
        if (baseline) {
          previousOffsetMs = baseline.offsetMs
        }
      }
      continue
    }
    const located = hasDistance
      ? locateAtDistance(samples, cumulativeDistance)
      : locateAtOffset(samples, cumulativeElapsed * 1000)
    if (!located) {
      continue
    }
    const isRest = lap.intensity === 'rest'
    const rawPace = isRest
      ? null
      : (lap.enhancedAvgPace ?? (lap.enhancedAvgSpeed ? 1 / lap.enhancedAvgSpeed : null))
    const rawSpeed = isRest
      ? null
      : (lap.enhancedAvgSpeed ?? (lap.enhancedAvgPace ? 1 / lap.enhancedAvgPace : null))
    const computedSpeed =
      !isRest && located.offsetMs > previousOffsetMs
        ? lapDistance / ((located.offsetMs - previousOffsetMs) / 1000)
        : null
    const computedPace = computedSpeed !== null && computedSpeed > 0 ? 1 / computedSpeed : null
    const resolvedPace = rawPace ?? computedPace
    const resolvedSpeed = rawSpeed ?? computedSpeed
    previousOffsetMs = located.offsetMs
    splits.push({
      index: splits.length + 1,
      sampleIndex: located.sampleIndex,
      point: located.point,
      distance: cumulativeDistance,
      elapsedSeconds: cumulativeElapsed,
      pace: flags.pace && resolvedPace !== null && resolvedPace > 0 ? resolvedPace : null,
      speed: flags.speed && resolvedSpeed !== null && resolvedSpeed > 0 ? resolvedSpeed : null,
      hr: flags.hr && lap.avgHeartRate !== null ? lap.avgHeartRate : null,
    })
  }
  return splits
}

/** Builds automatic 1 km / 1 mi splits from route distance and time. */
function automaticSplits(
  samples: readonly MapSample[],
  units: Units,
  flags: { pace: boolean; speed: boolean; hr: boolean },
): MapSplit[] {
  const distances = samples
    .map((sample) => sample.distance)
    .filter((value): value is number => value !== null)
  if (distances.length < 2) {
    return []
  }
  const maxDistance = Math.max(...distances)
  const step = units === 'imperial' ? 1609.344 : 1000
  const tolerance = 1e-6
  const splits: MapSplit[] = []
  let previousDistance = 0
  let previousOffsetMs = samples[0]?.offsetMs ?? 0
  let previousIndex = 0
  for (let target = step; target <= maxDistance + tolerance; target += step) {
    const located = locateAtDistance(samples, target)
    if (!located) {
      continue
    }
    const deltaDistance = target - previousDistance
    const deltaSeconds = (located.offsetMs - previousOffsetMs) / 1000
    const speed = deltaSeconds > 0 && deltaDistance > 0 ? deltaDistance / deltaSeconds : null
    const pace = deltaSeconds > 0 && deltaDistance > 0 ? deltaSeconds / deltaDistance : null
    splits.push({
      index: splits.length + 1,
      sampleIndex: located.sampleIndex,
      point: located.point,
      distance: target,
      elapsedSeconds: located.offsetMs / 1000,
      pace: flags.pace ? pace : null,
      speed: flags.speed ? speed : null,
      hr: flags.hr ? averageHr(samples, previousIndex, located.sampleIndex) : null,
    })
    previousDistance = target
    previousOffsetMs = located.offsetMs
    previousIndex = located.sampleIndex
  }
  return splits
}

/**
 * Builds the rich route map model from an activity's streams, respecting privacy-hidden fields.
 *
 * @param streams - The activity's samples, or `null`/`undefined` while unavailable.
 * @param activity - The activity domain model (type and privacy flags).
 * @param laps - The activity's laps, or `null` when unavailable.
 * @param units - The viewer's unit system.
 * @param currentUserId - The viewer's user id, or `null`.
 * @param unitLabel - Resolves a unit key to its localized symbol.
 * @returns The route samples, pause breaks, splits and metric gradients.
 */
export function buildRouteMapModel(
  streams: ActivityStreams | null | undefined,
  activity: Activity,
  laps: readonly ActivityLap[] | null | undefined,
  units: Units,
  currentUserId: string | null,
  unitLabel: (unit: UnitKey) => string,
): MapActivityRoute {
  const empty: MapActivityRoute = { samples: [], breaks: [], splits: [], gradients: {} }
  if (!streams?.latitude || !streams.longitude) {
    return empty
  }
  const type = activity.activityType
  const showElevation = canViewField(activity, 'hideElevation', currentUserId)
  const showHr = canViewField(activity, 'hideHr', currentUserId)
  const showPaceAndSpeed =
    canViewField(activity, 'hideSpeed', currentUserId) &&
    canViewField(activity, 'hidePace', currentUserId)
  const showSpeed = showPaceAndSpeed
  const showPace = showPaceAndSpeed
  const showDistance = showPaceAndSpeed
  const showLaps = canViewField(activity, 'hideLaps', currentUserId)

  const total = streams.offsetsMs.length
  const validOffsets: number[] = []
  let runningDistance = 0
  let previousPoint: GeoPoint | null = null
  const fallbackDistances: (number | null)[] = []
  for (let i = 0; i < total; i += 1) {
    const lat = finiteAt(streams.latitude, i)
    const lng = finiteAt(streams.longitude, i)
    if (lat !== null && lng !== null) {
      if (showDistance) {
        const point = { lat, lng }
        if (previousPoint) {
          runningDistance += haversineMeters(previousPoint, point)
        }
        previousPoint = point
        fallbackDistances[i] = runningDistance
      }
      validOffsets.push(streams.offsetsMs[i] ?? 0)
    } else {
      fallbackDistances[i] = null
    }
  }
  if (validOffsets.length === 0) {
    return empty
  }
  const threshold = gapThresholdMs(validOffsets)
  const samples: MapSample[] = []
  const breaks: number[] = []
  let previousOriginalIndex = -1
  let previousOffset = Number.NaN
  for (let i = 0; i < total; i += 1) {
    const lat = finiteAt(streams.latitude, i)
    const lng = finiteAt(streams.longitude, i)
    if (lat === null || lng === null) {
      continue
    }
    const offsetMs = streams.offsetsMs[i] ?? 0
    const isFirst = samples.length === 0
    const originalGap = previousOriginalIndex >= 0 && i - previousOriginalIndex > 1
    const timeGap = !isFirst && offsetMs - previousOffset > threshold
    if (isFirst || originalGap || timeGap) {
      breaks.push(samples.length)
    }
    const rawDistance = finiteAt(streams.distance, i)
    const fallbackDistance = showDistance ? (fallbackDistances[i] ?? null) : null
    const distance = showDistance ? (rawDistance ?? fallbackDistance) : null
    const chartDistance = rawDistance ?? fallbackDistance
    const elevation = showElevation ? finiteAt(streams.elevation, i) : null
    const speed = showSpeed ? finiteAt(streams.speed, i) : null
    const rawPace = showPace ? finiteAt(streams.pace, i) : null
    const pace = rawPace !== null && rawPace > 0 ? rawPace : null
    const heartRate = showHr ? finiteAt(streams.heartRate, i) : null
    samples.push({
      lat,
      lng,
      offsetMs,
      distance,
      chartDistance,
      elevation,
      speed,
      pace,
      heartRate,
    })
    previousOriginalIndex = i
    previousOffset = offsetMs
  }

  const flags = { pace: showPace, speed: showSpeed, hr: showHr }
  const splits: MapSplit[] = showLaps
    ? laps && laps.length > 0
      ? splitsFromLaps(samples, laps, flags)
      : automaticSplits(samples, units, flags)
    : []

  const gradients: Partial<Record<MapGradientMetric, MapGradient>> = {}
  if (activityTypeUsesPace(type)) {
    if (showPace) {
      const values = samples.map((sample) =>
        sample.pace !== null && plausiblePace(sample.pace, type, units) ? sample.pace : null,
      )
      const gradient = buildGradient(
        'pace',
        samples,
        values,
        breaks,
        (value) => formatPaceClock(paceToDisplaySeconds(value, type, units)),
        unitLabel(paceUnitLabel(type, units)),
      )
      if (gradient) {
        gradients.pace = gradient
      }
    }
  } else if (showSpeed) {
    const values = samples.map((sample) => sample.speed)
    const gradient = buildGradient(
      'speed',
      samples,
      values,
      breaks,
      (value) => formatFixed(speedToDisplay(value, type, units), 1),
      unitLabel(speedUnitLabel(type, units)),
    )
    if (gradient) {
      gradients.speed = gradient
    }
  }
  if (showHr) {
    const values = samples.map((sample) => sample.heartRate)
    const gradient = buildGradient(
      'hr',
      samples,
      values,
      breaks,
      (value) => formatNumber(value),
      unitLabel('bpm'),
    )
    if (gradient) {
      gradients.hr = gradient
    }
  }

  return { samples, breaks, splits, gradients }
}

/**
 * Builds the formatted tooltip rows of one route sample.
 *
 * @param sample - The sample to describe.
 * @param activity - The activity (type for pace/speed units).
 * @param units - The viewer's unit system.
 * @param unitLabel - Resolves a unit key to its localized symbol.
 * @returns The non-empty rows in distance/elapsed/pace/speed/elevation/HR order.
 */
export function buildSampleTooltipRows(
  sample: MapSample,
  activity: Activity,
  units: Units,
  unitLabel: (unit: UnitKey) => string,
): RouteTooltipRow[] {
  const type = activity.activityType
  const rows: RouteTooltipRow[] = []
  if (sample.distance !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.distance',
      value: withUnit(formatDistance(sample.distance, type, units), unitLabel),
    })
  }
  rows.push({
    labelKey: 'activities.map.tooltip.elapsed',
    value: formatHmsDuration(sample.offsetMs / 1000),
  })
  if (sample.pace !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.pace',
      value: withUnit(formatPace(sample.pace, type, units), unitLabel),
    })
  }
  if (sample.speed !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.speed',
      value: withUnit(formatSpeed(sample.speed, type, units), unitLabel),
    })
  }
  if (sample.elevation !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.elevation',
      value: withUnit(formatElevation(sample.elevation, units), unitLabel),
    })
  }
  if (sample.heartRate !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.hr',
      value: `${formatNumber(sample.heartRate)} ${unitLabel('bpm')}`,
    })
  }
  return rows
}

/**
 * Builds the formatted tooltip rows of one split marker.
 *
 * @param split - The split to describe.
 * @param activity - The activity (type for pace/speed units).
 * @param units - The viewer's unit system.
 * @param unitLabel - Resolves a unit key to its localized symbol.
 * @returns The non-empty rows in distance/time/pace/speed/HR order.
 */
export function buildSplitTooltipRows(
  split: MapSplit,
  activity: Activity,
  units: Units,
  unitLabel: (unit: UnitKey) => string,
): RouteTooltipRow[] {
  const type = activity.activityType
  const rows: RouteTooltipRow[] = [
    {
      labelKey: 'activities.map.tooltip.distance',
      value: withUnit(formatDistance(split.distance, type, units), unitLabel),
    },
    {
      labelKey: 'activities.map.tooltip.elapsed',
      value: formatHmsDuration(split.elapsedSeconds),
    },
  ]
  if (split.pace !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.pace',
      value: withUnit(formatPace(split.pace, type, units), unitLabel),
    })
  }
  if (split.speed !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.speed',
      value: withUnit(formatSpeed(split.speed, type, units), unitLabel),
    })
  }
  if (split.hr !== null) {
    rows.push({
      labelKey: 'activities.map.tooltip.hr',
      value: `${formatNumber(split.hr)} ${unitLabel('bpm')}`,
    })
  }
  return rows
}

/**
 * Builds the chart render options for the split bars: pace on foot/water or speed otherwise.
 *
 * @param route - The route model with splits.
 * @param activity - The activity (type and pace/speed preference).
 * @param units - The viewer's unit system.
 * @param unitLabel - Resolves a unit key to its localized symbol.
 * @returns The bar chart options, or `null` when there are no splits or no finite values.
 */
export function buildSplitsChart(
  route: MapActivityRoute,
  activity: Activity,
  units: Units,
  unitLabel: (unit: UnitKey) => string,
): ChartRenderOptions | null {
  if (route.splits.length === 0) {
    return null
  }
  const type = activity.activityType
  const usesPace = activityTypeUsesPace(type)
  const unit = usesPace
    ? unitLabel(paceUnitLabel(type, units))
    : unitLabel(speedUnitLabel(type, units))
  const data = route.splits.map((split) => {
    if (usesPace) {
      return split.pace === null ? Number.NaN : paceToDisplaySeconds(split.pace, type, units)
    }
    return split.speed === null ? Number.NaN : speedToDisplay(split.speed, type, units)
  })
  if (!data.some((value) => Number.isFinite(value))) {
    return null
  }
  return {
    kind: 'bar',
    labels: route.splits.map((split) => String(split.index)),
    series: [
      {
        label: usesPace ? 'activities.streams.pace' : 'activities.streams.speed',
        data,
        color: themeColor('--color-brand'),
      },
    ],
    xTitle: 'activities.laps.lap',
    valueFormat: usesPace
      ? (value) => formatPaceClock(value)
      : (value) => `${formatFixed(value, 1)} ${unit}`,
    zoom: false,
  }
}

/**
 * Finds the route sample nearest a chart x position (distance in display units or time in minutes).
 *
 * @param route - The route model.
 * @param x - The chart x value.
 * @param basis - Whether the chart x axis is distance or time.
 * @param activity - The activity (type and swimming conversion).
 * @param units - The viewer's unit system.
 * @returns The nearest sample index, or `null` when the route has no samples.
 */
export function nearestSampleForChartX(
  route: MapActivityRoute,
  x: number,
  basis: 'distance' | 'time',
  activity: Activity,
  units: Units,
): number | null {
  if (route.samples.length === 0 || !Number.isFinite(x)) {
    return null
  }
  const type = activity.activityType
  let bestIndex = 0
  let bestDelta = Number.POSITIVE_INFINITY
  route.samples.forEach((sample, index) => {
    let sampleX: number | null = null
    if (basis === 'distance') {
      sampleX =
        sample.chartDistance === null ? null : distanceToDisplay(sample.chartDistance, type, units)
    } else {
      sampleX = sample.offsetMs / 60_000
    }
    if (sampleX === null) {
      return
    }
    const delta = Math.abs(sampleX - x)
    if (delta < bestDelta) {
      bestDelta = delta
      bestIndex = index
    }
  })
  return bestDelta === Number.POSITIVE_INFINITY ? null : bestIndex
}

/**
 * Converts a route sample to the chart x value for the given basis.
 *
 * @param route - The route model.
 * @param index - The sample index, or `null`.
 * @param basis - Whether the chart x axis is distance or time.
 * @param activity - The activity (type and swimming conversion).
 * @param units - The viewer's unit system.
 * @returns The chart x value, or `null` when the sample or its chart distance is missing.
 */
export function chartXForSample(
  route: MapActivityRoute,
  index: number | null,
  basis: 'distance' | 'time',
  activity: Activity,
  units: Units,
): number | null {
  if (index === null) {
    return null
  }
  const sample = route.samples[index]
  if (!sample) {
    return null
  }
  if (basis === 'distance') {
    return sample.chartDistance === null
      ? null
      : distanceToDisplay(sample.chartDistance, activity.activityType, units)
  }
  return sample.offsetMs / 60_000
}

/**
 * Converts a route split to the chart x value for the given basis.
 *
 * @param route - The route model.
 * @param index - The split index, or `null`.
 * @param basis - Whether the chart x axis is distance or time.
 * @param activity - The activity (type and swimming conversion).
 * @param units - The viewer's unit system.
 * @returns The chart x value, or `null` when the split is missing.
 */
export function chartXForSplit(
  route: MapActivityRoute,
  index: number | null,
  basis: 'distance' | 'time',
  activity: Activity,
  units: Units,
): number | null {
  if (index === null) {
    return null
  }
  const split = route.splits[index]
  if (!split) {
    return null
  }
  if (basis === 'distance') {
    return distanceToDisplay(split.distance, activity.activityType, units)
  }
  return split.elapsedSeconds / 60
}
