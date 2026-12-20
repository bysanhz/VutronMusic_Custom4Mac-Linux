import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isPointInsideRectangle } from '../src/main/osdHitRegion'
import { cacheByteLimit } from '../src/main/utils/managedAudioCache'
import {
  shouldResetPlaybackPosition,
  type PlaybackStartReason
} from '../src/renderer/utils/playbackStartGuard'
import { normalizeTrackLyricOffset } from '../src/renderer/utils/trackLyricOffset'
import {
  calculateHeartModeRepeatPenalty,
  migrateHeartModeHistoryEntries,
  selectHeartModeSeedIDs
} from '../src/renderer/utils/heartModeHistory'
import {
  aggregateTrackFeedbackScore,
  isFamiliarHeartModeTrack,
  rankHeartModeCandidatesByScore,
  rankHeartModeCandidatesWithScores
} from '../src/renderer/utils/heartModeScorer'
import { chooseDiverseSeedIDs, chooseFurtherCandidates, interleaveHeartModeSeedCandidates } from '../src/renderer/utils/heartModeSeedSelector'
import {
  rerankHeartModeCandidatesForDiversity,
  rerankHeartModeCandidatesWithDecisions,
  type HeartModeTrackMetadata
} from '../src/renderer/utils/heartModeReranker'
import {
  calculateActiveListenIncrement,
  scorePlaybackFeedback,
  type PlaybackFeedback
} from '../src/renderer/utils/playbackFeedback'
import { getHeartModePresetProfile } from '../src/renderer/utils/heartModeProfile'
import {
  calculateNextHeartModeBranchState,
  resolveHeartModeSourceSeedId,
  type HeartModeBranchState,
  type HeartModeSessionState
} from '../src/renderer/utils/heartModeSession'
import {
  HEART_MODE_INITIAL_QUEUE_SIZE,
  HEART_MODE_REFILL_COUNT,
  HEART_MODE_REFILL_THRESHOLD,
  getHeartModeRemainingQueueCount,
  getHeartModeSpacingContext,
  shouldReplenishHeartModeQueue
} from '../src/renderer/utils/heartModeEngine'

const readSource = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf-8')

test.describe('playback start policy', () => {
  const resetCases: Array<{
    previous: number | null
    next: number
    reason: PlaybackStartReason
    expected: boolean
  }> = [
    { previous: 1, next: 2, reason: 'manual-playlist', expected: true },
    { previous: 1, next: 1, reason: 'heart-mode', expected: true },
    { previous: 1, next: 2, reason: 'previous', expected: true },
    { previous: 1, next: 2, reason: 'next', expected: true },
    { previous: 1, next: 2, reason: 'session-restore', expected: false },
    { previous: 1, next: 1, reason: 'automatic-track-change', expected: false }
  ]

  for (const item of resetCases) {
    test(`${item.reason}: ${item.previous} -> ${item.next}`, () => {
      expect(shouldResetPlaybackPosition(item.previous, item.next, item.reason)).toBe(item.expected)
    })
  }

  test('does not clamp legitimate first-playback progress while media buffers', () => {
    const guard = readSource('src/renderer/utils/playbackStartGuard.ts')
    const player = readSource('src/renderer/store/player.ts')

    expect(guard).not.toContain('() => Number(playerStore.seek)')
    expect(guard).not.toContain('requestAnimationFrame(resetToTrackStart)')
    expect(guard).not.toContain('[0, 50, 180, 500, 1200, 2500]')
    expect(player).not.toContain('seek.value = playing.value ? 0 : progress.value')
    expect(player).toContain('const resumePosition =')
    expect(player).toContain('seek.value = resumePosition')
  })
})

test.describe('track lyric timing', () => {
  test('rounds to one decimal place and clamps to the supported range', () => {
    expect(normalizeTrackLyricOffset(1.26)).toBe(1.3)
    expect(normalizeTrackLyricOffset(-1.24)).toBe(-1.2)
    expect(normalizeTrackLyricOffset(99)).toBe(30)
    expect(normalizeTrackLyricOffset(-99)).toBe(-30)
    expect(normalizeTrackLyricOffset(Number.NaN)).toBe(0)
  })

  test('keeps offset controls responsive instead of squeezing five numeric controls', () => {
    const modal = readSource('src/renderer/components/ModalTrackLyricOffset.vue')

    expect(modal).toContain('<div class="step-controls">')
    expect(modal).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));')
    expect(modal).not.toContain('minmax(78px, 1.2fr)')
    expect(modal).toContain('font-variant-numeric: tabular-nums;')
    expect(modal).toContain('white-space: nowrap;')
  })
})

