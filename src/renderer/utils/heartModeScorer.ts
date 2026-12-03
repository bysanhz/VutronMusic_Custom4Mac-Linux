import type { HeartModeProfile } from './heartModeProfile'
import type { HeartModeHistoryEntry } from './heartModeHistory'
import { calculateHeartModeRepeatPenalty } from './heartModeHistory'
import type { PlaybackFeedback } from './playbackFeedback'
import { isMeaningfulPlayback, scorePlaybackFeedback } from './playbackFeedback'

type HeartModeScoreContributions = {
  rankQuality: number
  novelty: number
  familiarity: number
  likedPreference?: number // Absent from snapshots created before likes and familiarity were separated.
  behavior: number
  seedDiversity: number
  branchPreference: number
}

export type HeartModeScoreBreakdown = HeartModeScoreContributions & {
  repeatPenalty: number
  recentPlayedPenalty: number
  // Older recommendation snapshots only stored unweighted signals.
  contributions?: HeartModeScoreContributions
  total: number
}

export type HeartModeScoredCandidate = {
  id: number
  originalRank: number
  sourceSeedId?: number
  breakdown: HeartModeScoreBreakdown
}

export type HeartModeScorerOptions = {
  seedTrackID: number
  candidateTrackIDs: number[]
  likedTrackIDs: Iterable<number>
  recentPlayedTrackIDs: Iterable<number>
  historyEntries: HeartModeHistoryEntry[]
  feedbackEntries: PlaybackFeedback[]
  profile: HeartModeProfile
  candidateSeedByTrackID?: Map<number, number> | Record<string, number>
  upstreamRankByTrackID?: ReadonlyMap<number, number>
  upstreamRankCount?: number
  branchScoreBySeedID?: Map<number, number> | Record<string, number>
  pinSeedFirst?: boolean
  targetCount?: number
  now?: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const FEEDBACK_HALF_LIFE_MS = 45 * DAY_MS

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const clamp01 = (value: number): number => clamp(value, 0, 1)

const normalizeTrackIDs = (ids: Iterable<number>): number[] =>
  Array.from(
    new Set(
      Array.from(ids)
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0)
    )
  )

const resolveSourceSeedID = (
  candidateSeedByTrackID: HeartModeScorerOptions['candidateSeedByTrackID'],
  trackID: number
): number | undefined => {
  if (!candidateSeedByTrackID) return undefined

  const raw =
    candidateSeedByTrackID instanceof Map
      ? candidateSeedByTrackID.get(trackID)
      : candidateSeedByTrackID[String(trackID)]

  const id = Number(raw)
  return Number.isFinite(id) && id > 0 ? id : undefined
}

const resolveBranchScore = (
  branchScoreBySeedID: HeartModeScorerOptions['branchScoreBySeedID'],
  seedID: number | undefined
): number => {
  if (!branchScoreBySeedID || !seedID) return 0

  const raw =
    branchScoreBySeedID instanceof Map
      ? branchScoreBySeedID.get(seedID)
      : branchScoreBySeedID[String(seedID)]

  const score = Number(raw)
  return Number.isFinite(score) ? clamp(score, -1, 1) : 0
}

// Two effective listens on different days, or three on one day, establish familiarity.
export const isFamiliarHeartModeTrack = (familiarity: number): boolean => familiarity >= 0.5

const getTrackFamiliarity = (trackID: number, feedbackEntries: PlaybackFeedback[]): number => {
  let listens = 0
  const days = new Set<string>()
  for (const entry of feedbackEntries) {
    if (entry.trackId !== trackID || !isMeaningfulPlayback(entry)) continue
    listens++
    days.add(new Date(entry.playedAt).toDateString())
  }
  return clamp01((listens + Math.max(0, days.size - 1)) / 6)
}

/** A neutral prior lets a single observation expire and repeated agreement gain confidence. */
export const aggregateTrackFeedbackScore = (
  trackID: number,
  feedbackEntries: PlaybackFeedback[],
  now = Date.now()
): number => {
  let weightedScore = 0
  let totalWeight = 1

  for (const feedback of feedbackEntries) {
    if (Number(feedback.trackId) !== Number(trackID)) continue
    const score = scorePlaybackFeedback(feedback)
    if (score === null) continue
    const ageMs = Math.max(0, now - feedback.playedAt)
    const recencyWeight = Math.pow(0.5, ageMs / FEEDBACK_HALF_LIFE_MS)
    weightedScore += clamp(score / 4, -1, 1) * recencyWeight
    totalWeight += recencyWeight
  }
  return weightedScore / totalWeight
}

