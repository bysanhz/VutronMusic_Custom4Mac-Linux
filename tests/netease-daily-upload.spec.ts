import { expect, test } from '@playwright/test'
import { createNeteaseDailyUploadScheduler } from '../src/shared/neteaseDailyUpload'
import {
  claimPendingNeteaseListenEntries,
  markNeteaseListenEntryAccepted,
  markNeteaseListenEntryFailed,
  neteaseListenEntries,
  recordNeteaseListenSegment
} from '../src/renderer/utils/neteaseListenLedger'

const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 10, day, hour, minute, second).getTime()

const clock = (start: number, submit: () => void) => {
  let now = start
  let sequence = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const scheduler = createNeteaseDailyUploadScheduler({
    submit,
    now: () => now,
    setTimer: ((run: () => void, delay: number) => {
      const id = ++sequence
      timers.set(id, { at: now + delay, run })
      return id
    }) as unknown as typeof setTimeout,
    clearTimer: ((id: number) => timers.delete(id)) as unknown as typeof clearTimeout
  })
  return {
    scheduler,
    timers,
    jump: (time: number) => {
      now = time
    },
    advance: (time: number) => {
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > time) break
        now = next[1].at
        timers.delete(next[0])
        next[1].run()
      }
      now = time
    }
  }
}

test('submits at local 23:59 once and schedules the next calendar day', () => {
  let calls = 0
  const c = clock(at(30, 23, 58), () => calls++)
  c.scheduler.start()
  c.scheduler.start()
  expect(c.timers.size).toBe(1)
  c.advance(at(30, 23, 58, 59))
  expect(calls).toBe(0)
  c.advance(at(30, 23, 59))
  expect(calls).toBe(1)
  c.scheduler.check()
  c.scheduler.check()
  expect(calls).toBe(1)
  expect(c.timers.size).toBe(1)
  c.advance(at(31, 23, 59))
  expect(calls).toBe(2)
  c.scheduler.stop()
})

test('starting during the 23:59 minute submits once immediately', () => {
  let calls = 0
  const c = clock(at(30, 23, 59, 30), () => calls++)
  c.scheduler.start()
  expect(calls).toBe(1)
  c.scheduler.check()
  expect(calls).toBe(1)
  c.scheduler.stop()
})

test('a retry poll after sleep catches a missed deadline once without changing the next deadline', () => {
  let calls = 0
  const c = clock(at(30, 23, 58), () => calls++)
  c.scheduler.start()
  c.jump(at(31, 0, 10))
  c.scheduler.check()
  c.scheduler.check()
  expect(calls).toBe(1)
  expect([...c.timers.values()][0].at).toBe(at(31, 23, 59))
  c.scheduler.stop()
})

test('clock changes re-arm the local deadline without an early upload, and stop releases it', () => {
  let calls = 0
  const c = clock(at(30, 23, 58), () => calls++)
  c.scheduler.start()
  c.jump(at(30, 20, 0))
  c.scheduler.check()
  expect([...c.timers.values()][0].at).toBe(at(30, 23, 59))
  expect(calls).toBe(0)
  c.scheduler.stop()
  expect(c.timers.size).toBe(0)
  c.jump(at(30, 23, 59))
  c.scheduler.check()
  expect(calls).toBe(0)
})

test('the forced daily outbox sends failed pending records, preserving IDs and excluding accepted/other accounts', () => {
  const accountId = 'daily-force-account'
  const add = (sessionId: string, seconds: number, account = accountId) =>
    recordNeteaseListenSegment({
      accountId: account,
      sessionId,
      startedAt: at(30, 23, 57),
      endedAt: at(30, 23, 57) + seconds * 1000,
      seconds,
      params: { id: 1, sourceid: 2, total: 300 }
    })[0]
  const failed = add('failed', 30)
  const accepted = add('accepted', 45)
  const other = add('other-account', 30, 'other-daily-account')
  markNeteaseListenEntryFailed(failed.id, 'offline')
  markNeteaseListenEntryAccepted(accepted.id)
  const ids: string[] = []
  const c = clock(at(30, 23, 58), () => {
    for (const entry of claimPendingNeteaseListenEntries({ accountId, force: true })) {
      ids.push(entry.id)
      expect(entry.dateKey).toBe('2026-11-30')
      expect(entry.startedAt).toBe(failed.startedAt)
      markNeteaseListenEntryAccepted(entry.id)
    }
  })
  c.scheduler.start()
  c.advance(at(30, 23, 59))
  expect(ids).toEqual([failed.id])
  expect(neteaseListenEntries.value.find((e) => e.id === accepted.id)?.status).toBe('accepted')
  expect(neteaseListenEntries.value.find((e) => e.id === other.id)?.status).toBe('pending')
  c.scheduler.stop()
})

test('continued playback after the daily checkpoint creates only the remaining dated increment', () => {
  const accountId = 'daily-tail-account'
  const input = { accountId, sessionId: 'continuous', params: { id: 1, sourceid: 2, total: 300 } }
  const [first] = recordNeteaseListenSegment({
    ...input,
    startedAt: at(30, 23, 58),
    endedAt: at(30, 23, 59),
    seconds: 60
  })
  const c = clock(at(30, 23, 58), () => {
    for (const entry of claimPendingNeteaseListenEntries({ accountId, force: true })) {
      markNeteaseListenEntryAccepted(entry.id)
    }
  })
  c.scheduler.start()
  c.advance(at(30, 23, 59))
  const tail = recordNeteaseListenSegment({
    ...input,
    startedAt: at(30, 23, 59),
    endedAt: at(31, 0, 1),
    seconds: 120
  })
  expect(tail.map((entry) => [entry.dateKey, entry.seconds])).toEqual([
    ['2026-11-30', 60],
    ['2026-12-01', 60]
  ])
  expect(tail.every((entry) => entry.id !== first.id)).toBe(true)
  const remaining = claimPendingNeteaseListenEntries({ accountId, force: true })
  expect(remaining.map((entry) => entry.id)).toEqual(tail.map((entry) => entry.id))
  expect(remaining.reduce((sum, entry) => sum + entry.seconds, first.seconds)).toBe(180)
  c.scheduler.stop()
})
