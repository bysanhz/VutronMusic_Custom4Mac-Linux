import { expect, test, _electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { compileStyle, parse } from 'vue/compiler-sfc'
import Vue from '@vitejs/plugin-vue'
import { createSvgIconsPlugin } from 'vite-plugin-svg-icons'
import { buildSync } from 'esbuild'
import { readLinuxAppProcessMemory } from '../src/main/linuxProcessMemory'
import { getHeartModePresetProfile } from '../src/renderer/utils/heartModeProfile'
import { scoreHeartModeCandidate } from '../src/renderer/utils/heartModeScorer'
import { inspectFontLayout } from './helpers/fontLayoutAudit'
import { AUDIO_LEVELS } from '../src/shared/playbackInfo'

let server: ViteDevServer
let directory: string
let app: ElectronApplication
let page: Page
const errors: string[] = []
let heartGate: Promise<void> | undefined
let heartRequests = 0

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'vutron-playback-'))
  server = await createServer({
    cacheDir: join(directory, 'vite-cache'),
    configFile: false,
    root: resolve('tests/fixtures/player-playback'),
    plugins: [
      Vue(),
      createSvgIconsPlugin({
        iconDirs: [resolve('src/renderer/assets/icons')],
        symbolId: 'icon-[dir]-[name]'
      })
    ],
    resolve: {
      alias: {
        '@': resolve('src'),
        'player-under-test': resolve(
          process.env.VUTRON_PLAYER_SOURCE_ROOT || '.',
          'src/renderer/store/player.ts'
        ),
        'settings-under-test': resolve(
          process.env.VUTRON_PLAYER_SOURCE_ROOT || '.',
          'src/renderer/store/settings.ts'
        )
      }
    },
    optimizeDeps: { entries: ['index.html'] },
    server: {
      watch: null,
      host: '127.0.0.1',
      port: 0,
      fs: { allow: [resolve('.'), resolve(process.env.VUTRON_PLAYER_SOURCE_ROOT || '.')] }
    }
  })
  server.middlewares.use('/netease', (_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ code: 200, data: [], lrc: { lyric: '' }, songs: [] }))
  })
  await server.listen()
  buildSync({
    entryPoints: ['src/main/utils/audioProxyResponse.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: join(directory, 'audio.cjs')
  })
  const bootstrap = join(directory, 'bootstrap.cjs')
  writeFileSync(
    bootstrap,
    `
    const {app, BrowserWindow, protocol} = require('electron')
    const {gzipSync}=require('node:zlib')
    const {serveAudioProxy, monitorAudioResponse} = require('./audio.cjs')
    app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))}+'-'+process.pid)
    protocol.registerSchemesAsPrivileged([{scheme:'atom',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}])
    const wav = Buffer.alloc(44 + 44100 * 2 * 20)
    wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16)
    wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(44100,24);wav.writeUInt32LE(88200,28)
    wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40)
    const wrongWav = Buffer.from(wav.subarray(0,44 + 44100 * 2 * 6))
    wrongWav.writeUInt32LE(wrongWav.length-8,4);wrongWav.writeUInt32LE(wrongWav.length-44,40)
    globalThis.fixture = {requests:[], rejectedSources:[], audioRequests:[], modes:{}, delays:{}, offline:false, activeStreams:0, cancelledStreams:0}
    app.whenReady().then(()=>{
      protocol.handle('atom', async request=>{
        const u = new URL(request.url), f=globalThis.fixture
        if(u.host==='get-default-pic') return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="gray"/></svg>',{headers:{'content-type':'image/svg+xml'}})
        if(u.host==='local-asset') {
          const id=Number(u.searchParams.get('id')); f.requests.push(id)
          const rejectedSource=u.searchParams.get('rejectSource')||'';f.rejectedSources.push(rejectedSource)
          await new Promise(r=>setTimeout(r,f.delays[id]||0))
          const wrong=f.modes[id]==='mismatched-qq'&&!rejectedSource
          return new Response(JSON.stringify({id,name:'Fixture '+id,type:'online',source:wrong?'qq':rejectedSource?'pyncmd':'netease',
            audioQuality:{requested:'hires',actual:'lossless',format:'WAV',bitrate:705600},
            url:f.modes[id]==='unavailable'?'':'http://audio.test/'+id+(wrong?'-wrong':'')+'.wav?v='+f.requests.length,
            dt:20000,duration:20000,ar:[{name:'Fixture artist'}],al:{id:1,name:'Fixture album',picUrl:''}}),
            {headers:{'content-type':'application/json'}})
        }
        return serveAudioProxy(request,async(url,options)=>{
          const pathname=new URL(url).pathname
          const id=parseInt(pathname.split('/')[1],10);f.audioRequests.push(id)
          if(f.offline) throw Object.assign(new Error('fixture offline'),{code:'ENETUNREACH'})
          const mode=f.modes[id]
          if(mode==='stall-once' && f.requests.filter(x=>x===id).length===1) return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(wav.subarray(0,44+44100*2*3)))}}),{headers:{'content-type':'audio/wav','content-length':String(wav.length)}})
          if(mode==='gzip') {const compressed=gzipSync(wav);return new Response(new Uint8Array(compressed),{headers:{'content-type':'audio/wav','content-encoding':'gzip','content-length':String(compressed.length)}})}
          if(mode==='empty') return new Response(new ReadableStream({start(){f.activeStreams++},cancel(){f.activeStreams--;f.cancelledStreams++}}),{headers:{'content-type':'audio/mpeg'}})
          if(mode==='403') return new Response('denied',{status:403})
          if(mode==='unsupported'){const bad=Buffer.from(wav);bad.writeUInt16LE(65535,20);return new Response(new Uint8Array(bad),{headers:{'content-type':'audio/wav'}})}
          if(mode==='invalid-container')return new Response('this is not audio',{headers:{'content-type':'audio/mpeg'}})
          const media=pathname.includes('-wrong')?wrongWav:wav
          const range=options.headers.get('range')
          const start=Number(range?.match(/bytes=(\\d+)-/)?.[1]||0)
          return new Response(new Uint8Array(media.subarray(start)),{status:range?206:200,headers:{
            'content-type':'audio/wav','accept-ranges':'bytes','content-length':String(media.length-start),
            ...(range?{'content-range':'bytes '+start+'-'+(media.length-1)+'/'+media.length}:{})}})
        })
      })
      const win = new BrowserWindow({show:true,width:500,height:300,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}})
      win.loadURL(${JSON.stringify(server.resolvedUrls!.local[0])})
    })
  `
  )
})
test.afterAll(async () => {
  await server?.close()
  if (directory) rmSync(directory, { recursive: true, force: true })
})
test.beforeEach(async () => {
  errors.length = 0
  heartRequests = 0
  heartGate = undefined
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ args: [join(directory, 'bootstrap.cjs'), '--no-sandbox'], env })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.waitForLoadState('domcontentloaded')
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic?.media?.contextState))
    .toBe('suspended')
})
test.afterEach(async () => {
  await app?.close()
})

const play = async (ids: number[]) =>
  page.evaluate(async (ids) => {
    const p = (window as any).playbackProbe.player
    await p.replacePlaylist('playlist', 0, ids)
  }, ids)
const trackId = () => page.evaluate(() => (window as any).playbackProbe.player.currentTrack?.id)
const playing = () => page.evaluate(() => (window as any).vutronmusic.playing)
const ownedPlayerChannels = [
  'resume',
  'play-from-osd',
  'play',
  'previous',
  'next',
  'repeat',
  'repeat-shuffle',
  'like',
  'fm-trash',
  'setPosition',
  'increaseVolume',
  'decreaseVolume'
]
const setMode = (id: number, mode: string) =>
  app.evaluate(
    (_, { id, mode }) => {
      ;(globalThis as any).fixture.modes[id] = mode
    },
    { id, mode }
  )

test('plays a real media element through Web Audio, survives rapid switches and ignores stale lookups', async () => {
  await play([1])
  await expect.poll(playing).toBe(true)
  expect(await page.title()).toBe('Fixture 1 · Fixture artist')
  expect(await page.evaluate(() => (window as any).playbackProbe.player.title)).toBe(
    'Fixture 1 · Fixture artist'
  )
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThan(0.2)
  await app.evaluate(() => {
    ;(globalThis as any).fixture.delays[2] = 300
  })
  await play([2])
  await play([3])
  await expect.poll(trackId).toBe(3)
  await page.waitForTimeout(450)
  expect(await trackId()).toBe(3)
  expect(await playing()).toBe(true)
  expect(await page.evaluate(() => (window as any).playbackProbe.contextCount())).toBe(1)
  expect(errors).toEqual([])
})

test('playback details expose actual quality and source, explain substitutions and support keyboard dismissal', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 720))
  await play([1])
  await expect.poll(playing).toBe(true)
  const details = page.locator('.playback-details')
  const badge = details.locator(':scope > summary')
  await expect(badge).toHaveText('LL')
  await expect(badge).toHaveAccessibleName('Playback details · Lossless · NetEase')
  const originalURL = page.url()
  await badge.click()
  await expect(details.locator('.quality-note')).toContainText(
    'Requested Hi-Res; this track returned Lossless.'
  )
  await expect(details.locator('.audio-format')).toContainText('WAV')
  await expect(details.locator('.diagnosis-result')).toHaveCount(0)
  await expect(details.locator('.quality-options-hint')).toContainText('tries lower options')
  const qualityOptions = details.locator('.quality-option')
  await expect(qualityOptions.nth(-2)).toHaveAttribute('data-quality', 'sky')
  await expect(qualityOptions.last()).toHaveAttribute('data-quality', 'jymaster')
  const guide = details.locator('.quality-guide')
  const qualityGuideToggle = guide.locator('summary')
  await expect(guide.getByText('Vinyl SVIP benefits.')).toBeHidden()
  await qualityGuideToggle.click()
  await expect(guide.getByText(/Vinyl membership progress/)).toBeVisible()
  await expect(guide.locator('dt:has(+ dd:text-is("Vinyl VIP benefits."))')).toHaveText(
    'Lossless · Hi-Res · Spatial Audio'
  )
  await expect(guide.locator('dt:has(+ dd:text-is("Vinyl SVIP benefits."))')).toHaveText(
    'Vivid Audio · Surround Audio · Master'
  )
  await qualityGuideToggle.click()
  const choice = details.locator('.quality-option[data-quality="hires"]')
  const popoverHeader = details.locator('.playback-popover header')
  await popoverHeader.hover()
  await expect(choice.locator('input')).not.toBeChecked()
  const restingStyle = await choice.evaluate((element) => {
    const style = getComputedStyle(element)
    return { fill: style.backgroundColor, shadow: style.boxShadow }
  })
  await choice.hover()
  const hoverFill = await choice.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(hoverFill).not.toBe(restingStyle.fill)
  await choice.click()
  await popoverHeader.hover()
  await expect(choice.locator('input')).toBeChecked()
  await expect(choice).not.toHaveCSS('background-color', restingStyle.fill)
  await expect(choice).not.toHaveCSS('background-color', hoverFill)
  await expect(choice).not.toHaveCSS('box-shadow', restingStyle.shadow)
  expect(await page.evaluate(() => (window as any).playbackProbe.settings.general.musicQuality)).toBe('hires')
  await expect.poll(() => page.evaluate(() => (window as any).playbackProbe.sent.some(
    ({ channel, data }) => channel === 'setStoreSettings' && data?.musicQuality === 'hires'
  ))).toBe(true)
  await expect(page).toHaveURL(originalURL)
  await expect(badge).toHaveText('LL')
  await expect.poll(playing).toBe(true)
  await details.locator('.diagnostic-disclosure > summary').click()
  await expect(details.locator('.diagnosis-result')).toHaveText(
    'The most recent official source request succeeded.'
  )
  await details.locator(':scope > summary').press('Escape')
  await expect(details).not.toHaveAttribute('open', '')
  expect(errors).toEqual([])
})

test('quality changes preserve progress and pause state, failed sources never advance the queue', async () => {
  await play([1, 2])
  await expect.poll(playing).toBe(true)
  await page.evaluate(async () => {
    const p = (window as any).playbackProbe.player
    p.seek = 5
    await p.switchAudioQuality('lossless')
  })
  await expect.poll(playing).toBe(true)
  expect(await page.evaluate(() => (window as any).playbackProbe.player.qualitySwitch)).toBe('idle')
  expect(
    await page.evaluate(() => (window as any).playbackProbe.audioElements.at(-1).currentTime)
  ).toBeGreaterThanOrEqual(4.9)
  await setMode(1, 'invalid-container')
  await page.evaluate(() => (window as any).playbackProbe.player.switchAudioQuality('sky'))
  expect(await page.evaluate(() => (window as any).playbackProbe.player.qualitySwitch)).toBe(
    'failed'
  )
  expect(await trackId()).toBe(1)
  expect(await playing()).toBe(true)
  await setMode(1, '')
  await page.evaluate(async () => {
    const p = (window as any).playbackProbe.player
    await p.playOrPause()
    await p.switchAudioQuality('standard')
  })
  expect(await playing()).toBe(false)
  expect(await trackId()).toBe(1)
  expect(await page.evaluate(() => (window as any).playbackProbe.player.qualitySwitch)).toBe('idle')
  expect(errors).toEqual([])
})