export const scoreHeartModeCandidate = ({
  trackID,
  originalRank,
  candidateCount,
  sourceSeedID,
  seedTrackID,
  liked,
  recentPlayed,
  historyEntry,
  feedbackEntries,
  profile,
  branchPreference = 0,
  now
}: {
  trackID: number
  originalRank: number
  candidateCount: number
  sourceSeedID?: number
  seedTrackID: number
  liked: boolean
  recentPlayed: boolean
  historyEntry?: HeartModeHistoryEntry
  feedbackEntries: PlaybackFeedback[]
  profile: HeartModeProfile
  branchPreference?: number
  now: number
}): HeartModeScoreBreakdown => {
  const noveltyLevel = clamp01(profile.novelty / 100)
  const familiarityLevel = clamp01(profile.familiarity / 100)
  const diversityLevel = clamp01(profile.diversity / 100)
  const repeatTolerance = clamp01(profile.repeatTolerance / 100)

  const rankQuality =
    candidateCount <= 1 ? 1 : clamp01(1 - originalRank / Math.max(1, candidateCount - 1))

  // “最近听过但没点赞”不是 dislike；这里只降低“新鲜度”，不附加未点赞惩罚。
  const novelty = recentPlayed ? 0 : 1
  const familiarity = getTrackFamiliarity(trackID, feedbackEntries)
  const likedPreference = liked ? 1 : 0
  const behavior = aggregateTrackFeedbackScore(trackID, feedbackEntries, now)

  const repeatPenalty = historyEntry
    ? calculateHeartModeRepeatPenalty({
        recommendedAt: historyEntry.recommendedAt,
        now,
        shortCooldownHours: profile.shortCooldownHours,
        mediumCooldownDays: profile.mediumCooldownDays,
        longCooldownDays: profile.longCooldownDays
      })
    : 0

  const recentPlayedPenalty = recentPlayed ? 1 : 0
  const seedDiversity = sourceSeedID && sourceSeedID !== seedTrackID ? 1 : 0
  const normalizedBranchPreference = clamp(branchPreference, -1, 1)

  const rankWeight = 1.4
  const noveltyWeight = 0.35 + 1.65 * noveltyLevel
  const familiarityWeight = 0.45 * familiarityLevel
  const behaviorWeight = 1.3

  // repeatTolerance 越高，重复相关惩罚越弱，但不会彻底归零。
  const repeatScale = 1 - 0.85 * repeatTolerance
  const repeatWeight = (0.6 + 1.6 * noveltyLevel) * repeatScale
  const recentPlayedWeight = (0.35 + 0.9 * noveltyLevel) * repeatScale

  // Phase 4 才会真正按艺人/seed 做邻接重排；这里仅让多分支候选有轻量机会。
  const seedDiversityWeight = 0.45 * diversityLevel

  // Phase 5：同一 Session 内的分支反馈直接影响后续补队列。
  // branchScore 已经被限制在 [-1, 1]，0.9 的权重足以改变同层候选顺序，
  // 但不会压过极强的 NetEase rank / novelty / history 信号。
  const branchPreferenceWeight = 0.9

  const contributions = {
    rankQuality: rankWeight * rankQuality,
    novelty: noveltyWeight * novelty,
    familiarity: familiarityWeight * familiarity,
    likedPreference: 0.2 * likedPreference,
    behavior: behaviorWeight * behavior,
    seedDiversity: seedDiversityWeight * seedDiversity,
    branchPreference: branchPreferenceWeight * normalizedBranchPreference
  }
  const total =
    Object.values(contributions).reduce((sum, contribution) => sum + contribution, 0) -
    repeatWeight * repeatPenalty -
    recentPlayedWeight * recentPlayedPenalty

  return {
    rankQuality,
    novelty,
    familiarity,
    likedPreference,
    behavior,
    repeatPenalty,
    recentPlayedPenalty,
    seedDiversity,
    branchPreference: normalizedBranchPreference,
    contributions,
    total
  }
}

