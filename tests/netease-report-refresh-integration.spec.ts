import { expect, test, _electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import Vue from '@vitejs/plugin-vue'

let directory: string, server: ViteDevServer, app: ElectronApplication, page: Page
let mode = 'stale'
const calls: string[] = []
const errors: string[] = []
const now = new Date(2026, 10, 1, 12)
const monthStart = new Date(2026, 10, 1).getTime()
const report = (startTime: number, days: Array<[string, number]>) => ({
  code: 200,
  data: {
    startTime,
    listenTimeDistributionBlock: {
      playDuration: days.reduce((sum, [, minutes]) => sum + minutes, 0),
      durationDetails: days.map(([period, duration]) => ({ period, duration }))
    }
  }
})

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'vutron-listen-reports-'))
  server = await createServer({
    optimizeDeps: {
      noDiscovery: true,
      include: ['vue', 'pinia', 'vue-i18n', 'axios', 'js-cookie', 'lodash']
    },
    configFile: false,
    cacheDir: join(directory, 'vite-cache'),
    root: resolve('tests/fixtures/listen-reports'),
    plugins: [
      {
        name: 'isolated-insights-stores',
        enforce: 'pre',
        configureServer(server) {
          server.middlewares.use('/netease', (req, res) => {
            const url = new URL(req.url!, 'http://fixture')
            calls.push(url.pathname + url.searchParams.get('type'))
            let body: any = { code: 200, data: {} }
            if (url.pathname.endsWith('/total')) body.data.totalDuration = 24854641
            if (url.pathname.endsWith('/today/song')) body.data.songDTOs = [{ songId: 1 }]
            if (url.pathname.endsWith('/realtime/report')) {
              if (url.searchParams.get('type') === 'month') {
                if (mode === 'offline') {
                  res.statusCode = 503
                  body = { code: 503 }
                } else if (mode === 'invalid')
                  body = {
                    code: 200,
                    data: {
                      startTime: monthStart,
                      listenTimeDistributionBlock: { playDuration: null }
                    }
                  }
                else if (mode === 'source-gap') body = report(monthStart, [['2026-11-01', 44]])
                else if (mode === 'source-corrected')
                  body = report(monthStart, [['2026-11-01', 45]])
                else if (mode === 'day-aligned') body = report(monthStart, [['2026-11-01', 5]])
                else if (mode === 'fresh-growth') body = report(monthStart, [['2026-11-01', 17]])
                else if (mode === 'next-growth') body = report(monthStart, [['2026-11-01', 20]])
                else if (mode === 'regressed') body = report(monthStart, [['2026-11-01', 12]])
                else
                  body =
                    mode === 'ready'
                      ? report(monthStart, [['2026-11-01', 15]])
                      : report(new Date(2026, 9, 1).getTime(), [['2026-10-31', 100]])
              } else {
                body = report(new Date(2026, 9, 25).getTime(), [
                  ['2026-10-25', 800],
                  ['2026-10-26', 10],
                  ['2026-10-31', 20],
                  ...(mode === 'stale' ? [] : [['2026-11-01', 5] as [string, number]])
                ])
              }
            }
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify(body))
          })
        },
        resolveId(source, importer) {
          if (importer?.endsWith('/utils/request.ts') && source === './auth')
            return '\0fixture-auth'
          if (!importer?.includes('MusicInsightsStable.vue')) return
          if (source.endsWith('/store/data')) return '\0fixture-data'
          if (source.endsWith('/store/player')) return '\0fixture-player'
          if (source.endsWith('/store/state')) return '\0fixture-state'
          if (source.endsWith('.vue')) return '\0fixture-child'
        },
        load(id) {
          if (id === '\0fixture-auth')
            return `export const doLogout=()=>{throw Error('Unexpected logout in fixture')}`
          if (id === '\0fixture-data')
            return `import {defineStore} from 'pinia';export const useDataStore=defineStore('fixture-data',{state:()=>({liked:[],user:{userId:'fixture'},cloudDisk:[]}),actions:{async fetchCloudDisk(){}}})`
          if (id === '\0fixture-player')
            return `export const usePlayerStore=()=>({syncCurrentNeteaseListenCheckpoint:async()=>{},replayHistoricalNeteaseListens:async()=>{throw Error('Resend not permitted in report test')}})`
          if (id === '\0fixture-state')
            return `export const useNormalStateStore=()=>({showToast:()=>{}})`
          if (id === '\0fixture-child') return `export default {render:()=>null}`
        }
      },
      Vue()
    ],
    server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve('.')] } }
  })
  await server.listen()
  writeFileSync(
    join(directory, 'main.cjs'),
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});app.whenReady().then(()=>new BrowserWindow({show:false,webPreferences:{sandbox:true}}).loadURL(${JSON.stringify(server.resolvedUrls!.local[0])}));`
  )
  app = await _electron.launch({
    args: ['--no-sandbox', join(directory, 'main.cjs')],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '' }
  })
  page = await app.firstWindow()
  await page.addInitScript(() => localStorage.clear())
  page.on('pageerror', (error) => errors.push(error.message))
  // Complete Vite's initial dependency reload before installing a test clock
  // and starting a new page load; otherwise those two navigations can race.
  await expect(page.locator('.rainbow-metric-total')).toContainText(/\d/)
  await page.waitForLoadState('networkidle')
})

test.afterAll(async () => {
  await app?.close()
  await server?.close()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

test.beforeEach(async () => {
  mode = 'stale'
  calls.length = 0
  errors.length = 0
  await page.clock.install({ time: now })
  await page.reload()
  await expect(page.locator('.rainbow-metric-today')).toContainText('暂缺今日时长')
  await expect(page.locator('.sync-report-unavailable')).toHaveCount(0)
})

const expandDateAudit = async () => {
  const audit = page.locator('.dated-audit-panel')
  const toggle = page.getByRole('button', { name: '按日期核对' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(audit.locator('.dated-audit-content')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  return audit
}

test('explains missing today separately from healthy lifetime totals without inventing duration', async () => {
  await expect(page.locator('.rainbow-metric-today')).toContainText('累计收听 —')
  await expect(page.locator('.rainbow-metric-today')).toContainText('暂缺今日时长')
  await expect(page.locator('.rainbow-metric-total')).not.toContainText('—')
  const audit = await expandDateAudit()
  await expect(audit.locator('.dated-audit-report-note')).toContainText('最近明细为 2026-10-31')
  await expect(page.locator('.sync-status-panel')).not.toContainText('最近明细为')
  const entries = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    sessionId: 'fixture-session',
    status: 'accepted',
    seconds: 300
  })
  expect(await page.evaluate(() => (window as any).listenProbe.diagnostics().acceptedSeconds)).toBe(
    300
  )
  expect(errors).toEqual([])
})

test('lightweight refresh uses the week when month is stale or fails, then recovers the month', async () => {
  mode = 'week-ready'
  const before = calls.length
  await page.clock.fastForward(61000)
  await expect(page.locator('.rainbow-metric-today')).toContainText('累计收听 5分')
  expect(calls.slice(before)).toContain('/listen/data/realtime/reportweek')
  await expect(page.locator('.rainbow-metric-week')).toContainText('35分')
  mode = 'offline'
  await page.clock.fastForward(61000)
  await expect(page.locator('.sync-report-unavailable')).toContainText('暂不可用')
  await expect(page.locator('.rainbow-metric-today')).toContainText('累计收听 5分')
  mode = 'invalid'
  await page.clock.fastForward(61000)
  await expect(page.locator('.sync-report-unavailable')).toContainText('缺少有效')
  mode = 'ready'
  await page.clock.fastForward(61000)
  await expect(page.locator('.sync-report-unavailable')).toHaveCount(0)
  await expect(page.locator('.rainbow-metric-today')).toContainText('累计收听 15分')
  await expect(page.locator('.rainbow-metric-week')).toContainText('45分')
  await expect(page.locator('.rainbow-metric-month')).toContainText('15分')
  const entries = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ sessionId: 'fixture-session', seconds: 300 })
  expect(errors).toEqual([])
})

test('keeps unresolved dates available on demand while the month report regresses', async () => {
  mode = 'ready'
  await page.clock.setSystemTime(new Date(2026, 10, 25, 12))
  await page.reload()
  await expect(page.locator('.rainbow-metric-month')).toContainText('15分')
  await page.evaluate(() => (window as any).listenProbe.addHistoricalReceipt())
  mode = 'regressed'
  await page.clock.fastForward(3_661_000)

  await expect(page.locator('.sync-status-panel .sync-report-unavailable')).toHaveCount(0)
  await expect(page.locator('.dated-audit-panel')).toHaveCount(0)
  await expect(page.locator('.historical-sync-details')).toHaveCount(0)
  const audit = await expandDateAudit()
  await expect(audit).toBeVisible()
  const notice = audit.locator('.dated-audit-report-note')
  await expect(notice).toContainText('月报总量与此前快照不同')
  await expect(notice.locator('small')).toContainText('最近核对')
  const checkedTime = await notice.locator('small').innerText()
  await expect(audit.locator('.dated-audit-values')).toHaveCount(2)
  await expect(audit).toContainText('2026-11-25')
  await expect(audit).toContainText('2026-11-24')
  await expect(page.locator('.sync-light-row').filter({ hasText: '待核' })).toContainText(
    '2 个日期待核'
  )
  await expect(page.locator('.sync-status-heading .clear-sync-button')).toBeEnabled()
  const replay = audit.locator('.historical-replay-button')
  await expect(replay).toBeVisible()
  const dialog = page.waitForEvent('dialog')
  const click = replay.click()
  const confirmation = await dialog
  await confirmation.dismiss()
  await click
  expect(confirmation.message()).toContain('可能导致重复计时')

  await page.clock.fastForward(61_000)
  await expect(notice.locator('small')).not.toHaveText(checkedTime)
  mode = 'ready'
  await page.clock.fastForward(61_000)
  await expect(notice).toHaveCount(0)
  await expect(audit.locator('.dated-audit-values')).toHaveCount(2)
  expect(
    await page.evaluate(() =>
      (window as any).listenProbe.entries().map(({ status }: { status: string }) => status)
    )
  ).toEqual(['accepted', 'accepted'])
  expect(errors).toEqual([])
})

test('new daily batches become matched while same-day unmatched history stays unchanged', async ({}, testInfo) => {
  mode = 'ready'
  await page.clock.fastForward(61000)
  await expect(page.locator('.rainbow-metric-today')).toContainText('15分')
  const audit = await expandDateAudit()
  await expect(audit).toContainText('旧算法未关联：5分0秒')
  const values = audit.locator('.dated-audit-values')
  await expect(values).toContainText('−10分0秒')
  const oldId = await page.evaluate(() => (window as any).listenProbe.entries()[0].id)
  const freshId = await page.evaluate(() => (window as any).listenProbe.addFreshReceipt(120))
  const active = page.locator('.sync-light-row').filter({ hasText: '待核' })
  await expect(active).toContainText('1 个日期待核')
  mode = 'fresh-growth'
  await page.clock.fastForward(61000)
  await expect(active).toContainText('1 个日期待核')
  await expect(audit).toContainText('旧算法未关联：5分0秒')
  await expect(values).toContainText('−10分0秒')
  let entries = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(entries.find((e: any) => e.id === oldId).confirmedByPeriod['today:2026-11-01'] || 0).toBe(
    0
  )
  expect(entries.find((e: any) => e.id === freshId).confirmedByPeriod['today:2026-11-01']).toBe(120)
  await page.evaluate(() => (window as any).listenProbe.addFreshReceipt(180))
  mode = 'next-growth'
  await page.clock.fastForward(61000)
  await expect(active).toContainText('1 个日期待核')
  await expect(audit).toContainText('旧算法未关联：5分0秒')
  await expect(values).toContainText('−10分0秒')
  entries = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(entries.find((e: any) => e.id === oldId).confirmedByPeriod['today:2026-11-01'] || 0).toBe(
    0
  )
  await page.clock.resume()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await page.screenshot({
    path: testInfo.outputPath('daily-dated-audit.png'),
    animations: 'disabled'
  })
  expect(errors).toEqual([])
})

test('a complete daily report resolves the initial unanchored uploads in one check', async () => {
  mode = 'day-aligned'
  await page.clock.fastForward(61000)
  await expect(page.locator('.rainbow-metric-today')).toContainText('累计收听 5分')
  await expect(page.locator('.sync-light-row').filter({ hasText: '完成' })).toContainText(
    '本月无待处理时长'
  )
  await expandDateAudit()
  await expect(page.locator('.dated-audit-panel')).toContainText(
    '该日期已完成核对；上报批次以同日日报增长为准。'
  )
  const entries = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(entries).toHaveLength(1)
  expect(entries[0].confirmedByPeriod['today:2026-11-01']).toBe(300)
  expect(errors).toEqual([])
})

test('shows the dated source of the old remainder and resolves it only when the same day aligns', async ({}, testInfo) => {
  await page.evaluate(() => (window as any).listenProbe.seedDatedDifference())
  mode = 'source-gap'
  await page.clock.fastForward(61000)
  const panel = await expandDateAudit(),
    row = panel.locator('.dated-audit-values')
  await expect(row).toContainText('45分27秒')
  await expect(row).toContainText('44分0秒')
  await expect(row).toContainText('+1分27秒')
  await expect(panel).toContainText('旧算法未关联：14分47秒')
  await expect(page.locator('.sync-light-row').filter({ hasText: '待核' })).toContainText(
    '1 个日期待核'
  )
  await expect(page.locator('.historical-sync-details')).toHaveCount(0)
  const before = await page.evaluate(() =>
    (window as any).listenProbe.entries().map((entry: any) => entry.id)
  )
  await page.clock.resume()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await panel.screenshot({ path: testInfo.outputPath('dated-reconciliation-source.png') })
  mode = 'source-corrected'
  await page.clock.fastForward(61000)
  await expect(page.locator('.sync-light-row').filter({ hasText: '完成' })).toContainText(
    '本月无待处理时长'
  )
  const after = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(after.map((entry: any) => entry.id)).toEqual(before)
  expect(
    after.every((entry: any) => entry.confirmedByPeriod['today:2026-11-01'] === entry.seconds)
  ).toBe(true)
  expect(errors).toEqual([])
})

test('clearing awaiting receipts collapses the audit and polling does not reopen it', async () => {
  await page.evaluate(() => (window as any).listenProbe.seedDatedDifference())
  mode = 'source-gap'
  await page.clock.fastForward(61000)
  const audit = await expandDateAudit()
  const before = await page.evaluate(() => (window as any).listenProbe.entries())
  await expect(audit.locator('.dated-audit-values')).toBeVisible()
  const dialog = page.waitForEvent('dialog')
  const click = page.locator('.sync-status-heading .clear-sync-button').click()
  await (await dialog).accept()
  await click
  const toggle = page.getByRole('button', { name: '按日期核对' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(audit.locator('.dated-audit-content')).toHaveCount(0)
  await page.clock.fastForward(61000)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(audit.locator('.dated-audit-content')).toHaveCount(0)
  const after = await page.evaluate(() => (window as any).listenProbe.entries())
  expect(after).toHaveLength(1)
  expect(after[0].id).toBe(before.find((entry: any) => entry.seconds === 1840).id)
  await toggle.click()
  await expect(audit.locator('.dated-audit-values')).toBeVisible()
  await toggle.click()
  await expect(audit.locator('.dated-audit-content')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('compact audit and clear buttons share the sync heading with descriptive hover text', async ({}, testInfo) => {
  const heading = page.locator('.sync-status-heading')
  const check = heading.getByRole('button', { name: '按日期核对' })
  const clear = heading.getByRole('button', { name: '清除', exact: true })
  await expect(check).toHaveText('核对')
  await expect(check).toHaveAttribute('title', /查看每天本机已上报时长/)
  await expect(clear).toHaveAttribute('title', /本机本月已提交但尚待核对/)
  await expect(page.locator('.dated-audit-panel')).toHaveCount(0)
  await heading.locator('..').evaluate((element: HTMLElement) => {
    element.style.width = '280px'
  })
  const titleBox = await heading.locator('.sync-status-title').boundingBox()
  const checkBox = await check.boundingBox()
  const clearBox = await clear.boundingBox()
  expect(titleBox && checkBox && clearBox).toBeTruthy()
  expect(checkBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width)
  expect(clearBox!.x).toBeGreaterThan(checkBox!.x + checkBox!.width)
  expect(Math.abs(checkBox!.y - clearBox!.y)).toBeLessThan(1)
  expect(checkBox!.height).toBe(clearBox!.height)
  await check.click()
  await expect(page.locator('.dated-audit-panel')).toBeVisible()
  await check.click()
  await expect(page.locator('.dated-audit-panel')).toHaveCount(0)
  await page.clock.resume()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await heading.locator('..').screenshot({ path: testInfo.outputPath('compact-sync-actions.png') })
  expect(errors).toEqual([])
})

test('daily reconciliation floats by its trigger without moving the page, and closes with Escape, outside click or its close button', async ({}, testInfo) => {
  await page.clock.resume()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  const trigger = page.getByRole('button', { name: '按日期核对' })
  const metric = page.locator('.rainbow-metric-today')
  const before = await metric.boundingBox()
  const panel = await expandDateAudit()
  await expect(panel).toHaveAttribute('role', 'dialog')
  expect(await panel.evaluate((el) => getComputedStyle(el).position)).toBe('fixed')
  expect(await panel.evaluate((el) => el.parentElement === document.body)).toBe(true)
  await expect.poll(async () => (await metric.boundingBox())?.y).toBe(before!.y)
  const checkBox = await trigger.boundingBox()
  const panelBox = await panel.boundingBox()
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  expect(panelBox!.x).toBeGreaterThanOrEqual(11)
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(viewport.width - 11)
  expect(panelBox!.y).toBeGreaterThanOrEqual(11)
  expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(viewport.height - 11)
  expect(
    panelBox!.y >= checkBox!.y + checkBox!.height || panelBox!.y + panelBox!.height <= checkBox!.y
  ).toBe(true)
  const buttonColor = await trigger.evaluate((el) => getComputedStyle(el).color)
  expect(buttonColor).toBe('rgb(8, 120, 141)')
  await page.screenshot({
    path: testInfo.outputPath('floating-date-audit.png'),
    animations: 'disabled'
  })
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: '关闭日期核对' }).click()
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.locator('.sync-status-title').click()
  await expect(panel).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(errors).toEqual([])
})

test('the audit popover stays inside a narrow window and its button adapts to dark appearance', async () => {
  await page.clock.resume()
  const trigger = page.getByRole('button', { name: '按日期核对' })
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 740))
    await trigger.scrollIntoViewIfNeeded()
    await trigger.click()
    const panel = page.getByRole('dialog', { name: '按日期核对' })
    await expect(panel).toBeVisible()
    await expect
      .poll(async () => {
        const rect = await panel.boundingBox()
        const width = await page.evaluate(() => innerWidth)
        return !!rect && rect.x >= 11 && rect.x + rect.width <= width - 11
      })
      .toBe(true)
    await page.evaluate(() => {
      document.body.dataset.theme = 'dark'
    })
    await expect
      .poll(() => trigger.evaluate((el) => getComputedStyle(el).color))
      .toBe('rgb(116, 212, 229)')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  } finally {
    await page.evaluate(() => {
      delete document.body.dataset.theme
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600))
  }
  expect(errors).toEqual([])
})

test('a delayed month report remains accessible in the audit after local receipts have been cleared', async () => {
  await page.evaluate(() => (window as any).listenProbe.entries().splice(0))
  const trigger = page.getByRole('button', { name: '按日期核对' })
  await expect(trigger).toBeEnabled()
  const audit = await expandDateAudit()
  await expect(audit.locator('.dated-audit-report-note')).toContainText('月报尚未更新到本月')
  await expect(audit.locator('.dated-audit-table')).toHaveCount(0)
  await expect(page.locator('.sync-status-panel .sync-report-unavailable')).toHaveCount(0)
  mode = 'ready'
  await page.clock.fastForward(61000)
  await expect(audit).toHaveCount(0)
  await expect(trigger).toBeDisabled()
  expect(errors).toEqual([])
})

test('a month regression stays available only in the audit even with no local receipts', async () => {
  mode = 'ready'
  await page.clock.fastForward(61_000)
  await expect(page.locator('.rainbow-metric-month')).toContainText('15分')
  await page.evaluate(() => (window as any).listenProbe.entries().splice(0))
  mode = 'regressed'
  await page.clock.fastForward(61_000)
  const trigger = page.getByRole('button', { name: '按日期核对' })
  await expect(trigger).toBeEnabled()
  await expect(page.locator('.sync-status-panel')).not.toContainText('月报总量与此前快照不同')
  await expect(page.locator('.dated-audit-panel')).toHaveCount(0)
  await page.clock.fastForward(61_000)
  await expect(page.locator('.dated-audit-panel')).toHaveCount(0)
  const audit = await expandDateAudit()
  await expect(audit.locator('.dated-audit-report-note')).toContainText('月报总量与此前快照不同')
  await expect(audit.locator('.dated-audit-table')).toHaveCount(0)
  await expect(page.locator('.sync-light-row')).toHaveCount(3)
  mode = 'ready'
  await page.clock.fastForward(61_000)
  await expect(audit).toHaveCount(0)
  await expect(trigger).toBeDisabled()
  expect(errors).toEqual([])
})

const uploadPanel = () => page.locator('.sync-status-panel')
const uploadedRow = () =>
  page.locator('.sync-light-row').filter({ has: page.locator('.sync-light.green') })
const pendingRow = () =>
  page.locator('.sync-light-row').filter({ has: page.locator('.sync-light.red') })
const entries = () => page.evaluate(() => (window as any).listenProbe.entries())
const refreshAfter = async (nextMode: string, milliseconds = 61_000) => {
  mode = nextMode
  await page.clock.fastForward(milliseconds)
}

test('date diagnostics remain available in logs alongside the original three statuses', async () => {
  await page.goto(server.resolvedUrls!.local[0])
  await refreshAfter('ready', 11 * 60_000)
  await expect(page.locator('.sync-light-row')).toHaveCount(3)
  await expect(uploadPanel()).toContainText('待核')
  await expect(page.locator('.dated-audit-toggle')).toBeVisible()
  await expect(page.locator('.sync-light-row').filter({ hasText: '待核' })).toHaveClass(/active/)
  const health = await page.evaluate(() => (window as any).listenProbe.healthLogs())
  expect(health.length).toBeGreaterThan(0)
  const report = health.at(-1)
  expect(report.acceptedSeconds).toBe(300)
  expect(report.dayAudits).toHaveLength(1)
  expect(report.dayAudits[0]).toMatchObject({
    dateKey: '2026-11-01',
    acceptedSeconds: 300,
    reportedSeconds: 900,
    differenceSeconds: -600,
    reason: 'baselineMissing'
  })
  const serialized = JSON.stringify(report)
  expect(serialized).not.toMatch(/fixture|sourceid|songId|https?:|cookie|authorization/i)
  expect(errors).toEqual([])
})

test('failed uploads stay pending and successful uploads move to awaiting report confirmation', async () => {
  await page.goto(server.resolvedUrls!.local[0])
  const failedId = await page.evaluate(() => (window as any).listenProbe.addPending(true))
  await expect(pendingRow()).toHaveClass(/active/)
  await expect(pendingRow()).toContainText('1分29秒')
  await expect(uploadedRow()).not.toHaveClass(/active/)
  expect((await entries()).find((entry: any) => entry.id === failedId).attempts).toBe(1)
  await page.evaluate((id) => (window as any).listenProbe.accept(id), failedId)
  await expect(pendingRow()).toContainText('0秒')
  await expect(page.locator('.sync-light-row').filter({ hasText: '待核' })).toHaveClass(/active/)
  // Receipt retention and remote confirmation remain independent from UI success.
  const retained = await entries()
  expect(retained).toHaveLength(2)
  expect(retained.every((entry: any) => entry.status === 'accepted')).toBe(true)
  expect(
    retained.find((entry: any) => entry.id === failedId).confirmedByPeriod['today:2026-11-01'] || 0
  ).toBe(0)
  expect(errors).toEqual([])
})

test('the compact upload panel stays legible in light, dark and narrow layouts', async ({}, testInfo) => {
  await page.goto(server.resolvedUrls!.local[0])
  await page.clock.resume()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await uploadPanel().screenshot({ path: testInfo.outputPath('upload-status-light.png') })
  try {
    await page.evaluate(() => {
      document.body.dataset.theme = 'dark'
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 740))
    await uploadPanel().scrollIntoViewIfNeeded()
    await expect
      .poll(async () => {
        const box = await uploadPanel().boundingBox()
        const width = await page.evaluate(() => innerWidth)
        return !!box && box.x >= 0 && box.x + box.width <= width
      })
      .toBe(true)
    await expect(page.locator('.sync-light-row')).toHaveCount(3)
    await uploadPanel().screenshot({ path: testInfo.outputPath('upload-status-dark-narrow.png') })
  } finally {
    await page.evaluate(() => {
      delete document.body.dataset.theme
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600))
  }
  expect(errors).toEqual([])
})
