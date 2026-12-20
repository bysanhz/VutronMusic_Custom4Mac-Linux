import { IncrementalSnapshotStorage } from './incrementalSnapshotStorage'
import { ref } from 'vue'
import type { ScrobbleParams } from '../api/track'

export type NeteaseListenEntryStatus = 'pending' | 'sending' | 'accepted'

export type NeteaseListenEntry = {
  id: string
  accountId: string
  sessionId: string
  dateKey: string
  startedAt: number
  endedAt: number
  seconds: number
  confirmedByPeriod: Record<string, number>
  /** A pre-upload DAILY report window. Missing on historical/unanchored receipts. */
  reportWindowId?: string
  reportAttemptedAt?: number
  /** @deprecated 兼容 v3 早期账本；新代码按报表周期分别确认。 */
  confirmedSeconds: number
  status: NeteaseListenEntryStatus
  params: ScrobbleParams
  createdAt: number
  updatedAt: number
  acceptedAt?: number
  /** Transport receipt only; not a per-song NetEase accounting confirmation. */
  uploadEvidence?: {
    transport: 'ncbl-plv-pld'
    acknowledgedAt: number
    plvReceived: boolean
    pldReceived: boolean
    deduplicated: boolean
  }
  /** Explicit, at-most-once historical resend; network retries retain its token. */
  manualReplayCount?: number
  attempts: number
  nextRetryAt: number
  lastError?: string
}

type ReportObservation = {
  seconds: number
  observedAt: number
  /** Most recent DIFFERENT valid reading, not the previous polling response. */
  previousSeconds?: number
  previousObservedAt?: number
  /** Local receipts present at the daily HTTP snapshot boundary. */
  localAcceptedSeconds?: number
  localUnverifiedSeconds?: number
  requestedAt?: number
}

type DailyReportWindow = {
  id: string
  baselineSeconds: number
  observedAt: number
}

const sanitizeDailyReportWindows = (value: unknown): Record<string, DailyReportWindow> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, window]) =>
        window &&
        typeof window.id === 'string' &&
        window.id &&
        Number.isFinite(window.baselineSeconds) &&
        window.baselineSeconds >= 0 &&
        Number.isFinite(window.observedAt) &&
        window.observedAt > 0
    )
  )
}

type LedgerState = {
  entries: NeteaseListenEntry[]
  dailyReportWindows: Record<string, DailyReportWindow>
  remoteBaselines: Record<string, number>
  remoteObservations: Record<string, ReportObservation>
  /** Report-high-water marks through which the user has dismissed the warning. */
  dismissedReportBaselines: Record<string, number>
}

export type RecordSegmentInput = {
  accountId: string
  sessionId: string
  startedAt: number
  endedAt: number
  seconds: number
  params: ScrobbleParams
}

const STORAGE_KEY = 'vutronmusic-netease-listen-ledger-v3'
let checkpointStorage: IncrementalSnapshotStorage<LedgerState> | null = null
const getCheckpointStorage = () => {
  if (!checkpointStorage || checkpointStorage.backend !== localStorage) {
    checkpointStorage = new IncrementalSnapshotStorage<LedgerState>(localStorage, STORAGE_KEY)
    checkpointStorage.read()
  }
  return checkpointStorage
}

const LEGACY_OUTBOX_KEY = 'vutronmusic-netease-scrobble-outbox-v1'
// Never truncate or age out unverified records. User removal is explicit only.
const PERSIST_INTERVAL_MS = 5000
const MIN_RETRY_MS = 15_000
const MAX_RETRY_MS = 30 * 60_000
const canReadLocalStorage = (): boolean =>
  typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'

const canWriteLocalStorage = (): boolean =>
  canReadLocalStorage() && typeof localStorage.setItem === 'function'

const normalizeAccountId = (value: unknown): string => {
  const accountId = String(value ?? '').trim()
  return accountId && accountId !== '0' ? accountId : 'anonymous'
}

