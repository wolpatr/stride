import { describe, expect, it } from 'vitest'

import type { ActivityLap, ActivityStreams } from '@/features/activities/types'
import type { UnitKey } from '@/i18n'

import {
  buildRouteMapModel,
  buildSampleTooltipRows,
  buildSplitsChart,
  buildSplitTooltipRows,
  chartXForSample,
  chartXForSplit,
  GRADIENT_BIN_COUNT,
  nearestSampleForChartX,
} from '@/features/activities/utils/routeMap'
import { themeColor } from '@/lib/themeColor'

import { makeActivity, NO_PRIVACY } from './fixtures/activity'

const UNIT_TEXT: Partial<Record<UnitKey, string>> = {
  km: 'km',
  mi: 'mi',
  m: 'm',
  ft: 'ft',
  kmh: 'km/h',
  mph: 'mph',
  minPerKm: 'min/km',
  minPerMi: 'min/mi',
  bpm: 'bpm',
}
const unitLabel = (unit: UnitKey): string => UNIT_TEXT[unit] ?? unit

/** Builds a straight 3-sample route covering `distance` metres over 30 minutes. */
function routeStreams(overrides: Partial<ActivityStreams> = {}): ActivityStreams {
  return {
    offsetsMs: [0, 900_000, 1_800_000],
    latitude: [38.7, 38.71, 38.72],
    longitude: [-9.1, -9.1, -9.1],
    elevation: [100, 120, 140],
    heartRate: [120, 140, 160],
    power: null,
    cadence: null,
    speed: [3, 3.2, 3.4],
    pace: [0.333, 0.3125, 0.294],
    temperature: null,
    distance: [0, 1500, 3000],
    hrZones: null,
    ...overrides,
  }
}

function lapsWithRest(): ActivityLap[] {
  return [
    {
      id: 'lap-1',
      totalDistance: 1000,
      totalElapsedTime: 300,
      totalTimerTime: 300,
      enhancedAvgPace: 0.3,
      enhancedAvgSpeed: 3.33,
      totalAscent: null,
      avgHeartRate: null,
      avgCadence: null,
      totalCycles: null,
      intensity: null,
    },
    {
      id: 'rest',
      totalDistance: 0,
      totalElapsedTime: 60,
      totalTimerTime: 60,
      enhancedAvgPace: null,
      enhancedAvgSpeed: null,
      totalAscent: null,
      avgHeartRate: null,
      avgCadence: null,
      totalCycles: null,
      intensity: 'rest',
    },
    {
      id: 'lap-2',
      totalDistance: 1000,
      totalElapsedTime: 300,
      totalTimerTime: 300,
      enhancedAvgPace: 0.3,
      enhancedAvgSpeed: 3.33,
      totalAscent: null,
      avgHeartRate: null,
      avgCadence: null,
      totalCycles: null,
      intensity: null,
    },
  ]
}

