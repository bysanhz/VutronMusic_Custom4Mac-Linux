import { playbackInfo, type AudioQuality } from '../../shared/playbackInfo'
import { parseFile } from 'music-metadata'
import { audioIdentityMismatch, type AudioIdentity } from '../../shared/audioIdentity'

export const metadataIdentity = (metadata: {
  common: { title?: string; artists?: string[]; artist?: string }
  format: { duration?: number }
}): AudioIdentity => ({
  name: metadata.common.title,
  artists: (
    metadata.common.artists || (metadata.common.artist ? [metadata.common.artist] : [])
  ).map((name) => ({ name })),
  duration: Number(metadata.format.duration) * 1000
})

export const cachedAudioQuality = (
  quality: AudioQuality | undefined,
  format: {
    codec?: string
    container?: string
    sampleRate?: number
    bitrate?: number
    bitsPerSample?: number
  }
): AudioQuality => {
  const info = playbackInfo({ audioQuality: quality })
  const codec = format.codec || format.container || ''
  return {
    actual: info.actual,
    requested: info.requested,
    automatic: info.automatic,
    fallback: ['returned', 'permission', 'unavailable'].includes(info.fallback || '')
      ? info.fallback
      : undefined,
    format: info.format || (/^[a-z0-9]{2,8}$/i.test(codec) ? codec.toUpperCase() : undefined),
    sampleRate: format.sampleRate || info.sampleRate,
    bitDepth: format.bitsPerSample || info.bitDepth,
    bitrate: info.bitrate || format.bitrate
  }
}

/** Validate legacy cache bytes without trusting their filename or rewritten catalog metadata. */
export const cachedAudioMismatch = async (track: any): Promise<string | null> => {
  try {
    const metadata = await parseFile(track.url, { skipCovers: true })
    const mismatch = audioIdentityMismatch(track, metadataIdentity(metadata), false)
    if (!mismatch) track.audioQuality = cachedAudioQuality(track.audioQuality, metadata.format)
    return mismatch
  } catch {
    return 'cache_metadata_unavailable'
  }
}
