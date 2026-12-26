import { defineStore } from 'pinia'
import type { AuthMe } from '~/types/auth'

const fetchMeRequests = new WeakMap<object, Promise<AuthMe | null>>()
const PWA_DESTINATION_STORAGE_KEY = 'ajowa:pwa-destination'

const rememberPwaDestination = (me: AuthMe | null) => {
  if (!import.meta.client) return

  try {
    if (
      me?.landingRoute.startsWith('/')
      && !me.landingRoute.startsWith('//')
    ) {
      window.localStorage.setItem(PWA_DESTINATION_STORAGE_KEY, me.landingRoute)
      return
    }

    window.localStorage.removeItem(PWA_DESTINATION_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in private browsing; auth must still succeed.
  }
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    me: null as AuthMe | null,
    loading: false,
    loaded: false,
    profilePhotoPreviewUrl: '',
  }),
  getters: {
    isAuthenticated: (state) => state.me != null,
  },
  actions: {
    async fetchMe(force = false, options: { startup?: boolean } = {}) {
      const existingRequest = fetchMeRequests.get(this)

      if (this.loaded && !force) {
        return this.me
      }

      if (existingRequest && !force) {
        return existingRequest
      }

      this.loading = true

      let request!: Promise<AuthMe | null>
      // eslint-disable-next-line prefer-const
      request = (async () => {
        try {
          const requestHeaders = useRequestHeaders(['cookie'])
          const response = await $fetch<{ ok: true; data: AuthMe | null }>('/api/auth/me', {
            credentials: 'include',
            ...(options.startup ? { retry: 0, timeout: 8000 } : {}),
            headers: requestHeaders as HeadersInit,
          })
          if (fetchMeRequests.get(this) !== request) {
            return this.me
          }
          this.me = response.data
          rememberPwaDestination(this.me)
          this.loaded = true
          return this.me
        } catch (error) {
          if (fetchMeRequests.get(this) !== request) {
            return this.me
          }
          if (options.startup) throw error
          this.me = null
          this.loaded = true
          return null
        }
      })()

      fetchMeRequests.set(this, request)
      const clearRequest = () => {
        if (fetchMeRequests.get(this) === request) {
          fetchMeRequests.delete(this)
          this.loading = false
        }
      }
      request.then(clearRequest, clearRequest)

      return request
    },
    async login(payload: { email: string; password: string; rememberMe?: boolean }) {
      await $fetch('/api/auth/sign-in/email', {
        method: 'POST',
        credentials: 'include',
        body: {
          ...payload,
          callbackURL: '/',
        },
      })

      return this.fetchMe(true)
    },
    updateProfilePhoto(payload: {
      profileImagePath: string
      updatedAt: string
      previewUrl: string
    }) {
      if (
        import.meta.client
        && this.profilePhotoPreviewUrl
        && this.profilePhotoPreviewUrl !== payload.previewUrl
      ) {
        URL.revokeObjectURL(this.profilePhotoPreviewUrl)
      }

      this.profilePhotoPreviewUrl = payload.previewUrl

      if (this.me?.user) {
        this.me.user.profileImagePath = payload.profileImagePath
        this.me.user.profileImageUpdatedAt = payload.updatedAt
      }
    },
    clearProfilePhotoPreview() {
      if (import.meta.client && this.profilePhotoPreviewUrl) {
        URL.revokeObjectURL(this.profilePhotoPreviewUrl)
      }

      this.profilePhotoPreviewUrl = ''
    },
    async logout() {
      await $fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'include',
        body: {},
      })

      fetchMeRequests.delete(this)
      this.clearProfilePhotoPreview()
      rememberPwaDestination(null)
      this.me = null
      this.loaded = true
      this.loading = false
    },
    reset() {
      fetchMeRequests.delete(this)
      this.clearProfilePhotoPreview()
      this.me = null
      this.loaded = false
      this.loading = false
    },
  },
})
