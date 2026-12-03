import { watch } from 'vue'
import type { Pinia } from 'pinia'
import { usePlayerStore } from '../store/player'
import { useDataStore } from '../store/data'
import { useNormalStateStore } from '../store/state'
import { useMusicBlocklistStore } from '../store/musicBlocklist'
import { getPlaylistDetail, intelligencePlaylist } from '../api/playlist'
import { getTrackDetail } from '../api/track'
import { getRecentNeteaseTrackIDs } from './playbackHistory'
import { NETEASE_LIKE_CHANGED, type NeteaseLikeChanged } from './heartModeAccount'
import { markPlaybackEndReason, playbackFeedback } from './playbackFeedback'
import { heartModeCustomAlgorithmEnabled, heartModeProfile } from './heartModeProfile'
import {
  clearCurrentHeartModeSession,
  commitHeartModeQueue,
  createHeartModeSession,
  getCurrentHeartModeSession,
  getEffectiveHeartModeProfile,
  getHeartModeBranchScoreMap,
  HEART_MODE_STEERING_EVENT,
  type HeartModeExplicitFeedback,
  type HeartModeRecommendationReason,
  type HeartModeSessionState
} from './heartModeSession'
import { getHeartModeHistory, selectHeartModeSeedIDs } from './heartModeHistory'
import { isFamiliarHeartModeTrack, rankHeartModeCandidatesWithScores } from './heartModeScorer'
import {
  chooseDiverseSeedIDs,
  chooseFurtherCandidates,
  interleaveHeartModeSeedCandidates,
  type HeartModeCandidateOrigin
} from './heartModeSeedSelector'
import {
  rerankHeartModeCandidatesWithDecisions,
  type HeartModeTrackMetadata
} from './heartModeReranker'
import {
  HEART_MODE_INITIAL_QUEUE_SIZE,
  HEART_MODE_REFILL_COUNT,
  getHeartModeSpacingContext,
  shouldReplenishHeartModeQueue
} from './heartModeEngine'

const HEART_MODE_CHANNEL = 'vutronmusic-heart-mode-control'
const HEART_MODE_TARGET_COUNT = 30