export const localDateKey = (value: number | Date): string => {
  const date = value instanceof Date ? value : new Date(value)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const nextLocalMidnight = (timestamp: number): number => {
  const date = new Date(timestamp)
  date.setHours(24, 0, 0, 0)
  return date.getTime()
}

const createId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

const sanitizeEntry = (value: any): NeteaseListenEntry | null => {
  const seconds = Math.max(0, Number(value?.seconds) || 0)
  const trackId = Number(value?.params?.id)
  if (!value?.id || !value?.sessionId || seconds <= 0 || !Number.isFinite(trackId)) return null

  const status: NeteaseListenEntryStatus =
    value.status === 'accepted' ? 'accepted' : value.status === 'sending' ? 'pending' : 'pending'
  const confirmedSeconds = Math.min(seconds, Math.max(0, Number(value.confirmedSeconds) || 0))
  const confirmedByPeriod =
    value.confirmedByPeriod && typeof value.confirmedByPeriod === 'object'
      ? Object.fromEntries(
          Object.entries(value.confirmedByPeriod).map(([key, amount]) => [
            key,
            Math.min(seconds, Math.max(0, Number(amount) || 0))
          ])
        )
      : {}
  const startedAt = Number(value.startedAt) || Number(value.createdAt) || Date.now()
  const endedAt = Math.max(startedAt, Number(value.endedAt) || startedAt)

  return {
    ...value,
    accountId: normalizeAccountId(value.accountId),
    dateKey: String(value.dateKey || localDateKey(startedAt)),
    startedAt,
    endedAt,
    seconds,
    confirmedByPeriod,
    confirmedSeconds,
    reportWindowId: typeof value.reportWindowId === 'string' ? value.reportWindowId : undefined,
    reportAttemptedAt:
      Number.isFinite(value.reportAttemptedAt) && value.reportAttemptedAt > 0
        ? value.reportAttemptedAt
        : undefined,
    status,
    params: {
      ...value.params,
      time: seconds,
      segmentId:
        Number(value.manualReplayCount) === 1 &&
        typeof value.params.segmentId === 'string' &&
        value.params.segmentId.startsWith(`replay:${value.id}:`)
          ? value.params.segmentId
          : String(value.id)
    },
    createdAt: Number(value.createdAt) || startedAt,
    updatedAt: Number(value.updatedAt) || endedAt,
    attempts: Math.max(0, Number(value.attempts) || 0),
    nextRetryAt: Math.max(0, Number(value.nextRetryAt) || 0)
  }
}

let localStorageCorrupted = false
let persistenceFailures = 0
let lastPersistenceFailureAt = 0
let backupReady = false
let backupRecoveryEntries = 0
let backupStatusListenerInstalled = false
let lastBackupAcknowledgedAt = 0

const readState = (): LedgerState => {
  if (!canReadLocalStorage())
    return {
      entries: [],
      dailyReportWindows: {},
      remoteBaselines: {},
      remoteObservations: {},
      dismissedReportBaselines: {}
    }
  try {
    const stored = getCheckpointStorage().read() || ({} as Partial<LedgerState>)
    return {
      entries: Array.isArray(stored.entries)
        ? stored.entries.map(sanitizeEntry).filter(Boolean)
        : [],
      dailyReportWindows: sanitizeDailyReportWindows(stored.dailyReportWindows),
      remoteBaselines:
        stored.remoteBaselines && typeof stored.remoteBaselines === 'object'
          ? stored.remoteBaselines
          : {},
      remoteObservations:
        stored.remoteObservations && typeof stored.remoteObservations === 'object'
          ? stored.remoteObservations
          : {},
      dismissedReportBaselines:
        stored.dismissedReportBaselines && typeof stored.dismissedReportBaselines === 'object'
          ? stored.dismissedReportBaselines
          : {}
    } as LedgerState
  } catch {
    localStorageCorrupted = true
    return {
      entries: [],
      dailyReportWindows: {},
      remoteBaselines: {},
      remoteObservations: {},
      dismissedReportBaselines: {}
    }
  }
}

const state = readState()
export const neteaseListenEntries = ref<NeteaseListenEntry[]>(state.entries)
export const activeNeteaseListenAccountId = ref('anonymous')
export const provisionalNeteaseListen = ref({
  accountId: 'anonymous',
  startedAt: 0,
  endedAt: 0,
  seconds: 0,
  segments: [] as Array<{ startedAt: number; endedAt: number; seconds: number }>,
  eligible: false
})

let dailyReportWindows = state.dailyReportWindows
const dailyAuditRevision = ref(0)
let remoteBaselines = state.remoteBaselines
let remoteObservations = state.remoteObservations
let dismissedReportBaselines = state.dismissedReportBaselines
let lastPersistAt = 0
let legacyMigrationAttempted = false

export const hasNeteaseListenReportBaseline = (accountId: unknown, periodKey: string): boolean =>
  Number.isFinite(Number(remoteBaselines[`${normalizeAccountId(accountId)}:${periodKey}`]))

/**
 * Keep every unresolved entry, including historical upload receipts. Neither
 * aggregate report matching nor elapsed time is a per-song cloud acknowledgement.
 */
const pruneEntries = (entries: NeteaseListenEntry[]): NeteaseListenEntry[] => entries

export const flushNeteaseListenLedger = (force = false): void => {
  const now = Date.now()
  if (!force && now - lastPersistAt < PERSIST_INTERVAL_MS) return
  neteaseListenEntries.value = pruneEntries(neteaseListenEntries.value)
  const snapshot: LedgerState = {
    entries: neteaseListenEntries.value,
    dailyReportWindows,
    remoteBaselines,
    remoteObservations,
    dismissedReportBaselines
  }
  // Vue ref() wraps entries in reactive Proxies. Electron IPC rejects Proxies
  // (DataCloneError), while JSON serialization unwraps them to plain values.
  // Serialize once for both localStorage and the main-process mirror.
  let serialized: string
  try {
    serialized = JSON.stringify(snapshot)
  } catch (error) {
    persistenceFailures += 1
    lastPersistenceFailureAt = now
    console.warn('[NetEaseListenLedger] 序列化本机听歌账本失败：', error)
    return
  }
  let persisted = false
  if (canWriteLocalStorage() && !localStorageCorrupted) {
    try {
      getCheckpointStorage().write(JSON.parse(serialized) as LedgerState)
      persisted = true
    } catch (error) {
      persistenceFailures += 1
      lastPersistenceFailureAt = now
      console.warn('[NetEaseListenLedger] 保存本机听歌账本失败：', error)
    }
  }
  // The main-process disk mirror is independent of Chromium localStorage quota.
  // The first read from this mirror MUST complete before it may be overwritten.
  if (backupReady && typeof window !== 'undefined' && window.mainApi?.send) {
    try {
      window.mainApi.send('listen-ledger-snapshot', JSON.parse(serialized) as LedgerState)
      persisted = true
    } catch (error) {
      persistenceFailures += 1
      lastPersistenceFailureAt = now
      console.warn('[NetEaseListenLedger] 发送账本备份失败：', error)
    }
  }
  if (!persisted && !localStorageCorrupted && !canWriteLocalStorage()) {
    persistenceFailures += 1
    lastPersistenceFailureAt = now
  }
  if (persisted) lastPersistAt = now
}

/**
 * Recover from the main-process disk mirror before starting playback or retries.
 * Merge by stable segment IDs; never replace a newer local entry with an older
 * backup or lose unique pending/accepted entries from either store.
 */
export const recoverNeteaseListenLedgerBackup = async (): Promise<void> => {
  if (backupReady) return
  if (!backupStatusListenerInstalled && typeof window !== 'undefined' && window.mainApi?.on) {
    window.mainApi.on('listen-ledger-backup-status', (_event, response: { ok?: boolean }) => {
      if (response?.ok === true) {
        lastBackupAcknowledgedAt = Date.now()
      } else {
        persistenceFailures += 1
        lastPersistenceFailureAt = Date.now()
      }
    })
    backupStatusListenerInstalled = true
  }
  let backupReadFailed = false
  try {
    const backup = await (typeof window !== 'undefined'
      ? window.mainApi?.invoke('get-listen-ledger-backup')
      : Promise.resolve(null))
    if (backup && typeof backup === 'object' && Array.isArray(backup.entries)) {
      const merged = new Map(neteaseListenEntries.value.map((entry) => [entry.id, entry]))
      for (const raw of backup.entries) {
        const entry = sanitizeEntry(raw)
        if (!entry) continue
        const existing = merged.get(entry.id)
        if (!existing || entry.updatedAt > existing.updatedAt) {
          merged.set(entry.id, entry)
          if (!existing) backupRecoveryEntries += 1
        }
      }
      neteaseListenEntries.value = [...merged.values()]
      for (const [key, window] of Object.entries(
        sanitizeDailyReportWindows(backup.dailyReportWindows)
      )) {
        if (!dailyReportWindows[key] || window.observedAt > dailyReportWindows[key].observedAt) {
          dailyReportWindows[key] = window
        }
      }
      if (backup.remoteBaselines && typeof backup.remoteBaselines === 'object') {
        const restored = backup.remoteBaselines as Record<string, number>
        for (const [key, value] of Object.entries(restored)) {
          if (!Number.isFinite(Number(value))) continue
          const previous = Number(remoteBaselines[key])
          remoteBaselines[key] = Number.isFinite(previous)
            ? Math.max(previous, Number(value))
            : Number(value)
        }
      }
      if (backup.remoteObservations && typeof backup.remoteObservations === 'object') {
        const restored = backup.remoteObservations as Record<string, ReportObservation>
        for (const [key, value] of Object.entries(restored)) {
          if (
            !Number.isFinite(Number(value?.seconds)) ||
            !Number.isFinite(Number(value?.observedAt))
          ) {
            continue
          }
          if (Number(value.observedAt) > Number(remoteObservations[key]?.observedAt || 0)) {
            remoteObservations[key] = value
          }
        }
      }
      if (backup.dismissedReportBaselines && typeof backup.dismissedReportBaselines === 'object') {
        for (const [key, value] of Object.entries(
          backup.dismissedReportBaselines as Record<string, number>
        )) {
          const acknowledged = Number(value)
          if (!Number.isFinite(acknowledged) || acknowledged < 0) continue
          dismissedReportBaselines[key] = Math.max(
            Number(dismissedReportBaselines[key]) || 0,
            acknowledged
          )
        }
      }
      // A validated backup can recover a damaged localStorage snapshot.
      localStorageCorrupted = false
    }
  } catch (error) {
    backupReadFailed = true
    persistenceFailures += 1
    lastPersistenceFailureAt = Date.now()
    console.warn('[NetEaseListenLedger] 恢复磁盘账本备份失败：', error)
  } finally {
    // Never overwrite a backup we could not read or a damaged local ledger
    // for which no valid backup was found. Both sources remain recoverable.
    backupReady = !backupReadFailed && !localStorageCorrupted
    if (backupReady) flushNeteaseListenLedger(true)
  }
}

const migrateLegacyOutbox = (accountId: string): void => {
  if (legacyMigrationAttempted || accountId === 'anonymous' || !canReadLocalStorage()) {
    return
  }
  legacyMigrationAttempted = true
  try {
    const legacyJobs = JSON.parse(localStorage.getItem(LEGACY_OUTBOX_KEY) || '[]')
    if (!Array.isArray(legacyJobs) || !legacyJobs.length) return
    const entries = [...neteaseListenEntries.value]
    for (const job of legacyJobs) {
      const seconds = Math.max(0, Number(job?.params?.time) || 0)
      const trackId = Number(job?.params?.id)
      if (!job?.id || seconds <= 0 || !Number.isFinite(trackId)) continue
      if (entries.some((entry) => entry.id === String(job.id))) continue
      const createdAt = Number(job.createdAt) || Date.now()
      entries.push({
        id: String(job.id),
        accountId,
        sessionId: `legacy:${job.id}`,
        dateKey: localDateKey(createdAt),
        startedAt: createdAt,
        endedAt: createdAt,
        seconds,
        confirmedByPeriod: {},
        confirmedSeconds: 0,
        status: 'pending',
        params: {
          ...job.params,
          time: seconds,
          playedAt: job.params?.playedAt ?? createdAt,
          segmentId: String(job.id)
        },
        createdAt,
        updatedAt: createdAt,
        attempts: 0,
        nextRetryAt: 0
      })
    }
    neteaseListenEntries.value = entries
    flushNeteaseListenLedger(true)
    if (typeof localStorage.removeItem === 'function') localStorage.removeItem(LEGACY_OUTBOX_KEY)
  } catch (error) {
    console.warn('[NetEaseListenLedger] 迁移旧重试队列失败：', error)
  }
}

export const setActiveNeteaseListenAccount = (accountId: unknown): void => {
  const normalized = normalizeAccountId(accountId)
  activeNeteaseListenAccountId.value = normalized
  migrateLegacyOutbox(normalized)
}

export const setProvisionalNeteaseListen = (input?: {
  accountId: unknown
  startedAt: number
  endedAt: number
  seconds: number
  segments?: Array<{ startedAt: number; endedAt: number; seconds: number }>
  eligible?: boolean
}): void => {
  if (!input || !Number.isFinite(input.seconds) || input.seconds <= 0) {
    provisionalNeteaseListen.value = {
      accountId: activeNeteaseListenAccountId.value,
      startedAt: 0,
      endedAt: 0,
      seconds: 0,
      segments: [],
      eligible: false
    }
    return
  }
  provisionalNeteaseListen.value = {
    accountId: normalizeAccountId(input.accountId),
    startedAt: input.startedAt,
    endedAt: Math.max(input.startedAt, input.endedAt),
    seconds: Math.max(0, input.seconds),
    segments: Array.isArray(input.segments) ? input.segments : [],
    eligible: input.eligible === true
  }
}

export const splitNeteaseListenSegmentByLocalDay = (
  input: RecordSegmentInput
): RecordSegmentInput[] => {
  const startedAt = Math.min(input.startedAt, input.endedAt)
  const endedAt = Math.max(input.startedAt, input.endedAt)
  const wallDuration = Math.max(1, endedAt - startedAt)
  const result: RecordSegmentInput[] = []
  let cursor = startedAt
  let allocatedSeconds = 0

  while (cursor < endedAt) {
    const sliceEnd = Math.min(endedAt, nextLocalMidnight(cursor))
    const isLast = sliceEnd >= endedAt
    const seconds = isLast
      ? Math.max(0, input.seconds - allocatedSeconds)
      : input.seconds * ((sliceEnd - cursor) / wallDuration)
    allocatedSeconds += seconds
    result.push({ ...input, startedAt: cursor, endedAt: sliceEnd, seconds })
    cursor = sliceEnd
  }

  if (!result.length) result.push({ ...input, startedAt, endedAt, seconds: input.seconds })
  return result
}

export const recordNeteaseListenSegment = (input: RecordSegmentInput): NeteaseListenEntry[] => {
  if (!Number.isFinite(input.seconds) || input.seconds <= 0) return []
  const accountId = normalizeAccountId(input.accountId)
  const recorded: NeteaseListenEntry[] = []
  const entries = [...neteaseListenEntries.value]

  for (const slice of splitNeteaseListenSegmentByLocalDay(input)) {
    if (slice.seconds <= 0) continue
    const dateKey = localDateKey(slice.startedAt)
    let entry = entries.find(
      (item) =>
        item.accountId === accountId &&
        // Once an upload has been attempted, its event times and duration
        // must remain immutable for PLV/PLD partial-retry idempotency.
        item.sessionId === slice.sessionId &&
        item.dateKey === dateKey &&
        item.status === 'pending' &&
        item.attempts === 0 &&
        item.nextRetryAt === 0 &&
        !item.manualReplayCount
    )

    if (entry) {
      const nextSeconds = entry.seconds + slice.seconds
      entry = {
        ...entry,
        endedAt: Math.max(entry.endedAt, slice.endedAt),
        seconds: nextSeconds,
        updatedAt: Date.now(),
        params: { ...entry.params, time: nextSeconds }
      }
      entries.splice(
        entries.findIndex((item) => item.id === entry!.id),
        1,
        entry
      )
    } else {
      const id = createId()
      const now = Date.now()
      entry = {
        id,
        accountId,
        sessionId: slice.sessionId,
        dateKey,
        startedAt: slice.startedAt,
        endedAt: slice.endedAt,
        seconds: slice.seconds,
        confirmedByPeriod: {},
        confirmedSeconds: 0,
        reportWindowId: dailyReportWindows[`${accountId}:today:${dateKey}`]?.id,
        status: 'pending',
        params: {
          ...slice.params,
          time: slice.seconds,
          playedAt: slice.startedAt,
          segmentId: id
        },
        createdAt: now,
        updatedAt: now,
        attempts: 0,
        nextRetryAt: 0
      }
      entries.push(entry)
    }
    recorded.push(entry)
  }

  neteaseListenEntries.value = entries
  // Durable sync commit at every valid checkpoint; never defer the first write.
  flushNeteaseListenLedger(true)
  return recorded
}

export const hasNeteaseDailyReportWindow = (accountId: unknown, dateKey: string): boolean =>
  Boolean(dailyReportWindows[`${normalizeAccountId(accountId)}:today:${dateKey}`])

/** Attach a baseline BEFORE the first transport attempt, never on a receipt/retry. */
export const prepareNeteaseListenReportBatch = (entryIds: string[]): void => {
  const selected = new Set(entryIds)
  let changed = false
  neteaseListenEntries.value = neteaseListenEntries.value.map((entry) => {
    if (
      !selected.has(entry.id) ||
      entry.status === 'accepted' ||
      entry.attempts > 0 ||
      entry.reportAttemptedAt ||
      entry.uploadEvidence ||
      entry.manualReplayCount
    )
      return entry
    const window = dailyReportWindows[`${entry.accountId}:today:${entry.dateKey}`]
    changed = true
    return {
      ...entry,
      reportWindowId: window?.id,
      reportAttemptedAt: Date.now(),
      updatedAt: Date.now()
    }
  })
  if (changed) flushNeteaseListenLedger(true)
}

/** Historical receipts without a pre-upload window must not consume new report growth. */
export const getNeteaseUnmatchedListenSeconds = (
  accountId: unknown,
  start: number,
  end: number,
  periodKey: string
): number =>
  neteaseListenEntries.value.reduce(
    (total, entry) =>
      entry.accountId === normalizeAccountId(accountId) &&
      entry.status === 'accepted' &&
      (!entry.reportWindowId ||
        dailyReportWindows[`${entry.accountId}:today:${entry.dateKey}`]?.id !==
          entry.reportWindowId) &&
      overlapsRange(entry, start, end)
        ? total + Math.max(0, entry.seconds - (Number(entry.confirmedByPeriod[periodKey]) || 0))
        : total,
    0
  )

export const claimPendingNeteaseListenEntries = (options: {
  accountId: unknown
  sessionId?: string
  excludeSessionId?: string
  entryIds?: string[]
  force?: boolean
}): NeteaseListenEntry[] => {
  const accountId = normalizeAccountId(options.accountId)
  const now = Date.now()
  const claimed: NeteaseListenEntry[] = []
  const selectedIds = options.entryIds ? new Set(options.entryIds) : null
  neteaseListenEntries.value = neteaseListenEntries.value.map((entry) => {
    const eligible =
      entry.accountId === accountId &&
      entry.status === 'pending' &&
      (!selectedIds || selectedIds.has(entry.id)) &&
      (!options.sessionId || entry.sessionId === options.sessionId) &&
      (!options.excludeSessionId || entry.sessionId !== options.excludeSessionId) &&
      (options.force || entry.nextRetryAt <= now)
    if (!eligible) return entry
    const next = { ...entry, status: 'sending' as const, updatedAt: now }
    claimed.push(next)
    return next
  })
  if (claimed.length) flushNeteaseListenLedger(true)
  return claimed
}

export const markNeteaseListenEntryAccepted = (
  entryId: string,
  evidence?: NeteaseListenEntry['uploadEvidence']
): void => {
  const now = Date.now()
  neteaseListenEntries.value = neteaseListenEntries.value.map((entry) =>
    entry.id === entryId
      ? {
          ...entry,
          status: 'accepted',
          acceptedAt: now,
          updatedAt: now,
          uploadEvidence: evidence ?? entry.uploadEvidence,
          lastError: undefined
        }
      : entry
  )
  flushNeteaseListenLedger(true)
}

export const markNeteaseListenEntryFailed = (entryId: string, error: unknown): void => {
  const now = Date.now()
  neteaseListenEntries.value = neteaseListenEntries.value.map((entry) => {
    if (entry.id !== entryId) return entry
    const attempts = entry.attempts + 1
    const retryDelay = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.min(attempts - 1, 7))
    return {
      ...entry,
      status: 'pending',
      attempts,
      nextRetryAt: now + retryDelay,
      updatedAt: now,
      lastError: error instanceof Error ? error.message : String(error || 'unknown error')
    }
  })
  flushNeteaseListenLedger(true)
}