test.describe('heart mode history-aware recommendations', () => {
  test('combines NetEase rank, behavior, familiarity, and decaying repeat history', () => {
    const now = 100 * 24 * 60 * 60 * 1000
    const makeFeedback = (trackId: number, patch: Partial<PlaybackFeedback>): PlaybackFeedback => ({
      trackId,
      source: 'intelligence',
      durationSeconds: 200,
      activeListenSeconds: 10,
      completionRatio: 0.05,
      endReason: 'manual-next',
      likedAtEnd: false,
      likedDuringPlayback: false,
      playedAt: now,
      ...patch
    })

    const ranked = rankHeartModeCandidatesByScore({
      seedTrackID: 1,
      candidateTrackIDs: [10, 11, 12],
      likedTrackIDs: [1, 11],
      recentPlayedTrackIDs: [12],
      historyEntries: [
        {
          id: 12,
          recommendedAt: now - 60 * 60 * 1000,
          legacy: false
        }
      ],
      feedbackEntries: [
        makeFeedback(10, {
          activeListenSeconds: 200,
          completionRatio: 1,
          endReason: 'natural-end'
        }),
        makeFeedback(11, {})
      ],
      profile: getHeartModePresetProfile('diverse'),
      targetCount: 4,
      now
    })

    expect(ranked).toEqual([1, 10, 11, 12])
  })

  test('decays repeat penalty across short, medium, and long cooldown windows', () => {
    const now = 60 * 24 * 60 * 60 * 1000
    const penaltyAt12Hours = calculateHeartModeRepeatPenalty({
      recommendedAt: now - 12 * 60 * 60 * 1000,
      now
    })
    const penaltyAt3Days = calculateHeartModeRepeatPenalty({
      recommendedAt: now - 3 * 24 * 60 * 60 * 1000,
      now
    })
    const penaltyAt15Days = calculateHeartModeRepeatPenalty({
      recommendedAt: now - 15 * 24 * 60 * 60 * 1000,
      now
    })
    const penaltyAt31Days = calculateHeartModeRepeatPenalty({
      recommendedAt: now - 31 * 24 * 60 * 60 * 1000,
      now
    })

    expect(penaltyAt12Hours).toBeGreaterThan(penaltyAt3Days)
    expect(penaltyAt3Days).toBeGreaterThan(penaltyAt15Days)
    expect(penaltyAt15Days).toBeGreaterThan(0)
    expect(penaltyAt31Days).toBe(0)
  })

  test('migrates v1 history conservatively without inventing preference labels', () => {
    const migrated = migrateHeartModeHistoryEntries([
      { id: 10, recommendedAt: 200 },
      { id: 10, recommendedAt: 100 },
      { id: 11, recommendedAt: 150 },
      { id: 'bad', recommendedAt: 300 }
    ])

    expect(migrated).toEqual([
      { id: 10, recommendedAt: 200, legacy: true },
      { id: 11, recommendedAt: 150, legacy: true }
    ])
  })

  test('aggregates only behavior events that carry a real preference signal', () => {
    const now = 20 * 24 * 60 * 60 * 1000
    const base: PlaybackFeedback = {
      trackId: 10,
      source: 'intelligence',
      durationSeconds: 200,
      activeListenSeconds: 10,
      completionRatio: 0.05,
      endReason: 'manual-next',
      likedAtEnd: false,
      likedDuringPlayback: false,
      playedAt: now
    }

    const singleSkip = aggregateTrackFeedbackScore(10, [base], now)
    expect(singleSkip).toBe(-0.5)
    expect(aggregateTrackFeedbackScore(10, [base], now + 90 * 86_400_000)).toBeCloseTo(-0.2)
    expect(aggregateTrackFeedbackScore(10, [base, base, base], now)).toBeLessThan(singleSkip)
    const completed = {
      ...base,
      endReason: 'natural-end' as const,
      activeListenSeconds: 200,
      completionRatio: 1
    }
    const later = now + 90 * 86_400_000
    expect(aggregateTrackFeedbackScore(10, [base, { ...completed, playedAt: later }], later))
      .toBeGreaterThan(0)
    expect(aggregateTrackFeedbackScore(10, [{ ...base, endReason: 'playback-error' }], now)).toBe(0)
    expect(
      aggregateTrackFeedbackScore(
        10,
        [
          {
            ...base,
            endReason: 'playback-error',
            likedAtEnd: true,
            likedDuringPlayback: false
          }
        ],
        now
      )
    ).toBe(0)
    expect(aggregateTrackFeedbackScore(11, [base], now)).toBe(0)
  })

  test('separates red hearts from repeated listening across days and counts short completed songs', () => {
    const today = new Date(2026, 5, 10, 12).getTime()
    const yesterday = new Date(2026, 5, 9, 12).getTime()
    const listen = (trackId: number, playedAt: number, seconds = 45): PlaybackFeedback => ({
      trackId,
      playedAt,
      source: 'playlist',
      endReason: 'manual-select',
      activeListenSeconds: seconds,
      durationSeconds: 180,
      completionRatio: seconds / 180,
      likedAtEnd: false,
      likedDuringPlayback: false
    })
    const scored = rankHeartModeCandidatesWithScores({
      seedTrackID: 99,
      candidateTrackIDs: [1, 2, 3, 4, 5, 6],
      likedTrackIDs: [1],
      recentPlayedTrackIDs: [],
      historyEntries: [],
      feedbackEntries: [
        listen(2, yesterday),
        listen(2, today),
        listen(3, today),
        listen(3, today + 60000),
        listen(4, yesterday, 2),
        listen(4, today, 2),
        ...[yesterday, today].map((day) => ({
          ...listen(5, day, 8),
          durationSeconds: 10,
          completionRatio: 0.8
        })),
        listen(6, today),
        listen(6, today + 60000),
        listen(6, today + 120000)
      ],
      profile: getHeartModePresetProfile('explore'),
      pinSeedFirst: false,
      now: today + 180000
    })
    const signals = new Map(scored.map(({ id, breakdown }) => [id, breakdown]))
    expect(signals.get(1)).toMatchObject({ familiarity: 0, likedPreference: 1 })
    expect(signals.get(1)?.contributions?.likedPreference).toBeGreaterThan(0)
    expect(signals.get(2)).toMatchObject({ familiarity: 0.5, likedPreference: 0 })
    expect(signals.get(2)?.contributions?.familiarity).toBeGreaterThan(0)
    expect(signals.get(2)?.familiarity).toBeGreaterThan(signals.get(3)!.familiarity)
    expect(signals.get(4)?.familiarity).toBe(0)
    const familiarTrackIDs = scored
      .filter(({ breakdown }) => isFamiliarHeartModeTrack(breakdown.familiarity))
      .map(({ id }) => id)
    expect(new Set(familiarTrackIDs)).toEqual(new Set([2, 5, 6]))
    const result = rerankHeartModeCandidatesWithDecisions({
      rankedTrackIDs: [2, 5, 6, 1, 4],
      familiarTrackIDs,
      metadataByTrackID: new Map(),
      sourceSeedByTrackID: new Map(),
      profile: getHeartModePresetProfile('explore'),
      targetCount: 3
    })
    expect(result.trackIDs).toEqual([2, 1, 4])
    expect(result.decisions[1].familiarityDeferred).toBe(true)
  })

  test('prefers unseen liked tracks when choosing heart-mode seeds', () => {
    const seeds = selectHeartModeSeedIDs([1, 2, 3, 4], [1, 2, 3], 3, () => 0.5)

    expect(seeds[0]).toBe(4)
    expect(new Set(seeds).size).toBe(seeds.length)
    expect(seeds).toHaveLength(3)
  })

  test('spreads fresh seeds across artists while keeping cooldown, opening and fallback order', () => {
    const metadata = new Map([
      [1, { artistIds: [10] }], [2, { artistIds: [10, 20] }],
      [3, { artistIds: [30] }], [4, { artistIds: [40] }]
    ])
    const ordered = [1, 2, 3, 4, 5]
    expect(chooseDiverseSeedIDs(ordered, new Set([4, 5]), metadata, 2)).toEqual([1, 3])
    expect(chooseDiverseSeedIDs(ordered, new Set([4, 5]), metadata, 4)).toEqual([1, 3, 2, 4])
    expect(chooseDiverseSeedIDs(ordered, new Set(), metadata, 1, [10, 30])).toEqual([4])
    expect(chooseDiverseSeedIDs([5, 6], new Set(), new Map(), 4)).toEqual([5, 6])
  })

  test('go further uses candidate overlap, skips shared songs, and respects past branch plays', () => {
    const primary = { 100: 1, 101: 1, 102: 2, 103: 3, 104: 4, 105: 3 }
    const origins = Object.fromEntries(Object.entries({
      100: [1, 2], 101: [1, 2], 102: [2], 103: [3], 104: [4], 105: [3, 4]
    }).map(([id, seeds]) => [id, seeds.map((seedId) => ({ seedId, rank: 0 }))]))
    const ids = Object.keys(primary).map(Number)
    expect([...chooseFurtherCandidates(ids, 1, primary, origins, { 4: { playedCount: 1 } })]).toEqual([103, 105])
    expect([...chooseFurtherCandidates(ids, 1, primary, origins, {
      3: { playedCount: 3 }, 4: { playedCount: 1 }
    })]).toEqual([102])
    expect(chooseFurtherCandidates([100, 101], 1, primary, origins, {}).size).toBe(0)
  })

  test('interleaves every successful seed branch by its internal NetEase rank', () => {
    const recommendationsBySeed = new Map<number, number[]>([
      [1, [10, 11, 12]],
      [2, [20, 11, 22]],
      [3, [30, 31]]
    ])

    const pool = interleaveHeartModeSeedCandidates([1, 2, 3], recommendationsBySeed)

    expect(pool.candidateTrackIDs).toEqual([10, 20, 30, 11, 31, 12, 22])
    expect(pool.candidateSeedByTrackID.get(10)).toBe(1)
    expect(pool.candidateSeedByTrackID.get(20)).toBe(2)
    expect(pool.candidateSeedByTrackID.get(30)).toBe(3)
    expect(pool.candidateSeedByTrackID.get(11)).toBe(1)
    expect(pool.originsByTrackID.get(11)).toEqual([{ seedId: 1, rank: 1 }, { seedId: 2, rank: 1 }])
  })

  test('keeps the weighted upstream rank stable when refilling a subset', () => {
    const options = {
      seedTrackID: 1,
      likedTrackIDs: [],
      recentPlayedTrackIDs: [],
      historyEntries: [],
      feedbackEntries: [],
      profile: getHeartModePresetProfile('diverse'),
      upstreamRankByTrackID: new Map([[11, 4], [20, 0]]),
      pinSeedFirst: false
    }
    const initial = rankHeartModeCandidatesWithScores({ ...options, candidateTrackIDs: [11, 20] })
    const refill = rankHeartModeCandidatesWithScores({ ...options, candidateTrackIDs: [11] })
    expect(initial.map(({ id }) => id)).toEqual([20, 11])
    expect(refill[0].breakdown).toEqual(initial[1].breakdown)
  })

  test('reranks high-scoring candidates to satisfy artist and seed spacing when feasible', () => {
    const metadataByTrackID = new Map<number, HeartModeTrackMetadata>([
      [1, { artistIds: [10] }],
      [2, { artistIds: [10] }],
      [3, { artistIds: [20] }],
      [4, { artistIds: [30] }],
      [5, { artistIds: [40] }]
    ])
    const sourceSeedByTrackID = new Map<number, number>([
      [1, 100],
      [2, 100],
      [3, 200],
      [4, 100],
      [5, 200]
    ])
    const profile = {
      ...getHeartModePresetProfile('balanced'),
      maxSameArtistDistance: 2,
      maxSameSeedDistance: 1
    }

    const reranked = rerankHeartModeCandidatesForDiversity({
      rankedTrackIDs: [1, 2, 3, 4, 5],
      metadataByTrackID,
      sourceSeedByTrackID,
      familiarTrackIDs: [],
      profile,
      targetCount: 5
    })

    expect(reranked).toEqual([1, 3, 4, 5, 2])
  })

  test('caps repeatedly heard tracks according to familiarity when fresh candidates are available', () => {
    const rankedTrackIDs = Array.from({ length: 60 }, (_, index) => index + 1)
    const familiarTrackIDs = rankedTrackIDs.slice(0, 30)
    const metadataByTrackID = new Map<number, HeartModeTrackMetadata>(
      rankedTrackIDs.map((id) => [id, { artistIds: [1000 + id] }])
    )
    const sourceSeedByTrackID = new Map<number, number>(
      rankedTrackIDs.map((id, index) => [id, 100 + (index % 4)])
    )
    const profile = {
      ...getHeartModePresetProfile('diverse'),
      familiarity: 35,
      maxSameArtistDistance: 0,
      maxSameSeedDistance: 0
    }

    const reranked = rerankHeartModeCandidatesForDiversity({
      rankedTrackIDs,
      metadataByTrackID,
      sourceSeedByTrackID,
      familiarTrackIDs,
      profile,
      targetCount: 30
    })

    expect(reranked).toHaveLength(30)
    expect(reranked.filter((id) => familiarTrackIDs.includes(id))).toHaveLength(11)
  })

  test('relaxes familiarity cap only when there are not enough fresh candidates', () => {
    const rankedTrackIDs = [1, 2, 3, 4, 5]
    const familiarTrackIDs = [1, 2, 3, 4]
    const profile = {
      ...getHeartModePresetProfile('explore'),
      familiarity: 15,
      maxSameArtistDistance: 0,
      maxSameSeedDistance: 0
    }

    const reranked = rerankHeartModeCandidatesForDiversity({
      rankedTrackIDs,
      metadataByTrackID: new Map(),
      sourceSeedByTrackID: new Map(),
      familiarTrackIDs,
      profile,
      targetCount: 5
    })

    expect(reranked).toHaveLength(5)
    expect(new Set(reranked)).toEqual(new Set(rankedTrackIDs))
  })

  test('relaxes impossible spacing constraints instead of dropping the queue', () => {
    const metadataByTrackID = new Map<number, HeartModeTrackMetadata>([
      [1, { artistIds: [10] }],
      [2, { artistIds: [10] }],
      [3, { artistIds: [10] }]
    ])
    const sourceSeedByTrackID = new Map<number, number>([
      [1, 100],
      [2, 100],
      [3, 100]
    ])
    const profile = {
      ...getHeartModePresetProfile('explore'),
      maxSameArtistDistance: 5,
      maxSameSeedDistance: 3
    }

    const reranked = rerankHeartModeCandidatesForDiversity({
      rankedTrackIDs: [1, 2, 3],
      metadataByTrackID,
      sourceSeedByTrackID,
      familiarTrackIDs: [],
      profile,
      targetCount: 3
    })

    expect(reranked).toEqual([1, 2, 3])
  })

  test('lowers branch score on consecutive quick skips and lets positive playback recover it', () => {
    const initial: HeartModeBranchState = {
      seedId: 100,
      playedCount: 0,
      quickSkipCount: 0,
      consecutiveQuickSkips: 0,
      completionAverage: 0,
      positiveCount: 0,
      explicitBoostCount: 0,
      branchScore: 0
    }

    const firstSkip = calculateNextHeartModeBranchState(initial, {
      score: -4,
      completionRatio: 0.05,
      quickSkip: true,
      positive: false
    })
    const secondSkip = calculateNextHeartModeBranchState(firstSkip, {
      score: -4,
      completionRatio: 0.04,
      quickSkip: true,
      positive: false
    })
    const recovered = calculateNextHeartModeBranchState(secondSkip, {
      score: 2,
      completionRatio: 1,
      quickSkip: false,
      positive: true
    })

    expect(firstSkip.branchScore).toBeLessThan(0)
    expect(secondSkip.branchScore).toBeLessThan(firstSkip.branchScore)
    expect(secondSkip.consecutiveQuickSkips).toBe(2)
    expect(secondSkip.quickSkipCount).toBe(2)
    expect(recovered.branchScore).toBeGreaterThan(secondSkip.branchScore)
    expect(recovered.consecutiveQuickSkips).toBe(0)
    expect(recovered.positiveCount).toBe(1)
  })

  test('ignores neutral lifecycle feedback when updating branch state', () => {
    const previous: HeartModeBranchState = {
      seedId: 100,
      playedCount: 2,
      quickSkipCount: 1,
      consecutiveQuickSkips: 0,
      completionAverage: 0.6,
      positiveCount: 1,
      explicitBoostCount: 0,
      branchScore: 0.2
    }

    expect(
      calculateNextHeartModeBranchState(previous, {
        score: null,
        completionRatio: 0.1,
        quickSkip: false,
        positive: false
      })
    ).toEqual(previous)
  })

  test('exposes immutable-style score snapshots for recommendation explanations', () => {
    const scored = rankHeartModeCandidatesWithScores({
      seedTrackID: 1,
      candidateTrackIDs: [10, 20],
      likedTrackIDs: [1],
      recentPlayedTrackIDs: [],
      historyEntries: [],
      feedbackEntries: [],
      profile: getHeartModePresetProfile('diverse'),
      candidateSeedByTrackID: new Map([
        [10, 100],
        [20, 200]
      ]),
      branchScoreBySeedID: new Map([
        [100, 0.5],
        [200, -0.5]
      ]),
      pinSeedFirst: false,
      targetCount: 2,
      now: 1000
    })

    expect(scored).toHaveLength(2)
    expect(scored[0].id).toBe(10)
    expect(scored[0].sourceSeedId).toBe(100)
    expect(scored[0].breakdown.branchPreference).toBe(0.5)
    expect(scored[0].breakdown.contributions).toMatchObject({
      rankQuality: 1.4,
      branchPreference: 0.45
    })
    expect(scored[0].breakdown.total).toBeCloseTo(3.7975)
  })

  test('records rerank decisions that explain seed-spacing moves', () => {
    const result = rerankHeartModeCandidatesWithDecisions({
      rankedTrackIDs: [1, 2, 3],
      metadataByTrackID: new Map(),
      sourceSeedByTrackID: new Map([
        [1, 100],
        [2, 100],
        [3, 200]
      ]),
      familiarTrackIDs: [1, 2, 3],
      profile: {
        ...getHeartModePresetProfile('balanced'),
        familiarity: 0,
        maxSameArtistDistance: 0,
        maxSameSeedDistance: 1
      },
      targetCount: 3
    })

    expect(result.trackIDs).toEqual([1, 3, 2])
    expect(result.decisions['3'].finalRank).toBe(1)
    expect(result.decisions['3'].movedForSeedSpacing).toBe(true)
    expect(result.decisions['3'].familiarityDeferred).toBe(false)
  })

  test('keeps the Heart Mode assistant docked when DevTools changes the viewport', () => {
    const assistant = readSource('src/renderer/components/HeartModeAssistant.vue')

    expect(assistant).toContain('const EDGE_STICK_THRESHOLD = 56')
    expect(assistant).toContain('const previousRightGap =')
    expect(assistant).toContain('const stickToRight = previousRightGap <= EDGE_STICK_THRESHOLD')
    expect(assistant).toContain('viewport.value.width -')
    expect(assistant).toContain('Math.max(VIEWPORT_MARGIN, previousRightGap)')
    expect(assistant).toContain('viewport.value.width - ASSISTANT_SIZE - VIEWPORT_MARGIN')
  })

  test('resolves Heart Mode branch actions for mapped, explained, and seed tracks', () => {
    const base: HeartModeSessionState = {
      id: 'session',
      profile: getHeartModePresetProfile('balanced'),
      seedIds: [100, 200],
      playlistId: 1,
      startedAt: 1,
      sourceSeedByTrackID: { '10': 100 },
      playedTrackIDs: [],
      enqueuedTrackIDs: [],
      pendingTrackIDs: [],
      branchStates: {},
      steering: { noveltyOffset: 0, diversityOffset: 0, familiarityOffset: 0 },
      explicitFeedback: [],
      recommendationReasons: {
        '20': {
          trackId: 20,
          sourceSeedId: 200,
          score: {
            neteaseRank: 0,
            freshness: 0,
            familiarity: 0,
            feedback: 0,
            repeatPenalty: 0,
            branchPreference: 0,
            total: 0
          },
          originalRank: 0,
          finalRank: 0,
          likedAtRecommendation: false,
          rerank: {
            artistViolation: 0,
            seedViolation: 0,
            movedForArtistSpacing: false,
            movedForSeedSpacing: false,
            familiarityDeferred: false
          },
          recommendedAt: 1
        }
      }
    }

    expect(resolveHeartModeSourceSeedId(base, 10)).toBe(100)
    expect(resolveHeartModeSourceSeedId(base, 20)).toBe(200)
    expect(resolveHeartModeSourceSeedId(base, 100)).toBe(100)
    expect(resolveHeartModeSourceSeedId(base, 999)).toBeNull()
  })

  test('wires explainability, steering, and safe session-learning reset into the player', () => {
    const session = readSource('src/renderer/utils/heartModeSession.ts')
    const feedback = readSource('src/renderer/utils/playbackFeedback.ts')
    const assistant = readSource('src/renderer/components/HeartModeAssistant.vue')
    const playPage = readSource('src/renderer/views/PlayPage.vue')
    const main = readSource('src/renderer/main.ts') + readSource('src/renderer/utils/heartModeController.ts')

    expect(session).toContain('recommendationReasons')
    expect(session).toContain('boostHeartModeCurrentBranch')
    expect(session).toContain('steerHeartModeFurther')
    expect(session).toContain('resetCurrentHeartModeLearning')
    expect(session).toContain('explicitBoostCount')
    expect(feedback).toContain('removePlaybackFeedbackForHeartModeSession')
    expect(feedback).toContain('resetActivePlaybackFeedbackWindow')
    expect(assistant).toContain('多来点这种')
    expect(assistant).toContain('跳远一点')
    expect(assistant).toContain('重置本轮学习')
    expect(assistant).toContain('window.confirm')
    // The assistant is global so it remains available outside the fullscreen player.
    expect(readSource('src/renderer/App.vue')).toContain('<HeartModeAssistant />')
    expect(playPage).not.toContain('<HeartModeAssistant />')
    expect(main).toContain('rankHeartModeCandidatesWithScores')
    expect(main).toContain('rerankHeartModeCandidatesWithDecisions')
    expect(main).toContain('commitHeartModeQueue')
    expect(main).toContain('getEffectiveHeartModeProfile')
  })

  test('uses adaptive branch score to reorder otherwise similar refill candidates', () => {
    const ranked = rankHeartModeCandidatesByScore({
      seedTrackID: 1,
      candidateTrackIDs: [10, 20],
      likedTrackIDs: [],
      recentPlayedTrackIDs: [],
      historyEntries: [],
      feedbackEntries: [],
      profile: getHeartModePresetProfile('balanced'),
      candidateSeedByTrackID: new Map([
        [10, 100],
        [20, 200]
      ]),
      branchScoreBySeedID: new Map([
        [100, -1],
        [200, 1]
      ]),
      pinSeedFirst: false,
      targetCount: 2,
      now: 1000
    })

    expect(ranked).toEqual([20, 10])
  })

  test('replenishes a twelve-track rolling queue only after fewer than five remain', () => {
    expect(HEART_MODE_INITIAL_QUEUE_SIZE).toBe(12)
    expect(HEART_MODE_REFILL_THRESHOLD).toBe(5)
    expect(HEART_MODE_REFILL_COUNT).toBe(8)
    expect(getHeartModeRemainingQueueCount(6, 12)).toBe(5)
    expect(shouldReplenishHeartModeQueue(6, 12)).toBe(false)
    expect(getHeartModeRemainingQueueCount(7, 12)).toBe(4)
    expect(shouldReplenishHeartModeQueue(7, 12)).toBe(true)
  })

  test('keeps spacing constraints across the existing queue tail during refill', () => {
    const profile = {
      ...getHeartModePresetProfile('balanced'),
      maxSameArtistDistance: 0,
      maxSameSeedDistance: 1
    }
    const sourceSeedByTrackID = new Map<number, number>([
      [1, 100],
      [2, 100],
      [3, 200]
    ])

    expect(getHeartModeSpacingContext([7, 8, 1], profile)).toEqual([1])

    const reranked = rerankHeartModeCandidatesForDiversity({
      rankedTrackIDs: [2, 3],
      metadataByTrackID: new Map(),
      sourceSeedByTrackID,
      familiarTrackIDs: [],
      profile,
      targetCount: 2,
      contextTrackIDs: [1]
    })

    expect(reranked).toEqual([3, 2])
  })

  test('counts only real active listening and ignores pause or seek jumps', () => {
    expect(
      calculateActiveListenIncrement({
        playing: true,
        wallDeltaSeconds: 1,
        progressDeltaSeconds: 1,
        playbackRate: 1
      })
    ).toBe(1)
    expect(
      calculateActiveListenIncrement({
        playing: false,
        wallDeltaSeconds: 1,
        progressDeltaSeconds: 1,
        playbackRate: 1
      })
    ).toBe(0)
    expect(
      calculateActiveListenIncrement({
        playing: true,
        wallDeltaSeconds: 1,
        progressDeltaSeconds: 180,
        playbackRate: 1
      })
    ).toBe(0)
    expect(
      calculateActiveListenIncrement({
        playing: true,
        wallDeltaSeconds: 1,
        progressDeltaSeconds: 0,
        playbackRate: 1
      })
    ).toBe(0)
  })

  test('maps listening behavior to preference signals without treating lifecycle events as dislike', () => {
    const makeFeedback = (patch: Partial<PlaybackFeedback>): PlaybackFeedback => ({
      trackId: 1,
      source: 'intelligence',
      durationSeconds: 200,
      activeListenSeconds: 10,
      completionRatio: 0.05,
      endReason: 'manual-next',
      likedAtEnd: false,
      likedDuringPlayback: false,
      playedAt: Date.now(),
      ...patch
    })

    expect(scorePlaybackFeedback(makeFeedback({}))).toBe(-4)
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'manual-select' }))).toBeNull()
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'manual-previous' }))).toBeNull()
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'playback-error' }))).toBeNull()
    expect(
      scorePlaybackFeedback(
        makeFeedback({ activeListenSeconds: 180, completionRatio: 0.9, endReason: 'manual-next' })
      )
    ).toBe(1)
    expect(
      scorePlaybackFeedback(
        makeFeedback({ activeListenSeconds: 10, completionRatio: 0.9, endReason: 'manual-next' })
      )
    ).toBe(1)
    expect(
      scorePlaybackFeedback(
        makeFeedback({ activeListenSeconds: 200, completionRatio: 1, endReason: 'natural-end' })
      )
    ).toBe(2)
    expect(
      scorePlaybackFeedback(
        makeFeedback({
          activeListenSeconds: 120,
          completionRatio: 0.6,
          endReason: 'natural-end',
          likedAtEnd: true,
          likedDuringPlayback: true
        })
      )
    ).toBe(5)
    expect(
      scorePlaybackFeedback(
        makeFeedback({
          activeListenSeconds: 120,
          completionRatio: 0.6,
          endReason: 'natural-end',
          likedAtEnd: true,
          likedDuringPlayback: false
        })
      )
    ).toBeNull()
    expect(
      scorePlaybackFeedback(
        makeFeedback({
          activeListenSeconds: 160,
          completionRatio: 0.8,
          endReason: 'natural-end',
          likedAtEnd: true,
          likedDuringPlayback: true
        })
      )
    ).toBe(7)
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'playback-error' }))).toBeNull()
    expect(
      scorePlaybackFeedback(
        makeFeedback({
          endReason: 'playback-error',
          likedAtEnd: true,
          likedDuringPlayback: false
        })
      )
    ).toBeNull()
    expect(
      scorePlaybackFeedback(
        makeFeedback({
          endReason: 'playback-error',
          likedAtEnd: true,
          likedDuringPlayback: true
        })
      )
    ).toBe(5)
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'app-close' }))).toBeNull()
    expect(scorePlaybackFeedback(makeFeedback({ endReason: 'queue-replaced' }))).toBeNull()
  })

  test('uses the requested presets and keeps Diverse as the default exploration profile', () => {
    expect(getHeartModePresetProfile('continuous')).toMatchObject({
      diversity: 15,
      novelty: 40,
      familiarity: 80,
      repeatTolerance: 60,
      seedCount: 1
    })
    expect(getHeartModePresetProfile('balanced')).toMatchObject({
      diversity: 45,
      novelty: 60,
      familiarity: 55,
      repeatTolerance: 35,
      seedCount: 2
    })
    expect(getHeartModePresetProfile('diverse')).toMatchObject({
      diversity: 80,
      novelty: 75,
      familiarity: 35,
      repeatTolerance: 20,
      seedCount: 4,
      maxSameArtistDistance: 4,
      maxSameSeedDistance: 2
    })
    expect(getHeartModePresetProfile('explore')).toMatchObject({
      diversity: 95,
      novelty: 95,
      familiarity: 15,
      repeatTolerance: 5,
      seedCount: 5
    })
  })

  test('persists a cross-session cooldown and supplements candidates with multiple seeds', () => {
    const main = readSource('src/renderer/main.ts') + readSource('src/renderer/utils/heartModeController.ts')
    const history = readSource('src/renderer/utils/heartModeHistory.ts')
    const scorer = readSource('src/renderer/utils/heartModeScorer.ts')
    const seedSelector = readSource('src/renderer/utils/heartModeSeedSelector.ts')
    const reranker = readSource('src/renderer/utils/heartModeReranker.ts')
    const feedback = readSource('src/renderer/utils/playbackFeedback.ts')
    const profile = readSource('src/renderer/utils/heartModeProfile.ts')
    const session = readSource('src/renderer/utils/heartModeSession.ts')
    const engine = readSource('src/renderer/utils/heartModeEngine.ts')
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const player = readSource('src/renderer/store/player.ts')
    const virtualTrackList = readSource('src/renderer/components/VirtualTrackList.vue')

    expect(main).toContain('dataStore.fetchPlayHistory()')
    expect(main).toContain('getRecentNeteaseTrackIDs(dataStore.user.userId)')
    expect(main).toContain('profile.seedCount')
    expect(main).toContain('const branchResults = await Promise.all(')
    expect(main).toContain('fetchHeartModeCandidatePool(')
    expect(main).toContain('recommendationsBySeed.set(')
    expect(main).toContain('interleaveHeartModeSeedCandidates(')
    expect(main).not.toContain('novelCandidateCount')
    expect(main).toContain('rankHeartModeCandidatesWithScores({')
    expect(main).toContain('historyEntries: getHeartModeHistory(')
    expect(main).toContain('feedbackEntries: playbackFeedback.value')
    expect(main).toContain('rerankHeartModeCandidatesWithDecisions({')
    expect(main).toContain('likedTrackIDs,')
    expect(player).toContain('recordHeartModeTrackIDs([trackID], listeningAccountId.value)')
    expect(reranker).toContain('const maxFamiliarCount = Math.max(')
    expect(reranker).toContain('const familiarityCapReached = selectedFamiliarCount >= maxFamiliarCount')
    expect(scorer).toContain('const familiarityWeight = 0.45 * familiarityLevel')
    expect(seedSelector).toContain('interleaveHeartModeSeedCandidates')
    expect(seedSelector).toContain('for (let rank = 0; rank < maxBranchLength; rank += 1)')
    expect(reranker).toContain('maxSameArtistDistance')
    expect(reranker).toContain('maxSameSeedDistance')
    expect(reranker).toContain('totalViolation')
    expect(history).toContain("HEART_MODE_HISTORY_V1_KEY = 'vutronmusic-heart-mode-history-v1'")
    expect(history).toContain("HEART_MODE_HISTORY_KEY = 'vutronmusic-heart-mode-history-v2'")
    expect(history).toContain('MAX_HEART_MODE_HISTORY = 500')
    expect(history).toContain('calculateHeartModeRepeatPenalty')
    expect(history).not.toContain('HEART_MODE_HISTORY_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000')
    expect(scorer).toContain('aggregateTrackFeedbackScore')
    expect(scorer).toContain('rankHeartModeCandidatesByScore')
    expect(scorer).toContain('recentPlayed ? 0 : 1')
    expect(main).toContain('initializePlaybackFeedback(playerStore)')
    expect(main).toContain("markPlaybackEndReason('heart-mode-restart')")
    expect(main).toContain('createHeartModeSession({')
    expect(feedback).toContain("PLAYBACK_FEEDBACK_KEY = 'vutronmusic-playback-feedback-v1'")
    expect(feedback).toContain('activeListenSeconds')
    expect(feedback).toContain('activeProgressSeconds')
    expect(feedback).toContain('likedDuringPlayback')
    expect(feedback).toContain('window.vutronmusic?.progress')
    expect(feedback).toContain("case '_playNextTrack':")
    expect(feedback).toContain("return 'manual-next'")
    expect(feedback).toContain("finalizeActivePlayback('app-close')")
    expect(profile).toContain("HEART_MODE_PROFILE_KEY = 'vutronmusic-heart-mode-profile-v1'")
    expect(profile).toContain('HEART_MODE_CUSTOM_ALGORITHM_KEY')
    expect(profile).toContain('DEFAULT_HEART_MODE_PROFILE')
    expect(profile).toContain('persistProfile()')
    expect(profile).toContain('persistCustomAlgorithmEnabled()')
    expect(profile).toContain('stopPersistWatch = watch')
    expect(profile).toContain('stopAlgorithmPersistWatch = watch')
    expect(session).toContain("HEART_MODE_SESSION_KEY = 'vutronmusic-heart-mode-session-v1'")
    expect(session).toContain('sourceSeedByTrackID')
    expect(session).toContain('branchStates')
    expect(session).toContain('consecutiveQuickSkips')
    expect(session).toContain('pendingTrackIDs')
    expect(session).toContain('enqueuedTrackIDs')
    expect(session).toContain('calculateNextHeartModeBranchState')
    expect(engine).toContain('HEART_MODE_INITIAL_QUEUE_SIZE = 12')
    expect(engine).toContain('HEART_MODE_REFILL_THRESHOLD = 5')
    expect(engine).toContain('HEART_MODE_REFILL_COUNT = 8')
    expect(main).toContain('replenishHeartModeRollingQueue(HEART_MODE_INITIAL_QUEUE_SIZE - 1)')
    expect(main).toContain('pinSeedFirst: false')
    expect(main).toContain('branchScoreBySeedID: getHeartModeBranchScoreMap()')
    expect(main).toContain('playerStore.updateHeartModeQueue(slots, result.trackIDs)')
    expect(main).toContain('shouldReplenishHeartModeQueue(')
    expect(feedback).toContain('applyHeartModeFeedbackToSession({')
    expect(player).toContain('const updateHeartModeQueue =')
    expect(settings).not.toContain('settings.heartModeProfile.title')
    expect(settings).not.toContain('v-model="selectedHeartModeMode"')
    expect(settings).not.toContain("heartModeProfile.mode === 'custom'")
    expect(settings).not.toContain("updateHeartModeAdvanced('maxSameArtistDistance', $event)")
    expect(settings).not.toContain("updateHeartModeAdvanced('maxSameSeedDistance', $event)")
    expect(player).toContain("markPlaybackEndReason('natural-end')")
    expect(player).toContain("markPlaybackEndReason('playback-error')")
    expect(player).toContain('return playNextFMTrack()')
    expect(player).toContain('return playNext()')
    expect(virtualTrackList).toContain("markPlaybackEndReason('manual-select')")
  })
})