test('Chinese quality and cache panels show returned levels and keep the old row after a failed refresh', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(1060, 880)
    win.webContents.setZoomFactor(1)
  })
  await page.goto(page.url() + '?ui=1')
  await page.waitForFunction(() => !!(window as any).playbackProbe)
  await page.evaluate(async () => {
    const p = (window as any).playbackProbe
    p.language('zh')
    p.settings.general.musicQuality = 'hires'
    document.documentElement.dataset.accentTheme = 'rainbow'
    const api = (window as any).mainApi
    const invoke = api.invoke
    const tracks = [
      { id: 71, name: '海边日记', size: 28521267, audioQuality: { actual: 'lossless' } },
      { id: 72, name: '林间片刻', size: 55469670, audioQuality: { actual: 'hires' } },
      { id: 73, name: '雪夜来信', size: 8343254, audioQuality: { actual: 'exhigh' } }
    ].map((row) => ({ ...row, managed: true, source: 'netease' }))
    api.invoke = async (name: string, ...args: any[]) => {
      if (name === 'list-cache-tracks') return tracks.slice()
      if (name === 'getCacheTracksInfo')
        return { length: tracks.length, size: tracks.reduce((n, t) => n + t.size, 0) }
      if (name === 'refresh-cache-track') return false
      if (name === 'deleteACacheTrack') {
        tracks.splice(
          tracks.findIndex((t) => t.id === args[0]),
          1
        )
        return true
      }
      return invoke(name, ...args)
    }
    await p.navigate('/settings?section=library')
  })
  await play([1])
  await expect.poll(playing).toBe(true)
  const quality = page.locator('.playback-popover')
  await page.locator('.quality-summary').click()
  await expect(quality.locator('.actual-quality')).toHaveText('无损')
  await page.mouse.move(0, 0)
  await quality.screenshot({ path: testInfo.outputPath('quality-zh.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  const panel = page.locator('.cache-manager')
  await panel.locator('summary').click()
  await expect(panel.locator('article')).toHaveCount(3)
  await page.mouse.move(0, 0)
  await panel.screenshot({ path: testInfo.outputPath('cache-zh.png'), animations: 'disabled' })
  await panel.getByRole('searchbox').fill('林间')
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.getByRole('button', { name: '重新获取' }).click()
  await expect(panel.locator('article')).toContainText('Hi-Res')
  await expect(panel.getByRole('status')).toContainText('操作失败')
  await panel.getByRole('button', { name: '删除' }).click()
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.getByRole('button', { name: '确认删除' }).click()
  await expect(panel.locator('article')).toHaveCount(0)
  await panel.getByRole('searchbox').fill('')
  await expect(panel.locator('article')).toHaveCount(2)
  expect(errors).toEqual([])
})

test('reset requires confirmation and leaves an empty player ready for the next song', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 920))
  await page.goto(page.url() + '?ui=1')
  await page.waitForFunction(() => Boolean((window as any).playbackProbe))
  await page.evaluate(async () => {
    const probe = (window as any).playbackProbe
    probe.language('en')
    await probe.navigate('/settings?section=update')
  })
  const resetSetting = page.locator('[data-settings-group="troubleshooting"] .item').filter({
    has: page.getByText('Reset Player State', { exact: true })
  })
  await expect(resetSetting.locator('.description')).toContainText('volume to 100%')
  await play([1, 2])
  await expect.poll(playing).toBe(true)
  await page.evaluate(() => {
    const p = (window as any).playbackProbe.player
    p.volume = 0.35
    p.repeatMode = 'one'
    p.biquadParams[31] = 3
    p._playNextList = [3]
    p.seek = 4
  })
  const resetButton = resetSetting.getByRole('button', { name: 'Reset…', exact: true })
  let confirmation = ''
  page.once('dialog', async (dialog) => {
    confirmation = dialog.message()
    await dialog.dismiss()
  })
  await resetButton.click()
  expect(confirmation).toContain('volume to 100%')
  await expect.poll(trackId).toBe(1)
  expect(await page.evaluate(() => (window as any).playbackProbe.player.volume)).toBe(0.35)

  page.once('dialog', (dialog) => dialog.accept())
  await resetButton.click()
  const bar = page.locator('.player')
  await expect(bar).toBeVisible()
  await expect(bar.locator('.track-info')).toContainText('Nothing playing')
  await expect(bar.locator('.play')).toBeDisabled()
  for (const button of await bar.locator('.rainbow-skip-control').all())
    await expect(button).toBeDisabled()
  expect(await page.evaluate(() => {
    const probe = (window as any).playbackProbe
    const p = probe.player
    return {
      enabled: p.enabled, track: p.currentTrack, list: p.list, next: p._playNextList,
      volume: p.volume, repeat: p.repeatMode, progress: p.seek,
      equalizer: Object.values(p.biquadParams),
      audioSource: probe.audioElements[0].getAttribute('src')
    }
  })).toEqual({
    enabled: false, track: null, list: [], next: [], volume: 1, repeat: 'off', progress: 0,
    equalizer: Array(10).fill(0), audioSource: null
  })
  // Even a programmatic artwork click must be harmless with no album loaded.
  await bar.locator('.left img').dispatchEvent('click')
  await play([2])
  await expect.poll(trackId).toBe(2)
  await expect.poll(playing).toBe(true)
  await expect(bar.locator('.play')).toBeEnabled()
  await expect(bar.locator('.track-info')).toContainText('Fixture 2')
  expect(errors).toEqual([])
})

const applyMainWindowStyles = async () => {
  // The isolated player mounts views without App.vue and its forced global text size.
  const filename = resolve('src/renderer/App.vue')
  const style = parse(readFileSync(filename, 'utf8')).descriptor.styles[0]
  const css = compileStyle({ filename, id: 'app', source: style.content, preprocessLang: 'scss' })
  expect(css.errors).toEqual([])
  await page.addStyleTag({ content: css.code })
}

test('monthly sync labels fit inside their circles with the main window font rules', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(1302, 920)
    win.webContents.setZoomFactor(1.5)
  })
  await page.goto(page.url() + '?ui=1')
  await page.waitForFunction(() => !!(window as any).playbackProbe)
  await applyMainWindowStyles()
  await page.evaluate(async () => {
    const probe = (window as any).playbackProbe
    probe.data.user = { userId: 42, nickname: 'Layout test' }
    document.documentElement.dataset.accentTheme = 'rainbow'
    await probe.navigate('/insights')
  })
  const lights = page.locator('.sync-light')
  await expect(lights).toHaveCount(3)
  const translations = {
    en: ['Send', 'Wait', 'Done'],
    zh: ['待发', '待核', '完成'],
    zht: ['待發', '待核', '完成']
  }
  for (const [language, labels] of Object.entries(translations)) {
    await page.evaluate((lang) => (window as any).playbackProbe.language(lang), language)
    await expect(lights).toHaveText(labels)
    for (const size of [16, 20, 32]) {
      await page.evaluate(async (size) => {
        document
          .querySelector<HTMLElement>('#app')!
          .style.setProperty('--app-global-font-size', size + 'px')
        await new Promise(requestAnimationFrame)
        await document.fonts.ready
      }, size)
      if (size === 16) {
        const panel = page.locator('.sync-traffic-light')
        await panel.evaluate(async (el) => {
          el.scrollIntoView({ block: 'center', behavior: 'instant' })
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
        })
        const png = await app.evaluate(
          async ({ BrowserWindow }, box) => {
            const view = BrowserWindow.getAllWindows()[0].webContents
            const scale = (n: number) => Math.round(n * view.getZoomFactor())
            const shot = await view.capturePage({
              x: scale(box.x),
              y: scale(box.y),
              width: scale(box.width),
              height: scale(box.height)
            })
            return shot.toPNG().toString('base64')
          },
          (await panel.boundingBox())!
        )
        writeFileSync(testInfo.outputPath('sync-' + language + '.png'), Buffer.from(png, 'base64'))
      }
      const margins = await lights.evaluateAll((nodes) =>
        nodes.map((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect()
          const circle = node.getBoundingClientRect()
          return { left: text.left - circle.left, right: circle.right - text.right }
        })
      )
      for (const { left, right } of margins) {
        expect(Math.min(left, right), language + ' at ' + size + 'px').toBeGreaterThanOrEqual(2)
        expect(Math.abs(left - right)).toBeLessThan(1)
      }
    }
  }
  expect(errors).toEqual([])
})

test('audit major pages across languages, fonts and desktop widths', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(180000)
  page.on('pageerror', (error) => errors.push(error.stack || error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 920))
  await page.goto(page.url() + '?ui=1')
  const title = 'A longer title for a playlist, album or artist collection'
  const image =
    'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/%3E'
  const artist = {
    id: 10,
    name: title,
    picUrl: image,
    img1v1Url: image,
    alias: [],
    trans: '',
    musicSize: 100,
    albumSize: 10,
    mvSize: 5,
    briefDesc: 'An example biography with enough text to check wrapping across fonts.'
  }
  const album = {
    id: 20,
    name: title,
    picUrl: image,
    artist,
    artists: [artist],
    publishTime: Date.now(),
    size: 1,
    type: 'Album',
    description: 'A short description of this collection.'
  }
  const profile = {
    userId: 42,
    nickname: 'Layout audit account',
    avatarUrl: image,
    signature: 'A profile description with several words to wrap.',
    follows: 12,
    followeds: 45,
    eventCount: 3
  }
  const song = {
    id: 1,
    name: title,
    dt: 200000,
    duration: 200000,
    ar: [artist],
    artists: [artist],
    al: album,
    album,
    fee: 0
  }
  await page.route('**/netease/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname
    const playlist = {
      id: 30,
      name: title,
      coverImgUrl: image,
      creator: profile,
      tracks: [song],
      trackIds: [{ id: 1 }],
      trackCount: 1,
      subscribedCount: 1234,
      description: 'A description of the playlist.',
      createTime: Date.now(),
      playCount: 123456,
      tags: []
    }
    const body: any = {
      code: 200,
      data: [],
      songs: [song],
      album,
      artist,
      hotSongs: [song],
      hotAlbums: [album],
      artists: [],
      mvs: [],
      list: [],
      playlists: [],
      playlist: endpoint.endsWith('/user/playlist') ? [] : playlist,
      profile,
      level: 8,
      peopleCanSeeMyPlayRecord: true,
      ids: [],
      recommend: [],
      banners: [],
      tags: [],
      sub: [],
      categories: {},
      albums: [],
      weekData: [],
      allData: [],
      count: 0,
      more: false,
      result: {
        songs: [song],
        songCount: 1,
        albums: [],
        artists: [],
        playlists: [],
        userprofiles: []
      }
    }
    if (endpoint.endsWith('/search/default')) body.data = { showKeyword: 'Search music' }
    if (endpoint.endsWith('/playlist/catlist')) body.categories = {}
    if (endpoint.endsWith('/vip/info'))
      body.data = {
        redVipLevel: 7,
        associator: { expireTime: Date.now() + 86400000 },
        musicPackage: { expireTime: 0 }
      }
    await route.fulfill({ json: body })
  })
  await page.route('https://**/*', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'
    })
  )
  await page.waitForFunction(() => Boolean((window as any).playbackProbe))
  await page.evaluate((profile) => {
    const probe = (window as any).playbackProbe
    probe.data.user = profile
    probe.settings.general.enabledPlaylistCategories = [
      '推荐歌单', '精品歌单', '全部', '官方', '流行', 'ACG', '后摇', '日语', '古风', '工作'
    ]
    ;(window as any).fixtureStreamStatus = {
      navidrome: 'login',
      jellyfin: 'logout',
      emby: 'logout'
    }
    probe.stream.enable = true
    probe.stream.services[0].status = 'login'
    document.cookie = 'MUSIC_U=layout-fixture;path=/'
  }, profile)
  await page.evaluate((song) => {
    const probe = (window as any).playbackProbe
    probe.player.currentTrack = { ...song, type: 'online', source: 'netease' }
    probe.player.enabled = true
  }, song)
  const pages: Array<[string, string, string?]> = [
    ['/insights', '.insights-page'],
    ['/insights', '.insights-page', 'cloud'],
    ['/home', '.home-page'],
    ['/library', '.library'],
    ['/localMusic', '.local-music'],
    ['/stream', '.streaming-music'],
    ['/explore?tab=playlist&category=推荐歌单', '.explore-page'],
    ['/explore?tab=artist', '.explore-page'],
    ['/search?keywords=Long%20search%20title', '.search-page'],
    ['/playlist/30', '.playlist'],
    ['/album/20', '.album-page'],
    ['/next', '.next-tracks'],
    ['/artist/10', '.artist-page'],
    ['/user/42', '.user-page'],
    ['/login/account', '.login'],
    ['/streamLogin/jellyfin', '.stream-container'],
    ...['general', 'music', 'lyric', 'library', 'unblock', 'shortcut', 'misc', 'update'].map(
      (section) => ['/settings', '.system-settings', section] as [string, string, string]
    )
  ]
  const failures: unknown[] = []
  const samples: unknown[] = []
  for (const [url, selector, section] of pages) {
    await page.evaluate((url) => (window as any).playbackProbe.navigate(url), url)
    if (section === 'cloud') await page.locator('.insights-page .tabs button').nth(1).click()
    if (url === '/settings')
      await page
        .locator('.settings-workspace > aside button')
        .nth(
          ['general', 'music', 'lyric', 'library', 'unblock', 'shortcut', 'misc', 'update'].indexOf(
            section!
          )
        )
        .click()
    if (url === '/settings' && section === 'general') {
      await page.evaluate(() => (window as any).playbackProbe.mountScaleSettings())
      await expect(page.locator('.window-scale-font-row')).toHaveCount(3)
    }
    try {
      await page.locator(selector).first().waitFor({ state: 'visible', timeout: 5000 })
    } catch {
      failures.push({ url, section, reason: 'page did not render', errors: errors.slice() })
      continue
    }
    for (const [width, zoom] of [
      [1300, 1],
      [900, 1],
      [1300, 1.5]
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, { width, zoom }) => {
          const win = BrowserWindow.getAllWindows()[0]
          win.setSize(width, 920)
          win.webContents.setZoomFactor(zoom)
        },
        { width, zoom }
      )
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => document.body.setAttribute('data-theme', theme), theme)
        for (const language of ['zh', 'en', 'zht']) {
          for (const font of [
            '',
            'system-ui',
            '"Arial Black"',
            'Georgia',
            'Menlo',
            '"Xingkai SC"'
          ]) {
            await page.evaluate(
              async ({ language, font }) => {
                const probe = (window as any).playbackProbe
                probe.language(language)
                probe.settings.general.appFontFamily = font
                await new Promise(requestAnimationFrame)
                await document.fonts.ready
              },
              { language, font }
            )
            const result = await page.evaluate(inspectFontLayout)
            const sample = { url, section, width, zoom, theme, language, font, ...result }
            samples.push(sample)
            if (
              url === '/explore?tab=playlist&category=推荐歌单' &&
              width === 1300 &&
              zoom === 1.5 &&
              theme === 'light' &&
              !font &&
              ['zh', 'en'].includes(language)
            )
              await page.screenshot({
                path: testInfo.outputPath(`explore-alignment-${language}.png`),
                animations: 'disabled'
              })
            if (
              result.mainOverflow > 2 ||
              result.navOverflow > 2 ||
              result.playerOverflow > 2 ||
              result.issues.length
            )
              failures.push(sample)
            if (
              url === '/insights' &&
              !section &&
              width === 1300 &&
              zoom === 1 &&
              theme === 'light' &&
              !font &&
              ['zh', 'en'].includes(language)
            ) {
              await page.locator('.footprint-head').screenshot({
                path: testInfo.outputPath(`footprint-layout-${language}.png`),
                animations: 'disabled'
              })
            }
          }
        }
      }
    }
    writeFileSync(
      testInfo.outputPath('font-layout-audit.json'),
      JSON.stringify({ samples, failures, errors }, null, 2)
    )
  }
  writeFileSync(
    testInfo.outputPath('font-layout-audit.json'),
    JSON.stringify({ samples, failures, errors }, null, 2)
  )
  expect(failures, `Inspect ${testInfo.outputPath('font-layout-audit.json')}`).toEqual([])
  expect(errors).toEqual([])
})