const overlapsRange = (entry: { startedAt: number; endedAt: number }, start: number, end: number) =>
  Math.max(entry.endedAt, entry.startedAt + 1) > start && entry.startedAt <= end

/** Discard accepted local backlog without touching unsent, provisional or other-account listens. */
export const clearAcceptedNeteaseListenEntries = (options: {
  accountId: unknown
  rangeStart: number
  rangeEnd: number
  periodKey: string
}): number => {
  const accountId = normalizeAccountId(options.accountId)
  const clearedWindows = new Set<string>()
  let cleared = 0
  neteaseListenEntries.value = neteaseListenEntries.value.filter((entry) => {
    const selected =
      entry.accountId === accountId &&
      entry.status === 'accepted' &&
      overlapsRange(entry, options.rangeStart, options.rangeEnd) &&
      entry.seconds > (Number(entry.confirmedByPeriod?.[options.periodKey]) || 0)
    if (selected) {
      cleared += 1
      const key = `${entry.accountId}:today:${entry.dateKey}`
      if (entry.reportWindowId === dailyReportWindows[key]?.id) clearedWindows.add(key)
    }
    return !selected
  })
  // Retried and in-flight uploads keep their original pre-upload baseline.
  for (const entry of neteaseListenEntries.value) {
    const key = `${entry.accountId}:today:${entry.dateKey}`
    if (
      entry.reportWindowId === dailyReportWindows[key]?.id &&
      (entry.status !== 'pending' || entry.attempts > 0 || entry.reportAttemptedAt)
    ) {
      clearedWindows.delete(key)
    }
  }
  for (const key of clearedWindows) delete dailyReportWindows[key]
  if (cleared > 0) flushNeteaseListenLedger(true)
  return cleared
}

