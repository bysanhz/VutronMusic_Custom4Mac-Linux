import { fetchNeteaseCover } from './coverFetch'
import { matchVerifiedUnblock } from './unblockMatcher'
import { createHash } from 'node:crypto'
import {
  beginAudioDiagnostic,
  audioFailureCode,
  type AudioRequestDiagnostic
} from './audioDiagnostics'
import { app, net } from 'electron'
import { cacheByteLimit, isManagedCacheTrack } from './managedAudioCache'
import fs from 'fs'
import path from 'path'
import jschardet from 'jschardet'
import iconv from 'iconv-lite'
import { fileTypeFromBuffer } from 'file-type'
import { IAudioMetadata, parseFile } from 'music-metadata'
import request from '../appServer/request'
import { CacheAPIs } from './CacheApis'
import Cache from '../cache'
import store from '../store'

import { db, Tables } from '../db'
import log from '../log'
import { Worker } from 'worker_threads'
import { TrackInfoOrder, lyricLine } from '@/types/music'
import { shouldStopNeteaseQualityFallback, summarizeNeteaseFailure } from './neteaseFailure'
import { resolveTrackAsset } from './trackAssetResolver'
import {
  AUDIO_LEVELS,
  automaticAudioLevel,
  type AudioLevel,
  type AudioQuality,
  audioLevel,
  audioQualityFromResponse
} from '../../shared/playbackInfo'
import { classifyPlaybackFailure } from '../../shared/playbackRecovery'

export const isFileExist = (file: string) => {
  return fs.existsSync(file)
}