test.describe('desktop lyric partial passthrough', () => {
  const region = { x: 100, y: 50, width: 45, height: 35 }

  test('keeps the cover-control region interactive', () => {
    expect(isPointInsideRectangle({ x: 110, y: 60 }, region, 2)).toBe(true)
    expect(isPointInsideRectangle({ x: 98, y: 48 }, region, 2)).toBe(true)
  })

  test('keeps the lyric region outside the interactive hit target', () => {
    expect(isPointInsideRectangle({ x: 200, y: 60 }, region, 2)).toBe(false)
    expect(isPointInsideRectangle({ x: 110, y: 100 }, region, 2)).toBe(false)
  })
})

test.describe('desktop feature integration', () => {
  test('keeps strict CSP while enabling Vue I18n JIT AST compilation', () => {
    const csp = readSource('src/main/security/contentSecurityPolicy.ts')
    const vite = readSource('vite.config.ts')

    expect(csp).toContain('"script-src \'self\'"')
    expect(csp).not.toContain("'unsafe-eval'")
    expect(vite).toContain('__INTLIFY_JIT_COMPILATION__: true')
    expect(vite).toContain('__INTLIFY_DROP_MESSAGE_COMPILER__: false')
  })

  test('includes queue-end sleep actions and preset editing tools', () => {
    const sleepTimer = readSource('src/renderer/utils/sleepTimerSettings.ts')
    const presetDraft = readSource('src/renderer/utils/osdPresetDraftState.ts')
    const presetTransfer = readSource('src/renderer/utils/osdPresetTransferPreview.ts')

    expect(sleepTimer).toContain("'queueEnd'")
    expect(sleepTimer).toContain("SleepTimerAction = 'pause' | 'quit'")
    expect(sleepTimer).toContain('completeSleepTimerAtQueueEnd')
    expect(presetDraft).toContain('未保存修改')
    expect(presetDraft).toContain('撤销本次修改')
    expect(presetTransfer).toContain('vutronmusic-osd-template-bundle')
    expect(presetTransfer).toContain('vutronmusic-osd-preset')
    expect(presetTransfer).toContain('导出模版')
    expect(presetTransfer).toContain('导入模版')
    expect(presetTransfer).toContain('templates')
    expect(presetTransfer).toContain('const askConflictResolution =')
    expect(presetTransfer).toContain("replaceOne: '替换'")
    expect(presetTransfer).toContain("skipOne: '跳过'")
    expect(presetTransfer).not.toContain("replaceAll:")
    expect(presetTransfer).not.toContain("skipAll:")
    expect(presetTransfer).toContain("select.addEventListener('change', showSelectedPresetPreview)")
    expect(presetTransfer).toContain('resolveSelectedSettings(select.value)')
    expect(presetTransfer).toContain(
      'event.key === PRESETS_STORAGE_KEY || event.key === BUILTIN_OVERRIDES_STORAGE_KEY'
    )
    expect(presetTransfer).toContain(
      "button.addEventListener('click', refreshPreviewAfterPresetAction)"
    )
  })

  test('allows context menus to be dismissed without choosing an action', () => {
    const contextMenu = readSource('src/renderer/components/ContextMenu.vue')

    expect(contextMenu).toContain("document.addEventListener('pointerdown'")
    expect(contextMenu).toContain("document.addEventListener('keydown'")
    expect(contextMenu).toContain("event.key !== 'Escape'")
    expect(contextMenu).toContain('const shouldToggleClosed =')
    expect(contextMenu).toContain('if (shouldToggleClosed) return')
  })

  test('uses one shared speed button across player layouts without the removed pitch dialog', () => {
    const speed = readSource('src/renderer/components/PlaybackSpeedButton.vue')
    const playerBar = readSource('src/renderer/components/PlayerBar.vue')
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')
    const creativePlayer = readSource('src/renderer/components/CreativePlayer.vue')

    expect(speed).toContain('const rates = [0.5, 0.75, 1, 1.25, 1.5, 2]')
    expect(speed).toContain('playbackRate.value = rates.find(')
    for (const layout of [playerBar, commonPlayer, creativePlayer]) {
      expect(layout).toContain('<PlaybackSpeedButton />')
      expect(layout).not.toContain('<ModalPitch')
      expect(layout).not.toContain('<ModalPlayback')
    }
  })

  test('keeps Classic cover, lyrics and lyric timing tools visually aligned', () => {
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')
    const lyricPage = readSource('src/renderer/components/LyricPage.vue')

    expect(commonPlayer).toContain("'calc(100% - 72px)'")
    expect(commonPlayer).toContain("'24px'")
    expect(commonPlayer).toContain('flex: 0 1 45%')
    expect(commonPlayer).toContain('align-items: flex-end')
    expect(commonPlayer).toContain('flex: 1 1 55%')
    expect(lyricPage).toContain('width: 44px')
    expect(lyricPage).toContain('height: 44px')
    expect(lyricPage).toContain('width: 22px')
    expect(lyricPage).toContain('height: 22px')
  })

  test('centers the Classic cover when lyrics are absent or the window becomes portrait', () => {
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')

    expect(commonPlayer).toContain('&.no-lyric {')
    expect(commonPlayer).toContain('flex: 1 1 100%')
    expect(commonPlayer).toContain('flex: 0 0 0')
    expect(commonPlayer).toContain('width: 0')
    expect(commonPlayer).toContain('overflow: hidden')
    expect(commonPlayer).toContain('&.isMobile {')
    expect(commonPlayer).toContain('width: 100%')
    expect(commonPlayer).toContain('align-items: center')
  })

  test('keeps the Classic lyric toolbar and comments inside the viewport tool lane', () => {
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')
    const commentList = readSource('src/renderer/components/CommentList.vue')
    const writeComment = readSource('src/renderer/components/WriteComment.vue')

    expect(commonPlayer).toContain('padding: 0 0 0 clamp(20px, 3vw, 44px)')
    expect(commonPlayer).toContain("'40px 72px 10px 4vh'")
    expect(commentList).toContain('flex: 1 1 auto')
    expect(commentList).toContain('min-height: 0')
    expect(commentList).toContain('flex: 0 0 auto')
    expect(writeComment).toContain('height: 44px')
  })

  test('toggles PlayerBar mute and keeps continuous sliders position-aware', () => {
    const playerBar = readSource('src/renderer/components/PlayerBar.vue')
    const slider = readSource('src/renderer/components/VueSlider.vue')
    const zhHans = readSource('src/renderer/locales/zh-hans.json')
    const zhHant = readSource('src/renderer/locales/zh-hant.json')
    const en = readSource('src/renderer/locales/en.json')

    expect(playerBar).toContain('@click.stop="toggleMute"')
    expect(playerBar).toContain('volumeBeforeMuted.value = volume.value')
    expect(playerBar).toContain('volume.value = restoreVolume')
    expect(playerBar).toContain("$t('player.unmute')")
    expect(playerBar).not.toContain(':dot-style="{ display: \'none\' }"')
    expect(slider).toContain('class="vue-slider-dot"')
    expect(slider).toContain('const dotStyle = computed')
    expect(slider).toContain('normalizedValue.value * 100')
    for (const locale of [zhHans, zhHant, en]) {
      expect(locale).toContain('\"unmute\"')
    }
  })

  test('uses the accent color for current settings values', () => {
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const sharedFeatures = readSource('src/renderer/utils/v327FeatureShared.ts')

    expect(settings).toContain(':deep(.custom-select .custom-text) {')
    expect(settings).toContain('color: var(--color-primary);')
    expect(settings).toContain('input.text-input {')
    expect(settings).toContain('.font-size-value {')
    expect(settings).toContain('.slider-value {')
    expect(settings).toContain('.keyboard-input {')
    expect(sharedFeatures).toContain("color: var(--color-primary);")
  })

  test('keeps injected settings controls theme-aware and activates custom accent colors', () => {
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const settingsStore = readSource('src/renderer/store/settings.ts')
    const sharedFeatures = readSource('src/renderer/utils/v327FeatureShared.ts')
    const zhLocale = readSource('src/renderer/locales/zh-hans.json')

    expect(settings).toContain('v-for="color of standardThemeColors"')
    expect(settings).toContain('@click.capture="applyCustomizeColor"')
    expect(settings).toContain(':width="54"')
    expect(settings).toContain(':height="54"')
    expect(settings).toContain('@update:value="selectCustomizeColor"')
    expect(settings).toContain('const applyCustomizeColor = () => {')
    expect(settings).toContain('const selectCustomizeColor = (value: string) => {')
    expect(settings).toContain('customizeColor.value.color = value')
    expect(settings).toContain('changeColor(customizeColor.value)')

    for (const name of ['green', 'red', 'pink', 'gold']) {
      expect(settingsStore).toContain(`name: '${name}'`)
      expect(zhLocale).toContain(`"${name}"`)
    }
    expect(settingsStore).toContain('const ensureThemeColors = () => {')
    expect(sharedFeatures).toContain('color: var(--color-primary);')
    expect(sharedFeatures).toContain('background: var(--color-secondary-bg);')
    expect(sharedFeatures).toContain('.vutronmusic-v327-controls button {')
  })

  test('keeps update diagnostics actions readable in dark mode', () => {
    const latestVersion = readSource('src/renderer/components/UpdateDiagnostics.vue')

    expect(latestVersion).toContain('.diagnostic-panel {')
    expect(latestVersion).toContain('.diagnostic-panel__actions {')
    expect(latestVersion).toContain('color: var(--color-text);')
    expect(latestVersion).toContain('font: inherit;')
  })

  test('applies fade-in only after audio playback has started', () => {
    const player = readSource('src/renderer/store/player.ts')
    const replacePlaylist = player.slice(
      player.indexOf('const replacePlaylist = async'),
      player.indexOf('const replaceCurrentTrack = async')
    )
    const replaceCurrentTrack = player.slice(
      player.indexOf('const replaceCurrentTrack = async'),
      player.indexOf('const resolveNeteaseScrobbleSourceID =')
    )
    const play = player.slice(
      player.indexOf('const play = async'),
      player.indexOf('const pause = async')
    )

    expect(replacePlaylist).not.toContain('await smoothGain(0, 0)')
    expect(replaceCurrentTrack).not.toContain('await smoothGain(0, 0)')
    expect(player).toContain('await smoothGain(0, fade)')
    expect(play).toContain('await smoothGain(0, 0)')
    expect(play).toContain('await audio.play()')
    expect(play).toContain('void smoothGain(volume.value, fade)')
    expect(play.indexOf('await audio.play()')).toBeLessThan(
      play.indexOf('void smoothGain(volume.value, fade)')
    )
  })

  test('makes Classic volume step icons functional and self-describing', () => {
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')
    const zhHans = readSource('src/renderer/locales/zh-hans.json')
    const zhHant = readSource('src/renderer/locales/zh-hant.json')
    const en = readSource('src/renderer/locales/en.json')

    expect(commonPlayer).toContain('@click="adjustVolume(-0.05)"')
    expect(commonPlayer).toContain('@click="adjustVolume(0.05)"')
    expect(commonPlayer).toContain("$t('player.volumeDown')")
    expect(commonPlayer).toContain("$t('player.volumeUp')")
    expect(commonPlayer).toContain('Math.min(1, Math.max(0, volume.value + delta))')
    expect(commonPlayer).toContain('Math.round(nextVolume * 100) / 100')
    for (const locale of [zhHans, zhHant, en]) {
      expect(locale).toContain('\"volumeDown\"')
      expect(locale).toContain('\"volumeUp\"')
    }
  })

  test('keeps Classic track metadata readable and player actions self-describing', () => {
    const commonPlayer = readSource('src/renderer/components/CommonPlayer.vue')
    const playPage = readSource('src/renderer/views/PlayPage.vue')
    const zhHans = readSource('src/renderer/locales/zh-hans.json')
    const zhHant = readSource('src/renderer/locales/zh-hant.json')
    const en = readSource('src/renderer/locales/en.json')

    expect(commonPlayer).toContain(':title="currentTrack?.name || \'\'"')
    expect(commonPlayer).toContain(':title="trackDetailsTitle"')
    expect(commonPlayer).toContain("$t('player.switchTranslation')")
    expect(commonPlayer).toContain("$t('player.addToPlaylist')")
    expect(commonPlayer).toContain("$t('player.moreActions')")
    expect(commonPlayer).toContain("$t(playing ? 'player.pause' : 'player.play')")
    expect(commonPlayer).toContain("$t('player.shuffle')")
    expect(commonPlayer).toContain(
      '-webkit-line-clamp: 2;\n          line-clamp: 2;\n          line-height: 1.28'
    )
    expect(playPage).toContain("$t('player.playerTheme')")
    expect(playPage).toContain("$t('player.collapsePlayer')")
    expect(playPage).toContain("t('player.showComments')")
    for (const locale of [zhHans, zhHant, en]) {
      expect(locale).toContain('\"switchTranslation\"')
      expect(locale).toContain('\"collapsePlayer\"')
      expect(locale).toContain('\"showFullLyrics\"')
    }
  })

  test('routes Linux update checks through the Electron session network stack', () => {
    const updater = readSource('src/main/checkUpdate.ts')

    expect(updater).toContain(
      "import { BrowserWindow, app, dialog, session, shell } from 'electron'"
    )
    expect(updater).toContain('session.defaultSession.fetch(RELEASE_API_URL')
    expect(updater).not.toContain('await fetch(RELEASE_API_URL')
  })

  test('restores auto-hidden Windows desktop lyrics and keeps idle hiding active', () => {
    const mainIndex = readSource('src/main/index.ts')
    const osdPreload = readSource('src/preload/osdWin.ts')

    expect(mainIndex).toContain('const pollInterval = Constants.IS_WINDOWS ? 32')
    expect(mainIndex).toContain('screen.getCursorScreenPoint()')
    expect(mainIndex).toContain('const moved =')
    expect(mainIndex).toContain("lyricWin.webContents.send('mouseInWindow', isInWindow)")
    expect(mainIndex).toContain("lyricWin.webContents.send('mouseInWindow', true)")
    expect(mainIndex).toContain('Constants.IS_WINDOWS && isInWindow && moved')
    expect(mainIndex).toContain(
      "lyricWin.webContents.send('set-isLock', Boolean(store.get('osdWin.isLock')))"
    )
    expect(mainIndex).toContain('this.checkOsdMouseLeave()')
    expect(mainIndex).toContain(
      'this.checkInterval = setInterval(updateMouseInWindowState, pollInterval)'
    )

    expect(osdPreload).toContain('let osdLocked =')
    expect(osdPreload).toContain('let mouseInside = false')
    expect(osdPreload).toContain('const restoreRootVisibility = () => {')
    expect(osdPreload).toContain('const scheduleLockedAutoHide = () => {')
    expect(osdPreload).toContain('if (!osdLocked || !mouseInside) return')
    expect(osdPreload).toContain('showButtonWhenLock')
    expect(osdPreload).toContain("ipcRenderer.on('mouseInWindow', handleMouseInWindow)")
    expect(osdPreload).toContain("ipcRenderer.on('set-isLock', handleSetIsLock)")
    expect(osdPreload).toContain('osdLocked = Boolean(value)')
    expect(osdPreload).toContain('scheduleLockedAutoHide()')
    expect(osdPreload).toContain("root.style.opacity = '0.02'")
    expect(osdPreload).toContain("root.style.opacity = '1'")
    expect(osdPreload).toContain("root.addEventListener('mouseleave', () => {")
    expect(osdPreload).toContain("root.addEventListener('mousemove', () => {")
    expect(osdPreload).not.toContain('const lockClassObserver = new MutationObserver')
  })

  test('fully restores desktop lyric interaction after unlock', () => {
    const passthrough = readSource('src/main/osdPartialMousePassthrough.ts')
    const ipcs = readSource('src/main/IPCs.ts')
    const mainIndex = readSource('src/main/index.ts')
    const osd = readSource('src/renderer/views/OSDLyric.vue')
    const header = readSource('src/renderer/components/OsdHeader.vue')
    const preload = readSource('src/preload/osdWin.ts')

    expect(passthrough).toContain("store.get('osdWin.isLock')")
    expect(passthrough).toContain('temporaryIgnoreOverride')
    expect(passthrough).toContain('appliedLocked')
    expect(passthrough).toContain('setIgnoreMouse(state, false)')
    expect(passthrough).toContain('setIgnoreMouse(state, !(insideLockButton || insideVisibleControls))')
    expect(passthrough).toContain('state.window.setVisibleOnAllWorkspaces(locked)')
    expect(passthrough).not.toContain('state.window.setFocusable(')
    expect(passthrough).not.toContain('state.window.setMovable(')
    expect(passthrough).not.toContain('state.window.setResizable(')
    expect(passthrough).not.toContain('let globalLocked = false')
    expect(passthrough).not.toContain('globalLocked = payload.locked')

    expect(ipcs).not.toContain("store.set('osdWin.isLock', ignore)")
    expect(ipcs).not.toContain("store.set('osdWin.isLock', isLock)")
    expect(ipcs).toContain("lyricWin?.webContents.send('set-isLock', Boolean(value))")
    expect(ipcs).not.toContain('lrc.toggleMouseIgnore()')

    expect(mainIndex).not.toContain('this.toggleMouseIgnore()\n      this.checkOsdMouseLeave()')
    expect(preload).toContain("'updateOsdState'")
    expect(preload).toContain("'set-isLock'")
    expect(osd).toContain("window.mainApi?.send('updateOsdState', { isLock: nextLocked })")
    expect(osd).toContain("subscribeMainEvent('set-isLock', handleSetIsLock)")
    expect(osd).toContain("window.mainApi?.send('osd-control-hit-region'")
    expect(header).not.toContain('@click="lockLyrics"')
    expect(header).not.toContain("window.mainApi?.send('updateOsdState', { isLock: true })")
  })

  test('keeps desktop lyric playback independent from main-window input focus', () => {
    const ipcs = readSource('src/main/IPCs.ts')
    const preload = readSource('src/preload/index.ts')
    const player = readSource('src/renderer/store/player.ts')

    expect(ipcs).toContain("message === 'playOrPauseFromOsd'")
    expect(ipcs).toContain("win.webContents.send('play-from-osd')")
    expect(preload).toContain("'play-from-osd'")
    expect(player).toContain("onPlayerIpc('play-from-osd'")
    expect(player).toContain("onPlayerIpc('play', () => {")
  })

  test('shows the Windows tray context menu without requiring the main window', () => {
    const tray = readSource('src/main/tray.ts')

    expect(tray).toContain("this._tray.on('right-click'")
    expect(tray).toContain('this._tray.popUpContextMenu(this._contextMenu)')
    expect(tray).toContain('if (Constants.IS_WINDOWS) {')
    expect(tray).toContain('this._tray.setContextMenu(null)')
    expect(tray).toContain('this.applyContextMenuBinding()')
  })

  test('binds Linux and macOS tray menus without recursive helper calls', () => {
    const tray = readSource('src/main/tray.ts')
    const helperStart = tray.indexOf('private applyContextMenuBinding()')
    const helperEnd = tray.indexOf('\n  createTray()', helperStart)
    const helper = tray.slice(helperStart, helperEnd)

    expect(helper).toContain('this._tray.setContextMenu(this._contextMenu)')
    expect(helper).not.toContain('this.applyContextMenuBinding()')
  })

  test('toggles the main window by visibility rather than transient focus', () => {
    const ipcs = readSource('src/main/IPCs.ts')

    expect(ipcs).toContain('const revealMainWindowFromOsd =')
    expect(ipcs).toContain('if (win.isMinimized()) win.restore()')
    expect(ipcs).toContain('win.isMinimized() || !win.isVisible()')
    expect(ipcs).not.toContain('win.isMinimized() || !win.isVisible() || !win.isFocused()')
    expect(ipcs).toContain('win.hide()')
    expect(ipcs).toContain('revealMainWindowFromOsd(win)')
  })

  test('uses exactly one desktop-lyric play toggle route', () => {
    const constants = readSource('src/main/utils/Constants.ts')
    const ipcs = readSource('src/main/IPCs.ts')
    const player = readSource('src/renderer/store/player.ts')

    expect(constants).not.toContain("import '../osdPlaybackBridge'")
    expect(ipcs).toContain("message === 'playOrPauseFromOsd'")
    expect(ipcs).toContain("win.webContents.send('play-from-osd')")
    expect(player).toContain("onPlayerIpc('play-from-osd'")
    expect(player).toContain('watch(playing, (value) => {')
  })

  test('renders concise release notes as cleaned bullet points', () => {
    const latestVersion = readSource('src/renderer/components/LatestVersion.vue')

    expect(latestVersion).toContain('v-if="releaseNoteItems.length"')
    expect(latestVersion).toContain('MAX_RELEASE_NOTE_ITEMS = 8')
    expect(latestVersion).toContain('buildReleaseNoteItems')
    expect(latestVersion).not.toContain('v-same-html="latestVersion?.updateInfo?.releaseNotes')
  })

  test('uses the same pill toggle geometry across settings controls', () => {
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const coverControls = readSource('src/renderer/utils/osdCoverControlsSettings.ts')

    expect(settings).toContain('.toggle input + label {')
    expect(settings).toContain('height: 24px;')
    expect(settings).toContain('width: 44px;')
    expect(settings).toContain('border-radius: 999px;')
    expect(settings).toContain('height: 18px;')
    expect(settings).toContain('width: 18px;')
    expect(settings).toContain('border-radius: 50%;')
    expect(settings).toContain('left: 23px;')

    expect(coverControls).toContain('width: 44px;')
    expect(coverControls).toContain('height: 24px;')
    expect(coverControls).toContain('border-radius: 999px;')
    expect(coverControls).toContain('width: 18px;')
    expect(coverControls).toContain('height: 18px;')
    expect(coverControls).toContain('border-radius: 50%;')
    expect(coverControls).toContain('padding: 0 24px 10px 0;')
    expect(coverControls).toContain('width: 164px;')
    expect(coverControls).toContain('min-width: 164px;')
    expect(coverControls).toContain('justify-content: flex-end;')
  })

  test('matches the Linux desktop launcher to Electron actual WM_CLASS', () => {
    const main = readSource('src/main/index.ts')
    const builder = readSource('buildAssets/builder/config.js')

    expect(main).not.toContain("app.commandLine.appendSwitch('class', 'vutron')")
    expect(builder).toContain("StartupWMClass: 'VutronMusic'")
    expect(builder).toContain("executableName: 'vutron'")
  })

  test('restores and explicitly reveals persisted desktop lyrics', () => {
    const main = readSource('src/main/index.ts')

    expect(main).toContain('this.initOSDWindow()')
    expect(main).toContain('this.handleOSDWindowEvents()')
    expect(main).toContain('await lyricWin.loadURL(Constants.APP_OSD_URL)')
    expect(main).toContain('lyricWin.showInactive()')
    expect(main).toContain("log.error('[OSD] Failed to load desktop lyric window:'")
    expect(main).toContain('if (this.lyricWin?.isDestroyed()) this.lyricWin = null')
  })

  test('keeps language switching reactive across Vue and injected controls', () => {
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const shared = readSource('src/renderer/utils/v327FeatureShared.ts')
    const select = readSource('src/renderer/components/CustomSelect.vue')
    const playbackSpeed = readSource('src/renderer/components/PlaybackSpeedButton.vue')
    const diagnostics = readSource('src/renderer/components/UpdateDiagnostics.vue')
    const compact = readSource('src/renderer/components/CompactCoverControls.vue')

    expect(settings).toContain('setFeatureLanguage(value as SupportedLanguage)')
    expect(settings).toContain('const languageOption = computed(() => [')
    expect(settings).toContain('const translateOptions = computed(() => [')
    expect(shared).toContain("FEATURE_LANGUAGE_CHANGE_EVENT = 'vutronmusic-language-change'")
    expect(shared).toContain('const featureLanguage = ref<SupportedLanguage>')
    expect(shared).toContain('refreshInjectedControlsForLanguage')
    expect(select).toContain("t('common.selectPlaceholder')")
    expect(select).toContain("t('common.searchPlaceholder')")
    expect(playbackSpeed).toContain("$t('contextMenu.playBackSpeed')")
    expect(diagnostics).toContain('settings.update.diagnostics.title')
    expect(compact).toContain('computed(() => TEXTS[resolveFeatureLanguage()])')
  })

  test('registers diagnostics and playback-history integrations', () => {
    const constants = readSource('src/main/utils/Constants.ts')
    const main = readSource('src/renderer/main.ts')
    const playPage = readSource('src/renderer/views/PlayPage.vue')

    expect(constants).toContain("import '../runtimeDiagnostics'")
    expect(main).toContain('initializePlaybackHistory(playerStore)')
    expect(main).toContain('initializeTrackLyricOffset(playerStore)')
    expect(playPage).toContain('<PlaybackHistoryModal />')
    expect(playPage).toContain('<TrackLyricOffsetModal />')
  })

  test('keeps Heart Mode assistant draggable, theme-aware and visually consistent', () => {
    const assistant = readSource('src/renderer/components/HeartModeAssistant.vue')
    const app = readSource('src/renderer/App.vue')

    expect(assistant).toContain('@pointerdown="startDrag"')
    expect(assistant).toContain('vutronmusic-heart-mode-assistant-position-v1')
    expect(assistant).toContain('clampAssistantPosition')
    expect(assistant).toContain('panelHorizontalClass')
    expect(assistant).toContain('panelVerticalClass')
    expect(assistant).toContain('settingsStore.theme.appearance')
    expect(assistant).toContain('.heart-mode-assistant.is-dark .heart-mode-trigger')
    expect(assistant).toContain('background: var(--color-primary)')
    expect(assistant).toMatch(/class="heart-action-button(?:\s+[^"]*)?"/)
    expect(assistant).not.toContain('button:first-child')
    expect(assistant).not.toContain('button:last-child')
    expect(assistant).toContain('strategyScoreBullets')
    expect(assistant).toContain('strategyFeedbackBullets')
    expect(assistant).toContain('strategyControlBullets')
    expect(assistant).toContain('v-for="bullet in item.bullets"')
    expect(assistant).not.toContain('v-if="shouldShowAssistant"')
    expect(assistant).not.toContain('window.env?.isMac')
    expect(app).toContain('<HeartModeAssistant />')
    expect(app).toContain('resolveHeartModeSourceSeedId(activeSession, trackId) === null')
    expect(app).toContain('const syncHeartModePlaylistSource = () =>')
    expect(app).not.toContain('syncLinuxHeartModePlaylistSource')
    expect(app).not.toContain(
      "if (!window.env?.isLinux || playlistSource.value?.type === 'intelligence') return"
    )
  })

  test('keeps Heart Mode controls in the assistant only and shares runtime state', () => {
    const assistant = readSource('src/renderer/components/HeartModeAssistant.vue')
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const profile = readSource('src/renderer/utils/heartModeProfile.ts')
    const session = readSource('src/renderer/utils/heartModeSession.ts')
    const main = readSource('src/renderer/utils/heartModeController.ts')
    const zhLocale = readSource('src/renderer/locales/zh-hans.json')

    expect(profile).toContain('vutronmusic-heart-mode-custom-algorithm-enabled-v1')
    expect(profile).toContain('heartModeCustomAlgorithmEnabled = ref(true)')
    expect(profile).toContain('setHeartModeCustomAlgorithmEnabled')

    expect(settings).not.toContain('heartModeProfile')
    expect(settings).not.toContain('heart-mode-custom-algorithm')
    expect(settings).not.toContain('heart-mode-custom-panel')
    expect(settings).not.toContain('../utils/heartModeProfile')

    expect(assistant).toContain('v-model="customAlgorithmEnabled"')
    expect(assistant).toContain('v-model="selectedProfileMode"')
    expect(assistant).toContain('profileCoreControls')
    expect(assistant).toContain('profile-advanced-grid')
    expect(assistant).toContain("type HeartModePanelPage = 'main' | 'settings' | 'blocklist' | 'guide'")
    expect(assistant).toContain('class="panel-tabs"')
    expect(assistant).toContain('role="tablist"')
    expect(assistant).toMatch(/class="panel-tab(?:\s+[^"]*)?"/)
    expect(assistant).toContain("panelPage = 'settings'")
    expect(assistant).toContain("panelPage = 'guide'")
    expect(assistant).toContain("panelPage = 'main'")
    expect(assistant).toContain(':aria-selected="panelPage === \'main\'"')
    expect(assistant).toContain(':aria-selected="panelPage === \'settings\'"')
    expect(assistant).toContain(':aria-selected="panelPage === \'guide\'"')
    expect(assistant).not.toContain('class="back-button"')
    expect(assistant).not.toContain('class="nav-card"')
    expect(assistant).toContain('currentProfileModeDescription')
    expect(assistant).toContain('modeContinuousDesc')
    expect(assistant).toContain('modeBalancedDesc')
    expect(assistant).toContain('modeDiverseDesc')
    expect(assistant).toContain('modeExploreDesc')
    expect(assistant).toContain('modeCustomDesc')
    expect(assistant).toContain('profile-summary')
    expect(assistant).toContain('profile-control-hint')
    expect(assistant).toContain('seedConceptTitle')
    expect(assistant).toContain('seedCountHint')
    expect(assistant).toContain("branchTitle: '兴趣分支的实时偏好'")
    expect(assistant).toContain('branchHint')
    expect(assistant).toContain('branch-section-hint')
    expect(assistant).not.toContain('<details class="profile-card"')
    expect(assistant).not.toContain('<details class="strategy-card"')
    expect(assistant).toContain(':disabled="!customAlgorithmEnabled || !session"')

    expect(zhLocale).toContain('"diversityHint"')
    expect(zhLocale).toContain('"noveltyHint"')
    expect(zhLocale).toContain('"familiarityHint"')
    expect(zhLocale).toContain('"repeatToleranceHint"')
    expect(zhLocale).toContain('"seedConceptTitle"')
    expect(zhLocale).toContain('"seedCountHint"')

    expect(main).toContain('const startBasicHeartModeQueue = async')
    expect(main).toMatch(/\.slice\(\s*0,\s*HEART_MODE_TARGET_COUNT\s*\)/)
    expect(main).toContain("replacePlaylist('intelligence', playlistID, playableTrackIDs, 0)")
    expect(main).toContain('if (!heartModeCustomAlgorithmEnabled.value) {')
    expect(main).toContain('clearCurrentHeartModeSession()')
    expect(main).toContain('!heartModeCustomAlgorithmEnabled.value ||')
    expect(session).toContain(
      'if (!heartModeCustomAlgorithmEnabled.value || !currentSession) return null'
    )
  })

  test('supports custom cache limits and keeps settings controls aligned', () => {
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const settingsFluidLayout = readSource('src/renderer/assets/css/settings-fluid-layout.scss')
    const settingsStore = readSource('src/renderer/store/settings.ts')
    const mainUtils = readSource('src/main/utils/index.ts')
    const zhLocale = readSource('src/renderer/locales/zh-hans.json')

    expect(settingsStore).toContain('customSizeLimit: 10240')
    expect(settings).toContain('v-model="cacheSizeLimitSelection"')
    expect(settings).toContain("cacheSizeLimitSelection === 'custom'")
    expect(settings).toContain('v-model.number="customCacheLimitGb"')
    expect(settings).toContain('commitCustomCacheLimit')
    expect(settings).toContain('CACHE_SIZE_PRESETS')
    expect(settings).toContain('width: 164px')
    expect(settings).toContain('width: 100%')
    expect(settings).toContain('padding: 0 24px 10px 0')
    expect(settingsFluidLayout).toContain('justify-self: end')
    // Ordinary rows align right; wide preset groups deliberately fill their row.
    expect(settingsFluidLayout).toMatch(/\.item\.vutronmusic-v327-settings-item > \.right\s*\{[^}]*justify-self: stretch/)
    expect(settingsFluidLayout).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(settingsFluidLayout).toContain('width: auto !important;')
    expect(settingsFluidLayout).toContain('padding-left: 0 !important;')
    expect(settingsFluidLayout).toContain('--settings-content-right-gutter: 24px;')
    expect(settingsFluidLayout).toContain(
      'padding-right: var(--settings-content-right-gutter) !important;'
    )
    expect(settingsFluidLayout).toContain(
      'width: calc(100% - var(--settings-content-right-gutter)) !important;'
    )
    expect(settingsFluidLayout).toContain(
      '#app .system-settings :is(.update-release, .diagnostic-panel)'
    )
    expect(settingsFluidLayout).toContain(':not(.vutronmusic-v327-settings-item)')
    expect(settingsFluidLayout).toContain(':not(#osd-window-scale-baseline-setting)')
    expect(settingsFluidLayout).toContain(
      '.item.vutronmusic-v327-settings-item {'
    )
    expect(settingsFluidLayout).toContain(
      'grid-template-columns: minmax(0, 1fr) !important;'
    )
    expect(settingsFluidLayout).toContain(
      '> .vutronmusic-v327-controls {'
    )
    expect(settingsFluidLayout).not.toContain(
      'repeat(auto-fit, minmax(min(100%, 240px), 1fr))'
    )
    expect(settings).toContain(':deep(.select-wrapper)')
    expect(settings).toContain(':deep(.custom-select .custom-text)')
    expect(settings).toContain(
      '<div class="title">{{ $t(\'settings.general.musicQuality.text\') }}</div>'
    )
    expect(settings).not.toContain(
      '<div class="left">{{ $t(\'settings.general.musicQuality.text\') }}</div>'
    )
    expect(zhLocale).toContain('"customLimit"')
    expect(mainUtils).toContain("cacheByteLimit(store.get('settings.autoCacheTrack.sizeLimit'))")
    expect(cacheByteLimit(10240)).toBe(10 * 1024 ** 3)
    expect(cacheByteLimit(1536)).toBe(1.5 * 1024 ** 3)
  })

  test('spreads desktop lyric scale cards without overflowing their sections', () => {
    const osdScale = readSource('src/renderer/utils/osdWindowScaleSettings.ts')

    expect(osdScale).toContain('max-width: none !important;')
    expect(osdScale).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(osdScale).toContain('gap: clamp(18px, 2vw, 24px);')
    expect(osdScale).toContain('overflow: hidden;')
    expect(osdScale).toContain('grid-template-rows: auto auto;')
    expect(osdScale).toContain('minmax(56px, 1fr)')
    expect(osdScale).toContain('width: 100%;')
    expect(osdScale).toContain('@media (max-width: 760px)')
  })

  test('checks for updates only after an explicit user action', () => {
    const app = readSource('src/renderer/App.vue')
    const mainIndex = readSource('src/main/index.ts')
    const settings = readSource('src/renderer/views/SystemSettings.vue')
    const settingsStore = readSource('src/renderer/store/settings.ts')
    const state = readSource('src/renderer/store/state.ts')
    const zhLocale = readSource('src/renderer/locales/zh-hans.json')

    expect(app).not.toContain('general.value.autoUpdate')
    expect(app).not.toContain('checkUpdate()')
    expect(mainIndex).toContain('initAutoUpdater(this.win)')
    expect(mainIndex).not.toContain('checkForUpdates()')
    expect(settings).not.toContain('v-model="general.autoUpdate"')
    expect(settings).not.toContain('settings.update.autoUpdate')
    expect(settings).toContain('@click="handleUpdate"')
    expect(settings).toContain('void checkUpdate()')
    expect(settings).toContain('settings.update.manualOnly')
    expect(settingsStore).not.toContain('autoUpdate: true')
    expect(state).toContain("window.mainApi?.invoke('check-update')")
    expect(zhLocale).toContain('"manualOnly"')
  })

  test('uses one shared line-relative timeline for word-by-word lyric animation', () => {
    const lyricLine = readSource('src/renderer/components/LyricLine.vue')

    expect(lyricLine).toContain('const lineStart = props.item.start * 1000')
    expect(lyricLine).toContain('const duration = Math.max(end - lineStart, 1)')
    expect(lyricLine).toContain('(font.start - lineStart) / duration')
    expect(lyricLine).toContain("const keyframes = [{ backgroundPosition: '100% 0%', offset: 0 }]")
    expect(lyricLine).toContain('const timeOffset = timeMs - lineStartMs')
    expect(lyricLine).not.toContain('const start = info[0].start || props.item.start * 1000')
  })

  test('uses one shared bottom lock and unlock action for normal and compact desktop lyrics', () => {
    const osd = readSource('src/renderer/views/OSDLyric.vue')
    const header = readSource('src/renderer/components/OsdHeader.vue')

    expect(osd).toContain('class="osd-bottom-tools"')
    expect(osd).toContain(`:class="{ 'is-locked': isLock }"`)
    expect(osd).toContain('v-show="!isLock || (!isLinux && showButtonWhenLock)"')
    expect(osd).toContain('id="osd-lock"')
    expect(osd).toContain('class="osd-lock-button"')
    expect(osd).toContain(':class="{ visible: hover }"')
    expect(osd).toContain(':class="{ disabled: isLock }"')
    expect(osd).toContain("isLock ? t('settings.osdLyric.unlockAction') : t('settings.osdLyric.lockAction')")
    expect(osd).toContain(`:icon-class="isLock ? 'unlock' : 'lock'"`)
    expect(osd).toContain('@click.stop="handleLock"')
    expect(osd).toContain('width: 24px;')
    expect(osd).toContain('height: 24px;')
    expect(osd).toContain('gap: 10px;')
    expect(osd).toContain('.osd-lock-button.visible')
    expect(osd).toContain('.osd-drag-bar.disabled')
    expect(osd).toContain('visibility: hidden;')
    expect(osd).not.toContain('class="control-lock"')
    expect(osd).not.toContain('const lockStyle = computed')
    expect(header).not.toContain('icon-class="lock"')
    expect(header).not.toContain('lockLyrics')
  })

  test('keeps the desktop lyric drag handle large and dominant over resize hit zones', () => {
    const osd = readSource('src/renderer/views/OSDLyric.vue')
    const osdCss = readSource('src/renderer/assets/css/osdlyric.scss')

    expect(osd).toContain('width: clamp(112px, 24vw, 180px);')
    expect(osd).toContain('height: 26px;')
    expect(osd).toContain('width: clamp(138px, 22vw, 220px);')
    expect(osd).toContain('height: 28px;')
    expect(osd).toContain('width: 66%;')
    expect(osd).toContain('height: 6px;')
    expect(osd).toContain('opacity: 0.34;')
    expect(osd).toContain('border-radius: 999px;')
    expect(osd).toContain('width: 72%;')
    expect(osd).toContain('#main.is-custom-dragging .resize-edge')
    expect(osd).toContain('pointer-events: none !important;')
    expect(osdCss).toContain('--resize-edge-size: var(--osd-resize-edge-hit-size, 3px);')
    expect(osdCss).toContain('--resize-corner-size: var(--osd-resize-corner-hit-size, 6px);')
  })

  test('shows an update prompt for manual packages and preserves native install flow', () => {
    const updater = readSource('src/main/checkUpdate.ts')
    const ipcs = readSource('src/main/IPCs.ts')
    const preload = readSource('src/preload/index.ts')
    const state = readSource('src/renderer/store/state.ts')
    const settings = readSource('src/renderer/views/SystemSettings.vue')

    expect(updater).toContain("import { compareVersions } from 'compare-versions'")
    expect(updater).toMatch(/isUpdateAvailable:\s*Boolean\(latestRelease\)\s*&&\s*compareVersions\(version, installedVersion\) > 0/)
    expect(updater).toContain('showManualUpdateDialog')
    expect(updater).toContain('title: text.foundTitle')
    expect(updater).toContain('buttons: [text.openDownload, text.later]')
    expect(updater).toContain("foundTitle: '发现新版本'")
    expect(updater).toContain("openDownload: '打开下载安装页'")
    expect(updater).toContain('autoUpdater.downloadUpdate()')
    expect(updater).toContain('autoUpdater.quitAndInstall(false, true)')
    expect(updater).toContain('PORTABLE_EXECUTABLE_FILE')
    expect(updater).toContain('const canUseNativeUpdater = () => false')

    const releaseWorkflow = readSource('.github/workflows/build.yml')
    expect(releaseWorkflow).toContain('release/*/VutronMusic*_win_x64.exe')
    expect(releaseWorkflow).toContain('release/*/VutronMusic*_linux_amd64.deb')
    expect(releaseWorkflow).toContain('release/*/VutronMusic*_mac_arm64.dmg')
    expect(releaseWorkflow).toContain('yarn build --x64 -p never --win nsis')
    expect(releaseWorkflow).toContain('yarn build --x64 -p never --linux deb')
    expect(releaseWorkflow).toContain('yarn build --arm64 -p never --mac dmg')
    expect(releaseWorkflow).toContain('Collect exactly three release assets')
    expect(releaseWorkflow).toContain('test "${count}" = "3"')
    expect(releaseWorkflow).not.toContain('latest-win-x64.yml')
    expect(releaseWorkflow).not.toContain('latest-win-arm64.yml')
    expect(releaseWorkflow).not.toContain('--win nsis portable')

    expect(ipcs).toContain("ipcMain.handle('show-update-dialog'")
    expect(preload).toContain("'show-update-dialog'")
    expect(state).toContain("window.mainApi?.invoke('show-update-dialog', result)")
    expect(settings).toContain("window.mainApi?.invoke('show-update-dialog', latestVersion.value)")
  })
})