describe('buildRouteMapModel', () => {
  it('builds privacy-filtered samples, automatic metric splits and gradients', () => {
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity(),
      null,
      'metric',
      null,
      unitLabel,
    )

    expect(route.samples).toHaveLength(3)
    expect(route.samples[1]).toMatchObject({ distance: 1500, elevation: 120, heartRate: 140 })
    expect(route.splits.map((split) => split.index)).toEqual([1, 2, 3])
    expect(route.splits[0]?.distance).toBe(1000)
    expect(route.splits[1]?.distance).toBe(2000)
    expect(route.splits[2]?.distance).toBe(3000)
    expect(route.splits[0]?.pace).toBeCloseTo(0.6, 6)
    expect(route.gradients.pace?.unit).toBe('min/km')
    expect(route.gradients.hr?.unit).toBe('bpm')
    expect(route.gradients.pace?.bins.length).toBeLessThanOrEqual(GRADIENT_BIN_COUNT)
    expect(route.gradients.hr?.bins.length).toBeGreaterThan(0)
  })

  it('uses laps when supplied, preferring the server split metrics', () => {
    const laps: ActivityLap[] = [
      {
        id: 'lap-1',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: 0.3,
        enhancedAvgSpeed: 3.33,
        totalAscent: 10,
        avgHeartRate: 150,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
      {
        id: 'lap-2',
        totalDistance: 1000,
        totalElapsedTime: 280,
        totalTimerTime: 280,
        enhancedAvgPace: 0.28,
        enhancedAvgSpeed: 3.57,
        totalAscent: 8,
        avgHeartRate: 155,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity(),
      laps,
      'metric',
      null,
      unitLabel,
    )

    expect(route.splits).toHaveLength(2)
    expect(route.splits[0]?.pace).toBeCloseTo(0.3, 6)
    expect(route.splits[0]?.hr).toBe(150)
    expect(route.splits[1]?.distance).toBe(2000)
  })

  it('accumulates elapsed time from rest laps before locating later splits', () => {
    const streams = routeStreams({
      offsetsMs: [0, 300_000, 660_000],
      distance: [0, 1000, 2000],
    })
    const route = buildRouteMapModel(
      streams,
      makeActivity(),
      lapsWithRest(),
      'metric',
      null,
      unitLabel,
    )

    expect(route.splits.map((split) => split.elapsedSeconds)).toEqual([300, 660])
    expect(route.splits[1]?.distance).toBe(2000)
  })

  it('locates later splits after a rest lap when the distance stream is withheld', () => {
    const streams = routeStreams({
      offsetsMs: [0, 300_000, 660_000],
      latitude: [38.7, 38.71, 38.72],
      distance: [0, 1000, 2000],
    })
    const activity = makeActivity({ privacy: { ...NO_PRIVACY, hidePace: true } })
    const route = buildRouteMapModel(streams, activity, lapsWithRest(), 'metric', null, unitLabel)

    expect(route.samples.every((sample) => sample.distance === null)).toBe(true)
    expect(route.splits[1]?.elapsedSeconds).toBe(660)
    expect(route.splits[1]?.point).toEqual({ lat: 38.72, lng: -9.1 })
  })

  it('derives both pace and speed from the route when a lap has no server metrics', () => {
    const activity = makeActivity()
    const laps: ActivityLap[] = [
      {
        id: 'lap-1',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 0,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: 150,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]

    const route = buildRouteMapModel(routeStreams(), activity, laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(1)
    expect(route.splits[0]?.pace).toBeCloseTo(0.6, 6)
    expect(route.splits[0]?.speed).toBeCloseTo(5 / 3, 6)
    expect(buildSplitsChart(route, activity, 'metric', unitLabel)).not.toBeNull()
  })

  it('does not stretch later fallback metrics by a skipped rest lap', () => {
    const streams = routeStreams({
      offsetsMs: [0, 300_000, 660_000],
      distance: [0, 1000, 2000],
    })
    const laps: ActivityLap[] = [
      {
        id: 'lap-1',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
      {
        id: 'rest',
        totalDistance: 0,
        totalElapsedTime: 60,
        totalTimerTime: 60,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: 'rest',
      },
      {
        id: 'lap-2',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]

    const route = buildRouteMapModel(streams, makeActivity(), laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(2)
    expect(route.splits[1]?.speed).toBeCloseTo(1000 / 300, 6)
    expect(route.splits[1]?.pace).toBeCloseTo(0.3, 6)
  })

  it('anchors a leading rest-lap baseline to the elapsed route offset', () => {
    const streams = routeStreams({
      offsetsMs: [60_000, 360_000],
      latitude: [38.7, 38.71],
      longitude: [-9.1, -9.1],
      distance: [0, 1000],
    })
    const laps: ActivityLap[] = [
      {
        id: 'rest',
        totalDistance: 0,
        totalElapsedTime: 60,
        totalTimerTime: 60,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: 'rest',
      },
      {
        id: 'lap-2',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]

    const route = buildRouteMapModel(streams, makeActivity(), laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(1)
    expect(route.splits[0]?.speed).toBeCloseTo(1000 / 300, 6)
    expect(route.splits[0]?.pace).toBeCloseTo(0.3, 6)
  })

  it('advances the fallback baseline for a skipped lap that moved distance', () => {
    const streams = routeStreams({
      offsetsMs: [0, 300_000, 600_000],
      distance: [0, 1000, 2000],
    })
    const laps: ActivityLap[] = [
      {
        id: 'lap-no-time',
        totalDistance: 1000,
        totalElapsedTime: null,
        totalTimerTime: null,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
      {
        id: 'lap-2',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: null,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]

    const route = buildRouteMapModel(streams, makeActivity(), laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(1)
    expect(route.splits[0]?.speed).toBeCloseTo(1000 / 300, 6)
    expect(route.splits[0]?.pace).toBeCloseTo(0.3, 6)
  })

  it('blanks pace and speed for a rest-intensity lap while keeping its totals', () => {
    const streams = routeStreams({
      offsetsMs: [0, 300_000, 600_000],
      distance: [0, 500, 1000],
    })
    const laps: ActivityLap[] = [
      {
        id: 'rest',
        totalDistance: 500,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: 0.6,
        enhancedAvgSpeed: null,
        totalAscent: null,
        avgHeartRate: 110,
        avgCadence: null,
        totalCycles: null,
        intensity: 'rest',
      },
    ]

    const route = buildRouteMapModel(streams, makeActivity(), laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(1)
    expect(route.splits[0]).toMatchObject({
      distance: 500,
      elapsedSeconds: 300,
      pace: null,
      speed: null,
    })
  })

  it('breaks the route at time gaps and hides privacy-restricted channels completely', () => {
    const streams = routeStreams({
      offsetsMs: [0, 1000, 120_000, 121_000],
      latitude: [38.7, 38.7001, 38.701, 38.7011],
      longitude: [-9.1, -9.1, -9.1, -9.1],
      distance: [0, 10, 100, 110],
      elevation: [100, 101, 102, 103],
      heartRate: [120, 121, 122, 123],
      pace: [0.3, 0.3, 0.3, 0.3],
      speed: [3, 3, 3, 3],
    })
    const restricted = makeActivity({
      privacy: {
        ...NO_PRIVACY,
        hideHr: true,
        hideElevation: true,
        hidePace: true,
        hideSpeed: true,
        hideLaps: true,
      },
    })
    const route = buildRouteMapModel(streams, restricted, null, 'metric', null, unitLabel)

    expect(route.breaks).toEqual([0, 2])
    expect(route.samples.every((sample) => sample.heartRate === null)).toBe(true)
    expect(route.samples.every((sample) => sample.elevation === null)).toBe(true)
    expect(route.samples.every((sample) => sample.pace === null)).toBe(true)
    expect(route.samples.every((sample) => sample.speed === null)).toBe(true)
    expect(route.gradients).toEqual({})
    expect(route.splits).toEqual([])
  })

  it.each(['hidePace', 'hideSpeed'] as const)(
    'does not reconstruct the withheld distance channel when %s is set',
    (flag) => {
      const streams = routeStreams({ distance: null })
      const activity = makeActivity({ privacy: { ...NO_PRIVACY, [flag]: true } })

      const route = buildRouteMapModel(streams, activity, null, 'metric', null, unitLabel)

      expect(route.samples.every((sample) => sample.distance === null)).toBe(true)
      expect(route.splits).toEqual([])
      const rows = buildSampleTooltipRows(route.samples[1]!, activity, 'metric', unitLabel)
      expect(rows.some((row) => row.labelKey === 'activities.map.tooltip.distance')).toBe(false)
    },
  )

  it('keeps chart alignment on the supplied distance when pace and speed are withheld', () => {
    const activity = makeActivity({ privacy: { ...NO_PRIVACY, hidePace: true } })
    const route = buildRouteMapModel(routeStreams(), activity, null, 'metric', null, unitLabel)

    expect(route.samples.every((sample) => sample.distance === null)).toBe(true)
    expect(chartXForSample(route, 1, 'distance', activity, 'metric')).toBe(1.5)
    expect(nearestSampleForChartX(route, 1.4, 'distance', activity, 'metric')).toBe(1)
  })

  it('synthesizes distance from GPS only when pace and speed are visible', () => {
    const streams = routeStreams({ distance: null })
    const activity = makeActivity()

    const route = buildRouteMapModel(streams, activity, null, 'metric', null, unitLabel)

    expect(route.samples[0]?.distance).toBe(0)
    expect(route.samples[1]?.distance).toBeGreaterThan(1000)
    expect(route.splits.length).toBeGreaterThan(0)
  })

  it('withholds lap speed and pace when either pace or speed is hidden', () => {
    const streams = routeStreams({ distance: null, speed: null, pace: null })
    const activity = makeActivity({ privacy: { ...NO_PRIVACY, hidePace: true } })
    const laps: ActivityLap[] = [
      {
        id: 'lap-1',
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: 0.3,
        enhancedAvgSpeed: 3.33,
        totalAscent: 10,
        avgHeartRate: 150,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]

    const route = buildRouteMapModel(streams, activity, laps, 'metric', null, unitLabel)

    expect(route.splits).toHaveLength(1)
    expect(route.splits[0]?.speed).toBeNull()
    expect(route.splits[0]?.pace).toBeNull()
    expect(buildSplitsChart(route, activity, 'metric', unitLabel)).toBeNull()
  })

  it('includes a full split at the finish and never fabricates a partial split below the step', () => {
    const exact = buildRouteMapModel(
      routeStreams({
        offsetsMs: [0, 600_000, 1_200_000],
        distance: [0, 500, 1000],
      }),
      makeActivity(),
      null,
      'metric',
      null,
      unitLabel,
    )
    expect(exact.splits.map((split) => split.distance)).toEqual([1000])

    const belowStep = buildRouteMapModel(
      routeStreams({
        offsetsMs: [0, 600_000, 1_200_000],
        distance: [0, 500, 999],
      }),
      makeActivity(),
      null,
      'metric',
      null,
      unitLabel,
    )
    expect(belowStep.splits).toEqual([])
  })

  it('maps the fastest pace bin to the hot end of the palette', () => {
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity(),
      null,
      'metric',
      null,
      unitLabel,
    )
    const gradient = route.gradients.pace!
    const fastestBin = gradient.bins[0]!
    const slowestBin = gradient.bins[gradient.bins.length - 1]!

    expect(fastestBin.max).toBeLessThan(slowestBin.min)
    expect(fastestBin.color).toBe(themeColor('--color-hr'))
    expect(slowestBin.color).toBe(themeColor('--color-info'))
    const fastestSegment = gradient.segments.find((segment) => segment.bin === 0)
    expect(fastestSegment?.points.slice(-1)[0]).toEqual({ lat: 38.72, lng: -9.1 })
  })

  it('maps high speed and heart rate to the hot end of the palette', () => {
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity({ activityType: 'ride' }),
      null,
      'metric',
      null,
      unitLabel,
    )
    const speed = route.gradients.speed!
    expect(speed.bins[0]?.color).toBe(themeColor('--color-info'))
    expect(speed.bins[speed.bins.length - 1]?.color).toBe(themeColor('--color-hr'))
    const hr = route.gradients.hr!
    expect(hr.bins[0]?.color).toBe(themeColor('--color-info'))
    expect(hr.bins[hr.bins.length - 1]?.color).toBe(themeColor('--color-hr'))
  })

  it('starts a new gradient run at a pause break', () => {
    const streams = routeStreams({
      offsetsMs: [0, 1000, 120_000, 121_000],
      latitude: [38.7, 38.7001, 38.701, 38.7011],
      longitude: [-9.1, -9.1, -9.1, -9.1],
      distance: [0, 10, 100, 110],
      heartRate: [110, 120, 150, 160],
    })
    const route = buildRouteMapModel(streams, makeActivity(), null, 'metric', null, unitLabel)
    const gradient = route.gradients.hr!

    expect(gradient.segments.length).toBeGreaterThanOrEqual(2)
    expect(gradient.segments.every((segment) => segment.points.length >= 2)).toBe(true)
    // The first point of the second run stays inside its own segment, never bridging the pause.
    expect(gradient.segments[1]?.points[0]).toEqual({ lat: 38.701, lng: -9.1 })
  })
})

describe('route tooltip rows', () => {
  it('formats visible sample values with units and omits hidden ones', () => {
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity(),
      null,
      'metric',
      null,
      unitLabel,
    )
    const rows = buildSampleTooltipRows(route.samples[1]!, makeActivity(), 'metric', unitLabel)

    expect(rows.map((row) => row.labelKey)).toEqual([
      'activities.map.tooltip.distance',
      'activities.map.tooltip.elapsed',
      'activities.map.tooltip.pace',
      'activities.map.tooltip.speed',
      'activities.map.tooltip.elevation',
      'activities.map.tooltip.hr',
    ])
    expect(rows.find((row) => row.labelKey === 'activities.map.tooltip.hr')?.value).toBe('140 bpm')
  })

  it('formats split marker rows', () => {
    const route = buildRouteMapModel(
      routeStreams(),
      makeActivity(),
      null,
      'imperial',
      null,
      unitLabel,
    )
    const rows = buildSplitTooltipRows(route.splits[0]!, makeActivity(), 'imperial', unitLabel)

    expect(rows.some((row) => row.labelKey === 'activities.map.tooltip.distance')).toBe(true)
    expect(rows.some((row) => row.labelKey === 'activities.map.tooltip.pace')).toBe(true)
  })
})

describe('chart/map synchronization helpers', () => {
  it('converts splits to chart x values from their distance or elapsed time', () => {
    const activity = makeActivity()
    const route = buildRouteMapModel(routeStreams(), activity, null, 'metric', null, unitLabel)

    expect(chartXForSplit(route, 0, 'distance', activity, 'metric')).toBeCloseTo(1, 6)
    expect(chartXForSplit(route, 0, 'time', activity, 'metric')).toBeCloseTo(10, 6)
    expect(chartXForSplit(route, null, 'distance', activity, 'metric')).toBeNull()
    expect(chartXForSplit(route, 9, 'time', activity, 'metric')).toBeNull()
  })

  it('converts samples to chart x values and maps clicked x values back to the nearest sample', () => {
    const activity = makeActivity()
    const route = buildRouteMapModel(routeStreams(), activity, null, 'metric', null, unitLabel)

    expect(chartXForSample(route, 1, 'distance', activity, 'metric')).toBe(1.5)
    expect(chartXForSample(route, 1, 'time', activity, 'metric')).toBe(15)
    expect(nearestSampleForChartX(route, 1.4, 'distance', activity, 'metric')).toBe(1)
    expect(nearestSampleForChartX(route, 29, 'time', activity, 'metric')).toBe(2)
    expect(nearestSampleForChartX(route, Number.NaN, 'time', activity, 'metric')).toBeNull()
  })

  it('builds split bar chart options with the display pace values', () => {
    const activity = makeActivity()
    const route = buildRouteMapModel(routeStreams(), activity, null, 'metric', null, unitLabel)
    const chart = buildSplitsChart(route, activity, 'metric', unitLabel)

    expect(chart?.kind).toBe('bar')
    expect(chart?.series[0]?.data).toHaveLength(3)
    expect(chart?.labels).toEqual(['1', '2', '3'])
  })
})