test('dynamic window scale controls wrap translated labels without overlapping the step buttons', async ({ browserName: _browserName }, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 920))
  await page.goto(page.url() + '?ui=1')
  await page.waitForFunction(() => Boolean((window as any).playbackProbe))
  await page.evaluate(async () => {
    const probe = (window as any).playbackProbe
    await probe.navigate('/settings')
    await probe.mountScaleSettings()
  })
  const setting = page.locator('.window-scale-font-range-item')
  await expect(setting.locator('.window-scale-font-row')).toHaveCount(3)
  const samples: unknown[] = []
  for (const [width, zoom] of [
    [1300, 1],
    [900, 1],
    [1300, 1.5]
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, { width, zoom }) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.setSize(width, 920)
        win.webContents.setZoomFactor(zoom)
      },
      { width, zoom }
    )
    for (const language of ['en', 'zh', 'zht']) {
      for (const font of ['', 'system-ui', '"Arial Black"', 'Georgia', 'Menlo', '"Xingkai SC"']) {
        await page.evaluate(
          async ({ language, font }) => {
            const probe = (window as any).playbackProbe
            probe.language(language)
            probe.settings.general.appFontFamily = font
            await new Promise(requestAnimationFrame)
            await document.fonts.ready
            await new Promise(requestAnimationFrame)
          },
          { language, font }
        )
        await setting.scrollIntoViewIfNeeded()
        const rows = await setting.locator('.window-scale-font-row').evaluateAll((elements) =>
          elements.map((row) => {
            const label = row.querySelector<HTMLElement>('.window-scale-font-label')!
            const control = row.querySelector('button')!.getBoundingClientRect()
            const box = label.getBoundingClientRect()
            return {
              text: label.textContent,
              overflow: label.scrollWidth - label.clientWidth,
              overlap: box.right - control.x,
              rowHeight: row.getBoundingClientRect().height,
              labelHeight: box.height
            }
          })
        )
        samples.push({ width, zoom, language, font, rows })
        writeFileSync(
          testInfo.outputPath('scale-label-layout.json'),
          JSON.stringify(samples, null, 2)
        )
        expect(
          rows.every(
            (row) => row.overflow <= 1 && row.overlap <= 1 && row.labelHeight <= row.rowHeight + 1
          )
        ).toBe(true)
        if (zoom === 1 && width === 900 && !font) {
          await setting.screenshot({
            path: testInfo.outputPath(`scale-label-${language}.png`),
            animations: 'disabled'
          })
        }
      }
    }
  }
  expect(errors).toEqual([])
})

test('the real player bar and settings remain usable at desktop widths in light and dark themes', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900))
  await page.goto(page.url() + '?ui=1')
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic?.media?.contextState))
    .toBe('suspended')
  await play([1])
  await expect.poll(playing).toBe(true)
  const badge = page.locator('.playback-details > summary')
  await expect(badge).toHaveText('LL')
  const queue = page.locator('.player .rainbow-queue-control')
  const badgeBox = (await badge.boundingBox())!
  const queueBox = (await queue.boundingBox())!
  expect(badgeBox.width).toBeGreaterThanOrEqual(queueBox.width)
  expect(badgeBox.height).toBeCloseTo(queueBox.height, 0)
  const label = badge.locator('.quality-badge-label')
  expect((await label.boundingBox())!.height).toBeLessThan(badgeBox.height)
  await expect(label).toHaveCSS('transform', 'none')
  const iconBox = (await queue.locator('svg').boundingBox())!
  expect(await label.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(iconBox.height, 0)
  await badge.click()
  await expect(page.locator('.quality-note')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('playback-details-light.png') })
  await page.evaluate(() => document.body.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: testInfo.outputPath('playback-details-dark.png') })
  const losslessAccent = await page.locator('.quality-option[data-quality="lossless"]').evaluate(
    (element) => getComputedStyle(element).color
  )
  const qualitySwatches = await page.locator('.quality-option').evaluateAll((options) =>
    options.map((option) => getComputedStyle(option).getPropertyValue('--quality-swatch'))
  )
  expect(new Set(qualitySwatches).size).toBe(AUDIO_LEVELS.length)
  await badge.press('Escape')
  await page.evaluate(() => (window as any).playbackProbe.navigate('/settings?section=music'))
  await expect(page.locator('.settings-header')).toBeVisible()
  const qualitySetting = page.locator('.quality-setting-select')
  await qualitySetting.locator('.custom-select').click()
  const qualityItems = qualitySetting.locator('.custom-dropdown .audio-quality-accent')
  await expect(qualityItems).toHaveCount(AUDIO_LEVELS.length)
  await expect(qualityItems.nth(-2)).toHaveAttribute('data-quality', 'sky')
  await expect(qualityItems.last()).toHaveAttribute('data-quality', 'jymaster')
  const settingsSwatches = await qualityItems.evaluateAll((items) =>
    items.map((item) => {
      const dot = getComputedStyle(item, '::before')
      return dot.content === '""' ? dot.getPropertyValue('--quality-swatch') : ''
    })
  )
  expect(settingsSwatches).toEqual(qualitySwatches)
  await expect(qualitySetting.locator('.custom-dropdown [data-quality="lossless"]')).toHaveCSS('color', losslessAccent)
  await qualitySetting.locator('.custom-select').press('Escape')
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('diagnostics')
  await page.getByRole('button', { name: 'Maintenance & updates', exact: true }).click()
  await expect(page.locator('.system-settings .playback-diagnostics')).toBeVisible()
  await expect(page.locator('.build-identity')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('not-a-setting')
  await expect(page.getByText('No matching setting')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
  const box = await badge.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(900)
  const content = page.locator('.settings-content-scroll')
  const headerBefore = (await page.locator('.settings-header').boundingBox())!
  const directoryBefore = (await page.locator('.settings-workspace > aside').boundingBox())!
  await content.hover()
  await page.mouse.wheel(0, 420)
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await page.locator('.settings-header').boundingBox())!.y).toBeCloseTo(headerBefore.y, 0)
  expect((await page.locator('.settings-workspace > aside').boundingBox())!.y).toBeCloseTo(
    directoryBefore.y,
    0
  )
  expect(await page.locator('#main').evaluate((el) => el.scrollTop)).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('settings-diagnostics-compact.png') })
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('Output Device')
  await page.getByRole('searchbox', { name: 'Search settings' }).press('Enter')
  const matchBox = (await page.locator('.setting-search-match').boundingBox())!
  const contentBox = (await content.boundingBox())!
  expect(matchBox.y).toBeGreaterThanOrEqual(contentBox.y)
  expect(matchBox.y + matchBox.height).toBeLessThanOrEqual(contentBox.y + contentBox.height)
  expect((await page.locator('.settings-header').boundingBox())!.y).toBeCloseTo(headerBefore.y, 0)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(650, 700))
  for (const { locale, theme, unknownBadge } of [
    { locale: 'zh', theme: 'light', unknownBadge: '未知' },
    { locale: 'zht', theme: 'dark', unknownBadge: '未知' },
    { locale: 'en', theme: 'dark', unknownBadge: 'UNK' }
  ]) {
    const samples = await badge.evaluate(async (element, { locale, theme, levels }) => {
      const probe = (window as any).playbackProbe
      const quality = probe.player.currentTrack.audioQuality
      const makeSample = async (actual?: string) => {
        probe.player.currentTrack.audioQuality = { ...quality, actual }
        await new Promise(requestAnimationFrame)
        const label = element.querySelector('.quality-badge-label')!
        const frame = label.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(label)
        return {
          level: element.getAttribute('data-quality'),
          color: getComputedStyle(element).color,
          scheme: getComputedStyle(element).colorScheme,
          fits: text.getBoundingClientRect().width < frame.width,
          text: element.textContent?.trim()
        }
      }
      probe.language(locale)
      document.body.dataset.theme = theme
      const result = []
      for (const level of levels) result.push(await makeSample(level))
      result.push(await makeSample())
      probe.player.currentTrack.audioQuality = quality
      return result
    }, { locale, theme, levels: AUDIO_LEVELS })
    expect(samples.map((sample) => sample.level)).toEqual([...AUDIO_LEVELS, null])
    expect(new Set(samples.map((sample) => sample.color)).size).toBe(samples.length)
    expect(samples.every((sample) => sample.scheme === theme)).toBe(true)
    expect(samples.every((sample) => sample.fits && sample.text)).toBe(true)
    expect(samples.at(-1)?.text).toBe(unknownBadge)
  }
  expect(errors).toEqual([])
})

test('avatar opens account insights, account actions stay available and scale explanations sit beside controls', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 920))
  await page.goto(page.url() + '?ui=1')
  let hasMembership = true
  let membershipGate: Promise<void> | null = null
  await page.route('**/netease/vip/info?*', async (route) => {
    await membershipGate
    return route.fulfill({
      json: {
        code: 200,
        data: {
          associator: { expireTime: hasMembership ? Date.now() + 86400000 : 0 },
          musicPackage: { expireTime: 0 },
          redVipLevel: 6
        }
      }
    })
  })
  await page.waitForFunction(() => Boolean((window as any).playbackProbe))
  await page.evaluate(async () => {
    const probe = (window as any).playbackProbe
    probe.data.user = {
      userId: 42,
      nickname: '测试账号',
      vipType: 10,
      signature: '测试签名',
      avatarUrl:
        'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/%3E'
    }
    await probe.navigate('/settings')
  })
  await expect(page.locator('.settings-header')).toBeVisible()
  await expect(page.locator('.system-settings .user-info')).toHaveCount(0)
  await expect(page.locator('.account-menu-button')).toHaveCount(0)
  const avatar = page.locator('.account-button')
  await avatar.focus()
  await avatar.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeFocused()
  const menuBox = (await menu.boundingBox())!
  expect(menuBox.x).toBeGreaterThan(800)
  expect(menuBox.y).toBeGreaterThan(20)
  await page.keyboard.press('Escape')
  await expect(avatar).toBeFocused()
  await expect(avatar).toHaveAttribute('aria-expanded', 'false')
  await avatar.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveCount(4)
  await avatar.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await avatar.click()
  await expect(menu).toBeHidden()
  await expect(page.locator('.hero-nickname')).toHaveText('测试账号')
  await expect(page.locator('.membership-badge')).toContainText('Vinyl VIP')
  await expect(page.locator('.membership-badge')).toContainText('Lv.6')
  await page.evaluate(() => (window as any).playbackProbe.language('zh'))
  await expect(page.locator('.membership-name')).toHaveText('黑胶VIP')
  await page.locator('.hero').screenshot({
    path: testInfo.outputPath('insights-account-calligraphy-zh.png'),
    animations: 'disabled'
  })
  await page.evaluate(() => (window as any).playbackProbe.language('en'))
  await expect(page.locator('.membership-name')).toHaveText('Vinyl VIP')
  const account = page.locator('.hero-account')
  const image = (await account.locator('.hero-avatar').boundingBox())!
  const refresh = (await account.locator('.refresh-button').boundingBox())!
  const hero = (await page.locator('.hero').boundingBox())!
  expect(refresh.y).toBeGreaterThanOrEqual(hero.y)
  expect(refresh.y).toBeLessThan(image.y + image.height / 2)
  expect(hero.x + hero.width - refresh.x - refresh.width).toBeLessThan(24)
  await expect(account.locator('.refresh-button')).toHaveAttribute('aria-label', 'Refresh')
  await expect(account.locator('.refresh-icon')).toBeVisible()
  await expect(account.locator('.refresh-button')).toBeEnabled()
  await page.evaluate(() => document.documentElement.setAttribute('data-accent-theme', 'rainbow'))
  for (const width of [1300, 900]) {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 920),
      width
    )
    expect(
      await page.locator('.hero').evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(1)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => document.body.setAttribute('data-theme', theme), theme)
      await page.screenshot({
        path: testInfo.outputPath(`insights-account-${width}-${theme}.png`),
        animations: 'disabled'
      })
    }
  }
  await page.evaluate(() => document.documentElement.removeAttribute('data-accent-theme'))
  hasMembership = false
  let releaseMembership!: () => void
  membershipGate = new Promise<void>((resolve) => {
    releaseMembership = resolve
  })
  await account.locator('.refresh-button').click()
  await expect(account.locator('.refresh-button')).toBeDisabled()
  await expect(account.locator('.refresh-button')).toHaveAttribute('aria-busy', 'true')
  await expect(account.locator('.refresh-button')).toHaveAccessibleName(/Refreshing/)
  releaseMembership()
  membershipGate = null
  await expect(page.locator('.membership-badge')).toHaveText('Standard account')
  await expect(account.locator('.refresh-button')).toBeEnabled()
  // Loading failure is distinct from an ordinary account, even with cached vipType=10.
  await page.route('**/netease/vip/info?*', (route) => route.fulfill({ json: { code: 500 } }))
  await account.locator('.refresh-button').click()
  await expect(page.locator('.membership-badge')).toHaveText('Membership unavailable')
  await avatar.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(page.locator('.settings-header')).toBeVisible()
  await page.evaluate(() => (window as any).playbackProbe.mountScaleSettings())
  const scale = page.locator('.window-scale-font-range-item')
  await expect(scale).toBeVisible()
  await expect(scale.locator('[data-window-scale-reset="main"]')).toBeVisible()
  for (const width of [1300, 900]) {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 920),
      width
    )
    await scale.scrollIntoViewIfNeeded()
    const left = (await scale.locator(':scope > .left').boundingBox())!
    const right = (await scale.locator(':scope > .right').boundingBox())!
    expect(left.x + left.width).toBeLessThanOrEqual(right.x)
    expect(Math.abs(left.y - right.y)).toBeLessThan(2)
    expect(await scale.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => document.body.setAttribute('data-theme', theme), theme)
      await page.screenshot({
        path: testInfo.outputPath(`scale-side-by-side-${width}-${theme}.png`)
      })
    }
  }
  await page.evaluate(() => {
    ;(window as any).playbackProbe.data.user.userId = null
  })
  await avatar.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Logout', exact: true })).toHaveCount(0)
  await expect(menu).toContainText('Login')
  expect(errors).toEqual([])
})