test.describe('modern NetEase API integration', () => {
  test('pins the upgraded API and uses level-based playback quality', () => {
    const packageJson = readSource('package.json')
    const mainUtils = readSource('src/main/utils/index.ts')
    const settings = readSource('src/renderer/views/SystemSettings.vue')

    expect(packageJson).toContain('"@neteasecloudmusicapienhanced/api": "4.40.1"')
    expect(mainUtils).toContain("url: '/song/url/v1'")
    const levels = readSource('src/shared/playbackInfo.ts')
    for (const level of ['lossless', 'hires', 'jymaster', 'sky', 'vivid'])
      expect(levels).toContain(`'${level}'`)
    expect(mainUtils).toContain('[...AUDIO_LEVELS].reverse()')
    expect(settings).toContain('AUDIO_LEVELS.map(')
    expect(settings).toContain("value: 'auto'")
  })

  test('uses cloud search plus default and hot NetEase suggestions', () => {
    const searchPage = readSource('src/renderer/views/SearchPage.vue')
    const searchBox = readSource('src/renderer/components/SearchBox.vue')
    const navBar = readSource('src/renderer/components/NavBar.vue')

    expect(searchPage).toContain('cloudSearch')
    expect(searchPage).not.toContain("import { search } from '../api/other'")
    expect(searchBox).toContain('searchDefault')
    expect(searchBox).toContain('searchHotDetail')
    expect(navBar).toContain(':suggestions="true"')
  })

  test('exposes daily history, recommendation feedback, styles, new works, and cloud management', () => {
    const dailyTracks = readSource('src/renderer/views/DailyTracks.vue')
    const trackList = readSource('src/renderer/components/VirtualTrackList.vue')
    const explore = readSource('src/renderer/views/ExplorePage.vue')
    const insights = readSource('src/renderer/views/MusicInsightsStable.vue')
    const dataStore = readSource('src/renderer/store/data.ts')

    expect(dailyTracks).toContain('historyRecommendSongsDetail')
    expect(trackList).toContain('dislikeRecommendSong')
    expect(trackList).toContain('deleteCloudSong')
    expect(explore).toContain('stylePreference')
    expect(explore).toContain('styleSongs')
    expect(explore).toContain('followedArtistNewSongs')
    expect(explore).toContain('followedArtistNewMvs')
    expect(explore.match(/:colunm-number="4"/g)?.length).toBeGreaterThanOrEqual(3)
    expect(explore.match(/:fixed-column-number="true"/g)?.length).toBeGreaterThanOrEqual(3)
    expect(explore).toContain('const PLAYLIST_PAGE_SIZE = 24')
    expect(explore).toContain('getRecommendPlayList(100, true)')
    expect(explore.match(/:is-end="!canLoadMore\(\)"/g)?.length).toBeGreaterThanOrEqual(2)
    expect(explore).toContain('class="load-more-state"')
    expect(explore).toMatch(/class="buttons playlist-filter-bar(?:\s+[^"]*)?"/)
    expect(explore).toContain('class="panel artist-filter-panel"')
    expect(explore).toContain("'artist-alpha-row': bigCat === '筛选'")
    expect(explore).toContain('grid-template-columns: 72px minmax(0, 1fr);')
    expect(explore).toContain('grid-template-columns: repeat(auto-fit, minmax(42px, 1fr));')
    expect(insights).toContain('const cloudBatchSongIds = ref<string[]>([])')
    expect(insights).not.toContain("const cloudBatchRangeStart = ref('')")
    expect(insights).not.toContain("const cloudBatchRangeEnd = ref('')")
    expect(insights).toContain('const selectedIds = new Set(cloudBatchSongIds.value)')
    expect(insights).toContain('filteredCloudBatchTracks.value.slice(from, to + 1)')
    expect(insights).toContain("t('insights.cloud.batchRangeNeedEndpoints')")
    expect(insights).toContain('cloudBatchSongIds.length < 2')
    expect(insights).toContain('const DELETE_CONCURRENCY = 3')
    expect(insights).toContain('@click="removeCloudSongs"')
    expect(insights).toContain('@click="selectCloudBatchRange"')
    expect(insights).not.toContain('@click="removeCloudSong"')
    expect(insights).not.toContain('const removeCloudSong = async')
    expect(insights).toContain('class="cloud-batch-sticky-tools"')
    expect(insights).toContain("t('insights.cloud.singleToolsTitle')")
    expect(insights).toContain("t('insights.cloud.targetIdHint')")
    expect(insights).toContain('class="cloud-rematch-controls"')
    expect(insights).toContain('class="cloud-delete-entry"')
    expect(insights).toContain('class="insights-scroll-top"')
    expect(insights).toContain('icon-class="arrow-up-alt"')
    expect(insights).toContain("const scrollToInsightsTop = (): void => scrollMainTo(0, 'smooth')")
    expect(insights).toContain('position: sticky;')
    expect(insights).toContain('top: 8px;')
    expect(insights).toContain("t('insights.cloud.batchDeleteConfirm', { count: ids.length })")
    expect(insights).toContain('// Keep batch mode open after a successful deletion')
    expect(insights).not.toContain('.cloud-batch-list {\n  max-height: 260px;')
    expect(dataStore).toContain('recentSongs(100)')
  })
})

