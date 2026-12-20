import { resolveRuntimeProxyUrl } from '../shared/proxySettings'
import { app, ipcMain, IpcMainEvent, BrowserWindow } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { YPMTray } from './tray'
import { MprisImpl } from './mpris'
import { checkUpdate, downloadUpdate, showManualUpdateDialog } from './checkUpdate'
import Constants from './utils/Constants'
import store, { persistMainWindowGeometry } from './store'
import fs from 'fs'
import path from 'path'
import { db, Tables } from './db'
import { CacheAPIs } from './utils/CacheApis'
import { randomUUID } from 'node:crypto'
import { cachedAudioQuality } from './utils/cachedAudioIdentity'
import { cacheByteLimit, isManagedCacheTrack } from './utils/managedAudioCache'
import { deleteExcessCache, createWorker, getTrackDetail, getAudioSource } from './utils'
import cache from './cache'
import { registerGlobalShortcuts } from './globalShortcut'
import { createMenu } from './menu'
import log from './log'
import navidrome from './streaming/navidrome'
import emby from './streaming/emby'
import jellyfin from './streaming/jellyfin'
import { Worker } from 'worker_threads'
import { IdleTaskWorker } from './utils/idleTaskWorker'
import { Track, Album, Artist, scanTrack, serviceName } from '@/types/music'
import _ from 'lodash'
import { requestUserAuth, scrobbleTrack, updateNowPlaying } from './utils/lastfm'

let blockerId: number | null = null
let coverWorker: Worker | null = null
let cacheWorker: IdleTaskWorker | null = null
let quittingForCoverWorker = false

const ensureCoverWorker = () => {
  if (coverWorker) return coverWorker
  const worker = createWorker('writeCover')
  coverWorker = worker
  worker.on('message', (msg) => {
    if (msg.status === 'done' && quittingForCoverWorker) app.exit(0)
  })
  worker.on('exit', () => {
    if (coverWorker === worker) coverWorker = null
  })
  return worker
}

const cacheDirectory = () =>
  (store.get('settings.autoCacheTrack.path') as string) ||
  path.join(app.getPath('userData'), 'audioCache')
const cacheEntry = (id: number) =>
  Number.isSafeInteger(id) ? cache.get(CacheAPIs.Track, { ids: String(id) })?.songs?.[0] : undefined
const cacheJobs = new Map<number, { taskId: string; finish: (ok: boolean) => void }>()
const cacheInfo = () => {
  const tracks = cache.get(CacheAPIs.LocalMusic, { sql: "type = 'online'" }).songs
  return {
    length: tracks.length,
    size: tracks.reduce((n: number, item: Track) => n + Number(item.size || 0), 0)
  }
}
const notifyCache = (win: BrowserWindow) => {
  if (!win.isDestroyed()) win.webContents.send('receiveCacheInfo', cacheInfo())
}

const getCacheWorker = (win: BrowserWindow) => {
  if (!cacheWorker) {
    cacheWorker = new IdleTaskWorker({
      create: () => createWorker('cacheTrack'),
      onError: () => {
        for (const job of cacheJobs.values()) job.finish(false)
        log.warn('[Cache Worker] 缓存线程已停止')
      },
      onMessage: async (msg) => {
        if (!['task-done', 'task-error'].includes(msg.type)) return
        const id = msg.data.id ?? msg.data.trackId
        const job = cacheJobs.get(id)
        const latest = job && job.taskId === msg.taskId
        const directory = cacheDirectory()
        const previous = cacheEntry(id)
        const limit = cacheByteLimit(store.get('settings.autoCacheTrack.sizeLimit'))
        if (
          msg.type === 'task-error' ||
          !latest ||
          previous?.type === 'local' ||
          msg.data.size > limit ||
          !isManagedCacheTrack(msg.data, directory)
        ) {
          if (latest) job.finish(false)
          if (msg.type === 'task-done' && isManagedCacheTrack(msg.data, directory))
            await fs.promises.rm(msg.data.url, { force: true }).catch(() => {})
          return
        }
        try {
          await cache.set(CacheAPIs.LocalMusic, { newTracks: [msg.data] })
          if (previous?.url !== msg.data.url && isManagedCacheTrack(previous, directory))
            await fs.promises.rm(previous.url, { force: true }).catch(() => {})
          await deleteExcessCache()
          job.finish(cacheEntry(id)?.url === msg.data.url)
          notifyCache(win)
        } catch {
          if (cacheEntry(id)?.url !== msg.data.url) {
            await fs.promises.rm(msg.data.url, { force: true }).catch(() => {})
          }
          job.finish(false)
        }
      }
    })
  }
  return cacheWorker
}

// Reserve before lookup. Replacing a song or clearing the cache supersedes all older work.
const queueCache = (
  win: BrowserWindow,
  id: number,
  playback?: { url: string; source?: string; audioQuality?: Track['audioQuality'] },
  ceiling?: unknown
) => {
  if (!Number.isSafeInteger(id) || id <= 0 || cacheEntry(id)?.type === 'local')
    return Promise.resolve(false)
  cacheJobs.get(id)?.finish(false)
  const taskId = randomUUID()
  return new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timeout)
      if (cacheJobs.get(id)?.taskId === taskId) cacheJobs.delete(id)
      resolve(ok)
    }
    const timeout = setTimeout(() => finish(false), 180_000)
    cacheJobs.set(id, { taskId, finish })
    const start = async () => {
      const res = await getTrackDetail(String(id))
      const track = res?.songs?.[0]
      if (!track || track.id !== id || cacheJobs.get(id)?.taskId !== taskId) return finish(false)
      track.privilege ??= res.privileges?.[0]
      const info = playback ?? (await getAudioSource(track, '', undefined, undefined, ceiling))
      if (
        !info.url ||
        cacheJobs.get(id)?.taskId !== taskId ||
        (playback && !store.get('settings.autoCacheTrack.enable'))
      )
        return finish(false)
      track.source =
        typeof info.source === 'string' && /^[a-z][a-z0-9_-]{0,30}$/i.test(info.source)
          ? info.source
          : 'unknown'
      track.audioQuality = cachedAudioQuality(info.audioQuality, {})
      const audioCachePath = cacheDirectory()
      await fs.promises.mkdir(audioCachePath, { recursive: true })
      if (cacheJobs.get(id)?.taskId === taskId)
        getCacheWorker(win).postMessage({
          type: 'task',
          taskId,
          track,
          url: info.url,
          audioCachePath
        })
    }
    void start().catch(() => finish(false))
  })
}