test('settings search opens nested controls and alternative sources keep advanced preferences', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900))
  await page.goto(page.url() + '?ui=1')
  await play([1])
  await page.evaluate(() => (window as any).playbackProbe.navigate('/settings?section=music'))
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  const categories = page.locator('.settings-workspace > aside')
  await expect(categories.getByRole('button')).toHaveCount(8)
  await expect(page.locator('.quick-settings')).toHaveCount(0)
  await expect(page.locator('[data-settings-page="music"] .lyric-tab')).toHaveCount(0)
  await expect(page.locator('[data-settings-page="library"] #autoCacheTrack')).toHaveCount(1)
  await expect(page.locator('[data-settings-page="misc"] #stream')).toHaveCount(1)
  await expect(page.locator('[data-settings-page="lyric"] #click-to-lyric-page')).toHaveCount(1)
  await expect(
    page.locator('[data-settings-page="update"] #vutronmusic-settings-backup-setting')
  ).toHaveCount(1)
  await expect(page.locator('#vutronmusic-settings-backup-setting')).toHaveCount(1)
  await expect(page.locator('.build-identity')).toHaveCount(1)
  await categories.getByRole('button', { name: 'Maintenance & updates', exact: true }).click()
  await expect(page.locator('.diagnostic-panel__actions')).toHaveCount(1)
  await expect(page.locator('#vutronmusic-update-diagnostics-setting')).toHaveCount(0)
  await categories.getByRole('button', { name: 'Alternative sources', exact: true }).click()
  await expect(page.locator('.settings-explainer')).toBeVisible()
  const advanced = page.locator('.settings-advanced')
  await expect(advanced).not.toHaveAttribute('open', '')
  await search.fill('JOOX')
  await search.press('Enter')
  await expect(advanced).toHaveAttribute('open', '')
  await expect(advanced.locator('input[placeholder^="wmid"]')).toHaveAttribute('type', 'password')
  await expect(page.locator('.setting-search-match')).toContainText('JOOX')
  await search.fill('Output Device')
  await search.press('Enter')
  await expect(page.locator('[data-settings-page="music"]')).toBeVisible()
  await expect(page.locator('.setting-search-match')).toContainText('Output Device')
  await categories.getByRole('button', { name: 'Alternative sources', exact: true }).click()
  await page.locator('label[for="unblock-netease"]').click()
  await expect(page.locator('#unblock-netease')).not.toBeChecked()
  await expect(page.locator('#unblock-flac')).toBeDisabled()
  await expect(advanced.locator('textarea')).toBeDisabled()
  await expect(advanced.locator('.custom-select')).toHaveAttribute('aria-disabled', 'true')
  const before = await page.evaluate(() => ({
    ...(window as any).playbackProbe.settings.unblockNeteaseMusic
  }))
  await advanced.locator('.custom-select').dispatchEvent('click')
  await expect(advanced.locator('.custom-dropdown')).toHaveCount(0)
  await page.locator('label[for="unblock-netease"]').click()
  await expect(page.locator('#unblock-flac')).toBeEnabled()
  const after = await page.evaluate(() => ({
    ...(window as any).playbackProbe.settings.unblockNeteaseMusic
  }))
  expect(after).toEqual({ ...before, enable: true })
  const sourceOrder = advanced.locator('.custom-select')
  await sourceOrder.focus()
  await sourceOrder.press('Enter')
  await expect(advanced.locator('.custom-dropdown')).toBeVisible()
  await sourceOrder.press('ArrowUp')
  await sourceOrder.press('Enter')
  await expect(advanced.locator('.custom-dropdown')).toHaveCount(0)
  expect(
    await page.evaluate(() => (window as any).playbackProbe.settings.unblockNeteaseMusic.orderFirst)
  ).toBe(false)
  await page.screenshot({ path: testInfo.outputPath('source-settings-expanded.png') })
  expect(errors).toEqual([])
})

test('rainbow settings use readable category accents across themes and desktop widths', async ({}, testInfo) => {
  await page.goto(page.url() + '?ui=1')
  await play([1])
  await page.evaluate(() => (window as any).playbackProbe.navigate('/settings?section=music'))
  await page.evaluate(() => {
    for (const color of (window as any).playbackProbe.settings.theme.colors) {
      color.selected = color.name === 'rainbow'
    }
  })
  await expect(page.locator('html')).toHaveAttribute('data-accent-theme', 'rainbow')
  const categories = page.locator('.settings-workspace > aside')
  const labels = [
    'Appearance & window',
    'Playback & quality',
    'Lyrics & desktop',
    'Library & cache',
    'Alternative sources',
    'Shortcuts',
    'Connections & services',
    'Maintenance & updates'
  ]
  for (const mode of ['light', 'dark']) {
    await page.evaluate((mode) => document.body.setAttribute('data-theme', mode), mode)
    for (const width of [1400, 900]) {
      await app.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900),
        width
      )
      for (const label of labels) {
        const button = categories.getByRole('button', { name: label, exact: true })
        await button.click()
        await expect(button).toHaveAttribute('aria-current', 'page')
        await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        expect(
          await button.evaluate((element) => ({
            dot: getComputedStyle(element, '::before').content,
            barWidth: getComputedStyle(element, '::after').width,
            barHeight: getComputedStyle(element, '::after').height
          }))
        ).toEqual({ dot: 'none', barWidth: '4px', barHeight: '16px' })
        await expect(page.locator('.settings-section-heading > h2')).toHaveText(label)
        const colors = await button.evaluate((element) => {
          const root = document.querySelector('.system-settings')!
          return {
            text: getComputedStyle(element).color,
            accent: getComputedStyle(root).getPropertyValue('--color-primary').trim(),
            body: getComputedStyle(document.body).getPropertyValue('--color-body-bg').trim()
          }
        })
        // Compare resolved colors rather than the textual CSS variable representations.
        const contrast = await page.evaluate(({ text, body }) => {
          const luminance = (color: string) => {
            const canvas = document.createElement('canvas')
            const ctx = canvas.getContext('2d')!
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 1, 1)
            const channels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => {
              const s = v / 255
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
            })
            return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
          }
          const a = luminance(text),
            b = luminance(body)
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        }, colors)
        expect(contrast).toBeGreaterThanOrEqual(4.5)
        expect(
          await button.evaluate((element, accent) => {
            const probe = document.createElement('span')
            probe.style.color = accent
            element.append(probe)
            const match = getComputedStyle(probe).color === getComputedStyle(element).color
            probe.remove()
            return match
          }, colors.accent)
        ).toBe(true)
        const heading = (await page.locator('.settings-section-heading').boundingBox())!
        const directory = (await categories.boundingBox())!
        expect(directory.x + directory.width).toBeLessThan(heading.x)
        expect(
          await categories.locator('.slideBar').evaluate((el) => getComputedStyle(el).flexDirection)
        ).toBe('column')
        expect(heading.x).toBeGreaterThanOrEqual(0)
        expect(heading.x + heading.width).toBeLessThanOrEqual(width)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        ).toBe(true)
      }
      await categories.getByRole('button', { name: 'Alternative sources', exact: true }).click()
      await page.screenshot({ path: testInfo.outputPath(`source-settings-${mode}-${width}.png`) })
    }
    await page.locator('.playback-details > summary').click()
    await expect(page.locator('.playback-popover')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`rainbow-playback-${mode}.png`) })
    await page.locator('.playback-details > summary').press('Escape')
  }
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('Language')
  await page.getByRole('searchbox', { name: 'Search settings' }).press('Enter')
  await page.locator('.setting-search-match .custom-select').click()
  await page
    .locator('.custom-dropdown .custom-select-item')
    .getByText('简体中文', { exact: true })
    .click()
  await expect(page.locator('html')).toHaveAttribute('data-accent-theme', 'rainbow')
  await categories.getByRole('button', { name: '备用音源', exact: true }).click()
  for (const mode of ['light', 'dark']) {
    await page.evaluate((mode) => document.body.setAttribute('data-theme', mode), mode)
    await page.screenshot({
      path: testInfo.outputPath(`source-settings-zh-${mode}.png`),
      animations: 'disabled'
    })
  }
  expect(errors).toEqual([])
})

test('appearance settings do not enumerate devices until audio settings are opened', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
  await page.goto(page.url() + '?ui=1')
  const navigate = (path: string) =>
    page.evaluate((path) => (window as any).playbackProbe.navigate(path), path)
  await navigate('/settings')
  await expect(page.locator('[data-settings-page="general"]')).toBeVisible()
  expect(await page.evaluate(() => (window as any).playbackProbe.outputDeviceEnumerations())).toBe(
    0
  )
  const sampleDevices = () =>
    app.evaluate(({ app }) =>
      app.getAppMetrics().map((p) => ({
        type: p.type,
        name: p.name || p.serviceName,
        workingSetMiB: p.memory.workingSetSize / 1024
      }))
    )
  const beforeDevices = await sampleDevices()
  await page.getByRole('button', { name: 'Playback & quality', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).playbackProbe.outputDeviceEnumerationsCompleted())
    )
    .toBe(1)
  const afterDevices = await sampleDevices()
  writeFileSync(
    testInfo.outputPath('device-processes.json'),
    JSON.stringify({ before: beforeDevices, after: afterDevices }, null, 2)
  )
  await page.getByRole('button', { name: 'Appearance & window', exact: true }).click()
  expect(await page.evaluate(() => (window as any).playbackProbe.outputDeviceEnumerations())).toBe(
    1
  )
  expect(errors).toEqual([])
})

test('cached HomePage cannot restart its banner after navigation or a late request', async () => {
  await page.goto(page.url() + '?ui=1')
  await page.evaluate(() => {
    const intervals = new Set<number>()
    const nativeSet = window.setInterval.bind(window)
    const nativeClear = window.clearInterval.bind(window)
    ;(window as any).bannerIntervals = intervals
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: any[]) => {
      const id = nativeSet(handler, timeout, ...args)
      if (timeout === 8000) intervals.add(id)
      return id
    }) as typeof window.setInterval
    window.clearInterval = (id?: number) => {
      if (id !== undefined) intervals.delete(id)
      nativeClear(id)
    }
  })
  let requests = 0
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/netease/banner?*', async (route) => {
    requests++
    if (requests === 1) await pending
    await route.fulfill({
      json: {
        code: 200,
        banners: [
          {
            id: 1,
            typeTitle: 'Fixture',
            imageUrl:
              'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
          }
        ]
      }
    })
  })
  const navigate = (path: string) =>
    page.evaluate((path) => (window as any).playbackProbe.navigate(path), path)
  const intervalCount = () => page.evaluate(() => (window as any).bannerIntervals.size)
  await navigate('/home')
  await expect.poll(() => requests).toBe(1)
  await navigate('/settings')
  const lateBanner = page.waitForResponse((response) => response.url().includes('/netease/banner?'))
  release()
  await (await lateBanner).finished()
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
  await expect(page.locator('.system-settings')).toBeVisible()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(await intervalCount()).toBe(0)
  await navigate('/home')
  await expect(page.locator('.home-page')).toBeVisible()
  await expect.poll(intervalCount).toBe(1)
  await navigate('/settings')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(await intervalCount()).toBe(0)
  expect(errors).toEqual([])
})

test('resume preserves playback intent and position while a paused session stays paused', async () => {
  await play([1])
  await expect.poll(playing).toBe(true)
  await page.evaluate(() => {
    ;(window as any).playbackProbe.player.seek = 5
  })
  await page.evaluate(() => (window as any).playbackProbe.handlers.resume())
  await expect.poll(playing).toBe(true)
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThanOrEqual(5)
  await page.evaluate(() => (window as any).playbackProbe.player.playOrPause())
  await expect.poll(playing).toBe(false)
  await page.evaluate(() => (window as any).playbackProbe.handlers.resume())
  await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.requests.length)).toBe(3)
  expect(await playing()).toBe(false)
})

test('explicit negative recommendation feedback affects only the current branch and leaves the profile and queue intact', async () => {
  const result = await page.evaluate(() => {
    const p = (window as any).playbackProbe
    const { heartProfile: hp, heartSession: hs } = p
    hp.setHeartModeCustomAlgorithmEnabled(true)
    const before = JSON.stringify(hp.heartModeProfile.value)
    hs.createHeartModeSession({
      profile: hp.heartModeProfile.value,
      seedIds: [10, 20],
      playlistId: 1,
      sourceSeedByTrackID: { '1': 10, '2': 20 },
      enqueuedTrackIDs: [1, 2],
      pendingTrackIDs: [3]
    })
    for (let i = 0; i < 20; i++) hs.reduceHeartModeCurrentBranch(1)
    const state = hs.getCurrentHeartModeSession()
    return {
      score: state.branchStates['10'].branchScore,
      other: state.branchStates['20'].branchScore,
      profileUnchanged: before === JSON.stringify(hp.heartModeProfile.value),
      queue: state.enqueuedTrackIDs,
      feedback: state.explicitFeedback.at(-1).type
    }
  })
  expect(result.score).toBeGreaterThanOrEqual(-1)
  expect(result.score).toBeLessThan(-0.9)
  expect(result.other).toBe(0)
  expect(result.profileUnchanged).toBe(true)
  expect(result.queue).toEqual([1, 2])
  expect(result.feedback).toBe('less-like-this')
})

