import { defineStore } from 'pinia'
import { ref } from 'vue'
import { userPlaylist } from '../api/auth'
import {
  userLikedSongsIDs,
  likedAlbums,
  likedArtists,
  likedMVs,
  cloudDisk,
  userPlayHistory
} from '../api/user'
import { getTrackDetail, likeTrack } from '../api/track'
import { useNormalStateStore } from './state'
import { isAccountLoggedIn } from '../utils/auth'
import { useI18n } from 'vue-i18n'
import { getPlaylistDetail } from '../api/playlist'
import { recentSongs } from '../api/discovery'
import { NETEASE_LIKE_CHANGED, type NeteaseLikeChanged } from '../utils/heartModeAccount'
import { capturePlaybackLikeStart } from '../utils/playbackFeedback'
import { videoIdentity } from '../utils/videoCollection'
export { NETEASE_LIKE_CHANGED, type NeteaseLikeChanged } from '../utils/heartModeAccount'

interface User {
  userId: number | null
  avatarUrl: string
  nickname: string
  [key: string]: any
}

const sameTrackID = (left: number | string, right: number | string) => {
  return String(left) === String(right)
}

const normalizeTrackIDs = (ids: Array<number | string>) => {
  return Array.from(
    new Set(ids.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))
  )
}

interface LikedState {
  songs: number[]
  songsWithDetails: any[]
  playlists: any[]
  albums: any[]
  artists: any[]
  mvs: any[]
  cloudDisk: any[]
  playHistory: {
    weekData: any[]
    allData: any[]
  }
}

const createDefaultLikedState = (): LikedState => ({
  songs: [],
  songsWithDetails: [],
  playlists: [],
  albums: [],
  artists: [],
  mvs: [],
  cloudDisk: [],
  playHistory: {
    weekData: [],
    allData: []
  }
})

const normalizeLikedState = (value: any): LikedState => ({
  songs: normalizeTrackIDs(Array.isArray(value?.songs) ? value.songs : []),
  songsWithDetails: Array.isArray(value?.songsWithDetails) ? value.songsWithDetails : [],
  playlists: Array.isArray(value?.playlists) ? value.playlists : [],
  albums: Array.isArray(value?.albums) ? value.albums : [],
  artists: Array.isArray(value?.artists) ? value.artists : [],
  mvs: Array.isArray(value?.mvs) ? value.mvs : [],
  cloudDisk: Array.isArray(value?.cloudDisk) ? value.cloudDisk : [],
  playHistory: {
    weekData: Array.isArray(value?.playHistory?.weekData) ? value.playHistory.weekData : [],
    allData: Array.isArray(value?.playHistory?.allData) ? value.playHistory.allData : []
  }
})

