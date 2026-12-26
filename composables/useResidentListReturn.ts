type ListQuery = Record<string, string | number>
type ListPosition = {
  query: ListQuery
  top: number
  id: string
  cardTop: number | undefined
}

const findCard = (root: HTMLElement | undefined, id: string) =>
  root?.querySelector<HTMLElement>(`[data-list-id="${CSS.escape(id)}"]`)

export const useResidentListPosition = (path: string) => {
  const userId = useAuthStore().me?.user.id
  return useState<ListPosition | null>(`resident-list:${userId}:${path}`, () => null)
}

// Preserve only the trip into a detail screen. A fresh visit starts unfiltered.
export const useResidentListReturn = (query: ListQuery) => {
  const position = useResidentListPosition(useRoute().path)
  const previous = position.value
  if (previous) Object.assign(query, previous.query)
  position.value = null

  const listRoot = ref<HTMLElement>()
  onBeforeRouteLeave((to, from) => {
    if (to.params.id && to.path.startsWith(from.path + '/')) {
      const id = String(to.params.id)
      position.value = {
        id,
        cardTop: findCard(listRoot.value, id)?.getBoundingClientRect().top,
        query: { ...query },
        top: listRoot.value?.closest('main')?.scrollTop ?? 0,
      }
    }
  })

  // Wait for the results, including on a cold reload of a list without cached rows.
  if (previous?.top) {
    const stop = watch(listRoot, (root) => {
      if (!root) return
      stop()
      requestAnimationFrame(() => {
        const main = root.closest('main')
        const card = findCard(root, previous.id)
        if (!main) return
        if (!card || previous.cardTop == null) {
          main.scrollTop = previous.top
          return
        }
        // Offscreen cards have estimated heights. Restore the visible card, not an estimate.
        card.scrollIntoView({ block: 'center', behavior: 'instant' })
        main.scrollTop += card.getBoundingClientRect().top - previous.cardTop
      })
    }, { flush: 'post' })
  }
  return listRoot
}
