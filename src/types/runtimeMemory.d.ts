/** Numeric-only lightweight sample. Working-set sums may count shared pages more than once. */
export type RuntimeMemorySample = {
  sampledAt: number
  platform: string
  mainPid: number
  mainWorkingSetMiB: number | null
  mainPrivateMiB: number | null
  desktopLyricsCount: number
  desktopLyricsWorkingSetMiB: number | null
  gpuWorkingSetMiB: number | null
  otherWorkingSetMiB: number | null
  appWorkingSetMiB: number | null
  processCount: number
}

export type MemoryAction = 'start' | 'stop' | 'clear'
export type MemoryRecording = { active: boolean; history: RuntimeMemorySample[] }
export type RuntimeMemoryReport = RuntimeMemorySample & { recording?: MemoryRecording }