/*
 * IPC Communications
 * */
export default class IPCs {
  static initialize(
    win: BrowserWindow,
    tray: YPMTray,
    mpris: MprisImpl,
    lrc: Record<string, Function>
  ): void {
    initWindowIpcMain(win)
    initOSDWindowIpcMain(win, lrc)
    initTrayIpcMain(win, tray)
    initTaskbarIpcMain()
    initMprisIpcMain(win, mpris)
    initOtherIpcMain(win)
    initStreaming()

    app.on('before-quit', (event) => {
      cacheWorker?.dispose()
      if (quittingForCoverWorker || !coverWorker) return
      quittingForCoverWorker = true
      event.preventDefault()
      win.hide()

      const forceExitTimer = setTimeout(() => app.exit(0), 3000)
      forceExitTimer.unref?.()
      try {
        coverWorker?.postMessage({ type: 'finished' })
      } catch (error) {
        log.warn('通知封面写入线程退出失败:', error)
        app.exit(0)
      }
    })
  }
}

async function exitAsk(event: IpcMainEvent, win: BrowserWindow) {
  const { dialog } = await import('electron')
  event.preventDefault()
  dialog
    .showMessageBox({
      type: 'info',
      title: 'Infomation',
      cancelId: 2,
      defaultId: 0,
      message: '确定要关闭吗？',
      buttons: ['最小化到托盘', '直接退出'],
      checkboxLabel: '记住我的选择'
    })
    .then((result) => {
      if (result.checkboxChecked && result.response !== 2) {
        win.webContents.send(
          'rememberCloseAppOption',
          result.response === 0 ? 'minimizeToTray' : 'exit'
        )
      }
      if (result.response === 0) {
        event.preventDefault()
        win.hide()
      } else if (result.response === 1) {
        setTimeout(() => {
          persistMainWindowGeometry(win)
          win = null
          app.exit()
        }, 100)
      }
    })
    .catch()
}