export const useDataStore = defineStore(
  'data',
  () => {
    const user = ref<User>({
      userId: null,
      avatarUrl: 'https://s4.music.126.net/style/web2/img/default/default_avatar.jpg?param=60y60',
      nickname: ''
    })
    const likedSongPlaylistID = ref<number>(0)
    const lastRefreshCookieDate = ref<number>(0)
    const loginMode = ref<string | null>(null)
    const libraryPlaylistFilter = ref<string>('all')
    const { t } = useI18n()

    const liked = ref<LikedState>(createDefaultLikedState())

    const { showToast } = useNormalStateStore()

    /**
     * 从用户歌单列表中识别网易云真正的“我喜欢的音乐”。
     *
     * 不能再假定 `playlist[0]` 就是喜欢歌单。网易云当前返回结构会为系统喜欢歌单
     * 标记 `specialType = 5`；名称仅作为旧接口兼容兜底。这样可以修复持久化 ID
     * 指向普通歌单后，喜欢页面只显示该普通歌单、所有红心也跟着错误的问题。
     */
    const resolveLikedPlaylist = (playlists: any[]) => {
      const specialPlaylist = playlists.find((playlist) => Number(playlist?.specialType) === 5)
      if (specialPlaylist) return specialPlaylist

      const currentUserID = Number(user.value.userId)
      return playlists.find((playlist) => {
        const creatorID = Number(playlist?.creator?.userId)
        const name = String(playlist?.name ?? '')
        return (
          creatorID === currentUserID &&
          (name.includes('喜欢的音乐') || /liked\s+songs/i.test(name))
        )
      })
    }

    /**
     * 用一个已经确认属于“我喜欢的音乐”的歌曲 ID 列表刷新红心状态快照。
     *
     * `/likelist` 并不是唯一可信来源。网易云的“我喜欢的音乐”本身也是一个普通
     * 歌单，`/playlist/detail` 返回的 `trackIds` 同样是完整的喜欢歌曲集合。统一在
     * 这里归一化，避免 API 返回 number/string 混用导致红心判断失效。
     */
    const syncLikedSongs = (ids: Array<number | string>) => {
      liked.value.songs = normalizeTrackIDs(ids)
    }

    /**
     * 刷新用户歌单并重新确认“我喜欢的音乐”歌单 ID。
     *
     * 每次启动都会重新验证，而不是盲信旧版本持久化的 `likedSongPlaylistID`。
     * 找不到可确认的喜欢歌单时保留旧缓存，不再把任意第一个普通歌单误当成喜欢歌单。
     */
    const fetchLikedPlaylist = async () => {
      const accountId = user.value.userId
      if (!accountId) return false

      try {
        const res = await userPlaylist({
          uid: accountId,
          limit: 2000,
          timestamp: new Date().getTime()
        })

        if (user.value.userId !== accountId || !Array.isArray(res?.playlist)) return false

        liked.value.playlists = res.playlist
        const likedPlaylist = resolveLikedPlaylist(res.playlist)
        const resolvedID = Number(likedPlaylist?.id)

        if (!Number.isFinite(resolvedID) || resolvedID <= 0) {
          console.warn('[Data] 用户歌单中未找到可确认的“我喜欢的音乐”，保留已有 ID')
          return false
        }

        likedSongPlaylistID.value = resolvedID
        return true
      } catch (error) {
        console.warn('[Data] 获取用户歌单失败，继续使用本地缓存：', error)
        return false
      }
    }

    /**
     * 从“我喜欢的音乐”歌单详情重建喜欢歌曲 ID。
     *
     * 先重新验证喜欢歌单 ID，避免旧版本把普通歌单第一项持久化后继续污染红心状态。
     */
    const fetchLikedSongsFromPlaylist = async () => {
      const accountId = user.value.userId
      if (!accountId) return false
      await fetchLikedPlaylist()
      if (user.value.userId !== accountId || !likedSongPlaylistID.value) return false

      try {
        const result = await getPlaylistDetail(likedSongPlaylistID.value, true)
        if (user.value.userId !== accountId) return false
        const trackIDs = result?.playlist?.trackIds
        if (!Array.isArray(trackIDs)) return false

        syncLikedSongs(trackIDs.map((track: any) => track?.id ?? track))
        return true
      } catch (error) {
        console.warn('[Data] 从喜欢歌单重建红心状态失败，继续使用本地缓存：', error)
        return false
      }
    }

    /**
     * 刷新喜欢歌曲 ID。
     *
     * 启动时先验证真正的喜欢歌单。`/likelist` 返回非空 ID 数组时直接使用；若返回
     * 空数组或异常，则再从已经确认的“我喜欢的音乐”歌单详情恢复，避免鉴权异常把
     * 一个原本有大量红心的账号误判成 0 首喜欢歌曲。
     */
    const fetchLikedSongs = async () => {
      const accountId = user.value.userId
      if (!accountId) return false

      await fetchLikedPlaylist()

      try {
        if (user.value.userId !== accountId) return false
        const res = await userLikedSongsIDs(accountId)
        if (user.value.userId !== accountId) return false
        if (Array.isArray(res?.ids) && res.ids.length > 0) {
          syncLikedSongs(res.ids)
          return true
        }

        console.warn('[Data] /likelist 未返回有效喜欢歌曲，改用喜欢歌单详情恢复红心状态')
      } catch (error) {
        console.warn('[Data] 获取喜欢歌曲失败，改用喜欢歌单详情恢复：', error)
      }

      if (user.value.userId !== accountId) return false
      return await fetchLikedSongsFromPlaylist()
    }

    const fetchLikedAlbums = () => {
      if (!isAccountLoggedIn()) return
      return likedAlbums({ limit: 2000 }).then((result) => {
        if (result.data) {
          liked.value.albums = result.data
        }
      })
    }

    const fetchLikedArtists = () => {
      if (!isAccountLoggedIn()) return
      return likedArtists({ limit: 2000 }).then((result) => {
        if (result.data) {
          liked.value.artists = result.data
        }
      })
    }

    let likedVideoRevision = 0
    const updateLikedVideo = (item: Record<string, any>, subscribed: boolean) => {
      const key = videoIdentity(item).key
      likedVideoRevision++
      const remaining = liked.value.mvs.filter((video) => videoIdentity(video).key !== key)
      liked.value.mvs = subscribed ? [item, ...remaining] : remaining
    }

    const fetchLikedMVs = async () => {
      if (!isAccountLoggedIn()) return false
      const accountId = user.value.userId
      const revision = ++likedVideoRevision
      const songs = new Map<string, Record<string, any>>()
      const limit = 200
      let offset = 0
      // Commit once. A failed or superseded page must never replace a complete collection.
      for (;;) {
        const result = await likedMVs({ limit, offset }).catch(() => null)
        if (
          result?.code !== 200 ||
          !Array.isArray(result.data) ||
          user.value.userId !== accountId ||
          revision !== likedVideoRevision
        )
          return false
        const before = songs.size
        for (const row of result.data) {
          if (!row) continue
          const { key, id } = videoIdentity(row)
          if (id && !songs.has(key)) songs.set(key, row)
        }
        offset += result.data.length
        const more = result.hasMore ?? result.hasmore ?? result.more
        const total = Number(result.count ?? result.total)
        if (
          !result.data.length ||
          more === false ||
          (total > 0 && offset >= total) ||
          (more == null && !(total > offset) && result.data.length < limit)
        )
          break
        if (songs.size === before) return false
      }
      liked.value.mvs = Array.from(songs.values())
      return true
    }

    const fetchCloudDisk = () => {
      if (!isAccountLoggedIn()) return
      return cloudDisk({ limit: 1000 })
        .then((result) => {
          if (result.data) {
            liked.value.cloudDisk = result.data
          }
        })
        .catch((err) => {
          showToast(err)
        })
    }

    const normalizeHistoryTrack = (item: any) => {
      const track = item?.data ?? item?.song ?? item
      if (!track?.id) return null
      return {
        ...track,
        type: 'online',
        matched: true,
        playCount: item?.playCount ?? track.playCount
      }
    }

    const fetchPlayHistory = async () => {
      if (!isAccountLoggedIn()) return

      const accountId = user.value.userId as number
      const weekPromise = userPlayHistory({ uid: accountId, type: 1 })
      const recentPromise = (async () => {
        const modernResult = await recentSongs(100)
        const hasModernList =
          Array.isArray(modernResult?.data?.list) ||
          Array.isArray(modernResult?.data) ||
          Array.isArray(modernResult?.list)
        if (hasModernList) return modernResult

        if (user.value.userId !== accountId) return null
        console.warn('[Data] 新版最近播放接口不可用，回退旧版全部记录')
        return await userPlayHistory({ uid: accountId, type: 0 })
      })()

      const [weekResult, recentResult] = await Promise.all([weekPromise, recentPromise])
      if (user.value.userId !== accountId) return
      const weekData = Array.isArray(weekResult?.weekData)
        ? weekResult.weekData.map(normalizeHistoryTrack).filter(Boolean)
        : []

      const recentItems = Array.isArray(recentResult?.data?.list)
        ? recentResult.data.list
        : Array.isArray(recentResult?.data)
          ? recentResult.data
          : Array.isArray(recentResult?.list)
            ? recentResult.list
            : Array.isArray(recentResult?.allData)
              ? recentResult.allData
              : []
      const allData = recentItems.map(normalizeHistoryTrack).filter(Boolean)

      liked.value.playHistory = { weekData, allData }
    }

    const resetUserInfo = () => {
      user.value = {
        userId: null,
        avatarUrl: 'https://s4.music.126.net/style/web2/img/default/default_avatar.jpg?param=60y60',
        nickname: ''
      }
      likedSongPlaylistID.value = 0
    }

    const likeATrack = (id: number) => {
      if (!isAccountLoggedIn()) {
        showToast(t('toast.needToLogin'))
        return
      }

      const accountId = user.value.userId
      if (!accountId) return
      const playbackStartedAt = capturePlaybackLikeStart(accountId, id)
      const alreadyLiked = liked.value.songs.some((item) => sameTrackID(item, id))
      const like = !alreadyLiked

      return likeTrack({ id, like })
        .then(() => {
          if (user.value.userId !== accountId) return
          if (!like) {
            liked.value.songs = liked.value.songs.filter((item) => !sameTrackID(item, id))
          } else if (!liked.value.songs.some((item) => sameTrackID(item, id))) {
            liked.value.songs.push(id)
          }
          window.dispatchEvent(new CustomEvent<NeteaseLikeChanged>(NETEASE_LIKE_CHANGED, {
            detail: { accountId, trackId: id, liked: like, playbackStartedAt }
          }))
        })
        .catch(() => {
          if (user.value.userId === accountId) showToast(t('toast.addFailed'))
        })
    }

    /**
     * 获取“我喜欢的音乐”前几首详情，同时用完整 `trackIds` 修复红心状态。
     *
     * 每次加载前都重新验证喜欢歌单 ID，避免并发启动时旧 ID 抢先读取错误歌单。
     */
    const fetchLikedSongsWithDetails = async () => {
      const accountId = user.value.userId
      if (!accountId) return
      await fetchLikedPlaylist()
      if (user.value.userId !== accountId || !likedSongPlaylistID.value) return

      try {
        const result = await getPlaylistDetail(likedSongPlaylistID.value, true)
        if (user.value.userId !== accountId) return
        const trackIDs = result?.playlist?.trackIds
        if (!Array.isArray(trackIDs)) return

        syncLikedSongs(trackIDs.map((track: any) => track?.id ?? track))

        if (trackIDs.length === 0) {
          liked.value.songsWithDetails = []
          return
        }

        /*
         * 顶部只展示 6 首。健康情况下只发 1 次 6 首详情请求；如果其中存在下架/不可用歌曲，
         * 再按 6 首一批向后补，最多检查前 24 个候选。相比旧版一次并发 5 个批次请求 40 首，
         * 可显著降低进入音乐库时的网络、JSON 解析和图片解码突发负载。
         */
        const PREVIEW_SIZE = 6
        const candidateIDs = normalizeTrackIDs(
          trackIDs.slice(0, 24).map((track: any) => track?.id ?? track)
        )
        const detailByID = new Map<number, any>()

        for (
          let offset = 0;
          offset < candidateIDs.length && detailByID.size < PREVIEW_SIZE;
          offset += PREVIEW_SIZE
        ) {
          const ids = candidateIDs.slice(offset, offset + PREVIEW_SIZE)
          try {
            const detailResult = await getTrackDetail(ids.join(','))
            if (user.value.userId !== accountId) return
            if (!Array.isArray(detailResult?.songs)) continue
            for (const song of detailResult.songs) {
              const songID = Number(song?.id)
              if (Number.isFinite(songID) && songID > 0 && !detailByID.has(songID)) {
                detailByID.set(songID, song)
              }
            }
          } catch (error) {
            console.warn('[Data] 喜欢歌曲预览详情批次请求失败，继续尝试下一批：', error)
          }
        }

        if (user.value.userId !== accountId) return
        liked.value.songsWithDetails = candidateIDs
          .map((id) => detailByID.get(id))
          .filter(Boolean)
          .slice(0, PREVIEW_SIZE)

        if (liked.value.songsWithDetails.length < Math.min(PREVIEW_SIZE, candidateIDs.length)) {
          console.warn(
            `[Data] 喜欢歌曲预览仅获取到 ${liked.value.songsWithDetails.length}/${PREVIEW_SIZE} 首可用详情`
          )
        }
      } catch (error) {
        console.warn('[Data] 获取喜欢歌曲详情失败，继续使用已有数据：', error)
      }
    }

    const resetLiked = () => {
      liked.value.songs = []
      liked.value.songsWithDetails = []
      liked.value.playlists = []
      liked.value.albums = []
      liked.value.artists = []
      liked.value.mvs = []
      liked.value.cloudDisk = []
      liked.value.playHistory = {
        weekData: [],
        allData: []
      }
    }

    return {
      user,
      likedSongPlaylistID,
      lastRefreshCookieDate,
      loginMode,
      liked,
      updateLikedVideo,
      libraryPlaylistFilter,
      syncLikedSongs,
      fetchLikedPlaylist,
      fetchLikedSongs,
      fetchLikedSongsFromPlaylist,
      resetUserInfo,
      likeATrack,
      fetchLikedSongsWithDetails,
      resetLiked,
      fetchLikedAlbums,
      fetchLikedArtists,
      fetchLikedMVs,
      fetchCloudDisk,
      fetchPlayHistory
    }
  },
  {
    persist: {
      afterHydrate: ({ store }) => {
        const hydratedStore = store as unknown as { liked?: unknown }
        hydratedStore.liked = normalizeLikedState(hydratedStore.liked)
      },
      pick: ['user', 'likedSongPlaylistID', 'lastRefreshCookieDate', 'loginMode', 'liked.songs']
    }
  }
)
