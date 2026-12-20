export const VIDEO_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]
type VideoState = { quality: number; speed: number; positions: Record<string, number> }
const storageKey = (account: string) => 'vutron.video.v1.' + account

export function readVideoState(account: string): VideoState {
  let raw: Partial<VideoState> = {}
  try {
    raw = JSON.parse(localStorage.getItem(storageKey(account)) || '{}') || {}
  } catch {
    /* optional */
  }
  return {
    quality: Number.isInteger(raw.quality) && Number(raw.quality) > 0 ? Number(raw.quality) : 1080,
    speed: VIDEO_SPEEDS.includes(Number(raw.speed)) ? Number(raw.speed) : 1,
    positions: Object.fromEntries(
      Object.entries(raw.positions || {})
        .filter(([key, value]) => /^(video|mv):/.test(key) && Number.isFinite(value) && value > 0)
        .slice(-100)
    )
  }
}

export function saveVideoState(
  account: string,
  state: VideoState,
  key: string,
  seconds: number,
  duration: number
) {
  if (Number.isFinite(duration) && duration > 0 && Number.isFinite(seconds)) {
    delete state.positions[key]
    if (seconds >= 3 && seconds < duration - 5) state.positions[key] = Math.floor(seconds)
    state.positions = Object.fromEntries(Object.entries(state.positions).slice(-100))
  }
  try {
    localStorage.setItem(storageKey(account), JSON.stringify(state))
  } catch {
    /* storage full */
  }
}