export const createDirIfNotExist = (dir: string) => {
  if (!isFileExist(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

export const createFileIfNotExist = (file: string) => {
  createDirIfNotExist(path.dirname(file))
  if (!isFileExist(file)) {
    fs.writeFileSync(file, '')
  }
}

export const getLyricFromMetadata = (metadata: IAudioMetadata) => {
  const { common, format, native } = metadata
  let lyrics: string = ''
  if (common.lyrics) {
    // 这种一般是iTunes的歌词
    if (typeof common.lyrics[0] === 'string') {
      lyrics = common.lyrics[0]
    } else if (typeof common.lyrics[0] === 'object') {
      lyrics = common.lyrics[0].syncText
        ? common.lyrics[0].syncText[0]?.text
        : (common.lyrics[0].text ?? '')
    }
  }
  if (lyrics) return lyrics
  for (const tag of format.tagTypes ?? []) {
    if (tag === 'vorbis') {
      // flac
      lyrics = (native.vorbis?.find((item) => item.id === 'LYRICS')?.value ?? '') as string
    } else if (tag === 'ID3v2.3') {
      lyrics = (native['ID3v2.3']?.find((item) => item.id === 'USLT')?.value as any)?.text ?? ''
    } else if (tag === 'ID3v2.4') {
      lyrics = (native['ID3v2.4']?.find((item) => item.id === 'USLT')?.value as any)?.text ?? ''
    } else if (tag === 'APEv2') {
      // APEv2好像并没有固定的歌词标签，todo...
    }
  }
  return lyrics
}

export const parseLyricString = (lyrics: string): lyricLine[] => {
  if (!lyrics) return []

  const extractLrcRegex = /^(?<lyricTimestamps>(?:\[.+?\])+)(?!\[)(?<content>.+)$/gm
  const chineseRegex = /[\u4E00-\u9FFF]/
  const result: lyricLine[] = []
  const lyricMap = new Map<number, lyricLine[]>()
  const lrcResult: lyricLine[] = []

  for (const line of lyrics.trim().matchAll(extractLrcRegex)) {
    const { content } = line.groups
    if (/\(\d+,\d+,\d+\)/.test(content)) {
      const lyric = _parseYrcLine(line)
      if (!lyricMap.has(lyric.start)) {
        lyricMap.set(lyric.start, [])
      }
      lyricMap.get(lyric.start).push(lyric)
    } else if (/\[\d{2}:\d{2}\.\d{3}\]/.test(content)) {
      const lyric = _parseWrcLine(line)
      if (!lyricMap.has(lyric.start)) {
        lyricMap.set(lyric.start, [])
      }
      lyricMap.get(lyric.start).push(lyric)
    } else {
      const _line = _parseLrcLine(line)
      const lyric = { start: _line.start, end: 0, lyric: { text: _line.cInfo } }
      lrcResult.push(lyric)
    }
  }

  lrcResult.forEach((line, index) => {
    const nextLine = lrcResult[index + 1]
    if (nextLine) line.end = nextLine.start

    if (!lyricMap.has(line.start)) {
      lyricMap.set(line.start, [])
    }
    lyricMap.get(line.start).push(line)
  })

  for (const lyricArray of lyricMap.values()) {
    for (let i = 0; i < lyricArray.length; i++) {
      if (i === 0) {
        result.push(lyricArray[0])
      } else {
        const line = result.find((item) => item.start === lyricArray[i].start)
        if (line) {
          if (chineseRegex.test(lyricArray[i].lyric.text)) {
            line.tlyric = line.tlyric ?? lyricArray[i].lyric
          } else {
            line.rlyric = lyricArray[i].lyric
          }
        }
      }
    }
  }
  return result
}

const getLyricFromEmbedded = async (filePath: string) => {
  let result: lyricLine[] = []

  const metadata = await parseFile(decodeURI(filePath))

  const lyrics = getLyricFromMetadata(metadata)

  if (lyrics) {
    result = parseLyricString(lyrics)
  }
  return result
}

const getLyricFromPath = async (filePath: string) => {
  let result: lyricLine[] = []
  const buffer = await fs.promises.readFile(filePath)
  const detected = jschardet.detect(buffer)
  const lyrics = iconv.decode(buffer, detected.encoding || 'utf-8')
  if (lyrics) {
    result = parseLyricString(lyrics)
  }
  return result
}

// new
export const getPicFromApi = async (url: string, signal?: AbortSignal) => {
  if (!url) return { pic: null as Buffer | null, format: '' }
  return fetchNeteaseCover(url, (source, options) => net.fetch(source, options), signal)
}

export const getPicFromEmbedded = async (filePath: string) => {
  let pic: Buffer | null = null
  let format = ''
  const metadata = await parseFile(decodeURI(filePath))
  if (metadata.common.picture && metadata.common.picture.length > 0) {
    pic = Buffer.from(metadata.common.picture[0].data)
    format = metadata.common.picture[0].format
  }
  return { pic, format }
}

export const getPicFromPath = async (filePath: string) => {
  let pic: Buffer | null = null
  let format: string = ''
  pic = await fs.promises.readFile(filePath)
  const type = await fileTypeFromBuffer(pic)
  format = type?.mime || ''
  return { pic, format }
}

export const getPic = async (track: any): Promise<{ pic: Buffer | null; format: string }> => {
  const trackInfoOrder = (store.get('settings.trackInfoOrder') as TrackInfoOrder[]) || [
    'path',
    'online',
    'embedded'
  ]

  const url = track.album?.picUrl || track.al?.picUrl
  const isCover = (value: any): value is { pic: Buffer; format: string } =>
    Buffer.isBuffer(value?.pic) && value.pic.length > 0 && /^image\//.test(value.format)
  const result = await resolveTrackAsset(
    trackInfoOrder,
    {
      online: async () => (track.matched ? getPicFromApi(url) : null),
      path: async () => {
        if (!track.filePath) return null
        for (const prefix of ['.jpg', '.png', '.jpeg', '.webp']) {
          const filePath = track.filePath.replace(/\.[^/.]+$/, prefix)
          const cover = await getPicFromPath(filePath).catch(() => null)
          if (isCover(cover)) return cover
        }
        return null
      },
      embedded: async () => (track.filePath ? getPicFromEmbedded(track.filePath) : null)
    },
    isCover,
    (source) => log.warn('[LocalAsset] 封面来源读取失败，继续尝试下一来源', { source })
  )
  if (result) return result
  // Preserve the final online lookup for tracks whose source order omitted it,
  // without repeating a failed online request that was already attempted.
  if (!track.matched || !trackInfoOrder.includes('online')) {
    try {
      const cover = await getPicFromApi(url)
      if (isCover(cover)) return cover
    } catch {
      log.warn('[LocalAsset] 在线封面读取失败')
    }
  }
  return { pic: null, format: '' }
}

export const getPicColor = async (pic: Buffer | null) => {
  if (!pic?.length) return { color: null, color2: null }

  const { Vibrant } = require('node-vibrant/node')
  const Color = require('color')
  try {
    const palette = await Vibrant.from(pic, {
      colorCount: 1
    }).getPalette()
    const originColor = Color.rgb(palette.DarkMuted.rgb)
    const color = originColor.darken(0.1).rgb().string()
    const color2 = originColor.lighten(0.28).rotate(-30).rgb().string()
    return { color, color2 }
  } catch (error) {
    log.error('获取图片颜色失败:', error)
    return { color: null, color2: null }
  }
}

export const getLyricFromApi = async (id: number): Promise<lyricLine[]> => {
  const result = await request({
    url: '/lyric/new',
    method: 'get',
    params: { id }
  }).catch(() => [])
  return Array.isArray(result) ? result : []
}

export const getLyric = async (track: {
  id: number
  matched: boolean
  filePath?: string
}): Promise<lyricLine[]> => {
  const trackInfoOrder = (store.get('settings.trackInfoOrder') as TrackInfoOrder[]) || [
    'path',
    'online',
    'embedded'
  ]

  return (
    (await resolveTrackAsset(
      trackInfoOrder,
      {
        online: async () => (track.matched ? getLyricFromApi(track.id) : null),
        embedded: async () => (track.filePath ? getLyricFromEmbedded(track.filePath) : null),
        path: async () => {
          if (!track.filePath) return null
          const filePath = track.filePath.replace(/\.[^/.]+$/, '.lrc')
          return getLyricFromPath(filePath).catch(() => [])
        }
      },
      (value): value is lyricLine[] => Array.isArray(value) && value.length > 0,
      (source) => log.warn('[LocalAsset] 歌词来源读取失败，继续尝试下一来源', { source })
    )) || []
  )
}

export const handleNeteaseResult = async (name: string, result: any) => {
  switch (name) {
    case CacheAPIs.Playlist: {
      if (!result) return result
      if (result.playlist) {
        result.playlist.tracks = mapTrackPlayableStatus(
          result.playlist.tracks,
          result.privileges || []
        )
      }
      return result
    }
    case CacheAPIs.Track: {
      result.songs = mapTrackPlayableStatus(result.songs, result.privileges)
      return result
    }
    case CacheAPIs.recommendTracks: {
      result.data.dailySongs = mapTrackPlayableStatus(
        result.data.dailySongs,
        result.data.privileges
      )
      return result
    }
    case CacheAPIs.Artist: {
      result.hotSongs = mapTrackPlayableStatus(result.hotSongs)
      return result
    }
    case CacheAPIs.Album: {
      result.songs = mapTrackPlayableStatus(result.songs)
      return result
    }
    case CacheAPIs.ListenedRecords: {
      if (result.weekData) {
        result.weekData = result.weekData.map((item: any) => {
          item.song = { ...item.song, type: 'online', matched: true }
          return item
        })
      }
      if (result.allData) {
        result.allData = result.allData.map((item: any) => {
          item.song = { ...item.song, type: 'online', matched: true }
          return item
        })
      }
      return result
    }
    case CacheAPIs.CloudDisk: {
      result.data = result.data.map((item: any) => {
        item.type = 'online'
        item.matched = true
        if (item.simpleSong) item.simpleSong = { ...item.simpleSong, type: 'online', matched: true }
        return item
      })
      return result
    }
    case CacheAPIs.TopSong: {
      result.data = mapTrackPlayableStatus(result.data)
      return result
    }
    case CacheAPIs.LyricNew: {
      if (result.yrc?.lyric) {
        return yrcLyricParse(result)
      } else if (result.lrc.lyric) {
        return lrcLyricParse(result)
      }
      return []
    }
    default:
      return result
  }
}

const _parseYrcLine = (line: RegExpExecArray) => {
  const timestampRegex = /\[(\d+),(\d+)\]/g
  const extractTimestampRegex = /\((\d+),(\d+),\d+\)([^(]+)/g

  const { lyricTimestamps, content } = line.groups
  const startTime = lyricTimestamps.match(timestampRegex)
  const times = startTime
    ? startTime.flatMap((match) => {
        const [, num1, num2] = match.match(/\[(\d+),(\d+)\]/) || []
        return [Number(num1) / 1000, Number(num2) / 1000]
      })
    : []
  if (times.length === 0) return
  const matched = content.matchAll(extractTimestampRegex)
  const info = [...matched].map((match) => {
    let [, start, duration, word] = match
    start = Math.max(parseInt(start), 100).toString()
    return { start: parseInt(start), end: parseInt(start) + parseInt(duration), word }
  })
  const text = info.map((item) => item.word).join('')
  return { start: times[0], end: times[0] + times[1], lyric: { info, text } }
}

const _parseLrcLine = (line: RegExpExecArray) => {
  const extractTimestampRegex = /\[(?<min>\d+):(?<sec>\d+)(?:\.|:)*(?<ms>\d+)*\]/g

  const { lyricTimestamps, content } = line.groups
  let start: number = 0

  const match = extractTimestampRegex.exec(lyricTimestamps)
  if (match?.groups) {
    const { min, sec, ms } = match.groups
    start = Number(min) * 60 + Number(sec) + Number(ms?.padEnd(3, '0') ?? 0) * 0.001
    start = Number(start.toFixed(3))
  }
  const cInfo = content.replace(/\[(\d+):(\d+)(?:\.|:)*(\d+)]/g, '').trim()
  return { start, cInfo }
}

const _switchTime = (str: string, regex: RegExp) => {
  const match = str.matchAll(regex)
  const [, min, sec, ms] = [...match].flat()
  return Number(
    Math.round(
      (Number(min) * 60 + Number(sec) + Number(ms?.padEnd(3, '0') ?? 0) * 0.001) * 1000
    ).toFixed(3)
  )
}

const _parseWrcLine = (line: RegExpExecArray) => {
  const regex = /(\[\d{2}:\d{2}\.\d{1,3}\])([^[]*?)(?=(\[\d{2}:\d{2}\.\d{2,3}\]))/g
  const extractTimestampRegex = /\[(?<min>\d+):(?<sec>\d+)(?:\.|:)*(?<ms>\d+)*\]/g

  const { lyricTimestamps, content } = line.groups
  const lineText = lyricTimestamps + content
  const words = lineText.trim().matchAll(regex)
  const ws = [...words]
  if (!ws.length) return
  const info = ws.map((word) => {
    const start = Math.max(50, _switchTime(word[1], extractTimestampRegex))
    const end = _switchTime(word[3], extractTimestampRegex)
    return { start, end, word: word[2] }
  })

  const start = Number((info[0].start / 1000).toFixed(3))
  const end = Number((info.at(-1)!.end / 1000).toFixed(3))
  const text = info.map((item) => item.word).join('')
  return { start, end, lyric: { info, text } }
}

export const yrcLyricParse = (data: {
  yrc: { lyric: string }
  ytlrc: { lyric: string }
  yromalrc: { lyric: string }
}) => {
  if (!data.yrc?.lyric) return
  const result: lyricLine[] = []
  const extractyrcRegex = /^(?<lyricTimestamps>(?:\[.+?\])+)(?!\[)(?<content>.+)$/gm

  const binarySearch = (lyric: Partial<lyricLine>) => {
    const time = lyric.start!

    let low = 0
    let high = result.length - 1

    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const midTime = result[mid].start!

      if (midTime === time) return mid
      else if (midTime < time) low = mid + 1
      else high = mid - 1
    }
    return low
  }

  for (const line of data.yrc.lyric.trim().matchAll(extractyrcRegex)) {
    const lyric = _parseYrcLine(line)
    result.splice(binarySearch(lyric), 0, lyric)
  }

  const lrcList = ['ytlrc', 'yromalrc'] as const
  const lrcMap = { ytlrc: ['tlyric', ''], yromalrc: ['rlyric', ' '] }
  lrcList.forEach((lrc) => {
    if (data[lrc]) {
      for (const line of data[lrc]?.lyric.trim().matchAll(extractyrcRegex)) {
        const { start, cInfo } = _parseLrcLine(line)
        const matchedLyric = result.find((lyric) => lyric.start === start)
        if (!matchedLyric) continue
        const _start = matchedLyric.lyric.info
          ? matchedLyric.lyric.info[0].start
          : matchedLyric.start * 1000
        const end = matchedLyric.lyric.info
          ? matchedLyric.lyric.info.at(-1).end
          : matchedLyric.end * 1000
        const info = [{ start: Math.max(100, _start), end, word: cInfo }]
        matchedLyric[lrcMap[lrc][0]] = { info, text: cInfo }
      }
    }
  })

  return result
}

export const lrcLyricParse = (data: {
  lrc: { lyric: string }
  tlyric: { lyric: string }
  romalrc: { lyric: string }
}) => {
  const result: lyricLine[] = []

  const extractyrcRegex = /^(?<lyricTimestamps>(?:\[.+?\])+)(?!\[)(?<content>.+)$/gm

  const binarySearch = (lyric: Partial<lyricLine>) => {
    const time = lyric.start!

    let low = 0
    let high = result.length - 1

    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const midTime = result[mid].start!

      if (midTime === time) return mid
      else if (midTime < time) low = mid + 1
      else high = mid - 1
    }
    return low
  }

  for (const line of data.lrc.lyric.trim().matchAll(extractyrcRegex)) {
    const _line = _parseLrcLine(line)
    const lyric = { start: _line.start, end: 0, lyric: { text: _line.cInfo } }
    result.splice(binarySearch(lyric), 0, lyric)
  }

  const lrcList = ['tlyric', 'romalrc']
  const lrcMap = { tlyric: ['tlyric', ''], romalrc: ['rlyric', ' '] }

  lrcList.forEach((lrc) => {
    if (data[lrc]) {
      for (const line of data[lrc]?.lyric.trim().matchAll(extractyrcRegex)) {
        const { start, cInfo } = _parseLrcLine(line)
        const matchedLyric = result.find((lyric) => lyric.start === start)
        if (!matchedLyric) continue
        matchedLyric[lrcMap[lrc][0]] = { text: cInfo }
      }
    }
  })

  result.forEach((line, index) => {
    const nextLine = result[index + 1]
    if (nextLine) line.end = nextLine.start
  })

  return result
}

const mapTrackPlayableStatus = (tracks: any[], privileges: any[] = []) => {
  if (tracks?.length === undefined) return tracks
  return tracks.map((t) => {
    const privilege = privileges.find((item) => item.id === t.id) || {}
    if (t.privilege) {
      Object.assign(t.privilege, privilege)
    } else {
      t.privilege = privilege
    }
    const result = isTrackPlayable(t)
    t.playable = result.playable
    t.reason = result.reason
    t.type = 'online'
    t.matched = true
    t.cache = false
    t.source = 'netease'
    return t
  })
}

const isTrackPlayable = (track: any) => {
  const user = Cache.get(CacheAPIs.loginStatus)
  const result = {
    playable: true,
    reason: ''
  }
  if (track?.privilege?.pl > 0) {
    return result
  }
  // cloud storage judgement logic
  if (user.userId !== 0 && track?.privilege?.cs) {
    return result
  }
  if (track.fee === 1 || track.privilege?.fee === 1) {
    if (user.userId !== 0 && user.vipType === 11) {
      result.playable = true
    } else {
      result.playable = false
      result.reason = 'VIP Only'
    }
  } else if (track.fee === 4 || track.privilege?.fee === 4) {
    result.playable = false
    result.reason = '付费专辑'
  } else if (track.noCopyrightRcmd !== null && track.noCopyrightRcmd !== undefined) {
    result.playable = false
    result.reason = '无版权'
  } else if (track.privilege?.st < 0 && user.userId !== 0) {
    result.playable = false
    result.reason = '已下架'
  }
  return result
}

const NETEASE_QUALITY_ORDER = [...AUDIO_LEVELS].reverse()

const normalizeNeteaseQuality = (quality: unknown): AudioLevel => {
  const legacyQualityMap = new Map<unknown, AudioLevel>([
    [128000, 'standard'],
    [192000, 'higher'],
    [320000, 'exhigh'],
    ['flac', 'lossless'],
    [999000, 'hires']
  ])
  if (legacyQualityMap.has(quality)) return legacyQualityMap.get(quality)!
  if (NETEASE_QUALITY_ORDER.includes(quality as AudioLevel)) {
    return quality as AudioLevel
  }
  return 'exhigh'
}

const getAudioSourceFromNetease = async (
  track: any,
  diagnostic: AudioRequestDiagnostic,
  signal?: AbortSignal
): Promise<{ [key: string]: any }> => {
  const requestedLevel = normalizeNeteaseQuality(diagnostic.requestedLevel)
  diagnostic.protocol = 'weapi'
  const startIndex = NETEASE_QUALITY_ORDER.indexOf(requestedLevel)
  const fallbackLevels = NETEASE_QUALITY_ORDER.slice(Math.max(0, startIndex))

  let fallback: AudioQuality['fallback']
  for (const level of fallbackLevels) {
    signal?.throwIfAborted()
    diagnostic.apiAttempts = (diagnostic.apiAttempts || 0) + 1
    try {
      const result = await request({
        url: '/song/url/v1',
        method: 'get',
        params: { id: track.id, level },
        signal
      })
      const item = result?.data?.[0]
      diagnostic.level = level
      diagnostic.actualLevel = audioLevel(item?.level)
      diagnostic.status = undefined
      diagnostic.upstreamCode = Number(item?.code ?? result?.code) || undefined
      const refusal = summarizeNeteaseFailure({ body: { code: diagnostic.upstreamCode } })
      if (refusal.reason || [401, 403, 429].includes(diagnostic.upstreamCode || 0)) {
        diagnostic.failure =
          refusal.reason ||
          (diagnostic.upstreamCode === 429
            ? 'rate-limited'
            : diagnostic.upstreamCode === 401
              ? 'login-required'
              : 'permission')
        break
      }
      diagnostic.available = Boolean(item?.url)
      diagnostic.restricted = Boolean(item?.freeTrialInfo)
      const br = item?.br || 128000
      const gain = item?.gain || 0
      const peak = item?.peak || 1
      if (!item?.url || item.freeTrialInfo !== null) {
        diagnostic.failure = item?.freeTrialInfo ? 'permission' : 'unavailable'
        fallback ??= diagnostic.failure
        continue
      }
      diagnostic.failure = undefined
      diagnostic.error = undefined

      return {
        url: item.url.replace(/^http:/, 'https:'),
        br,
        gain,
        peak,
        level: item.level,
        audioQuality: {
          ...audioQualityFromResponse(requestedLevel, item),
          fallback:
            fallback ??
            (diagnostic.actualLevel && diagnostic.actualLevel !== requestedLevel
              ? 'returned'
              : undefined)
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      diagnostic.error = audioFailureCode(error)
      const failure = summarizeNeteaseFailure(error)
      diagnostic.status = failure.status
      diagnostic.upstreamCode = failure.upstreamCode
      fallback ??= 'unavailable'
      diagnostic.failure = classifyPlaybackFailure(error)
      if (shouldStopNeteaseQualityFallback(failure)) {
        log.warn(`[NetEase] ${level} 音源请求失败，停止音质降级并尝试备用音源`, failure)
        break
      }
      log.warn(`[NetEase] ${level} 音质获取失败，尝试较低音质`, failure)
    }
  }

  // 不再把 /song/media/outer/url 当作“成功音源”兜底。
  // 该地址在桌面端经常返回 HTML/错误页，且 Renderer 直接访问时还会触发 CORS。
  // 返回空 URL，让上层继续尝试 UNM；所有候选都失败时由播放器做有限重试/切歌。
  log.warn(`[NetEase] 未获取到官方可播放音源: ${track.id}`)
  return { url: '', br: 128000, gain: 0, peak: 1, level: 'standard' }
}

const recentAudioUrlHashes = new Map<string, string>()

export const getAudioSource = async (
  track: any,
  excludedSource = '',
  signal?: AbortSignal,
  preference: unknown = store.get('settings.musicQuality'),
  ceiling?: unknown
) => {
  signal?.throwIfAborted()
  const requestedLevel =
    preference === 'auto'
      ? automaticAudioLevel(ceiling, track.privilege)
      : normalizeNeteaseQuality(preference)
  const startedAt = Date.now()
  const diagnostic = beginAudioDiagnostic({
    kind: 'source',
    trackId: String(track.id),
    source: 'netease',
    phase: 'api',
    requestedLevel
  })
  const enableUNM =
    (store.get('settings.unblockNeteaseMusic.enable') as boolean | undefined) ?? true
  let source = 'netease'

  // 优先使用网易云官方 /song/url/v1，并逐级降低音质。
  const trackInfo =
    excludedSource === 'netease'
      ? { url: '', br: 128000, gain: 0, peak: 1, level: 'standard' }
      : await getAudioSourceFromNetease(track, diagnostic, signal)
  signal?.throwIfAborted()

  // 官方音源不可用时才进入 UNM。UNM 失败会返回 null，不能再直接访问 res.url。
  if (!trackInfo.url && enableUNM) {
    const res = await getAudioSourceFromUnblock(track, excludedSource)
    signal?.throwIfAborted()
    if (res?.url) {
      // UNM 可能返回仅支持 HTTP 的第三方源；Renderer 不再直连，
      // 因此保留原始协议并交由主进程代理处理。
      trackInfo.url = String(res.url)
      source = res.source || 'unblock'
      trackInfo.audioQuality = {
        requested: requestedLevel
      }
    }
  }

  if (!trackInfo.url) {
    log.warn(`[AudioSource] 所有音源均不可用: ${track.id}`)
  }

  trackInfo.source = source
  trackInfo.audioQuality ||= {
    requested: requestedLevel
  }
  if (preference === 'auto') trackInfo.audioQuality.automatic = true
  diagnostic.source = source
  diagnostic.available = Boolean(trackInfo.url)
  diagnostic.phase = trackInfo.url ? 'resolved' : 'unavailable'
  diagnostic.elapsedMs = Date.now() - startedAt
  if (trackInfo.url) {
    const parsed = new URL(trackInfo.url)
    diagnostic.host = parsed.hostname
    const hash = createHash('sha256').update(trackInfo.url).digest('hex')
    const trackId = String(track.id)
    const previous = recentAudioUrlHashes.get(trackId)
    if (previous) diagnostic.urlChanged = previous !== hash
    recentAudioUrlHashes.delete(trackId)
    recentAudioUrlHashes.set(trackId, hash)
    if (recentAudioUrlHashes.size > 32)
      recentAudioUrlHashes.delete(recentAudioUrlHashes.keys().next().value!)
  }
  return trackInfo
}

export const getTrackDetail = (ids: string, signal?: AbortSignal) => {
  return request({
    url: '/song/detail',
    method: 'get',
    params: { ids },
    signal
  })
}

export const getAudioSourceFromUnblock = async (track: any, excludedSource = '') => {
  const source = (store.get('settings.unblockNeteaseMusic.source') as string) || ''
  const sourceList = (
    source
      ? source.split(',').map((s) => s.trim().toLowerCase())
      : ['bodian', 'kuwo', 'kugou', 'ytdlp', 'qq', 'bilibili', 'pyncmd', 'migu']
  ).filter((candidate) => candidate !== excludedSource)
  if (!sourceList.length) return null

  const qqCookie = (store.get('settings.unblockNeteaseMusic.qqCookie') as string) || ''
  const jooxCookie = store.get('settings.unblockNeteaseMusic.jooxCookie') as string
  const enableFlac = store.get('settings.unblockNeteaseMusic.enableFlac') as boolean
  const orderFirst = store.get('settings.unblockNeteaseMusic.orderFirst') as boolean

  process.env.ENABLE_LOCAL_VIP = 'true'
  process.env.QQ_COOKIE = qqCookie || ''
  process.env.JOOX_COOKIE = jooxCookie || ''
  process.env.ENABLE_FLAC = enableFlac ? 'true' : 'false'
  process.env.FOLLOW_SOURCE_ORDER = orderFirst ? 'true' : 'false'

  const proxy = store.get('settings.proxy') as { type: 0 | 1 | 2; address: string; port: string }
  const map = { 1: 'http', 2: 'https' }
  const url =
    proxy && proxy.type !== 0 ? `${map[proxy.type]}://${proxy.address}:${proxy.port}` : null

  global.proxy = url

  return matchVerifiedUnblock(track, sourceList).catch((error) => {
    log.warn('[AudioSource] UNM lookup failed', { code: audioFailureCode(error) })
    return null
  })
}

export const deleteExcessCache = async (deleteAll = false): Promise<boolean> => {
  const tracks = Cache.get(CacheAPIs.LocalMusic, { sql: "type = 'online'" })

  const directory =
    (store.get('settings.autoCacheTrack.path') as string) ||
    path.join(app.getPath('userData'), 'audioCache')
  const limit = deleteAll ? 0 : cacheByteLimit(store.get('settings.autoCacheTrack.sizeLimit'))
  if (!Number.isFinite(limit)) return true
  const managed = tracks.songs.filter((item: any) => isManagedCacheTrack(item, directory))
  let remaining = managed.reduce((total: number, song: any) => total + (Number(song.size) || 0), 0)
  if (!deleteAll && remaining <= limit) return true
  if (!deleteAll) managed.sort((a: any, b: any) => a.insertTime - b.insertTime)

  let success = true
  for (const song of managed) {
    if (!deleteAll && remaining <= limit) break
    try {
      await fs.promises.rm(song.url, { force: true })
      // A refresh can finish during unlink. Never delete its new row by the old song ID.
      const current = Cache.get(CacheAPIs.Track, { ids: String(song.id) })?.songs?.[0]
      if (current?.url === song.url && isManagedCacheTrack(current, directory)) {
        db.delete(Tables.Track, song.id)
      }
      remaining -= Number(song.size) || 0
    } catch (error) {
      success = false
      log.error('删除歌曲缓存失败', song.id, error)
    }
  }
  return success
}

export const formatTime = (time: number, rate: number = 1000) => {
  const totalSeconds = time / rate
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds - minutes * 60
  let secondsStr = seconds.toFixed(1)
  if (seconds < 10 && secondsStr.length < 4) {
    secondsStr = '0' + secondsStr
  }

  const minutesStr = String(minutes).padStart(2, '0')
  return `[${minutesStr}:${secondsStr}]`
}

export const cleanFontName = (fontName: string) => {
  return fontName
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\./, '')
}

export const createWorker = (name: string) => {
  const workerPath = path.join(__dirname, `workers/${name}.js`)
  const worker = new Worker(workerPath)

  worker.on('error', (error) => log.error(`[Worker ${name}] error: `, error))
  worker.on('exit', (code) => log.info(`[Worker ${name}] exited with code ${code}`))

  return worker
}