test('rejecting a wrong-duration source during resume preserves the saved position', async () => {
  await play([1])
  await expect.poll(playing).toBe(true)
  await page.evaluate(() => {
    ;(window as any).playbackProbe.player.seek = 5
  })
  await setMode(1, 'mismatched-qq')
  await page.evaluate(() => (window as any).playbackProbe.handlers.resume())
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).fixture.rejectedSources))
    .toEqual(['', '', 'qq'])
  await expect.poll(playing).toBe(true)
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThanOrEqual(5)
  expect(errors).toEqual([])
})

test('rejects a wrong-duration QQ file before playback and retries without QQ', async () => {
  await setMode(1, 'mismatched-qq')
  await play([1])
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).fixture.rejectedSources))
    .toEqual(['', 'qq'])
  await expect.poll(playing).toBe(true)
  expect(await app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([1, 1])
  expect(await page.evaluate(() => (window as any).playbackProbe.player.currentTrack.source)).toBe(
    'pyncmd'
  )
  const events = await page.evaluate(() => (window as any).vutronmusic.media.recentEvents)
  expect(
    events.some((entry: { event: string }) =>
      entry.event.startsWith('identity-rejected:duration:20.00:6.00:qq')
    )
  ).toBe(true)
  expect(errors).toEqual([])
})

test('one media failure has one URL refresh; an unavailable repeat queue stops finitely', async () => {
  await setMode(2, 'unsupported')
  await page.evaluate(() => {
    ;(window as any).playbackProbe.player.repeatMode = 'on'
  })
  await play([2])
  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as any).fixture.requests.filter((id: number) => id === 2).length
      )
    )
    .toBe(2)
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.media.lastEvent))
    .toBe('failure-limit-stop')
  await page.waitForTimeout(200)
  expect(await app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([2, 2])
  expect(await playing()).toBe(false)
  expect(
    await page.evaluate(() => (window as any).playbackProbe.audioElements[0].getAttribute('src'))
  ).toBeNull()
  expect(
    await page.evaluate(() => localStorage.getItem('vutronmusic-netease-listen-ledger-v1'))
  ).toBeNull()
})

test('a switch during recovery cannot overwrite the new track or increment its failure budget', async () => {
  await setMode(2, '403')
  await play([2])
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).fixture.requests.length))
    .toBeGreaterThanOrEqual(1)
  await app.evaluate(() => {
    ;(globalThis as any).fixture.delays[2] = 350
  })
  await play([1])
  await expect.poll(trackId).toBe(1)
  await expect.poll(playing).toBe(true)
  await page.waitForTimeout(500)
  expect(await trackId()).toBe(1)
  expect(await playing()).toBe(true)
  expect(await page.evaluate(() => (window as any).vutronmusic.media.sourceRetryCount)).toBe(0)
})

test('network failure stops and explicit retry after reconnection plays without counting failed time', async () => {
  await app.evaluate(() => {
    ;(globalThis as any).fixture.offline = true
  })
  await play([1])
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.media.lastEvent))
    .toBe('failure-limit-stop')
  expect(await page.evaluate(() => (window as any).vutronmusic.progress)).toBe(0)
  await app.evaluate(() => {
    ;(globalThis as any).fixture.offline = false
  })
  await page.evaluate(() => {
    ;(window as any).playbackProbe.player.playOrPause()
  })
  await expect.poll(playing).toBe(true)
  expect(errors).toEqual([])
})

test('100 switches and 30 failures keep one context and release source, listeners and context at unmount', async ({}, testInfo) => {
  test.setTimeout(120000)
  const cdp = await page.context().newCDPSession(page)
  const samples: unknown[] = []
  const sample = async (phase: string) => {
    const [heap, dom, processes] = await Promise.all([
      cdp.send('Runtime.getHeapUsage'),
      cdp.send('Memory.getDOMCounters'),
      app.evaluate(({ app, BrowserWindow }) => ({
        browserPid: process.pid,
        rendererPid: BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
        metrics: app
          .getAppMetrics()
          .map((entry) => ({ pid: entry.pid, type: entry.type, memory: entry.memory }))
      }))
    ])
    samples.push({
      phase,
      heap,
      dom,
      processes,
      linux:
        process.platform === 'linux'
          ? readLinuxAppProcessMemory(
              processes.browserPid,
              processes.metrics.map((entry) => entry.pid)
            )
          : null
    })
  }
  await sample('baseline')
  for (let i = 0; i < 100; i++) {
    await play([1 + (i % 2)])
    await expect.poll(trackId).toBe(1 + (i % 2))
    if ((i + 1) % 25 === 0) await sample(`switches-${i + 1}`)
  }
  for (let i = 0; i < 30; i++) {
    await setMode(3, 'unsupported')
    await play([3])
    await expect
      .poll(() => page.evaluate(() => (window as any).vutronmusic.media.lastEvent))
      .toBe('failure-limit-stop')
    if ((i + 1) % 10 === 0) await sample(`failures-${i + 1}`)
  }
  expect(await page.evaluate(() => (window as any).playbackProbe.audioElements.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).playbackProbe.contextCount())).toBe(1)
  const { result } = await cdp.send('Runtime.evaluate', {
    expression: 'window.playbackProbe.audioElements[0]'
  })
  const listeners = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
  expect(listeners.listeners.filter((l: any) => l.type === 'loadedmetadata')).toHaveLength(0)
  await page.evaluate(() => {
    ;(window as any).playbackProbe.unmount()
  })
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.media.contextState))
    .toBe('unavailable')
  const after = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
  expect(after.listeners).toHaveLength(0)
  expect(
    await page.evaluate(() => (window as any).playbackProbe.audioElements[0].getAttribute('src'))
  ).toBeNull()
  await sample('unmounted')
  // Deliberate idle observation, not a synchronization delay or forced GC.
  await new Promise((resolve) => setTimeout(resolve, 15000))
  await sample('unmounted-idle-15s')
  await testInfo.attach('memory-samples', {
    body: JSON.stringify(samples),
    contentType: 'application/json'
  })
  await cdp.send('Runtime.releaseObject', { objectId: result.objectId })
  await cdp.detach()
  expect(errors).toEqual([])
})

test('output selection recovers on rejection and tolerates closing during a change', async () => {
  const result = await page.evaluate(async () => {
    const p = (window as any).playbackProbe
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
    let rejectChange: (() => void) | undefined
    Object.defineProperty(AudioContext.prototype, 'setSinkId', {
      configurable: true,
      value: (id: string) =>
        id
          ? new Promise((_resolve, reject) => {
              rejectChange = () => reject(new Error('Output disconnected'))
            })
          : Promise.resolve()
    })
    p.player.outputDevice = 'missing'
    await tick()
    rejectChange!()
    await tick()
    const restored = p.player.outputDevice
    p.player.outputDevice = 'unplugged'
    await tick()
    p.unmount()
    rejectChange!()
    await tick()
    return restored
  })
  expect(result).toBe('')
  expect(errors).toEqual([])
})

test('unmount unregisters global messages, all IPC callbacks, asynchronous watches and MediaSession actions', async ({}, testInfo) => {
  const result = await page.evaluate(async (ownedChannels) => {
    const p = (window as any).playbackProbe
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
    p.osd.show = true
    await tick()
    p.osdMessages.length = 0
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'get-seek' } }))
    const ownedIpcCount = () =>
      ownedChannels.reduce(
        (sum: number, channel: string) =>
          sum +
          (p.subscriptions.get(channel)?.size || 0) -
          (p.initialSubscriptions.get(channel) || 0),
        0
      )
    const before = {
      messages: p.osdMessages.length,
      ipc: ownedIpcCount(),
      mediaActions: p.mediaActions.size
    }
    p.unmount()
    await tick()
    p.osdMessages.length = 0
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'get-seek' } }))
    p.player.currentIndex = 20
    await tick()
    return {
      before,
      after: {
        messages: p.osdMessages.length,
        ipc: ownedIpcCount(),
        mediaActions: p.mediaActions.size
      },
      metadataCleared: navigator.mediaSession.metadata === null
    }
  }, ownedPlayerChannels)
  await testInfo.attach('player-lifecycle', {
    body: JSON.stringify(result),
    contentType: 'application/json'
  })
  expect(result.before).toEqual({ messages: 1, ipc: 12, mediaActions: 8 })
  expect(result.after).toEqual({ messages: 0, ipc: 0, mediaActions: 0 })
  expect(result.metadataCleared).toBe(true)
  expect(errors).toEqual([])
})

test('unmount during asynchronous initialization cannot install late audio resources or global handlers', async ({}, testInfo) => {
  await page.addInitScript(() => {
    ;(window as any).startupGate = new Promise((resolve) => {
      ;(window as any).releaseStartup = resolve
    })
  })
  await page.reload()
  await page.waitForFunction(() => Boolean((window as any).playbackProbe))
  await page.evaluate(() => {
    ;(window as any).playbackProbe.unmount()
    ;(window as any).releaseStartup(null)
  })
  await page.waitForTimeout(100)
  const result = await page.evaluate((ownedChannels) => {
    const p = (window as any).playbackProbe
    return {
      contexts: p.contextCount(),
      ipc: ownedChannels.reduce(
        (sum: number, channel: string) =>
          sum +
          (p.subscriptions.get(channel)?.size || 0) -
          (p.initialSubscriptions.get(channel) || 0),
        0
      ),
      media: p.mediaActions.size
    }
  }, ownedPlayerChannels)
  await testInfo.attach('late-initialization', {
    body: JSON.stringify(result),
    contentType: 'application/json'
  })
  expect(result).toEqual({ contexts: 0, ipc: 0, media: 0 })
  expect(errors).toEqual([])
})

test('opt-in retainer audit separates completed XHR callbacks from live window listeners', async ({}, testInfo) => {
  test.skip(
    process.env.VUTRON_RETAINER_AUDIT !== '1',
    'Heap snapshots are intrusive diagnostic measurements'
  )
  test.setTimeout(120000)
  await page.addInitScript(() => {
    const NativeXHR = window.XMLHttpRequest
    const refs: WeakRef<XMLHttpRequest>[] = []
    ;(window as any).xhrAudit = refs
    window.XMLHttpRequest = class extends NativeXHR {
      constructor() {
        super()
        refs.push(new WeakRef(this))
      }
    }
  })
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic?.media?.contextState))
    .toBe('suspended')
  const cdp = await page.context().newCDPSession(page)
  const counts = () => cdp.send('Memory.getDOMCounters')
  const audit: unknown[] = []
  const snapshot = async (phase: string) => {
    const path = testInfo.outputPath(`${phase}.heapsnapshot`)
    writeFileSync(path, '')
    let size = 0
    const listener = ({ chunk }: { chunk: string }) => {
      size += Buffer.byteLength(chunk)
      if (size < 64 * 1024 * 1024) appendFileSync(path, chunk)
    }
    const before = await counts()
    cdp.on('HeapProfiler.addHeapSnapshotChunk', listener)
    try {
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    } finally {
      cdp.off('HeapProfiler.addHeapSnapshotChunk', listener)
    }
    expect(size).toBeLessThan(64 * 1024 * 1024)
    const after = await counts()
    const xhr = await page.evaluate(() => {
      const alive = (window as any).xhrAudit
        .map((ref: WeakRef<XMLHttpRequest>) => ref.deref())
        .filter(Boolean) as XMLHttpRequest[]
      return {
        allocated: (window as any).xhrAudit.length,
        alive: alive.length,
        completed: alive.filter((xhr) => xhr.readyState === 4).length
      }
    })
    audit.push({ phase, path, before, after, xhr })
    writeFileSync(testInfo.outputPath('retainer-audit.json'), JSON.stringify(audit, null, 2))
  }
  await snapshot('baseline')
  for (let i = 0; i < 30; i++) {
    await play([1 + (i % 2)])
    await expect.poll(trackId).toBe(1 + (i % 2))
  }
  await snapshot('switched')
  await page.evaluate(() => (window as any).playbackProbe.unmount())
  await snapshot('unmounted')
  const win = await cdp.send('Runtime.evaluate', {
    expression: 'window',
    objectGroup: 'retainer-audit'
  })
  const listeners = await cdp.send('DOMDebugger.getEventListeners', {
    objectId: win.result.objectId!
  })
  writeFileSync(testInfo.outputPath('window-listeners.json'), JSON.stringify(listeners, null, 2))
  const owned = listeners.listeners.find(
    (listener: any) =>
      listener.type === 'message' && listener.handler?.description?.includes('init-from-osd')
  )
  if (owned?.handler?.objectId) {
    const identity = await cdp.send('HeapProfiler.getHeapObjectId', {
      objectId: owned.handler.objectId
    })
    writeFileSync(
      testInfo.outputPath('owned-message-handler.json'),
      JSON.stringify(
        { ...identity, scriptId: owned.scriptId, lineNumber: owned.lineNumber },
        null,
        2
      )
    )
  }
  await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'retainer-audit' })
  await cdp.detach()
  expect(errors).toEqual([])
})

test('repeated resume loads with no metadata retain only the current listener', async () => {
  await play([1])
  await expect.poll(playing).toBe(true)
  await page.evaluate(async () => {
    const p = (window as any).playbackProbe.player
    p.seek = 5
    await p.playOrPause()
  })
  await setMode(1, 'empty')
  const cdp = await page.context().newCDPSession(page)
  const counts: number[] = []
  const { result } = await cdp.send('Runtime.evaluate', {
    expression: 'window.playbackProbe.audioElements[0]'
  })
  for (let i = 0; i < 30; i++) {
    await page.evaluate(() => (window as any).playbackProbe.handlers.resume())
    const info = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
    counts.push(info.listeners.filter((l: any) => l.type === 'loadedmetadata').length)
  }
  expect(Math.max(...counts)).toBeLessThanOrEqual(1)
  await page.evaluate(() => (window as any).playbackProbe.player.resetPlayer())
  const after = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
  expect(after.listeners.filter((l: any) => l.type === 'loadedmetadata')).toHaveLength(0)
  expect(
    await page.evaluate(() => (window as any).playbackProbe.audioElements[0].getAttribute('src'))
  ).toBeNull()
  await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.activeStreams)).toBe(0)
})

