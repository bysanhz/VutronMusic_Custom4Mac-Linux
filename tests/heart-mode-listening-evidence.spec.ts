import { test, expect } from '@playwright/test'
import { reactive } from 'vue'
import type { usePlayerStore } from '../src/renderer/store/player'
import {
  initializePlaybackFeedback,
  startPlaybackFeedbackOnPlaying,
  finishPlaybackFeedbackAtEnd,
  rebasePlaybackFeedbackProgress,
  playbackFeedback,
  scorePlaybackFeedback,
  capturePlaybackLikeStart,
  PLAYBACK_FEEDBACK_KEY
} from '../src/renderer/utils/playbackFeedback'
import {
  NETEASE_LIKE_CHANGED,
  type NeteaseLikeChanged,
  listeningStorageKey
} from '../src/renderer/utils/heartModeAccount'
import {
  getHeartModeHistory,
  HEART_MODE_HISTORY_KEY,
  recordHeartModeTrackIDs
} from '../src/renderer/utils/heartModeHistory'
import {
  initializePlaybackHistory,
  recordRecentTrackOnPlaying,
  getRecentNeteaseTrackIDs,
  recentTracks
} from '../src/renderer/utils/playbackHistory'

function withPlayer(
  exercise: (ctx: ReturnType<typeof setupPlayer>) => void,
  alreadyPlaying = false
) {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalNow = Date.now
  const ctx = setupPlayer(alreadyPlaying)
  try {
    exercise(ctx)
  } finally {
    ctx.stop()
    Date.now = originalNow
    for (const [key, desc] of [
      ['window', originalWindow],
      ['localStorage', originalStorage]
    ] as const) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

function setupPlayer(alreadyPlaying = false) {
  const storage = new Map<string, string>()
  const fakeStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  }
  let now = 10_000
  let tick = () => {}
  const win = Object.assign(new EventTarget(), {
    setInterval(callback: () => void) {
      tick = callback
      return 1
    },
    clearInterval() {}
  })
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true })
  Date.now = () => now
  const track = (id: number, type = 'online', matched = false) => ({
    id,
    type,
    matched,
    name: 'Test'
  })
  const player = reactive({
    currentTrack: track(10),
    currentTrackDuration: 200,
    progress: 0,
    playbackRate: 1,
    playing: true,
    isCurrentMediaPlaying: () => alreadyPlaying,
    isLiked: false,
    listeningAccountId: 101,
    playingNext: false,
    playlistSource: { type: 'playlist' },
    $onAction: () => () => {}
  })
  const store = player as unknown as ReturnType<typeof usePlayerStore>
  const stopHistory = initializePlaybackHistory(store)
  const stopFeedback = initializePlaybackFeedback(store)
  const begin = () => {
    startPlaybackFeedbackOnPlaying()
    recordRecentTrackOnPlaying(player.currentTrack)
  }
  const listen = (seconds: number) => {
    now += seconds * 1000
    player.progress += seconds
    tick()
  }
  const signal = (detail: NeteaseLikeChanged) =>
    win.dispatchEvent(new CustomEvent(NETEASE_LIKE_CHANGED, { detail }))
  return {
    player,
    begin,
    listen,
    signal,
    storage,
    track,
    stop: () => {
      stopFeedback()
      stopHistory()
    }
  }
}

test('metadata and buffering do not create evidence; seeks and same-ID replays keep distinct play windows', () =>
  withPlayer(({ player, begin, listen, track }) => {
    player.currentTrack = track(17)
    player.currentTrack = track(18)
    expect(recentTracks.value).toEqual([])
    expect(playbackFeedback.value).toEqual([])
    begin()
    listen(4)
    player.progress = 196
    rebasePlaybackFeedbackProgress(196)
    startPlaybackFeedbackOnPlaying()
    listen(4)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value[0]).toMatchObject({
      activeListenSeconds: 8,
      completionRatio: 0.04
    })
    expect(scorePlaybackFeedback(playbackFeedback.value[0])).toBeNull()
    player.progress = 0
    begin()
    listen(200)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value).toHaveLength(2)
    expect(scorePlaybackFeedback(playbackFeedback.value[0])).toBe(2)
  }))

