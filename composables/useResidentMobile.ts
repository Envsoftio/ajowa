// Match the card breakpoint without rerendering on keyboard or address bar resize.
export const useResidentMobile = () => {
  const mobile = ref(false)
  let media: MediaQueryList | undefined
  const update = () => { mobile.value = Boolean(media?.matches) }

  onMounted(() => {
    media = window.matchMedia('(max-width: 768px)')
    update()
    media.addEventListener('change', update)
  })
  onUnmounted(() => media?.removeEventListener('change', update))

  return mobile
}
