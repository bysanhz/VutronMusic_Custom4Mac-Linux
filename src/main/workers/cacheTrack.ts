import { parentPort as cachePort } from 'node:worker_threads'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { fileTypeFromBuffer } from 'file-type'
import { downloadPublicBuffer, downloadPublicFile } from '../security/workerHttp'
import { resizeCover } from '../utils/resizeCover'
import { parseFile } from 'music-metadata'
import { audioIdentityMismatch } from '../../shared/audioIdentity'
import { cachedAudioQuality, metadataIdentity } from '../utils/cachedAudioIdentity'

// TagLib's in-memory transformations hold multiple copies of a track.
const MAX_TAG_EDIT_BYTES = 16 * 1024 * 1024
const MAX_AUDIO_CACHE_BYTES = 1536 * 1024 * 1024
const MAX_COVER_BYTES = 20 * 1024 * 1024
const SAFE_AUDIO_EXTENSIONS = new Set([
  'mp3',
  'ogg',
  'wav',
  'flac',
  'm4a',
  'aac',
  'mp4',
  'opus',
  'aiff',
  'aif',
  'alac'
])

const normalizeContentType = (value: string) =>
  String(value || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase()

const looksLikeTextPayload = (buffer: Buffer) => {
  const prefix = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart()
  const lower = prefix.toLowerCase()
  return (
    lower.startsWith('<!doctype html') ||
    lower.startsWith('<html') ||
    lower.startsWith('<?xml') ||
    lower.startsWith('{') ||
    lower.startsWith('[')
  )
}

const validateAudioPayload = async (buffer: Buffer, contentType: string) => {
  if (!buffer.length) {
    throw new Error('音频缓存响应为空')
  }

  const normalizedType = normalizeContentType(contentType)
  if (
    normalizedType.startsWith('text/') ||
    normalizedType === 'application/json' ||
    normalizedType === 'application/xml' ||
    looksLikeTextPayload(buffer)
  ) {
    throw new Error(`音频缓存收到非音频响应: content-type=${normalizedType}, size=${buffer.length}`)
  }

  const detected = await fileTypeFromBuffer(buffer)
  if (detected && !SAFE_AUDIO_EXTENSIONS.has(detected.ext.toLowerCase())) {
    throw new Error(
      `音频缓存文件类型不受支持: ${detected.mime} (.${detected.ext}), size=${buffer.length}`
    )
  }

  const declaredAudio =
    normalizedType.startsWith('audio/') ||
    normalizedType === 'video/mp4' ||
    normalizedType === 'application/ogg' ||
    normalizedType === 'application/octet-stream'

  if (!detected && !declaredAudio) {
    throw new Error(`无法确认缓存响应为音频: content-type=${normalizedType}, size=${buffer.length}`)
  }

  return detected?.mime || normalizedType
}

const getFilePath = (
  track: Record<string, any>,
  url: URL,
  contentType: string,
  audioCachePath: string
) => {
  const typeMap: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
    'audio/x-m4a': 'm4a',
    'audio/m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/mp4': 'mp4',
    'audio/opus': 'opus',
    'audio/aiff': 'aiff'
  }

  const normalizedContentType = contentType.split(';')[0].trim().toLowerCase()
  let extension = typeMap[normalizedContentType] || 'mp3'
  if (url.pathname) {
    const urlExtension = extname(url.pathname).toLowerCase().slice(1)
    if (SAFE_AUDIO_EXTENSIONS.has(urlExtension)) extension = urlExtension
  }

  const id = String(track.id || 'track').replace(/[^a-zA-Z0-9_-]/g, '_')
  const bitrate = String(track.br ?? 320000).replace(/[^0-9]/g, '') || '320000'
  return join(audioCachePath, `${id}-${bitrate}-${randomUUID()}.${extension}`)
}

const getPic = async (value: string): Promise<{ pic: Buffer; format: string }> => {
  const url = new URL(value)
  url.searchParams.set('param', '1024y1024')
  const result = await downloadPublicBuffer(url, { maxBytes: MAX_COVER_BYTES })
  return {
    pic: result.buffer,
    format: result.contentType
  }
}

