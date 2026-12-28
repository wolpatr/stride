import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MapActivityRoute, MapRenderOptions } from '@/composables/useMapProvider'

import { createMapLibreMapProvider } from '@/providers/maplibreMapProvider'

const state = vi.hoisted(() => ({
  maps: [] as Array<{
    handlers: Map<string, Array<(event: unknown) => void>>
    images: Set<string>
    markers: HTMLElement[]
    sources: Map<
      string,
      { data: unknown; setDataCalls: number; setData: (data: unknown) => void }
    >
    layers: Map<string, { id: string; layout?: Record<string, unknown> }>
    layoutCalls: Array<{ id: string; name: string; value: unknown }>
    sourceAdds: string[]
    layerAdds: string[]
    emit: (type: string, event?: unknown) => void
  }>,
  markerAdds: [] as HTMLElement[],
  popups: [] as Array<{ visible: boolean; content: HTMLElement | null }>,
  workerUrl: '',
  workerUrlAtConstruction: [] as string[],
}))

vi.mock('maplibre-gl', () => {
  class FakeMap {
    handlers = new Map<string, Array<(event: unknown) => void>>()
    images = new Set<string>()
    markers: HTMLElement[] = []
    sources = new Map<
      string,
      { data: unknown; setDataCalls: number; setData: (data: unknown) => void }
    >()
    layers = new Map<string, { id: string; layout?: Record<string, unknown> }>()
    layoutCalls: Array<{ id: string; name: string; value: unknown }> = []
    sourceAdds: string[] = []
    layerAdds: string[] = []

    constructor() {
      state.workerUrlAtConstruction.push(state.workerUrl)
      state.maps.push(this)
    }

    emit(type: string, event?: unknown): void {
      for (const handler of this.handlers.get(type) ?? []) {
        handler(event)
      }
    }

    addControl(): void {}
    on(type: string, handler: (event: unknown) => void): void {
      const handlers = this.handlers.get(type) ?? []
      handlers.push(handler)
      this.handlers.set(type, handlers)
    }

    hasImage(id: string): boolean {
      return this.images.has(id)
    }

    addImage(id: string): void {
      this.images.add(id)
    }

    addSource(id: string, source: { data?: unknown }): void {
      this.sourceAdds.push(id)
      const record = {
        data: source.data,
        setDataCalls: 0,
        setData: (data: unknown) => {
          record.data = data
          record.setDataCalls += 1
        },
      }
      this.sources.set(id, record)
    }

    addLayer(layer: { id: string; layout?: Record<string, unknown> }): void {
      this.layerAdds.push(layer.id)
      this.layers.set(layer.id, { id: layer.id, layout: layer.layout })
    }

    getSource(
      id: string,
    ): { data: unknown; setDataCalls: number; setData: (data: unknown) => void } | undefined {
      return this.sources.get(id)
    }

    getLayer(id: string): { id: string; layout?: Record<string, unknown> } | undefined {
      return this.layers.get(id)
    }

    queryRenderedFeatures(): unknown[] {
      return [{}]
    }

    setLayoutProperty(id: string, name: string, value: unknown): void {
      this.layoutCalls.push({ id, name, value })
    }

    setPaintProperty(): void {}
    jumpTo(): void {}
    fitBounds(): void {}
    resize(): void {}
    remove(): void {}
  }

  class FakeMarker {
    element: HTMLElement

    constructor(options: { element: HTMLElement }) {
      this.element = options.element
      this.element.classList.add('maplibregl-marker')
      state.maps[state.maps.length - 1]?.markers.push(options.element)
    }

    setLngLat(lngLat: [number, number]): this {
      this.element.dataset.lngLat = lngLat.join(',')
      return this
    }

    addTo(): this {
      state.markerAdds.push(this.element)
      return this
    }

    remove(): void {}
  }

  class FakePopup {
    record = { visible: false, content: null as HTMLElement | null }

    constructor() {
      state.popups.push(this.record)
    }

    setLngLat(): this {
      return this
    }

    setDOMContent(content: HTMLElement): this {
      this.record.content = content
      return this
    }

    addTo(): this {
      this.record.visible = true
      return this
    }

    remove(): void {
      this.record.visible = false
    }
  }

  class FakeControl {
    constructor(_options?: unknown) {}
  }

  return {
    Map: FakeMap,
    Marker: FakeMarker,
    Popup: FakePopup,
    AttributionControl: FakeControl,
    NavigationControl: FakeControl,
    setWorkerUrl(url: string): void {
      state.workerUrl = url
    },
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
      elevation: null,
      speed: null,
      pace: null,
      heartRate: null,
    },
  ],
  breaks: [],
  splits: [],
  gradients: {},
}

