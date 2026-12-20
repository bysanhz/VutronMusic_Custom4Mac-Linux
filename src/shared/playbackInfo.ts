export const AUDIO_LEVELS = [
  'standard',
  'higher',
  'exhigh',
  'lossless',
  'hires',
  'jyeffect',
  'vivid',
  'sky',
  'jymaster'
] as const
export type AudioLevel = (typeof AUDIO_LEVELS)[number]
export type AudioPreference = AudioLevel | 'auto'
export type AudioQuality = {
  automatic?: boolean
  fallback?: 'permission' | 'unavailable' | 'returned'
  requested?: AudioLevel
  actual?: AudioLevel
  format?: string
  bitrate?: number
  sampleRate?: number
  bitDepth?: number
}

export const audioLevel = (value: unknown): AudioLevel | undefined =>
  AUDIO_LEVELS.includes(value as AudioLevel) ? (value as AudioLevel) : undefined

/** Only use explicit level names. Bitrate alone cannot distinguish spatial and lossless formats. */
export const automaticAudioLevel = (
  ceiling: unknown,
  privilege?: Record<string, unknown>
): AudioLevel => {
  const caps = [ceiling, privilege?.playMaxBrLevel, privilege?.maxBrLevel].map(audioLevel)
  return AUDIO_LEVELS[
    Math.min(...caps.map((cap) => (cap ? AUDIO_LEVELS.indexOf(cap) : AUDIO_LEVELS.length - 1)))
  ]
}

export const audioQualityFromResponse = (requested: unknown, item: any): AudioQuality => ({
  requested: audioLevel(requested),
  actual: audioLevel(item?.level),
  format:
    typeof item?.type === 'string' && /^[a-z0-9]{2,8}$/i.test(item.type)
      ? item.type.toUpperCase()
      : undefined,
  bitrate: positiveNumber(item?.br),
  sampleRate: positiveNumber(item?.sr),
  bitDepth: positiveNumber(item?.bitDepth)
})

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

export const playbackInfo = (track: any) => {
  const quality: AudioQuality = track?.audioQuality || {}
  const actual = audioLevel(quality.actual)
  const requested = audioLevel(quality.requested)
  const rawSource = String(track?.source || '')
  const source =
    track?.type === 'local' || rawSource === 'localTrack'
      ? 'local'
      : track?.cache
        ? 'cache'
        : track?.type === 'stream'
          ? 'stream'
          : rawSource === 'netease'
            ? 'netease'
            : rawSource
              ? 'alternative'
              : 'unknown'
  // A bitrate or the user's preferred setting cannot establish lossless / Hi-Res quality.
  return {
    source,
    provider:
      /^[a-z][a-z0-9_-]{0,30}$/i.test(rawSource) && !['netease', 'localTrack'].includes(rawSource)
        ? rawSource
        : '',
    actual,
    requested,
    automatic: quality.automatic === true,
    fallback: quality.fallback,
    substituted: Boolean(actual && requested && actual !== requested),
    format:
      typeof quality.format === 'string' && /^[a-z0-9]{2,8}$/i.test(quality.format)
        ? quality.format.toUpperCase()
        : '',
    bitrate: positiveNumber(quality.bitrate),
    sampleRate: positiveNumber(quality.sampleRate),
    bitDepth: positiveNumber(quality.bitDepth)
  }
}
