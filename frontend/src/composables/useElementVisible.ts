import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'

/** Options for {@link useElementVisible}. */
export interface UseElementVisibleOptions {
  /** Margin around the viewport used to preload just before an element scrolls in. */
  rootMargin?: string
}

/**
 * Tracks whether an element intersects the viewport with `IntersectionObserver`,
 * so lazy work only runs while the element is visible (or about to be). Without
 * `IntersectionObserver` (tests, very old browsers) it stays `false`, keeping the
 * page cheap; callers that need an eager fallback can check the environment.
 *
 * @param target - Ref to the element to observe.
 * @param options - Optional intersection root margin.
 * @returns A read-only reactive visibility flag.
 */
export function useElementVisible(
  target: Ref<HTMLElement | null>,
  options: UseElementVisibleOptions = {},
): Readonly<Ref<boolean>> {
  const visible = ref(false)
  let observer: IntersectionObserver | null = null

  function disconnect(): void {
    observer?.disconnect()
    observer = null
  }

  watch(
    target,
    (element) => {
      disconnect()
      if (!element || typeof IntersectionObserver === 'undefined') {
        visible.value = false
        return
      }
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            visible.value = entry.isIntersecting
          }
        },
        { rootMargin: options.rootMargin ?? '0px' },
      )
      observer.observe(element)
    },
    { immediate: true, flush: 'post' },
  )

  onScopeDispose(disconnect)

  return readonly(visible)
}
