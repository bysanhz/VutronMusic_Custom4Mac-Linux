import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  protocol,
  screen,
  MessageChannelMain,
  powerMonitor,
  nativeImage
} from 'electron'
import fs from 'fs'
import Constants from './utils/Constants'
import store, { installMainWindowMinimumSizeGuard, persistMainWindowGeometry } from './store'
import { createTray, YPMTray } from './tray'
import { createMenu } from './menu'
import { MprisImpl } from './mpris'
import fastify, { FastifyInstance } from 'fastify'
import fastifyCookie from '@fastify/cookie'
import netease from './appServer/netease'
import httpHandler from './appServer/httpHandler'
import { startInstance as startAmuseFastifyInstance } from './appServer/6kLabsAmuse'
import IPCs from './IPCs'
import fastifyStatic from '@fastify/static'
import path from 'path'
import cache from './cache'
import {
  getPic,
  getPicFromApi,
  getLyric,
  getLyricFromApi,
  getPicColor,
  getTrackDetail,
  getAudioSource
} from './utils'
import { CacheAPIs } from './utils/CacheApis'
import { proxyFetch } from './utils/proxyFetch'
import { serveAudioProxy } from './utils/audioProxyResponse'
import { audioFailureCode, beginAudioDiagnostic } from './utils/audioDiagnostics'
import { cachedAudioMismatch } from './utils/cachedAudioIdentity'
import { registerGlobalShortcuts } from './globalShortcut'
import { initAutoUpdater } from './checkUpdate'
import log from './log'
import { lyricLine } from '@/types/music'
import { audioLevel } from '../shared/playbackInfo'
import { resolveRuntimeProxyUrl } from '../shared/proxySettings'
import { getUsableTrackCoverUrl } from '../shared/trackCover'
import { serveCoverImage, serveLocalCover } from './utils/coverImageResponse'
import { sanitizeWindowScaleBaseline } from './windowScaleBaseline'
import { resolveMainWindowGeometry, type SavedMainWindowGeometry } from './mainWindowGeometry'

const CLOSE_DIALOG_TEXT = {
  zh: {
    title: '提示',
    message: '确定要关闭吗？',
    minimize: '最小化到托盘',
    exit: '直接退出',
    remember: '记住我的选择'
  },
  zht: {
    title: '提示',
    message: '確定要關閉嗎？',
    minimize: '最小化到系統匣',
    exit: '直接退出',
    remember: '記住我的選擇'
  },
  en: {
    title: 'Information',
    message: 'Are you sure you want to close the app?',
    minimize: 'Minimize to tray',
    exit: 'Quit',
    remember: 'Remember my choice'
  }
} as const

const getMainLanguage = () => {
  const language = store.get('settings.lang')
  return language === 'en' || language === 'zht' ? language : 'zh'
}

const closeOnLinux = (e: any, win: BrowserWindow) => {
  const closeOpt = store.get('settings.closeAppOption') || 'ask'
  log.warn('[ExitDiagnostics] Linux window close event', { closeOpt })
  if (closeOpt !== 'exit') {
    e.preventDefault()
  }

  if (closeOpt === 'ask') {
    const text = CLOSE_DIALOG_TEXT[getMainLanguage()]
    dialog
      .showMessageBox({
        type: 'info',
        title: text.title,
        cancelId: 2,
        defaultId: 0,
        message: text.message,
        buttons: [text.minimize, text.exit],
        checkboxLabel: text.remember
      })
      .then((result) => {
        if (result.checkboxChecked && result.response !== 2) {
          win.webContents.send(
            'rememberCloseAppOption',
            result.response === 0 ? 'minimizeToTray' : 'exit'
          )
        }

        if (result.response === 0) {
          win.hide()
        } else if (result.response === 1) {
          setTimeout(() => {
            persistMainWindowGeometry(win)
            win = null
            recordExitIntent('Linux close dialog: exit')
            app.exit()
          }, 100)
        }
      })
      .catch()
  } else if (closeOpt === 'exit') {
    persistMainWindowGeometry(win)
    recordExitIntent('Linux close option: exit')
    win = null
    app.quit()
  } else {
    win.hide()
  }
}

// Exit diagnostics must stay separate from UI diagnostics: a native crash cannot
// reliably reach the renderer's one-click snapshot.
const describeExitReason = (reason: unknown): string =>
  reason instanceof Error ? reason.stack || reason.message : String(reason)

let lastExitIntent = 'not_recorded'
const recordExitIntent = (reason: string): void => {
  lastExitIntent = reason
  log.warn('[ExitDiagnostics] exit intent:', reason)
}

process.on('exit', (code) => {
  log.warn('[ExitDiagnostics] Node exit event', { code, lastExitIntent })
})
process.on('uncaughtExceptionMonitor', (error, origin) => {
  log.error('[ExitDiagnostics] uncaught exception', {
    origin,
    error: describeExitReason(error)
  })
})

const defaultImagePath = Constants.IS_DEV_ENV
  ? path.join(process.cwd(), `./src/public/images/default.jpg`)
  : path.join(__dirname, `../images/default.jpg`)

class BackGround {
  win: BrowserWindow | null = null
  osdMode: string
  lyricWin: BrowserWindow | null = null
  tray: YPMTray | null = null
  menu: Menu | null = null
  mpris: MprisImpl | null = null
  fastifyApp: FastifyInstance | null = null
  amuseFastifyApp: FastifyInstance | null = null
  createAmuseFastifyAppPromise: Promise<void> = Promise.resolve()
  willQuitApp: boolean = false
  checkInterval: any = null
  isInWindow: boolean = false
  lastKnownMousePosition = { x: 0, y: 0 }

