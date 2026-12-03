export type HeartModeCandidateOrigin = { seedId: number; rank: number }

export type HeartModeSeedCandidatePool = {
  candidateTrackIDs: number[]
  candidateSeedByTrackID: Map<number, number>
  originsByTrackID: Map<number, HeartModeCandidateOrigin[]>
}

const normalizeID = (value: unknown): number | null => {
  const id = Number(value)
  return Number.isFinite(id) && id > 0 ? id : null
}

/**
 * 将多个 NetEase intelligence seed 分支按“分支内排名”进行 round-robin 交织。
 *
 * 例如：
 * A: A1 A2 A3
 * B: B1 B2 B3
 * C: C1 C2 C3
 *
 * 输出：
 * A1 B1 C1 A2 B2 C2 A3 B3 C3
 *
 * 这样保留每个分支内部的 NetEase 排名质量，同时避免简单拼接造成第一个 seed
 * 永远占据 Scorer 的高 rankQuality 区域。
 *
 * 同一首歌只占一个位置，保留每个分支的原始名次。
 */
export const interleaveHeartModeSeedCandidates = (
  seedTrackIDs: Iterable<number>,
  recommendationsBySeed: ReadonlyMap<number, readonly number[]>
): HeartModeSeedCandidatePool => {
  const orderedSeeds = Array.from(seedTrackIDs)
    .map(normalizeID)
    .filter((id): id is number => id !== null)

  const normalizedBySeed = new Map<number, (number | null)[]>()
  let maxBranchLength = 0

  for (const seedID of orderedSeeds) {
    const seenInBranch = new Set<number>()
    const ranked = (recommendationsBySeed.get(seedID) ?? []).map((value) => {
      const id = normalizeID(value)
      if (!id || seenInBranch.has(id)) return null
      seenInBranch.add(id)
      return id
    })
    normalizedBySeed.set(seedID, ranked)
    maxBranchLength = Math.max(maxBranchLength, ranked.length)
  }

  const candidateTrackIDs: number[] = []
  const candidateSeedByTrackID = new Map<number, number>()
  const originsByTrackID = new Map<number, HeartModeCandidateOrigin[]>()

  for (let rank = 0; rank < maxBranchLength; rank += 1) {
    for (const seedID of orderedSeeds) {
      const trackID = normalizedBySeed.get(seedID)?.[rank]
      if (!trackID) continue
      const origins = originsByTrackID.get(trackID)
      if (origins) {
        origins.push({ seedId: seedID, rank })
        continue
      }

      originsByTrackID.set(trackID, [{ seedId: seedID, rank }])
      candidateTrackIDs.push(trackID)
      candidateSeedByTrackID.set(trackID, seedID)
    }
  }

  return {
    candidateTrackIDs,
    candidateSeedByTrackID,
    originsByTrackID
  }
}

/** Keep recent/cooling seeds as a fallback. Within each group, spread known artists first. */
export const chooseDiverseSeedIDs = (
  ordered: readonly number[],
  avoided: ReadonlySet<number>,
  metadata: ReadonlyMap<number, { artistIds: number[] }>,
  count: number,
  existingArtists: readonly number[] = []
): number[] => {
  const selected: number[] = []
  const artists = new Set(existingArtists)
  const take = (id: number) => {
    selected.push(id)
    for (const artist of metadata.get(id)?.artistIds ?? []) artists.add(artist)
  }
  for (const fallback of [false, true]) {
    const group = ordered.filter((id) => avoided.has(id) === fallback)
    // Keep a random opener even when the library has metadata for only a few tracks.
    if (!selected.length && !artists.size && group.length) take(group.shift()!)
    const deferred: number[] = []
    for (const id of group) {
      if (selected.length >= count) break
      const ids = metadata.get(id)?.artistIds
      if (ids?.length && ids.every((artist) => !artists.has(artist))) take(id)
      else deferred.push(id)
    }
    for (const id of deferred) {
      if (selected.length >= count) break
      take(id)
    }
    if (selected.length >= count) break
  }
  return selected
}

/** Compare actual candidate overlap and prefer tracks the current branch did not return. */
export const chooseFurtherCandidates = (
  candidates: readonly number[],
  currentSeed: number | undefined,
  primarySeed: Record<string, number>,
  origins: Record<string, HeartModeCandidateOrigin[]> | undefined,
  branchStates: Record<string, { playedCount: number }>
): Set<number> => {
  const branches = new Map<number, { shared: number; total: number; distinct: number[] }>()
  for (const id of candidates) {
    const source = primarySeed[id]
    const seeds = new Set(origins?.[id]?.map(({ seedId }) => seedId) ?? [])
    if (source) seeds.add(source)
    const shared = !!currentSeed && seeds.has(currentSeed)
    for (const seed of seeds) {
      if (seed === currentSeed) continue
      let stats = branches.get(seed)
      if (!stats) {
        stats = { shared: 0, total: 0, distinct: [] }
        branches.set(seed, stats)
      }
      stats.total++
      if (shared) stats.shared++
      else if (seed === source) stats.distinct.push(id)
    }
  }
  let minPlays = Infinity
  let minOverlap = Infinity
  const preferred = new Set<number>()
  for (const [seed, stats] of branches) {
    if (!stats.distinct.length) continue
    const plays = branchStates[seed]?.playedCount ?? 0
    const overlap = stats.shared / stats.total
    if (plays > minPlays || (plays === minPlays && overlap > minOverlap)) continue
    if (plays < minPlays || overlap < minOverlap) preferred.clear()
    minPlays = plays
    minOverlap = overlap
    for (const id of stats.distinct) preferred.add(id)
  }
  return preferred
}