test('server hydration is neutral; a confirmed heart belongs to the play which received the click', () =>
  withPlayer(({ player, begin, listen, signal, track }) => {
    begin()
    player.isLiked = true
    listen(2)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value[0].likedDuringPlayback).toBe(false)
    player.currentTrack = track(11)
    player.progress = 0
    player.isLiked = false
    begin()
    const playbackStartedAt = capturePlaybackLikeStart(101, 11)
    expect(playbackStartedAt).toBeDefined()
    listen(8)
    player.currentTrack = track(12)
    begin()
    signal({ accountId: 101, trackId: 11, liked: true, playbackStartedAt })
    expect(playbackFeedback.value[0]).toMatchObject({
      trackId: 11,
      likedDuringPlayback: true,
      likedAtEnd: true
    })
    listen(1)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value[0].likedDuringPlayback).toBe(false)
  }))

test('account-specific feedback, recent tracks and cooldown exclude unrelated media and retain unowned legacy data', () =>
  withPlayer(({ player, begin, listen, storage, track }) => {
    storage.set(HEART_MODE_HISTORY_KEY, '[{"id":99,"recommendedAt":1}]')
    storage.set(PLAYBACK_FEEDBACK_KEY, '[{"trackId":99}]')
    begin()
    listen(5)
    recordHeartModeTrackIDs([10], 101)
    player.listeningAccountId = 202
    expect(getRecentNeteaseTrackIDs(202)).toEqual([])
    expect(playbackFeedback.value).toEqual([])
    expect(getHeartModeHistory(202)).toEqual([])
    player.currentTrack = track(10, 'stream')
    begin()
    listen(200)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value).toEqual([])
    expect(getRecentNeteaseTrackIDs(202)).toEqual([])
    player.currentTrack = track(7, 'local', true)
    begin()
    listen(10)
    finishPlaybackFeedbackAtEnd()
    expect(getRecentNeteaseTrackIDs(202)).toEqual([7])
    expect(playbackFeedback.value.map((item) => item.trackId)).toEqual([7])
    player.listeningAccountId = 101
    expect(getRecentNeteaseTrackIDs(101)).toEqual([10])
    expect(playbackFeedback.value[0]).toMatchObject({ trackId: 10, activeListenSeconds: 5 })
    expect(getHeartModeHistory(101).map((entry) => entry.id)).toEqual([10])
    expect(storage.get(HEART_MODE_HISTORY_KEY)).toBe('[{"id":99,"recommendedAt":1}]')
    expect(storage.get(PLAYBACK_FEEDBACK_KEY)).toBe('[{"trackId":99}]')
    expect(storage.get(listeningStorageKey(PLAYBACK_FEEDBACK_KEY, 202))).toBeTruthy()
  }))

test('late initialization recovers an already audible track without credit for its earlier wall time', () => {
  withPlayer(({ listen }) => {
    expect(getRecentNeteaseTrackIDs(101)).toEqual([10])
    listen(8)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value[0]).toMatchObject({ trackId: 10, activeListenSeconds: 8 })
  }, true)
})

test('replaying one section counts listening time each pass but only covers that section once', () =>
  withPlayer(({ player, begin, listen }) => {
    begin()
    for (let pass = 0; pass < 4; pass++) {
      player.progress = 0
      rebasePlaybackFeedbackProgress(0)
      listen(50)
    }
    player.progress = 199
    rebasePlaybackFeedbackProgress(199)
    listen(1)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value[0].activeListenSeconds).toBe(201)
    expect(playbackFeedback.value[0].completionRatio).toBeCloseTo(51 / 200)
    expect(scorePlaybackFeedback(playbackFeedback.value[0])).toBeNull()
  }))

test('numerically colliding online and streaming IDs cannot share listening evidence', () =>
  withPlayer(({ player, begin, listen, track }) => {
    begin()
    listen(8)
    player.currentTrack = track(10, 'stream')
    begin()
    listen(192)
    finishPlaybackFeedbackAtEnd()
    expect(playbackFeedback.value).toHaveLength(1)
    expect(playbackFeedback.value[0]).toMatchObject({
      trackId: 10,
      activeListenSeconds: 8,
      completionRatio: 0.04
    })
  }))