  async init() {
    if (process.platform === 'win32') app.setAppUserModelId(app.getName())
    if (!app.requestSingleInstanceLock()) {
      recordExitIntent('second instance denied')
      app.quit()
      process.exit(0)
    }

    const forceFactor = (store.get('settings.forceFactor') as boolean) || false
    if (forceFactor) {
      app.commandLine.appendSwitch('force-device-scale-factor', '1.0')
    }

    if (Constants.IS_LINUX) {
      app.commandLine.appendSwitch(
        'disable-features',
        'HardwareMediaKeyHandling,MediaSessionService'
      )
    }

    protocol.registerSchemesAsPrivileged([
      {
        scheme: 'atom',
        privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true }
      }
    ])

    // create fastify app
    this.fastifyApp = await this.createFastifyApp()

    this.handleAppEvents()
  }

  async createFastifyApp() {
    const server = fastify({
      ignoreTrailingSlash: true
    })
    server.register(fastifyCookie)
    server.register(fastifyStatic, {
      root: path.join(__dirname, '../')
    })
    server.register(netease)
    server.register(httpHandler)
    server.decorate('win', null)
    const port = Number(
      Constants.IS_DEV_ENV
        ? Constants.ELECTRON_DEV_NETEASE_API_PORT || 40001
        : Constants.ELECTRON_WEB_SERVER_PORT || 41830
    )
    await server.listen({ host: '127.0.0.1', port })
    log.info(`AppServer is running at http://127.0.0.1:${port}`)
    return server
  }

  async createMainWindow() {
    const mainBaseline = sanitizeWindowScaleBaseline(
      'main',
      store.get('settings.windowScaleBaseline')
    )
    const storedWindow = store.get('window') as SavedMainWindowGeometry
    const savedPositionIsValid =
      Number.isFinite(storedWindow?.x) && Number.isFinite(storedWindow?.y)
    const display = savedPositionIsValid
      ? screen.getDisplayNearestPoint({
          x: storedWindow.x as number,
          y: storedWindow.y as number
        })
      : screen.getPrimaryDisplay()
    const geometry = resolveMainWindowGeometry(storedWindow, mainBaseline, display.workArea)
    const option = {
      title: Constants.APP_NAME,
      show: false,
      ...geometry,
      frame: !(
        Constants.IS_WINDOWS ||
        (Constants.IS_LINUX && store.get('settings.useCustomTitlebar'))
      ),
      // Persist with BrowserWindow.getBounds() (outer size). Restoring outer
      // bounds as content size caused a titlebar-sized drift on each launch.
      useContentSize: false,
      titleBarStyle: 'hiddenInset' as const,
      webPreferences: {
        ...Constants.DEFAULT_WEB_PREFERENCES,
        // Linux 在窗口连续拖拽/被其他窗口部分遮挡时仍保持 renderer 正常刷新。
        // 配合硬件合成与 resize debounce，避免 Chromium 降低重绘频率后出现局部空白。
        backgroundThrottling: !Constants.IS_LINUX
      }
    }

    this.win = new BrowserWindow(option)
    const proxyRules = resolveRuntimeProxyUrl(
      store.get('settings.proxy'),
      Constants.IS_DEV_ENV,
      process.env.HTTPS_PROXY || process.env.https_proxy
    )
    await this.win.webContents.session.setProxy(proxyRules ? { proxyRules } : {})

    installMainWindowMinimumSizeGuard(this.win)
    this.win.setMenuBarVisibility(false)

    if (Constants.IS_DEV_ENV) {
      await this.win.loadURL(Constants.APP_INDEX_URL_DEV)
      this.win.webContents.openDevTools()
    } else {
      await this.win.loadURL(Constants.APP_INDEX_URL_PROD)
    }
  }

  async createOSDWindow(type: string) {
    this.osdMode = type
    store.set('osdWin.type', type)
    const osdTarget = type === 'small' ? 'osd-small' : 'osd-normal'
    const osdBaseline = sanitizeWindowScaleBaseline(
      osdTarget,
      store.get(type === 'small' ? 'osdWin.scaleBaselineSmall' : 'osdWin.scaleBaselineNormal')
    )
    const ozonePlatform = app.commandLine.getSwitchValue('ozone-platform')
    const usingWayland =
      ozonePlatform === 'wayland' ||
      (ozonePlatform !== 'x11' &&
        (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY)))
    const option = {
      title: '桌面歌词',
      show: false,
      // ======== newADD start======
      // 允许窗口越过屏幕边界。
      // macOS 上如果想让无边框歌词窗口拖到菜单栏上方/屏幕外侧，通常需要开启这个选项。
      enableLargerThanScreen: true,
      // 关闭 Electron/系统对无边框窗口施加的原生圆角遮罩。
      // 桌面歌词的最终圆角完全交给 renderer 的 --osd-corner-radius 裁切控制；
      // 否则即使 CSS 圆角设为 0，macOS 仍会保留一层系统固定圆角。
      roundedCorners: false,
      // =========== newADD end ========
      width:
        type === 'small'
          ? ((store.get('osdWin.width') || osdBaseline.minWidth) as number)
          : ((store.get('osdWin.width2') || osdBaseline.minWidth) as number),
      height:
        type === 'small'
          ? ((store.get('osdWin.height') || osdBaseline.minHeight) as number)
          : ((store.get('osdWin.height2') || osdBaseline.minHeight) as number),
      minHeight: osdBaseline.minHeight,
      // maxHeight: type === 'small' ? 220 : undefined,
      minWidth: osdBaseline.minWidth,
      maxWidth: type === 'small' ? undefined : undefined,
      useContentSize: true,
      x: undefined,
      y: undefined,
      transparent: true,
      frame: false,
      hasShadow: false,
      hiddenInMissionControl: true,
      skipTaskbar: true,
      maximizable: false,
      // ======== newADD start======
      movable: true,
      // On X11 the native non-client border can steal clicks from the OSD controls.
      // The HTML handles continue resizing with setBounds. Wayland still needs native resize.
      resizable: !Constants.IS_LINUX || usingWayland,
      // =========== newADD end ========
      webPreferences: Constants.DEFAULT_OSD_PREFERENCES
    }

    const x = (type === 'small' ? store.get('osdWin.x') : store.get('osdWin.x2')) as number
    const y = (type === 'small' ? store.get('osdWin.y') : store.get('osdWin.y2')) as number
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const displays = screen.getAllDisplays()
      let isResetWindow = false
      if (displays.length === 1) {
        const { bounds } = displays[0]
        if (
          x < bounds.x ||
          x > bounds.x + bounds.width - 50 ||
          y < bounds.y ||
          y > bounds.y + bounds.height - 50
        ) {
          isResetWindow = true
        }
      } else {
        isResetWindow = true

        for (let i = 0; i < displays.length; i++) {
          const { bounds } = displays[i]
          if (
            x > bounds.x &&
            x < bounds.x + bounds.width &&
            y > bounds.y &&
            y < bounds.y + bounds.height
          ) {
            isResetWindow = false
            break
          }
        }
      }

      if (!isResetWindow) {
        option.x = x
        option.y = y
      }
    }
    const lyricWin = new BrowserWindow(option)
    this.lyricWin = lyricWin
    this.handleOSDWindowEvents()

    try {
      await lyricWin.loadURL(Constants.APP_OSD_URL)
      if (
        this.lyricWin === lyricWin &&
        !lyricWin.isDestroyed() &&
        ((store.get('osdWin.show') as boolean) || false)
      ) {
        lyricWin.showInactive()
      }
    } catch (error) {
      log.error('[OSD] Failed to load desktop lyric window:', error)
      if (this.lyricWin === lyricWin) this.lyricWin = null
      if (!lyricWin.isDestroyed()) lyricWin.destroy()
    }
  }

  toggleMouseIgnore() {
    const isLock = (store.get('osdWin.isLock') as boolean) || false
    this.lyricWin?.setIgnoreMouseEvents(isLock, { forward: !Constants.IS_LINUX })
    this.lyricWin?.setVisibleOnAllWorkspaces(isLock)
  }

  // dragOsdWindow(data: { dx: number; dy: number; startHeight: number; startWidth: number }) {
  //   const bds = this.lyricWin?.getBounds()

  //   const displays = screen.getAllDisplays()
  //   let x = bds.x + data.dx
  //   let y = bds.y + data.dy
  //   const height = data.startHeight
  //   const width = data.startWidth
  //   let isInside = false

  //   for (let i = 0; i < displays.length; i++) {
  //     const { bounds } = displays[i]
  //     if (
  //       x > bounds.x &&
  //       x + width < bounds.x + bounds.width &&
  //       y > bounds.y &&
  //       y + height < bounds.y + bounds.height
  //     ) {
  //       isInside = true
  //       break
  //     }
  //   }

  //   if (!isInside) {
  //     x = bds.x
  //     y = bds.y
  //   }

  //   this.lyricWin?.setBounds({ x, y, height, width })
  // }
  dragOsdWindow(data: { dx: number; dy: number; startHeight: number; startWidth: number }) {
    const bds = this.lyricWin?.getBounds()
    if (!bds) return

    let x = bds.x + data.dx
    let y = bds.y + data.dy

    const height = data.startHeight
    const width = data.startWidth

    // ======== newADD start======
    // 允许桌面歌词窗口向上越过屏幕顶部。
    // 但为了防止窗口完全拖丢，至少保留一小部分可见区域。
    const minVisibleWidth = 80
    const minVisibleHeight = 20

    const displays = screen.getAllDisplays()
    let matchedDisplay = screen.getDisplayNearestPoint({
      x: x + width / 2,
      y: y + height / 2
    })

    if (!matchedDisplay && displays.length > 0) {
      matchedDisplay = displays[0]
    }

    const { bounds } = matchedDisplay

    // 左右方向：允许稍微越界，但至少保留 minVisibleWidth 可见。
    const minX = bounds.x - width + minVisibleWidth
    const maxX = bounds.x + bounds.width - minVisibleWidth

    // 上下方向：
    // 上方允许越界到只剩 minVisibleHeight；
    // 下方也允许稍微越界，但至少保留 minVisibleHeight。
    const minY = bounds.y - height + minVisibleHeight
    const maxY = bounds.y + bounds.height - minVisibleHeight

    x = Math.max(minX, Math.min(x, maxX))
    y = Math.max(minY, Math.min(y, maxY))
    // =========== newADD end ========

    this.lyricWin?.setBounds({ x, y, height, width })
  }

  // ======== newADD start======
  dragOsdWindowAbsolute(data: { x: number; y: number; width: number; height: number }) {
    if (!this.lyricWin) return

    const displays = screen.getAllDisplays()
    const nearestDisplay = screen.getDisplayNearestPoint({
      x: data.x + data.width / 2,
      y: data.y + data.height / 2
    })
    const bounds = nearestDisplay?.bounds || displays[0]?.bounds

    if (!bounds) {
      this.lyricWin.setBounds(data)
      return
    }

    // 允许窗口向上越过菜单栏/屏幕顶部。
    // 但至少保留一部分窗口在屏幕内，避免完全拖丢。
    const minVisibleWidth = 80
    const minVisibleHeight = 12

    const minX = bounds.x - data.width + minVisibleWidth
    const maxX = bounds.x + bounds.width - minVisibleWidth

    const minY = bounds.y - data.height + minVisibleHeight
    const maxY = bounds.y + bounds.height - minVisibleHeight

    const nextX = Math.max(minX, Math.min(data.x, maxX))
    const nextY = Math.max(minY, Math.min(data.y, maxY))

    this.lyricWin.setBounds({
      x: Math.round(nextX),
      y: Math.round(nextY),
      width: Math.round(data.width),
      height: Math.round(data.height)
    })
  }
  // =========== newADD end ========

  toggleOSDWindow() {
    const osdLyric = (store.get('osdWin.show') as boolean) || false
    const showMode = (store.get('osdWin.type') as string) || 'small'
    if (osdLyric) {
      this.showOSDWindow(showMode)
    } else {
      this.hideOSDWindow()
    }
  }

  updateOsdHeight(height: number) {
    if (!this.lyricWin || this.lyricWin.isDestroyed()) return
    const bounds = this.lyricWin.getBounds()
    const minimumHeight = this.osdMode === 'small' ? 30 : 400
    const nextHeight = Math.max(minimumHeight, Math.round(height))
    this.lyricWin.setBounds({ ...bounds, height: nextHeight })
  }
  // updateOsdHeight(height: number) {
  //   const bounds = this.lyricWin?.getBounds()
  //   if (!bounds) return

  //   // ======== newADD start======
  //   // 桌面歌词高度保护：
  //   // Electron 的 minHeight 主要限制用户手动拖拽；
  //   // 如果代码里 setBounds({ height })，仍然可能绕过 minHeight，
  //   // 所以这里对传入高度再做一次手动限制。
  //   const isSmall = this.osdMode === 'small'
  //   const minHeight = isSmall ? 100 : 260
  //   const maxHeight = isSmall ? 360 : 1200
  //   const nextHeight = Math.max(minHeight, Math.min(height, maxHeight))
  //   // =========== newADD end ========

  //   this.lyricWin?.setBounds({
  //     x: bounds.x,
  //     y: bounds.y,
  //     width: bounds.width,
  //     height: nextHeight
  //   })
  // }

  updateOSDPlayingState(playing: boolean) {
    this.lyricWin?.webContents.send('update-osd-playing-status', playing)
  }

  switchOSDWindow(showMode: string) {
    this.hideOSDWindow()
    this.showOSDWindow(showMode)
  }

  checkOsdMouseLeave(inter = 16) {
    if (this.checkInterval) {
      clearInterval(this.checkInterval)
      this.checkInterval = null
    }

    const pollInterval = Constants.IS_WINDOWS ? 32 : Math.max(16, inter)

    const updateMouseInWindowState = () => {
      const lyricWin = this.lyricWin
      if (!lyricWin || lyricWin.isDestroyed()) {
        if (this.checkInterval) clearInterval(this.checkInterval)
        this.checkInterval = null
        this.isInWindow = false
        return
      }

      const mousePos = screen.getCursorScreenPoint()
      const moved =
        mousePos.x !== this.lastKnownMousePosition.x || mousePos.y !== this.lastKnownMousePosition.y
      this.lastKnownMousePosition = { x: mousePos.x, y: mousePos.y }

      const bounds = lyricWin.getBounds()
      const isInWindow =
        mousePos.x >= bounds.x - 10 &&
        mousePos.x <= bounds.x + bounds.width + 10 &&
        mousePos.y >= bounds.y - 10 &&
        mousePos.y <= bounds.y + bounds.height + 10

      if (isInWindow !== this.isInWindow) {
        this.isInWindow = isInWindow
        lyricWin.webContents.send('mouseInWindow', isInWindow)
        return
      }

      // Windows 锁定后窗口会处于鼠标穿透状态，DOM mousemove 不一定持续触发。
      // 鼠标仍在歌词窗口内移动时，重复发送 true 作为“活动”信号，
      // 让 preload 可以继续重置静止隐藏计时器。
      if (Constants.IS_WINDOWS && isInWindow && moved) {
        lyricWin.webContents.send('mouseInWindow', true)
      }
    }

    // Windows 的 setIgnoreMouseEvents(true, { forward: true }) 不保证 DOM mouseleave
    // 在所有穿透场景都可靠触发，因此由主进程持续根据屏幕坐标判断是否离开窗口。
    updateMouseInWindowState()
    this.checkInterval = setInterval(updateMouseInWindowState, pollInterval)
  }

  updateLyricInfo(data: any) {
    this.lyricWin?.webContents.send('updateLyricInfo', data)
  }

  handleOSDWindowEvents() {
    const lyricWin = this.lyricWin
    if (!lyricWin) return
    lyricWin.once('ready-to-show', () => {
      lyricWin.showInactive()
    })
    lyricWin.webContents.on('did-finish-load', () => {
      this.initMessageChannel()
      lyricWin.webContents.send('set-isLock', Boolean(store.get('osdWin.isLock')))
      this.checkOsdMouseLeave()
      setTimeout(() => {
        // 鼠标穿透与 focusable 状态统一由 osdPartialMousePassthrough.ts 管理。
        // this.lyricWin.setAlwaysOnTop(true)
        // ======== newADD start======
        // 提高桌面歌词窗口层级。
        // screen-saver 是 macOS 上较高的窗口层级，通常用于悬浮窗、录屏遮罩、跨全屏窗口等场景。
        if (this.lyricWin === lyricWin && !lyricWin.isDestroyed()) {
          lyricWin.setAlwaysOnTop(true, 'screen-saver')
        }
        // =========== newADD end ========
      }, 100)
    })
    this.lyricWin.on('will-resize', () => {
      this.checkOsdMouseLeave(1000)
    })
    this.lyricWin.on('resize', () => {
      this.checkOsdMouseLeave(1000)

      const data = this.lyricWin.getBounds()
      store.set(this.osdMode === 'small' ? 'osdWin.width' : 'osdWin.width2', data.width)
      store.set(this.osdMode === 'small' ? 'osdWin.height' : 'osdWin.height2', data.height)
    })

    let moveTimeout
    this.lyricWin.on('move', () => {
      if (moveTimeout) {
        clearTimeout(moveTimeout)
      }
      moveTimeout = setTimeout(() => {
        if (!this.lyricWin) return
        const data = this.lyricWin.getBounds()
        store.set(this.osdMode === 'small' ? 'osdWin.x' : 'osdWin.x2', data.x)
        store.set(this.osdMode === 'small' ? 'osdWin.y' : 'osdWin.y2', data.y)
      }, 500)
    })
  }

  hideOSDWindow() {
    if (this.checkInterval) {
      clearInterval(this.checkInterval)
      this.checkInterval = null
    }
    this.isInWindow = false

    if (this.lyricWin) {
      this.lyricWin.close()
      this.lyricWin = null
    }
  }

  showOSDWindow(type = 'small') {
    const osdLyric = (store.get('osdWin.show') as boolean) || false
    if (this.lyricWin?.isDestroyed()) this.lyricWin = null
    if (!this.lyricWin && osdLyric) {
      void this.createOSDWindow(type)
    }
  }

  initMessageChannel() {
    if (!this.lyricWin || !this.win) return
    const { port1, port2 } = new MessageChannelMain()
    this.win?.webContents.postMessage('port-connect', null, [port1])
    this.lyricWin?.webContents.postMessage('port-connect', null, [port2])
  }

  initOSDWindow() {
    const osd = store.get('osdWin.show') || false
    const showMode = (store.get('osdWin.type') as string) || 'small'
    if (osd) {
      this.showOSDWindow(showMode)
    }
  }

  handleProtocol() {
    protocol.handle('atom', async (request) => {
      const { host, pathname, searchParams } = new URL(request.url)

      if (host === 'get-default-pic') {
        const pic = fs.readFileSync(defaultImagePath)
        return new Response(new Uint8Array(pic))
      } else if (host === 'get-image') {
        const remoteUrl = decodeURIComponent(pathname.slice(1))
        return serveCoverImage(remoteUrl, getPicFromApi, request.signal)
      } else if (host === 'get-pic-path') {
        const filePath = pathname.slice(1)
        const track = { matched: false, filePath, album: { picUrl: 'atom://get-default-pic' } }

        return serveLocalCover(() => getPic(track))
      } else if (host === 'get-color') {
        const urlString = decodeURIComponent(pathname.slice(1))
        const [url, savePic] = urlString.split('/save-pic=')
        const { pic, format } = await getPicFromApi(url)
        const { color, color2 } = await getPicColor(pic)
        const jsonString = savePic
          ? {
              pic,
              format,
              color,
              color2,
              lyrics: {
                lrc: { lyric: [] },
                tlyric: { lyric: [] },
                romalrc: { lyric: [] },
                yrc: { lyric: [] },
                ytlrc: { lyric: [] },
                yromalrc: { lyric: [] }
              }
            }
          : { color, color2 }
        return new Response(JSON.stringify(jsonString), {
          headers: { 'content-type': 'application/json' }
        })
      } else if (host === 'local-asset') {
        const type = searchParams.get('type')
        let ids: string
        let res: Record<string, any>

        switch (type) {
          case 'pic':
            const requestedSize = Number(searchParams.get('size'))
            const size =
              Number.isFinite(requestedSize) && requestedSize > 0
                ? Math.min(1024, Math.floor(requestedSize))
                : 512
            ids = searchParams.get('id')
            res = cache.get(CacheAPIs.Track, { ids })

            return serveLocalCover(
              async () => {
                const cachedTrack = res?.songs?.[0]
                if (!cachedTrack) return null
                // Do not mutate the cache or require an online album URL for local files.
                const track = {
                  ...cachedTrack,
                  album: cachedTrack.album ? { ...cachedTrack.album } : undefined,
                  al: cachedTrack.al ? { ...cachedTrack.al } : undefined
                }
                const album = track.album || track.al
                if (album?.picUrl && track.matched) {
                  try {
                    const url = new URL(album.picUrl)
                    url.searchParams.set('param', `${size}y${size}`)
                    album.picUrl = url.toString()
                  } catch {
                    album.picUrl = ''
                  }
                }
                return getPic(track)
              },
              (result) => {
                let { pic, format } = result
                const image = nativeImage.createFromBuffer(pic)
                if (!image.isEmpty()) {
                  const { width, height } = image.getSize()
                  const side = Math.min(width, height)
                  const square = image.crop({
                    x: Math.floor((width - side) / 2),
                    y: Math.floor((height - side) / 2),
                    width: side,
                    height: side
                  })
                  const scaled = square.resize({ width: size, height: size, quality: 'good' })
                  if (format.includes('jpeg') || format.includes('jpg')) {
                    pic = scaled.toJPEG(85)
                    format = 'image/jpeg'
                  } else {
                    pic = scaled.toPNG()
                    format = 'image/png'
                  }
                }

                return { pic, format }
              }
            )

          case 'stream':
            const mime = require('mime-types')
            const filePath = decodeURIComponent(searchParams.get('path'))
            if (!fs.existsSync(filePath)) {
              return new Response('Not Found', { status: 404 })
            }
            const fileStat = fs.statSync(filePath)
            const range = request.headers.get('range')
            let start = 0
            let end = fileStat.size - 1
            if (range) {
              const match = range.match(/bytes=(\d*)-(\d*)/)
              if (match) {
                start = match[1] ? parseInt(match[1], 10) : start
                end = match[2] ? parseInt(match[2], 10) : end
              }
            }
            const chunkSize = end - start + 1
            const stream = fs.createReadStream(filePath, { start, end })

            request.signal?.addEventListener('abort', () => {
              stream.destroy()
            })

            const mimeType = mime.lookup(filePath) || 'application/octet-stream'
            const headers = {
              'content-type': mimeType,
              'accept-ranges': 'bytes'
            }

            if (range) {
              headers['content-length'] = String(chunkSize)
              headers['content-range'] = `bytes ${start}-${end}/${fileStat.size}`
            } else {
              headers['content-length'] = String(fileStat.size)
            }

            // @ts-ignore
            return new Response(stream, {
              status: range ? 206 : 200,
              headers
            })
          case 'track':
            ids = searchParams.get('id')
            // A media-duration mismatch can disqualify one provider for this retry.
            // Accept only a provider name, never a URL or arbitrary request input.
            const quality = searchParams.get('quality')
            const preference = quality === 'auto' ? quality : audioLevel(quality)
            const ceiling = audioLevel(searchParams.get('ceiling'))
            const rejectedSourceParam = searchParams.get('rejectSource') || ''
            const rejectedSource = /^[a-z][a-z0-9_-]{0,20}$/.test(rejectedSourceParam)
              ? rejectedSourceParam
              : ''
            try {
              res = cache.get(CacheAPIs.Track, { ids })
              if (res) {
                let track = res.songs[0]
                if (
                  track.type !== 'local' &&
                  track.cache &&
                  (searchParams.has('fresh') ||
                    rejectedSource === 'cache' ||
                    rejectedSource === track.source)
                ) {
                  track = { ...track, cache: false, url: '' }
                }
                if (track.type !== 'local' && track.cache) {
                  const mismatch = await cachedAudioMismatch(track)
                  if (mismatch) {
                    beginAudioDiagnostic({
                      kind: 'source',
                      trackId: String(track.id),
                      source: 'cache',
                      phase: 'identity-rejected',
                      error: mismatch
                    })
                    // Keep the user's file; never replay mismatched bytes under this song ID.
                    track = { ...track, cache: false, url: '' }
                  }
                }
                const hasCover = Boolean(getUsableTrackCoverUrl(track))
                // Cached privileges can belong to another account. Consult the current
                // account when Auto reloads the online source of a previously cached song.
                const refreshPrivilege = preference === 'auto' && !track.cache
                if (track?.type !== 'local' && (!hasCover || refreshPrivilege)) {
                  if (refreshPrivilege) track.privilege = undefined
                  const detail = await getTrackDetail(ids, request.signal).catch(() => null)
                  const hydrated = detail?.songs?.[0]
                  if (hydrated) {
                    const coverUrl = getUsableTrackCoverUrl(hydrated)
                    track = {
                      ...hydrated,
                      ...track,
                      privilege: hydrated.privilege ?? detail.privileges?.[0] ?? track.privilege,
                      al: coverUrl
                        ? { ...hydrated.al, ...track.al, picUrl: coverUrl }
                        : track.al || hydrated.al,
                      album: coverUrl
                        ? { ...hydrated.album, ...track.album, picUrl: coverUrl }
                        : track.album || hydrated.album,
                      picUrl: coverUrl || track.picUrl || hydrated.picUrl,
                      ar: Array.isArray(track?.ar) && track.ar.length ? track.ar : hydrated.ar,
                      artists:
                        Array.isArray(track?.artists) && track.artists.length
                          ? track.artists
                          : hydrated.artists,
                      dt: track?.dt || hydrated.dt,
                      duration: track?.duration || hydrated.duration
                    }
                  }
                }

                if (track.type !== 'local' && !track.cache) {
                  const { url, br, gain, peak, source, audioQuality } = await getAudioSource(
                    track,
                    rejectedSource,
                    request.signal,
                    preference,
                    ceiling
                  )
                  track.url = url
                  track.source = source
                  track.gain = gain
                  track.peak = peak
                  track.br = br
                  track.audioQuality = audioQuality
                }
                return new Response(JSON.stringify(track), {
                  headers: { 'content-type': 'application/json' }
                })
              }

              res = await getTrackDetail(ids, request.signal)
              if (!res || !res.songs?.length) {
                log.warn('[Player] 歌曲信息不存在', ids)
                return new Response(JSON.stringify({ code: 404, message: 'Track not found' }), {
                  status: 404,
                  headers: { 'content-type': 'application/json' }
                })
              }

              const track = res.songs[0]
              track.privilege ??= res.privileges?.[0]
              const { url, br, gain, peak, source, audioQuality } = await getAudioSource(
                track,
                rejectedSource,
                request.signal,
                preference,
                ceiling
              )
              track.url = url
              track.source = source
              track.gain = gain
              track.peak = peak
              track.br = br
              track.audioQuality = audioQuality

              return new Response(JSON.stringify(track), {
                headers: { 'content-type': 'application/json' }
              })
            } catch (error) {
              const message = `Track lookup failed (${audioFailureCode(error)})`
              log.error(`[Player] 获取歌曲信息失败: ${ids}`, { code: audioFailureCode(error) })
              return new Response(JSON.stringify({ code: 503, retryable: true, message }), {
                status: 503,
                headers: { 'content-type': 'application/json' }
              })
            }
          case 'json':
            const jsonFile = searchParams.get('path')
            if (!fs.existsSync(jsonFile)) {
              return new Response('Not Found', { status: 404 })
            }
            try {
              const content = await fs.promises.readFile(jsonFile, 'utf-8')
              const json = JSON.parse(content)
              return new Response(JSON.stringify(json), {
                headers: { 'Content-Type': 'application/json' }
              })
            } catch (err) {
              return new Response(JSON.stringify({ error: err.message }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' }
              })
            }
          case 'lyric':
            ids = searchParams.get('id')
            res = cache.get(CacheAPIs.Track, { ids })
            let lyrics: lyricLine[] = []

            if (res?.songs?.length > 0) {
              const track = res.songs[0]
              lyrics = await getLyric(track)
            } else {
              lyrics = await getLyricFromApi(Number(ids))
            }

            return new Response(JSON.stringify(lyrics), {
              headers: { 'content-type': 'application/json' }
            })
        }
      } else if (host === 'local-resource') {
        const mime = require('mime-types')
        let filePath = decodeURIComponent(pathname.slice(1))
        if (process.platform === 'win32' && filePath.match(/^\/[A-Za-z]:/)) {
          filePath = filePath.slice(1)
        }
        if (!fs.existsSync(filePath)) {
          return new Response('Not Found', { status: 404 })
        }
        const fileStat = fs.statSync(filePath)
        const mimeType = mime.lookup(filePath) || 'application/octet-stream'

        const range = request.headers.get('range')
        if (range) {
          const match = range.match(/bytes=(\d*)-(\d*)/)
          let start = 0
          let end = fileStat.size - 1
          if (match) {
            start = match[1] ? parseInt(match[1], 10) : start
            end = match[2] ? parseInt(match[2], 10) : end
          }
          const chunkSize = end - start + 1
          const stream = fs.createReadStream(filePath, { start, end })
          // @ts-ignore
          return new Response(stream, {
            status: 206,
            headers: {
              'content-type': mimeType,
              'content-length': chunkSize.toString(),
              'accept-ranges': 'bytes',
              'content-range': `bytes ${start}-${end}/${fileStat.size}`
            }
          })
        }

        const fileBuffer = fs.readFileSync(filePath)
        return new Response(new Uint8Array(fileBuffer), {
          headers: { 'Content-Type': mimeType }
        })
      } else if (host === 'get-online-music') {
        return serveAudioProxy(request, proxyFetch)
      }
    })
  }

  handleAppEvents() {
    app.whenReady().then(async () => {
      // protocol.handle() accesses the Electron default session and must run after app readiness.
      this.handleProtocol()

      this.createMainWindow().then(() => {
        // @ts-ignore
        this.fastifyApp.win = this.win
      })

      // window events
      this.handleWindowEvents()
      this.handleAmuseServer()

      initAutoUpdater(this.win)
      this.tray = createTray(this.win)
      if (Constants.IS_LINUX) {
        const createMpris = (await import('./mpris')).createMpris
        this.mpris = await createMpris(this.win)
      }

      if (store.get('settings.enableGlobalShortcut') || false) {
        registerGlobalShortcuts(this.win)
      }

      const lrc = {
        toggleOSDWindow: () => this.toggleOSDWindow(),
        toggleMouseIgnore: () => this.toggleMouseIgnore(),
        updateLyricInfo: (data: any) => this.updateLyricInfo(data),
        switchOSDWindow: (showMode: string) => this.switchOSDWindow(showMode),
        updateOSDPlayingState: (state: boolean) => this.updateOSDPlayingState(state),
        updateOsdHeight: (height: number) => this.updateOsdHeight(height),
        dragOsdWindow: (data: any) => this.dragOsdWindow(data),
        // ======== newADD start======
        dragOsdWindowAbsolute: (data: any) => this.dragOsdWindowAbsolute(data),
        // =========== newADD end ========
        windowMouseleave: () => this.checkOsdMouseLeave()
      }
      IPCs.initialize(this.win, this.tray, this.mpris, lrc)
      this.initOSDWindow()

      createMenu(this.win)
      if (Constants.IS_MAC) {
        const createDockMenu = (await import('./dock')).createDockMenu
        createDockMenu(this.win)

        const createTouchBar = (await import('./touchBar')).createTouchBar
        createTouchBar(this.win)
      }
    })

    app.on('activate', async () => {
      if (this.win === null) {
        await this.createMainWindow()
      } else {
        this.win.show()
      }
      if (Constants.IS_WINDOWS) {
        const createThumBar = (await import('./thumBar')).createThumBar
        createThumBar(this.win)
      }
    })

    app.on('window-all-closed', () => {
      if (!Constants.IS_MAC) {
        recordExitIntent('window-all-closed')
        app.quit()
      }
    })

    app.on('before-quit', () => {
      persistMainWindowGeometry(this.win)
      log.warn('[ExitDiagnostics] before-quit', { lastExitIntent })
      this.willQuitApp = true
    })

    app.on('quit', (_event, exitCode) => {
      log.warn('[ExitDiagnostics] app quit', { exitCode, lastExitIntent })
      globalShortcut.unregisterAll()
      if (this.checkInterval) clearInterval(this.checkInterval)
      void this.fastifyApp?.close()
      void this.amuseFastifyApp?.close()
    })

    powerMonitor.on('resume', () => {
      setTimeout(() => this.initMessageChannel(), 1000)
      this.win.webContents.send('resume')
    })

    if (!Constants.IS_MAC) {
      app.on('second-instance', () => {
        if (this.win) {
          this.win.show()
          if (this.win.isMinimized()) {
            this.win.restore()
          }
          this.win.focus()
        }
      })
    }
  }

  handleWindowEvents() {
    this.win.webContents.on('render-process-gone', (_event, details) => {
      log.error('[ExitDiagnostics] main renderer gone', details)
    })
    this.win.on('unresponsive', () => {
      log.warn('[ExitDiagnostics] main window unresponsive')
    })
    this.win.once('ready-to-show', async () => {
      this.win.show()
      // Restore the maximized state without overwriting the normal bounds.
      if (store.get('window.maximized') && !this.win.isMaximized()) {
        this.win.maximize()
      }
      this.win.focus()
      if (Constants.IS_WINDOWS) {
        const createThumBar = (await import('./thumBar')).createThumBar
        createThumBar(this.win)
      }
    })

    this.win.on('close', (e) => {
      persistMainWindowGeometry(this.win)
      log.warn('[ExitDiagnostics] main window close', { platform: process.platform })
      if (Constants.IS_MAC) {
        if (this.willQuitApp) {
          this.win = null
          app.quit()
        } else {
          e.preventDefault()
          this.win.hide()
        }
      } else if (!this.willQuitApp) {
        // The close-to-tray preference applies to the window's close button.
        // Explicit quit (including the dev server shutting down) must release
        // the single-instance lock instead of leaving a detached process.
        closeOnLinux(e, this.win)
      }
    })

    this.win.on('maximize', () => {
      this.win.webContents.send('isMaximized', true)
    })

    this.win.on('unmaximize', () => {
      this.win.webContents.send('isMaximized', false)
    })

    /*
     * Linux 连续拖拽缩放时 resize 事件会以很高频率触发。
     * electron-store 的 set() 最终会落盘；每个 resize 都同步持久化会阻塞主进程，
     * Chromium 合成器就可能出现窗口尺寸已经变化、部分 renderer 还没完成绘制的现象。
     *
     * 窗口几何信息不需要逐帧保存，只在交互停止后持久化最终 bounds。
     */
    let resizeTimeout: ReturnType<typeof setTimeout> | null = null
    const persistWindowBounds = () => {
      persistMainWindowGeometry(this.win)
    }

    this.win.on('resize', () => {
      if (resizeTimeout) clearTimeout(resizeTimeout)
      resizeTimeout = setTimeout(
        () => {
          resizeTimeout = null
          persistWindowBounds()
        },
        Constants.IS_LINUX ? 280 : 180
      )
    })

    let moveTimeout: ReturnType<typeof setTimeout> | null = null
    this.win.on('move', () => {
      if (moveTimeout) {
        clearTimeout(moveTimeout)
      }
      moveTimeout = setTimeout(
        () => {
          moveTimeout = null
          persistWindowBounds()
        },
        Constants.IS_LINUX ? 320 : 500
      )
    })

    // Debounced resize/move writes are not guaranteed to fire before quit.
    // Save synchronously for hide, normal/maximized transitions and closing.
    // getNormalBounds() prevents a maximized window from replacing its normal
    // launch dimensions with the full-screen work area.
    this.win.on('hide', persistWindowBounds)
    this.win.on('maximize', persistWindowBounds)
    this.win.on('unmaximize', persistWindowBounds)
    this.win.on('closed', () => {
      if (resizeTimeout) clearTimeout(resizeTimeout)
      if (moveTimeout) clearTimeout(moveTimeout)
    })
  }

  handleAmuseServer() {
    const storeCallback = (x: (typeof store)['store']) => {
      if (x.settings.enableAmuseServer) {
        if (this.amuseFastifyApp) return
        this.createAmuseFastifyAppPromise.then(async () => {
          try {
            this.amuseFastifyApp = await startAmuseFastifyInstance(this.win)
            this.win.webContents.send('updateAmuseServerStatus', true, null)
          } catch (e) {
            console.error('Failed to start Amuse Fastify App:', e)
            this.amuseFastifyApp = null
            this.win.webContents.send('updateAmuseServerStatus', false, `${e}`)
          }
        })
      } else {
        this.createAmuseFastifyAppPromise
          .then(() => {
            this.amuseFastifyApp?.close()
            this.amuseFastifyApp = null
          })
          .then(() => this.win.webContents.send('updateAmuseServerStatus', false, null))
      }
    }
    store.onDidAnyChange(storeCallback)
    storeCallback(store.store)
  }
}

const MAIN_PROCESS_INITIALIZED_KEY = '__VUTRON_MAIN_INITIALIZED__'

if (!global[MAIN_PROCESS_INITIALIZED_KEY]) {
  global[MAIN_PROCESS_INITIALIZED_KEY] = true

  const bgProcess = new BackGround()
  bgProcess.init()
}