function initWindowIpcMain(win: BrowserWindow): void {
  // Persist only bounded, non-sensitive audio-health evidence to main.log.
  // The renderer sends events on state changes or exceptional scheduler delays,
  // never on every audio frame or ordinary progress tick.
  const audioLogLastAt = new Map<string, number>()
  const allowedAudioEvents = new Set([
    'waiting',
    'stalled',
    'media-error',
    'recovery',
    'main-thread-delay',
    'renderer-delay',
    'background-timer-delay',
    'background-playback-delay',
    'context-suspended'
  ])
  ipcMain.on('audio-health-event', (event: IpcMainEvent, payload: unknown) => {
    if (win.isDestroyed() || event.sender.id !== win.webContents.id) return
    if (!payload || typeof payload !== 'object') return
    const data = payload as Record<string, unknown>
    const kind = typeof data.kind === 'string' ? data.kind : ''
    if (!allowedAudioEvents.has(kind)) return

    const now = Date.now()
    if (now - (audioLogLastAt.get(kind) || 0) < 8_000) return
    audioLogLastAt.set(kind, now)
    const safeNumber = (value: unknown, limit = 1_000_000) => {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return 0
      return Math.min(limit, Math.max(0, numeric))
    }
    const contextState = String(data.contextState)
    const validContextStates = new Set(['running', 'suspended', 'closed'])
    log.warn('[AudioHealth]', {
      kind,
      // NetEase IDs commonly exceed one million; preserve the actual
      // numeric track ID while still bounding untrusted renderer IPC data.
      trackId: Math.floor(safeNumber(data.trackId, Number.MAX_SAFE_INTEGER)),
      source: ['online', 'local', 'stream'].includes(String(data.source)) ? data.source : 'unknown',
      progress: safeNumber(data.progress),
      bufferedAhead: safeNumber(data.bufferedAhead, 3600),
      readyState: safeNumber(data.readyState, 4),
      networkState: safeNumber(data.networkState, 3),
      contextState: validContextStates.has(contextState) ? contextState : 'unknown',
      rendererDelayMs: safeNumber(data.delayMs, 60_000),
      visible: data.visible === true
    })
  })

  let lastListenSyncLogAt = 0
  ipcMain.on('listen-sync-health', (event: IpcMainEvent, payload: unknown) => {
    if (win.isDestroyed() || event.sender.id !== win.webContents.id) return
    if (!payload || typeof payload !== 'object') return

    const now = Date.now()
    if (now - lastListenSyncLogAt < 5 * 60_000) return
    const data = payload as Record<string, unknown>
    const safeNumber = (value: unknown, max = 1_000_000) => {
      const number = Number(value)
      return Number.isFinite(number) ? Math.max(0, Math.min(max, number)) : 0
    }
    if (safeNumber(data.oldestAcceptedAgeMinutes) < 10) return

    lastListenSyncLogAt = now
    log.info('[ListenSync] 上报回执与日报核对诊断', {
      acceptedSeconds: safeNumber(data.acceptedSeconds),
      acceptedEntries: safeNumber(data.acceptedEntries, 2000),
      pendingSeconds: safeNumber(data.pendingSeconds),
      failedPendingEntries: safeNumber(data.failedPendingEntries, 2000),
      oldestAcceptedAgeMinutes: safeNumber(data.oldestAcceptedAgeMinutes, 1_000_000),
      monthReportAvailable: data.monthReportAvailable === true,
      monthReportState: ['ready', 'stale', 'invalid', 'unavailable'].includes(
        String(data.monthReportState)
      )
        ? data.monthReportState
        : null,
      monthReportLatestDate:
        typeof data.monthReportLatestDate === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(data.monthReportLatestDate)
          ? data.monthReportLatestDate
          : null,
      monthReportExpectedMonth:
        typeof data.monthReportExpectedMonth === 'string' &&
        /^\d{4}-\d{2}$/.test(data.monthReportExpectedMonth)
          ? data.monthReportExpectedMonth
          : null,
      todayDurationAvailable: data.todayDurationAvailable === true,
      monthReportSeconds:
        data.monthReportSeconds === null ? null : safeNumber(data.monthReportSeconds),
      monthBaselineSeconds:
        data.monthBaselineSeconds === null ? null : safeNumber(data.monthBaselineSeconds),
      monthReportRegressionSeconds: safeNumber(data.monthReportRegressionSeconds),
      // Date-level accounting only: never log receipt payloads, song IDs or credentials.
      dayAudits: (Array.isArray(data.dayAudits) ? data.dayAudits : [])
        .filter((row) => row && typeof row === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(row.dateKey))
        .slice(0, 14)
        .map((row) => ({
          date: row.dateKey,
          acceptedSeconds: safeNumber(row.acceptedSeconds),
          unverifiedSeconds: safeNumber(row.unverifiedSeconds),
          withoutBaselineSeconds: safeNumber(row.withoutBaselineSeconds),
          reportedSeconds: row.reportedSeconds == null ? null : safeNumber(row.reportedSeconds),
          differenceSeconds:
            row.differenceSeconds != null && Number.isFinite(Number(row.differenceSeconds))
              ? Math.max(-1_000_000, Math.min(1_000_000, Number(row.differenceSeconds)))
              : null,
          reason: ['missingReport', 'matched', 'baselineMissing', 'batchPending'].includes(
            row.reason
          )
            ? row.reason
            : 'unknown'
        }))
    })
  })

  ipcMain.on('minimize', () => {
    win.minimize()
  })

  ipcMain.handle('maximizeOrUnmaximize', () => {
    win.isMaximized() ? win.unmaximize() : win.maximize()
    return !win.isMaximized()
  })

  ipcMain.on('close', (event: IpcMainEvent) => {
    const closeAppOption = store.get('settings.closeAppOption') || 'ask'
    if (closeAppOption === 'exit') {
      persistMainWindowGeometry(win)
      win = null
      app.exit()
    } else if (closeAppOption === 'minimizeToTray') {
      event.preventDefault()
      win.hide()
    } else {
      exitAsk(event, win)
    }
  })
}

function initTrayIpcMain(win: BrowserWindow, tray: YPMTray): void {
  ipcMain.on(
    'updateTray',
    (event: IpcMainEvent, data: { img: string; width: number; height: number }) => {
      tray.updateTray(data.img, data.width, data.height)
    }
  )
  ipcMain.on('showWindow', () => {
    win.show()
  })

  ipcMain.on('updatePlayerState', (event: IpcMainEvent, data: any) => {
    for (const [key, value] of Object.entries(data) as [string, any]) {
      if (key === 'playing') {
        tray.setPlayState(value)
      } else if (key === 'repeatMode') {
        tray.setRepeatMode(value)
      } else if (key === 'shuffle') {
        tray.setShuffleMode(value)
      } else if (key === 'like') {
        tray.setLikeState(value)
      }
    }
  })

  ipcMain.on('setStoreSettings', async (event: IpcMainEvent, data: any) => {
    for (const [key, value] of Object.entries(data) as [string, any]) {
      store.set(`settings.${key}`, value)
      if (key === 'enableTrayMenu') {
        tray.setContextMenu()
      } else if (key === 'lang') {
        tray.setContextMenu()
      } else if (key === 'trayColor') {
        tray.updateTrayColor()
      } else if (key === 'enableGlobalShortcut') {
        const { globalShortcut } = await import('electron')
        if (value) {
          registerGlobalShortcuts(win)
        } else {
          globalShortcut.unregisterAll()
        }
      } else if (key === 'shortcuts') {
        createMenu(win)
        const global = store.get('settings.enableGlobalShortcut') as boolean
        if (global) {
          const { globalShortcut } = await import('electron')
          globalShortcut.unregisterAll()
          registerGlobalShortcuts(win)
        }
      } else if (key === 'autoCacheTrack') {
        const autoCache = (store.get('settings.autoCacheTrack.enable') as boolean) || false
        if (!autoCache) cacheWorker?.finish()
      } else if (key === 'proxy') {
        const proxyRules = resolveRuntimeProxyUrl(
          value,
          Constants.IS_DEV_ENV,
          process.env.HTTPS_PROXY || process.env.https_proxy
        )
        await win.webContents.session.setProxy(proxyRules ? { proxyRules } : {})
      }
    }
  })

  ipcMain.on('updateOsdState', (event, data) => {
    const [key, value] = Object.entries(data)[0] as [string, any]
    if (key === 'show') {
      tray.setShowOSD(value)
    } else if (key === 'isLock') {
      tray.setOSDLock(value)
    }
  })

  ipcMain.on('updateTooltip', (event: IpcMainEvent, title: string) => {
    tray.updateTooltip(title)
  })
}

