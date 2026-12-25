import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MapActivityRoute, MapRenderOptions } from '@/composables/useMapProvider'

import { createMapLibreMapProvider } from '@/providers/maplibreMapProvider'

const state = vi.hoisted(() => ({
  maps: [] as Array<{
    handlers: Map<string, Array<(event: unknown) => void>>
    images: Set<string>
    markers: HTMLElement[]
    emit: (type: string, event?: unknown) => void
  }>,
}))

vi.mock('maplibre-gl', () => {
  class FakeMap {
    handlers = new Map<string, Array<(event: unknown) => void>>()
    images = new Set<string>()
    markers: HTMLElement[] = []

    constructor() {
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

    addSource(): void {}
    addLayer(): void {}
    getSource(): undefined {
      return undefined
    }

    getLayer(): undefined {
      return undefined
    }

    setLayoutProperty(): void {}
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
      state.maps.at(-1)?.markers.push(options.element)
    }

    setLngLat(lngLat: [number, number]): this {
      this.element.dataset.lngLat = lngLat.join(',')
      return this
    }

    addTo(): this {
      return this
    }

    remove(): void {}
  }

  class FakePopup {
    setLngLat(): this {
      return this
    }

    setDOMContent(): this {
      return this
    }

    addTo(): this {
      return this
    }

    remove(): void {}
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
  return { map: state.maps.at(-1)!, instance }
}

describe('MapLibre map provider', () => {
  beforeEach(() => {
    state.maps.length = 0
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
})