/**
 * Only a deliberate user action can stage a historical replay. A PLV/PLD
 * upload receipt is NOT proof that NetEase counted the duration: replay may
 * double-count it. Never pick the current day, another account, previously
 * confirmed segments, or a segment already replayed once.
 */
const replayableAcceptedEntries = (accountId: unknown, now: number): NeteaseListenEntry[] => {
  const normalized = normalizeAccountId(accountId)
  const today = localDateKey(now)
  const month = today.slice(0, 7)
  return neteaseListenEntries.value.filter((entry) => {
    if (
      entry.accountId !== normalized ||
      entry.status !== 'accepted' ||
      !entry.dateKey.startsWith(month) ||
      entry.dateKey >= today ||
      (entry.manualReplayCount || 0) > 0 ||
      now - (entry.acceptedAt || entry.updatedAt) < 60 * 60_000
    ) {
      return false
    }
    const dayConfirmed = Number(entry.confirmedByPeriod?.[`today:${entry.dateKey}`]) || 0
    const monthConfirmed = Number(entry.confirmedByPeriod?.[`month:${month}`]) || 0
    // A legacy 'total' credit is aggregate-only evidence. It cannot identify
    // this song or day and must not silently suppress an explicit replay.
    // Day/month partial credit still prevents resending the whole segment.
    return Math.max(dayConfirmed, monthConfirmed) === 0
  })
}

