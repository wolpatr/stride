import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'

import type { MapActivityRoute } from '@/composables/useMapProvider'
import type { ReplayMapDriver } from '@/features/activities/utils/replay'
import type { UnitKey } from '@/i18n'

import i18n from '@/i18n'
import ActivityReplay from '@/features/activities/components/ActivityReplay.vue'
import {
  advanceReplay,
  buildReplayHudRows,
  createReplayState,
  currentSplitIndex,
  jumpReplayToSplit,
  locateReplaySample,
  pauseReplay,
  playReplay,
  prepareReplayGeometry,
  replayChartX,
  seekReplay,
  setReplaySpeed,
} from '@/features/activities/utils/replay'
import { activityUuid, makeActivity } from './fixtures/activity'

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

function replayRoute(): MapActivityRoute {
  return {
    samples: [
      {
        lat: 0,
        lng: 0,
        offsetMs: 0,
        distance: 0,
        chartDistance: 0,
        elevation: 10,
        speed: 5,
        pace: 0.2,
        heartRate: 100,
      },
      {
        lat: 1,
        lng: 2,
        offsetMs: 10_000,
        distance: 1000,
        chartDistance: 1000,
        elevation: 20,
        speed: 6,
        pace: 0.15,
        heartRate: 120,
      },
      {
        lat: 2,
        lng: 4,
        offsetMs: 20_000,
        distance: 2000,
        chartDistance: 2000,
        elevation: 30,
        speed: 7,
        pace: 0.1,
        heartRate: 140,
      },
    ],
    breaks: [0],
    splits: [
      {
        index: 1,
        sampleIndex: 1,
        point: { lat: 1, lng: 2 },
        distance: 1000,
        elapsedSeconds: 10,
        pace: 0.2,
        speed: 5,
        hr: 110,
      },
      {
        index: 2,
        sampleIndex: 2,
        point: { lat: 2, lng: 4 },
        distance: 2000,
        elapsedSeconds: 20,
        pace: 0.2,
        speed: 5,
        hr: 130,
      },
    ],
    gradients: {},
  }
}

describe('replay interpolation', () => {
  it('interpolates position and visible channels at a time between samples', () => {
    const located = locateReplaySample(replayRoute().samples, 5000, [0])
    expect(located).not.toBeNull()
    expect(located!.index).toBe(0)
    expect(located!.nextIndex).toBe(1)
    expect(located!.ratio).toBeCloseTo(0.5, 6)
    expect(located!.point.lat).toBeCloseTo(0.5, 6)
    expect(located!.point.lng).toBeCloseTo(1, 6)
    expect(located!.distance).toBeCloseTo(500, 6)
    expect(located!.elevation).toBeCloseTo(15, 6)
    expect(located!.heartRate).toBeCloseTo(110, 6)
    expect(located!.speed).toBeCloseTo(5.5, 6)
  })

  it('keeps hidden channels null and clamps outside the timeline', () => {
    const route = replayRoute()
    route.samples[0] = {
      ...route.samples[0]!,
      elevation: null,
      heartRate: null,
      distance: null,
    }
    route.samples[1] = {
      ...route.samples[1]!,
      elevation: null,
      heartRate: null,
      distance: null,
    }
    const located = locateReplaySample(route.samples, 5000, [0])
    expect(located!.elevation).toBeNull()
    expect(located!.heartRate).toBeNull()
    expect(located!.distance).toBeNull()
    expect(locateReplaySample(route.samples, -500, [0])!.point).toEqual({ lat: 0, lng: 0 })
    expect(locateReplaySample(route.samples, 99_000, [0])!.point).toEqual({ lat: 2, lng: 4 })
  })

  it('holds the previous position across a pause break until the next sample', () => {
    const located = locateReplaySample(replayRoute().samples, 9000, [0, 1])
    expect(located!.point).toEqual({ lat: 0, lng: 0 })
    expect(located!.ratio).toBe(0)
  })
})