test('pausing while a recovery lookup is pending preserves the user pause intent', async () => {
  await setMode(2, 'unsupported')
  await app.evaluate(() => {
    ;(globalThis as any).fixture.delays[2] = 200
  })
  await play([2])
  await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.requests.length)).toBe(2)
  await setMode(2, 'healthy')
  await page.evaluate(async () => {
    const p = (window as any).playbackProbe.player
    await p.playOrPause()
  })
  await page.waitForTimeout(500)
  expect(await playing()).toBe(false)
  expect(await page.evaluate(() => (window as any).playbackProbe.audioElements[0].paused)).toBe(
    true
  )
})

test('a real buffering stall refreshes once and resumes the audible position', async () => {
  await setMode(1, 'stall-once')
  await play([1])
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThan(0.1)
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).fixture.requests.length), { timeout: 22000 })
    .toBe(2)
  await expect.poll(playing).toBe(true)
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThan(1)
  expect(await page.evaluate(() => (window as any).vutronmusic.media.stallCount)).toBe(1)
  expect(await app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([1, 1])
})

test('a content-encoded upstream is not decoded twice by the protocol/media bridge', async () => {
  await setMode(1, 'gzip')
  await play([1])
  await expect.poll(playing).toBe(true)
  await expect
    .poll(() => page.evaluate(() => (window as any).vutronmusic.progress))
    .toBeGreaterThan(0.2)
})

test('derived lyric state remains live without rebroadcasting full word arrays through player persistence', async ({}, testInfo) => {
  const result = await page.evaluate(() => {
    const p = (window as any).playbackProbe.player
    p.lyrics = Array.from({ length: 500 }, (_, i) => ({
      start: i,
      end: i + 1,
      lyric: {
        text: 'fixture words '.repeat(30),
        info: Array.from({ length: 24 }, (_, w) => ({
          word: 'fixture',
          start: w * 100,
          end: w * 100 + 100
        }))
      }
    }))
    p.currentIndex = 12
    p.$persist()
    const raw = localStorage.getItem('player') || '{}',
      stored = JSON.parse(raw)
    return {
      characters: raw.length,
      hasLyrics: Object.hasOwn(stored, 'lyrics'),
      hasCurrentIndex: Object.hasOwn(stored, 'currentIndex'),
      liveLyrics: p.lyrics.length,
      liveIndex: p.currentIndex
    }
  })
  await testInfo.attach('player-persistence-size', {
    body: JSON.stringify(result),
    contentType: 'application/json'
  })
  expect(result.hasLyrics).toBe(false)
  expect(result.hasCurrentIndex).toBe(false)
  expect(result.characters).toBeLessThan(20000)
  expect(result.liveLyrics).toBe(500)
  expect(result.liveIndex).toBe(12)
})

test('a failed source refreshes once and automatic next still reaches a healthy song', async () => {
  await setMode(1, '403')
  await play([1, 2])
  await expect.poll(trackId).toBe(2)
  await expect.poll(playing).toBe(true)
  expect(await app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([1, 1, 2])
})

test('a null source advances without opening an empty media URL', async () => {
  await setMode(1, 'unavailable')
  await play([1, 2])
  await expect.poll(trackId).toBe(2)
  await expect.poll(playing).toBe(true)
  expect(await app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([1, 2])
  expect(await app.evaluate(() => (globalThis as any).fixture.audioRequests)).toEqual([2])
})

test('missing artwork stays empty during detail recovery and uses the default only after its finite budget', async () => {
  let lookups = 0
  await page.route('**/netease/song/detail?*', async (route) => {
    lookups++
    await route.fulfill({ json: { code: 200, songs: [] } })
  })
  await page.clock.install()
  await play([1])
  await expect.poll(trackId).toBe(1)
  await expect.poll(playing).toBe(true)
  await page.evaluate(() => (window as any).playbackProbe.player.playOrPause())
  expect(await page.evaluate(() => (window as any).playbackProbe.player.pic)).toBe('')
  for (const [index, delay] of [2000, 5000, 10000, 20000, 40000].entries()) {
    const response = page.waitForResponse((response) =>
      response.url().includes('/netease/song/detail?')
    )
    await page.clock.fastForward(delay + 100)
    await response
    await expect.poll(() => lookups).toBe(index + 1)
    if (index < 4) {
      expect(await page.evaluate(() => (window as any).playbackProbe.player.pic)).toBe('')
    }
  }
  await expect
    .poll(() => page.evaluate(() => (window as any).playbackProbe.player.pic))
    .toBe('atom://get-default-pic')
  await page.clock.fastForward(60000)
  expect(lookups).toBe(5)
  expect(errors).toEqual([])
})

test('an unavailable paused resume clears old bytes without advancing or starting the next song', async () => {
  await play([1, 2])
  await expect.poll(playing).toBe(true)
  await page.evaluate(() => (window as any).playbackProbe.player.playOrPause())
  await expect.poll(playing).toBe(false)
  await setMode(1, 'unavailable')
  await page.evaluate(() => (window as any).playbackProbe.handlers.resume())
  await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.requests)).toEqual([1, 1])
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).playbackProbe.audioElements[0].getAttribute('src'))
    )
    .toBeNull()
  await expect.poll(trackId).toBe(1)
  expect(await playing()).toBe(false)
  expect(await page.evaluate(() => (window as any).playbackProbe.audioElements[0].paused)).toBe(
    true
  )
  expect(errors).toEqual([])
})

const openCollaborationBlocklist = async (startPlaying: boolean) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1302, 920))
  await page.goto(page.url() + '?ui=1')
  await page.waitForFunction(() => !!(window as any).playbackProbe)
  await applyMainWindowStyles()
  await play([1, 2, 3])
  await expect.poll(playing).toBe(true)
  await page.evaluate(async (startPlaying) => {
    const probe = (window as any).playbackProbe
    if (!startPlaying) await probe.player.playOrPause()
    probe.settings.general.language = 'zh'
    document.documentElement.dataset.accentTheme = 'rainbow'
    document.querySelector<HTMLElement>('#app')!.style.setProperty('--app-global-font-size', '16px')
    probe.player.currentTrack.name = 'ちいさな冒険者'
    probe.player.currentTrack.ar = [
      { id: 11, name: '雨宮天' },
      { id: 12, name: '高橋李依' },
      { id: 13, name: '茅野愛衣' },
      { id: 13, name: 'Duplicate' }
    ]
    probe.skips = []
    probe.player.$onAction(({ name }: { name: string }) => {
      if (name === '_playNextTrack') {
        probe.skips.push(probe.blocklist.blockedArtists.map((a: { key: string }) => a.key))
      }
    })
    await probe.mountHeartAssistant()
  }, startPlaying)
  await page.locator('.heart-mode-trigger').click()
  await page.getByRole('tab', { name: '黑名单' }).click()
  return page.locator('.blocklist-card-current')
}