export const getNeteaseHistoricalReplayPreview = (accountId: unknown, now = Date.now()) => {
  const entries = replayableAcceptedEntries(accountId, now)
  return {
    count: entries.length,
    seconds: Math.round(
      entries.reduce((sum, entry) => {
        const dayConfirmed = Number(entry.confirmedByPeriod?.[`today:${entry.dateKey}`]) || 0
        const monthConfirmed =
          Number(entry.confirmedByPeriod?.[`month:${entry.dateKey.slice(0, 7)}`]) || 0
        return sum + Math.max(0, entry.seconds - Math.max(dayConfirmed, monthConfirmed))
      }, 0)
    )
  }
}

/**
 * Diagnose WHY an accepted historical segment is not eligible for a deliberate
 * replay. The UI's month waiting total and replay eligibility have deliberately
 * different rules; expose that distinction without any song/account identifiers.
 */
export const getNeteaseHistoricalReplayDiagnostics = (accountId: unknown, now = Date.now()) => {
  const normalized = normalizeAccountId(accountId)
  const today = localDateKey(now)
  const month = today.slice(0, 7)
  const eligibleIds = new Set(replayableAcceptedEntries(accountId, now).map((entry) => entry.id))
  const summary = {
    awaitingEntries: 0,
    awaitingSeconds: 0,
    eligibleEntries: 0,
    eligibleSeconds: 0,
    partiallyConfirmedEntries: 0,
    aggregateOnlyEntries: 0,
    aggregateOnlySeconds: 0,
    alreadyReplayedEntries: 0,
    tooRecentEntries: 0
  }

  for (const entry of neteaseListenEntries.value) {
    if (
      entry.accountId !== normalized ||
      entry.status !== 'accepted' ||
      !entry.dateKey.startsWith(month) ||
      entry.dateKey >= today
    ) {
      continue
    }
    const monthConfirmed = Number(entry.confirmedByPeriod?.[`month:${month}`]) || 0
    const remaining = Math.max(0, entry.seconds - monthConfirmed)
    if (remaining <= 0) continue

    summary.awaitingEntries += 1
    summary.awaitingSeconds += remaining

    const dayConfirmed = Number(entry.confirmedByPeriod?.[`today:${entry.dateKey}`]) || 0
    const totalConfirmed = Number(entry.confirmedByPeriod?.total) || 0
    if (eligibleIds.has(entry.id)) {
      summary.eligibleEntries += 1
      summary.eligibleSeconds += remaining
      if (totalConfirmed > 0 && dayConfirmed === 0 && monthConfirmed === 0) {
        // Subset of eligible: a previous total-only guess is NOT song-level proof.
        summary.aggregateOnlyEntries += 1
        summary.aggregateOnlySeconds += remaining
      }
    } else if ((entry.manualReplayCount || 0) > 0) {
      summary.alreadyReplayedEntries += 1
    } else if (Math.max(dayConfirmed, monthConfirmed) > 0) {
      summary.partiallyConfirmedEntries += 1
    } else {
      summary.tooRecentEntries += 1
    }
  }

  return {
    ...summary,
    awaitingSeconds: Math.round(summary.awaitingSeconds),
    eligibleSeconds: Math.round(summary.eligibleSeconds),
    aggregateOnlySeconds: Math.round(summary.aggregateOnlySeconds)
  }
}

/**
 * Re-use historical timestamps but issue a new upload id so that the server's
 * persisted receipt does not short-circuit the real upload. Persist BEFORE
 * networking. Normal pending retry will re-use this same token after failures.
 */
export const stageNeteaseHistoricalReplay = (accountId: unknown, now = Date.now()): string[] => {
  const candidates = replayableAcceptedEntries(accountId, now)
  if (!candidates.length) return []
  const candidateIds = new Set(candidates.map((entry) => entry.id))
  neteaseListenEntries.value = neteaseListenEntries.value.map((entry) => {
    if (!candidateIds.has(entry.id)) return entry
    return {
      ...entry,
      status: 'pending' as const,
      manualReplayCount: 1,
      reportWindowId: undefined,
      reportAttemptedAt: undefined,
      params: { ...entry.params, segmentId: `replay:${entry.id}:${createId()}` },
      acceptedAt: undefined,
      attempts: 0,
      nextRetryAt: 0,
      updatedAt: now,
      lastError: undefined
    }
  })
  flushNeteaseListenLedger(true)
  return candidates.map((entry) => entry.id)
}

const secondsInsideRange = (
  segment: { startedAt: number; endedAt: number; seconds: number },
  start: number,
  end: number
): number => {
  if (!overlapsRange(segment, start, end)) return 0
  const duration = Math.max(1, segment.endedAt - segment.startedAt)
  const overlap = Math.max(
    0,
    Math.min(segment.endedAt, end + 1) - Math.max(segment.startedAt, start)
  )
  return Math.max(0, segment.seconds) * Math.min(1, overlap / duration)
}

export const getNeteaseListenLedgerTotals = (
  accountIdValue: unknown,
  start = Number.NEGATIVE_INFINITY,
  end = Number.POSITIVE_INFINITY,
  periodKey = ''
): { pending: number; accepted: number; provisional: number } => {
  const accountId = normalizeAccountId(accountIdValue)
  let pending = 0
  let accepted = 0
  for (const entry of neteaseListenEntries.value) {
    if (entry.accountId !== accountId || !overlapsRange(entry, start, end)) continue
    const confirmed = periodKey
      ? Number(entry.confirmedByPeriod?.[periodKey]) || 0
      : entry.confirmedSeconds
    const remaining = Math.max(0, entry.seconds - confirmed)
    if (entry.status === 'accepted') accepted += remaining
    else pending += remaining
  }

  const provisionalValue = provisionalNeteaseListen.value
  const provisional =
    provisionalValue.accountId !== accountId
      ? 0
      : provisionalValue.segments.length
        ? provisionalValue.segments.reduce(
            (total, segment) => total + secondsInsideRange(segment, start, end),
            0
          )
        : overlapsRange(provisionalValue, start, end)
          ? provisionalValue.seconds
          : 0
  return { pending, accepted, provisional }
}