const updateMetadata = async (audioBuffer: Buffer, track: Record<string, any>) => {
  const { readTags, applyTags, replacePictureByType } = await import('taglib-wasm')
  const tags = await readTags(audioBuffer)

  const newTags = {
    ...tags,
    title: tags.title || track.name,
    album: tags.album || track.al?.name || track.album?.name || track.album,
    artist: tags.artist || ((track.ar || track.artists)?.[0]?.name ?? 'Unknown Artist')
  }

  const modifiedTagBuffer = await applyTags(audioBuffer, newTags)
  const coverUrl = track.al?.picUrl || track.album?.picUrl
  if (!coverUrl) return modifiedTagBuffer

  const image = await getPic(coverUrl)
  const resized = await resizeCover(image.pic, image.format)

  return await replacePictureByType(modifiedTagBuffer, {
    mimeType: resized.format,
    data: resized.pic,
    type: 3
  })
}

const runCacheTask = async (track: Record<string, any>, url: string, audioCachePath: string) => {
  const temp = join(audioCachePath, '.' + randomUUID() + '.part')
  try {
    const audio = await downloadPublicFile(url, temp, {
      maxBytes: MAX_AUDIO_CACHE_BYTES,
      timeoutMs: 60_000
    })
    const header = Buffer.alloc(Math.min(audio.size, 64 * 1024))
    const file = await fs.promises.open(temp, 'r')
    try {
      await file.read(header, 0, header.length, 0)
    } finally {
      await file.close()
    }
    const contentType = await validateAudioPayload(header, audio.contentType)
    const metadata = await parseFile(temp, { skipCovers: true })
    const mismatch = audioIdentityMismatch(track, metadataIdentity(metadata), false)
    if (mismatch) throw new Error('AUDIO_IDENTITY_' + mismatch.toUpperCase())
    const audioQuality = cachedAudioQuality(track.audioQuality, metadata.format)
    track.br = audioQuality.bitrate
    const filePath = getFilePath(track, new URL(audio.url), contentType, audioCachePath)
    if (audio.size <= MAX_TAG_EDIT_BYTES) {
      // A missing cover or an unsupported tag format must not discard playable bytes.
      const tagged = await updateMetadata(await fs.promises.readFile(temp), track).catch(() => null)
      if (tagged?.length) await fs.promises.writeFile(temp, tagged)
    }
    const { size } = await fs.promises.stat(temp)
    await fs.promises.rename(temp, filePath)
    return {
      ...track,
      type: 'online',
      audioQuality,
      size,
      url: filePath,
      cache: true,
      insertTime: Date.now()
    }
  } finally {
    await fs.promises.rm(temp, { force: true })
  }
}

type CacheTask = {
  taskId?: string
  type: 'task'
  __taskRevision?: number
  track: Record<string, any>
  url: string
  audioCachePath: string
}

const taskQueue: CacheTask[] = []
const queuedTaskKeys = new Set<string>()
let running = false
let quitRequested = false
let lastTaskRevision = 0

const getTaskKey = (task: CacheTask) =>
  task.taskId || `${String(task.track?.id || 'track')}::${task.url}`

const notifyFinishedWhenIdle = () => {
  if (!running && taskQueue.length === 0) {
    cachePort?.postMessage(
      quitRequested ? { type: 'finished' } : { type: 'idle', revision: lastTaskRevision }
    )
  }
}

async function processQueue() {
  if (running || taskQueue.length === 0) {
    notifyFinishedWhenIdle()
    return
  }

  running = true
  const task = taskQueue.shift()!

  try {
    const result = await runCacheTask(task.track, task.url, task.audioCachePath)
    cachePort?.postMessage({ type: 'task-done', taskId: task.taskId, data: result })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(
      `[Worker cacheTrack] skipped track ${String(task.track?.id || 'unknown')}: ${message}`
    )
    cachePort?.postMessage({
      type: 'task-error',
      taskId: task.taskId,
      data: { trackId: task.track?.id, message }
    })
  } finally {
    queuedTaskKeys.delete(getTaskKey(task))
    running = false
    void processQueue()
  }
}

cachePort?.on('message', (data: CacheTask | { type: 'quit' }) => {
  try {
    if (data.type === 'task') {
      if (quitRequested) return
      lastTaskRevision = data.__taskRevision ?? lastTaskRevision
      const taskKey = getTaskKey(data)
      if (queuedTaskKeys.has(taskKey)) return
      queuedTaskKeys.add(taskKey)
      taskQueue.push(data)
      void processQueue()
    } else {
      quitRequested = true
      notifyFinishedWhenIdle()
    }
  } catch (error) {
    console.error('[Worker cacheTrack] message handler error:', error)
  }
})