describe('replay playback state machine', () => {
  const base = createReplayState(20_000)

  it('plays and pauses', () => {
    const playing = playReplay(base)
    expect(playing.playing).toBe(true)
    expect(pauseReplay(playing).playing).toBe(false)
    expect(playReplay({ ...base, elapsedMs: 20_000 }).elapsedMs).toBe(0)
  })

  it('advances by wall-clock delta times speed and stops at the end', () => {
    const playing = setReplaySpeed(playReplay(base), 4)
    const advanced = advanceReplay(playing, 1000)
    expect(advanced.elapsedMs).toBe(4000)
    expect(advanced.playing).toBe(true)
    const finished = advanceReplay({ ...advanced, elapsedMs: 18_000 }, 1000)
    expect(finished.elapsedMs).toBe(20_000)
    expect(finished.playing).toBe(false)
    expect(advanceReplay(base, 1000).elapsedMs).toBe(0)
  })

  it('seeks within bounds and jumps to a split', () => {
    expect(seekReplay(base, 5000).elapsedMs).toBe(5000)
    expect(seekReplay(base, -1).elapsedMs).toBe(0)
    expect(seekReplay(base, 99_000).elapsedMs).toBe(20_000)
    expect(seekReplay(base, Number.NaN).elapsedMs).toBe(0)
    const route = replayRoute()
    expect(jumpReplayToSplit(base, route.splits[1]!).elapsedMs).toBe(20_000)
  })
})

describe('replay route geometry and sync helpers', () => {
  it('splits the route into travelled and remaining runs, respecting breaks', () => {
    const route = replayRoute()
    const geometryFor = prepareReplayGeometry(route)
    const atStart = geometryFor(0)
    expect(atStart.travelled).toEqual([])
    expect(atStart.remaining).toEqual([
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 2 },
        { lat: 2, lng: 4 },
      ],
    ])

    const mid = geometryFor(5000)
    expect(mid.travelled).toEqual([
      [
        { lat: 0, lng: 0 },
        { lat: 0.5, lng: 1 },
      ],
    ])
    expect(mid.remaining).toEqual([
      [
        { lat: 0.5, lng: 1 },
        { lat: 1, lng: 2 },
        { lat: 2, lng: 4 },
      ],
    ])

    const atEnd = geometryFor(20_000)
    expect(atEnd.travelled).toEqual([
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 2 },
        { lat: 2, lng: 4 },
      ],
    ])
    expect(atEnd.remaining).toEqual([])
  })

  it('keeps later pause-separated segments wholly remaining when the playhead is interpolated', () => {
    const route = replayRoute()
    const samples = [
      ...route.samples,
      {
        lat: 3,
        lng: 6,
        offsetMs: 30_000,
        distance: 3000,
        chartDistance: 3000,
        elevation: 40,
        speed: 8,
        pace: 0.1,
        heartRate: 150,
      },
    ]
    const geometry = prepareReplayGeometry({ samples, breaks: [0, 2] })(5000)
    expect(geometry.travelled).toEqual([
      [
        { lat: 0, lng: 0 },
        { lat: 0.5, lng: 1 },
      ],
    ])
    expect(geometry.remaining).toEqual([
      [
        { lat: 0.5, lng: 1 },
        { lat: 1, lng: 2 },
      ],
      [
        { lat: 2, lng: 4 },
        { lat: 3, lng: 6 },
      ],
    ])
  })

  it('finds the current split and chart x for the playhead', () => {
    const route = replayRoute()
    expect(currentSplitIndex(route, 0)).toBe(0)
    expect(currentSplitIndex(route, 10_000)).toBe(0)
    expect(currentSplitIndex(route, 10_001)).toBe(1)
    expect(currentSplitIndex(route, 20_000)).toBe(1)
    expect(currentSplitIndex({ splits: [] }, 1000)).toBeNull()
    expect(replayChartX(route, 5000, 'time', makeActivity(), 'metric')).toBeCloseTo(5 / 60, 6)
    expect(replayChartX(route, 5000, 'distance', makeActivity(), 'metric')).toBeCloseTo(0.5, 6)
  })

  it('builds HUD rows for visible fields and omits hidden ones', () => {
    const route = replayRoute()
    const visible = buildReplayHudRows(
      locateReplaySample(route.samples, 5000, route.breaks)!,
      makeActivity({ activityType: 'run' }),
      'metric',
      unitLabel,
    )
    expect(visible.map((row) => row.labelKey)).toEqual([
      'activities.replay.elapsed',
      'activities.replay.distance',
      'activities.replay.pace',
      'activities.replay.elevation',
      'activities.replay.heartRate',
    ])
    expect(visible[0]?.value).toBe('00:05')

    const hiddenSamples = route.samples.map((sample) => ({
      ...sample,
      elevation: null,
      heartRate: null,
      pace: null,
    }))
    const hidden = buildReplayHudRows(
      locateReplaySample(hiddenSamples, 5000, route.breaks)!,
      makeActivity({ activityType: 'run' }),
      'metric',
      unitLabel,
    )
    expect(hidden.map((row) => row.labelKey)).toEqual([
      'activities.replay.elapsed',
      'activities.replay.distance',
    ])

    const cycling = buildReplayHudRows(
      locateReplaySample(route.samples, 5000, route.breaks)!,
      makeActivity({ activityType: 'ride' }),
      'metric',
      unitLabel,
    )
    expect(cycling.map((row) => row.labelKey)).toContain('activities.replay.speed')
    expect(cycling.map((row) => row.labelKey)).not.toContain('activities.replay.pace')
  })
})