export const initializeHeartModeController = (
  pinia: Pinia,
  t: (key: string, values?: Record<string, number>) => string
) => {
  const playerStore = usePlayerStore(pinia)
  const dataStore = useDataStore(pinia)
  const stateStore = useNormalStateStore(pinia)
  const musicBlocklistStore = useMusicBlocklistStore(pinia)
  let disposed = false
  let heartModeLoading = false
  let rollingSessionID: string | undefined
  let reconnectSessionID: string | undefined
  let supplyReadyNext: (() => void) | undefined
  let activeSource = playerStore.playlistSource
  let latestSteering: HeartModeExplicitFeedback | undefined
  let pendingExploration: HeartModeExplicitFeedback | undefined
  let heartModeLikedTrackIDsCache: number[] | undefined
  const loadingLikes = new Set<Map<number, boolean>>()
  const heartModeMetadataCache = new Map<number, HeartModeTrackMetadata>()
  const heartModeChannel = new BroadcastChannel(HEART_MODE_CHANNEL)

  /**
   * 获取“我喜欢的音乐”歌单 ID。
   *
   * Returns:
   * 已登录账号的喜欢歌单 ID；无法获取时返回 0。
   */
  const resolveLikedPlaylistID = async () => {
    let playlistID = Number(dataStore.likedSongPlaylistID) || 0
    if (playlistID > 0) return playlistID

    await dataStore.fetchLikedPlaylist()
    playlistID = Number(dataStore.likedSongPlaylistID) || 0
    return playlistID
  }

  /**
   * 获取“我喜欢的音乐”中的完整歌曲 ID。
   *
   * Args:
   *   playlistID: 用户“我喜欢的音乐”歌单 ID。
   *
   * Returns:
   *   完整且去重后的喜欢歌曲 ID 列表。
   *
   * Raises:
   *   当歌单详情不可用或歌单为空时抛出错误。
   */
  const loadHeartModeLikedTrackIDs = async (
    playlistID: number,
    readTracks?: (tracks: any[]) => void
  ) => {
    const confirmedChanges = new Map<number, boolean>()
    loadingLikes.add(confirmedChanges)
    try {
      const detail = await getPlaylistDetail(playlistID, true)
      if (readTracks && Array.isArray(detail?.playlist?.tracks)) readTracks(detail.playlist.tracks)
      const ids = new Set<number>()
      for (const item of detail?.playlist?.trackIds ?? []) {
        const id = Number(item?.id ?? item)
        if (Number.isFinite(id) && id > 0) ids.add(id)
      }
      for (const [id, liked] of confirmedChanges) {
        if (liked) ids.add(id)
        else ids.delete(id)
      }
      const available = [...ids].filter((id) => !musicBlocklistStore.isNeteaseCandidateBlocked(id))
      if (!available.length) throw new Error('LIKED_PLAYLIST_EMPTY')
      return available
    } finally {
      loadingLikes.delete(confirmedChanges)
    }
  }

  /**
   * 汇总本机最近播放与网易云一周播放记录。
   *
   * 本机记录当前账号真实开始播放的歌曲；网易云 weekData 补充其他设备或旧会话产生的
   * 最近播放。心动模式只把这些记录用于排序，不会修改用户的真实播放历史。
   */
  const collectRecentPlayedTrackIDs = () => {
    const localTrackIDs = getRecentNeteaseTrackIDs(dataStore.user.userId)
    const cloudTrackIDs = dataStore.liked.playHistory.weekData.map((track: any) =>
      Number(track?.id ?? track?.song?.id)
    )

    return Array.from(
      new Set(
        [...localTrackIDs, ...cloudTrackIDs].filter(
          (id) => Number.isFinite(id) && Number(id) > 0
        ) as number[]
      )
    )
  }

  type HeartModeRecommendation = {
    id: number
    metadata?: HeartModeTrackMetadata
  }

  const extractHeartModeTrackMetadata = (track: any): HeartModeTrackMetadata | undefined => {
    if (!track) return undefined

    const artists = Array.isArray(track?.ar)
      ? track.ar
      : Array.isArray(track?.artists)
        ? track.artists
        : []

    const artistIds: number[] = Array.from(
      new Set<number>(
        (artists as any[])
          .map((artist: any) => Number(artist?.id))
          .filter((id: number) => Number.isFinite(id) && id > 0)
      )
    )

    const albumId = Number(track?.al?.id ?? track?.album?.id)
    if (!artistIds.length && !(Number.isFinite(albumId) && albumId > 0)) {
      return undefined
    }

    return {
      artistIds,
      albumId: Number.isFinite(albumId) && albumId > 0 ? albumId : undefined
    }
  }

  /**
   * 请求一次网易云心动模式推荐；优先使用 sid，空结果或失败时退回兼容参数。
   *
   * 同时尽可能从 intelligence/list 自带的 songInfo 提取艺人/专辑元数据，
   * 供 Phase 4 diversity reranker 使用。
   */
  const fetchHeartModeRecommendations = async (
    seedTrackID: number,
    playlistID: number
  ): Promise<HeartModeRecommendation[]> => {
    let result: any = null

    try {
      result = await intelligencePlaylist({
        id: seedTrackID,
        pid: playlistID,
        sid: seedTrackID,
        count: HEART_MODE_TARGET_COUNT
      })
    } catch (error) {
      console.warn('[HeartMode] 带 sid 的请求失败，准备使用兼容参数重试：', error)
    }

    let responseItems = Array.isArray(result?.data) ? result.data : []
    if (!responseItems.length) {
      console.warn('[HeartMode] 带 sid 的请求未返回歌曲，使用兼容参数重试：', {
        code: result?.code,
        message: result?.message
      })

      result = await intelligencePlaylist({
        id: seedTrackID,
        pid: playlistID,
        count: HEART_MODE_TARGET_COUNT
      })
      responseItems = Array.isArray(result?.data) ? result.data : []
    }

    return responseItems
      .map((item: any) => {
        const songInfo = item?.songInfo ?? item
        const id = Number(item?.id ?? songInfo?.id)
        if (!Number.isFinite(id) || id <= 0) return null

        return {
          id,
          metadata: extractHeartModeTrackMetadata(songInfo)
        } satisfies HeartModeRecommendation
      })
      .filter(
        (item: HeartModeRecommendation | null): item is HeartModeRecommendation => item !== null
      )
  }

  /**
   * 对 intelligence/list 中缺少 songInfo 的候选批量补齐艺人元数据。
   *
   * /song/detail 支持逗号分隔多个 id；这里每批最多 100 首，避免 URL 过长。
   */
  const completeHeartModeTrackMetadata = async (
    trackIDs: Iterable<number>,
    metadataByTrackID: Map<number, HeartModeTrackMetadata>
  ): Promise<void> => {
    const missing = Array.from(
      new Set(
        Array.from(trackIDs)
          .map((id) => Number(id))
          .filter(
            (id) => Number.isFinite(id) && id > 0 && !metadataByTrackID.get(id)?.artistIds?.length
          )
      )
    )

    const batchSize = 100
    for (let start = 0; start < missing.length; start += batchSize) {
      const batch = missing.slice(start, start + batchSize)
      try {
        const detail = await getTrackDetail(batch.join(','))
        const songs = Array.isArray(detail?.songs) ? detail.songs : []
        for (const song of songs) {
          const id = Number(song?.id)
          if (!Number.isFinite(id) || id <= 0) continue
          const metadata = extractHeartModeTrackMetadata(song)
          if (metadata) metadataByTrackID.set(id, metadata)
        }
      } catch (error) {
        console.warn('[HeartMode] 批量补齐候选艺人信息失败，继续使用可用元数据：', error)
      }
    }
  }

  /**
   * 黑名单属于硬约束，必须先于 Reranker / 入队执行。
   * 启用歌手屏蔽时，缺少艺人资料的曲目保留待选，补齐资料后再判断是否入队。
   */
  const hasBlockedNeteaseArtists = (): boolean =>
    musicBlocklistStore.blockedArtists.some((item) => item.key.startsWith('netease:artist:'))

  const filterBlockedHeartModeTrackIDs = (
    trackIDs: number[],
    metadataByTrackID: ReadonlyMap<number, HeartModeTrackMetadata>,
    allowUnknownArtists = false
  ): number[] => {
    const needArtists = !allowUnknownArtists && hasBlockedNeteaseArtists()
    return trackIDs.filter((id) => {
      const artists = metadataByTrackID.get(id)?.artistIds ?? []
      return (
        (!needArtists || artists.length > 0) &&
        !musicBlocklistStore.isNeteaseCandidateBlocked(id, artists)
      )
    })
  }

  const selectAvailableHeartModeSeedIDs = async (
    likedTrackIDs: number[],
    avoidedTrackIDs: number[],
    count: number,
    diversify = false,
    existingArtists: number[] = [],
    playlistTracks: any[] = [],
    selectedMetadata?: Map<number, HeartModeTrackMetadata>
  ): Promise<number[]> => {
    const needsArtistCheck = hasBlockedNeteaseArtists()
    const sampleSize = needsArtistCheck ? Math.max(32, count * 8) : diversify ? count * 4 : count
    const sample = selectHeartModeSeedIDs(likedTrackIDs, avoidedTrackIDs, sampleSize)
    if (!needsArtistCheck && !diversify) return sample

    const liked = new Set(likedTrackIDs)
    const trackLists = [
      playlistTracks,
      dataStore.liked.songsWithDetails,
      dataStore.liked.playHistory.weekData
    ]
    const knownIDs = trackLists.flatMap((tracks) =>
      tracks.map((track) => Number(track?.id)).filter((id) => liked.has(id))
    )
    // Build artist metadata only for the sample, even for very large likes playlists.
    const sampleIDs = new Set([
      ...sample,
      ...selectHeartModeSeedIDs(knownIDs, avoidedTrackIDs, sampleSize)
    ])
    const candidates = [...sampleIDs]
    const metadata = new Map<number, HeartModeTrackMetadata>()
    for (const tracks of trackLists) {
      for (const track of tracks) {
        const id = Number(track?.id)
        if (!sampleIDs.has(id) || metadata.has(id)) continue
        const info = extractHeartModeTrackMetadata(track)
        if (info?.artistIds.length) metadata.set(id, info)
      }
    }
    for (const id of candidates) {
      const cached = heartModeMetadataCache.get(id)
      if (cached?.artistIds.length) metadata.set(id, cached)
    }
    const canRotateToKnownArtist = candidates.some((id) => {
      const ids = metadata.get(id)?.artistIds
      return ids?.length && ids.every((artist) => !existingArtists.includes(artist))
    })
    if (needsArtistCheck || (diversify && existingArtists.length && !canRotateToKnownArtist)) {
      await completeHeartModeTrackMetadata(sample, metadata)
    }
    const available = filterBlockedHeartModeTrackIDs(candidates, metadata)
    const selected = diversify
      ? chooseDiverseSeedIDs(available, new Set(avoidedTrackIDs), metadata, count, existingArtists)
      : available.slice(0, count)
    for (const id of selected) {
      const info = metadata.get(id)
      if (info) selectedMetadata?.set(id, info)
    }
    return selected
  }

  type HeartModeCandidatePool = {
    candidateTrackIDs: number[]
    originsByTrackID: Map<number, HeartModeCandidateOrigin[]>
    metadataByTrackID: Map<number, HeartModeTrackMetadata>
  }

  /**
   * 并发请求所有 seed 分支并构建 round-robin 候选池。
   *
   * 该 helper 同时服务首次启动和 Phase 5 rolling refill，保证两条路径使用同一套
   * 多 seed 候选来源与归因规则。
   */
  const fetchHeartModeCandidatePool = async (
    seedTrackIDs: number[],
    playlistID: number,
    onBranch: (seed: number, songs: HeartModeRecommendation[]) => void
  ): Promise<HeartModeCandidatePool> => {
    const recommendationsBySeed = new Map<number, number[]>()
    const metadataByTrackID = new Map<number, HeartModeTrackMetadata>()

    const branchResults = await Promise.all(
      seedTrackIDs.map(async (seedTrackID) => {
        const recommendations = await fetchHeartModeRecommendations(seedTrackID, playlistID).catch(
          (error) => {
            console.warn('[HeartMode] 当前 seed 推荐请求失败，保留其他可用分支：', {
              seedTrackID,
              error
            })
            return []
          }
        )
        onBranch(seedTrackID, recommendations)
        return { seedTrackID, recommendations }
      })
    )

    for (const { seedTrackID: candidateSeedTrackID, recommendations } of branchResults) {
      recommendationsBySeed.set(
        candidateSeedTrackID,
        recommendations.map((item) => item.id)
      )

      for (const recommendation of recommendations) {
        if (recommendation.metadata && !metadataByTrackID.has(recommendation.id)) {
          metadataByTrackID.set(recommendation.id, recommendation.metadata)
        }
      }
    }

    const { candidateTrackIDs, originsByTrackID } = interleaveHeartModeSeedCandidates(
      seedTrackIDs,
      recommendationsBySeed
    )

    return {
      candidateTrackIDs,
      originsByTrackID,
      metadataByTrackID
    }
  }

  const publishHeartModeResult = (
    requestId: string,
    status: 'loading' | 'success' | 'error',
    message: string
  ) => {
    heartModeChannel.postMessage({
      type: 'heart-mode-result',
      requestId,
      status,
      message,
      timestamp: Date.now()
    })
  }

  /**
   * 不启用自定义算法时的基础网易云心动模式。
   *
   * 只选择一个喜欢歌曲作为 seed，并严格保留 intelligence/list 的返回顺序；
   * 不创建自适应 Session，不运行多 Seed、Scorer、Reranker 或 rolling refill。
   */
  const startBasicHeartModeQueue = async (
    playlistID: number,
    likedTrackIDs: number[],
    isCurrent: () => boolean
  ): Promise<number[]> => {
    const seedTrackID = (await selectAvailableHeartModeSeedIDs(likedTrackIDs, [], 1))[0]
    if (!seedTrackID) throw new Error('LIKED_PLAYLIST_EMPTY')

    const recommendations = await fetchHeartModeRecommendations(seedTrackID, playlistID)
    const trackIDs = Array.from(
      new Set([
        seedTrackID,
        ...recommendations.map((item) => item.id).filter((id) => id !== seedTrackID)
      ])
    )

    const metadataByTrackID = new Map<number, HeartModeTrackMetadata>()
    if (hasBlockedNeteaseArtists()) {
      await completeHeartModeTrackMetadata(trackIDs, metadataByTrackID)
    }
    const playableTrackIDs = filterBlockedHeartModeTrackIDs(trackIDs, metadataByTrackID).slice(
      0,
      HEART_MODE_TARGET_COUNT
    )
    if (playableTrackIDs.length <= 1) {
      throw new Error('HEART_MODE_RECOMMENDATION_MISSING')
    }

    if (!isCurrent()) return []
    markPlaybackEndReason('heart-mode-restart')
    clearCurrentHeartModeSession()
    heartModeLikedTrackIDsCache = undefined
    heartModeMetadataCache.clear()
    playerStore.clearPlayNextList()
    playerStore.shuffle = false
    playerStore.repeatMode = 'off'

    await playerStore.replacePlaylist('intelligence', playlistID, playableTrackIDs, 0)
    return playableTrackIDs
  }

  const startHeartModeFromLikes = async (requestId = '') => {
    if (heartModeLoading) {
      publishHeartModeResult(requestId, 'error', t('player.heartMode.loadingWait'))
      return
    }

    if (!dataStore.user?.userId) {
      const message = t('player.heartMode.loginRequired')
      stateStore.showToast(message)
      publishHeartModeResult(requestId, 'error', message)
      return
    }

    const accountId = dataStore.user.userId
    const previousSource = playerStore.playlistSource
    const isCurrent = () =>
      !disposed &&
      dataStore.user?.userId === accountId &&
      playerStore.playlistSource === previousSource
    heartModeLoading = true
    let starting = true
    stateStore.showToast(t('player.heartMode.generating'))
    publishHeartModeResult(requestId, 'loading', t('player.heartMode.loading'))

    try {
      const playlistID = await resolveLikedPlaylistID()
      if (!playlistID) {
        const message = t('player.heartMode.likedPlaylistMissing')
        stateStore.showToast(message)
        publishHeartModeResult(requestId, 'error', message)
        return
      }

      let playlistTracks: any[] = []
      const likedTrackIDs = await loadHeartModeLikedTrackIDs(playlistID, (tracks) => {
        playlistTracks = tracks
      })
      if (!isCurrent()) return

      if (!heartModeCustomAlgorithmEnabled.value) {
        const basicTrackIDs = await startBasicHeartModeQueue(playlistID, likedTrackIDs, isCurrent)
        if (!basicTrackIDs.length) return
        const message = t('player.heartMode.started', {
          count: basicTrackIDs.length
        })
        stateStore.showToast(message)
        publishHeartModeResult(requestId, 'success', message)
        return
      }

      void dataStore.fetchPlayHistory().catch((error) => {
        console.warn('[HeartMode] 获取网易云播放历史失败', error)
      })
      const now = Date.now()
      const profile = { ...heartModeProfile.value }
      const history = getHeartModeHistory(dataStore.user.userId)
      const recent = collectRecentPlayedTrackIDs()
      const recentRecommendations = history
        .filter((entry) => now - entry.recommendedAt < profile.longCooldownDays * 86_400_000)
        .map((entry) => entry.id)
      heartModeLikedTrackIDsCache = likedTrackIDs
      const seedMetadata = new Map<number, HeartModeTrackMetadata>()
      const seedIds = await selectAvailableHeartModeSeedIDs(
        likedTrackIDs,
        [...recent, ...recentRecommendations],
        profile.seedCount,
        profile.diversity >= 70 && profile.seedCount > 1,
        [],
        playlistTracks,
        seedMetadata
      )
      playlistTracks = []
      if (!isCurrent() || !heartModeCustomAlgorithmEnabled.value) return
      const seedTrackID = seedIds[0]
      if (!seedTrackID) throw new Error('LIKED_PLAYLIST_EMPTY')

      const [seed] = rankHeartModeCandidatesWithScores({
        seedTrackID,
        candidateTrackIDs: [],
        likedTrackIDs,
        recentPlayedTrackIDs: recent,
        historyEntries: history,
        feedbackEntries: playbackFeedback.value,
        profile,
        now
      })
      markPlaybackEndReason('heart-mode-restart')
      heartModeMetadataCache.clear()
      for (const [id, info] of seedMetadata) heartModeMetadataCache.set(id, info)
      latestSteering = undefined
      pendingExploration = undefined
      const session = createHeartModeSession({
        profile,
        seedIds,
        playlistId: playlistID,
        accountId,
        sourceSeedByTrackID: { [seedTrackID]: seedTrackID },
        enqueuedTrackIDs: [seedTrackID],
        pendingTrackIDs: [],
        recommendationReasons: {
          [seedTrackID]: {
            trackId: seedTrackID,
            sourceSeedId: seedTrackID,
            score: seed.breakdown,
            originalRank: -1,
            finalRank: 0,
            likedAtRecommendation: true,
            rerank: {
              artistViolation: 0,
              seedViolation: 0,
              movedForArtistSpacing: false,
              movedForSeedSpacing: false,
              familiarityDeferred: false
            },
            recommendedAt: now
          }
        }
      })
      playerStore.playingNext = false
      playerStore.shuffle = false
      playerStore.repeatMode = 'off'
      const replacement = playerStore.replacePlaylist('intelligence', playlistID, [seedTrackID], 0)
      activeSource = playerStore.playlistSource
      await replacement
      starting = false
      heartModeLoading = false

      const count = await replenishHeartModeRollingQueue(HEART_MODE_INITIAL_QUEUE_SIZE - 1)
      if (getActiveSession() !== session) return
      const message = count
        ? t('player.heartMode.started', { count: count + 1 })
        : t('player.heartMode.recommendationMissing')
      stateStore.showToast(message)
      publishHeartModeResult(requestId, 'success', message)
    } catch (error: any) {
      if (!isCurrent() && starting) return
      console.error('[HeartMode] 根据喜欢歌单启动失败：', error)
      const message =
        error?.message === 'LIKED_PLAYLIST_EMPTY'
          ? t('player.heartMode.likedPlaylistEmpty')
          : error?.message === 'HEART_MODE_RECOMMENDATION_MISSING'
            ? t('player.heartMode.recommendationMissing')
            : t('player.heartMode.failed')
      stateStore.showToast(message)
      publishHeartModeResult(requestId, 'error', message)
    } finally {
      if (starting) heartModeLoading = false
    }
  }

  // ======== newADD start======
  /**
   * 启动心动模式并兜底处理异步异常。
   *
   * Args:
   *   requestId: 桌面歌词请求标识；旧 MessagePort 调用可留空。
   */
  const runHeartModeFromLikes = (requestId = '') => {
    startHeartModeFromLikes(requestId).catch((error) => {
      console.error('[HeartMode] 未处理的启动异常：', error)
    })
  }
  // =========== newADD end ========

  const getActiveSession = (): HeartModeSessionState | null => {
    const session = getCurrentHeartModeSession()
    const accountId = dataStore.user?.userId
    const source = playerStore.playlistSource
    if (
      disposed ||
      !heartModeCustomAlgorithmEnabled.value ||
      !session ||
      !accountId ||
      source !== activeSource ||
      source.type !== 'intelligence' ||
      source.id !== session.playlistId ||
      (session.accountId && session.accountId !== accountId)
    )
      return null
    return session
  }

  const getQueuePlan = (session: HeartModeSessionState, replan: boolean) => {
    const start = playerStore.heartModeQueueStart()
    const known = new Set(session.enqueuedTrackIDs)
    const slots: number[] = []
    const candidates = new Set(session.pendingTrackIDs)
    const fixed = new Set([...playerStore._playNextList, Number(playerStore.currentTrack?.id)])
    playerStore.list.forEach((id, index) => {
      if (replan && index >= start && known.has(id)) {
        slots.push(index)
        candidates.add(id)
      } else {
        fixed.add(id)
      }
    })
    for (const id of fixed) candidates.delete(id)
    return { start, slots, candidates: [...candidates] }
  }

  const planQueue = (
    session: HeartModeSessionState,
    additionalCount: number,
    feedback?: HeartModeExplicitFeedback
  ): number => {
    const { start, slots, candidates } = getQueuePlan(session, Boolean(feedback))
    const limit = slots.length + additionalCount
    if (!limit || (!slots.length && !candidates.length)) return 0
    const profile = getEffectiveHeartModeProfile(session) ?? session.profile
    const likedTrackIDs = heartModeLikedTrackIDsCache ?? []
    const liked = new Set(likedTrackIDs)
    const now = Date.now()
    const upstreamRankByTrackID = new Map<number, number>()
    const sourceSeedByTrackID = session.sourceSeedByTrackID
    for (const id of candidates) {
      upstreamRankByTrackID.set(
        id,
        session.originsByTrackID?.[id]?.[0]?.rank ?? HEART_MODE_TARGET_COUNT - 1
      )
    }
    candidates.sort(
      (a, b) =>
        upstreamRankByTrackID.get(a)! - upstreamRankByTrackID.get(b)! ||
        session.seedIds.indexOf(sourceSeedByTrackID[a]) -
          session.seedIds.indexOf(sourceSeedByTrackID[b]) ||
        a - b
    )

    const ranked = rankHeartModeCandidatesWithScores({
      seedTrackID: session.seedIds[0],
      candidateTrackIDs: filterBlockedHeartModeTrackIDs(candidates, heartModeMetadataCache),
      likedTrackIDs,
      recentPlayedTrackIDs: collectRecentPlayedTrackIDs(),
      historyEntries: getHeartModeHistory(dataStore.user.userId),
      feedbackEntries: playbackFeedback.value,
      profile,
      candidateSeedByTrackID: sourceSeedByTrackID,
      upstreamRankByTrackID,
      upstreamRankCount: HEART_MODE_TARGET_COUNT,
      branchScoreBySeedID: getHeartModeBranchScoreMap(),
      pinSeedFirst: false,
      targetCount: candidates.length,
      now
    })
    const context = feedback
      ? [...playerStore.list.slice(0, start), ...playerStore._playNextList]
      : playerStore.list
    const preferred =
      feedback?.type === 'go-further'
        ? chooseFurtherCandidates(
            ranked.map(({ id }) => id),
            feedback.sourceSeedId,
            sourceSeedByTrackID,
            session.originsByTrackID,
            session.branchStates
          )
        : new Set<number>()
    if (feedback && feedback.type !== 'go-further') {
      for (const { id, sourceSeedId } of ranked) {
        if (!sourceSeedId) continue
        const same = sourceSeedId === feedback.sourceSeedId
        if (feedback.type === 'more-like-this' ? same : !same) preferred.add(id)
      }
    }

    const result = rerankHeartModeCandidatesWithDecisions({
      rankedTrackIDs: ranked.map(({ id }) => id),
      metadataByTrackID: heartModeMetadataCache,
      sourceSeedByTrackID,
      familiarTrackIDs: ranked
        .filter(({ breakdown }) => isFamiliarHeartModeTrack(breakdown.familiarity))
        .map(({ id }) => id),
      profile,
      targetCount: limit,
      contextTrackIDs: getHeartModeSpacingContext(context, profile),
      preferredFirstTrackIDs: preferred
    })
    const selected = new Set(result.trackIDs)
    const reasons = ranked.flatMap((item): HeartModeRecommendationReason[] => {
      const decision = result.decisions[item.id]
      if (!decision) return []
      return [
        {
          trackId: item.id,
          sourceSeedId: item.sourceSeedId,
          origins: session.originsByTrackID?.[item.id],
          steering:
            feedback &&
            decision.finalRank === 0 &&
            preferred.has(item.id) &&
            decision.originalRank !== decision.finalRank
              ? feedback.type
              : undefined,
          score: item.breakdown,
          originalRank: item.originalRank,
          finalRank:
            slots[decision.finalRank] ??
            playerStore.list.length + Math.max(0, decision.finalRank - slots.length),
          likedAtRecommendation: liked.has(item.id),
          rerank: { ...decision, positionChanged: decision.originalRank !== decision.finalRank },
          recommendedAt: now
        }
      ]
    })
    if (slots.length || result.trackIDs.length) {
      playerStore.updateHeartModeQueue(slots, result.trackIDs)
    }
    commitHeartModeQueue(
      session,
      result.trackIDs,
      [
        ...ranked.map(({ id }) => id).filter((id) => !selected.has(id)),
        ...(hasBlockedNeteaseArtists()
          ? candidates.filter(
              (id) =>
                !heartModeMetadataCache.get(id)?.artistIds?.length &&
                !musicBlocklistStore.isNeteaseCandidateBlocked(id)
            )
          : [])
      ],
      reasons,
      playerStore.list
    )
    for (const id of heartModeMetadataCache.keys()) {
      if (!session.sourceSeedByTrackID[id] && !session.seedIds.includes(id))
        heartModeMetadataCache.delete(id)
    }
    return result.trackIDs.length
  }

  const replenishHeartModeRollingQueue = async (initialCount?: number): Promise<number> => {
    const session = getActiveSession()
    if (!session || heartModeLoading) return 0
    if (rollingSessionID === session.id) {
      supplyReadyNext?.()
      return 0
    }
    const exploration =
      pendingExploration?.sessionId === session.id ? pendingExploration : undefined
    if (
      initialCount === undefined &&
      !exploration &&
      !shouldReplenishHeartModeQueue(playerStore.heartModeQueueStart() - 1, playerStore.list.length)
    )
      return 0

    const accountId = dataStore.user?.userId
    const source = playerStore.playlistSource
    const isCurrent = () =>
      getActiveSession() === session &&
      playerStore.playlistSource === source &&
      dataStore.user?.userId === accountId
    rollingSessionID = session.id
    supplyReadyNext = undefined
    try {
      const liked =
        heartModeLikedTrackIDsCache ?? (await loadHeartModeLikedTrackIDs(session.playlistId))
      if (!isCurrent()) return 0
      heartModeLikedTrackIDsCache = liked
      const limit = initialCount ?? HEART_MODE_REFILL_COUNT

      let earlyCount = 0
      const mergeCandidates = (pool: HeartModeCandidatePool) => {
        const pending = new Set(session.pendingTrackIDs)
        const enqueued = new Set(session.enqueuedTrackIDs)
        const unavailable = new Set([
          session.seedIds[0],
          ...enqueued,
          ...session.playedTrackIDs,
          ...playerStore.list,
          ...playerStore._playNextList
        ])
        const originsByTrackID = (session.originsByTrackID ??= {})
        for (const id of filterBlockedHeartModeTrackIDs(
          pool.candidateTrackIDs,
          pool.metadataByTrackID,
          true
        )) {
          if (unavailable.has(id) && !enqueued.has(id)) continue
          if (!enqueued.has(id) && pending.size >= 500 && !pending.has(id)) continue
          const origins = new Map(
            (originsByTrackID[id] ?? []).map((origin) => [origin.seedId, origin])
          )
          for (const origin of pool.originsByTrackID.get(id) ?? []) {
            const existing = origins.get(origin.seedId)
            if (!existing || origin.rank < existing.rank) origins.set(origin.seedId, origin)
          }
          const ordered = [...origins.values()]
            .sort(
              (a, b) =>
                a.rank - b.rank ||
                session.seedIds.indexOf(a.seedId) - session.seedIds.indexOf(b.seedId)
            )
            .slice(0, 8)
          if (!ordered.length) continue
          originsByTrackID[id] = ordered
          if (enqueued.has(id)) {
            // Preserve the source used for feedback when this slot was committed.
            const reason = session.recommendationReasons[id]
            if (reason) reason.origins = ordered
          } else {
            session.sourceSeedByTrackID[id] = ordered[0].seedId
            pending.add(id)
          }
        }
        for (const [id, metadata] of pool.metadataByTrackID) {
          if (pending.has(id) || playerStore.list.includes(id))
            heartModeMetadataCache.set(id, metadata)
        }
        const added = pending.size - session.pendingTrackIDs.length
        session.pendingTrackIDs = [...pending]
        return added
      }

      const refresh = async (seedIDs: number[]) => {
        let earlyAdded = 0
        if (!exploration) {
          supplyReadyNext = () => {
            if (
              !isCurrent() ||
              !session.pendingTrackIDs.length ||
              playerStore.list.length > playerStore.heartModeQueueStart()
            )
              return
            earlyCount += planQueue(session, 1, latestSteering)
          }
        }
        const pool = await fetchHeartModeCandidatePool(
          seedIDs,
          session.playlistId,
          (seed, songs) => {
            if (!isCurrent() || exploration || !songs.length) return
            const metadataByTrackID = new Map<number, HeartModeTrackMetadata>()
            const originsByTrackID = new Map<number, HeartModeCandidateOrigin[]>()
            for (const [rank, { id, metadata }] of songs.entries()) {
              if (originsByTrackID.has(id)) continue
              originsByTrackID.set(id, [{ seedId: seed, rank }])
              if (metadata) metadataByTrackID.set(id, metadata)
            }
            earlyAdded += mergeCandidates({
              candidateTrackIDs: [...originsByTrackID.keys()],
              originsByTrackID,
              metadataByTrackID
            })
            supplyReadyNext?.()
          }
        )
        if (!isCurrent()) return 0
        // Reuse known artist data from recent branches, including the already playing seed.
        const context = getHeartModeSpacingContext(playerStore.list, session.profile)
        for (const id of [...pool.candidateTrackIDs, ...context]) {
          const cached = heartModeMetadataCache.get(id)
          if (cached && !pool.metadataByTrackID.get(id)?.artistIds.length)
            pool.metadataByTrackID.set(id, cached)
        }
        await completeHeartModeTrackMetadata(
          [...pool.candidateTrackIDs, ...context],
          pool.metadataByTrackID
        )
        if (!isCurrent()) return 0
        const added = earlyAdded + mergeCandidates(pool)
        if (added) {
          session.requestSeedIds = seedIDs
          session.seedIds = [...new Set([...session.seedIds, ...seedIDs])]
        }
        return added
      }

      const rotateSeed = async () => {
        const usedSeeds = new Set(session.seedIds)
        const selectedSeedMetadata = new Map<number, HeartModeTrackMetadata>()
        const [seed] = await selectAvailableHeartModeSeedIDs(
          liked.filter((id) => !usedSeeds.has(id)),
          collectRecentPlayedTrackIDs(),
          1,
          session.profile.diversity >= 70,
          (session.requestSeedIds ?? session.seedIds).flatMap(
            (id) => heartModeMetadataCache.get(id)?.artistIds ?? []
          ),
          [],
          selectedSeedMetadata
        )
        if (!seed || !isCurrent() || (exploration && latestSteering !== exploration)) return
        const previous = session.requestSeedIds ?? session.seedIds
        const added = await refresh([seed])
        if (added && isCurrent()) {
          const info = selectedSeedMetadata.get(seed)
          if (info) heartModeMetadataCache.set(seed, info)
          session.requestSeedIds = [seed, ...previous].slice(0, session.profile.seedCount)
        }
      }

      if (exploration) {
        pendingExploration = undefined
        await rotateSeed()
        if (!isCurrent()) return 0
        const feedback = latestSteering === exploration ? exploration : undefined
        const remaining = playerStore.list.length - playerStore.heartModeQueueStart()
        return planQueue(session, Math.max(0, limit - remaining), feedback)
      }

      // Artist metadata lives in memory. Restore a small ranking window after restart
      // or a failed detail lookup before consuming retained candidates.
      if (session.pendingTrackIDs.length) {
        const missing = session.pendingTrackIDs
          .slice(0, Math.max(24, limit * 3))
          .filter((id) => !heartModeMetadataCache.get(id)?.artistIds?.length)
        if (missing.length) {
          const context = getHeartModeSpacingContext(playerStore.list, session.profile)
          missing.push(
            ...context.filter((id) => !heartModeMetadataCache.get(id)?.artistIds?.length)
          )
          const recovered = new Map<number, HeartModeTrackMetadata>()
          await completeHeartModeTrackMetadata(missing, recovered)
          if (!isCurrent()) return 0
          for (const [id, info] of recovered) heartModeMetadataCache.set(id, info)
        }
      }
      const firstCount = planQueue(session, limit)
      if (firstCount >= limit) return firstCount
      const added = await refresh(session.requestSeedIds ?? session.seedIds)
      if (!isCurrent()) return firstCount
      if (
        !added &&
        !filterBlockedHeartModeTrackIDs(session.pendingTrackIDs, heartModeMetadataCache).length
      )
        await rotateSeed()
      if (!isCurrent()) return firstCount

      const remaining = playerStore.list.length - playerStore.heartModeQueueStart()
      // A delayed branch can supply a missing next song. Existing automatic slots
      // stay in place until the user explicitly requests another replan.
      const steering =
        remaining === 0 && latestSteering?.sessionId === session.id ? latestSteering : undefined
      const additional = steering
        ? Math.max(0, limit - remaining)
        : Math.max(0, limit - firstCount - earlyCount, limit - remaining)
      return firstCount + earlyCount + planQueue(session, additional, steering)
    } catch (error) {
      console.warn('[HeartMode] 补歌失败，保留现有队列', error)
      return 0
    } finally {
      if (rollingSessionID === session.id) {
        rollingSessionID = undefined
        supplyReadyNext = undefined
      }
      if (isCurrent() && !pendingExploration && latestSteering?.sessionId === session.id) {
        latestSteering = undefined
      }
      const reconnect = reconnectSessionID === session.id
      if (reconnect) reconnectSessionID = undefined
      if (isCurrent() && (reconnect || pendingExploration?.sessionId === session.id)) {
        void replenishHeartModeRollingQueue()
      }
    }
  }

  const applySteering = (event: Event) => {
    const feedback = (event as CustomEvent<HeartModeExplicitFeedback>).detail
    const session = getActiveSession()
    if (!session || feedback?.sessionId !== session.id) return
    latestSteering = feedback
    const { slots, candidates } = getQueuePlan(session, true)
    const available = filterBlockedHeartModeTrackIDs(candidates, heartModeMetadataCache)
    const needsExploration =
      feedback.type === 'go-further' &&
      available.filter(
        (id) =>
          session.sourceSeedByTrackID[id] !== feedback.sourceSeedId &&
          !session.originsByTrackID?.[id]?.some(({ seedId }) => seedId === feedback.sourceSeedId)
      ).length < 2
    planQueue(session, Math.max(0, HEART_MODE_REFILL_COUNT - slots.length), feedback)
    pendingExploration = needsExploration ? feedback : undefined
    if (!needsExploration && rollingSessionID !== session.id && available.length)
      latestSteering = undefined
    void replenishHeartModeRollingQueue()
  }
  window.addEventListener(HEART_MODE_STEERING_EVENT, applySteering)
  const onNetworkRestored = () => {
    const session = getActiveSession()
    if (
      !session ||
      !shouldReplenishHeartModeQueue(playerStore.heartModeQueueStart() - 1, playerStore.list.length)
    )
      return
    if (rollingSessionID === session.id) reconnectSessionID = session.id
    else void replenishHeartModeRollingQueue()
  }
  let neteaseUnavailable = false
  const onNeteaseUnavailable = () => {
    neteaseUnavailable = true
  }
  const onNeteaseAvailable = () => {
    if (!neteaseUnavailable) return
    neteaseUnavailable = false
    const session = getActiveSession()
    // The API reports a success for every request, including our own refill.
    if (session && rollingSessionID !== session.id) void replenishHeartModeRollingQueue()
  }
  window.addEventListener('online', onNetworkRestored)
  window.addEventListener('vutronmusic-netease-unavailable', onNeteaseUnavailable)
  window.addEventListener('vutronmusic-netease-available', onNeteaseAvailable)

  const onLikeChanged = (event: Event) => {
    const { accountId, trackId, liked } = (event as CustomEvent<NeteaseLikeChanged>).detail
    if (accountId !== dataStore.user.userId) return
    for (const changes of loadingLikes) changes.set(trackId, liked)
    if (!heartModeLikedTrackIDsCache) return
    const index = heartModeLikedTrackIDsCache.indexOf(trackId)
    if (liked && index < 0) heartModeLikedTrackIDsCache.push(trackId)
    if (!liked && index >= 0) heartModeLikedTrackIDsCache.splice(index, 1)
  }
  window.addEventListener(NETEASE_LIKE_CHANGED, onLikeChanged)

  const stopQueueWatch = watch(
    () =>
      [
        playerStore.playlistSource,
        playerStore.playlistSource.type,
        playerStore.currentTrackIndex,
        playerStore.list.length,
        dataStore.user?.userId
      ] as const,
    ([source, sourceType, , , account], [, previousType, , , previousAccount]) => {
      if (
        account !== previousAccount ||
        source !== activeSource ||
        (sourceType !== previousType && sourceType !== 'intelligence')
      ) {
        clearCurrentHeartModeSession()
        if (account !== previousAccount) loadingLikes.clear()
        heartModeLikedTrackIDsCache = undefined
        heartModeMetadataCache.clear()
        latestSteering = undefined
        pendingExploration = undefined
        activeSource = source
      }
      void replenishHeartModeRollingQueue()
    },
    { flush: 'post' }
  )

  const publishPlayerSnapshot = () => {
    heartModeChannel.postMessage({
      type: 'player-snapshot',
      data: {
        trackID: playerStore.currentTrack?.id ?? 0,
        trackName: playerStore.currentTrack?.name ?? '',
        playing: playerStore.playing,
        isLiked: playerStore.isLiked,
        pic: playerStore.pic,
        repeatMode: playerStore.repeatMode,
        shuffle: playerStore.shuffle,
        lyricOffset: playerStore.lyricOffset
      },
      timestamp: Date.now()
    })
  }

  heartModeChannel.onmessage = (event: MessageEvent) => {
    if (event.data?.type === 'start-heart-mode-from-likes') {
      runHeartModeFromLikes(String(event.data?.requestId ?? ''))
      return
    }

    if (event.data?.type === 'request-player-snapshot') {
      publishPlayerSnapshot()
    }
  }

  const stopSnapshotWatch = watch(
    () => [
      playerStore.currentTrack?.id,
      playerStore.playing,
      playerStore.isLiked,
      playerStore.pic,
      playerStore.repeatMode,
      playerStore.shuffle,
      playerStore.lyricOffset
    ],
    publishPlayerSnapshot,
    { immediate: true }
  )

  // 保留旧 MessagePort 消息兼容，避免旧桌面歌词窗口尚未重建时完全失效。
  const onWindowMessage = (event: MessageEvent) => {
    if (event.data?.type !== 'osd-heart-mode') return
    runHeartModeFromLikes()
  }
  window.addEventListener('message', onWindowMessage)

  const stop = () => {
    if (disposed) return
    disposed = true
    stopQueueWatch()
    window.removeEventListener(NETEASE_LIKE_CHANGED, onLikeChanged)
    stopSnapshotWatch()
    window.removeEventListener(HEART_MODE_STEERING_EVENT, applySteering)
    window.removeEventListener('online', onNetworkRestored)
    window.removeEventListener('vutronmusic-netease-unavailable', onNeteaseUnavailable)
    window.removeEventListener('vutronmusic-netease-available', onNeteaseAvailable)
    window.removeEventListener('message', onWindowMessage)
    window.removeEventListener('beforeunload', stop)
    heartModeChannel.close()
  }
  window.addEventListener('beforeunload', stop)
  return { start: startHeartModeFromLikes, stop }
}