test('collaborator selections block only the chosen artists before a single skip', async ({}, testInfo) => {
  const card = await openCollaborationBlocklist(true)
  const confirm = card.getByRole('button', { name: /拉黑所选/ })
  await expect(confirm).toBeDisabled()
  await expect(card.locator('.artist-choice')).toHaveCount(3)
  await card.getByLabel('雨宮天').check()
  await card.getByLabel('茅野愛衣').check()
  await expect(card.getByLabel('高橋李依')).not.toBeChecked()
  await expect(card.getByLabel('全选')).toHaveJSProperty('indeterminate', true)
  await expect(confirm).toHaveText('拉黑所选 (2)')
  expect(await trackId()).toBe(1)
  expect(await playing()).toBe(true)
  expect(await page.evaluate(() => (window as any).playbackProbe.blocklist.blockedArtists)).toEqual([])
  expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await card.screenshot({ path: testInfo.outputPath('artist-selection.png'), animations: 'disabled' })
  await confirm.click()
  await expect.poll(trackId).toBe(2)
  expect(await page.evaluate(() => (window as any).playbackProbe.skips)).toEqual([
    ['netease:artist:11', 'netease:artist:13']
  ])
  await expect(page.locator('.blocklist-card-artists .blocklist-entry')).toHaveCount(2)
  await expect(page.locator('.blocklist-card-songs .blocklist-entry')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('collaborator selection clears on navigation and select all respects paused playback', async () => {
  const card = await openCollaborationBlocklist(false)
  const all = card.getByLabel('全选')
  const confirm = card.getByRole('button', { name: /拉黑所选/ })
  await all.check()
  await expect(confirm).toHaveText('拉黑所选 (3)')
  await all.uncheck()
  await expect(confirm).toBeDisabled()
  await all.check()
  await page.locator('.heart-mode-panel .close').click()
  await page.locator('.heart-mode-trigger').click()
  await expect(confirm).toBeDisabled()
  await card.getByLabel('雨宮天').check()
  await page.evaluate(() => {
    const { player } = (window as any).playbackProbe
    player.currentTrack = { ...player.currentTrack, id: 4, name: 'Another collaboration' }
  })
  await expect(confirm).toBeDisabled()
  await all.check()
  await confirm.click()
  await expect(page.locator('.blocklist-card-artists .blocklist-entry')).toHaveCount(3)
  expect(await trackId()).toBe(4)
  expect(await playing()).toBe(false)
  expect(await page.evaluate(() => (window as any).playbackProbe.skips)).toEqual([])
  await card.getByRole('button', { name: '解除歌手拉黑： 雨宮天' }).click()
  await all.check()
  await expect(confirm).toHaveText('拉黑所选 (1)')
  await confirm.click()
  await expect(page.locator('.blocklist-card-artists .blocklist-entry')).toHaveCount(3)
  expect(errors).toEqual([])
})

test('heart assistant uses icon-only feedback buttons, read-only metric cards and folded explanations', async ({}, testInfo) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1124, 820))
  await page.goto(page.url() + '?ui=1')
  await page.route('**/netease/song/detail?*', (route) =>
    route.fulfill({
      json: {
        code: 200,
        songs: [{ id: 101, name: '前前前世 (movie ver.)', ar: [{ id: 201, name: 'RADWIMPS' }] }]
      }
    })
  )
  const score = scoreHeartModeCandidate({
    trackID: 1,
    seedTrackID: 101,
    sourceSeedID: 101,
    originalRank: 1,
    candidateCount: 11,
    liked: false,
    recentPlayed: false,
    feedbackEntries: [],
    profile: getHeartModePresetProfile('continuous'),
    branchPreference: 0.5,
    now: Date.now()
  })
  await page.evaluate(async (score) => {
    const probe = (window as any).playbackProbe
    probe.settings.general.language = 'zh'
    probe.language('zh')
    probe.settings.theme.appearance = 'light'
    document.documentElement.dataset.accentTheme = 'rainbow'
    probe.heartProfile.setHeartModeCustomAlgorithmEnabled(true)
    const session = probe.heartSession.createHeartModeSession({
      profile: probe.heartProfile.getHeartModePresetProfile('continuous'),
      seedIds: [101],
      playlistId: 10,
      sourceSeedByTrackID: { '1': 101 },
      enqueuedTrackIDs: [1],
      pendingTrackIDs: [2]
    })
    session.recommendationReasons['1'] = {
      trackId: 1,
      sourceSeedId: 101,
      originalRank: 1,
      finalRank: 1,
      likedAtRecommendation: false,
      score,
      rerank: {
        artistViolation: false,
        seedViolation: false,
        movedForArtistSpacing: false,
        movedForSeedSpacing: true,
        familiarityDeferred: true,
        positionChanged: true
      },
      recommendedAt: Date.now()
    }
    probe.player.currentTrack = {
      id: 1,
      type: 'online',
      name: 'Fixture song',
      ar: [{ id: 2, name: 'Fixture artist' }],
      al: { id: 3 },
      dt: 20000
    }
    await probe.mountHeartAssistant()
  }, score)
  await page.locator('.heart-mode-trigger').click()
  const panel = page.locator('.heart-mode-panel')
  await expect(panel).toHaveCSS('scrollbar-width', 'none')
  await expect(panel).toHaveCSS('overflow-y', 'auto')
  const actions = panel.locator('.actions > button')
  const metrics = panel.locator('.metrics > div')
  await expect(actions).toHaveCount(4)
  const actionNames = ['多来点这种', '少来点这种', '跳远一点', '屏蔽管理']
  for (const [index, name] of actionNames.entries()) {
    const action = actions.nth(index)
    await expect(action).toHaveAccessibleName(name)
    await expect(action).toHaveAttribute(
      'title',
      index === 3 ? '不想听？管理歌曲和歌手黑名单' : name
    )
    await expect(action).toHaveText('')
  }

  const inEqualColumns = (elements: Element[]) => {
    const boxes = elements.map((el) => el.getBoundingClientRect())
    const row = elements[0].parentElement!.getBoundingClientRect()
    const gap = boxes[1].left - boxes[0].right
    return gap > 0 &&
      Math.abs(boxes[0].left - row.left) < 1 &&
      Math.abs(boxes[boxes.length - 1].right - row.right) < 1 &&
      boxes.every((box, index) =>
        Math.abs(box.width - boxes[0].width) < 1 &&
        Math.abs(box.height - boxes[0].height) < 1 &&
        Math.abs(box.y - boxes[0].y) < 1 &&
        (index === 0 || Math.abs(box.left - boxes[index - 1].right - gap) < 1)
      )
  }

  await expect(metrics).toHaveCount(3)
  expect(await metrics.evaluateAll(inEqualColumns)).toBe(true)
  expect(await actions.evaluateAll(inEqualColumns)).toBe(true)
  expect(await actions.evaluateAll((elements) => elements.every((el) => {
    const box = el.getBoundingClientRect()
    const icon = el.querySelector('svg')!.getBoundingClientRect()
    const shadow = getComputedStyle(el).boxShadow
    return shadow.includes('0px -2px') &&
      Math.abs(icon.x + icon.width / 2 - (box.x + box.width / 2)) < 0.5 &&
      Math.abs(icon.y + icon.height / 2 - (box.y + box.height / 2)) < 0.5
  }))).toBe(true)
  expect(await metrics.evaluateAll((elements) => elements.every((el) =>
    !el.matches('button, [role="button"], [tabindex]') &&
    getComputedStyle(el).boxShadow.includes('0px 3px') &&
    getComputedStyle(el.querySelector('span')!).color !== getComputedStyle(el.querySelector('strong')!).color
  ))).toBe(true)
  const card = panel.locator('.reason-card')
  await expect(card.locator('.source')).toHaveText(
    '网易云以「前前前世 (movie ver.) — RADWIMPS」为种子返回此候选。'
  )
  await expect(card.locator('.reason-summary')).toHaveText(
    '本地排序： 前面的候选因同分支间隔让位'
  )
  await expect(card.locator('.reason-details')).not.toHaveAttribute('open', '')
  await expect(card.locator('ul')).not.toBeVisible()
  expect((await card.boundingBox())!.height).toBeLessThan(120)
  await panel.screenshot({
    path: testInfo.outputPath('heart-compact-light.png'),
    animations: 'disabled'
  })
  await card.locator('summary').click()
  await expect(card.locator('li')).toHaveText([
    '部分熟歌因比例限制让位',
    '候选顺序加分',
    '近期播放记录里未出现',
    '本轮分支偏好加分'
  ])
  await expect(card.locator('ul')).toBeVisible()
  await card.locator('summary').click()

  await page.evaluate(() => {
    const { heartSession } = (window as any).playbackProbe
    const reason = heartSession.getHeartModeRecommendationReason(1)
    heartSession.recordHeartModeRecommendationReasons([
      { ...reason, rerank: { ...reason.rerank, positionChanged: false } }
    ])
  })
  // Novelty's raw signal is 1 versus rank's 0.9, but rank contributes more points.
  await expect(card.locator('.reason-summary')).toHaveText('本地排序： 候选顺序加分')
  await expect(card.locator('ul')).not.toBeVisible()
  await card.locator('summary').click()
  await expect(card.locator('li')).toHaveText(['近期播放记录里未出现', '本轮分支偏好加分'])
  await card.locator('summary').click()

  await page.evaluate(() => {
    const { heartSession } = (window as any).playbackProbe
    const reason = heartSession.getHeartModeRecommendationReason(1)
    reason.score.contributions = {
      ...reason.score.contributions, rankQuality: 0, novelty: 0, branchPreference: 0,
      familiarity: 0.4, likedPreference: 0.2
    }
    heartSession.recordHeartModeRecommendationReasons([reason])
  })
  await expect(card.locator('.reason-summary')).toHaveText('本地排序： 你听过这首歌，熟悉度加分')
  await card.locator('summary').click()
  await expect(card.locator('li')).toHaveText(['已加入喜欢'])
  await card.locator('summary').click()

  // Older snapshots used the familiarity contribution exclusively for red hearts.
  await page.evaluate(() => {
    const { heartSession } = (window as any).playbackProbe
    const reason = heartSession.getHeartModeRecommendationReason(1)
    delete reason.score.likedPreference
    delete reason.score.contributions.likedPreference
    heartSession.recordHeartModeRecommendationReasons([reason])
  })
  await expect(card.locator('.reason-summary')).toHaveText('本地排序： 已加入喜欢')

  await page.evaluate(() => {
    const { heartSession } = (window as any).playbackProbe
    const reason = heartSession.getHeartModeRecommendationReason(1)
    delete reason.score.contributions
    heartSession.recordHeartModeRecommendationReasons([reason])
  })
  await expect(card.locator('.reason-summary')).toHaveText('本地排序： 按综合得分和队列规则排位。')
  await expect(card.locator('.reason-details')).toHaveCount(0)
  await actions.nth(0).click()
  expect(
    await page.evaluate(
      () =>
        (window as any).playbackProbe.heartSession.getCurrentHeartModeSession().branchStates['101']
          .explicitBoostCount
    )
  ).toBe(1)
  await actions.nth(3).click()
  const blocklist = panel.locator('.blocklist-page')
  await expect(blocklist).toBeVisible()
  const songAction = blocklist.getByRole('button', { name: '拉黑歌曲： Fixture song' })
  const artistAction = blocklist.getByRole('button', { name: '拉黑歌手： Fixture artist' })
  await expect(songAction.locator('svg')).toHaveAttribute('aria-hidden', 'true')
  await expect(artistAction.locator('svg')).toHaveAttribute('aria-hidden', 'true')
  await blocklist.screenshot({
    path: testInfo.outputPath('heart-blocklist-actions.png'),
    animations: 'disabled'
  })
  await songAction.click()
  const unblockSong = blocklist.getByRole('button', { name: '解除歌曲拉黑： Fixture song' })
  await expect(unblockSong).toHaveAttribute('aria-pressed', 'true')
  await unblockSong.click()
  await expect(songAction).toHaveAttribute('aria-pressed', 'false')
  await artistAction.click()
  const unblockArtist = blocklist.getByRole('button', { name: '解除歌手拉黑： Fixture artist' })
  await expect(unblockArtist).toHaveAttribute('aria-pressed', 'true')
  await unblockArtist.click()
  await expect(artistAction).toHaveAttribute('aria-pressed', 'false')
  await panel.getByRole('tab', { name: '说明', exact: true }).click()
  const guide = panel.locator('.guide-page')
  await expect(guide.locator('.strategy-note')).toHaveText(
    '想多听或少听一点，可能只是当下的心情。前三个按钮只影响本轮的自动推荐。'
  )
  await expect(guide).toContainText('以后再推荐这首时，近期多次一致的反馈影响更大。')
  await expect(guide).toContainText('少来点这种')
  await expect(guide).toContainText('屏蔽管理可长期屏蔽单曲或歌手')
  await panel.locator('[role=tab]').first().click()
  await page.evaluate(() => {
    const probe = (window as any).playbackProbe
    probe.settings.theme.appearance = 'dark'
    document.body.dataset.theme = 'dark'
  })
  await expect(page.locator('.heart-mode-assistant')).toHaveClass(/is-dark/)
  await expect(actions.first()).toHaveCSS('color', 'rgb(32, 36, 42)')
  await panel.locator('.metrics').screenshot({
    path: testInfo.outputPath('heart-metric-cards-dark.png'),
    animations: 'disabled'
  })
  await panel.screenshot({
    path: testInfo.outputPath('heart-compact-dark.png'),
    animations: 'disabled'
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 740))
  await expect
    .poll(async () => {
      const box = await panel.boundingBox()
      const width = await page.evaluate(() => innerWidth)
      return !!box && box.x >= 0 && box.x + box.width <= width
    })
    .toBe(true)
  expect(await actions.evaluateAll(inEqualColumns)).toBe(true)
  expect(await metrics.evaluateAll(inEqualColumns)).toBe(true)
  await panel.getByRole('tab', { name: '设置', exact: true }).click()
  const chips = panel.locator('.profile-summary > span')
  for (const width of [360, 1124]) {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 740),
      width
    )
    await expect.poll(() => page.evaluate(() => innerWidth > 680)).toBe(width > 680)
    await expect(chips).toHaveCount(4)
    await expect
      .poll(() =>
        chips.evaluateAll((elements) => {
          const boxes = elements.map((element) => element.getBoundingClientRect())
          const gap = boxes[1].left - boxes[0].right
          return gap > 0 && boxes.every((box, index) =>
            Math.abs(box.width - boxes[0].width) < 1 &&
            Math.abs(box.height - boxes[0].height) < 1 &&
            Math.abs(box.top - boxes[0].top) < 1 &&
            elements[index].scrollWidth <= elements[index].clientWidth &&
            (index === 0 || Math.abs(box.left - boxes[index - 1].right - gap) < 1)
          )
        })
      )
      .toBe(true)
  }
  const profileSettings = panel.locator('.profile-settings')
  await expect(profileSettings.locator('.algorithm-toggle-row small')).toHaveCSS('font-size', '16px')
  await expect(profileSettings.locator('.profile-description > p')).toHaveCSS('font-size', '16px')
  await expect(profileSettings.locator('.seed-concept > p')).toHaveCSS('font-size', '16px')
  const headings = profileSettings.locator(
    '.algorithm-toggle-row strong, .profile-field > strong, .profile-description > strong, .seed-concept > strong'
  )
  await expect(headings).toHaveCount(4)
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('font-size', '18px')
  }
  await page.locator('#app').evaluate((el) => el.style.setProperty('--app-global-font-size', '20px'))
  await expect(profileSettings.locator('.algorithm-toggle-row small')).toHaveCSS('font-size', '20px')
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('font-size', '22.5px')
  }
  await page.locator('#app').evaluate((el) => el.style.removeProperty('--app-global-font-size'))
  await profileSettings.screenshot({
    path: testInfo.outputPath('heart-settings-type.png'),
    animations: 'disabled'
  })
  await panel.locator('.profile-summary').screenshot({
    path: testInfo.outputPath('heart-profile-single-row.png'),
    animations: 'disabled'
  })
  expect(errors).toEqual([])
})

const fixtureSeedArtist = (id: number) => (id === 504 ? 2 : 1)
const mockHeartMode = (
  hasCandidates: (batch: number) => boolean | Promise<boolean> = () => true,
  missingArtists = false
) =>
  page.route('**/netease/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/playlist/detail') && url.searchParams.get('id') === '777') {
      await route.fulfill({
        json: {
          code: 200,
          playlist: {
            trackIds: [501, 502, 503, 504].map((id) => ({ id })),
            tracks: [501, 502, 503, 504].map((id) => ({ id, ar: [{ id: fixtureSeedArtist(id) }] }))
          }
        }
      })
      return
    }
    if (
      url.pathname.endsWith('/playmode/intelligence/list') &&
      url.searchParams.get('pid') === '777'
    ) {
      const branch = Number(url.searchParams.get('id'))
      const batch = ++heartRequests
      await heartGate
      const ids = (await hasCandidates(batch))
        ? [600, ...Array.from({ length: 29 }, (_, index) => 10000 + batch * 30 + index)]
        : []
      await route.fulfill({
        json: {
          code: 200,
          data: ids.map((id, index) => ({
            id,
            songInfo: {
              id,
              ar: missingArtists ? [] : [{ id: branch * 100 + index }],
              al: { id: branch }
            }
          }))
        }
      })
      return
    }
    await route.fallback()
  })

test('heart mode starts before the slow branch, honors manual queue and immediately steers automatic recommendations', async () => {
  await mockHeartMode()
  let release!: () => void
  heartGate = new Promise<void>((resolve) => { release = resolve })
  try {
    await page.evaluate(() => { void (window as any).playbackProbe.startHeartFixture(2) })
    await expect.poll(() => heartRequests).toBe(2)
    await expect.poll(playing).toBe(true)
    const seed = await trackId()
    expect([501, 502, 503, 504]).toContain(seed)
    expect(await page.evaluate(() => (window as any).playbackProbe.player.list.length)).toBe(1)
    release()
    await expect.poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length)).toBe(12)

    const result = await page.evaluate(() => {
      const { player, heartSession } = (window as any).playbackProbe
      const session = heartSession.getCurrentHeartModeSession()
      const track = player.currentTrack.id
      player.addTrackToPlayNext([901, 902])
      player.list.splice(2, 0, 903)
      heartSession.boostHeartModeCurrentBranch(track)
      const moreSeed = session.sourceSeedByTrackID[player.list[1]]
      heartSession.reduceHeartModeCurrentBranch(track)
      const lessSeed = session.sourceSeedByTrackID[player.list[1]]
      const origins = session.originsByTrackID[600]
      const history = (window as any).playbackProbe.getHeartModeHistory()
      return {
        track, moreSeed, lessSeed, origins,
        manual: [...player._playNextList],
        manualSlot: player.list[2],
        current: player.currentTrack.id,
        history
      }
    })
    expect(result.moreSeed).toBe(seed)
    expect(result.lessSeed).not.toBe(seed)
    expect(result.origins).toHaveLength(2)
    expect(result.origins.every(({ rank }: { rank: number }) => rank === 0)).toBe(true)
    expect(result.manual).toEqual([901, 902])
    expect(result.manualSlot).toBe(903)
    expect(result.current).toBe(seed)
    expect(result.history.map(({ id }: { id: number }) => id)).toEqual([seed])
    await page.evaluate(() => (window as any).playbackProbe.player._playNextTrack(false))
    await expect.poll(trackId).toBe(901)
    const selected = await page.evaluate(async () => {
      const { player, heartSession } = (window as any).playbackProbe
      const session = heartSession.getCurrentHeartModeSession()
      const id = player.list[player.heartModeQueueStart()]
      await player.playQueuedHeartModeTrack(id, false)
      return { id, manual: [...player._playNextList], sameSession: session === heartSession.getCurrentHeartModeSession() }
    })
    await expect.poll(trackId).toBe(selected.id)
    expect(selected.manual).toEqual([902])
    expect(selected.sameSession).toBe(true)
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

test('heart mode fills the next automatic slot before a slow branch and keeps manual entries on restart', async () => {
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  await mockHeartMode(async (batch) => {
    if (batch === 2) await slow
    return true
  })
  try {
    await page.evaluate(() => {
      const probe = (window as any).playbackProbe
      probe.player.addTrackToPlayNext([901, 902])
      ;(window as any).heartStarted = probe.startHeartFixture(2)
    })
    await expect.poll(() => heartRequests).toBe(2)
    await expect
      .poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length))
      .toBe(2)
    const early = await page.evaluate(() => {
      const { player, heartSession } = (window as any).playbackProbe
      return {
        next: player.list[1],
        manual: [...player._playNextList],
        seeds: [...heartSession.getCurrentHeartModeSession().seedIds]
      }
    })
    expect(early.manual).toEqual([901, 902])
    expect(new Set(early.seeds.map(fixtureSeedArtist)).size).toBe(2)
    release()
    await page.evaluate(() => (window as any).heartStarted)
    const completed = await page.evaluate(() => {
      const { player, heartSession } = (window as any).playbackProbe
      return {
        list: [...player.list],
        manual: [...player._playNextList],
        origins: heartSession.getCurrentHeartModeSession().originsByTrackID[600]
      }
    })
    expect(completed.list).toHaveLength(12)
    expect(completed.list[1]).toBe(early.next)
    expect(completed.manual).toEqual(early.manual)
    expect(completed.origins).toHaveLength(2)
    await page.evaluate(() => (window as any).playbackProbe.startHeartFixture(2))
    expect(
      await page.evaluate(() => [...(window as any).playbackProbe.player._playNextList])
    ).toEqual(early.manual)
    await page.evaluate(() => (window as any).playbackProbe.player._playNextTrack(false))
    await expect.poll(trackId).toBe(901)
  } finally {
    release()
  }
})