type FrameCallback = (timestamp: number) => void

describe('ActivityReplay controls', () => {
  let frames: Map<number, FrameCallback>
  let nextFrameId: number
  let clock: number

  function runFrame(timestamp: number): void {
    const entry = frames.entries().next().value as [number, FrameCallback] | undefined
    if (!entry) {
      throw new Error('No animation frame scheduled')
    }
    frames.delete(entry[0])
    entry[1](timestamp)
  }

  function makeDriver(): ReplayMapDriver {
    return {
      setPosition: vi.fn<ReplayMapDriver['setPosition']>(),
      setRoute: vi.fn<ReplayMapDriver['setRoute']>(),
      recenter: vi.fn<ReplayMapDriver['recenter']>(),
    }
  }

  beforeEach(() => {
    frames = new Map()
    nextFrameId = 1
    clock = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameCallback) => {
      const id = nextFrameId
      nextFrameId += 1
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id)
    })
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountReplay(driver: ReplayMapDriver) {
    return mount(ActivityReplay, {
      props: {
        activity: makeActivity({ activityType: 'run' }),
        route: replayRoute(),
        units: 'metric',
        driver,
      },
      global: { plugins: [i18n] },
    })
  }

  it('drives the map imperatively on play, speed, pause, scrub, split jump and keyboard', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    expect(driver.setPosition).not.toHaveBeenCalled()
    expect(driver.setRoute).not.toHaveBeenCalled()

    const play = wrapper.find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
    await play.trigger('click')
    expect(driver.setPosition).toHaveBeenCalledWith(
      { lat: 0, lng: 0 },
      expect.objectContaining({ follow: true }),
    )
    expect(driver.setRoute).toHaveBeenCalledWith({
      travelled: [],
      remaining: [
        [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 2 },
          { lat: 2, lng: 4 },
        ],
      ],
    })
    expect(
      wrapper.find(`button[aria-label="${i18n.global.t('activities.replay.pause')}"]`).exists(),
    ).toBe(true)

    runFrame(0)
    clock = 1000
    runFrame(1000)
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 0.1 }),
      expect.objectContaining({ follow: true, animate: false }),
    )
    expect(driver.setRoute).toHaveBeenLastCalledWith({
      travelled: [
        [
          { lat: 0, lng: 0 },
          { lat: 0.1, lng: 0.2 },
        ],
      ],
      remaining: [
        [
          { lat: 0.1, lng: 0.2 },
          { lat: 1, lng: 2 },
          { lat: 2, lng: 4 },
        ],
      ],
    })
    expect(
      wrapper.emitted('playhead')?.[wrapper.emitted('playhead')!.length - 1]?.[0],
    ).toMatchObject({
      elapsedMs: 1000,
      source: 'user',
    })

    const double = wrapper
      .findAll('button')
      .find((button) => button.text() === '2x' && button.attributes('aria-pressed') === 'false')
    await double!.trigger('click')
    clock = 2000
    runFrame(2000)
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 0.3 }),
      expect.anything(),
    )

    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.pause')}"]`)
      .trigger('click')
    expect(frames.size).toBe(0)

    await wrapper.find('input[type="range"]').setValue('12000')
    expect(
      wrapper.emitted('playhead')?.[wrapper.emitted('playhead')!.length - 1]?.[0],
    ).toMatchObject({
      elapsedMs: 12_000,
      source: 'user',
    })
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 1.2 }),
      expect.anything(),
    )

    await wrapper.find('select').setValue('2')
    expect(
      wrapper.emitted('playhead')?.[wrapper.emitted('playhead')!.length - 1]?.[0],
    ).toMatchObject({ elapsedMs: 20_000 })

    const controls = wrapper.find('[role="group"][tabindex="0"]')
    await controls.trigger('keydown', { key: 'ArrowLeft' })
    expect(
      wrapper.emitted('playhead')?.[wrapper.emitted('playhead')!.length - 1]?.[0],
    ).toMatchObject({ elapsedMs: 15_000 })
    await controls.trigger('keydown', { key: ' ' })
    expect(
      wrapper.find(`button[aria-label="${i18n.global.t('activities.replay.pause')}"]`).exists(),
    ).toBe(true)
  })

  it('keeps the selected speed and resets the playhead when the route content changes', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    const double = wrapper
      .findAll('button')
      .find((button) => button.text() === '2x' && button.attributes('aria-pressed') === 'false')
    await double!.trigger('click')
    await wrapper.find('input[type="range"]').setValue('8000')

    const changed = replayRoute()
    changed.samples[2]!.lat = 2.5
    await wrapper.setProps({ route: changed })
    await flushPromises()
    expect((wrapper.find('input[type="range"]').element as HTMLInputElement).value).toBe('0')
    expect(driver.setPosition).toHaveBeenLastCalledWith({ lat: 0, lng: 0 }, expect.anything())

    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    runFrame(0)
    clock = 1000
    runFrame(1000)
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 0.2 }),
      expect.anything(),
    )
  })

  it('keeps playback running when the route object is replaced with identical content', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    const double = wrapper
      .findAll('button')
      .find((button) => button.text() === '2x' && button.attributes('aria-pressed') === 'false')
    await double!.trigger('click')
    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    runFrame(0)
    clock = 1000
    runFrame(1000)
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 0.2 }),
      expect.anything(),
    )

    await wrapper.setProps({ route: replayRoute() })
    await flushPromises()

    expect(frames.size).toBe(1)
    expect(
      wrapper.find(`button[aria-label="${i18n.global.t('activities.replay.pause')}"]`).exists(),
    ).toBe(true)
    expect((wrapper.find('input[type="range"]').element as HTMLInputElement).value).toBe('2000')

    clock = 2000
    runFrame(2000)
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: 0.4 }),
      expect.anything(),
    )
  })

  it('keeps the map idle on mount, route changes and reduced-motion toggles until engaged', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    expect(driver.setPosition).not.toHaveBeenCalled()
    expect(driver.setRoute).not.toHaveBeenCalled()
    expect(driver.recenter).not.toHaveBeenCalled()

    await wrapper.setProps({ route: replayRoute() })
    await flushPromises()
    expect(driver.setPosition).not.toHaveBeenCalled()
    expect(driver.setRoute).not.toHaveBeenCalled()

    await wrapper.find('input[type="range"]').setValue('12000')
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      { lat: 1.2, lng: 2.4 },
      expect.objectContaining({ follow: true }),
    )
    expect(driver.setRoute).toHaveBeenLastCalledWith({
      travelled: [
        [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 2 },
          { lat: 1.2, lng: 2.4 },
        ],
      ],
      remaining: [
        [
          { lat: 1.2, lng: 2.4 },
          { lat: 2, lng: 4 },
        ],
      ],
    })
  })

  it('returns the map to the idle fitted view when the activity changes or replay unmounts', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()
    await wrapper.find('input[type="range"]').setValue('12000')
    expect(driver.setRoute).toHaveBeenLastCalledWith(expect.anything())

    await wrapper.setProps({
      activity: makeActivity({ id: activityUuid(2) }),
      route: replayRoute(),
    })
    await flushPromises()
    expect(driver.setRoute).toHaveBeenLastCalledWith(null)
    expect(driver.setPosition).toHaveBeenLastCalledWith(null)
    expect(driver.recenter).toHaveBeenCalled()
    expect((wrapper.find('input[type="range"]').element as HTMLInputElement).value).toBe('0')

    await wrapper.find('input[type="range"]').setValue('10000')
    const recenterCalls = vi.mocked(driver.recenter).mock.calls.length
    wrapper.unmount()
    expect(driver.setRoute).toHaveBeenLastCalledWith(null)
    expect(driver.setPosition).toHaveBeenLastCalledWith(null)
    expect(driver.recenter).toHaveBeenCalledTimes(recenterCalls + 1)
  })

  it('pauses playback when the tab becomes hidden and exposes accessible labels', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    expect(
      wrapper.find(`input[aria-label="${i18n.global.t('activities.replay.scrubber')}"]`).exists(),
    ).toBe(true)
    expect(
      wrapper.find(`dl[aria-label="${i18n.global.t('activities.replay.hud')}"]`).exists(),
    ).toBe(true)

    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    expect(frames.size).toBe(1)
    runFrame(clock)
    clock = 16
    runFrame(clock)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })

    expect(
      wrapper.find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`).exists(),
    ).toBe(true)
    expect(frames.size).toBe(0)
    const routeCalls = vi.mocked(driver.setRoute).mock.calls
    const lastRoute = routeCalls[routeCalls.length - 1]?.[0]
    expect(lastRoute?.travelled[0]?.[1]?.lat).toBeCloseTo(0.0016, 6)
  })

  it('bounds route geometry rebuilds while keeping the playhead per frame on a long track', async () => {
    const driver = makeDriver()
    const samples = Array.from({ length: 7200 }, (_, index) => ({
      lat: index / 7200,
      lng: index / 3600,
      offsetMs: index * 1000,
      distance: index * 3,
      chartDistance: index * 3,
      elevation: 10,
      speed: 3,
      pace: 0.333,
      heartRate: 120,
    }))
    const longRoute: MapActivityRoute = {
      samples,
      breaks: [0],
      splits: [],
      gradients: {},
    }
    const wrapper = mount(ActivityReplay, {
      props: {
        activity: makeActivity({ activityType: 'run' }),
        route: longRoute,
        units: 'metric',
        driver,
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    const eightX = wrapper
      .findAll('button')
      .find((button) => button.text() === '8x' && button.attributes('aria-pressed') === 'false')
    await eightX!.trigger('click')
    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    for (let frame = 0; frame < 120; frame += 1) {
      clock = frame * 16
      runFrame(clock)
    }

    const positionCalls = vi.mocked(driver.setPosition).mock.calls.length
    const routeCalls = vi.mocked(driver.setRoute).mock.calls.length
    expect(positionCalls).toBe(121)
    expect(routeCalls).toBeLessThanOrEqual(25)
    expect(routeCalls * 4).toBeLessThan(positionCalls)
  })

  it('flushes the final travelled geometry when playback reaches the end', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    const eightX = wrapper
      .findAll('button')
      .find((button) => button.text() === '8x' && button.attributes('aria-pressed') === 'false')
    await eightX!.trigger('click')
    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    for (let frame = 0; frame <= 157; frame += 1) {
      clock = frame * 16
      runFrame(clock)
    }

    expect(driver.setRoute).toHaveBeenLastCalledWith({
      travelled: [
        [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 2 },
          { lat: 2, lng: 4 },
        ],
      ],
      remaining: [],
    })
  })

  it('flushes pending geometry when playback pauses before the next throttle interval', async () => {
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    runFrame(clock)
    clock = 16
    runFrame(clock)
    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.pause')}"]`)
      .trigger('click')

    const routeCalls = vi.mocked(driver.setRoute).mock.calls
    const lastRoute = routeCalls[routeCalls.length - 1]?.[0]
    expect(lastRoute?.travelled[0]?.[1]?.lat).toBeCloseTo(0.0016, 6)
    expect(lastRoute?.remaining[0]?.[0]?.lat).toBeCloseTo(0.0016, 6)
  })

  it('steps the marker per sample and jumps the camera when reduced motion is on', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} }),
    )
    const driver = makeDriver()
    const wrapper = mountReplay(driver)
    await flushPromises()

    expect(driver.setPosition).not.toHaveBeenCalled()
    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.play')}"]`)
      .trigger('click')
    expect(driver.setPosition).toHaveBeenLastCalledWith({ lat: 0, lng: 0 }, expect.anything())
    runFrame(0)
    clock = 500
    runFrame(500)
    expect(driver.setPosition).toHaveBeenLastCalledWith({ lat: 0, lng: 0 }, expect.anything())
    clock = 10_000
    runFrame(10_000)
    expect(driver.setPosition).toHaveBeenLastCalledWith({ lat: 1, lng: 2 }, expect.anything())

    await wrapper
      .find(`button[aria-label="${i18n.global.t('activities.replay.recenter')}"]`)
      .trigger('click')
    expect(driver.setPosition).toHaveBeenLastCalledWith(
      { lat: 1, lng: 2 },
      { follow: true, animate: false },
    )
  })
})
