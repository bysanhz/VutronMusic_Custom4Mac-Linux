import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import Insights from '../../../src/renderer/views/MusicInsightsStable.vue'
import zh from '../../../src/renderer/locales/zh-hans.json'
import {
  getNeteaseListenSyncDiagnostics,
  neteaseListenEntries,
  recordNeteaseListenSegment,
  markNeteaseListenEntryAccepted,
  markNeteaseListenEntryFailed
} from '../../../src/renderer/utils/neteaseListenLedger'

const healthLogs: unknown[] = []
;(window as any).mainApi = {
  send: (channel: string, payload: unknown) => {
    if (channel === 'listen-sync-health') healthLogs.push(payload)
  }
}

// Seed an acknowledged receipt in this isolated profile, without submitting it.
const [entry] = recordNeteaseListenSegment({
  accountId: 'fixture',
  sessionId: 'fixture-session',
  startedAt: Date.now() - 600_000,
  endedAt: Date.now() - 300_000,
  seconds: 300,
  params: { id: 1, sourceid: 2, total: 240, name: 'Fixture', artist: 'Fixture' }
})
markNeteaseListenEntryAccepted(entry.id)

const app = createApp({ render: () => h(Insights) })
app.use(createPinia()).use(createI18n({ legacy: false, locale: 'zh', messages: { zh } }))
app.provide('scrollMainTo', () => {})
;(window as any).listenProbe = {
  entries: () => neteaseListenEntries.value,
  healthLogs: () => healthLogs,
  addPending: (failed = false) => {
    const [pending] = recordNeteaseListenSegment({
      accountId: 'fixture',
      sessionId: `pending-${crypto.randomUUID()}`,
      startedAt: Date.now() - 89_000,
      endedAt: Date.now(),
      seconds: 89,
      params: { id: 4, sourceid: 2, total: 240 }
    })
    if (failed) markNeteaseListenEntryFailed(pending.id, new Error('Synthetic network timeout'))
    return pending.id
  },
  accept: (id: string) => markNeteaseListenEntryAccepted(id),
  diagnostics: () => getNeteaseListenSyncDiagnostics('fixture'),
  seedDatedDifference: () => {
    neteaseListenEntries.value = []
    for (const seconds of [1840, 887]) {
      const [receipt] = recordNeteaseListenSegment({
        accountId: 'fixture',
        sessionId: `dated-source-${seconds}`,
        startedAt: Date.now() - seconds * 1000,
        endedAt: Date.now(),
        seconds,
        params: { id: seconds, sourceid: 2, total: 3000 }
      })
      markNeteaseListenEntryAccepted(receipt.id)
      if (seconds === 1840) {
        const key = `today:${receipt.dateKey}`
        neteaseListenEntries.value = neteaseListenEntries.value.map((entry) =>
          entry.id === receipt.id ? { ...entry, confirmedByPeriod: { [key]: seconds } } : entry
        )
      }
    }
  },
  addFreshReceipt: (seconds: number) => {
    const [receipt] = recordNeteaseListenSegment({
      accountId: 'fixture',
      sessionId: `fresh-${crypto.randomUUID()}`,
      startedAt: Date.now() - seconds * 1000,
      endedAt: Date.now(),
      seconds,
      params: { id: 3, sourceid: 2, total: 300, name: 'New fixture' }
    })
    markNeteaseListenEntryAccepted(receipt.id)
    return receipt.id
  },
  addHistoricalReceipt: () => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    yesterday.setHours(21, 0, 0, 0)
    const startedAt = yesterday.getTime()
    const [receipt] = recordNeteaseListenSegment({
      accountId: 'fixture',
      sessionId: 'fixture-historical',
      startedAt,
      endedAt: startedAt + 27_000,
      seconds: 27,
      params: { id: 2, sourceid: 2, total: 240, name: 'Historical fixture' }
    })
    markNeteaseListenEntryAccepted(receipt.id)
  },
  unmount: () => app.unmount()
}
app.mount('#app')