test('keeps personal FM media compact and aligned with track info', () => {
  const fmCard = readSource('src/renderer/components/FMCard.vue')

  expect(fmCard).toContain('grid-template-columns: clamp(132px, 40%, 176px) minmax(0, 1fr);')
  expect(fmCard).toContain('column-gap: clamp(0.35rem, 1.4cqw, 0.55rem);')
  expect(fmCard).toContain('row-gap: 10px;')
  expect(fmCard).toContain('width: 100%;')
  expect(fmCard).toContain('height: 145px;')
})

test.describe('virtual list and desktop lyric preview stability', () => {
  test('guards transient IntersectionObserver refs and supports Library nested scrolling', () => {
    const virtualScroll = readSource('src/renderer/components/VirtualScrollNoHeight.vue')
    const interactionFix = readSource('src/renderer/utils/osdPreviewExploreInteractionFix.ts')

    expect(virtualScroll).toContain('const getListElement = (): HTMLElement | null =>')
    expect(virtualScroll).toContain(
      'if (element && props.enableVirtualScroll) observer.observe(element)'
    )
    expect(virtualScroll).toContain(
      'if (element && props.enableVirtualScroll) observer.unobserve(element)'
    )
    expect(interactionFix).toContain('.library .infinite-list-container')
  })

  test('keeps variable-height comments anchored while virtual scrolling', () => {
    const virtualScroll = readSource('src/renderer/components/VirtualScrollNoHeight.vue')
    const comments = readSource('src/renderer/components/CommentList.vue')
    const floorComments = readSource('src/renderer/components/CommentFloor.vue')

    expect(virtualScroll).toContain('dynamicItemSize?: boolean')
    expect(virtualScroll).toContain("itemKey?: string")
    expect(virtualScroll).toContain("const useDynamicItemSize = computed(")
    expect(virtualScroll).toContain("new ResizeObserver(() => queueDynamicMeasurement())")
    expect(virtualScroll).toContain('const anchorDelta = anchorTopAfter - anchorTopBefore')
    expect(virtualScroll).toContain('element.scrollTop += anchorDelta')
    expect(virtualScroll).toContain(':key="row._renderKey"')
    expect(virtualScroll).toContain('overflow-anchor: none;')

    expect(comments).toContain(':dynamic-item-size="true"')
    expect(comments).toContain('item-key="commentId"')
    expect(comments).toContain('const loadComment = async (): Promise<void> =>')
    expect(comments).toContain('appendUniqueComments(res.data.comments || [])')
    expect(comments).toContain('flex: 0 0 36px;')

    expect(floorComments).toContain(':dynamic-item-size="true"')
    expect(floorComments).toContain('item-key="commentId"')
    expect(floorComments).toContain('const loadFloorComment = async (pid: number): Promise<void> =>')
    expect(floorComments).toContain('appendUniqueFloorComments')
    expect(floorComments).toContain('flex: 0 0 36px;')
  })

  test('keeps live desktop lyric settings selected when reopening settings', () => {
    const presets = readSource('src/renderer/utils/osdLyricPresetSettings.ts')

    expect(presets).toContain("const CURRENT_SETTINGS_OPTION_ID = '__current-osd-settings__'")
    expect(presets).toContain('const currentMatchingPresetId = findPresetMatchingCurrentSettings()?.id')
    expect(presets).toContain('const hasUnsavedCurrentSettings = !currentMatchingPresetId')
    expect(presets).toContain('currentMatchingPresetId || CURRENT_SETTINGS_OPTION_ID')
    expect(presets).toContain('if (includeCurrentSettings)')
    expect(presets).toContain('applyButton.disabled = true')
    expect(presets).toContain('updateButton.disabled = true')
    expect(presets).toContain("select.value !== CURRENT_SETTINGS_OPTION_ID")
  })

  test('lays out desktop lyric presets as preview and control panes', () => {
    const presets = readSource('src/renderer/utils/osdLyricPresetSettings.ts')
    const transferPreview = readSource('src/renderer/utils/osdPresetTransferPreview.ts')
    const draftState = readSource('src/renderer/utils/osdPresetDraftState.ts')
    const shared = readSource('src/renderer/utils/v327FeatureShared.ts')

    expect(presets).toContain("editor.className = 'vutronmusic-osd-preset-editor'")
    expect(presets).toContain("fieldRow.className = 'vutronmusic-osd-preset-field-row'")
    expect(presets).toContain("actionRow.className = 'vutronmusic-osd-preset-action-row'")
    expect(presets).toContain('nameInput.hidden = builtIn')
    expect(presets).toContain("saveCopy: '新建预设'")
    expect(presets).toContain("saveNew: '保存新预设'")
    expect(presets).toContain('const beginCreatePreset = () => {')
    expect(presets).toContain('if (!creatingPreset) {')
    expect(presets).toContain('saveCurrentAsNewPreset()')
    expect(presets).toContain('status.textContent = text.createHint')
    expect(transferPreview).toContain("layout.className = 'vutronmusic-osd-preset-layout'")
    expect(transferPreview).toContain(
      "wrapper.className = `${FEATURE_CLASS} vutronmusic-osd-preset-preview-pane`"
    )
    expect(transferPreview).toContain(
      "controlPane.className = 'vutronmusic-osd-preset-control-pane'"
    )
    expect(transferPreview).toContain('controls.replaceChildren(layout)')
    expect(draftState).toContain("'.vutronmusic-osd-preset-preview-pane'")
    expect(shared).toContain('grid-template-columns: minmax(0, 11fr) minmax(0, 9fr);')
    expect(shared).toContain('.vutronmusic-osd-preset-preview-pane,')
    expect(shared).toContain('.vutronmusic-osd-preset-control-pane {')
    expect(shared).toContain('align-items: start;')
    expect(shared).toContain('font-size: 15px;')
    expect(shared).toContain('min-height: 112px;')
    expect(shared).toContain('.vutronmusic-osd-preset-action-row {')
    expect(shared).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(shared).toContain('min-width: 0;')
    expect(shared).toContain('.vutronmusic-template-conflict-overlay {')
    expect(shared).toContain('.vutronmusic-template-conflict-actions {')
  })

  test('previews the selected preset and keeps the canonical teal/pink palette', () => {
    const interactionFix = readSource('src/renderer/utils/osdPreviewExploreInteractionFix.ts')
    const transferPreview = readSource('src/renderer/utils/osdPresetTransferPreview.ts')

    expect(interactionFix).toContain('return selected ?? readCurrentSettings()')
    expect(interactionFix).toContain(':not(.vutronmusic-preview-compact)')
    expect(transferPreview).toContain("playedLrcColor: 'rgba(7, 185, 187, 1)'")
    expect(transferPreview).toContain("unplayLrcColor: 'rgba(239, 152, 207, 1)'")
    expect(transferPreview).not.toContain("playedLrcColor: '#37cf88'")
    expect(transferPreview).toContain("schema: TEMPLATE_BUNDLE_SCHEMA")
    expect(transferPreview).toContain("version: 1")
    expect(transferPreview).toContain("option.value !== CURRENT_SETTINGS_OPTION_ID")
    expect(transferPreview).toContain('const originalOverrides = loadBuiltInOverrides()')
    expect(transferPreview).toContain('const nextOverrides = originalOverrides.map(')
    expect(transferPreview).toContain("const askConflictResolution =")
    expect(transferPreview).toContain("type ConflictResolution = 'replace' | 'skip'")
    expect(transferPreview).toContain(
      "(await askConflictResolution(name)) === 'replace'"
    )
    expect(transferPreview).toContain("await shouldReplaceConflict(builtInConflict.name)")
    expect(transferPreview).toContain("await shouldReplaceConflict(userConflict.name)")
    expect(transferPreview).toContain("replaceOne: '替换'")
    expect(transferPreview).toContain("skipOne: '跳过'")
    expect(transferPreview).not.toContain("replace-all")
    expect(transferPreview).not.toContain("skip-all")
    expect(transferPreview).toContain("refreshUserPresetOptions(nextUsers, previousValue)")
    expect(transferPreview).not.toContain("window.confirm(")
    expect(transferPreview).not.toContain("applySettings(settings)")
  })
})