const revealMainWindowFromOsd = (win: BrowserWindow): void => {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const toggleMainWindowFromOsd = (win: BrowserWindow): void => {
  if (win.isDestroyed()) return
  if (win.isMinimized() || !win.isVisible()) {
    revealMainWindowFromOsd(win)
    return
  }
  win.hide()
}

function initOSDWindowIpcMain(win: BrowserWindow, lrc: { [key: string]: Function }): void {
  ipcMain.on('updateOsdState', (event, data) => {
    const [key, value] = Object.entries(data)[0] as [string, any]

    store.set(`osdWin.${key}`, value)
    if (key === 'show') {
      lrc.toggleOSDWindow()
    } else if (key === 'type') {
      lrc.switchOSDWindow(value)
    } else if (key === 'isLock') {
      const lyricWin =
        BrowserWindow.getAllWindows().find((window) => window.getTitle() === '桌面歌词') || null
      lyricWin?.webContents.send('set-isLock', Boolean(value))
    }
  })
  ipcMain.on('from-osd', (event, message: string) => {
    if (message === 'showMainWin') {
      revealMainWindowFromOsd(win)
    }
    // ======== newADD start======
    // 桌面歌词窗口控制主窗口显隐。
    // 复用菜单栏播放器图标中已有的判断逻辑。
    else if (message === 'toggleMainWin') {
      toggleMainWindowFromOsd(win)
    }
    // =========== newADD end ========
    else if (message === 'playPrev') {
      win.webContents.send('previous')
    } else if (message === 'playNext') {
      win.webContents.send('next')
    } else if (message === 'playOrPauseFromOsd') {
      win.webContents.send('play-from-osd')
    } else if (message === 'playOrPause') {
      win.webContents.send('play')
    }

    // ======== newADD start======
    // 桌面歌词紧凑播放器点击爱心后，
    // 将消息转发给主播放器窗口已有的 like 事件处理逻辑。
    else if (message === 'likeTrack') {
      win.webContents.send('like')
    }
    // =========== newADD end ========
  })
  ipcMain.on('osd-resize', (event, height) => {
    lrc.updateOsdHeight(height)
  })
  ipcMain.on('updatePlayerState', (event: IpcMainEvent, data: any) => {
    for (const [key, value] of Object.entries(data) as [string, any]) {
      if (key === 'playing') {
        lrc.updateOSDPlayingState(value)
      }
    }
  })
  // set-ignore-mouse / mouseleave 只用于锁定窗口内的临时交互切换。
  // 真正的锁定状态不得在 hover 时写回 electron-store；
  // 穿透切换统一由 osdPartialMousePassthrough.ts 管理。
  ipcMain.on('window-drag', (event, data: any) => {
    lrc.dragOsdWindow(data)
  })
  // ======== newADD start======
  ipcMain.on('drag-osd-window-absolute', (event, data) => {
    lrc.dragOsdWindowAbsolute(data)
  })
  // =========== newADD end ========
  ipcMain.on('windowMouseleave', () => {
    lrc.windowMouseleave()
  })
}

function initTaskbarIpcMain(): void {}

async function initOtherIpcMain(win: BrowserWindow): Promise<void> {
  const client = require('discord-rich-presence')('1450799847962574868')

  ipcMain.on('playDiscordPresence', (event: IpcMainEvent, track: Track) => {
    client.updatePresence({
      details:
        track.name +
        ' - ' +
        (track.ar || track.artists).map((ar: Record<string, any>) => ar.name).join(','),
      state: (track.al || track.album).name,
      endTimestamp: Date.now() + track.dt,
      largeImageKey: (track.al || track.album).picUrl + '?param=256y256',
      largeImageText: (track.al || track.album).name,
      smallImageKey: 'play',
      smallImageText: '正在播放',
      instance: true
    })
  })

  ipcMain.on('pauseDiscordPresence', (event: IpcMainEvent, track: Track) => {
    client.updatePresence({
      details:
        track.name +
        ' - ' +
        (track.ar || track.artists).map((ar: Record<string, any>) => ar.name).join(','),
      state: (track.al || track.album).name,
      largeImageKey: (track.al || track.album).picUrl + '?param=256y256',
      largeImageText: (track.al || track.album).name,
      smallImageKey: 'pause',
      smallImageText: '已暂停',
      instance: true
    })
  })

  ipcMain.handle('lastfm-auth', async () => {
    const result = await requestUserAuth()
    return result
  })

  ipcMain.handle('get-lastfm-session', () => {
    const session = store.get('settings.lastfmSession') as {
      name: string
      key: string
      subscriber: number
    }
    return { name: session?.name || '' }
  })

  ipcMain.on('disconnect-lastfm', () => {
    store.set('settings.lastfmSession', { name: '', key: '', subscriber: 0 })
  })

  ipcMain.on('track-scrobble', (event, params: Record<string, any>) => {
    scrobbleTrack(params)
  })

  ipcMain.on('update-now-playing', (event, params: Record<string, any>) => {
    updateNowPlaying(params)
  })

  ipcMain.handle('msgRequestGetVersion', () => {
    return Constants.APP_VERSION
  })

  // Open url via web browser
  ipcMain.on('msgOpenExternalLink', async (event: IpcMainEvent, url: string) => {
    const { shell } = await import('electron')
    await shell.openExternal(url)
  })

  ipcMain.on('openLogFile', async () => {
    const { shell } = await import('electron')
    const logFilePath = log.transports.file.getFile().path
    shell.showItemInFolder(logFilePath)
  })

  // Open file
  ipcMain.handle('msgOpenFile', async (event, filter: string) => {
    const { dialog } = await import('electron')
    const filters = []
    if (filter === 'text') {
      filters.push({ name: 'Text', extensions: ['txt', 'json'] })
    } else if (filter === 'zip') {
      filters.push({ name: 'Zip', extensions: ['zip'] })
    }
    const dialogResult = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters
    })
    return dialogResult
  })

  ipcMain.handle('msgCheckFileExist', async (event, paths: string[]) => {
    const results = await Promise.all(
      paths.map(async (path) => {
        try {
          await fs.promises.access(path)
          return { path, exist: true }
        } catch {
          return { path, exist: false }
        }
      })
    )
    return results
  })

  ipcMain.handle('selecteFolder', async (event, data: { multi: boolean }) => {
    const { dialog } = await import('electron')

    const option: OpenDialogOptions['properties'] = ['openDirectory']
    if (data.multi) {
      option.push('multiSelections')
    }

    const result = await dialog.showOpenDialog({
      properties: option
    })
    if (!result.canceled) {
      return result.filePaths
    }
    return []
  })

  ipcMain.handle('showOpenDialog', async (event, options) => {
    const { dialog } = await import('electron')
    return await dialog.showOpenDialog(options)
  })

  ipcMain.handle('getFilesInFolder', async (event, folderPath: string, extensions: string[]) => {
    try {
      const files = fs.readdirSync(folderPath)
      const filteredFiles = files.filter((file: string) => {
        const ext = file.split('.').pop()?.toLowerCase()
        return ext && extensions.includes(ext)
      })
      return filteredFiles.map((file: string) => path.join(folderPath, file))
    } catch (error) {
      console.error('Error reading folder:', error)
      return []
    }
  })

  ipcMain.handle('getLocalMusic', () => {
    const { songs } = cache.get(CacheAPIs.LocalMusic)
    const playlists = cache.get(CacheAPIs.LocalPlaylist)
    return { songs, playlists }
  })

  ipcMain.handle('upsertLocalPlaylist', async (event, playlist: object) => {
    const result = await cache.set(CacheAPIs.LocalPlaylist, playlist)
    return result
  })

  ipcMain.on('clearDeletedMusic', () => {
    const { songs } = cache.get(CacheAPIs.LocalMusic)
    const deletedTracks = []
    if (songs.length === 0) return
    for (let i = songs.length - 1; i >= 0; i--) {
      const track = songs[i]
      try {
        fs.accessSync(track.filePath, fs.constants.F_OK)
      } catch {
        deletedTracks.push(track.id)
      }
    }

    if (deletedTracks.length > 0) {
      try {
        db.deleteMany(Tables.Track, deletedTracks)
        win.webContents.send('msgDeletedTracks', deletedTracks)
      } catch (e) {
        log.error(e)
      }
    }
  })

  ipcMain.on('msgScanLocalMusic', async (event, data: { filePath: string[]; update: boolean }) => {
    try {
      const { default: Piscina } = (await import('piscina')) as typeof import('piscina')
      const fg = await import('fast-glob')
      const os = await import('os')

      const existingTracks = new Map<string, Track>()
      const existingAlbums = new Map<string, Album>()
      const existingArtists = new Map<string, Artist>()
      const existingAlArtists = new Map<string, Artist>()

      const newTracks: Track[] = []

      const { songs } = cache.get(CacheAPIs.LocalMusic)
      const existingPaths = songs.map((song: Track) => {
        if (!existingTracks.has(song.filePath)) {
          existingTracks.set(song.filePath, song)

          if (!existingAlbums.has(song.album.name) || song.album.matched) {
            existingAlbums.set(song.album.name, song.album)
          }

          song.artists.forEach((artist) => {
            if (!existingArtists.has(artist.name) || artist.matched) {
              existingArtists.set(artist.name, artist)
            }
          })
        }
        return song.filePath
      }) as string[]

      const patterns = ['**/*.{mp3,aiff,flac,alac,m4a,aac,wav,opus}']

      const results = await Promise.all(
        data.filePath.map((dir) =>
          fg.glob(patterns, {
            cwd: dir,
            absolute: true,
            onlyFiles: true
          })
        )
      )

      const allFiles = results.flat()

      const newFiles = data.update ? allFiles : allFiles.filter((f) => !existingPaths.includes(f))

      const workerPath = path.join(__dirname, 'workers/scanMusic.js')
      const piscina = new Piscina({
        filename: workerPath,
        minThreads: 2,
        maxThreads: Math.max(1, Math.min(Math.floor(os.cpus().length / 2), 6))
      })

      const batchSize = 100
      for (let i = 0; i < newFiles.length; i += batchSize) {
        const batch = newFiles.slice(i, i + batchSize)
        const batchResults: scanTrack[] = await Promise.all(
          batch.map((file) => piscina.run({ filePath: file }))
        )

        batchResults.forEach((track) => {
          if (!existingTracks.has(track.filePath)) {
            // @ts-ignore
            let newTrack: Track = {}
            const id = existingTracks.size + 1
            newTrack.id = id
            newTrack.picUrl = `atom://local-asset?type=pic&id=${id}`

            if (existingAlbums.has(track.album)) {
              newTrack.album = existingAlbums.get(track.album)
            } else {
              const newAl = {
                id: existingAlbums.size + 1,
                name: track.album,
                picUrl: `atom://local-asset?type=pic&id=${id}`,
                matched: false
              }
              newTrack.album = newAl
              existingAlbums.set(track.album, newAl)
            }
            newTrack.artists = track.artists.map((artist) => {
              let newAr: Artist
              if (existingArtists.has(artist)) {
                newAr = existingArtists.get(artist)
              } else {
                newAr = {
                  id: existingArtists.size + 1,
                  name: artist,
                  matched: false,
                  picUrl: 'https://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg'
                }
                existingArtists.set(artist, newAr)
              }
              return newAr
            })

            newTrack.albumArtist = track.albumArtist.map((artist) => {
              let newAr: Artist
              if (existingAlArtists.has(artist)) {
                newAr = existingAlArtists.get(artist)
              } else {
                newAr = {
                  id: existingAlArtists.size + 1,
                  name: artist,
                  matched: false,
                  picUrl: 'https://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg'
                }
                existingAlArtists.set(artist, newAr)
              }
              return newAr
            })

            newTrack = _.merge({}, track, newTrack)

            win.webContents.send('msgHandleScanLocalMusic', { track: newTrack })
            existingTracks.set(track.filePath, newTrack)
            newTracks.push(newTrack)
          } else {
            const originTrack = existingTracks.get(track.filePath)

            originTrack.artists = track.artists.map((artist) => {
              let newAr: Artist
              if (existingArtists.has(artist)) {
                newAr = existingArtists.get(artist)
              } else {
                newAr = {
                  id: existingArtists.size + 1,
                  name: artist,
                  matched: false,
                  picUrl: 'https://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg'
                }
                existingArtists.set(artist, newAr)
              }
              return newAr
            })

            originTrack.albumArtist = track.albumArtist.map((artist) => {
              let newAr: Artist
              if (existingAlArtists.has(artist)) {
                newAr = existingAlArtists.get(artist)
              } else {
                newAr = {
                  id: existingAlArtists.size + 1,
                  name: artist,
                  matched: false,
                  picUrl: 'https://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg'
                }
                existingAlArtists.set(artist, newAr)
              }
              return newAr
            })

            const updatedTrack = _.merge({}, track, originTrack)
            existingTracks.set(updatedTrack.filePath, updatedTrack)
          }
        })
      }

      if (newTracks.length > 0) {
        await cache.set(CacheAPIs.LocalMusic, { newTracks })
      }
      if (data.update) {
        cache.set(CacheAPIs.LocalMusic, { newTracks: [...existingTracks.values()] })
        win.webContents.send('updateLocalMusic', { tracks: [...existingTracks.values()] })
      }
      win.webContents.send('scanLocalMusicDone')
    } catch (error) {
      const message = error instanceof Error ? error.stack || error.message : String(error)
      log.error('扫描本地音乐失败:', message)
      win.webContents.send('msgHandleScanLocalMusicError', message)
      win.webContents.send('scanLocalMusicDone')
    }
  })

  ipcMain.on('msgShowInFolder', async (event, path: string) => {
    const { shell } = await import('electron')
    shell.showItemInFolder(path)
  })

  ipcMain.on('deleteLocalMusicDB', () => {
    const trackIDs = cache.get(CacheAPIs.LocalMusic)?.songs.map((track: any) => track.id) || []
    if (trackIDs.length) db.deleteMany(Tables.Track, trackIDs)

    const playlistIDs = cache.get(CacheAPIs.LocalPlaylist)?.map((playlist) => playlist.id) || []
    if (playlistIDs.length) db.deleteMany(Tables.Playlist, playlistIDs)
  })

  ipcMain.handle('clearCacheTracks', async (event, clearAll: boolean) => {
    if (clearAll) for (const job of cacheJobs.values()) job.finish(false)
    const result = await deleteExcessCache(clearAll)
    notifyCache(win)
    return result
  })

  ipcMain.handle('getCacheTracksInfo', cacheInfo)
  ipcMain.handle('list-cache-tracks', () => {
    const songs = cache.get(CacheAPIs.LocalMusic, { sql: "type = 'online'" }).songs
    const directory = cacheDirectory()
    return songs
      .filter((track: Track) => track.cache)
      .map((track: Track) => ({
        id: track.id,
        name: track.name,
        size: track.size,
        source: track.source,
        audioQuality: cachedAudioQuality(track.audioQuality, {}),
        managed: isManagedCacheTrack(track, directory)
      }))
  })
  ipcMain.handle('refresh-cache-track', (_event, id: number, ceiling?: unknown) => {
    if (!isManagedCacheTrack(cacheEntry(id), cacheDirectory())) return false
    return queueCache(win, id, undefined, ceiling)
  })
  ipcMain.on('cacheATrack', (_event, data) => {
    if (store.get('settings.autoCacheTrack.enable')) void queueCache(win, data.id, data)
  })

  ipcMain.handle('accurateMatch', (event, track, id) => {
    const data = { result: { songs: [track] } }
    const result = cache.set(CacheAPIs.searchMatch, data, { localID: id })
    return result
  })

  ipcMain.handle('updateLocalTrackInfo', (event, trackId: number, data: any) => {
    const result = cache.set(CacheAPIs.Track, data, { id: trackId })
    return result
  })

  ipcMain.handle('updateLocalPlaylist', (event, playlistId: number, data: any) => {
    const result = cache.set(CacheAPIs.LocalPlaylist, data, { id: playlistId })
    return result
  })

  ipcMain.handle('deleteACacheTrack', async (_event, id: number) => {
    const track = cacheEntry(id)
    if (!isManagedCacheTrack(track, cacheDirectory())) return false
    cacheJobs.get(id)?.finish(false)
    try {
      await fs.promises.rm(track.url, { force: true })
      if (cacheEntry(id)?.url !== track.url) return false
      db.delete(Tables.Track, id)
      notifyCache(win)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('deleteLocalPlaylist', (event, pid: number) => {
    try {
      db.delete(Tables.Playlist, pid)
      return true
    } catch (error) {
      log.error('删除本地歌单失败:', error)
      return false
    }
  })

  ipcMain.handle('logout', (event, uid: string) => {
    try {
      db.delete(Tables.AccountData, uid)
      return true
    } catch (error) {
      log.error('登出失败:', error)
      return false
    }
  })

  ipcMain.handle('check-update', async () => {
    const info = await checkUpdate()
    return info
  })
  ipcMain.handle('show-update-dialog', async (_event, result) => {
    await showManualUpdateDialog(win, result)
  })
  ipcMain.on('downloadUpdate', () => {
    downloadUpdate()
  })

  ipcMain.on('update-powersave', async (event, enable: boolean) => {
    const { powerSaveBlocker } = await import('electron')
    if (enable) {
      if (blockerId && powerSaveBlocker.isStarted(blockerId)) return
      blockerId = powerSaveBlocker.start('prevent-app-suspension')
    } else {
      if (blockerId && powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId)
        blockerId = null
      }
    }
  })

  ipcMain.handle('getFontList', async () => {
    try {
      const { getFonts2 } = require('font-list') as typeof import('font-list')
      const fonts = await getFonts2({ disableQuoting: true })

      return fonts.sort((a, b) => {
        if (a.familyName === 'system-ui') return -1
        if (b.familyName === 'system-ui') return 1
        return a.familyName.localeCompare(b.familyName)
      })
    } catch (error) {
      log.error('获取字体列表失败:', error)
      return ['system-ui']
    }
  })

  ipcMain.on(
    'write-cover',
    (
      event,
      data: { filePath: null | string; picUrl: string | null; currentPlayingPath?: string }
    ) => {
      const embedOption = (store.get('settings.embedCoverArt') as number) || 0
      const embedStyle = (store.get('settings.embedStyle') as number) || 0
      const worker =
        coverWorker || (embedOption && data.filePath && data.picUrl ? ensureCoverWorker() : null)
      worker?.postMessage({ type: 'normal', ...data, embedOption, embedStyle })
    }
  )

  ipcMain.handle('get-screenshot', async (event, name: string) => {
    const image = await win.capturePage()
    const buffer = image.toPNG()

    const userDataPath = app.getPath('userData')
    const screenshotsDir = path.join(userDataPath, 'screenshots')

    if (!fs.existsSync(screenshotsDir)) {
      fs.mkdirSync(screenshotsDir, { recursive: true })
    }

    const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'capture'
    const fileName = `screenshot_${safeName}.png`
    const filePath = path.join(screenshotsDir, fileName)

    try {
      fs.writeFileSync(filePath, buffer)
      return filePath
    } catch (err) {
      console.error('保存失败:', err)
      return ''
    }
  })

  ipcMain.on('delete-screenshot', (event, name: string) => {
    try {
      if (fs.existsSync(name)) {
        fs.unlinkSync(name)
      }
    } catch {}
  })

  ipcMain.handle('get-cache-path', () => {
    return path.join(app.getPath('userData'), 'audioCache')
  })
}

async function initMprisIpcMain(win: BrowserWindow, mpris: MprisImpl): Promise<void> {
  let dbus: ReturnType<(typeof import('./dbusClient'))['createDBus']> | null = null
  // This optional extension must always have an answer, including while its
  // module is loading or when a desktop session has no supported D-Bus service.
  ipcMain.handle('askExtensionStatus', async () => dbus?.status ?? false)
  if (!Constants.IS_LINUX || !mpris) return

  // 下面这一段注释请勿删除。它是本程序作为插件歌词服务端的实现方式，可供以后参考。
  // 目前插件和本程序所采用的实现方式是：插件为服务端，本程序为客户端。

  // const dbus = createDBus(win)
  // ipcMain.on('updateCurrentLyric', (event, data) => {
  //   dbus.iface?.emit(signalNameEnum.currentLrc, data)
  // })

  try {
    const createDBus = (await import('./dbusClient')).createDBus
    dbus = createDBus('org.gnome.Shell.TrayLyric', win)
  } catch (error) {
    log.warn('[TrayLyric] 可选歌词扩展不可用，继续使用内置桌面歌词', error)
  }

  ipcMain.on('updateLyricInfo', (event: IpcMainEvent, data: any) => {
    const [key, value] = Object.entries(data)[0] as [string, any]
    if (key === 'currentLyric') {
      value.sender = 'VutronMusic'
      dbus?.iface?.UpdateLyric(JSON.stringify(value))
    }
  })

  ipcMain.on('metadata', (event: IpcMainEvent, metadata: any) => {
    mpris?.setMetadata(metadata)
  })
  ipcMain.on('updatePlayerState', (event: IpcMainEvent, data: any) => {
    for (const [key, value] of Object.entries(data) as [string, any]) {
      if (key === 'playing') {
        mpris?.setPlayState(value)
      } else if (key === 'repeatMode') {
        mpris?.setRepeatMode(value)
      } else if (key === 'shuffle') {
        mpris?.setShuffleMode(value)
      } else if (key === 'like') {
        // dbus.iface?.LikeThisTrack(value)
        // dbus.iface?.emit(signalNameEnum.updateLikeStatus, value)
      } else if (key === 'isPersonalFM') {
        mpris?.setPersonalFM(value)
      } else if (key === 'progress') {
        mpris?.setPosition({ progress: value, seeked: data.seeked === true })
      } else if (key === 'rate') {
        mpris?.setRate({ rate: value })
      }
    }
  })
}

async function initStreaming() {
  ipcMain.handle('stream-login', async (event, data: any) => {
    const { platform } = data
    store.set('accounts.selected', platform)
    store.set(`accounts.${data.platform}.url`, data.baseURL)
    store.set(`accounts.${data.platform}.username`, data.username)
    store.set(`accounts.${data.platform}.password`, data.password)
    if (platform === 'navidrome') {
      const response = await navidrome.doLogin(data.baseURL, data.username, data.password)
      return response
    } else if (platform === 'emby') {
      const response = await emby.doLogin(data.baseURL, data.username, data.password)
      return response
    } else if (platform === 'jellyfin') {
      const response = await jellyfin.doLogin(data.baseURL, data.username, data.password)
      return response
    }
  })

  ipcMain.handle(
    'get-stream-songs',
    async (event, data: { platforms: ('navidrome' | 'emby' | 'jellyfin')[] }) => {
      const platformMap = { navidrome, emby, jellyfin }
      const result = await Promise.all(
        data.platforms.map(async (platform) => {
          const tracks = await platformMap[platform].getTracks()
          return { platform, tracks: tracks.data }
        })
      )
      return result
    }
  )

  ipcMain.handle('get-stream-account', (event, data) => {
    const url = (store.get(`accounts.${data.platform}.url`) as string) || ''
    const username = (store.get(`accounts.${data.platform}.username`) as string) || ''
    const password = (store.get(`accounts.${data.platform}.password`) as string) || ''
    return { url, username, password }
  })

  ipcMain.handle(
    'get-stream-lyric',
    async (event, data: { platform: 'navidrome' | 'emby' | 'jellyfin'; id: number | string }) => {
      const platformMap = { navidrome, emby, jellyfin }
      const lyric = await platformMap[data.platform].getLyric(data.id.toString())
      return lyric
    }
  )

  ipcMain.handle(
    'get-stream-playlists',
    async (event, data: { platforms: ('navidrome' | 'emby' | 'jellyfin')[] }) => {
      const platformMap = { navidrome, emby, jellyfin }
      const result = await Promise.all(
        data.platforms.map(async (platform) => {
          const playlists = await platformMap[platform].getPlaylists()
          return { platform, playlists: playlists.data }
        })
      )
      return result
    }
  )

  ipcMain.handle('logoutStreamMusic', (event, data) => {
    if (data.platform === 'navidrome') {
      store.set('accounts.navidrome.clientID', '')
      store.set('accounts.navidrome.anthorization', '')
      store.set('accounts.navidrome.token', '')
      store.set('accounts.navidrome.salt', '')
      store.set('accounts.navidrome.status', 'logout')
      return true
    } else if (data.platform === 'emby') {
      store.set('accounts.emby.userId', '')
      store.set('accounts.emby.accessToken', '')
      store.set('accounts.emby.status', 'logout')
      return true
    } else if (data.platform === 'jellyfin') {
      store.set('accounts.jellyfin.userId', '')
      store.set('accounts.jellyfin.accessToken', '')
      store.set('accounts.jellyfin.status', 'logout')
      return true
    }
  })

  ipcMain.handle('deleteStreamPlaylist', async (event, data) => {
    if (data.platform === 'navidrome') {
      const result = await navidrome.deletePlaylist(data.id)
      return result
    } else if (data.platform === 'emby') {
      const result = await emby.deletePlaylist(data.id)
      return result
    } else if (data.platform === 'jellyfin') {
      const result = await jellyfin.deletePlaylist(data.id)
      return result
    }
  })

  ipcMain.handle('createStreamPlaylist', async (event, data) => {
    if (data.platform === 'navidrome') {
      const result = await navidrome.createPlaylist(data.name)
      return result
    } else if (data.platform === 'emby') {
      const result = await emby.createPlaylist(data.name)
      return result
    } else if (data.platform === 'jellyfin') {
      const result = await jellyfin.createPlaylist(data.name)
      return result
    }
  })

  ipcMain.handle('updateStreamPlaylist', async (event, data) => {
    if (data.platform === 'navidrome') {
      const result = await navidrome.addTracksToPlaylist(data.op, data.playlistId, data.ids)
      return result
    } else if (data.platform === 'emby') {
      const result = await emby.addTracksToPlaylist(data.op, data.playlistId, data.ids)
      return result
    } else if (data.platform === 'jellyfin') {
      const result = await jellyfin.addTracksToPlaylist(data.op, data.playlistId, data.ids)
      return result
    }
  })

  ipcMain.on('scrobbleStreamMusic', (event, data) => {
    if (data.platform === 'navidrome') {
      navidrome.scrobble(data.id)
    } else if (data.platform === 'emby') {
      emby.scrobble(data.id)
    } else if (data.platform === 'jellyfin') {
      jellyfin.scrobble(data.id)
    }
  })

  ipcMain.handle('likeAStreamTrack', async (event, data) => {
    if (data.platform === 'navidrome') {
      const result = await navidrome.likeATrack(data.operation, data.id)
      return result
    } else if (data.platform === 'emby') {
      const result = await emby.likeATrack(data.operation, data.id)
      return result
    } else if (data.platform === 'jellyfin') {
      const result = await jellyfin.likeATrack(data.operation, data.id)
      return result
    }
  })

  ipcMain.handle('systemPing', async () => {
    const res = await Promise.all([
      navidrome.systemPing(),
      emby.systemPing(),
      jellyfin.systemPing()
    ])
    return { navidrome: res[0], emby: res[1], jellyfin: res[2] }
  })

  ipcMain.handle(
    'updateStreamPlaylistInfo',
    async (
      event,
      data: { platform: serviceName; id: string; info: { name: string; desc: string } }
    ) => {
      const platformMap = { navidrome, emby, jellyfin }
      const client = platformMap[data.platform]
      const result = await client.updatePlaylistInfo(data.id, data.info)
      return result
    }
  )
}