export const reconcileNeteaseListenReport = (options: {
  accountId: unknown
  periodKey: string
  rangeStart: number
  rangeEnd: number
  remoteSeconds?: number
  /** Only set for a day that has ended in the local time zone. */
  finalizedDay?: boolean
  /** Start of the HTTP snapshot request; late receipts cannot match an older response. */
  requestedAt?: number
}): void => {
  const remoteSeconds = Number(options.remoteSeconds)
  if (!Number.isFinite(remoteSeconds) || remoteSeconds < 0) return
  const accountId = normalizeAccountId(options.accountId)
  const baselineKey = `${accountId}:${options.periodKey}`
  const previous = Number(remoteBaselines[baselineKey])
  // User-selected completion policy: a successful daily upload batch completes
  // once its dated account report grows past the pre-upload baseline. Growth may
  // include other devices and does not establish per-song upstream accounting.
  const entries = [...neteaseListenEntries.value]
  let changed = false
  let windowChanged = false
  const snapshotAt = options.requestedAt ?? Date.now()
  const dateKey = options.periodKey.startsWith('today:') ? options.periodKey.slice(6) : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    const window = dailyReportWindows[baselineKey]
    const members = window
      ? entries.filter(
          (entry) =>
            entry.accountId === accountId &&
            entry.dateKey === dateKey &&
            entry.reportWindowId === window.id
        )
      : []
    const accepted = members.filter((entry) => entry.status === 'accepted')
    // A growing, unsent playback draft must not hold an uploaded batch open.
    // prepareNeteaseListenReportBatch attaches it to the current baseline when
    // it is eventually submitted. In-flight and failed uploads still belong.
    const uploads = members.filter(
      (entry) => entry.status !== 'pending' || entry.reportAttemptedAt || entry.attempts > 0
    )
    const freshReading = !Number.isFinite(previous) || remoteSeconds >= previous
    const ready =
      window &&
      freshReading &&
      snapshotAt >= window.observedAt &&
      accepted.length > 0 &&
      accepted.length === uploads.length &&
      accepted.every((entry) => (entry.acceptedAt || entry.updatedAt) <= snapshotAt)
    const matches = ready && remoteSeconds > window.baselineSeconds
    if (matches) {
      const ids = new Set(accepted.map((entry) => entry.id))
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]
        if (
          !ids.has(entry.id) ||
          (Number(entry.confirmedByPeriod[options.periodKey]) || 0) >= entry.seconds
        )
          continue
        entries[index] = {
          ...entry,
          confirmedByPeriod: { ...entry.confirmedByPeriod, [options.periodKey]: entry.seconds },
          updatedAt: Date.now()
        }
        changed = true
      }
    }
    // Reserved drafts may refresh their baseline before networking starts. Once
    // a transport attempt starts, that baseline is immutable across retries.
    if (
      window &&
      freshReading &&
      snapshotAt >= window.observedAt &&
      members.length > 0 &&
      members.every(
        (entry) => entry.status !== 'accepted' && !entry.reportAttemptedAt && entry.attempts === 0
      ) &&
      window.baselineSeconds !== remoteSeconds
    ) {
      dailyReportWindows = {
        ...dailyReportWindows,
        [baselineKey]: { ...window, baselineSeconds: remoteSeconds, observedAt: snapshotAt }
      }
      windowChanged = true
    }
    const settled = uploads.every(
      (entry) =>
        entry.status === 'accepted' &&
        (matches || (Number(entry.confirmedByPeriod[options.periodKey]) || 0) >= entry.seconds)
    )
    if (
      freshReading &&
      (!window ||
        (snapshotAt >= window.observedAt &&
          settled &&
          (members.length > 0 || window.baselineSeconds !== remoteSeconds)))
    ) {
      dailyReportWindows = {
        ...dailyReportWindows,
        [baselineKey]: { id: createId(), baselineSeconds: remoteSeconds, observedAt: snapshotAt }
      }
      windowChanged = true
    }
  }

  const dayKey = options.periodKey.startsWith('today:') ? options.periodKey.slice(6) : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(dayKey) && remoteSeconds > 0) {
    const acceptedForDay = entries.filter(
      (entry) =>
        entry.accountId === accountId && entry.status === 'accepted' && entry.dateKey === dayKey
    )
    // Legacy receipts without a pre-upload baseline retain the dated-total
    // reconciliation path. Anchored batches must observe growth, even if the
    // unchanged daily total happens to equal this device's uploaded seconds.
    const acceptedIds = new Set(
      acceptedForDay.filter((entry) => !entry.reportWindowId).map((entry) => entry.id)
    )
    const localSeconds = acceptedForDay.reduce((total, entry) => total + entry.seconds, 0)
    // The first read may ALREADY include the day's uploads. Compare the full
    // dated total, including today, instead of waiting for future-song growth.
    // The rounding budget is applied once to the whole day, never per entry.
    const roundingAllowance = options.finalizedDay ? Math.min(120, localSeconds * 0.02) : 60
    const hasUnsettledTransport = entries.some(
      (entry) =>
        entry.accountId === accountId &&
        entry.dateKey === dayKey &&
        entry.status !== 'accepted' &&
        (entry.reportAttemptedAt || entry.attempts > 0)
    )
    if (
      localSeconds > 0 &&
      !hasUnsettledTransport &&
      (!Number.isFinite(previous) || remoteSeconds >= previous) &&
      acceptedForDay.every((entry) => (entry.acceptedAt || entry.updatedAt) <= snapshotAt) &&
      (options.finalizedDay
        ? Math.abs(remoteSeconds - localSeconds) <= roundingAllowance
        : Math.abs(remoteSeconds - localSeconds) < roundingAllowance)
    ) {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]
        if (!acceptedIds.has(entry.id)) continue
        if ((Number(entry.confirmedByPeriod[options.periodKey]) || 0) >= entry.seconds) continue
        entries[index] = {
          ...entry,
          confirmedByPeriod: { ...entry.confirmedByPeriod, [options.periodKey]: entry.seconds },
          updatedAt: Date.now()
        }
        changed = true
      }
    }
  }

  // Mirror a daily batch match into that segment's own month/total views.
  // Preserve existing confirmations from legacy ledgers, but never create
  // new per-entry credit from monthly, weekly or lifetime aggregate growth.
  const month = options.periodKey.startsWith('month:')
    ? options.periodKey.slice(6)
    : /^\d{4}-\d{2}-\d{2}$/.test(dayKey)
      ? dayKey.slice(0, 7)
      : ''
  if (/^\d{4}-\d{2}$/.test(month)) {
    const monthKey = `month:${month}`
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      if (
        entry.accountId !== accountId ||
        entry.status !== 'accepted' ||
        !entry.dateKey.startsWith(month)
      ) {
        continue
      }

      const todayKey = `today:${entry.dateKey}`
      const dailyConfirmed = Number(entry.confirmedByPeriod[todayKey]) || 0
      const monthConfirmed = Number(entry.confirmedByPeriod[monthKey]) || 0
      const totalConfirmed = Number(entry.confirmedByPeriod.total) || 0
      const corroborated = Math.min(entry.seconds, Math.max(dailyConfirmed, monthConfirmed))
      if (
        corroborated <= dailyConfirmed &&
        corroborated <= monthConfirmed &&
        corroborated <= totalConfirmed
      ) {
        continue
      }

      entries[index] = {
        ...entry,
        confirmedByPeriod: {
          ...entry.confirmedByPeriod,
          [todayKey]: Math.max(dailyConfirmed, corroborated),
          [monthKey]: Math.max(monthConfirmed, corroborated),
          total: Math.max(totalConfirmed, corroborated)
        },
        updatedAt: Date.now()
      }
      changed = true
    }
  }
  // Retain the high-water mark for regression diagnostics. A stale rebound
  // must never establish a lower pre-upload baseline for a new batch.
  const nextBaseline = Number.isFinite(previous) ? Math.max(previous, remoteSeconds) : remoteSeconds
  if (changed) neteaseListenEntries.value = entries
  if (changed || nextBaseline !== previous) {
    remoteBaselines = { ...remoteBaselines, [baselineKey]: nextBaseline }
  }
  // Record the latest VALID server reading independently of the historical
  // high-water mark. A stale/corrected report can move backwards: that is a
  // reconciliation warning, not evidence to mark local listens as confirmed.
  const observed = remoteObservations[baselineKey]
  const now = Date.now()
  const readingChanged = !observed || observed.seconds !== remoteSeconds
  const datedEntries = dayKey
    ? entries.filter(
        (entry) =>
          entry.accountId === accountId &&
          entry.dateKey === dayKey &&
          entry.status === 'accepted' &&
          (entry.acceptedAt || entry.updatedAt) <= snapshotAt
      )
    : []
  const localAcceptedSeconds = dayKey
    ? datedEntries.reduce((sum, entry) => sum + entry.seconds, 0)
    : undefined
  const localUnverifiedSeconds = dayKey
    ? datedEntries.reduce(
        (sum, entry) =>
          sum + Math.max(0, entry.seconds - (entry.confirmedByPeriod[options.periodKey] || 0)),
        0
      )
    : undefined
  const observationChanged =
    readingChanged ||
    now - observed.observedAt >= 5 * 60_000 ||
    observed.localAcceptedSeconds !== localAcceptedSeconds ||
    observed.localUnverifiedSeconds !== localUnverifiedSeconds
  if (observationChanged) {
    // Preserve the last *different* reading across identical refreshes and restarts.
    // This reveals whether a smaller discrepancy reflects new monthly report growth.
    const previousSeconds =
      observed && readingChanged ? observed.seconds : observed?.previousSeconds
    const previousObservedAt =
      observed && readingChanged ? observed.observedAt : observed?.previousObservedAt
    remoteObservations = {
      ...remoteObservations,
      [baselineKey]: {
        seconds: remoteSeconds,
        observedAt: now,
        previousSeconds,
        previousObservedAt,
        localAcceptedSeconds,
        localUnverifiedSeconds,
        requestedAt: snapshotAt
      }
    }
  }
  if (observationChanged) dailyAuditRevision.value++
  if (changed || windowChanged || nextBaseline !== previous || observationChanged) {
    flushNeteaseListenLedger(true)
  }
}