const splitRoute: MapActivityRoute = {
  ...route,
  splits: [
    {
      index: 1,
      sampleIndex: 0,
      point: { lat: 38.7, lng: -9.1 },
      distance: 1000,
      elapsedSeconds: 300,
      pace: null,
      speed: null,
      hr: null,
    },
    {
      index: 2,
      sampleIndex: 0,
      point: { lat: 38.71, lng: -9.1 },
      distance: 2000,
      elapsedSeconds: 600,
      pace: null,
      speed: null,
      hr: null,
    },
  ],
}

function mountProvider(overrides: Partial<MapRenderOptions> = {}) {
  const target = document.createElement('div')
  const instance = createMapLibreMapProvider().mount(target, {
    track: {
      points: [{ lat: 38.7, lng: -9.1 }],
      start: { lat: 38.7, lng: -9.1 },
      finish: { lat: 38.71, lng: -9.1 },
    },
    route,
    ...overrides,
  })
  return { map: state.maps[state.maps.length - 1]!, instance }
}

describe('MapLibre map provider', () => {
  beforeEach(() => {
    state.maps.length = 0
    state.markerAdds.length = 0
    state.popups.length = 0
    state.workerUrl = ''
    state.workerUrlAtConstruction.length = 0
  })

  it('configures the packaged MapLibre worker before creating the map', () => {
    mountProvider()

    expect(state.workerUrlAtConstruction).toContain(state.workerUrl)
    expect(state.workerUrl).toContain('maplibre-gl-worker.mjs')
  })

  it('labels the start and finish markers with the supplied localized labels', () => {
    const { map } = mountProvider({ labels: { start: 'Départ', finish: 'Arrivée' } })

    map.emit('load')

    const labels = map.markers
      .map((element) => element.getAttribute('aria-label'))
      .filter((label): label is string => label !== null)
    expect(labels).toEqual(['Départ', 'Arrivée'])
  })

  it('labels start and finish markers on a plain track without a rich route', () => {
    const { map } = mountProvider({
      route: null,
      labels: { start: 'Départ', finish: 'Arrivée' },
    })

    map.emit('load')

    const labels = map.markers
      .map((element) => element.getAttribute('aria-label'))
      .filter((label): label is string => label !== null)
    expect(labels).toEqual(['Départ', 'Arrivée'])
  })

  it('falls back to default start and finish labels when none are supplied', () => {
    const { map } = mountProvider({ route: null, labels: undefined })

    map.emit('load')

    const labels = map.markers
      .map((element) => element.getAttribute('aria-label'))
      .filter((label): label is string => label !== null)
    expect(labels).toEqual(['Start', 'Finish'])
  })

  it('reports a style load failure once before the style loads', () => {
    const onStyleLoadError = vi.fn<() => void>()
    const { map } = mountProvider({ onStyleLoadError })

    map.emit('error', new Error('style request failed'))
    map.emit('error', new Error('retry failed'))

    expect(onStyleLoadError).toHaveBeenCalledOnce()
  })

  it('ignores source and tile errors before the style loads', () => {
    const onStyleLoadError = vi.fn<() => void>()
    const { map } = mountProvider({ onStyleLoadError })

    map.emit('error', { error: new Error('source failed'), sourceId: 'route' })
    map.emit('error', { error: new Error('tile failed'), tile: { state: 'errored' } })

    expect(onStyleLoadError).not.toHaveBeenCalled()
  })

  it('notifies the caller when the style finishes loading', () => {
    const onStyleLoad = vi.fn<() => void>()
    const { map } = mountProvider({ onStyleLoad })

    map.emit('load')

    expect(onStyleLoad).toHaveBeenCalledOnce()
  })

  it('selects the clicked split by identity and places the marker on the split point', () => {
    const onSelectSplit = vi.fn<(splitIndex: number | null) => void>()
    const onSelectIndex = vi.fn<(index: number | null) => void>()
    const { map } = mountProvider({
      route: splitRoute,
      onSelectSplit,
      onSelectIndex,
      labels: { split: (index) => `Split ${index}` },
    })

    map.emit('load')
    const markers = map.markers.filter((element) =>
      element.classList.contains('stride-map-split-marker'),
    )
    expect(markers).toHaveLength(2)

    markers[1]!.click()

    expect(onSelectSplit).toHaveBeenCalledWith(2)
    expect(onSelectIndex).not.toHaveBeenCalled()
    const selected = map.markers.find((element) =>
      element.classList.contains('stride-map-selected-point'),
    )
    expect(selected?.dataset.lngLat).toBe('-9.1,38.71')
  })

  it('ignores map pointer events that originate on marker elements', () => {
    const onSelectSplit = vi.fn<(splitIndex: number | null) => void>()
    const onSelectIndex = vi.fn<(index: number | null) => void>()
    const { map } = mountProvider({
      route: splitRoute,
      onSelectSplit,
      onSelectIndex,
      labels: { split: (index) => `Split ${index}` },
    })

    map.emit('load')
    const splitMarkers = map.markers.filter((element) =>
      element.classList.contains('stride-map-split-marker'),
    )
    splitMarkers[1]!.click()
    expect(onSelectSplit).toHaveBeenLastCalledWith(2)

    const markerEvent = {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.71 },
      originalEvent: { target: splitMarkers[1] },
    }
    map.emit('mousemove', markerEvent)
    map.emit('click', markerEvent)

    const startMarker = map.markers.find((element) =>
      element.classList.contains('stride-map-marker--start'),
    )
    map.emit('mousemove', {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.7 },
      originalEvent: { target: startMarker },
    })

    expect(onSelectSplit).toHaveBeenCalledExactlyOnceWith(2)
    expect(onSelectIndex).not.toHaveBeenCalled()
  })

  it('keeps the selected split when the pointer moves over the route', () => {
    const onSelectSplit = vi.fn<(splitIndex: number | null) => void>()
    const onSelectIndex = vi.fn<(index: number | null) => void>()
    const { map } = mountProvider({
      route: splitRoute,
      onSelectSplit,
      onSelectIndex,
      labels: { split: (index) => `Split ${index}` },
    })

    map.emit('load')
    const splitMarkers = map.markers.filter((element) =>
      element.classList.contains('stride-map-split-marker'),
    )
    splitMarkers[1]!.click()

    map.emit('mousemove', {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.7 },
    })

    expect(onSelectSplit).toHaveBeenCalledExactlyOnceWith(2)
    expect(onSelectIndex).not.toHaveBeenCalled()
    const selected = map.markers.find((element) =>
      element.classList.contains('stride-map-selected-point'),
    )
    expect(selected?.dataset.lngLat).toBe('-9.1,38.71')

    map.emit('click', {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.7 },
    })
    expect(onSelectSplit).toHaveBeenLastCalledWith(null)
    expect(onSelectIndex).toHaveBeenCalledWith(0)
  })

  it('activates a route sample only on click, not on hover', () => {
    const onSelectIndex = vi.fn<(index: number | null) => void>()
    const onActivateIndex = vi.fn<(index: number) => void>()
    const { map } = mountProvider({ route, onSelectIndex, onActivateIndex })
    const event = {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.7 },
    }

    map.emit('load')
    map.emit('mousemove', event)

    expect(onSelectIndex).toHaveBeenCalledWith(0)
    expect(onActivateIndex).not.toHaveBeenCalled()

    map.emit('click', event)

    expect(onActivateIndex).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('activates a route sample when the click targets the hover selection marker', () => {
    const onSelectIndex = vi.fn<(index: number | null) => void>()
    const onActivateIndex = vi.fn<(index: number) => void>()
    const { map } = mountProvider({ route, onSelectIndex, onActivateIndex })
    const event = {
      point: { x: 10, y: 10 },
      lngLat: { lng: -9.1, lat: 38.7 },
    }

    map.emit('load')
    map.emit('mousemove', event)
    const selected = map.markers.find((element) =>
      element.classList.contains('stride-map-selected-point'),
    )
    expect(selected).toBeDefined()

    map.emit('click', { ...event, originalEvent: { target: selected } })

    expect(onActivateIndex).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('adds the replay marker once and updates its position without re-adding it', () => {
    const { map, instance } = mountProvider()

    map.emit('load')
    instance.setReplayPosition?.({ lat: 38.7, lng: -9.1 })
    instance.setReplayPosition?.({ lat: 38.71, lng: -9.12 })
    instance.setReplayPosition?.({ lat: 38.72, lng: -9.14 })

    const replayAdds = () =>
      state.markerAdds.filter((element) =>
        element.classList.contains('stride-map-replay-marker'),
      ).length
    expect(replayAdds()).toBe(1)
    const marker = map.markers.find((element) =>
      element.classList.contains('stride-map-replay-marker'),
    )
    expect(marker?.dataset.lngLat).toBe('-9.14,38.72')

    instance.setReplayPosition?.(null)
    instance.setReplayPosition?.({ lat: 38.73, lng: -9.15 })
    expect(replayAdds()).toBe(2)
  })

  it('reuses replay sources and layers without resetting layout during geometry updates', () => {
    const { map, instance } = mountProvider()
    map.emit('load')
    const sourceAdds = map.sourceAdds.length
    const layerAdds = map.layerAdds.length

    instance.setReplayRoute?.({
      travelled: [],
      remaining: [
        [
          { lat: 38.7, lng: -9.1 },
          { lat: 38.71, lng: -9.1 },
        ],
      ],
    })
    const layoutCalls = map.layoutCalls.length
    const travelled = map.sources.get('stride-replay-travelled')
    const remaining = map.sources.get('stride-replay-remaining')
    expect(travelled).toBeDefined()
    expect(remaining).toBeDefined()
    const travelledUpdates = travelled!.setDataCalls
    const remainingUpdates = remaining!.setDataCalls

    instance.setReplayRoute?.({
      travelled: [
        [
          { lat: 38.7, lng: -9.1 },
          { lat: 38.705, lng: -9.1 },
        ],
      ],
      remaining: [
        [
          { lat: 38.705, lng: -9.1 },
          { lat: 38.71, lng: -9.1 },
        ],
      ],
    })
    instance.setReplayRoute?.({
      travelled: [
        [
          { lat: 38.7, lng: -9.1 },
          { lat: 38.708, lng: -9.1 },
        ],
      ],
      remaining: [
        [
          { lat: 38.708, lng: -9.1 },
          { lat: 38.71, lng: -9.1 },
        ],
      ],
    })

    expect(travelled!.setDataCalls).toBe(travelledUpdates + 2)
    expect(remaining!.setDataCalls).toBe(remainingUpdates + 2)
    expect(map.layoutCalls).toHaveLength(layoutCalls)
    expect(map.sourceAdds).toHaveLength(sourceAdds)
    expect(map.layerAdds).toHaveLength(layerAdds)
    expect(travelled!.data).toMatchObject({
      features: [
        {
          geometry: {
            coordinates: [
              [-9.1, 38.7],
              [-9.1, 38.708],
            ],
          },
        },
      ],
    })
  })

  it('keeps the selected split tooltip when leaving a hovered split marker', () => {
    const { map } = mountProvider({
      route: splitRoute,
      renderSplitTooltip: (splitIndex) => {
        const content = document.createElement('div')
        content.textContent = `Details ${splitIndex}`
        return content
      },
      labels: { split: (index) => `Split ${index}` },
    })

    map.emit('load')
    const splitMarkers = map.markers.filter((element) =>
      element.classList.contains('stride-map-split-marker'),
    )
    splitMarkers[1]!.click()
    const splitPopup = state.popups[state.popups.length - 1]!
    expect(splitPopup.visible).toBe(true)
    expect(splitPopup.content?.textContent).toContain('Split 2')

    splitMarkers[0]!.dispatchEvent(new MouseEvent('mouseenter'))
    expect(splitPopup.content?.textContent).toContain('Split 1')
    splitMarkers[0]!.dispatchEvent(new MouseEvent('mouseleave'))

    expect(splitPopup.visible).toBe(true)
    expect(splitPopup.content?.textContent).toContain('Split 2')
  })
})