test.describe('OSD fallback palette and nested scroll ergonomics', () => {
  test('uses configured lyric color for no-lyric track-title fallback', () => {
    const source = readSource('src/renderer/components/OsdLyricContainer.vue')
    expect(source).toContain("'fallback-track-title': isFallbackTrackTitle")
    expect(source).toContain("color: v-bind('`${unplayLrcColor}`') !important")
    expect(source).toContain('applyFallbackTrackTitle(player)')
  })

  test('keeps compact cover narrow and restores native nested wheel scrolling', () => {
    const osd = readSource('src/renderer/views/OSDLyric.vue')
    const cover = readSource('src/renderer/components/CompactCoverControls.vue')
    const interaction = readSource('src/renderer/utils/osdPreviewExploreInteractionFix.ts')
    const virtualScroll = readSource('src/renderer/components/VirtualScrollNoHeight.vue')

    expect(osd).toContain('grid-template-columns: 35px minmax(0, 1fr);')
    expect(osd).toContain("'has-cover-controls': isCompactMode && coverControlsVisible")
    expect(osd).toContain('text-align: left !important;')
    expect(cover).toContain('width: 35px;')
    expect(interaction).toContain("scroller.style.overflowY = 'auto'")
    expect(interaction).toContain('native scrolling is much faster and smoother')
    expect(virtualScroll).toContain("'infinite-list-container--virtualized': enableVirtualScroll")
    expect(interaction).toContain('.infinite-list-container--virtualized')
    expect(interaction).not.toContain(
      '.explore-page .infinite-list-container, .library .infinite-list-container'
    )
    expect(virtualScroll).toContain('Math.min(720, Math.max(320, currentContainerHeight * 0.8))')
    const app = readSource('src/renderer/App.vue')
    expect(app).toContain('let mainScrollFrame: number | null = null')
    expect(app).toContain('mainScrollFrame = window.requestAnimationFrame(syncMainScrollState)')
    expect(virtualScroll).toContain(
      "rootMargin: props.enableVirtualScroll ? '0px 0px 640px 0px' : '0px 0px 720px 0px'"
    )
  })
})