/**
 * Report readings and optimistic confirmation baselines are intentionally
 * separate. Never decrement the high-water mark on a transient server rollback,
 * since its rebound could otherwise falsely clear accepted upload receipts.
 */
export const getNeteaseListenReportStatus = (accountIdValue: unknown, periodKey: string) => {
  const key = `${normalizeAccountId(accountIdValue)}:${periodKey}`
  const observed = remoteObservations[key]
  const highWater = Number(remoteBaselines[key])
  const latest = Number(observed?.seconds)
  const previousReading = Number(observed?.previousSeconds)
  const hasPreviousReading =
    observed?.previousSeconds !== undefined &&
    Number.isFinite(previousReading) &&
    previousReading >= 0
  const regressionSeconds =
    observed && Number.isFinite(highWater) && Number.isFinite(latest)
      ? Math.max(0, highWater - latest)
      : 0
  const dismissedThrough = Number(dismissedReportBaselines[key])
  return {
    highWaterSeconds: Number.isFinite(highWater) ? highWater : null,
    latestReportedSeconds: observed && Number.isFinite(latest) ? latest : null,
    lastObservedAt: observed?.observedAt || null,
    previousReportedSeconds: hasPreviousReading ? previousReading : null,
    previousObservedAt:
      hasPreviousReading && Number.isFinite(Number(observed?.previousObservedAt))
        ? observed?.previousObservedAt || null
        : null,
    latestChangeSeconds:
      observed && Number.isFinite(latest) && hasPreviousReading ? latest - previousReading : null,
    regressionSeconds,
    regressionDismissed:
      regressionSeconds > 0 && Number.isFinite(dismissedThrough) && dismissedThrough >= highWater
  }
}

/** Hide the current month's discrepancy without lowering the reconciliation baseline. */
export const dismissNeteaseListenReportRegression = (
  accountIdValue: unknown,
  periodKey: string
): boolean => {
  const status = getNeteaseListenReportStatus(accountIdValue, periodKey)
  if (status.regressionSeconds <= 0 || status.highWaterSeconds === null) return false
  const key = `${normalizeAccountId(accountIdValue)}:${periodKey}`
  dismissedReportBaselines = {
    ...dismissedReportBaselines,
    [key]: status.highWaterSeconds
  }
  flushNeteaseListenLedger(true)
  return true
}

/**
 * Diagnostic-only summary for the current month. Avoids account IDs, song
 * titles, source URLs, auth headers and locally stored error strings.
 *
 * The API receipt ("accepted") is distinct from a verified remote report.
 * Do not infer remote confirmation from the age of an accepted entry.
 */
