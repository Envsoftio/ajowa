import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { MessageChannel } from 'node:worker_threads'

const readSource = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('installed PWA boots a prerendered shell and reuses the session for navigation', async () => {
  const manifest = JSON.parse(await readSource('../public/manifest.webmanifest'))
  const launch = await readSource('../pages/launch.vue')
  const config = await readSource('../nuxt.config.ts')

  assert.equal(manifest.start_url, '/launch.html')
  assert.match(config, /'\/launch\.html': \{ prerender: true \}/)
  assert.match(launch, /onMounted\(launch\)/)
  assert.match(launch, /localStorage\.getItem\('ajowa:pwa-destination'\)/)
  assert.match(launch, /auth\.fetchMe\(/)
  assert.match(launch, /router\.replace\(destination\)/)
  assert.doesNotMatch(launch, /location\.replace|fetch\('\/api\/auth\/me'/)
})

test('auth store remembers only the landing route and clears it on logout', async () => {
  const source = await readSource('../stores/auth.ts')

  assert.match(source, /PWA_DESTINATION_STORAGE_KEY = 'ajowa:pwa-destination'/)
  assert.match(source, /rememberPwaDestination\(this\.me\)/)
  assert.match(source, /rememberPwaDestination\(null\)/)
  assert.doesNotMatch(source, /localStorage\.setItem\([^,]+,\s*JSON\.stringify\(me/)
})

const origin = 'https://ajowa.test'

const worker = async (windows = [], caches) => {
  const listeners = {}
  const opened = []
  const self = {
    location: { origin },
    clients: {
      matchAll: async () => windows,
      openWindow: async url => opened.push(url),
    },
    addEventListener: (name, handler) => { listeners[name] = handler },
  }
  runInNewContext(await readSource('../public/sw.js'), {
    self, URL, MessageChannel, setTimeout, clearTimeout, caches,
  })

  const click = async (link) => {
    let closed = false
    let task
    listeners.notificationclick({
      notification: { data: { link }, close: () => { closed = true } },
      waitUntil: promise => { task = promise },
    })
    assert.ok(closed)
    await task
  }
  return { click, opened, listeners }
}

test('a warm resident notification focuses the existing app without a document navigation', async () => {
  const events = []
  const client = {
    url: origin + '/launch.html',
    focus: async () => { events.push('focus'); return client },
    navigate: async () => { events.push('reload') },
    postMessage: (message, [port]) => {
      events.push(message.type, message.link)
      port.postMessage('accepted')
      port.close()
    },
  }
  const { click, opened } = await worker([client])
  await click('/my/notices?notice=42')
  assert.deepEqual(events, ['focus', 'AJOWA_OPEN_NOTIFICATION', '/my/notices?notice=42'])
  assert.deepEqual(opened, [])
})

test('cold resident notifications preserve the deep link and never open external URLs', async () => {
  const { click, opened } = await worker()
  const target = '/my/notices?notice=a%2Fb&source=push#details'
  await click(origin + target)
  await click('//outside.test/my/notices')
  await click(origin + '//outside.test')
  await click(undefined)
  for (const [i, value] of opened.entries()) {
    const url = new URL(value)
    assert.equal(url.origin, origin)
    assert.equal(url.pathname, '/launch.html')
    assert.equal(decodeURIComponent(url.hash.slice(1)), i === 0 ? target : '/my/notifications')
  }
  assert.equal(opened.length, 4)
})

test('a legacy app that cannot handle messages still opens the notification', async () => {
  const client = {
    url: origin + '/my/dues',
    focus: async () => client,
    postMessage: () => { throw new Error('Window closed') },
    navigate: async () => null,
  }
  const { click, opened } = await worker([client])
  await click('/my/receipts')
  assert.deepEqual(opened, [origin + '/launch.html#%2Fmy%2Freceipts'])
})

test('authenticated HTML, API responses and mutable Nuxt manifests bypass the asset cache', async () => {
  const { listeners } = await worker()
  for (const path of ['/api/auth/me', '/api/my/dues', '/_nuxt/builds/latest.json']) {
    listeners.fetch({
      request: { method: 'GET', url: origin + path },
      respondWith: () => assert.fail('Unexpected interception of ' + path),
    })
  }
  const fresh = {}
  let response
  listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: origin + '/my/dues' },
    preloadResponse: Promise.resolve(fresh),
    respondWith: promise => { response = promise },
  })
  assert.equal(await response, fresh)
})

test('cached public launch paints before the new version arrives and is then updated', async () => {
  let cached = { version: 1 }
  const cache = {
    match: async path => path === '/launch.html' ? cached : undefined,
    put: async (path, response) => {
      assert.equal(path, '/launch.html')
      cached = response
    },
  }
  const { listeners } = await worker([], { open: async () => cache })
  const preload = Promise.withResolvers()
  let response
  let update
  listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: origin + '/launch.html' },
    preloadResponse: preload.promise,
    respondWith: task => { response = task },
    waitUntil: task => { update = task },
  })
  assert.equal((await response).version, 1)
  preload.resolve({ ok: true, url: origin + '/launch.html', clone: () => ({ version: 2 }) })
  await update
  assert.equal(cached.version, 2)
})

test('other role notifications still open their own destinations', async () => {
  const { click, opened } = await worker()
  await click('/service/notifications')
  assert.deepEqual(opened, [origin + '/service/notifications'])
})