test.describe('cover grids use a single outer scroll flow', () => {
  test('avoids the delayed first outer-to-inner scroll handoff', () => {
    const explore = readSource('src/renderer/views/ExplorePage.vue')
    const library = readSource('src/renderer/views/LibraryMusic.vue')
    const virtualScroll = readSource('src/renderer/components/VirtualScrollNoHeight.vue')

    expect(explore.match(/:enable-virtual-scroll="false"/g)?.length).toBeGreaterThanOrEqual(2)
    expect(library.match(/:enable-virtual-scroll="false"/g)?.length).toBeGreaterThanOrEqual(3)
    expect(virtualScroll).toContain('rect.bottom <= visibleBottom + 720')
  })
})

test.describe('library hydration and stable rendering', () => {
  test('repairs nullable persisted liked state and keeps the compact liked-song preview bounded', () => {
    const dataStore = readSource('src/renderer/store/data.ts')
    const library = readSource('src/renderer/views/LibraryMusic.vue')

    expect(dataStore).toContain('const liked = ref<LikedState>(createDefaultLikedState())')
    expect(dataStore).toContain('afterHydrate: ({ store }) =>')
    expect(dataStore).toContain('normalizeLikedState(hydratedStore.liked)')
    expect(dataStore).toContain('const PREVIEW_SIZE = 6')
    expect(dataStore).toContain('trackIDs.slice(0, 24)')
    expect(dataStore).toContain('detailByID')
    expect(dataStore).not.toContain('trackIDs.slice(0, 40)')
    expect(library).toContain('const libraryData = computed(() =>')
    expect(library).toContain('const likedSongsPreview = computed(() =>')
    expect(library).toContain('songsWithDetails.slice(0, 6)')
    expect(library).toContain('playRandomLyricTrack')
    expect(library).toContain('class="lyric-preview-action"')
    expect(library).not.toContain('class="liked-preview-grid"')
    expect(library).not.toContain(':items="likedSongsPreview"')
    expect(library).toContain('class="liked-preview-list"')
    expect(library).toContain('v-for="(row, rowIndex) in likedPreviewRows"')
    expect(library).toContain('class="liked-preview-row"')
    expect(library).toContain('min-height: 68px;')
    expect(library).not.toContain('new IntersectionObserver(')
    expect(library).not.toContain('applyTabIntersection')
    expect(library.match(/:fixed-column-number="true"/g)?.length).toBeGreaterThanOrEqual(3)
    expect(library.match(/:colunm-number="4"/g)?.length).toBeGreaterThanOrEqual(3)
    expect(library).toContain('-webkit-line-clamp: 2;')
    expect(library).toContain(':global(#app) .library .liked-preview-artist')
    expect(library).toContain('calc(0.8125 * var(--app-global-font-size))')
    expect(library).toContain(':items="filterPlaylists"')
    expect(library).toContain(':items="libraryData.albums"')
    expect(library).toContain(':items="libraryData.artists"')
    expect(library.match(/:enable-virtual-scroll="false"/g)?.length).toBeGreaterThanOrEqual(4)
    expect(library).toContain('v-if="currentTab === \'playlist\'"')
    expect(library).toContain('Promise.allSettled([')
    expect(library).toContain("console.error('[Library] 加载音乐库失败:', error)")
  })
})