/**
 * 使用 Profile + 历史 + 真实播放反馈对 NetEase 候选做 Phase 3 动态排序。
 *
 * seed 固定为第一首，剩余候选按 total score 降序；同分时保持 NetEase 原始顺序。
 */
export const rankHeartModeCandidatesWithScores = ({
  seedTrackID,
  candidateTrackIDs,
  likedTrackIDs,
  recentPlayedTrackIDs,
  historyEntries,
  feedbackEntries,
  profile,
  candidateSeedByTrackID,
  branchScoreBySeedID,
  upstreamRankByTrackID,
  upstreamRankCount = 30,
  pinSeedFirst = true,
  targetCount = 30,
  now = Date.now()
}: HeartModeScorerOptions): HeartModeScoredCandidate[] => {
  const seed = Number(seedTrackID)
  if (!Number.isFinite(seed) || seed <= 0) return []

  const candidates = normalizeTrackIDs(candidateTrackIDs).filter((id) => id !== seed)
  const liked = new Set(normalizeTrackIDs(likedTrackIDs))
  const recentPlayed = new Set(normalizeTrackIDs(recentPlayedTrackIDs))

  const historyByTrackID = new Map<number, HeartModeHistoryEntry>()
  for (const entry of historyEntries) {
    const existing = historyByTrackID.get(entry.id)
    if (!existing || entry.recommendedAt > existing.recommendedAt) {
      historyByTrackID.set(entry.id, entry)
    }
  }

  const feedbackByTrackID = new Map<number, PlaybackFeedback[]>()
  for (const feedback of feedbackEntries) {
    const id = Number(feedback.trackId)
    const entries = feedbackByTrackID.get(id)
    if (entries) entries.push(feedback)
    else feedbackByTrackID.set(id, [feedback])
  }

  const scored: HeartModeScoredCandidate[] = candidates.map((id, originalRank) => {
    const sourceSeedId = resolveSourceSeedID(candidateSeedByTrackID, id)
    const branchPreference = resolveBranchScore(branchScoreBySeedID, sourceSeedId)
    return {
      id,
      originalRank,
      sourceSeedId,
      breakdown: scoreHeartModeCandidate({
        trackID: id,
        originalRank: upstreamRankByTrackID?.get(id) ?? originalRank,
        candidateCount: upstreamRankByTrackID?.has(id) ? upstreamRankCount : candidates.length,
        sourceSeedID: sourceSeedId,
        seedTrackID: seed,
        liked: liked.has(id),
        recentPlayed: recentPlayed.has(id),
        historyEntry: historyByTrackID.get(id),
        feedbackEntries: feedbackByTrackID.get(id) ?? [],
        profile,
        branchPreference,
        now
      })
    }
  })

  scored.sort((left, right) => {
    const delta = right.breakdown.total - left.breakdown.total
    if (Math.abs(delta) > 1e-9) return delta
    return left.originalRank - right.originalRank
  })

  const ranked = pinSeedFirst
    ? [
        {
          id: seed,
          originalRank: -1,
          sourceSeedId: seed,
          breakdown: scoreHeartModeCandidate({
            trackID: seed,
            originalRank: 0,
            candidateCount: Math.max(1, candidates.length),
            sourceSeedID: seed,
            seedTrackID: seed,
            liked: liked.has(seed),
            recentPlayed: recentPlayed.has(seed),
            historyEntry: historyByTrackID.get(seed),
            feedbackEntries: feedbackByTrackID.get(seed) ?? [],
            profile,
            branchPreference: resolveBranchScore(branchScoreBySeedID, seed),
            now
          })
        },
        ...scored
      ]
    : scored

  return ranked.slice(0, Math.max(1, Math.round(targetCount)))
}

/**
 * 兼容 Phase 3-5 的 ID-only 排序 API。
 *
 * Phase 6 需要解释快照时使用 rankHeartModeCandidatesWithScores()；
 * 原有调用仍可继续使用本函数，不改变返回类型。
 */
export const rankHeartModeCandidatesByScore = (options: HeartModeScorerOptions): number[] =>
  rankHeartModeCandidatesWithScores(options).map((item) => item.id)
