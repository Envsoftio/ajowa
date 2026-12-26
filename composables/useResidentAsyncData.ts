import type { MaybeRefOrGetter, MultiWatchSources } from 'vue'

type ResidentAsyncDataOptions = {
  watch?: MultiWatchSources
}

export const useResidentAsyncData = <DataT>(
  key: MaybeRefOrGetter<string>,
  handler: (signal: AbortSignal) => Promise<DataT>,
  options: ResidentAsyncDataOptions = {},
) => {
  const nuxtApp = useNuxtApp()
  const authStore = useAuthStore()
  const scopedKey = computed(
    () => `resident:${authStore.me?.user.id ?? 'guest'}:${toValue(key)}`,
  )
  // Keep stale warnings when a resident leaves a tab and comes back before retry finishes.
  const failures = useState('resident-refresh-failures', () => new Set<string>())
  const refreshFailed = computed(() => failures.value.has(scopedKey.value))
  // Keep one result per list. Never reuse rows belonging to different filters.
  const filters = computed(() => JSON.stringify(options.watch?.map(source => toValue(source))))
  const cachedFilters = useState<Record<string, string>>('resident-list-filters', () => ({}))
  const matchesFilters = (resolvedKey: string) =>
    !options.watch || cachedFilters.value[resolvedKey] === filters.value

  const asyncData = useLazyAsyncData<DataT>(
    scopedKey,
    async (_, { signal }) => {
      const requestKey = scopedKey.value
      if (!matchesFilters(requestKey)) failures.value.delete(requestKey)
      const requestFilters = filters.value
      const cachedData = matchesFilters(requestKey)
        ? nuxtApp.payload.data[requestKey] ?? nuxtApp.static.data[requestKey]
        : undefined

      try {
        const result = await handler(signal)
        if (!signal.aborted && requestKey === scopedKey.value) {
          failures.value.delete(requestKey)
          if (requestFilters) cachedFilters.value[requestKey] = requestFilters
        }
        return result
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode
        // Never restore records that were removed or are no longer accessible.
        if (cachedData == null || status === 401 || status === 403 || status === 404) {
          if (!signal.aborted) failures.value.delete(requestKey)
          throw error
        }
        if (!signal.aborted && requestKey === scopedKey.value) {
          failures.value.add(requestKey)
          return cachedData as DataT
        }
        throw error
      }
    },
    {
      // Paint the authenticated mobile shell while independent resources load.
      server: !useRoute().path.startsWith('/my/'),
      ...(options.watch ? { watch: options.watch } : {}),
      dedupe: 'cancel',
      getCachedData: (resolvedKey, app, { cause }) => {
        if (cause !== 'initial' || !matchesFilters(resolvedKey)) return undefined
        return app.payload.data[resolvedKey] ?? app.static.data[resolvedKey]
      },
    },
  )

  const pending = computed(
    () => (asyncData.pending.value && asyncData.data.value == null) ||
      (asyncData.status.value === 'idle' && asyncData.data.value == null),
  )
  const refreshing = computed(() => asyncData.pending.value && !pending.value)
  const changingFilters = computed(() => refreshing.value && !matchesFilters(scopedKey.value))
  const hadCachedData = asyncData.data.value != null
  onMounted(() => {
    if (hadCachedData && !nuxtApp.isHydrating) {
      void asyncData.refresh({ cause: 'refresh:manual', dedupe: 'defer' })
    }
  })

  return { ...asyncData, pending, refreshing, changingFilters, refreshFailed }
}