test('heart mode keeps supplying fast-branch candidates while the listener advances', async () => {
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  await mockHeartMode(async (batch) => {
    if (batch === 2) await slow
    return true
  })
  try {
    await page.evaluate(() => {
      ;(window as any).heartStarted = (window as any).playbackProbe.startHeartFixture(2)
    })
    await expect
      .poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length))
      .toBe(2)
    for (let index = 1; index <= 3; index++) {
      await page.evaluate(() => (window as any).playbackProbe.player._playNextTrack(false))
      await expect
        .poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length))
        .toBe(index + 2)
    }
    const before = await page.evaluate(() => [...(window as any).playbackProbe.player.list])
    expect(heartRequests).toBe(2)
    release()
    await page.evaluate(() => (window as any).heartStarted)
    expect(
      await page.evaluate(
        (count) => (window as any).playbackProbe.player.list.slice(0, count),
        before.length
      )
    ).toEqual(before)
  } finally {
    release()
  }
})

test('heart mode refills a stranded queue after reconnection and coalesces repeated online events', async () => {
  let connected = false
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  await mockHeartMode(async () => {
    if (!connected) return false
    await slow
    return true
  })
  try {
    await page.evaluate(() => (window as any).playbackProbe.startHeartFixture(1))
    expect(await page.evaluate(() => (window as any).playbackProbe.player.list.length)).toBe(1)
    const before = heartRequests
    connected = true
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('online'))
    })
    await expect.poll(() => heartRequests).toBe(before + 1)
    release()
    await expect
      .poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length))
      .toBe(9)
    expect(heartRequests).toBe(before + 1)
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

test('heart mode refills on upstream failure followed by a healthy API response while the device stays online', async () => {
  let upstreamReady = false
  let probeStatus = 200
  await mockHeartMode(() => upstreamReady)
  await page.route('**/netease/search/hot/detail?*', (route) =>
    route.fulfill({ status: probeStatus, json: { code: probeStatus } })
  )
  const probe = () => page.evaluate(() => (window as any).playbackProbe.probeNeteaseNetwork())
  await page.evaluate(() => (window as any).playbackProbe.startHeartFixture(1))
  const before = heartRequests
  expect((await probe()).ok).toBe(true)
  expect(heartRequests).toBe(before)
  probeStatus = 502
  expect((await probe()).ok).toBe(false)
  expect(heartRequests).toBe(before)
  upstreamReady = true
  probeStatus = 200
  expect((await probe()).ok).toBe(true)
  await expect.poll(() => page.evaluate(() => (window as any).playbackProbe.player.list.length)).toBe(9)
  expect((await probe()).ok).toBe(true)
  expect(heartRequests).toBe(before + 1)
})

test('heart mode only queues candidates with verified artist IDs when an artist is blocked', async () => {
  let detailsAvailable = false
  const checkedBatches: number[][] = []
  await mockHeartMode(() => true, true)
  await page.route('**/netease/song/detail?*', async (route) => {
    const ids = (new URL(route.request().url()).searchParams.get('ids') ?? '')
      .split(',')
      .map(Number)
    if (!ids.some((id) => id >= 600)) return route.fallback()
    checkedBatches.push(ids)
    const songs = detailsAvailable
      ? ids.map((id) => ({ id, ar: [{ id: id === 600 ? 987 : 888 }], al: { id: 55 } }))
      : []
    await route.fulfill({ json: { code: 200, songs } })
  })
  await page.evaluate(async () => {
    const probe = (window as any).playbackProbe
    probe.blocklist.blockArtist({ id: 987, name: 'blocked artist' }, { type: 'online' })
    await probe.startHeartFixture(1)
  })
  const state = () =>
    page.evaluate(() => {
      const { player, heartSession } = (window as any).playbackProbe
      return {
        queue: [...player.list],
        pending: [...heartSession.getCurrentHeartModeSession().pendingTrackIDs]
      }
    })
  const before = await state()
  expect(before.queue).toHaveLength(1)
  expect(before.pending).toHaveLength(30)
  const requestsBefore = heartRequests
  checkedBatches.length = 0
  detailsAvailable = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(async () => (await state()).queue.length).toBe(9)
  const after = await state()
  expect(after.queue).not.toContain(600)
  expect(after.pending).not.toContain(600)
  expect(heartRequests).toBe(requestsBefore)
  expect(checkedBatches).toHaveLength(1)
  expect(checkedBatches[0].length).toBeLessThanOrEqual(25)
})

test('heart mode advances when the opening seed is unavailable before recommendations arrive', async () => {
  await mockHeartMode()
  for (const id of [501, 502, 503, 504]) await setMode(id, 'unavailable')
  let release!: () => void
  heartGate = new Promise<void>((resolve) => { release = resolve })
  try {
    await page.evaluate(() => { void (window as any).playbackProbe.startHeartFixture(2) })
    await expect.poll(() => heartRequests).toBe(2)
    await expect.poll(() => page.evaluate(() =>
      (window as any).playbackProbe.player.playbackRecovery.phase
    )).toBe('failed')
    const failedSeed = await trackId()
    release()
    await expect.poll(playing).toBe(true)
    expect(await trackId()).not.toBe(failedSeed)
    const history = await page.evaluate(() =>
      (window as any).playbackProbe.getHeartModeHistory()
    )
    expect(history.map(({ id }: { id: number }) => id)).not.toContain(failedSeed)
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

test('heart mode discards a slow refill after switching playlists, accounts, or sessions', async () => {
  await mockHeartMode()
  for (const change of ['playlist', 'account', 'restart']) {
    let release!: () => void
    heartGate = new Promise<void>((resolve) => { release = resolve })
    const before = heartRequests
    try {
      await page.evaluate(() => {
        const win = window as any
        win.oldHeartStart = win.playbackProbe.startHeartFixture(2)
      })
      await expect.poll(() => heartRequests).toBe(before + 2)
      await expect.poll(playing).toBe(true)
      if (change === 'account') {
        await page.evaluate(() => { (window as any).playbackProbe.data.user.userId = 999 })
      } else if (change === 'playlist') {
        await play([904, 905])
      } else {
        heartGate = undefined
        await page.evaluate(() => (window as any).playbackProbe.startHeartFixture(2))
      }
      const state = () => page.evaluate(() => {
        const { player, heartSession } = (window as any).playbackProbe
        return { list: [...player.list], sessionId: heartSession.getCurrentHeartModeSession()?.id ?? null }
      })
      const afterSwitch = await state()
      release()
      await page.evaluate(() => (window as any).oldHeartStart)
      expect(await state()).toEqual(afterSwitch)
      if (change === 'restart') {
        expect(afterSwitch.list).toHaveLength(12)
        expect(afterSwitch.sessionId).toBeTruthy()
      } else {
        expect(afterSwitch.sessionId).toBeNull()
        expect(afterSwitch.list).toHaveLength(change === 'account' ? 1 : 2)
      }
    } finally {
      release()
      await page.reload()
      await page.waitForFunction(() => (window as any).playbackProbe?.player)
    }
  }
  expect(errors).toEqual([])
})

test('heart mode rotates a seed on exploration and bounds retained state across 600 queued tracks', async ({}, testInfo) => {
  test.setTimeout(90000)
  await mockHeartMode()
  await page.evaluate(() => (window as any).playbackProbe.startHeartFixture(1))
  await expect.poll(playing).toBe(true)
  const seed = await trackId()
  await page.evaluate(() => {
    const { player, heartSession } = (window as any).playbackProbe
    heartSession.steerHeartModeFurther(player.currentTrack.id)
  })
  await expect.poll(() => heartRequests).toBe(2)
  await expect.poll(() => page.evaluate(() => {
    const { player, heartSession } = (window as any).playbackProbe
    return heartSession.getCurrentHeartModeSession().sourceSeedByTrackID[player.list[1]]
  })).not.toBe(seed)

  const cdp = await page.context().newCDPSession(page)
  const samples = []
  for (let windowIndex = 0; windowIndex <= 4; windowIndex++) {
    if (windowIndex > 0) {
      // Drive the production refill watcher past its low-water mark. Every fifth
      // refill also runs a real media transition through the player store.
      await page.evaluate(async () => {
        const { player } = (window as any).playbackProbe
        const until = async (ready: () => boolean) => {
          const deadline = performance.now() + 6000
          while (!ready()) {
            if (performance.now() >= deadline) throw new Error('rolling queue did not refill')
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
        }
        for (let i = 0; i < 20; i++) {
          player.currentTrackIndex = player.list.length - 3
          if (i % 5 === 0) await player._playNextTrack(false)
          await until(() => player.list.length - player.heartModeQueueStart() >= 8)
        }
      })
    }
    await cdp.send('HeapProfiler.collectGarbage')
    const retained = await page.evaluate(() => {
      const { player, heartSession, contextCount } = (window as any).playbackProbe
      const session = heartSession.getCurrentHeartModeSession()
      return {
        queue: player.list.length,
        reasons: Object.keys(session.recommendationReasons).length,
        origins: Object.keys(session.originsByTrackID).length,
        sources: Object.keys(session.sourceSeedByTrackID).length,
        bytes: localStorage.getItem(heartSession.HEART_MODE_SESSION_KEY)?.length,
        contexts: contextCount()
      }
    })
    const heap = await cdp.send('Runtime.getHeapUsage')
    const processMemory = await app.evaluate(({ app }) => ({
      pid: process.pid,
      pids: app.getAppMetrics().map((entry) => entry.pid)
    }))
    const memory = readLinuxAppProcessMemory(processMemory.pid, processMemory.pids)
    samples.push({ windowIndex, retained, heap, memory })
    expect(retained.queue).toBeLessThanOrEqual(115)
    expect(retained.reasons).toBeLessThanOrEqual(315)
    expect(retained.origins).toBeLessThanOrEqual(500)
    expect(retained.sources).toBeLessThanOrEqual(500)
    expect(retained.bytes).toBeLessThan(400_000)
    expect(retained.contexts).toBe(1)
  }
  expect(heartRequests).toBeGreaterThan(20)
  const memoryPath = testInfo.outputPath('heart-mode-memory.json')
  writeFileSync(memoryPath, JSON.stringify(samples, null, 2))
  await testInfo.attach('heart-mode-memory', { path: memoryPath, contentType: 'application/json' })
  expect(errors).toEqual([])
})

test('confirmed heart changes update the active recommendation and real play feedback; failed writes stay neutral', async () => {
  await mockHeartMode()
  let reply: number | null = 200
  await page.route(/\/netease\/like(?:\/v1)?\?/, (route) =>
    route.fulfill({ status: 200, json: reply === null ? {} : { code: reply } })
  )
  await page.evaluate(() => {
    localStorage.setItem('cookie-MUSIC_U', 'isolated-test-account')
    return (window as any).playbackProbe.startHeartFixture(1)
  })
  await expect.poll(playing).toBe(true)
  const target = await page.evaluate(() => (window as any).playbackProbe.player.list[2] as number)
  const toggle = () => page.evaluate((id) => (window as any).playbackProbe.data.likeATrack(id), target)
  const reranked = () => page.evaluate((id) => {
    const { player, heartSession, data } = (window as any).playbackProbe
    heartSession.boostHeartModeCurrentBranch(player.currentTrack.id)
    return {
      liked: data.liked.songs.includes(id),
      snapshot: heartSession.getCurrentHeartModeSession().recommendationReasons[id]?.likedAtRecommendation
    }
  }, target)

  await toggle()
  expect(await reranked()).toEqual({ liked: true, snapshot: true })
  await toggle()
  expect(await reranked()).toEqual({ liked: false, snapshot: false })
  for (const invalid of [500, null]) {
    reply = invalid
    await toggle()
    expect(await reranked()).toEqual({ liked: false, snapshot: false })
  }

  reply = 200
  await page.evaluate((id) => (window as any).playbackProbe.player.playQueuedHeartModeTrack(id), target)
  await expect.poll(trackId).toBe(target)
  await expect.poll(() => page.evaluate(() => (window as any).vutronmusic.progress)).toBeGreaterThan(0.4)
  await toggle()
  await page.evaluate(() => (window as any).playbackProbe.player._playNextTrack())
  await expect.poll(trackId).not.toBe(target)
  const evidence = await page.evaluate((id) =>
    JSON.parse(localStorage.getItem('vutronmusic-playback-feedback-v1:account:101') || '[]')
      .find((entry: { trackId: number }) => entry.trackId === id), target)
  expect(evidence).toMatchObject({ likedDuringPlayback: true, likedAtEnd: true })
  expect(evidence.activeListenSeconds).toBeGreaterThan(0)
  const { aggregateTrackFeedbackScore } = await import('../src/renderer/utils/heartModeScorer')
  expect(aggregateTrackFeedbackScore(target, [evidence])).toBeGreaterThan(0)

  // A late success from the previous account must not add a heart to the new account.
  let release!: () => void
  let received!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const receivedRequest = new Promise<void>((resolve) => { received = resolve })
  await page.route(/\/netease\/like\/v1\?/, async (route) => {
    received()
    await pending
    await route.fulfill({ json: { code: 200 } })
  })
  const write = page.evaluate(() => (window as any).playbackProbe.data.likeATrack(8181))
  try {
    await receivedRequest
    await page.evaluate(() => { (window as any).playbackProbe.data.user.userId = 202 })
  } finally {
    release()
  }
  await write
  expect(await page.evaluate(() => (window as any).playbackProbe.data.liked.songs.includes(8181))).toBe(false)
  expect(errors).toEqual([])
})