test.describe('cloud library search', () => {
  test('filters cloud-disk tracks without changing the stored cloud library', () => {
    const library = readSource('src/renderer/views/LibraryMusic.vue')

    expect(library).toContain("import SearchBox from '../components/SearchBox.vue'")
    expect(library).toContain('ref="cloudSearchBoxRef"')
    expect(library).toContain("v-show=\"currentTab === 'cloudDisk'\"")
    expect(library).toContain(':items="filteredCloudDisk"')
    expect(library).toContain('const cloudSearchKeyword = computed(() =>')
    expect(library).toContain('const cloudDiskSearchText = (track: any): string =>')
    expect(library).toContain('const filteredCloudDisk = computed(() =>')
    expect(library).toContain('libraryData.value.cloudDisk.filter')
    expect(library).toContain('album?.name')
    expect(library).toContain('...artists.map((artist: any) => artist?.name)')
  })
})

test.describe('local music scanning controls', () => {
  test('exposes a visible rescan action on the local music page', () => {
    const localMusic = readSource('src/renderer/views/LocalMusic.vue')
    const zhHans = readSource('src/renderer/locales/zh-hans.json')
    const zhHant = readSource('src/renderer/locales/zh-hant.json')
    const en = readSource('src/renderer/locales/en.json')

    expect(localMusic).toContain('class="tab-button scan-button"')
    expect(localMusic).toContain(':disabled="scanning || !scanDir.length"')
    expect(localMusic).toContain('@click="handleScanLocalMusic"')
    expect(localMusic).toContain('void scanLocalMusic(false)')
    expect(localMusic).toContain('const { scanDir, scanning } = toRefs(useSettingsStore().localMusic)')
    expect(localMusic).toContain("t('contextMenu.reScan')")
    expect(localMusic).toContain("t('toast.scanning')")
    expect(zhHans).toContain('"reScan": "扫描歌曲"')
    expect(zhHant).toContain('"reScan": "掃描歌曲"')
    expect(en).toContain('"reScan": "Scan Tracks"')
  })
})

test.describe('compact desktop lyric spacing', () => {
  test('keeps cover controls flush left and lyrics adjacent', () => {
    const osdCss = readSource('src/renderer/assets/css/osdlyric.scss')
    const preview = readSource('src/renderer/utils/osdPresetTransferPreview.ts')

    expect(osdCss).toContain('column-gap: 8px !important;')
    expect(osdCss).toContain('transform: none;')
    expect(osdCss).toContain('html:not(.osd-cover-controls-hidden)')
    expect(osdCss).toContain('text-align: left !important;')
    expect(preview).toMatch(/'builtin-cover': \{[\s\S]*?align: 'left'/)
  })
})

test.describe('native outer-scroll cover rendering', () => {
  test('avoids per-frame JS windowing while skipping offscreen cover work', () => {
    const virtualScroll = readSource('src/renderer/components/VirtualScrollNoHeight.vue')
    const coverRow = readSource('src/renderer/components/VirtualCoverRow.vue')
    const coverBox = readSource('src/renderer/components/CoverBox.vue')

    expect(virtualScroll).not.toContain('const updateOuterWindow = () =>')
    expect(virtualScroll).not.toContain('const outerViewportHeight = computed(() =>')
    expect(virtualScroll).toContain(
      'const root = props.enableVirtualScroll ? element : mainRef.value'
    )
    expect(virtualScroll).toContain('if (!props.enableVirtualScroll || props.isEnd) return')
    expect(coverRow).not.toContain('content-visibility: auto;')
    expect(coverRow).not.toContain('contain-intrinsic-size:')
    expect(coverRow).toContain('fixedColumnNumber')
    expect(coverRow).toContain('if (props.fixedColumnNumber)')
    expect(coverBox).toContain('decoding="async"')
    expect(coverBox).toContain('class="cover-loading-spinner"')
    expect(coverBox).toContain('observeCoverVisibility')
    expect(coverBox).not.toContain('imageLoadingTimer')
    expect(coverBox).not.toContain('window.setTimeout(() =>')
  })
})
