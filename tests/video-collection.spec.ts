import { expect, test, _electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import Vue from '@vitejs/plugin-vue'
import { createSvgIconsPlugin } from 'vite-plugin-svg-icons'
import {
  videoIdentity,
  videoRoute,
  videoCreators,
  videoSearchText,
  recommendedVideoPage,
  discoveryVideoPage
} from '../src/renderer/utils/videoCollection'

let directory: string, server: ViteDevServer, app: ElectronApplication, page: Page
const calls: Array<{ path: string; params: Record<string, string> }> = []
const errors: string[] = []
let mode = 'ready'
let delayMv = false
let subscriptionGate: Promise<void> | undefined
let recommendationGate: Promise<void> | undefined
let latestGate: Promise<void> | undefined

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'vutron-video-collection-'))
  server = await createServer({
    configFile: false,
    cacheDir: join(directory, 'vite-cache'),
    root: resolve('tests/fixtures/video-collection'),
    optimizeDeps: {
      noDiscovery: true,
      include: [
        'vue',
        'vue-router',
        'pinia',
        'vue-i18n',
        'axios',
        'js-cookie',
        'lodash',
        'lodash/cloneDeep',
        'plyr',
        'dayjs',
        'dayjs/plugin/duration',
        'dayjs/plugin/relativeTime',
        'trickling'
      ]
    },
    resolve: { alias: { '@': resolve('src') } },
    server: { host: '127.0.0.1', port: 0, watch: null, fs: { allow: [resolve('.')] } },
    plugins: [
      Vue(),
      createSvgIconsPlugin({
        iconDirs: [resolve('src/renderer/assets/icons')],
        symbolId: 'icon-[dir]-[name]'
      }),
      {
        name: 'video-fixture',
        enforce: 'pre',
        resolveId(source, importer) {
          if (
            importer?.includes('LibraryMusic.vue') &&
            (source.endsWith('/VirtualTrackList.vue') || source.endsWith('/VirtualCoverRow.vue'))
          )
            return '\0video-fixture-track-list'
          if (source === '../store/player') return '\0video-fixture-player'
        },
        load(id) {
          if (id === '\0video-fixture-track-list') return `export default {render(){return null}}`
          if (id === '\0video-fixture-player')
            return `import {defineStore} from 'pinia'; import {ref} from 'vue'; export const usePlayerStore=defineStore('player',()=>({playing:ref(false),volume:ref(0.5),playOrPause(){}}))`
        },
        configureServer(server) {
          server.middlewares.use('/netease', (req, res) => {
            const url = new URL(req.url!, 'http://fixture')
            calls.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) })
            let body: any = { code: 200, data: {} }
            if (url.pathname === '/mv/detail')
              body.data = {
                id: 123,
                name: 'MV one',
                artistName: 'Singer',
                brs: [{ br: 1080 }, { br: 720 }]
              }
            if (url.pathname === '/mv/url')
              body.data = {
                url: 'https://media.test/mv.webm',
                r: Number(url.searchParams.get('r'))
              }
            if (url.pathname === '/video/detail')
              body.data = {
                vid: url.searchParams.get('id'),
                title: 'Video lesson',
                creator: { userId: 11, nickname: 'Teacher' },
                resolutions: [{ resolution: 720 }]
              }
            if (url.pathname === '/video/url')
              body.urls = [
                { url: mode === 'unavailable' ? null : 'https://media.test/video.webm', r: 720 }
              ]
            if (url.pathname === '/video/sub' && mode === 'partial') body = { code: 500 }
            if (url.pathname === '/resource/like' && mode === 'action-failed') body = { code: 500 }
            if (url.pathname === '/mv/all') {
              const offset = Number(url.searchParams.get('offset') || 0)
              const limit = Number(url.searchParams.get('limit') || 12)
              body = {
                code: 200,
                hasMore: offset < 24,
                data: Array.from({ length: limit }, (_, index) => ({
                  id: 1000 + offset + index,
                  name: 'Latest MV ' + (offset + index),
                  artistName: 'Artist'
                }))
              }
              if (mode === 'content-failed') body = { code: 503 }
            }
            if (url.pathname === '/search') {
              const offset = Number(url.searchParams.get('offset') || 0)
              const keyword = url.searchParams.get('keywords') || ''
              body = {
                code: 200,
                result: {
                  videoCount: 36,
                  videos: Array.from({ length: 12 }, (_, index) => ({
                    vid: 'SEARCH-' + keyword + '-' + (offset + index),
                    title: keyword + ' video ' + (offset + index),
                    creator: [{ userId: 21, userName: 'Search creator' }]
                  }))
                }
              }
              if (mode === 'content-failed') body = { code: 503 }
            }
            if (url.pathname === '/video/timeline/recommend') {
              const first = {
                type: 1,
                data: {
                  vid: 'REC-A',
                  title: 'Recommended one',
                  creator: { userId: 20, nickname: 'New creator' },
                  urlInfo: { url: 'https://media.test/unneeded.webm' }
                }
              }
              body =
                Number(url.searchParams.get('offset')) === 0
                  ? {
                      code: 200,
                      hasmore: true,
                      datas: [
                        first,
                        first,
                        { type: 9, data: { advertisement: true } },
                        { type: 1, data: { vid: 'REC-B', title: 'Recommended two' } }
                      ]
                    }
                  : {
                      code: 200,
                      hasmore: false,
                      datas: [{ type: 1, data: { vid: 'REC-C', title: 'Next batch video' } }]
                    }
              if (
                (mode === 'feed-end' && Number(url.searchParams.get('offset')) > 0) ||
                Number(url.searchParams.get('offset')) >= 999
              )
                body = { code: 200, datas: [], hasmore: false }
              if (mode === 'feed-failed') body = { code: 503 }
            }
            if (url.pathname === '/mv/sublist') {
              body.data = [
                { vid: '123', type: 0, title: 'MV one', creator: [] },
                { vid: 'A1B2C3', type: 1, title: 'Video lesson', creator: [] },
                { vid: 'GONE', type: 1, title: 'Unavailable video', creator: [] }
              ]
              if (mode === 'long-collection') {
                const offset = Number(url.searchParams.get('offset'))
                const count = 1050
                body.count = count
                body.data = Array.from(
                  { length: Math.min(Number(url.searchParams.get('limit')), count - offset) },
                  (_, index) => ({
                    vid: 'LONG-' + (offset + index),
                    type: 1,
                    title: 'Concert ' + (offset + index)
                  })
                )
              }
              if (mode === 'saved-scroll') {
                body.data = Array.from({ length: 60 }, (_, index) => ({
                  vid: 'SAVED-' + index,
                  type: 1,
                  title: (index % 2 === 0 ? 'Concert ' : 'Other ') + index
                }))
              }
              if (mode === 'offline') body = { code: 503 }
            }
            if (url.pathname === '/comment/new')
              body.data = { comments: [], totalCount: 0, hasMore: false }
            res.setHeader('content-type', 'application/json')
            const send = () => res.end(JSON.stringify(body))
            if (url.pathname === '/video/timeline/recommend' && recommendationGate)
              void recommendationGate.then(send)
            else if (url.pathname === '/mv/all' && latestGate) void latestGate.then(send)
            else if (url.pathname === '/video/sub' && subscriptionGate)
              void subscriptionGate.then(send)
            else if (
              mode === 'slow-details' &&
              (url.pathname === '/mv/detail/info' ||
                (url.pathname === '/mv/url' && url.searchParams.get('r') === '720'))
            )
              setTimeout(send, 2500)
            else if (url.pathname === '/mv/detail' && delayMv) setTimeout(send, 250)
            else send()
          })
        }
      }
    ]
  })
  await server.listen()
  writeFileSync(
    join(directory, 'bootstrap.cjs'),
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'profile'))}+'-'+process.pid);app.whenReady().then(()=>{const win=new BrowserWindow({show:true,width:1000,height:800,webPreferences:{contextIsolation:true,sandbox:true}});win.loadURL(${JSON.stringify(server.resolvedUrls!.local[0])})})`
  )
})
test.beforeEach(async () => {
  calls.length = 0
  errors.length = 0
  mode = 'ready'
  delayMv = false
  subscriptionGate = undefined
  recommendationGate = undefined
  latestGate = undefined
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ args: [join(directory, 'bootstrap.cjs'), '--no-sandbox'], env })
  page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://media.test/**', (route) =>
    route.fulfill({
      contentType: 'video/webm',
      body: readFileSync(resolve('tests/fixtures/video-collection/sample.webm'))
    })
  )
  await page.waitForLoadState('networkidle')
  await page
    .waitForFunction(() => !!(window as any).videoProbe, undefined, { timeout: 10000 })
    .catch(() => {
      throw new Error(errors.join(' | ') || 'Fixture initialization failed')
    })
})
test.afterEach(async () => {
  await app?.close()
})
test.afterAll(async () => {
  await server?.close()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

const navigate = (id: string, type: string) =>
  page.evaluate(
    ({ id, type }) =>
      (window as any).videoProbe.router.push({ path: `/mv/${id}`, query: { type } }),
    { id, type }
  )

test('recognizes mixed collection identities and creator search', () => {
  expect(videoIdentity({ vid: '123', type: 0 })).toEqual({ id: '123', kind: 'mv', key: 'mv:123' })
  expect(videoIdentity({ vid: 'A1B2C3', type: 1 }).kind).toBe('video')
  expect(videoIdentity({ id: 'A1B2C3' }).kind).toBe('video')
  expect(videoRoute({ vid: 'A1B2C3', type: 1 }).query.type).toBe('video')
  expect(videoCreators({ creator: [] })).toBe('')
  expect(videoSearchText({ title: 'Lesson', creator: [{ userName: 'Teacher' }] })).toBe(
    'lesson teacher'
  )
})

test('searches, confirms batch removal and preserves failed video selections', async () => {
  await page.getByRole('searchbox').fill('teacher')
  await expect(page.locator('.mv')).toHaveCount(1)
  await page.getByRole('searchbox').fill('')
  await page.getByRole('button', { name: '管理', exact: true }).click()
  await page.getByRole('checkbox', { name: '选择 MV one', exact: true }).check()
  await page.getByRole('checkbox', { name: '选择 Video lesson', exact: true }).check()
  await page.getByRole('button', { name: '取消收藏', exact: true }).click()
  await expect(page.getByText('取消收藏选中的 2 项？此操作会同步到网易云账号。')).toBeVisible()
  expect(calls.filter((call) => call.path.endsWith('/sub'))).toHaveLength(0)
  await page
    .locator('.confirmation-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click()
  await expect(page.locator('.mv')).toHaveCount(3)
  await page.screenshot({ path: '/tmp/vutron-video-collection-manager.png' })
  mode = 'partial'
  await page.getByRole('button', { name: '取消收藏', exact: true }).click()
  await page
    .locator('.confirmation-actions')
    .getByRole('button', { name: '取消收藏', exact: true })
    .click()
  await expect(page.getByRole('status')).toContainText('已取消收藏 1 项，1 项失败')
  await expect(page.locator('.mv')).toHaveCount(2)
  await expect(page.getByRole('checkbox', { name: '选择 Video lesson', exact: true })).toBeChecked()
  expect(calls.find((call) => call.path === '/mv/sub')?.params).toMatchObject({
    mvid: '123',
    t: '0'
  })
  expect(calls.find((call) => call.path === '/video/sub')?.params).toMatchObject({
    id: 'A1B2C3',
    t: '0'
  })
  mode = 'ready'
  await page.getByRole('button', { name: '取消收藏', exact: true }).click()
  await page
    .locator('.confirmation-actions')
    .getByRole('button', { name: '取消收藏', exact: true })
    .click()
  await expect(page.getByRole('status')).toHaveText('已取消收藏 1 项')
  await expect(page.locator('.mv')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('all saved pages are searchable, windowed and restored at the selected card', async () => {
  mode = 'long-collection'
  await page.getByRole('button', { name: '刷新收藏' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as any).videoProbe.data.liked.mvs.length))
    .toBe(1050)
  expect(calls.filter((c) => c.path === '/mv/sublist').map((c) => c.params.offset)).toEqual([
    '0',
    '200',
    '400',
    '600',
    '800',
    '1000'
  ])
  expect(await page.locator('.mv').count()).toBeLessThan(80)
  await page.getByRole('searchbox').fill('Concert 1049')
  await expect(page.locator('.mv')).toHaveCount(1)
  await page.getByRole('searchbox').fill('')
  await page.locator('#main').evaluate((el) => (el.scrollTop = el.scrollHeight))
  const end = page.locator('[data-video-key="video:LONG-1049"]')
  await expect(end).toBeInViewport()
  const top = (await end.boundingBox())!.y
  await end.getByRole('link').click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect
    .poll(async () => Math.abs(((await end.boundingBox())?.y ?? -1000) - top))
    .toBeLessThan(12)
  expect(errors).toEqual([])
})

test('starts playback before slow likes and alternative qualities and keeps the loaded media element', async () => {
  mode = 'slow-details'
  await navigate('123', 'mv')
  await expect
    .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThan(0)
  await expect(page.getByRole('button', { name: '点赞' })).toBeDisabled()
  await page.locator('video').evaluate((v) => (v.dataset.initial = 'yes'))
  await expect(page.locator('.video-quality')).toBeVisible()
  await expect(page.locator('video')).toHaveAttribute('data-initial', 'yes')
  await expect(page.getByRole('button', { name: '点赞' })).toBeEnabled()
  await page.locator('.video-quality').selectOption('720')
  await expect(page.locator('.video-quality')).toHaveValue('720')
  await expect
    .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThan(0)
  await navigate('A1B2C3', 'video')
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  mode = 'ready'
  await navigate('123', 'mv')
  await expect(page.locator('.video-quality')).toHaveValue('720')
  expect(errors).toEqual([])
})

test('Chinese collection controls and mixed video cards fit the same row width', async ({}, testInfo) => {
  await page.route('https://covers.test/**', (route) => {
    const key = new URL(route.request().url()).pathname.slice(1)
    const file = key === 'forest' ? 'default.jpg' : 'branding/recommend-' + key + '.jpg'
    return route.fulfill({
      contentType: 'image/jpeg',
      body: readFileSync(resolve('src/public/images/' + file))
    })
  })
  await page.evaluate(() => {
    const cards = [
      ['forest', '林间片刻', '晨光'],
      ['beach', '海风与钢琴', '日落电台'],
      ['sakura', '四月的信', '春日合奏团'],
      ['snow', '雪夜来信', '北方小调']
    ]
    ;(window as any).videoProbe.data.liked.mvs = cards.map(([cover, title, artistName], i) => ({
      vid: String(i + 100),
      type: i % 2,
      title,
      artistName,
      coverUrl: 'https://covers.test/' + cover
    }))
  })
  const panel = page.locator('.library-videos')
  await expect(panel.locator('.mv')).toHaveCount(4)
  await panel
    .locator('img')
    .evaluateAll((images) => Promise.all(images.map((i) => (i as HTMLImageElement).decode())))
  await page.mouse.move(0, 0)
  await panel.screenshot({ path: testInfo.outputPath('videos-zh.png'), animations: 'disabled' })
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})

test('plays numeric MVs and string video IDs using separate endpoints and video comments', async () => {
  await page.getByRole('link', { name: 'MV one', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('MV one')
  await expect
    .poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState))
    .toBeGreaterThan(0)
  expect(calls.some((call) => call.path === '/mv/detail' && call.params.mvid === '123')).toBe(true)
  await navigate('A1B2C3', 'video')
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await expect
    .poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState))
    .toBeGreaterThan(0)
  expect(calls.some((call) => call.path === '/video/detail' && call.params.id === 'A1B2C3')).toBe(
    true
  )
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.path === '/comment/new' && call.params.type === '5' && call.params.id === 'A1B2C3'
      )
    )
    .toBe(true)
  expect(calls.some((call) => Object.values(call.params).includes('NaN'))).toBe(false)
  await page.evaluate(() => (window as any).videoProbe.router.push('/'))
  await expect(page.locator('video')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shows unavailable-video feedback and retries without stale route results replacing the current video', async () => {
  mode = 'unavailable'
  await navigate('GONE', 'video')
  await expect(page.getByRole('status')).toContainText('视频暂时无法播放')
  mode = 'ready'
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(0)
  delayMv = true
  await navigate('123', 'mv')
  await expect
    .poll(() => calls.filter((call) => call.path === '/mv/detail').length)
    .toBeGreaterThan(0)
  await navigate('A1B2C3', 'video')
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await expect
    .poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState))
    .toBeGreaterThan(0)
  await new Promise((resolve) => setTimeout(resolve, 350))
  await expect(page.locator('.video-info .title')).not.toContainText('MV one')
  expect(errors).toEqual([])
})

test('failed refresh preserves the existing collection', async () => {
  mode = 'offline'
  await page.getByRole('button', { name: '刷新收藏', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('刷新失败，请稍后重试。')
  await expect(page.locator('.mv')).toHaveCount(3)
  expect(errors).toEqual([])
})

test('account switch during batch removal leaves the new account collection untouched', async () => {
  let release!: () => void
  subscriptionGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.getByRole('button', { name: '管理', exact: true }).click()
  await page.getByRole('button', { name: '全选当前结果', exact: true }).click()
  await page.getByRole('button', { name: '取消收藏', exact: true }).click()
  await page
    .locator('.confirmation-actions')
    .getByRole('button', { name: '取消收藏', exact: true })
    .click()
  await expect
    .poll(() => calls.some((call) => call.path === '/video/sub' && call.params.id === 'A1B2C3'))
    .toBe(true)
  await page.evaluate(() => {
    const data = (window as any).videoProbe.data
    data.user.userId = 456
    data.liked.mvs = [{ vid: 'NEW', type: 1, title: 'New account video' }]
  })
  release()
  await expect(page.locator('.mv')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'New account video', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '管理', exact: true })).toBeEnabled()
  expect(calls.some((call) => call.path === '/video/sub' && call.params.id === 'GONE')).toBe(false)
  expect(errors).toEqual([])
})

test('back and forward restore the library video tab after opening a saved video', async () => {
  await page.evaluate(() => (window as any).videoProbe.router.push('/library'))
  await expect(page.locator('.library .tabs')).toBeVisible()
  await page.locator('.library .tab').filter({ hasText: 'MV 与视频' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as any).videoProbe.router.currentRoute.value.query.tab))
    .toBe('mvs')
  await page.getByRole('link', { name: 'Video lesson', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(page.locator('.library .tab.active')).toHaveText('MV 与视频')
  await expect(page.locator('.library-videos')).toBeVisible()
  await expect(page.getByRole('button', { name: '管理', exact: true })).toBeVisible()
  await page.evaluate(() => (window as any).videoProbe.router.forward())
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(page.locator('.library .tab.active')).toHaveText('MV 与视频')
  expect(errors).toEqual([])
})

test('labeled like and collection buttons expose their states and update after success', async () => {
  await navigate('A1B2C3', 'video')
  const like = page.getByRole('button', { name: '点赞', exact: true })
  await expect(like).toBeEnabled()
  await expect(like).toHaveAttribute('aria-pressed', 'false')
  await like.click()
  const unlike = page.getByRole('button', { name: '取消点赞', exact: true })
  await expect(unlike).toHaveAttribute('aria-pressed', 'true')
  await expect(unlike).toContainText('已点赞')
  await expect(unlike.locator('.action-count')).toHaveText('1')
  const uncollect = page.getByRole('button', { name: '取消收藏', exact: true })
  await expect(uncollect).toHaveAttribute('aria-pressed', 'true')
  await expect(uncollect).toContainText('已收藏')
  expect(
    await unlike.evaluate((button) => ({
      font: getComputedStyle(button).fontSize,
      icon: getComputedStyle(button.querySelector('svg')!).width,
      count: getComputedStyle(button.querySelector('.action-count')!).fontSize
    }))
  ).toEqual({ font: '12px', icon: '22px', count: '12px' })
  await page.screenshot({ path: '/tmp/vutron-video-action-buttons.png' })
  await uncollect.click()
  const collect = page.getByRole('button', { name: '收藏', exact: true })
  await expect(collect).toHaveAttribute('aria-pressed', 'false')
  await collect.click()
  await expect(page.getByRole('button', { name: '取消收藏', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await unlike.click()
  await expect(page.getByRole('button', { name: '点赞', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  )
  mode = 'action-failed'
  await page.getByRole('button', { name: '点赞', exact: true }).click()
  await expect(page.getByRole('button', { name: '点赞', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '点赞', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  )
  expect(
    calls.filter((call) => call.path === '/resource/like').map((call) => call.params.t)
  ).toEqual(['1', '0', '1'])
  expect(errors).toEqual([])
})

test('recommendation pages deduplicate cards, omit playback payloads and preserve raw offsets', () => {
  const row = {
    type: 1,
    data: {
      vid: 'REC',
      title: 'New video',
      creator: { userId: 20, nickname: 'Creator' },
      urls: ['private-stream-payload']
    }
  }
  const page = recommendedVideoPage(
    { code: 200, hasmore: true, datas: [row, row, { data: { advertisement: true } }] },
    10
  )
  expect(page.items).toHaveLength(1)
  expect(page.items[0]).toMatchObject({
    id: 'REC',
    type: 'video',
    title: 'New video',
    creator: [{ userId: 20, userName: 'Creator' }]
  })
  expect(JSON.stringify(page.items)).not.toContain('private-stream-payload')
  expect(page.nextOffset).toBe(13)
  expect(page.hasMore).toBe(true)
  expect(recommendedVideoPage({ code: 200, datas: [], hasmore: false }, 13).hasMore).toBe(false)
  expect(() => recommendedVideoPage({ code: 503 }, 0)).toThrow()
})

test('discovers uncollected videos, replaces batches and restores discovery after playback', async () => {
  expect(calls.some((call) => call.path === '/video/timeline/recommend')).toBe(false)
  await page.evaluate(() => (window as any).videoProbe.router.push('/library?tab=mvs'))
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toBeVisible()
  await expect(page.locator('.mv')).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).videoProbe.data.liked.mvs.length)).toBe(3)
  await page.getByRole('button', { name: '换一批', exact: true }).click()
  await expect(page.locator('.mv')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Next batch video', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toHaveCount(0)
  expect(
    calls
      .filter((call) => call.path === '/video/timeline/recommend')
      .map((call) => call.params.offset)
  ).toEqual(['0', '4'])
  await page.getByRole('link', { name: 'Next batch video', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await expect(page.getByRole('button', { name: '收藏', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  )
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(page.getByRole('button', { name: '发现视频', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect(page.getByRole('link', { name: 'Next batch video', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '换一批', exact: true })).toBeDisabled()
  expect(
    await page.evaluate(
      () => (window as any).videoProbe.router.currentRoute.value.query.videoOffset
    )
  ).toBe('4')
  expect(errors).toEqual([])
})

test('failed discovery can reload and late discovery results do not replace the collection', async () => {
  mode = 'feed-failed'
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('推荐视频加载失败，请稍后重新加载。')
  mode = 'ready'
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '我的收藏', exact: true }).click()
  let release!: () => void
  recommendationGate = new Promise<void>((resolve) => {
    release = resolve
  })
  const previous = calls.filter((call) => call.path === '/video/timeline/recommend').length
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect
    .poll(() => calls.filter((call) => call.path === '/video/timeline/recommend').length)
    .toBe(previous + 1)
  await page.getByRole('button', { name: '我的收藏', exact: true }).click()
  release()
  await expect(page.locator('.mv')).toHaveCount(3)
  await expect(page.getByRole('link', { name: 'MV one', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '我的收藏', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(errors).toEqual([])
})

test('an empty next batch keeps the previous cards and reload starts from the first page', async () => {
  mode = 'feed-end'
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect(page.locator('.mv')).toHaveCount(2)
  await page.getByRole('button', { name: '换一批', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('已经是最后一批视频，可以重新加载。')
  await expect(page.locator('.mv')).toHaveCount(2)
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '换一批', exact: true })).toBeDisabled()
  expect(
    await page.evaluate(
      () => (window as any).videoProbe.router.currentRoute.value.query.videoOffset
    )
  ).toBeUndefined()
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByRole('button', { name: '换一批', exact: true })).toBeEnabled()
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(page.locator('.mv')).toHaveCount(2)
  expect(
    calls
      .filter((call) => call.path === '/video/timeline/recommend')
      .map((call) => call.params.offset)
  ).toEqual(['0', '4', '0'])
  expect(errors).toEqual([])
})

test('restoring an old empty recommendation offset recovers to the first page', async () => {
  await page.evaluate(() =>
    (window as any).videoProbe.router.push('/library?tab=mvs&videoView=discover&videoOffset=999')
  )
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toBeVisible()
  await expect(page.locator('.mv')).toHaveCount(2)
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).videoProbe.router.currentRoute.value.query.videoOffset)
    )
    .toBeUndefined()
  expect(
    calls
      .filter((call) => call.path === '/video/timeline/recommend')
      .map((call) => call.params.offset)
  ).toEqual(['999', '0'])
  expect(errors).toEqual([])
})

test('collection and discovery use compact secondary controls below the main tabs', async () => {
  await page.evaluate(() => (window as any).videoProbe.router.push('/library?tab=mvs'))
  const collection = page.getByRole('button', { name: '我的收藏', exact: true })
  await expect(collection).toBeVisible()
  const sizes = await page.evaluate(() => {
    const secondary = document.querySelector('.video-source-tab')!
    const primary = document.querySelector('.library .tab.active')!
    return {
      secondaryHeight: secondary.getBoundingClientRect().height,
      primaryHeight: primary.getBoundingClientRect().height,
      secondaryFont: parseFloat(getComputedStyle(secondary).fontSize),
      primaryFont: parseFloat(getComputedStyle(primary).fontSize),
      shadow: getComputedStyle(secondary).boxShadow
    }
  })
  expect(sizes.secondaryHeight).toBeLessThan(sizes.primaryHeight)
  expect(sizes.secondaryFont).toBeLessThan(sizes.primaryFont)
  expect(sizes.shadow).toBe('none')
  await page.screenshot({ path: '/tmp/vutron-video-secondary-tabs.png' })
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect(page.getByRole('button', { name: '发现视频', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(errors).toEqual([])
})

test('MV and search pages keep source-specific pagination and content identities', () => {
  const latest = discoveryVideoPage(
    {
      code: 200,
      hasMore: true,
      data: [{ id: 101, name: 'New MV', artists: [{ id: 4, name: 'Artist' }] }]
    },
    12,
    'latest'
  )
  expect(latest.items[0]).toMatchObject({
    id: '101',
    type: 'mv',
    title: 'New MV',
    artistName: 'Artist'
  })
  expect(latest.nextOffset).toBe(13)
  const searchPage = discoveryVideoPage(
    { code: 200, result: { videoCount: 13, videos: [{ vid: 'VID', title: 'Video match' }] } },
    12,
    'search'
  )
  expect(searchPage.items[0]).toMatchObject({ id: 'VID', type: 'video' })
  expect(searchPage.hasMore).toBe(false)
  expect(() => discoveryVideoPage({ code: 200, result: {} }, 0, 'search')).toThrow()
})

test('latest MV browsing continues across three distinct batches in release order', async () => {
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await page.getByRole('combobox', { name: '内容来源', exact: true }).selectOption('latest')
  await expect(page.getByRole('link', { name: 'Latest MV 0', exact: true })).toBeVisible()
  await expect(page.locator('.mv')).toHaveCount(12)
  await page.getByRole('button', { name: '换一批', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Latest MV 12', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Latest MV 0', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '换一批', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Latest MV 24', exact: true })).toBeVisible()
  await expect(page.locator('.mv')).toHaveCount(12)
  await expect(page.getByRole('button', { name: '换一批', exact: true })).toBeDisabled()
  expect(
    calls
      .filter((call) => call.path === '/mv/all')
      .map((call) => ({ offset: call.params.offset, order: call.params.order }))
  ).toEqual([
    { offset: '0', order: '最新' },
    { offset: '12', order: '最新' },
    { offset: '24', order: '最新' }
  ])
  await page.getByRole('link', { name: 'Latest MV 24', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('MV one')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(page.getByRole('combobox', { name: '内容来源', exact: true })).toHaveValue('latest')
  await expect(page.getByRole('link', { name: 'Latest MV 24', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('video search submits keywords, paginates results and restores them after playback', async () => {
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await page.getByRole('combobox', { name: '内容来源', exact: true }).selectOption('search')
  await expect(page.getByRole('status')).toHaveText('输入关键词，搜索收藏之外的视频。')
  expect(calls.some((call) => call.path === '/search')).toBe(false)
  await page.getByRole('searchbox', { name: '输入视频关键词', exact: true }).fill('piano')
  await page.getByRole('searchbox', { name: '输入视频关键词', exact: true }).press('Enter')
  await expect(page.getByRole('link', { name: 'piano video 0', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '换一批', exact: true }).click()
  await expect(page.getByRole('link', { name: 'piano video 12', exact: true })).toBeVisible()
  await expect(page.locator('.mv')).toHaveCount(12)
  expect(
    calls
      .filter((call) => call.path === '/search')
      .map((call) => ({
        type: call.params.type,
        keyword: call.params.keywords,
        offset: call.params.offset
      }))
  ).toEqual([
    { type: '1014', keyword: 'piano', offset: '0' },
    { type: '1014', keyword: 'piano', offset: '12' }
  ])
  await page.getByRole('link', { name: 'piano video 12', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(page.getByRole('combobox', { name: '内容来源', exact: true })).toHaveValue('search')
  await expect(page.getByRole('searchbox', { name: '输入视频关键词', exact: true })).toHaveValue(
    'piano'
  )
  await expect(page.getByRole('link', { name: 'piano video 12', exact: true })).toBeVisible()
  await page.getByRole('searchbox', { name: '输入视频关键词', exact: true }).fill('live')
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await expect(page.getByRole('link', { name: 'live video 0', exact: true })).toBeVisible()
  expect(calls.filter((call) => call.path === '/search').at(-1)?.params.offset).toBe('0')
  await page.screenshot({ path: '/tmp/vutron-video-source-selector.png' })
  expect(errors).toEqual([])
})

test('switching content source discards a delayed recommendation response', async () => {
  let release!: () => void
  recommendationGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.getByRole('button', { name: '发现视频', exact: true }).click()
  await expect
    .poll(() => calls.some((call) => call.path === '/video/timeline/recommend'))
    .toBe(true)
  await page.getByRole('combobox', { name: '内容来源', exact: true }).selectOption('latest')
  await expect(page.getByRole('link', { name: 'Latest MV 0', exact: true })).toBeVisible()
  const oldResponse = page.waitForResponse((response) =>
    response.url().includes('/video/timeline/recommend')
  )
  release()
  await oldResponse
  await expect(page.getByRole('combobox', { name: '内容来源', exact: true })).toHaveValue('latest')
  await expect(page.getByRole('link', { name: 'Latest MV 0', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Recommended one', exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('keeps batch removal above the player while scrolling to the last saved video', async () => {
  await page.addStyleTag({
    content: '.library-videos { height: 100vh; overflow-y: auto; box-sizing: border-box; }'
  })
  await page.evaluate(() => {
    ;(window as any).videoProbe.data.liked.mvs = Array.from({ length: 48 }, (_, index) => ({
      vid: 'SCROLL-' + index,
      type: 1,
      title: 'Saved video ' + (index + 1)
    }))
  })
  await page.getByRole('button', { name: '管理', exact: true }).click()
  const collection = page.locator('.library-videos')
  await collection.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  const lastCard = page.locator('.mv').last()
  const checkbox = lastCard.getByRole('checkbox', { name: '选择 Saved video 48' })
  const dock = page.getByRole('group', { name: '管理', exact: true })
  const remove = dock.getByRole('button', { name: '取消收藏', exact: true })
  const [cardBounds, dockBounds] = await Promise.all([lastCard.boundingBox(), dock.boundingBox()])
  const height = await page.evaluate(() => window.innerHeight)
  expect(cardBounds!.y + cardBounds!.height).toBeLessThan(dockBounds!.y)
  expect(dockBounds!.y + dockBounds!.height).toBeLessThanOrEqual(height - 64)
  await checkbox.check()
  await expect(dock).toContainText('已选 1 项')
  const scrollTop = await collection.evaluate((element) => element.scrollTop)
  expect(scrollTop).toBeGreaterThan(1000)
  expect(
    await remove.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
  ).toBe(true)
  await remove.click()
  await expect(page.getByRole('dialog')).toContainText('取消收藏选中的 1 项')
  expect(
    Math.abs((await collection.evaluate((element) => element.scrollTop)) - scrollTop)
  ).toBeLessThan(12)
  expect(calls.some((call) => call.path === '/video/sub')).toBe(false)
  await page.getByRole('dialog').getByRole('button', { name: '取消收藏', exact: true }).click()
  await expect(dock.getByRole('status')).toHaveText('已取消收藏 1 项')
  await expect(page.locator('.mv')).toHaveCount(47)
})

test('returns to the same card and filter in a long saved video list', async () => {
  mode = 'saved-scroll'
  await page.evaluate(() => (window as any).videoProbe.router.push('/library?tab=mvs'))
  const query = page.getByRole('searchbox')
  await query.fill('Concert')
  await expect(page.locator('.mv')).toHaveCount(30)
  const card = page.locator('[data-video-key="video:SAVED-40"]')
  const scroller = page.locator('#main')
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const top = (await card.boundingBox())!.y
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(500)
  await card.getByRole('link', { name: 'Concert 40', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('Video lesson')
  await page.evaluate(() => (window as any).videoProbe.router.back())
  await expect(query).toHaveValue('Concert')
  await expect
    .poll(async () => Math.abs(((await card.boundingBox())?.y ?? -1000) - top))
    .toBeLessThan(12)
})

test('restores the discovered MV position after its batch finishes reloading', async () => {
  await page.addStyleTag({ content: '#app #main { height: 460px !important; }' })
  await page.evaluate(() =>
    (window as any).videoProbe.router.push(
      '/library?tab=mvs&videoView=discover&videoSource=latest&videoOffset=12'
    )
  )
  const card = page.locator('[data-video-key="mv:1020"]')
  await expect(card).toBeVisible()
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const top = (await card.boundingBox())!.y
  const scroller = page.locator('#main')
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(200)
  await card.getByRole('link', { name: 'Latest MV 20', exact: true }).click()
  await expect(page.locator('.video-info .title')).toContainText('MV one')

  let release!: () => void
  latestGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.evaluate(() => (window as any).videoProbe.router.back())
  try {
    await expect(page.getByRole('status')).toHaveText('正在加载视频…')
    await expect(card).toHaveCount(0)
  } finally {
    release()
  }
  await expect
    .poll(async () => Math.abs(((await card.boundingBox())?.y ?? -1000) - top))
    .toBeLessThan(3)
  const source = page.getByRole('combobox', { name: '内容来源', exact: true })
  await expect(source).toHaveValue('latest')
})