export const getNeteaseListenSyncDiagnostics = (accountIdValue: unknown) => {
  const accountId = normalizeAccountId(accountIdValue)
  const now = Date.now()
  const today = localDateKey(now)
  const month = today.slice(0, 7)
  let pendingSeconds = 0
  let acceptedSeconds = 0
  let pendingEntries = 0
  let acceptedEntries = 0
  let failedEntries = 0
  let oldestAcceptedAt = now
  const acceptedByDay = new Map<
    string,
    { entries: number; seconds: number; oldestAcceptedAt: number }
  >()

  for (const entry of neteaseListenEntries.value) {
    if (entry.accountId !== accountId || !entry.dateKey.startsWith(month)) continue
    const periodKey = entry.dateKey === today ? `today:${today}` : `month:${month}`
    const confirmed = Number(entry.confirmedByPeriod?.[periodKey]) || 0
    const remaining = Math.max(0, entry.seconds - confirmed)
    if (remaining <= 0) continue
    if (entry.status === 'accepted') {
      acceptedSeconds += remaining
      acceptedEntries += 1
      const acceptedAt = entry.acceptedAt || entry.endedAt
      oldestAcceptedAt = Math.min(oldestAcceptedAt, acceptedAt)
      const day = acceptedByDay.get(entry.dateKey) || {
        entries: 0,
        seconds: 0,
        oldestAcceptedAt: now
      }
      day.entries += 1
      day.seconds += remaining
      day.oldestAcceptedAt = Math.min(day.oldestAcceptedAt, acceptedAt)
      acceptedByDay.set(entry.dateKey, day)
    } else {
      pendingSeconds += remaining
      pendingEntries += 1
      if (entry.attempts > 0) failedEntries += 1
    }
  }

  const monthReport = getNeteaseListenReportStatus(accountId, `month:${month}`)
  const todayReport = getNeteaseListenReportStatus(accountId, `today:${today}`)
  // Daily report evidence is much more informative than a fluctuating monthly
  // aggregate. Export only bounded per-day totals, not individual song details
  // or account identifiers.
  const acceptedDayReports = Array.from(acceptedByDay.entries())
    .sort(([left], [right]) => right.localeCompare(left))
    .slice(0, 14)
    .map(([dateKey, day]) => {
      const report = getNeteaseListenReportStatus(accountId, `today:${dateKey}`)
      return {
        date: dateKey,
        acceptedEntries: day.entries,
        acceptedSeconds: Math.round(day.seconds),
        oldestAcceptedAgeMinutes: Math.floor(Math.max(0, now - day.oldestAcceptedAt) / 60_000),
        dayReportBaselineSeconds: report.highWaterSeconds,
        dayReportLatestSeconds: report.latestReportedSeconds,
        dayReportRegressionSeconds: report.regressionSeconds,
        dayReportObservedAt: report.lastObservedAt
      }
    })
  const provisional =
    provisionalNeteaseListen.value.accountId === accountId
      ? provisionalNeteaseListen.value.seconds
      : 0
  return {
    pendingEntries,
    pendingSeconds: Math.round(pendingSeconds),
    // In-memory, below-threshold listening is not an upload-ready record.
    provisionalSeconds: Math.round(provisional),
    acceptedEntries,
    acceptedSeconds: Math.round(acceptedSeconds),
    unmatchedHistorySeconds: Math.round(
      getNeteaseUnmatchedListenSeconds(
        accountId,
        new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).getTime(),
        now,
        `month:${month}`
      )
    ),
    failedPendingEntries: failedEntries,
    oldestAcceptedAgeMinutes:
      acceptedEntries > 0 ? Math.floor(Math.max(0, now - oldestAcceptedAt) / 60_000) : 0,
    monthBaselineSeconds: monthReport.highWaterSeconds,
    todayBaselineSeconds: todayReport.highWaterSeconds,
    monthLatestReportedSeconds: monthReport.latestReportedSeconds,
    monthReportRegressionSeconds: monthReport.regressionSeconds,
    monthReportObservedAt: monthReport.lastObservedAt,
    todayLatestReportedSeconds: todayReport.latestReportedSeconds,
    acceptedDayReports,
    historicalReplay: getNeteaseHistoricalReplayDiagnostics(accountId, now),
    persistence: {
      backupReady,
      checkpointStorage: checkpointStorage?.diagnostics() || null,
      backupRecoveryEntries,
      lastBackupAcknowledgedAt,
      localStorageCorrupted,
      persistenceFailures,
      lastPersistenceFailureAt,
      retainedUnverifiedEntries: neteaseListenEntries.value.filter(
        (entry) => entry.accountId === accountId && entry.status === 'accepted'
      ).length
    },
    receiptEvidenceEntries: neteaseListenEntries.value.filter(
      (entry) =>
        entry.accountId === accountId &&
        entry.status === 'accepted' &&
        entry.uploadEvidence?.plvReceived &&
        entry.uploadEvidence?.pldReceived
    ).length
  }
}

/** Dated accounting facts; a total difference is not a per-song acknowledgement. */
export const getNeteaseListenDayAudits = (accountIdValue: unknown, start: number, end: number) => {
  void dailyAuditRevision.value
  const accountId = normalizeAccountId(accountIdValue)
  const grouped = new Map<
    string,
    {
      acceptedSeconds: number
      pendingSeconds: number
      unverifiedSeconds: number
      withoutBaselineSeconds: number
      receiptEntries: number
    }
  >()
  for (const entry of neteaseListenEntries.value) {
    if (entry.accountId !== accountId || !overlapsRange(entry, start, end)) continue
    const row = grouped.get(entry.dateKey) || {
      acceptedSeconds: 0,
      pendingSeconds: 0,
      unverifiedSeconds: 0,
      withoutBaselineSeconds: 0,
      receiptEntries: 0
    }
    if (entry.status === 'accepted') {
      const remaining = Math.max(
        0,
        entry.seconds - (entry.confirmedByPeriod[`today:${entry.dateKey}`] || 0)
      )
      row.acceptedSeconds += entry.seconds
      row.unverifiedSeconds += remaining
      row.receiptEntries++
      if (
        !entry.reportWindowId ||
        entry.reportWindowId !== dailyReportWindows[`${accountId}:today:${entry.dateKey}`]?.id
      )
        row.withoutBaselineSeconds += remaining
    } else row.pendingSeconds += entry.seconds
    grouped.set(entry.dateKey, row)
  }
  return [...grouped]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateKey, row]) => {
      const report = remoteObservations[`${accountId}:today:${dateKey}`]
      const reportedSeconds = report && Number.isFinite(report.seconds) ? report.seconds : null
      return {
        dateKey,
        ...row,
        reportedSeconds,
        differenceSeconds: reportedSeconds === null ? null : row.acceptedSeconds - reportedSeconds,
        reportObservedAt: report?.observedAt || null,
        reason:
          reportedSeconds === null
            ? 'missingReport'
            : row.unverifiedSeconds <= 0
              ? 'matched'
              : row.withoutBaselineSeconds > 0
                ? 'baselineMissing'
                : 'batchPending'
      }
    })
}

export const hasPendingNeteaseListenEntries = (accountId: unknown): boolean => {
  const normalized = normalizeAccountId(accountId)
  return neteaseListenEntries.value.some(
    (entry) => entry.accountId === normalized && entry.status === 'pending'
  )
}
