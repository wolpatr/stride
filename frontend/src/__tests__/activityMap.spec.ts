import { beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'

import type { MapInstance, MapProvider, MapRenderOptions } from '@/composables/useMapProvider'
import type { MapActivityRoute } from '@/composables/useMapProvider'

import i18n from '@/i18n'
import ActivitiesMap from '@/features/activities/components/ActivitiesMap.vue'
import ActivityMap from '@/features/activities/components/ActivityMap.vue'
import ActivityReplay from '@/features/activities/components/ActivityReplay.vue'
import { activityUuid, makeActivity } from './fixtures/activity'

const { loadProvider } = vi.hoisted(() => ({
  loadProvider: vi.fn<() => Promise<{ provider: MapProvider; fallback: boolean }>>(),
}))

vi.mock('@/providers', async () => {
  const { ref } = await import('vue')
  return {
    useRenderProvidersReady: () => ref(true),
    loadActivityMapProvider: loadProvider,
  }
})

const route: MapActivityRoute = {
  samples: [
    {
      lat: 38.7,
      lng: -9.1,
      offsetMs: 0,
      distance: 0,
      chartDistance: 0,
      elevation: 100,
      speed: 3,
      pace: 0.333,
      heartRate: 120,
    },
    {
      lat: 38.71,
      lng: -9.1,
      offsetMs: 600_000,
      distance: 1000,
      chartDistance: 1000,
      elevation: 120,
      speed: 3.2,
      pace: 0.3125,
      heartRate: 140,
    },
  ],
  breaks: [0],
  splits: [],
  gradients: {
    hr: {
      metric: 'hr',
      unit: 'bpm',
      bins: [
        { min: 100, max: 130, label: '100–130', color: '#111111' },
        { min: 130, max: 150, label: '130–150', color: '#222222' },
      ],
      segments: [
        {
          bin: 0,
          points: [
            { lat: 38.7, lng: -9.1 },
            { lat: 38.71, lng: -9.1 },
          ],
        },
      ],
    },
  },
}

let options: MapRenderOptions | null = null

function makeFakeProvider(): MapProvider {
  const instance: MapInstance = {
    update: vi.fn<(next: MapRenderOptions) => void>((next) => {
      options = next
    }),
    recenter: vi.fn<() => void>(),
    setSelection: vi.fn<(index: number | null) => void>(),
    resize: vi.fn<() => void>(),
    destroy: vi.fn<() => void>(),
  }
  return {
    name: 'maplibre',
    mount: vi.fn<(target: HTMLElement, next: MapRenderOptions) => MapInstance>((_target, next) => {
      options = next
      return instance
    }),
    mountHeatmap: vi.fn<MapProvider['mountHeatmap']>(),
  }
}

describe('ActivityMap', () => {
  beforeEach(() => {
    options = null
    loadProvider.mockReset()
  })

  it('reports map selections, updates on metric toggle and renders a legend with units', async () => {
    const provider = makeFakeProvider()
    loadProvider.mockResolvedValue({ provider, fallback: false })
    const wrapper = mount(ActivityMap, {
      props: {
        points: route.samples.map((sample) => ({ lat: sample.lat, lng: sample.lng })),
        route,
        activity: makeActivity(),
        units: 'metric',
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(provider.mount).toHaveBeenCalledOnce()
    expect(options?.route).toBe(route)

    options?.onSelectIndex?.(1)
    expect(wrapper.emitted('select-index')).toEqual([[1]])
    options?.onActivateIndex?.(1)
    expect(wrapper.emitted('activate-index')).toEqual([[1]])
    options?.onSelectSplit?.(2)
    expect(wrapper.emitted('select-split')).toEqual([[2]])
    expect(options?.selectedSplitIndex).toBeNull()

    const hrButton = wrapper
      .findAll('button')
      .find((button) => button.text() === i18n.global.t('activities.streams.heartRate'))
    expect(hrButton).toBeDefined()
    await hrButton!.trigger('click')

    expect(options?.metric).toBe('hr')
    expect(wrapper.text()).toContain('bpm')
    expect(wrapper.text()).toContain('100–130')

    const tooltip = options?.renderTooltip?.(0)
    expect(tooltip?.textContent).toContain(i18n.global.t('activities.map.tooltip.distance'))
    expect(tooltip?.textContent).toContain(i18n.global.t('activities.map.tooltip.hr'))
  })

  it('shows a notice when the map style fails to load and clears it once the style loads', async () => {
    loadProvider.mockResolvedValue({ provider: makeFakeProvider(), fallback: false })
    const wrapper = mount(ActivityMap, {
      props: {
        points: route.samples.map((sample) => ({ lat: sample.lat, lng: sample.lng })),
        route,
        activity: makeActivity(),
        units: 'metric',
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    options?.onStyleLoadError?.()
    await flushPromises()
    expect(wrapper.text()).toContain(i18n.global.t('activities.map.styleError'))

    options?.onStyleLoad?.()
    await flushPromises()
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.map.styleError'))
  })

  it('forwards replay route and playhead updates to the map provider', async () => {
    const instance = {
      update: vi.fn<(next: MapRenderOptions) => void>(),
      recenter: vi.fn<() => void>(),
      setReplayRoute: vi.fn<(route: unknown) => void>(),
      setReplayPosition: vi.fn<(point: unknown, options?: unknown) => void>(),
      destroy: vi.fn<() => void>(),
    }
    const provider: MapProvider = {
      name: 'maplibre',
      mount: vi.fn<MapProvider['mount']>(() => instance),
      mountHeatmap: vi.fn<MapProvider['mountHeatmap']>(),
    }
    loadProvider.mockResolvedValue({ provider, fallback: false })
    const wrapper = mount(ActivityMap, {
      props: {
        points: route.samples.map((sample) => ({ lat: sample.lat, lng: sample.lng })),
        route,
        activity: makeActivity(),
        units: 'metric',
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    const replayRoute = {
      travelled: [[{ lat: 38.7, lng: -9.1 }]],
      remaining: [
        [
          { lat: 38.7, lng: -9.1 },
          { lat: 38.71, lng: -9.1 },
        ],
      ],
    }
    wrapper.vm.setReplayRoute(replayRoute)
    expect(instance.setReplayRoute).toHaveBeenCalledWith(replayRoute)
    wrapper.vm.setReplayPosition({ lat: 38.705, lng: -9.1 }, { follow: true, animate: false })
    expect(instance.setReplayPosition).toHaveBeenCalledWith(
      { lat: 38.705, lng: -9.1 },
      { follow: true, animate: false },
    )
    const mountOptions = vi.mocked(provider.mount).mock.calls[0]?.[1]
    expect(mountOptions?.labels?.replay).toBe(i18n.global.t('activities.replay.marker'))
  })

  it('keeps replay idle on mount while metric gradients still drive the map', async () => {
    const instance = {
      update: vi.fn<(next: MapRenderOptions) => void>((next) => {
        options = next
      }),
      recenter: vi.fn<() => void>(),
      setSelection: vi.fn<(index: number | null) => void>(),
      setReplayRoute: vi.fn<(route: unknown) => void>(),
      setReplayPosition: vi.fn<(point: unknown, options?: unknown) => void>(),
      destroy: vi.fn<() => void>(),
    }
    const provider: MapProvider = {
      name: 'maplibre',
      mount: vi.fn<MapProvider['mount']>(() => instance),
      mountHeatmap: vi.fn<MapProvider['mountHeatmap']>(),
    }
    loadProvider.mockResolvedValue({ provider, fallback: false })
    const mapWrapper = mount(ActivityMap, {
      props: {
        points: route.samples.map((sample) => ({ lat: sample.lat, lng: sample.lng })),
        route,
        activity: makeActivity(),
        units: 'metric',
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()
    const driver = {
      setPosition: (
        point: Parameters<typeof mapWrapper.vm.setReplayPosition>[0],
        options?: Parameters<typeof mapWrapper.vm.setReplayPosition>[1],
      ) => mapWrapper.vm.setReplayPosition(point, options),
      setRoute: (replayRoute: Parameters<typeof mapWrapper.vm.setReplayRoute>[0]) =>
        mapWrapper.vm.setReplayRoute(replayRoute),
      recenter: () => mapWrapper.vm.recenter(),
    }
    const replayWrapper = mount(ActivityReplay, {
      props: { activity: makeActivity(), route, units: 'metric', driver },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(instance.setReplayRoute).not.toHaveBeenCalled()
    expect(instance.setReplayPosition).not.toHaveBeenCalled()
    expect(instance.recenter).not.toHaveBeenCalled()

    const hrButton = mapWrapper
      .findAll('button')
      .find((button) => button.text() === i18n.global.t('activities.streams.heartRate'))
    await hrButton!.trigger('click')
    expect(options?.metric).toBe('hr')
    expect(instance.setReplayRoute).not.toHaveBeenCalled()

    await replayWrapper.find('input[type="range"]').setValue('300000')
    expect(instance.setReplayRoute).toHaveBeenLastCalledWith(expect.anything())
    expect(instance.setReplayPosition).toHaveBeenLastCalledWith(
      { lat: 38.705, lng: -9.1 },
      expect.objectContaining({ follow: true }),
    )

    await replayWrapper.setProps({ activity: makeActivity({ id: activityUuid(2) }), route })
    await flushPromises()
    expect(instance.setReplayRoute).toHaveBeenLastCalledWith(null)
    expect(instance.setReplayPosition).toHaveBeenLastCalledWith(null, undefined)
    expect(instance.recenter).toHaveBeenCalled()
  })

  it('shows the fallback notice when the provider reports no WebGL', async () => {
    loadProvider.mockResolvedValue({ provider: makeFakeProvider(), fallback: true })
    const wrapper = mount(ActivityMap, {
      props: {
        points: [{ lat: 38.7, lng: -9.1 }],
        route,
        activity: makeActivity(),
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(wrapper.text()).toContain(i18n.global.t('activities.map.fallbackNotice'))
  })

  it('mounts the map after returning online', async () => {
    const provider = makeFakeProvider()
    loadProvider.mockResolvedValue({ provider, fallback: false })
    const wrapper = mount(ActivityMap, {
      props: {
        points: [{ lat: 38.7, lng: -9.1 }],
        route,
        activity: makeActivity(),
        offline: true,
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()
    expect(provider.mount).not.toHaveBeenCalled()

    await wrapper.setProps({ offline: false })
    await flushPromises()

    expect(provider.mount).toHaveBeenCalledOnce()
  })
})

describe('ActivitiesMap', () => {
  beforeEach(() => {
    options = null
    loadProvider.mockReset()
  })

  it('mounts the map after returning online', async () => {
    const provider = makeFakeProvider()
    loadProvider.mockResolvedValue({ provider, fallback: false })
    const wrapper = mount(ActivitiesMap, {
      props: {
        markers: [],
        track: { points: [{ lat: 38.7, lng: -9.1 }] },
        offline: true,
      },
      global: { plugins: [i18n] },
    })
    await flushPromises()
    expect(provider.mount).not.toHaveBeenCalled()

    await wrapper.setProps({ offline: false })
    await flushPromises()

    expect(provider.mount).toHaveBeenCalledOnce()
  })
})
