import { getCurrentHeartModeSession, recordHeartModePlayedTrack } from '../utils/heartModeSession'
import { recordHeartModeTrackIDs } from '../utils/heartModeHistory'
import { redactDiagnosticText } from '../../shared/diagnosticRedaction'
import { subscribeMainEvent } from '../utils/ipcSubscription'
import { defineStore } from 'pinia'
import shuffleFn from 'lodash/shuffle'
import cloneDeep from 'lodash/cloneDeep'
import {
  ref,
  computed,
  reactive,
  watch,
  watchEffect,
  onMounted,
  onBeforeUnmount,
  toRaw,
  nextTick
} from 'vue'
import { useLocalMusicStore } from './localMusic'
import { useStreamMusicStore } from './streamingMusic'
import { useSettingsStore } from './settings'
import { useMusicBlocklistStore } from './musicBlocklist'
import { useNormalStateStore } from './state'
import { useOsdLyricStore } from './osdLyric'
import { useDataStore } from './data'
import { searchMatch, fmTrash, personalFM, songChorus } from '../api/other'
import {
  getLyric as getApiLyric,
  getTrackDetail,
  scrobble,
  type ScrobbleParams
} from '../api/track'
import { listenRealtimeReport } from '../api/modern'
import {
  extractRealtimeListenSeconds,
  extractDailyListenSeconds,
  isRealtimeListenReportForMonth
} from '../services/neteaseModern'
import { useI18n } from 'vue-i18n'
import _ from 'lodash'
import { extractExpirationFromUrl } from '../utils'
import { globalLyricOffset, setGlobalLyricOffset } from '../utils/globalLyricOffset'
import { buildNeteaseImageUrl, buildAudioProxyUrl } from '../../shared/neteaseAssetUrl'
import { getUsableTrackCoverUrl } from '../../shared/trackCover'
import {
  cancelSleepTimerForTrackChange,
  consumeSleepTimerAtTrackEnd,
  registerSleepTimerPauseHandler
} from '../utils/sleepTimerSettings'
import {
  markPlaybackEndReason,
  finishPlaybackFeedbackAtEnd,
  startPlaybackFeedbackOnPlaying,
  rebasePlaybackFeedbackProgress
} from '../utils/playbackFeedback'
import { recordRecentTrackOnPlaying } from '../utils/playbackHistory'
import { isNeteaseEvidenceTrack } from '../utils/heartModeAccount'
import {
  claimPendingNeteaseListenEntries,
  flushNeteaseListenLedger,
  hasNeteaseListenReportBaseline,
  hasNeteaseDailyReportWindow,
  prepareNeteaseListenReportBatch,
  hasPendingNeteaseListenEntries,
  localDateKey,
  markNeteaseListenEntryAccepted,
  markNeteaseListenEntryFailed,
  stageNeteaseHistoricalReplay,
  recordNeteaseListenSegment,
  recoverNeteaseListenLedgerBackup,
  provisionalNeteaseListen,
  reconcileNeteaseListenReport,
  setActiveNeteaseListenAccount,
  setProvisionalNeteaseListen,
  type NeteaseListenEntry
} from '../utils/neteaseListenLedger'
import { Track, serviceName, lyricLine } from '@/types/music'
import { PitchProcessor } from '../utils/pitchProcessor'
import { getBufferedAheadSeconds } from '../utils/audioBufferHealth'
import { OwnedObjectUrls } from '../utils/ownedObjectUrls'
import { createNeteasePauseUploadScheduler } from '../../shared/neteasePauseUpload'
import { createNeteaseDailyUploadScheduler } from '../../shared/neteaseDailyUpload'
import { getMinimumNeteaseListenSeconds } from '../../shared/neteaseListenThreshold'
import { createNeteasePlaybackClock } from '../utils/neteasePlaybackClock'
import { membershipCeiling } from '../services/audioPreference'
import { audioLevel, type AudioPreference } from '../../shared/playbackInfo'
import { classifyPlaybackFailure, classifyRendererDelay, shouldRecoverPlayback, shouldRetryTrackLookup, type PlaybackRecovery } from '../../shared/playbackRecovery'

interface biquadType {
  31: number
  62: number
  125: number
  250: number
  500: number
  1000: number
  2000: number
  4000: number
  8000: number
  16000: number
}

interface userBiquadType {
  [key: string]: biquadType
}

const delay = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve('')
    }, ms)
  })

export const usePlayerStore = defineStore(
  'player',
  () => {
    const playing = ref(false)
    const playbackRecovery = ref<PlaybackRecovery>({ phase: 'idle', attempt: 0 })
    let trackLookupController: AbortController | null = null
    const playingNext = ref(false)
    const enabled = ref(false)
    const progress = ref(0)
    const _progress = ref(0)
    const repeatMode = ref('off')
    const _shuffle = ref(false)
    const volume = ref(1)
    const volumeBeforeMuted = ref(1)
    const isPersonalFM = ref(false)
    const currentTrack = ref<Track | null>(null)
    const title = ref<string | null>('VutronMusic')
    const outputDevice = ref('')
    const backRate = ref(1.0)
    const pitch = ref(1.0)
    const isLocalList = ref(false)
    const chorus = ref(0)
    // ======== newADD start======
    // 保存接口返回的原始副歌时间，最终位置统一叠加有效歌词偏移。
    const chorusStartTime = ref(0)
    // =========== newADD end ========
    const pic = ref<string>('')
    const playlistSource = ref<{
      type: string
      id: number | string
    }>({ type: 'album', id: 0 })

    const lyrics = ref<lyricLine[]>([])
    const _personalFMLoading = ref(false)
    const _personalFMTrack = ref<{
      id: number
      [key: string]: any
    }>({ id: 0 })
    const _personalFMNextTrack = ref<{
      id: number
      [key: string]: any
    }>({ id: 0 })

    let lastUpdateTime = 0
    let trackLoadRevision = 0
    let qualityController: AbortController | undefined
    const qualitySwitch = ref<'idle' | 'loading' | 'failed'>('idle')
    const cancelQualitySwitch = () => {
      qualityController?.abort()
      qualityController = undefined
      qualitySwitch.value = 'idle'
    }
    let trackLookupFailureRevision = -1
    let neteaseSessionListenedSeconds = 0
    let neteaseSessionCommittedSeconds = 0
    let neteaseSessionStartedAt = 0
    let neteaseSessionCommittedAt = 0
    let neteaseSessionId = ''
    let neteaseSessionAccountId = 'anonymous'
    let neteaseSessionSlices: Array<{
      startedAt: number
      endedAt: number
      seconds: number
    }> = []
    // Media currentTime measures song progress, NOT real listening time at
    // playback speeds other than 1x. Use monotonic wall time for the ledger.
    const neteasePlaybackClock = createNeteasePlaybackClock()
    let neteaseScrobbleQueue: Promise<void> = Promise.resolve()
    let neteaseRetryTimer: number | null = null
    const NETEASE_SCROBBLE_QUEUE_GAP_MS = 350
    const NETEASE_LOCAL_CHECKPOINT_SECONDS = 5
    const NETEASE_PAUSE_UPLOAD_DELAY_MS = 1500
    const NETEASE_RETRY_POLL_MS = 30_000
    const MPRIS_PROGRESS_UPDATE_INTERVAL_MS = 1_000
    let lastMprisProgressUpdateAt = 0

    // 同一首歌曲的远程音源只自动刷新一次。
    // 第二次仍无法播放时直接切歌，避免 CORS/坏音源导致 replaceCurrentTrack 无限递归。
    const MAX_PLAYBACK_SOURCE_RETRIES = 1
    let mediaLoadRevision = -1
    let handledFailureRevision = -1
    let playbackWanted = false
    let consecutivePlaybackFailures = 0
    let metadataListenerController: AbortController | null = null
    const clearMetadataListener = () => {
      metadataListenerController?.abort()
      metadataListenerController = null
    }
    let cancelDurationProbe: (() => void) | null = null
    const waitForMediaDuration = (audio: HTMLAudioElement): Promise<number | null> => {
      if (audio.readyState >= 1) return Promise.resolve(audio.duration)
      return new Promise((resolve) => {
        const finish = (duration: number | null) => {
          audio.removeEventListener('loadedmetadata', onMetadata)
          audio.removeEventListener('error', onError)
          window.clearTimeout(timer)
          if (cancelDurationProbe === cancel) cancelDurationProbe = null
          resolve(duration)
        }
        const onMetadata = () => finish(audio.duration)
        const onError = () => finish(null)
        const cancel = () => finish(null)
        const timer = window.setTimeout(cancel, 12_000)
        cancelDurationProbe = cancel
        audio.addEventListener('loadedmetadata', onMetadata, { once: true })
        audio.addEventListener('error', onError, { once: true })
      })
    }
    let playbackSourceRetryTrackId: string | null = null
    let playbackSourceRetryCount = 0
    const COVER_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 40_000] as const
    let coverRetryTimer: number | null = null
    let coverRetryAttempts = 0
    const clearCoverRetryTimer = () => {
      if (coverRetryTimer !== null) window.clearTimeout(coverRetryTimer)
      coverRetryTimer = null
    }

    // 媒体元素有时会保持 paused=false / playing=true，但网络流已经不再推进。
    // 通过独立 watchdog 观察真实 currentTime，避免 UI 处于“假播放”状态。
    const RENDERER_LOOP_PROBE_INTERVAL_MS = 250
    const RENDERER_LOOP_DELAY_THRESHOLD_MS = 200
    let rendererLoopTimer: number | null = null
    let rendererLoopLastTick = 0
    let rendererLoopDelayCount = 0
    let rendererLoopMaxDelayMs = 0
    let backgroundTimerDelayCount = 0
    let backgroundTimerMaxDelayMs = 0
    let rendererLoopLastMediaTime = 0
    const audioHealthLogLastAt = new Map<string, number>()

    const PLAYBACK_STALL_CHECK_INTERVAL_MS = 2_000
    const PLAYBACK_STALL_TIMEOUT_MS = 12_000
    const PLAYBACK_PROGRESS_EPSILON_SECONDS = 0.15
    const PLAYBACK_STALL_RECOVERY_RESET_SECONDS = 15
    let playbackHealthTimer: number | null = null
    let playbackHealthLastProgress = 0
    let playbackHealthLastAdvanceAt = Date.now()
    let playbackHealthLastEvent = 'init'
    let playbackHealthLastEventAt = Date.now()
    let playbackHealthStallCount = 0
    let playbackHealthRecoveryInFlight = false
    let playbackStallRecoveryTrackId: string | null = null
    let playbackStallRecoveryCount = 0
    let playbackStallRecoveryAtProgress: number | null = null
    let pitchProcessor: PitchProcessor | null = null
    let audioGraphRevision = 0
    let playbackHealthLastCheckAt = 0
    let playbackHealthMaxCheckDelayMs = 0
    let playbackWaitingCount = 0
    let playbackStalledEventCount = 0
    const recentMediaEvents: Array<{
      event: string
      time: string
      progress: number
      bufferedAhead: number
      readyState: number
      contextState: string
    }> = []

    const isTrackLoadCurrent = (revision: number, track?: Track | null) => {
      if (revision !== trackLoadRevision) return false
      if (!track || !currentTrack.value) return true
      return (
        String(currentTrack.value.id) === String(track.id) ||
        (!!track.filePath && track.filePath === currentTrack.value.filePath)
      )
    }

    const localMusicStore = useLocalMusicStore()
    const streamMusicStore = useStreamMusicStore()
    const { updateTrack, fetchLocalMusic, getALocalTrack, getLocalLyric, getLocalPic } =
      localMusicStore
    const {
      scrobble: scrobbleStream,
      fetchStreamMusic,
      getStreamLyric,
      getStreamPic,
      getAStreamTrack,
      likeAStreamTrack
    } = streamMusicStore
    const dataStore = useDataStore()
    const listeningAccountId = computed(() => dataStore.user?.userId ?? null)
    let lastPlayingMediaRevision = -1
    const isCurrentMediaPlaying = () =>
      lastPlayingMediaRevision >= 0 && lastPlayingMediaRevision === trackLoadRevision &&
      !!audioNodes.audio && !audioNodes.audio.paused && !audioNodes.audio.ended &&
      audioNodes.audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    const musicBlocklistStore = useMusicBlocklistStore()
    const { likeATrack } = dataStore
    const { t } = useI18n()

    const settingsStore = useSettingsStore()
    const stateStore = useNormalStateStore()
    const { showToast } = stateStore

    const osdLyricStore = useOsdLyricStore()

    /**
     * 播放器最终使用的歌词偏移。
     *
     * 单曲 offset 保留歌曲自身的校正值；globalLyricOffset 是用户针对全部歌曲设置的
     * 统一偏移。二者相加后供主歌词、逐字歌词、桌面歌词和托盘歌词共同使用。
     */
    const lyricOffset = computed(() => {
      const trackOffset = Number(currentTrack.value?.offset) || 0
      return Math.round((trackOffset + globalLyricOffset.value) * 10) / 10
    })

    // ======== newADD start======
    const updateChorusPosition = () => {
      chorus.value = chorusStartTime.value > 0 ? chorusStartTime.value - lyricOffset.value : 0
    }

    /**
     * 获取歌曲副歌起始时间，并保证异步结果不会覆盖已经切换的新歌曲。
     *
     * Args:
     *   track: 需要查询副歌位置的歌曲，默认使用当前歌曲。
     */
    const loadCurrentTrackChorus = async (
      track: Track | null = currentTrack.value,
      revision = trackLoadRevision
    ) => {
      if (!isTrackLoadCurrent(revision, track)) return

      chorusStartTime.value = 0
      chorus.value = 0

      if (!settingsStore.general.showChorus || !track?.matched) return

      const requestedTrackID = track.id
      try {
        const result = await songChorus(requestedTrackID)
        if (
          !isTrackLoadCurrent(revision, track) ||
          !settingsStore.general.showChorus
        ) {
          return
        }

        const startTime = Number(result?.chorus?.[0]?.startTime)
        if (!Number.isFinite(startTime) || startTime < 0) return

        chorusStartTime.value = startTime / 1000
        updateChorusPosition()
      } catch (error) {
        if (isTrackLoadCurrent(revision, track)) {
          console.warn('[Player] 获取副歌时间失败：', error)
        }
      }
    }
    // =========== newADD end ========

    const _shuffleList = ref<number[]>([])
    const _list = ref<number[]>([])
    const _playNextList = ref<number[]>([])
    const currentTrackIndex = ref(0)

    const currentIndex = ref(-1)

    let timer: any = null

    const biquadParams = reactive<biquadType>({
      31: 0,
      62: 0,
      125: 0,
      250: 0,
      500: 0,
      1000: 0,
      2000: 0,
      4000: 0,
      8000: 0,
      16000: 0
    })

    const biquadUser = ref<userBiquadType[]>([])
    const biquadParamsKeys = Object.keys(biquadParams)
    const convolverParams = reactive<{
      fileName: string
      buffer: AudioBuffer | null
      mainGain: number
      sendGain: number
    }>({
      fileName: '',
      buffer: null,
      mainGain: 1,
      sendGain: 0
    })

    const audioNodes = {
      audio: null as HTMLAudioElement | null,
      audioContext: null as AudioContext | null,
      audioSource: null as MediaElementAudioSourceNode | null,
      input: null as GainNode | null,
      soundtouch: null as null | AudioWorkletNode,
      biquads: new Map<string, BiquadFilterNode>(),
      dynamics: null as DynamicsCompressorNode | null,
      convolverSourceGain: null as GainNode | null,
      convolverOutputGain: null as GainNode | null,
      convolver: null as ConvolverNode | null,
      masterGain: null as GainNode | null
    }

    const currentTrackDuration = computed(() => {
      return ~~((currentTrack.value?.dt || currentTrack.value?.duration || 1000) / 1000)
    })

    const isLiked = computed(() => {
      return (
        !!dataStore.liked.songs.find((id) => id === currentTrack.value?.id) ||
        !!_.flatten(Object.values(streamMusicStore.streamLikedTracks)).find(
          (t) => t.id === currentTrack.value?.id
        )
      )
    })

    const list = computed({
      get: () => (_shuffle.value ? _shuffleList.value : _list.value),
      set: (list) => {
        _list.value = list
      }
    })

    const shuffle = computed({
      get: () => _shuffle.value,
      set: (value) => {
        _shuffle.value = value
        if (value) {
          shuffleTheList()
        }
      }
    })

    watch(volume, (value) => {
      if (!audioNodes.masterGain) return
      const fade = fadeDuration.value
      smoothGain(value, fade)
    })

    watch(pitch, (value) => {
      if (value !== 1) {
        pitch.value = 1
        return
      }
      nextTick(() => {
        // @ts-ignore
        if (audioNodes.soundtouch) audioNodes.soundtouch.parameters.get('pitch').value = value
      })
    }, { immediate: true })

    const seek = computed({
      get() {
        return _progress.value
      },
      set(value) {
        if (!audioNodes.audio) return
        collectCurrentNeteasePlayback()
        neteasePlaybackClock.suspend()
        audioNodes.audio.currentTime = value
        _progress.value = value
        progress.value = value
        lastUpdateTime = value
        currentIndex.value = getLyricIndex(lyrics.value, 0, 1)
        if (window.env?.isLinux) {
          window.mainApi?.send('updatePlayerState', { progress: value, seeked: true })
        }
        if (osdLyricStore.show) {
          window.mainApi?.sendMessage({
            type: 'update-osd-status',
            data: {
              line: [currentIndex.value, value],
              seek: value
            }
          })
        }
        navigator.mediaSession.setPositionState({
          duration: currentTrackDuration.value,
          playbackRate: playbackRate.value,
          position: value
        })
        clearTimeout(timer)
        updateIndex()
      }
    })

    const useBiquad = computed(() => {
      return biquadParamsKeys.some((key) => biquadParams[Number(key) as keyof biquadType] !== 0)
    })

    const useConvolver = computed(() => {
      return convolverParams.fileName !== ''
    })

    const usePitch = computed(() => {
      return pitch.value !== 1.0
    })

    const enableDRP = computed(() => settingsStore.misc.enableDiscordRichPresence)

    watch(enableDRP, (value) => {
      if (value) {
        playing.value
          ? playDiscordPresence(currentTrack.value!, audioNodes.audio?.currentTime || 0)
          : pauseDiscordPresence(currentTrack.value!)
      } else {
        pauseDiscordPresence(currentTrack.value!)
      }
    })

    const enableFM = computed(() => settingsStore.misc.lastfm.enable)

    watch(
      () => [useBiquad.value, useConvolver.value, usePitch.value],
      () => {
        void configureAudioGraph()
      }
    )

    const fadeDuration = computed(() => {
      const d = settingsStore.general.fadeDuration
      return Math.max(0.1, Math.min(1, Number(d) || 0.2))
    })

    const source = computed(() => {
      if (!currentTrack.value) return ''
      const sourceMap = {
        localTrack: '本地音乐',
        navidrome: 'navidrome',
        emby: 'emby',
        netease: '网易云音乐',
        qq: 'QQ音乐',
        kugou: '酷狗音乐',
        kuwo: '酷我音乐',
        bodian: '波点音乐',
        bilibili: '哔哩哔哩',
        pyncmd: '第三方网易云音乐',
        migu: '咪咕音乐',
        cache: '缓存'
      }
      const sources = currentTrack.value.source?.split('-')
      if (!sources) return sourceMap.netease
      let source = ''
      if (sources.length === 1) {
        source = sourceMap[sources[0]]
      } else {
        source = `${sourceMap[sources[0]]}-${sourceMap[sources[1]]}`
      }
      return `${currentTrack.value.name}, 音源：${source ?? currentTrack.value.source}`
    })

    const playbackRate = computed({
      get: () => backRate.value,
      set: (value) => {
        // Account for real listening up to the speed-change boundary using
        // the OLD rate, then rebase so no interval spans two playback rates.
        collectCurrentNeteasePlayback()
        neteasePlaybackClock.suspend()
        backRate.value = value
        if (audioNodes.audio) {
          audioNodes.audio.playbackRate = value
          resumeNeteasePlaybackClock()
        }
      }
    })

    watch(playbackRate, (value) => {
      window.mainApi?.send('updatePlayerState', {
        rate: value,
        progress: audioNodes.audio?.currentTime ?? 0
      })
      navigator.mediaSession.setPositionState({
        duration: currentTrackDuration.value,
        playbackRate: value,
        position: seek.value > currentTrackDuration.value ? 0 : seek.value
      })
      clearTimeout(timer)
      updateIndex()
    })

    const shouldGetLrcIndex = computed(() => {
      return (
        stateStore.showLyrics ||
        osdLyricStore.show ||
        (window.env?.isMac && settingsStore.tray.showLyric) ||
        (window.env?.isLinux && settingsStore.tray.enableExtension)
      )
    })

    const noLyric = computed(() => lyrics.value.length === 0)

    // 对于网易云官方的歌曲链接，其有效时间只有 25 分钟，过期后需要重新获取链接
    const isValidUrl = (url: string) => {
      if (!currentTrack.value || !audioNodes.audio) return false
      if (currentTrack.value.source === 'netease') {
        const expiration = extractExpirationFromUrl(url)
        if (!expiration) return true
        const now = new Date()
        const endTime = (now.getTime() +
          (currentTrack.value.dt || currentTrack.value.duration || 0)) as number
        const validTime = new Date(endTime)
        if (validTime >= expiration) return false
        return true
      }
      return true
    }

    const getLyricIndex = (
      lst: { start: number; end: number }[],
      start = 0,
      rate: 1 | 1000 = 1
    ) => {
      if (!lst.length || !audioNodes.audio) return -1
      start = Math.max(start, 0)
      for (let i = start; i < lst.length; i++) {
        if (
          lst[i]?.start &&
          lst[i]?.start / rate > audioNodes.audio.currentTime + lyricOffset.value
        ) {
          return i - 1
        }
      }

      const end = lst.at(-1)!.end
      if (audioNodes.audio.currentTime + lyricOffset.value > end / rate) {
        return lst.length
      } else {
        return lst.length - 1
      }
    }

    watch(shouldGetLrcIndex, (value) => {
      if (value) {
        updateIndex()
      } else {
        clearTimeout(timer)
      }
    })

    watch(
      () => convolverParams.buffer,
      async (value) => {
        if (!audioNodes.audioContext) return
        await nextTick()
        if (value instanceof AudioBuffer) {
          if (audioNodes.convolver) audioNodes.convolver.buffer = value
          audioNodes.convolverSourceGain?.gain.setValueAtTime(
            convolverParams.mainGain,
            audioNodes.audioContext.currentTime
          )
          audioNodes.convolverOutputGain?.gain.setValueAtTime(
            convolverParams.sendGain,
            audioNodes.audioContext.currentTime
          )
        } else {
          if (audioNodes.convolver) audioNodes.convolver.buffer = null
          audioNodes.convolverSourceGain?.gain.setValueAtTime(
            convolverParams.mainGain,
            audioNodes.audioContext.currentTime
          )
          audioNodes.convolverOutputGain?.gain.setValueAtTime(
            convolverParams.sendGain,
            audioNodes.audioContext.currentTime
          )
        }
      }
    )

    watch(outputDevice, (value) => {
      setDevice(value)
    })

    watch(
      () => convolverParams.mainGain,
      (value) => {
        if (convolverParams.buffer && audioNodes.convolverSourceGain) {
          audioNodes.convolverSourceGain.gain.setValueAtTime(
            value,
            audioNodes.audioContext?.currentTime || 0
          )
        }
      }
    )

    watch(
      () => !audioNodes.audio?.paused,
      (value) => {
        playing.value = value
      }
    )

    watch(
      () => convolverParams.sendGain,
      (value) => {
        if (convolverParams.buffer && audioNodes.convolverOutputGain) {
          audioNodes.convolverOutputGain.gain.setValueAtTime(
            value,
            audioNodes.audioContext?.currentTime || 0
          )
        }
      }
    )

    const _refreshLineIdx = () => {
      if (!lyrics.value.length || !shouldGetLrcIndex.value) return
      currentIndex.value = getLyricIndex(lyrics.value, 0, 1)
      const nextLine = lyrics.value[currentIndex.value + 1]

      if (nextLine) {
        const driftTime =
          nextLine.start - ((audioNodes.audio?.currentTime || 0) + lyricOffset.value)
        if (playing.value) {
          timer = setTimeout(
            () => {
              clearTimeout(timer)
              if (!playing.value) return
              _refreshLineIdx()
            },
            (driftTime * 1000) / playbackRate.value
          )
        }
      }
    }
    const updateIndex = () => {
      if (!lyrics.value.length || !shouldGetLrcIndex.value) return
      currentIndex.value = getLyricIndex(lyrics.value, 0, 1)
      if (!shouldGetLrcIndex.value) return
      if (!playing.value) return
      _refreshLineIdx()
    }

    const currentLyric = computed(() => {
      const line = lyrics.value[currentIndex.value]
      if (!line) return { content: currentTrack.value?.name || '听你想听的音乐', time: 0, start: 0 }
      const nextLine = lyrics.value[currentIndex.value + 1]
      const diff = (nextLine ? nextLine.start : currentTrackDuration.value) - line?.start
      return { content: line?.lyric?.text || '', time: diff, start: line?.start || 0 }
    })

    watch(currentLyric, (value) => {
      if (
        window.env?.isLinux &&
        settingsStore.tray.enableExtension &&
        stateStore.extensionCheckResult
      ) {
        window.mainApi?.send('updateLyricInfo', { currentLyric: toRaw(value) })
      }
    })

    watch(
      () => settingsStore.general.showChorus,
      () => {
        void loadCurrentTrackChorus()
      }
    )

    watch(
      () => window.env?.isLinux && settingsStore.tray.enableExtension,
      (value) => {
        if (!stateStore.extensionCheckResult) return
        if (value) {
          window.mainApi?.send('updateLyricInfo', { currentLyric: toRaw(currentLyric.value) })
        } else {
          window.mainApi?.send('updateLyricInfo', { currentLyric: { content: '', time: 10 } })
        }
      }
    )

    watch(playing, (value) => {
      window.mainApi?.send('updatePlayerState', {
        playing: value,
        progress: audioNodes.audio?.currentTime || 0
      })
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = value ? 'playing' : 'paused'
        navigator.mediaSession.setPositionState({
          duration: currentTrackDuration.value,
          playbackRate: playbackRate.value,
          position: seek.value > currentTrackDuration.value ? 0 : seek.value
        })
      }
      if (osdLyricStore.show) {
        window.mainApi?.sendMessage({ type: 'update-osd-status', data: { playing: value } })
      }
      progress.value = audioNodes.audio?.currentTime || 0
      _progress.value = audioNodes.audio?.currentTime || 0
      if (value) {
        updateIndex()
      } else {
        if (currentTrack.value) commitNeteaseSessionProgress(currentTrack.value)
        flushNeteaseListenLedger(true)
        clearTimeout(timer)
        timer = null
      }
    })

    watch(
      () => playing.value && settingsStore.general.preventSuspension,
      (value) => {
        window.mainApi?.send('update-powersave', value)
      }
    )

    // ======== newADD start======
    /**
     * 同步当前歌曲的喜欢状态。
     *
     * 详细说明：
     * 1. updatePlayerState 用于同步托盘菜单等原有界面；
     * 2. update-osd-status 用于同步紧凑桌面歌词中的爱心按钮；
     * 3. 当前歌曲切换、收藏或取消收藏后，只要 isLiked 重新计算，
     *    桌面歌词窗口就会自动收到最新状态。
     *
     * Args:
     *   value: 当前歌曲是否已经加入喜欢。
     *
     * Returns:
     *   无返回值。
     *
     * Raises:
     *   mainApi 不存在时使用可选链静默跳过。
     */
    watch(isLiked, (value) => {
      window.mainApi?.send('updatePlayerState', { like: value })

      if (osdLyricStore.show) {
        window.mainApi?.sendMessage({
          type: 'update-osd-status',
          data: {
            isLiked: value
          }
        })
      }
    })
    // =========== newADD end ========

    watch(repeatMode, (value) => {
      window.mainApi?.send('updatePlayerState', { repeatMode: value })
    })

    watch(isPersonalFM, (value) => {
      window.mainApi?.send('updatePlayerState', { isPersonalFM: value })
    })

    watch(shuffle, (value) => {
      window.mainApi?.send('updatePlayerState', { shuffle: value })
    })

    watchEffect(() => {
      for (const biquad of biquadParamsKeys) {
        const value = biquadParams[biquad]
        const biquadNode = audioNodes.biquads.get(`hz${biquad}`)
        if (biquadNode) biquadNode.gain.value = value
      }
    })

    watch(lyricOffset, (value) => {
      clearTimeout(timer)
      updateIndex()
      updateChorusPosition()
      if (window.env?.isLinux && currentTrack.value) {
        void updateMediaSessionMetaData(currentTrack.value)
      }
      if (osdLyricStore.show) {
        window.mainApi?.sendMessage({
          type: 'update-osd-status',
          data: { lyricOffset: [value, audioNodes.audio?.currentTime || 0] }
        })
      }
    })

    watch(
      () => [osdLyricStore.mode, osdLyricStore.translationMode],
      () => {
        if (osdLyricStore.show) {
          window.mainApi?.sendMessage({
            type: 'update-osd-status',
            data: { seek: audioNodes.audio?.currentTime || 0 }
          })
        }
      }
    )

    const updateLocalID2OnlineID = (localID: number, onlineID: number) => {
      _list.value = _list.value.map((id) => (id === localID ? onlineID : id))
      if (_shuffle.value) {
        _shuffleList.value = _shuffleList.value.map((id) => (id === localID ? onlineID : id))
        _playNextList.value = _playNextList.value.map((id) => (id === localID ? onlineID : id))
      }
    }

    const cacheOnlineTrack = (track: Track) => {
      if (!track.url || !settingsStore.autoCacheTrack.enable) return
      window.mainApi?.send('cacheATrack', {
        id: track.id,
        url: track.url,
        source: track.source,
        audioQuality: track.audioQuality ? { ...track.audioQuality } : undefined
      })
    }

    const searchMatchForLocal = async (track: Track, revision = trackLoadRevision) => {
      if (!isTrackLoadCurrent(revision, track)) return

      if (track.type === 'local' && !track.matched) {
        const params = {
          title: track.name,
          album: '',
          artist: track.artists[0].name,
          duration: (track.dt || track.duration) / 1000,
          md5: track.md5,
          localID: track.id
        }

        try {
          const result = await searchMatch(params)
          if (!isTrackLoadCurrent(revision, track)) return

          if (result?.result?.songs?.length > 0) {
            const newTrack = result.result.songs[0]
            updateLocalID2OnlineID(track.id, newTrack.id)
            updateTrack(track.filePath, newTrack)
            const matchedTrack = getALocalTrack({ filePath: track.filePath })
            if (matchedTrack) track = matchedTrack
          }
        } catch (error) {
          if (!isTrackLoadCurrent(revision, track)) return
          showToast(error instanceof Error ? error.message : String(error))
        }
      }

      if (!isTrackLoadCurrent(revision, track)) return

      window.mainApi?.send('write-cover', {
        filePath: track.filePath,
        picUrl: track.matched ? track.album?.picUrl || track.al?.picUrl : null,
        currentPlayingPath: track.filePath
      })
      if (track.type === 'online' && !track.cache && settingsStore.autoCacheTrack.enable) {
        cacheOnlineTrack(track)
      }

      await getCurrentTrackInfo(track, revision)
      if (!isTrackLoadCurrent(revision, track)) return

      if (track.type === 'online' && currentTrack.value) track = currentTrack.value
      await updateMediaSessionMetaData(track, revision)
      if (!isTrackLoadCurrent(revision, track)) return

      if (osdLyricStore.show) {
        window.mainApi?.sendMessage({
          type: 'update-osd-status',
          data: { title: `${(track.artists || track.ar)[0]?.name} - ${track.name}` }
        })
      }
    }

    const setConvolver = (data: {
      name: string
      source: string
      mainGain: number
      sendGain: number
    }) => {
      convolverParams.fileName = data.source
      convolverParams.mainGain = data.mainGain
      convolverParams.sendGain = data.sendGain

      if (!data.source) {
        convolverParams.buffer = null
        return
      }

      const path = new URL(`../assets/medias/${data.source}`, import.meta.url).href
      try {
        fetch(path)
          .then((res) => res.arrayBuffer())
          .then((arrayBuffer) => audioNodes.audioContext?.decodeAudioData(arrayBuffer))
          .then((buffer) => {
            if (buffer) convolverParams.buffer = buffer
          })
          .catch((err) => {
            console.log(err)
          })
      } catch {
        console.log('set convolver failed!')
      }
    }

    const getCurrentTrackInfo = async (track: Track, revision = trackLoadRevision) => {
      if (!track || !isTrackLoadCurrent(revision, track)) return
      void loadCurrentTrackChorus(track, revision)
      await getLyric(track, revision)
      if (!isTrackLoadCurrent(revision, track)) return
      currentIndex.value = getLyricIndex(lyrics.value, 0, 1)
    }

    const getLyric = async (track: Track, revision = trackLoadRevision) => {
      let data: lyricLine[] = []
      switch (track.type!) {
        case 'stream':
          data = await getStreamLyric(track)
          break
        case 'online':
          data = await getApiLyric(track.id)
          break
        case 'local':
          data = await _getLocalLyric(track)
          break
        default:
          break
      }

      if (!isTrackLoadCurrent(revision, track)) return

      data = (Array.isArray(data) ? data : []).filter(
        (l) => !/^作(词|曲)\s*(:|：)\s*无$/.exec(l.lyric.text)
      )
      if (data.length) {
        const trackDuration = ~~((track.dt || track.duration || 1000) / 1000)
        data.at(-1)!.end =
          data.at(-1)!.end || Math.min(trackDuration, data.at(-1)!.start + 10)
      }
      const includeAM =
        data.length <= 10 && data.map((l) => l.lyric.text).includes('纯音乐，请欣赏')
      if (includeAM) {
        const reg = /^作(词|曲)\s*(:|：)\s*/
        const artists = track.artists ?? track.ar
        const author = artists[0]?.name
        data = data.filter((l) => {
          const regExpArr = l.lyric.text.match(reg)
          return !regExpArr || l.lyric.text.replace(regExpArr[0], '') !== author
        })
      }

      if (!isTrackLoadCurrent(revision, track)) return
      lyrics.value = data.length === 1 && includeAM ? [] : data
    }

    const _getLocalLyric = async (track: Track) => {
      let data: lyricLine[] = []
      const trackInfoOrder = settingsStore.localMusic.trackInfoOrder
      for (const order of trackInfoOrder) {
        switch (order) {
          case 'online':
            if (track.matched) data = await getApiLyric(track.id)
            break
          default:
            data = await getLocalLyric(track.id)
            break
        }
        if (data.length) return data
      }
      return data
    }

    /**
     * 替换播放列表，前两个参数的目的是为了实现网易云听歌记录的功能，同时为了实现优先本地歌曲时的提示功能
     * @param playlistSourceType 播放列表类型
     * @param playlistSourceID 播放列表ID
     * @param trackIDS 播放列表歌曲ID
     * @param autoPlayTrackID 自动播放歌曲的index
     */
    const replacePlaylist = async (
      playlistSourceType: string,
      playlistSourceID: number | string,
      trackIDS: number[],
      autoPlayTrackID = 0
    ) => {
      if (playlistSourceType.includes('local') && settingsStore.localMusic.scanning) {
        showToast(t('toast.scanning'))
        return
      }

      heartModeWaitingAtEnd = null
      consecutivePlaybackFailures = 0
      isPersonalFM.value = false
      _list.value = trackIDS
      isLocalList.value = playlistSourceType.includes('local')

      playlistSource.value = {
        type: playlistSourceType,
        id: playlistSourceID
      }

      if (_shuffle.value) {
        shuffleTheList(autoPlayTrackID)
        currentTrackIndex.value = 0
        replaceCurrentTrack(list.value[currentTrackIndex.value], true)
      } else {
        currentTrackIndex.value = autoPlayTrackID
        replaceCurrentTrack(list.value[autoPlayTrackID], true)
      }
      if (!enabled.value) enabled.value = true
    }

    const replaceCurrentTrack = async (
      trackID: number | string,
      autoPlay = true,
      resumePositionOverride: number | null = null,
      rejectedSource = ''
    ) => {
      const revision = ++trackLoadRevision
      cancelQualitySwitch()
      trackLookupController?.abort()
      const lookupController = new AbortController()
      trackLookupController = lookupController
      clearMetadataListener()
      cancelDurationProbe?.()
      playbackWanted = autoPlay
      playbackHealthRecoveryInFlight = false
      trackLookupFailureRevision = -1
      clearCoverRetryTimer()
      coverRetryAttempts = 0

      const retryTrackId = String(trackID)
      if (playbackSourceRetryTrackId !== retryTrackId) {
        playbackSourceRetryTrackId = retryTrackId
        playbackSourceRetryCount = 0
      }
      if (playbackStallRecoveryTrackId !== retryTrackId) {
        playbackStallRecoveryTrackId = retryTrackId
        playbackStallRecoveryCount = 0
        playbackStallRecoveryAtProgress = null
      }

      cancelSleepTimerForTrackChange(trackID)
      playbackRecovery.value = { phase: playbackSourceRetryCount > 0 ? 'retrying' : 'loading', attempt: playbackSourceRetryCount }
      if (currentTrack.value?.name) {
        if (autoPlay) scrobbleFM(currentTrack.value, seek.value)
        // A user can switch tracks without auto-play. The old paused session
        // still has a durable pending outbox and must not wait for another song.
        if (autoPlay || String(currentTrack.value.id) !== String(trackID)) {
          void scrobbleNetease(currentTrack.value, seek.value)
        }
      }

      let track: Track | undefined
      try {
        track = await getLocalMusic(trackID as number, rejectedSource, lookupController.signal)
      } catch (error) {
        if (revision !== trackLoadRevision) return false
        if (lookupController.signal.aborted) return false
        playbackRecovery.value = { phase: 'failed', failure: classifyPlaybackFailure(error), attempt: playbackSourceRetryCount }
        trackLookupFailureRevision = revision
        if (autoPlay && playbackWanted && isHeartModeWaitingForOpeningCandidates()) {
          heartModeWaitingAtEnd = revision
        }
        console.error(`[Player] 获取歌曲信息失败: ${trackID}`, error)
        showToast(t('toast.trackInfoFailed'))
        return false
      }
      if (revision !== trackLoadRevision) return false

      if (!track) {
        playbackRecovery.value = { phase: 'failed', failure: 'missing', attempt: playbackSourceRetryCount }
        showToast(t('toast.trackMissingNext'))
        if (autoPlay && playbackWanted) advanceAfterPlaybackFailure()
        return false
      }

      // 不论来自心动模式、普通歌单、私人 FM 或手动点播，都在加载音源前拦截。
      // 此处已有完整艺人元数据，因此还能兜底识别合唱以及候选阶段缺失的元数据。
      if (musicBlocklistStore.isTrackBlocked(track)) {
        if (autoPlay && playbackWanted) advanceAfterPlaybackFailure()
        return false
      }

      const resumePosition = Number.isFinite(resumePositionOverride)
        ? Math.max(0, Number(resumePositionOverride))
        : !autoPlay &&
            currentTrack.value?.id !== undefined &&
            String(currentTrack.value.id) === String(trackID)
          ? seek.value
          : 0

      neteasePlaybackClock.suspend()
      currentTrack.value = track
      neteaseSessionListenedSeconds = 0
      neteaseSessionCommittedSeconds = 0
      neteaseSessionStartedAt = 0
      neteaseSessionCommittedAt = 0
      neteaseSessionId = createNeteaseSessionId()
      neteaseSessionAccountId = currentNeteaseAccountId()
      neteaseSessionSlices = []
      setProvisionalNeteaseListen()
      lyrics.value = []
      currentIndex.value = -1
      chorusStartTime.value = 0
      chorus.value = 0
      if (pic.value.startsWith('blob:')) URL.revokeObjectURL(pic.value)
      pic.value = ''
      seek.value = resumePosition

      if (track.type === 'online') {
        const coverUrl = getUsableTrackCoverUrl(track)
        if (coverUrl) pic.value = buildNeteaseImageUrl(coverUrl, 512)
        else scheduleCoverRetry(revision)
      }

      void searchMatchForLocal(track, revision)

      const source = await getTrackSource(track, revision)
      if (revision !== trackLoadRevision) return false

      if (!source) {
        playbackRecovery.value = { phase: 'failed', failure: 'unavailable', attempt: playbackSourceRetryCount }
        showToast(track.reason || t('toast.audioSourceUnavailable', { name: track.name }))
        const shouldAdvance = autoPlay && playbackWanted
        audioNodes.audio?.pause()
        audioNodes.audio?.removeAttribute('src')
        audioNodes.audio?.load()
        playing.value = false
        if (shouldAdvance) advanceAfterPlaybackFailure()
        return false
      }

      const replaced = await playAudioSource(source, autoPlay, revision, resumePosition)
      if (revision !== trackLoadRevision) return false

      if (replaced) playbackRecovery.value = { phase: 'ready', attempt: playbackSourceRetryCount }

      if (autoPlay && currentTrack.value?.type === 'stream') {
        scrobbleStream(track)
      }
      return replaced
    }

    const resolveNeteaseScrobbleSourceID = (track: Track): number | string => {
      const sourceType = String(playlistSource.value.type || '').toLowerCase()
      const usePlaylistSource =
        playlistSource.value.id !== 0 &&
        !sourceType.includes('local') &&
        sourceType !== 'personalfm'

      if (usePlaylistSource) return playlistSource.value.id
      return track.al?.id || track.album?.id || 0
    }

    const currentNeteaseAccountId = (): string =>
      String(dataStore.user?.userId || 'anonymous')

    const createNeteaseSessionId = (): string => {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID()
      }
      return `${Date.now()}-${Math.random().toString(36).slice(2)}`
    }

    const buildNeteaseScrobbleParams = (track: Track): ScrobbleParams | null => {
      const id = Number(track.id)
      const trackDuration = Math.floor((track.dt || track.duration || 0) / 1000)
      if (!Number.isFinite(id) || id <= 0 || trackDuration <= 0) return null
      const artists = track.artists ?? track.ar ?? []
      return {
        id,
        sourceid: resolveNeteaseScrobbleSourceID(track),
        total: trackDuration,
        name: track.name,
        artist: artists.map((artist) => artist.name).filter(Boolean).join('/'),
        source: playlistSource.value.type,
        allowShort: true,
        allowRepeat: true
      }
    }

    const commitNeteaseSessionProgress = (
      track: Track,
      { allowPreviousAccount = false }: {
        allowPreviousAccount?: boolean
      } = {}
    ): number => {
      collectCurrentNeteasePlayback()
      if (!shouldTrackNeteaseListenTime(track)) return 0
      if (
        neteaseSessionAccountId === 'anonymous' ||
        (!allowPreviousAccount && neteaseSessionAccountId !== currentNeteaseAccountId())
      ) {
        return 0
      }
      const trackDuration = Math.max(
        1,
        Math.floor((track.dt || track.duration || 0) / 1000)
      )
      const minimumSeconds = getMinimumNeteaseListenSeconds(trackDuration)
      const listenedSeconds = Math.max(0, neteaseSessionListenedSeconds)
      // No manual refresh, natural-end or track-switch path may bypass the
      // VutronMusic threshold. Short tracks qualify after their full length.
      if (listenedSeconds < minimumSeconds) return 0

      const delta = Math.max(0, listenedSeconds - neteaseSessionCommittedSeconds)
      const params = buildNeteaseScrobbleParams(track)
      if (delta <= 0 || !params) return 0

      const endedAt = Date.now()
      const sessionId = neteaseSessionId || createNeteaseSessionId()
      const slices = neteaseSessionSlices.length
        ? neteaseSessionSlices
        : [
            {
              startedAt: neteaseSessionCommittedAt || neteaseSessionStartedAt || endedAt,
              endedAt,
              seconds: delta
            }
          ]
      for (const slice of slices) {
        recordNeteaseListenSegment({
          accountId: neteaseSessionAccountId,
          sessionId,
          startedAt: slice.startedAt,
          endedAt: slice.endedAt,
          seconds: slice.seconds,
          params
        })
      }
      neteaseSessionCommittedSeconds = listenedSeconds
      neteaseSessionCommittedAt = endedAt
      neteaseSessionSlices = []
      setProvisionalNeteaseListen()
      return delta
    }

    const submitNeteaseListenEntries = async (
      entries: NeteaseListenEntry[]
    ): Promise<number> => {
      // Capture an explicitly dated daily baseline before uploading a new batch.
      // A monthly aggregate cannot attribute growth to individual playback days.
      const now = new Date()
      const monthKey = localDateKey(now.getTime()).slice(0, 7)
      const periodKey = `month:${monthKey}`
      const accountId = entries[0]?.accountId
      if (
        accountId &&
        entries.some((entry) => entry.accountId === accountId && entry.dateKey.startsWith(monthKey)) &&
        (!hasNeteaseListenReportBaseline(accountId, periodKey) ||
          entries.some((entry) => !hasNeteaseDailyReportWindow(accountId, entry.dateKey)))
      ) {
        try {
          const report = await listenRealtimeReport('month')
          const remoteSeconds = isRealtimeListenReportForMonth(report, monthKey)
            ? extractRealtimeListenSeconds(report)
            : undefined
          if (remoteSeconds !== undefined) {
            const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
            reconcileNeteaseListenReport({
              accountId,
              periodKey,
              rangeStart: monthStart,
              rangeEnd: now.getTime(),
              remoteSeconds
            })
            for (const { dateKey, seconds } of extractDailyListenSeconds(report, true)) {
              if (!entries.some((entry) => entry.dateKey === dateKey)) continue
              const [year, month, day] = dateKey.split('-').map(Number)
              reconcileNeteaseListenReport({
                accountId,
                periodKey: `today:${dateKey}`,
                rangeStart: new Date(year, month - 1, day).getTime(),
                rangeEnd: new Date(year, month - 1, day + 1).getTime() - 1,
                remoteSeconds: seconds,
                requestedAt: now.getTime()
              })
            }
          }
        } catch (error) {
          console.warn('[Player] 读取网易云本月时长基准失败：', error)
        }
      }
      prepareNeteaseListenReportBatch(entries.map((entry) => entry.id))
      let submittedCount = 0
      for (const entry of entries) {
        try {
          const result = await scrobble({
            ...entry.params,
            segmentId: entry.params.segmentId || entry.id,
            playedAt: entry.startedAt,
            endedAt: entry.endedAt,
            time: entry.seconds,
            allowShort: true,
            allowRepeat: true,
            requireDurationAware: true
          })
          const success =
            result?.durationAware === true &&
            !result?.skipped &&
            (result.code === undefined || Number(result.code) === 200)
          if (!success) {
            markNeteaseListenEntryFailed(
              entry.id,
              result?.msg || result?.message || '网易云未确认接收播放片段'
            )
            continue
          }

          markNeteaseListenEntryAccepted(entry.id, {
            transport: 'ncbl-plv-pld',
            acknowledgedAt: Date.now(),
            plvReceived: true,
            pldReceived: true,
            deduplicated: result?.deduplicatedSegment === true
          })
          submittedCount += 1
          window.dispatchEvent(
            new CustomEvent('vutronmusic-netease-scrobble', {
              detail: {
                trackId: entry.params.id,
                time: entry.seconds,
                segmentId: entry.id
              }
            })
          )
        } catch (error) {
          markNeteaseListenEntryFailed(entry.id, error)
          console.warn('[Player] 网易云听歌片段提交失败：', error)
        }
        await delay(NETEASE_SCROBBLE_QUEUE_GAP_MS)
      }
      return submittedCount
    }

    const queueNeteaseListenSubmission = (options: {
      sessionId?: string
      excludeSessionId?: string
      entryIds?: string[]
      force?: boolean
      accountId?: string
    }): Promise<number> => {
      const entries = claimPendingNeteaseListenEntries({
        accountId: options.accountId || currentNeteaseAccountId(),
        sessionId: options.sessionId,
        excludeSessionId: options.excludeSessionId,
        entryIds: options.entryIds,
        force: options.force
      })
      if (!entries.length) return Promise.resolve(0)

      const queued = neteaseScrobbleQueue.then(
        () => submitNeteaseListenEntries(entries),
        () => submitNeteaseListenEntries(entries)
      )
      neteaseScrobbleQueue = queued.then(
        () => undefined,
        () => undefined
      )
      return queued
    }

    /**
     * Send a valid paused listening session shortly after playback actually
     * stops. Fast pause/resume gestures cancel the timer; a pending ledger
     * entry remains durable regardless of whether this timer fires.
     */
    const neteasePauseUpload = createNeteasePauseUploadScheduler({
      delayMs: NETEASE_PAUSE_UPLOAD_DELAY_MS,
      isStillPaused: ({ sessionId, accountId, trackId }) =>
        neteaseSessionId === sessionId &&
        neteaseSessionAccountId === accountId &&
        currentNeteaseAccountId() === accountId &&
        String(currentTrack.value?.id) === trackId &&
        audioNodes.audio?.paused === true &&
        audioNodes.audio?.ended !== true &&
        playing.value === false,
      submit: ({ sessionId, accountId }) => {
        void queueNeteaseListenSubmission({ sessionId, accountId }).catch((error) => {
          console.warn('[Player] 暂停后提交网易云听歌片段失败：', error)
        })
      }
    })

    /**
     * A one-time manual recovery for previously accepted-but-unverified days.
     * The UI must show an explicit duplicate-count warning and confirmation.
     * This routine never runs on startup, refresh, or a normal track change.
     */
    const replayHistoricalNeteaseListens = async (): Promise<number> => {
      const accountId = currentNeteaseAccountId()
      if (accountId === 'anonymous') return 0
      const entryIds = stageNeteaseHistoricalReplay(accountId)
      if (!entryIds.length) return 0
      return queueNeteaseListenSubmission({ accountId, entryIds })
    }

    const scrobbleNetease = async (
      track: Track,
      _time: number,
      _completed = false,
      checkpoint = false
    ): Promise<boolean> => {
      if (track.type === 'stream' || (track.type === 'local' && !track.matched)) return false
      const committed = commitNeteaseSessionProgress(track)
      const submitted = await queueNeteaseListenSubmission({
        sessionId: neteaseSessionId,
        force: checkpoint,
        accountId: neteaseSessionAccountId
      })
      return committed > 0 || submitted > 0
    }

    const retryNeteaseScrobbleOutbox = async (): Promise<number> => {
      // 当前歌曲的 pending 条目是正在增长的草稿，应等到自然结束或切歌时再一次提交。
      // 定时器只重试以前歌曲遗留的失败条目，避免重新产生每分钟一个回执。
      return queueNeteaseListenSubmission({
        // Only the actively playing song is a growing draft. A paused
        // current-session outbox is eligible for ordinary backoff retries.
        excludeSessionId:
          audioNodes.audio && !audioNodes.audio.paused && !audioNodes.audio.ended
            ? neteaseSessionId || undefined
            : undefined,
        force: false
      })
    }

    const syncCurrentNeteaseListenCheckpoint = async (): Promise<boolean> => {
      const submittedCurrent = currentTrack.value
        ? await scrobbleNetease(
            currentTrack.value,
            audioNodes.audio?.currentTime || seek.value,
            false,
            true
          )
        : false
      const retriedCount = await retryNeteaseScrobbleOutbox()
      return submittedCurrent || retriedCount > 0
    }

    const neteaseDailyUpload = createNeteaseDailyUploadScheduler({
      submit: () => {
        if (disposed || currentNeteaseAccountId() === 'anonymous') return
        // Keep the normal listening threshold and original playback dates.
        // Force only pending uploads, never accepted-but-unverified receipts.
        if (currentTrack.value) commitNeteaseSessionProgress(currentTrack.value)
        void queueNeteaseListenSubmission({ force: true }).catch((error) => {
          console.warn('[Player] 23:59 提交网易云听歌片段失败：', error)
        })
      }
    })

    const scrobbleFM = (track: Track, time: number, completed = false) => {
      if (!enableFM.value) return
      const trackDuration = ~~(track.dt / 1000)
      time = completed ? trackDuration : ~~time
      if (time >= trackDuration / 2 || time >= 240) {
        const timestamp = ~~(new Date().getTime() / 1000) - time
        const info = {
          artist: (track.artists || track.ar)[0]?.name || '未知歌手',
          track: track.name,
          timestamp,
          album: track.album?.name || (track.al?.name as string) || '未知专辑',
          tracnNumber: track.no || 1,
          duration: trackDuration
        }
        window.mainApi?.send('track-scrobble', info)
      }
    }

    const updateNowPlaying = () => {
      if (!enableFM.value) return
      const track = currentTrack.value!
      const info = {
        artist: (track.artists || track.ar)[0]?.name || '未知歌手',
        track: track!.name,
        album: track.album?.name || (track.al?.name as string) || '未知专辑',
        duration: ~~((track.dt || track.duration) / 1000)
      }
      window.mainApi?.send('update-now-playing', info)
    }

    const playAudioSource = async (
      source: string,
      autoPlay = true,
      revision = trackLoadRevision,
      startAt = 0
    ) => {
      if (revision !== trackLoadRevision) return false

      // 切歌时先淡出。淡出期间如果又切歌，旧请求不得再覆盖媒体源。
      const fade = fadeDuration.value
      await smoothGain(0, fade)
      if (revision !== trackLoadRevision) return false

      clearMetadataListener()
      mediaLoadRevision = revision
      audioNodes.audio!.removeAttribute('src')
      audioNodes.audio!.load()
      audioNodes.audio!.src = source
      audioNodes.audio!.load()

      const track = currentTrack.value
      if (track && (track.type === 'online' || track.cache)) {
        // Search-result metadata does not prove that a provider's final URL
        // points to that recording. Check the actual media before fading in.
        const mediaDuration = await waitForMediaDuration(audioNodes.audio!)
        if (revision !== trackLoadRevision) return false
        if (mediaDuration === null) {
          if (autoPlay && playbackWanted) {
            void handlePlaybackSourceFailure(new Error('media metadata unavailable'), revision, 'metadata-unavailable')
          } else {
            audioNodes.audio!.removeAttribute('src')
            audioNodes.audio!.load()
          }
          return false
        }
        const expectedDuration = Number(track.dt || track.duration) / 1000
        if (
          Number.isFinite(expectedDuration) && expectedDuration > 0 &&
          Number.isFinite(mediaDuration) && mediaDuration > 0 &&
          Math.abs(mediaDuration - expectedDuration) > 5
        ) {
          const rejectedSource = String(track.source || (track.cache ? 'cache' : 'netease'))
          recordPlaybackMediaEvent(
            `identity-rejected:duration:${expectedDuration.toFixed(2)}:${mediaDuration.toFixed(2)}:${rejectedSource}`
          )
          playbackRecovery.value = { phase: 'failed', failure: 'identity', attempt: playbackSourceRetryCount }
          handledFailureRevision = revision
          audioNodes.audio!.pause()
          audioNodes.audio!.removeAttribute('src')
          audioNodes.audio!.load()
          if (playbackSourceRetryCount < MAX_PLAYBACK_SOURCE_RETRIES) {
            playbackSourceRetryCount += 1
            showToast(t('toast.audioSourceRetrying', { name: track.name }))
            await replaceCurrentTrack(track.id, autoPlay, startAt, rejectedSource)
          } else {
            showToast(t('toast.audioPlaybackFailedNext', { name: track.name }))
            if (autoPlay && playbackWanted) advanceAfterPlaybackFailure()
          }
          return false
        }
      }

      if (startAt > 0) {
        const applyResumePosition = () => {
          const audio = audioNodes.audio
          if (!audio || revision !== trackLoadRevision) return

          const maximumPosition =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.max(0, audio.duration - 0.25)
              : startAt
          const position = Math.min(startAt, maximumPosition)

          try {
            audio.currentTime = position
            _progress.value = position
            progress.value = position
            lastUpdateTime = position
            playbackHealthLastProgress = position
            playbackHealthLastAdvanceAt = Date.now()
          } catch (error) {
            console.warn('[Player] 恢复播放位置失败', { position, error })
          }
        }

        if (audioNodes.audio!.readyState >= 1) {
          applyResumePosition()
        } else {
          metadataListenerController = new AbortController()
          audioNodes.audio!.addEventListener('loadedmetadata', applyResumePosition, {
            once: true, signal: metadataListenerController.signal
          })
        }
      }

      if (autoPlay && playbackWanted) {
        const isPlaying = await play()
        if (revision !== trackLoadRevision) return false
        playing.value = isPlaying
      }
      return true
    }

    const getLocalMusic = async (
      id: number,
      rejectedSource = '',
      signal?: AbortSignal,
      fresh?: AudioPreference
    ): Promise<Track | undefined> => {
      signal?.throwIfAborted()
      let matchTrack = getALocalTrack({ id })
      if (matchTrack?.type === 'local') {
        if (!isLocalList.value) {
          showToast(t('toast.usingLocalFile'))
        }
        matchTrack.source = 'localTrack'
        return matchTrack
      }

      matchTrack = getAStreamTrack(id)
      if (matchTrack) return matchTrack

      if (window.env?.isElectron) {
        const setting = fresh ?? settingsStore.general.musicQuality
        const preference = setting === 'auto' ? 'auto' : audioLevel(setting)
        const ceiling =
          preference === 'auto'
            ? await membershipCeiling(currentNeteaseAccountId(), signal)
            : undefined
        const qualityQuery =
          (preference ? '&quality=' + preference : '') +
          (ceiling ? '&ceiling=' + ceiling : '') +
          (fresh ? '&fresh=1' : '')
        let lastError: unknown = null
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const retry = rejectedSource ? `&rejectSource=${encodeURIComponent(rejectedSource)}` : ''
            signal?.throwIfAborted()
            const response = await fetch(
              `atom://local-asset?type=track&id=${id}${retry}${qualityQuery}`,
              { signal }
            )
            if (response.status === 200) {
              return (await response.json()) as Track
            }
            if (response.status === 404) return undefined

            const details = await response.json().catch(() => null)
            throw Object.assign(new Error(`歌曲信息请求失败 (${response.status})`), {
              status: response.status,
              response: { status: response.status, data: { code: details?.code } }
            })
          } catch (error) {
            lastError = error
            if (!shouldRetryTrackLookup(error, attempt) || signal?.aborted) throw error
            await delay(400)
          }
        }

        throw lastError instanceof Error ? lastError : new Error('歌曲信息请求失败')
      }

      const data = await getTrackDetail(id.toString(), signal)
      if (data?.code === 200 && data.songs?.length) return data.songs[0]
      return undefined
    }

    const getTrackSource = (track: Track, revision = trackLoadRevision) => {
      return new Promise<string>((resolve) => {
        if (track.type === 'online' && !track.url) {
          return resolve('')
        }

        if (track.type === 'local' || track.cache) {
          return resolve(
            `atom://local-asset?type=stream&path=${encodeURIComponent(track.cache ? track.url : track.filePath)}`
          )
        }

        const remoteUrl = String(track.url || '')
        if (!remoteUrl) return resolve('')

        // Renderer 直接加载网易云/UNM 的 HTTP(S) 地址会受目标站 CORS 约束，
        // 尤其 createMediaElementSource() 会把该失败表现为 DOMException。
        // 所有公网音频统一交给主进程 atom:// 代理，Range 请求和用户代理配置也由主进程处理。
        if (/^https?:\/\//i.test(remoteUrl)) {
          return resolve(buildAudioProxyUrl(remoteUrl, track.id, revision))
        }

        resolve(remoteUrl)
      })
    }

    // Stage the replacement outside the audible graph. Neither a failed lookup nor a
    // bad media response may reset the current listen session or advance the queue.
    const switchAudioQuality = async (preference: AudioPreference) => {
      settingsStore.general.musicQuality = preference
      cancelQualitySwitch()
      const { audio: old, audioContext: context, input } = audioNodes
      const track = currentTrack.value
      if (
        !old ||
        !context ||
        !input ||
        track?.type !== 'online' ||
        playbackRecovery.value.phase !== 'ready'
      )
        return
      const revision = trackLoadRevision
      const accountId = currentNeteaseAccountId()
      const controller = new AbortController()
      qualityController = controller
      qualitySwitch.value = 'loading'
      const candidate = new Audio()
      let node: MediaElementAudioSourceNode | undefined
      let committed = false
      const check = () => {
        controller.signal.throwIfAborted()
        if (
          disposed ||
          revision !== trackLoadRevision ||
          audioNodes.audio !== old ||
          currentNeteaseAccountId() !== accountId ||
          old.ended ||
          candidate.error ||
          preference !== settingsStore.general.musicQuality
        )
          throw new Error('Source superseded')
      }
      const waitFor = (event: 'loadedmetadata' | 'canplay' | 'playing') =>
        new Promise<void>((resolve, reject) => {
          const done = (ok: boolean) => {
            clearTimeout(timer)
            controller.signal.removeEventListener('abort', fail)
            candidate.removeEventListener('error', fail)
            candidate.removeEventListener(event, ready)
            if (ok) resolve()
            else reject(new Error('Replacement audio unavailable'))
          }
          const ready = () => done(true)
          const fail = () => done(false)
          const timer = window.setTimeout(fail, 12000)
          controller.signal.addEventListener('abort', fail, { once: true })
          candidate.addEventListener('error', fail, { once: true })
          candidate.addEventListener(event, ready, { once: true })
          if (event === 'playing') void candidate.play().catch(fail)
        })
      try {
        const next = await getLocalMusic(track.id, '', controller.signal, preference)
        check()
        if (
          !next?.url ||
          next.type !== 'online' ||
          next.cache ||
          String(next.id) !== String(track.id)
        )
          throw new Error('No online source')
        const source = await getTrackSource(next, revision)
        check()
        candidate.crossOrigin = 'anonymous'
        candidate.preload = 'auto'
        candidate.src = source
        node = context.createMediaElementSource(candidate)
        if (candidate.readyState < 1) await waitFor('loadedmetadata')
        check()
        const expected = Number(track.dt || track.duration) / 1000 || old.duration
        if (!Number.isFinite(candidate.duration) || Math.abs(candidate.duration - expected) > 5)
          throw new Error('Wrong recording')
        candidate.playbackRate = old.playbackRate
        candidate.preservesPitch = old.preservesPitch
        candidate.currentTime = Math.min(old.currentTime, Math.max(0, candidate.duration - 0.25))
        if (candidate.readyState < 3 || candidate.seeking) await waitFor('canplay')
        check()
        if (playbackWanted && !old.paused) await waitFor('playing')
        check()
        if (!playbackWanted || old.paused) candidate.pause()
        if (candidate.paused !== old.paused) throw new Error('Playback changed')
        if (Math.abs(candidate.currentTime - old.currentTime) > 0.15) {
          candidate.currentTime = old.currentTime
        }
        candidate.playbackRate = old.playbackRate
        node.connect(input)
        committed = true
        collectCurrentNeteasePlayback()
        neteasePlaybackClock.suspend()
        bindMediaEvents(old, false)
        audioNodes.audioSource?.disconnect()
        old.pause()
        old.removeAttribute('src')
        old.load()
        audioNodes.audio = candidate
        audioNodes.audioSource = node
        bindMediaEvents(candidate, true)
        Object.assign(currentTrack.value!, {
          url: next.url,
          cache: false,
          source: next.source,
          br: next.br,
          gain: next.gain,
          peak: next.peak,
          audioQuality: next.audioQuality
        })
        notePlaybackProgress(candidate.currentTime, true)
        if (!candidate.paused) resumeNeteasePlaybackClock()
        qualitySwitch.value = 'idle'
        recordPlaybackMediaEvent('quality-changed')
        cacheOnlineTrack(next)
      } catch {
        if (qualityController === controller && !committed) qualitySwitch.value = 'failed'
      } finally {
        if (!committed) {
          node?.disconnect()
          candidate.pause()
          candidate.removeAttribute('src')
          candidate.load()
        }
        if (qualityController === controller) qualityController = undefined
      }
    }

    const getPrevTrack = () => {
      const next = currentTrackIndex.value - 1

      if (repeatMode.value === 'on') {
        if (currentTrackIndex.value === 0) {
          return [list.value[list.value.length - 1], list.value.length - 1]
        }
        if (list.value.length === currentTrackIndex.value + 1) {
          return [list.value[0], 0]
        }
      }
      return [list.value[next], next]
    }

    const playPrev = async () => {
      const [trackID, index] = getPrevTrack()
      if (!trackID) {
        playing.value = false
        return false
      }

      const previousIndex = currentTrackIndex.value
      currentTrackIndex.value = index!
      const replaced = await replaceCurrentTrack(trackID, true)
      if (
        !replaced &&
        trackLookupFailureRevision === trackLoadRevision &&
        currentTrackIndex.value === index
      ) {
        currentTrackIndex.value = previousIndex
      }
      return replaced
    }

    const getNextTrack = (): [number | undefined, number, boolean] => {
      const next = currentTrackIndex.value + 1

      if (_playNextList.value.length > 0) {
        const trackID = _playNextList.value.shift()
        return [trackID!, next, true]
      }

      if (repeatMode.value === 'on') {
        if (list.value.length === currentTrackIndex.value + 1) {
          return [list.value[0], 0, false]
        }
      }
      return [list.value[next], next, false]
    }

    const _playNextTrack = async (isPersonal: boolean) => {
      const revision = trackLoadRevision
      await pause()
      if (revision !== trackLoadRevision) return false
      if (isPersonal) {
        return playNextFMTrack()
      }
      return playNext()
    }

    let heartModeWaitingAtEnd: number | null = null
    const heartModeQueueStart = () => currentTrackIndex.value + (playingNext.value ? 0 : 1)
    const isHeartModeWaitingForOpeningCandidates = () =>
      playlistSource.value.type === 'intelligence' &&
      list.value.length === 1 &&
      !_playNextList.value.length &&
      getCurrentHeartModeSession()?.playlistId === playlistSource.value.id

    // Manual "play next" entries use a separate queue. Within the playlist, only the
    // slots supplied by the current recommendation operation can be rewritten.
    const updateHeartModeQueue = (automaticSlots: number[], trackIDs: number[]): void => {
      const slots = new Set(automaticSlots)
      const previous = list.value
      let cursor = 0
      const updated: number[] = []
      previous.forEach((trackID, index) => {
        if (!slots.has(index)) {
          updated.push(trackID)
        } else if (cursor < trackIDs.length) {
          updated.push(trackIDs[cursor++])
        }
      })
      updated.push(...trackIDs.slice(cursor))

      const trimCount = Math.max(0, currentTrackIndex.value - 100)
      updated.splice(0, trimCount)
      if (_shuffle.value) {
        const retained = new Set(updated)
        const existing = new Set(_list.value)
        _list.value = _list.value.filter((trackID) => retained.has(trackID))
          .concat(updated.filter((trackID) => !existing.has(trackID)))
        _shuffleList.value = updated
      } else {
        _list.value = updated
      }
      currentTrackIndex.value -= trimCount

      if (heartModeWaitingAtEnd === trackLoadRevision && updated[heartModeQueueStart()]) {
        const revision = trackLoadRevision
        queueMicrotask(() => {
          if (heartModeWaitingAtEnd !== revision || trackLoadRevision !== revision) return
          heartModeWaitingAtEnd = null
          void playNext()
        })
      }
    }

    const playNext = async () => {
      if (playingNext.value) {
        list.value.splice(currentTrackIndex.value, 0, currentTrack.value!.id)
      }
      const [trackID, index, isPlayingNext] = getNextTrack()
      const previousIndex = currentTrackIndex.value
      const previousPlayingNext = playingNext.value
      playingNext.value = isPlayingNext
      if (!trackID) {
        if (playlistSource.value.type === 'intelligence' && audioNodes.audio?.ended) {
          heartModeWaitingAtEnd = trackLoadRevision
        }
        playingNext.value = false
        playing.value = false
        return false
      }
      heartModeWaitingAtEnd = null
      currentTrackIndex.value = index
      const replaced = await replaceCurrentTrack(trackID, true)
      if (
        !replaced &&
        trackLookupFailureRevision === trackLoadRevision &&
        currentTrackIndex.value === index
      ) {
        currentTrackIndex.value = previousIndex
        playingNext.value = previousPlayingNext
      }
      return replaced
    }

    const playQueuedHeartModeTrack = async (trackID: number, manual: boolean): Promise<boolean> => {
      if (playlistSource.value.type !== 'intelligence') return false
      const queue = manual ? _playNextList.value : list.value
      const index = queue.indexOf(trackID, manual ? 0 : heartModeQueueStart())
      if (index < 0) return false

      markPlaybackEndReason('manual-select')
      if (manual) {
        _playNextList.value.splice(index, 1)
        _playNextList.value.unshift(trackID)
        return playNext()
      }

      const previousIndex = currentTrackIndex.value
      const previousPlayingNext = playingNext.value
      playingNext.value = false
      currentTrackIndex.value = index
      const replaced = await replaceCurrentTrack(trackID, true)
      if (!replaced && trackLookupFailureRevision === trackLoadRevision &&
        currentTrackIndex.value === index) {
        currentTrackIndex.value = previousIndex
        playingNext.value = previousPlayingNext
      }
      return replaced
    }

    const nextTrackCallback = () => {
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      neteasePauseUpload.cancel()
      markPlaybackEndReason('natural-end')
      finishPlaybackFeedbackAtEnd()
      const endedTrack = currentTrack.value
      if (endedTrack) {
        scrobbleFM(endedTrack, 0, true)
        void scrobbleNetease(endedTrack, currentTrackDuration.value, true)
      }
      seek.value = 0
      clearTimeout(timer)

      if (consumeSleepTimerAtTrackEnd(currentTrack.value?.id)) {
        playing.value = false
        void pause()
        return
      }

      if (!isPersonalFM.value && repeatMode.value === 'one') {
        replaceCurrentTrack(currentTrack.value!.id)
      } else {
        _playNextTrack(isPersonalFM.value)
      }
    }

    const playDiscordPresence = (track: Track, seekTime = 0) => {
      if (!enableDRP.value) return
      const copyTrack = { ...track }
      copyTrack.dt -= seekTime * 1000
      window.mainApi?.send('playDiscordPresence', cloneDeep(copyTrack))
    }

    const pauseDiscordPresence = (track: Track) => {
      if (!enableDRP.value) return
      window.mainApi?.send('pauseDiscordPresence', cloneDeep(track))
    }

    const advanceAfterPlaybackFailure = () => {
      consecutivePlaybackFailures += 1
      markPlaybackEndReason('playback-error')
      // A repeat playlist of unavailable tracks must eventually stop, including one-track queues.
      const limit = isPersonalFM.value ? 50 : Math.max(1, Math.min(list.value.length, 50))
      if (consecutivePlaybackFailures >= limit) {
        if (isHeartModeWaitingForOpeningCandidates()) heartModeWaitingAtEnd = trackLoadRevision
        playbackWanted = false
        playing.value = false
        clearMetadataListener()
        audioNodes.audio?.pause()
        audioNodes.audio?.removeAttribute('src')
        audioNodes.audio?.load()
        neteasePlaybackClock.suspend()
        recordPlaybackMediaEvent('failure-limit-stop')
        return
      }
      void _playNextTrack(isPersonalFM.value)
    }

    const handlePlaybackSourceFailure = async (
      error: unknown, revision = trackLoadRevision, kind = 'source-failure'
    ) => {
      const track = currentTrack.value
      if (!track || revision !== trackLoadRevision || handledFailureRevision === revision || !playbackWanted) return
      handledFailureRevision = revision
      clearMetadataListener()
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      const code = Number((error as { code?: number })?.code) || 0
      const category = kind === 'buffer-stall' ? 'buffer-stall'
        : kind === 'expired-url' ? 'source-unavailable'
          : code === 2 ? 'network-error' : code === 3 ? 'decode-error'
            : code === 4 ? 'media-open-failed' : 'source-failure'
      recordPlaybackMediaEvent(`failure:${category}:${kind}`)
      playbackRecovery.value = { phase: 'failed', failure: category === 'decode-error' ? 'decode' : category === 'network-error' ? 'network' : 'unavailable', attempt: playbackSourceRetryCount }
      const resumePosition = Math.max(0, audioNodes.audio?.currentTime || seek.value || 0)

      if (playbackSourceRetryCount < MAX_PLAYBACK_SOURCE_RETRIES) {
        playbackSourceRetryCount += 1
        playbackRecovery.value = { ...playbackRecovery.value, phase: 'retrying', attempt: playbackSourceRetryCount }
        playbackStallRecoveryCount = playbackSourceRetryCount
        playbackStallRecoveryAtProgress = resumePosition
        showToast(t('toast.audioSourceRetrying', { name: track.name }))
        if (track.cache) {
          const deleted = await window.mainApi?.invoke('deleteACacheTrack', track.id)
          if (revision !== trackLoadRevision || !playbackWanted) return
          if (!deleted) {
            advanceAfterPlaybackFailure()
            return
          }
        }
        // Both media.error and the rejected play Promise arrive here. Only this revision's
        // first caller can refresh a URL; stale continuations cannot act on another track.
        const rejected = ['decode-error', 'media-open-failed'].includes(category) || kind === 'metadata-unavailable'
          ? String(track.source || '') : ''
        await replaceCurrentTrack(track.id, true, resumePosition, rejected)
        return
      }

      console.warn('[Player] 音源刷新后仍播放失败', { trackId: track.id, kind })
      showToast(t('toast.audioPlaybackFailedNext', { name: track.name }))
      advanceAfterPlaybackFailure()
    }

    const sendAudioHealthEvent = (kind: string, delayMs = 0) => {
      const audio = audioNodes.audio
      const track = currentTrack.value
      if (!audio || !track) return
      if (!(playing.value && !audio.paused) && kind !== 'media-error' && kind !== 'recovery') {
        return
      }
      // Skip normal initial buffering. Only log interruption candidates while
      // a song is already underway, without flooding main.log.
      if ((kind === 'waiting' || kind === 'stalled') && audio.currentTime < 2) return
      const now = Date.now()
      if (now - (audioHealthLogLastAt.get(kind) || 0) < 8_000) return
      audioHealthLogLastAt.set(kind, now)

      window.mainApi?.send('audio-health-event', {
        kind,
        trackId: Number(track.id) || 0,
        source: track.type,
        progress: Number(audio.currentTime.toFixed(2)),
        bufferedAhead: Number(getBufferedAheadSeconds(audio).toFixed(2)),
        readyState: audio.readyState,
        networkState: audio.networkState,
        contextState: audioNodes.audioContext?.state || 'unavailable',
        delayMs: Math.round(delayMs),
        visible: document.visibilityState === 'visible'
      })
    }

    const recordPlaybackMediaEvent = (event: string) => {
      playbackHealthLastEvent = event
      playbackHealthLastEventAt = Date.now()
      if (event === 'waiting') playbackWaitingCount += 1
      if (event === 'stalled') playbackStalledEventCount += 1
      recentMediaEvents.push({
        event,
        time: new Date(playbackHealthLastEventAt).toISOString(),
        progress: Number((audioNodes.audio?.currentTime || 0).toFixed(2)),
        bufferedAhead: Number(getBufferedAheadSeconds(audioNodes.audio).toFixed(2)),
        readyState: audioNodes.audio?.readyState ?? 0,
        contextState: audioNodes.audioContext?.state || 'unavailable'
      })
      if (recentMediaEvents.length > 20) recentMediaEvents.shift()
    }

    const notePlaybackProgress = (currentTime: number, force = false) => {
      if (
        force ||
        Math.abs(currentTime - playbackHealthLastProgress) >=
          PLAYBACK_PROGRESS_EPSILON_SECONDS
      ) {
        playbackHealthLastProgress = currentTime
        playbackHealthLastAdvanceAt = Date.now()

        if (
          playbackStallRecoveryCount > 0 &&
          playbackStallRecoveryAtProgress !== null &&
          currentTime >=
            playbackStallRecoveryAtProgress + PLAYBACK_STALL_RECOVERY_RESET_SECONDS
        ) {
          playbackStallRecoveryCount = 0
          playbackSourceRetryCount = 0
          playbackStallRecoveryAtProgress = null
        }
        if (currentTime > 1) consecutivePlaybackFailures = 0
      }
    }

    const recoverStalledPlayback = async (reason: string) => {
      if (mediaLoadRevision !== trackLoadRevision || playbackHealthRecoveryInFlight || !playbackWanted) return
      const revision = trackLoadRevision
      playbackHealthStallCount += 1
      recordPlaybackMediaEvent(`recovery:${reason}`)
      sendAudioHealthEvent('recovery')
      playbackHealthRecoveryInFlight = true
      try {
        await handlePlaybackSourceFailure(new Error(reason), revision, 'buffer-stall')
      } finally {
        if (revision === trackLoadRevision) {
          playbackHealthRecoveryInFlight = false
          playbackHealthLastAdvanceAt = Date.now()
        }
      }
    }

    const checkPlaybackHealth = () => {
      const checkedAt = performance.now()
      const checkGapMs = playbackHealthLastCheckAt > 0 ? checkedAt - playbackHealthLastCheckAt : 0
      if (playbackHealthLastCheckAt > 0 && playing.value) {
        playbackHealthMaxCheckDelayMs = Math.max(
          playbackHealthMaxCheckDelayMs,
          checkedAt - playbackHealthLastCheckAt - PLAYBACK_STALL_CHECK_INTERVAL_MS,
          0
        )
      }
      playbackHealthLastCheckAt = checkedAt
      const audio = audioNodes.audio
      if (
        !audio ||
        !currentTrack.value ||
        playbackHealthRecoveryInFlight ||
        !playing.value ||
        audio.paused ||
        audio.ended
      ) {
        return
      }

      const currentTime = audio.currentTime
      notePlaybackProgress(currentTime)
      const stalledFor = Date.now() - playbackHealthLastAdvanceAt
      if (checkGapMs >= PLAYBACK_STALL_TIMEOUT_MS) {
        // Sleep / throttled timers: establish a fresh baseline before deciding to retry.
        playbackHealthLastAdvanceAt = Date.now()
        return
      }
      if (!shouldRecoverPlayback(stalledFor, checkGapMs, PLAYBACK_STALL_TIMEOUT_MS)) return

      void recoverStalledPlayback(
        `watchdog-${playbackHealthLastEvent}-${Math.round(stalledFor)}ms`
      )
    }

    const startPlaybackHealthWatchdog = () => {
      if (playbackHealthTimer !== null) window.clearInterval(playbackHealthTimer)
      if (rendererLoopTimer !== null) window.clearInterval(rendererLoopTimer)
      playbackHealthLastProgress = audioNodes.audio?.currentTime || 0
      playbackHealthLastAdvanceAt = Date.now()
      playbackHealthLastCheckAt = performance.now()
      playbackHealthTimer = window.setInterval(
        checkPlaybackHealth,
        PLAYBACK_STALL_CHECK_INTERVAL_MS
      )

      rendererLoopLastTick = performance.now()
      rendererLoopLastMediaTime = audioNodes.audio?.currentTime || 0
      rendererLoopTimer = window.setInterval(() => {
        const now = performance.now()
        const extraDelay = Math.max(0, now - rendererLoopLastTick - RENDERER_LOOP_PROBE_INTERVAL_MS)
        rendererLoopLastTick = now
        const mediaTime = audioNodes.audio?.currentTime || 0
        const advanced = mediaTime > rendererLoopLastMediaTime + PLAYBACK_PROGRESS_EPSILON_SECONDS
        rendererLoopLastMediaTime = mediaTime
        if (!playing.value || audioNodes.audio?.paused) return
        if (extraDelay < RENDERER_LOOP_DELAY_THRESHOLD_MS) return

        const kind = classifyRendererDelay(document.hidden, advanced)
        if (document.hidden) {
          backgroundTimerDelayCount += 1
          backgroundTimerMaxDelayMs = Math.max(backgroundTimerMaxDelayMs, extraDelay)
        } else {
          rendererLoopDelayCount += 1
          rendererLoopMaxDelayMs = Math.max(rendererLoopMaxDelayMs, extraDelay)
        }
        sendAudioHealthEvent(kind, extraDelay)
      }, RENDERER_LOOP_PROBE_INTERVAL_MS)
    }

    const stopPlaybackHealthWatchdog = () => {
      if (playbackHealthTimer !== null) {
        window.clearInterval(playbackHealthTimer)
        playbackHealthTimer = null
      }
      if (rendererLoopTimer !== null) {
        window.clearInterval(rendererLoopTimer)
        rendererLoopTimer = null
      }
    }

    const _handleMediaPlay = () => {
      neteasePauseUpload.cancel()
      recordPlaybackMediaEvent('play')
      notePlaybackProgress(audioNodes.audio?.currentTime || 0, true)
      playing.value = true
      startPlaybackHealthWatchdog()
    }

    const _handleMediaPlaying = () => {
      neteasePauseUpload.cancel()
      recordPlaybackMediaEvent('playing')
      if (currentTrack.value && mediaLoadRevision === trackLoadRevision) {
        startPlaybackFeedbackOnPlaying()
        if (lastPlayingMediaRevision !== mediaLoadRevision) {
          lastPlayingMediaRevision = mediaLoadRevision
          recordRecentTrackOnPlaying(currentTrack.value)
        }
      }
      const session = getCurrentHeartModeSession()
      const trackID = Number(currentTrack.value?.id)
      if (
        playlistSource.value.type === 'intelligence' &&
        !playingNext.value &&
        mediaLoadRevision === trackLoadRevision &&
        !!currentTrack.value && isNeteaseEvidenceTrack(currentTrack.value) &&
        session?.playlistId === playlistSource.value.id &&
        !!session.accountId && session.accountId === listeningAccountId.value &&
        session.enqueuedTrackIDs.includes(trackID) &&
        !session.playedTrackIDs.includes(trackID)
      ) {
        recordHeartModePlayedTrack(trackID)
        recordHeartModeTrackIDs([trackID], listeningAccountId.value)
      }
      notePlaybackProgress(audioNodes.audio?.currentTime || 0, true)
      playing.value = true
      resumeNeteasePlaybackClock()
    }

    const _handleMediaPause = () => {
      stopPlaybackHealthWatchdog()
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      recordPlaybackMediaEvent('pause')
      playing.value = false
      const track = currentTrack.value
      if (!track || audioNodes.audio?.ended || !shouldTrackNeteaseListenTime(track)) return
      // Flush the real playback slices before the debounce delay; never derive
      // their date from the later network request or from the next track.
      commitNeteaseSessionProgress(track)
      neteasePauseUpload.schedule({
        sessionId: neteaseSessionId,
        accountId: neteaseSessionAccountId,
        trackId: String(track.id)
      })
    }

    const _handleMediaWaiting = () => {
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      recordPlaybackMediaEvent('waiting')
      sendAudioHealthEvent('waiting')
    }
    const _handleMediaStalled = () => {
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      recordPlaybackMediaEvent('stalled')
      sendAudioHealthEvent('stalled')
    }
    const _handleMediaSeeking = () => {
      rebasePlaybackFeedbackProgress(audioNodes.audio?.currentTime ?? 0)
      // currentTime may already have jumped by the time seeking fires.
      // Never count that jump as listening time.
      neteasePlaybackClock.suspend()
    }
    const _handleMediaSeeked = () => {
      rebasePlaybackFeedbackProgress(audioNodes.audio?.currentTime ?? 0)
      recordPlaybackMediaEvent('seeked')
      notePlaybackProgress(audioNodes.audio?.currentTime || 0, true)
      lastUpdateTime = audioNodes.audio?.currentTime || 0
      resumeNeteasePlaybackClock()
    }
    const _handleMediaRateChange = () => {
      collectCurrentNeteasePlayback()
      neteasePlaybackClock.suspend()
      resumeNeteasePlaybackClock()
    }

    const _handleMediaError = () => {
      const audio = audioNodes.audio
      if (!audio) return

      const mediaError = audio.error
      if (!mediaError || mediaError.code === 1 || mediaLoadRevision !== trackLoadRevision) return
      clearMetadataListener()
      const detail = mediaError
        ? `code=${mediaError.code}, message=${redactDiagnosticText(mediaError.message || 'unknown')}`
        : 'unknown media error'
      recordPlaybackMediaEvent(`error:${detail}`)
      sendAudioHealthEvent('media-error')

      if (playbackWanted) {
        void handlePlaybackSourceFailure(mediaError, mediaLoadRevision, `media-code-${mediaError.code}`)
      }
    }

    const play = async (): Promise<boolean> => {
      if (!audioNodes.audio) return false
      // 已加载歌曲可能在暂停期间被加入黑名单；禁止直接恢复播放绕过过滤。
      if (currentTrack.value && musicBlocklistStore.isTrackBlocked(currentTrack.value)) {
        playbackWanted = false
        audioNodes.audio.pause()
        return false
      }
      const audio = audioNodes.audio
      const revision = trackLoadRevision
      playbackWanted = true
      const isCurrent = () => revision === trackLoadRevision && audio === audioNodes.audio && playbackWanted

      try {
        if (!isValidUrl(currentTrack.value?.url || '')) {
          void handlePlaybackSourceFailure(new Error('当前音频 URL 已过期或有效期不足'), revision, 'expired-url')
          return false
        }

        const arts = currentTrack.value?.artists ?? currentTrack.value?.ar
        audioNodes.audio.playbackRate = playbackRate.value

        if (audioNodes.audioContext?.state === 'suspended') {
          await audioNodes.audioContext?.resume()
        }

        // 先让媒体元素以静音增益启动，再对正在播放的音频执行淡入。
        // 旧实现先等待淡入完成再调用 play()，因此淡入发生在无声阶段，听起来等同于失效。
        const fade = fadeDuration.value
        await smoothGain(0, 0)
        if (!isCurrent()) return false
        await audio.play()
        if (!isCurrent()) return false
        notePlaybackProgress(audioNodes.audio.currentTime, true)
        void smoothGain(volume.value, fade)

        title.value = `${currentTrack.value?.name} · ${arts[0].name}`
        if (!window.env?.isMac) {
          window.mainApi?.send('updateTooltip', title.value)
        }
        document.title = title.value

        playDiscordPresence(currentTrack.value!, audioNodes.audio.currentTime)
        updateNowPlaying()

        return !audio.paused
      } catch (error) {
        if (!isCurrent() || (error instanceof DOMException && error.name === 'AbortError')) return false
        void handlePlaybackSourceFailure(error, revision, 'play-rejected')
        return false
      }
    }

    const pause = async () => {
      playbackWanted = false
      if (!audioNodes.audio) return
      const revision = trackLoadRevision
      const fade = fadeDuration.value
      await smoothGain(0, fade)
      if (revision !== trackLoadRevision) return
      audioNodes.audio?.pause()
      title.value = 'VutronMusic'
      if (!window.env?.isMac) {
        window.mainApi?.send('updateTooltip', title.value)
      }
      document.title = title.value
      pauseDiscordPresence(currentTrack.value!)
    }

    const playOrPause = async () => {
      heartModeWaitingAtEnd = null
      if (playing.value || playbackWanted) {
        playing.value = false
        await pause()
        audioNodes.audioContext?.suspend()
      } else {
        consecutivePlaybackFailures = 0
        playbackSourceRetryCount = 0
        handledFailureRevision = -1
        const revision = trackLoadRevision
        const started = await play()
        if (revision === trackLoadRevision) playing.value = started
      }
    }

    registerSleepTimerPauseHandler(async () => {
      if (!playing.value) return
      playing.value = false
      await pause()
      await audioNodes.audioContext?.suspend()
    })

    const setDevice = async (device: string) => {
      const context = audioNodes.audioContext as (AudioContext & {
        sinkId?: string
        setSinkId?: (id: string) => Promise<void>
      }) | null
      if (!context?.setSinkId || disposed || context.state === 'closed') return
      try {
        await context.setSinkId(device)
      } catch {
        // Closing the window can reject an in-flight output change.
        if (disposed || audioNodes.audioContext !== context || outputDevice.value !== device) return
        const actual = typeof context.sinkId === 'string' ? context.sinkId : ''
        if (actual !== device) {
          outputDevice.value = actual
          showToast(t('toast.outputDeviceFailed'))
        }
      }
    }

    const switchRepeatMode = () => {
      if (repeatMode.value === 'on') {
        repeatMode.value = 'one'
      } else if (repeatMode.value === 'one') {
        repeatMode.value = 'off'
      } else {
        repeatMode.value = 'on'
      }
    }

    const shuffleTheList = (firstTrackID = 0) => {
      const id = _list.value[firstTrackID]
      const list = _list.value.filter((trackID) => trackID !== id)
      // if (firstTrackID === 0) list = _list.value
      _shuffleList.value = shuffleFn(list)
      _shuffleList.value.unshift(id)
    }

    const addTrackToPlayNext = (trackID: number | number[], playNow = false, addToHead = false) => {
      if (typeof trackID === 'object') {
        _playNextList.value = [..._playNextList.value, ...trackID]
      } else {
        addToHead ? _playNextList.value.unshift(trackID) : _playNextList.value.push(trackID)
      }
      if (playNow) playNext()
    }

    const shouldTrackNeteaseListenTime = (track: Track | null): boolean => {
      if (!track) return false
      if (track.type === 'stream') return false
      if (track.type === 'local' && !track.matched) return false
      if (currentNeteaseAccountId() === 'anonymous') return false
      return true
    }

    const resumeNeteasePlaybackClock = (): void => {
      const audio = audioNodes.audio
      if (
        !audio ||
        !playing.value ||
        audio.paused ||
        audio.ended ||
        audio.seeking ||
        audio.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      ) return
      neteasePlaybackClock.start(audio.currentTime, performance.now(), audio.playbackRate)
    }

    const collectCurrentNeteasePlayback = (): void => {
      const audio = audioNodes.audio
      if (!audio) return
      const slice = neteasePlaybackClock.sample(audio.currentTime, performance.now(), Date.now())
      if (!slice || !shouldTrackNeteaseListenTime(currentTrack.value)) return
      if (neteaseSessionAccountId !== currentNeteaseAccountId()) return

      if (!neteaseSessionStartedAt) neteaseSessionStartedAt = slice.startedAt
      const previousSlice = neteaseSessionSlices.at(-1)
      if (slice.continuous && previousSlice && slice.startedAt - previousSlice.endedAt <= 250) {
        previousSlice.endedAt = slice.endedAt
        previousSlice.seconds += slice.seconds
      } else {
        neteaseSessionSlices.push({
          startedAt: slice.startedAt,
          endedAt: slice.endedAt,
          seconds: slice.seconds
        })
      }
      neteaseSessionListenedSeconds += slice.seconds

      const trackDuration = Math.max(
        1,
        Math.floor((currentTrack.value?.dt || currentTrack.value?.duration || 0) / 1000)
      )
      const minimumSeconds = getMinimumNeteaseListenSeconds(trackDuration)
      const uncommittedSeconds = neteaseSessionListenedSeconds - neteaseSessionCommittedSeconds
      const existing = provisionalNeteaseListen.value
      const eligible = neteaseSessionListenedSeconds >= minimumSeconds
      // The UI needs only integer-second updates; avoid writing reactive
      // provisional state on every 250 ms HTMLAudioElement timeupdate.
      if (
        Math.floor(uncommittedSeconds) !== Math.floor(existing.seconds) ||
        existing.eligible !== eligible ||
        existing.accountId !== neteaseSessionAccountId
      ) {
        setProvisionalNeteaseListen({
          accountId: neteaseSessionAccountId,
          startedAt: neteaseSessionStartedAt,
          endedAt: slice.endedAt,
          seconds: uncommittedSeconds,
          segments: neteaseSessionSlices,
          eligible
        })
      }
    }

    const _handleTimeUpdate = () => {
      if (!audioNodes.audio) return

      const audio = audioNodes.audio
      const currentTime = audio.currentTime
      notePlaybackProgress(currentTime)

      if (playing.value && !audio.paused && !audio.seeking && !audio.ended) {
        if (!neteasePlaybackClock.isRunning()) resumeNeteasePlaybackClock()
        else collectCurrentNeteasePlayback()

        const track = currentTrack.value
        if (track && shouldTrackNeteaseListenTime(track)) {
          const trackDuration = Math.max(
            1,
            Math.floor((track.dt || track.duration || 0) / 1000)
          )
          const minimumSeconds = getMinimumNeteaseListenSeconds(trackDuration)
          const uncommittedSeconds =
            neteaseSessionListenedSeconds - neteaseSessionCommittedSeconds
          if (
            neteaseSessionListenedSeconds >= minimumSeconds &&
            uncommittedSeconds >= NETEASE_LOCAL_CHECKPOINT_SECONDS
          ) {
            // Disk checkpoint remains in REAL seconds; uploads are session-based.
            commitNeteaseSessionProgress(track)
          }
        }
      }

      if (Math.abs(currentTime - lastUpdateTime) >= 0.25) {
        _progress.value = currentTime
        lastUpdateTime = currentTime
      }

      // Linux MPRIS clients can extrapolate their position between samples.
      // Keep routine state IPC to at most once a second; explicit seeks use
      // the seek setter and are forwarded immediately.
      if (window.env?.isLinux) {
        const now = performance.now()
        if (now - lastMprisProgressUpdateAt >= MPRIS_PROGRESS_UPDATE_INTERVAL_MS) {
          lastMprisProgressUpdateAt = now
          window.mainApi?.send('updatePlayerState', { progress: currentTime })
        }
      }
    }

    const destroAudioNode = async () => {
      playbackWanted = false
      clearMetadataListener()
      cancelDurationProbe?.()
      audioGraphRevision += 1
      pitchProcessor?.close()
      pitchProcessor = null
      if (audioNodes.audio) {
        bindMediaEvents(audioNodes.audio, false)
        neteasePlaybackClock.suspend()
        audioNodes.audio.pause()
        audioNodes.audio.removeAttribute('src')
        audioNodes.audio.load()

        audioNodes.audioSource?.disconnect()
        audioNodes.input?.disconnect()
        audioNodes.input = null
        audioNodes.biquads.forEach((filter) => {
          filter.disconnect()
        })
        audioNodes.soundtouch?.disconnect()
        audioNodes.dynamics?.disconnect()
        audioNodes.convolver?.disconnect()
        audioNodes.convolverOutputGain?.disconnect()
        audioNodes.convolverSourceGain?.disconnect()
        audioNodes.masterGain?.disconnect()

        audioNodes.audio = null
        audioNodes.audioSource = null
        audioNodes.soundtouch = null
        audioNodes.biquads.clear()
        audioNodes.dynamics = null
        if (audioNodes.convolver) audioNodes.convolver.buffer = null
        audioNodes.convolver = null
        audioNodes.convolverOutputGain = null
        audioNodes.convolverSourceGain = null
        audioNodes.masterGain = null
        await audioNodes.audioContext?.close()
        audioNodes.audioContext = null
      }
    }

    const connectToBiquad = (sourceNode: AudioNode) => {
      const first = biquadParamsKeys[0]
      sourceNode.connect(audioNodes.biquads.get(`hz${first}`)!)
      const last = biquadParamsKeys[biquadParamsKeys.length - 1]
      return audioNodes.biquads.get(`hz${last}`)!
    }

    const connectToConvolver = (sourceNode: AudioNode) => {
      sourceNode.connect(audioNodes.convolverSourceGain!)
      sourceNode.connect(audioNodes.convolver!)
      // audioNodes.dynamics!.connect(audioNodes.masterGain!)
      return audioNodes.dynamics!
    }

    const connectToSoundtouch = (sourceNode: AudioNode) => {
      sourceNode.connect(audioNodes.soundtouch!)
      return audioNodes.soundtouch!
    }

    const configureAudioGraph = async () => {
      const revision = ++audioGraphRevision
      const context = audioNodes.audioContext
      const source = audioNodes.input
      const masterGain = audioNodes.masterGain
      if (!context || !source || !masterGain) return

      let soundtouch: AudioWorkletNode | null = null
      if (usePitch.value && pitchProcessor) {
        try {
          soundtouch = await pitchProcessor.get(pitch.value)
        } catch (error) {
          console.warn('[Player] 变调模块加载失败，继续原调播放', error)
          recordPlaybackMediaEvent('pitch-load-error')
        }
      } else {
        pitchProcessor?.release()
      }
      // Disabling an effect or destroying the player can supersede an asynchronous load.
      if (revision !== audioGraphRevision || context !== audioNodes.audioContext) return

      source.disconnect()
      audioNodes.soundtouch?.disconnect()
      audioNodes.biquads.get(`hz${biquadParamsKeys.at(-1)}`)?.disconnect()
      masterGain.disconnect()
      audioNodes.soundtouch = soundtouch
      if (soundtouch) {
        const parameter = soundtouch.parameters.get('pitch')
        if (parameter) parameter.value = pitch.value
        soundtouch.onprocessorerror = () => {
          recordPlaybackMediaEvent('pitch-processor-error')
          console.warn('[Player] 变调处理器退出，继续原调播放')
          pitch.value = 1
        }
      }

      let start: AudioNode = source
      if (soundtouch) start = connectToSoundtouch(start)
      if (useBiquad.value) start = connectToBiquad(start)
      if (useConvolver.value) start = connectToConvolver(start)
      start.connect(masterGain)
      masterGain.connect(context.destination)
    }

    const bindMediaEvents = (audio: HTMLAudioElement, enabled: boolean) => {
      const method = enabled ? 'addEventListener' : 'removeEventListener'
      audio[method]('timeupdate', _handleTimeUpdate)
      audio[method]('ended', nextTrackCallback)
      audio[method]('play', _handleMediaPlay)
      audio[method]('playing', _handleMediaPlaying)
      audio[method]('pause', _handleMediaPause)
      audio[method]('waiting', _handleMediaWaiting)
      audio[method]('stalled', _handleMediaStalled)
      audio[method]('seeking', _handleMediaSeeking)
      audio[method]('seeked', _handleMediaSeeked)
      audio[method]('ratechange', _handleMediaRateChange)
      audio[method]('error', _handleMediaError)
    }

    const setupAudioNode = async () => {
      const audio = new Audio()
      audio.crossOrigin = 'anonymous'
      audio.preload = 'auto'
      audio.preservesPitch = true
      audio.volume = 1
      audio.onended = null
      audioNodes.audio = audio
      seek.value = progress.value
      playbackRate.value = backRate.value

      bindMediaEvents(audio, true)

      // Music playback can trade a little output latency for more scheduling headroom.
      audioNodes.audioContext = new AudioContext({
        latencyHint: window.env?.isLinux ? 'playback' : 'interactive'
      })
      pitchProcessor = new PitchProcessor(
        audioNodes.audioContext,
        new URL('../utils/soundtouch-worklet.js', import.meta.url)
      )
      audioNodes.audioContext.onstatechange = () => {
        recordPlaybackMediaEvent(`context:${audioNodes.audioContext?.state}`)
        if (playing.value && audioNodes.audioContext?.state === 'suspended') {
          sendAudioHealthEvent('context-suspended')
        }
      }
      audioNodes.audioSource = audioNodes.audioContext.createMediaElementSource(audioNodes.audio)
      audioNodes.input = audioNodes.audioContext.createGain()
      audioNodes.audioSource.connect(audioNodes.input)
      await audioNodes.audioContext.suspend()

      setConvolver({
        name: '',
        source: convolverParams.fileName,
        mainGain: convolverParams.mainGain,
        sendGain: convolverParams.sendGain
      })

      for (const [key, value] of Object.entries(biquadParams)) {
        const filter = audioNodes.audioContext.createBiquadFilter()
        audioNodes.biquads.set(`hz${key}`, filter)
        filter.type = 'peaking'
        filter.frequency.value = Number(key)
        filter.Q.value = 1.4
        filter.gain.value = value
      }
      for (let i = 1; i < biquadParamsKeys.length; i++) {
        const prev = biquadParamsKeys[i - 1]
        const curr = biquadParamsKeys[i]
        audioNodes.biquads.get(`hz${prev}`)!.connect(audioNodes.biquads.get(`hz${curr}`)!)
      }

      audioNodes.dynamics = audioNodes.audioContext.createDynamicsCompressor()
      audioNodes.convolver = audioNodes.audioContext.createConvolver()
      audioNodes.convolverOutputGain = audioNodes.audioContext.createGain()
      audioNodes.convolverSourceGain = audioNodes.audioContext.createGain()
      audioNodes.masterGain = audioNodes.audioContext.createGain()
      audioNodes.masterGain.gain.value = 0

      audioNodes.convolver.connect(audioNodes.convolverOutputGain)
      audioNodes.convolverSourceGain.connect(audioNodes.dynamics)
      audioNodes.convolverOutputGain.connect(audioNodes.dynamics)
      audioNodes.convolver.buffer =
        convolverParams.buffer instanceof ArrayBuffer ? convolverParams.buffer : null
      audioNodes.convolverSourceGain.gain.value = convolverParams.mainGain
      audioNodes.convolverOutputGain.gain.value = convolverParams.sendGain

      audioNodes.masterGain.gain.setValueAtTime(0, audioNodes.audioContext.currentTime)

      await configureAudioGraph()

      // A new AudioContext already uses the default output.
      if (outputDevice.value) void setDevice(outputDevice.value)
    }

    const getPic = async (track: Track, size: number = 128) => {
      if (track.type === 'local') {
        return await getLocalPic(track.id, size)
      } else if (track.type === 'stream') {
        return getStreamPic(track, size)!
      } else {
        const url = getUsableTrackCoverUrl(track)
        return buildNeteaseImageUrl(url, size)
      }
    }

    const mediaArtworkUrls = new OwnedObjectUrls()

    const updateMediaSessionMetaData = async (
      track: Track,
      revision = trackLoadRevision
    ) => {
      if ('mediaSession' in navigator === false || !isTrackLoadCurrent(revision, track)) return

      const pendingUrls = new OwnedObjectUrls()
      const covers: string[] = []
      const loadCover = async (size: number) => {
        const url = await getPic(track, size)
        covers.push(url)
        pendingUrls.replace(covers)
        return url
      }
      try {
        const cover512 = await loadCover(512)
        if (!isTrackLoadCurrent(revision, track)) return
        const artworkSize = window.env?.isWindows ? 2048 : 1024
        const artworkCover = await loadCover(artworkSize)
        if (!isTrackLoadCurrent(revision, track)) return

        const artwork = window.env?.isWindows
          ? [{ src: artworkCover, type: 'image/jpg', sizes: '2048x2048' }]
          : [
              { src: cover512, type: 'image/jpg', sizes: '512x512' },
              { src: artworkCover, type: 'image/jpg', sizes: '1024x1024' }
            ]
        const arts = track.artists ?? track.ar
        const artists = arts.map((a) => a.name)
        const metadata = {
          title: track.name,
          artist: artists.join(','),
          album: track.album?.name ?? track.al?.name,
          artwork: artwork.filter((item) => item.src),
          length: ~~((track.dt || track.duration || 1000) / 1000),
          trackId: track.id,
          url: '/trackid/' + track.id,
          progress: audioNodes.audio?.currentTime ?? 0,
          rate: playbackRate.value,
          asText: lyrics.value.map((lrc) => `${formatTime(lrc.start)}${lrc.lyric.text}`).join('\n'),
          lyricOffset: lyricOffset.value
        }

        navigator.mediaSession.metadata = null
        navigator.mediaSession.metadata = new MediaMetadata(metadata)
        if (pic.value?.startsWith('blob:') && pic.value !== cover512) {
          URL.revokeObjectURL(pic.value)
        }
        pic.value = cover512
        // The UI owns cover512; the media session owns the larger artwork.
        mediaArtworkUrls.replace(artworkCover === cover512 ? [] : [artworkCover])
        covers.length = 0
        if (window.env?.isLinux) {
          if (track.type === 'stream') {
            metadata.artwork.map((art) => {
              const url = `http://localhost:${window.env?.isDev ? 40001 : 41830}` + art.src
              art.src = url
            })
          } else if (track.type === 'local') {
            metadata.artwork.map((art) => {
              const url = `http://localhost:${window.env?.isDev ? 40001 : 41830}/local-asset?id=${track.id}&size=${art.sizes.split('x')[0]}`
              art.src = url
            })
          }
          window.mainApi?.send('metadata', metadata)
        }
      } finally {
        // Stale requests and failed metadata updates must release every cover they loaded.
        if (covers.length) pendingUrls.clear()
      }
    }

    const recoverCurrentTrackCover = async (revision: number): Promise<void> => {
      const track = currentTrack.value
      if (!track || track.type !== 'online' || !isTrackLoadCurrent(revision, track)) return
      if (getUsableTrackCoverUrl(track)) return

      coverRetryAttempts += 1
      try {
        const detail = await getTrackDetail(String(track.id))
        if (!isTrackLoadCurrent(revision, track)) return
        const hydrated = Array.isArray(detail?.songs)
          ? (detail.songs.find((song: Track) => String(song.id) === String(track.id)) as
              | Track
              | undefined)
          : undefined
        const coverUrl = getUsableTrackCoverUrl(hydrated)
        if (coverUrl) {
          const repairedTrack = {
            ...currentTrack.value,
            al: { ...hydrated?.al, ...currentTrack.value?.al, picUrl: coverUrl },
            album: { ...hydrated?.album, ...currentTrack.value?.album, picUrl: coverUrl },
            picUrl: coverUrl
          } as Track
          currentTrack.value = repairedTrack
          pic.value = buildNeteaseImageUrl(coverUrl, 512)
          await updateMediaSessionMetaData(repairedTrack, revision)
          return
        }
      } catch (error) {
        console.warn('[Player] 补取当前歌曲封面失败：', error)
      }

      if (isTrackLoadCurrent(revision, track)) scheduleCoverRetry(revision)
    }

    const scheduleCoverRetry = (revision: number): void => {
      if (coverRetryTimer !== null) return
      if (coverRetryAttempts >= COVER_RETRY_DELAYS_MS.length) {
        if (revision === trackLoadRevision) pic.value = 'atom://get-default-pic'
        return
      }
      coverRetryTimer = window.setTimeout(() => {
        coverRetryTimer = null
        void recoverCurrentTrackCover(revision)
      }, COVER_RETRY_DELAYS_MS[coverRetryAttempts])
    }

    const resetPlayer = (resetBiq = true) => {
      cancelQualitySwitch()
      trackLookupController?.abort()
      playbackRecovery.value = { phase: 'idle', attempt: 0 }
      stopPlaybackHealthWatchdog()
      playbackWanted = false
      playing.value = false
      clearMetadataListener()
      cancelDurationProbe?.()
      audioNodes.audio?.pause()
      audioNodes.audio?.removeAttribute('src')
      audioNodes.audio?.load()
      clearCoverRetryTimer()
      coverRetryAttempts = 0
      mediaArtworkUrls.clear()
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = null
      trackLoadRevision += 1
      list.value = []
      _playNextList.value = []
      playingNext.value = false
      enabled.value = false
      stateStore.showLyrics = false
      playlistSource.value = { type: 'album', id: 0 }
      currentTrackIndex.value = 0
      currentTrack.value = null
      neteasePlaybackClock.suspend()
      neteaseSessionListenedSeconds = 0
      neteaseSessionCommittedSeconds = 0
      neteaseSessionStartedAt = 0
      neteaseSessionCommittedAt = 0
      neteaseSessionId = ''
      neteaseSessionAccountId = 'anonymous'
      neteaseSessionSlices = []
      setProvisionalNeteaseListen()
      progress.value = 0
      _progress.value = 0
      _shuffleList.value = []
      _list.value = []
      isPersonalFM.value = false
      lyrics.value = []
      chorusStartTime.value = 0
      chorus.value = 0
      if (pic.value.startsWith('blob:')) {
        URL.revokeObjectURL(pic.value)
      }

      pic.value = ''

      if (resetBiq) {
        volume.value = 1
        _shuffle.value = false
        repeatMode.value = 'off'
        for (const key in biquadParams) {
          biquadParams[key] = 0
        }
      }
    }

    const buildOsdFallbackTrackInfo = () => {
      const track = currentTrack.value
      const artists = track?.artists ?? track?.ar ?? []
      const artistText = artists
        .map((artist: { name?: string }) => artist?.name)
        .filter(Boolean)
        .join(' / ')
      const titleText = track?.name || '听你想听的音乐'

      return {
        isFallbackTrackInfo: !lyrics.value.length,
        fallbackTrackText: artistText ? `${artistText} - ${titleText}` : titleText
      }
    }

    const ipcCleanups: Array<() => void> = []
    let disposed = false
    const onPlayerIpc = (channel: string, listener: (...args: any[]) => void) => {
      ipcCleanups.push(subscribeMainEvent(channel, listener))
    }

    const handleOsdMessage = (event: MessageEvent) => {
      if (event.data.type === 'init-from-osd') {
        const track = currentTrack.value
        const artists = track?.artists ?? track?.ar ?? []
        const currentTime = audioNodes.audio?.currentTime || 0
        const osdLyrics = _.cloneDeep(lyrics.value)
        const fallbackTrackInfo = buildOsdFallbackTrackInfo()

        if (!osdLyrics.length) {
          osdLyrics[0] = {
            start: 0,
            end: 0,
            lyric: {
              text: fallbackTrackInfo.fallbackTrackText
            }
          }
        }

        window.mainApi?.sendMessage({
          type: 'update-osd-status',
          data: {
            lyrics: toRaw(osdLyrics),
            isFallbackTrackInfo: fallbackTrackInfo.isFallbackTrackInfo,
            fallbackTrackText: fallbackTrackInfo.fallbackTrackText,
            line: [currentIndex.value, currentTime],
            playing: playing.value,
            seek: currentTime,
            rate: playbackRate.value,
            lyricOffset: [lyricOffset.value, currentTime],
            title: track
              ? `${artists[0]?.name || '未知歌手'} - ${track.name}`
              : '听你想听的音乐',
            isLiked: isLiked.value,
            pic: pic.value
          }
        })
      } else if (event.data.type === 'get-seek') {
        window.mainApi?.sendMessage({
          type: 'update-osd-status',
          data: {
            seek: audioNodes.audio?.currentTime || 0,
            syncGuard: event.data.source === 'osd-sync-guard'
          }
        })
      }
    }

    const handleIpcRenderer = () => {
      window.addEventListener('message', handleOsdMessage)

      ipcCleanups.push(
        watch(currentIndex, (value) => {
          if (!osdLyricStore.show) return
          window.mainApi?.sendMessage({
            type: 'update-osd-status',
            data: { line: [value, audioNodes.audio?.currentTime || 0] }
          })
        })
      )

      ipcCleanups.push(
        watch(backRate, (value) => {
          if (osdLyricStore.show)
            window.mainApi?.sendMessage({
              type: 'update-osd-status',
              data: { rate: value }
            })
        })
      )

      ipcCleanups.push(
        watch(lyrics, (value) => {
          if (osdLyricStore.show) {
            const newLyric = _.cloneDeep(value)
            const fallbackTrackInfo = buildOsdFallbackTrackInfo()

            if (!newLyric.length) {
              newLyric[0] = {
                start: 0,
                end: 0,
                lyric: {
                  text: fallbackTrackInfo.fallbackTrackText
                }
              }
            }

            const currentTime = audioNodes.audio?.currentTime || 0
            window.mainApi?.sendMessage({
              type: 'update-osd-status',
              data: {
                lyrics: toRaw(newLyric),
                isFallbackTrackInfo: fallbackTrackInfo.isFallbackTrackInfo,
                fallbackTrackText: fallbackTrackInfo.fallbackTrackText,
                // 歌词与当前行/seek 必须原子同步。否则换歌时 OSD sync guard 可能拿
                // 上一首歌的时间锚点去计算新歌词，短暂把新歌词误判为“已播放”。
                line: [currentIndex.value, currentTime],
                seek: currentTime
              }
            })
          }
        })
      )

      ipcCleanups.push(
        watch(
          () => osdLyricStore.show,
          (value) => {
            if (!value) window.mainApi?.closeMessagePort()
          }
        )
      )

      onPlayerIpc('resume', async () => {
        if (!currentTrack.value) return
        const trackId = currentTrack.value.id
        const savedProgress = _progress.value
        const shouldResume = playbackWanted

        // replaceCurrentTrack(..., false) 会重新解析音源，并通过 getTrackSource()
        // 恢复 atom:// 主进程代理。不要再把原始 HTTP(S) URL 写回 <audio>.src。
        const replaced = await replaceCurrentTrack(trackId, shouldResume, savedProgress)
        if (replaced && currentTrack.value?.id === trackId) {
          seek.value = savedProgress
        }
      })

      onPlayerIpc('play-from-osd', () => {
        playOrPause()
      })

      onPlayerIpc('play', () => {
        if (
          document.activeElement?.tagName === 'INPUT' ||
          document.activeElement?.classList?.contains('comment-input')
        ) {
          return
        }
        playOrPause()
      })
      onPlayerIpc('previous', () => {
        if (!isPersonalFM.value) playPrev()
        else moveToFMTrash()
      })
      onPlayerIpc('next', () => _playNextTrack(isPersonalFM.value))
      onPlayerIpc('repeat', (_: any, value: string) => {
        repeatMode.value = value
      })
      onPlayerIpc('repeat-shuffle', (_: any, value: boolean) => {
        shuffle.value = value
      })
      onPlayerIpc('like', () => {
        if (!currentTrack.value) return
        if (currentTrack.value?.type === 'stream') {
          const op = currentTrack.value.starred ? 'unstar' : 'star'
          likeAStreamTrack(op, currentTrack.value)
        } else if (currentTrack.value?.matched) {
          likeATrack(currentTrack.value.id)
        }
      })
      onPlayerIpc('fm-trash', () => {
        moveToFMTrash()
      })
      onPlayerIpc('setPosition', (_: any, value: number) => {
        seek.value = value
      })
      onPlayerIpc('increaseVolume', () => {
        if (volume.value + 0.1 >= 1) return (volume.value = 1)
        volume.value += 0.1
      })
      onPlayerIpc('decreaseVolume', () => {
        if (volume.value - 0.1 <= 0) return (volume.value = 0)
        volume.value -= 0.1
      })
    }

    const initMediaSession = () => {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.setActionHandler('play', () => {
          play()
          playing.value = true
        })
        navigator.mediaSession.setActionHandler('pause', () => {
          pause()
          playing.value = false
        })
        navigator.mediaSession.setActionHandler('previoustrack', () => {
          if (!isPersonalFM.value) playPrev()
          else moveToFMTrash()
        })
        navigator.mediaSession.setActionHandler('nexttrack', () =>
          _playNextTrack(isPersonalFM.value)
        )
        navigator.mediaSession.setActionHandler('stop', () => {
          pause()
          playing.value = false
        })
        navigator.mediaSession.setActionHandler('seekto', (event) => {
          seek.value = event.seekTime!
        })
        navigator.mediaSession.setActionHandler('seekbackward', (event) => {
          seek.value -= event.seekOffset || 10
        })
        navigator.mediaSession.setActionHandler('seekforward', (event) => {
          seek.value += event.seekOffset || 10
        })
        navigator.mediaSession.setPositionState({
          duration: currentTrackDuration.value,
          playbackRate: playbackRate.value,
          position: seek.value > currentTrackDuration.value ? 0 : seek.value
        })
      }
    }

    const loadPersonalFMNextTrack = () => {
      if (_personalFMLoading.value) {
        return [false, { id: 0 }]
      }
      _personalFMLoading.value = true
      return personalFM()
        .then((result: any) => {
          if (!Array.isArray(result?.data) || !result.data.length) {
            _personalFMNextTrack.value = { id: 0 }
            _personalFMLoading.value = false
            return [false, _personalFMNextTrack.value]
          } else {
            _personalFMNextTrack.value = result.data[0]
            // 缓存下一首歌，待处理
          }
          _personalFMLoading.value = false
          return [true, _personalFMNextTrack.value]
        })
        .catch(() => {
          _personalFMNextTrack.value = { id: 0 }
          _personalFMLoading.value = false
          return [false, _personalFMNextTrack.value]
        })
    }

    const playNextFMTrack = async () => {
      if (_personalFMLoading.value) return false

      isPersonalFM.value = true
      if (!_personalFMNextTrack.value?.id) {
        _personalFMLoading.value = true
        let result: any = null
        let retryCount = 5
        for (; retryCount >= 0; retryCount--) {
          result = await personalFM().catch(() => null)
          if (!result) {
            _personalFMLoading.value = false
            showToast(t('player.getFMTimeout'))
            return false
          }
          if (result.data?.length > 0) {
            break
          } else if (retryCount > 0) {
            await delay(1000)
          }
        }
        _personalFMLoading.value = false
        if (retryCount < 0) {
          showToast(t('player.getFMOverCount'))
          return false
        }
        _personalFMTrack.value = result.data[0]
      } else {
        if (
          _personalFMNextTrack.value &&
          _personalFMNextTrack.value.id === _personalFMTrack.value.id
        ) {
          return false
        }
        _personalFMTrack.value = _personalFMNextTrack.value
      }
      if (isPersonalFM.value && _personalFMTrack.value) {
        replaceCurrentTrack(_personalFMTrack.value.id)
      }
      loadPersonalFMNextTrack()
      return true
    }

    const personalFMTrack = computed(() => _personalFMTrack.value)
    const personalFMNextTrack = computed(() => _personalFMNextTrack.value)

    const playPersonalFM = () => {
      isPersonalFM.value = true
      if (!enabled.value) enabled.value = true
      if (currentTrack.value?.id !== _personalFMTrack.value.id) {
        playlistSource.value.type = 'personalFM'
        playlistSource.value.id = _personalFMTrack.value.id
        replaceCurrentTrack(_personalFMTrack.value.id, true)
      } else {
        playOrPause()
      }
    }

    const moveToFMTrash = async () => {
      isPersonalFM.value = true
      const id = _personalFMTrack.value.id
      if (await playNextFMTrack()) {
        fmTrash(id)
      }
    }

    const clearPlayNextList = () => {
      _playNextList.value = []
    }

    const smoothGain = async (to: number, duration: number) => {
      if (!audioNodes.audioContext || !audioNodes.masterGain) return
      const now = audioNodes.audioContext.currentTime
      audioNodes.masterGain?.gain.cancelAndHoldAtTime(now)

      if (audioNodes.audioContext.state === 'running') {
        audioNodes.masterGain?.gain.linearRampToValueAtTime(to, now + duration)
        await delay(duration * 1000)
      } else {
        audioNodes.masterGain?.gain.setValueAtTime(to, now)
      }
    }

    const formatTime = (seconds: number) => {
      const minutes = Math.floor(seconds / 60)
      const remainingSeconds = seconds % 60
      const formattedMinutes = minutes.toString().padStart(2, '0')
      const formattedSeconds = remainingSeconds.toFixed(3).padStart(6, '0')
      return `[${formattedMinutes}:${formattedSeconds}]`
    }

    if (typeof window !== 'undefined') {
      window.vutronmusic = {
        get progress() {
          return audioNodes.audio?.currentTime || 0
        },
        get playing() {
          return playing.value
        },
        get volume() {
          return volume.value
        },
        get currentTrack() {
          return toRaw(currentTrack.value || {})
        },
        get isLiked() {
          return isLiked.value
        },
        get repeatMode() {
          return repeatMode.value
        },
        get media() {
          const audio = audioNodes.audio
          const bufferedEnd =
            audio && audio.buffered.length > 0
              ? audio.buffered.end(audio.buffered.length - 1)
              : 0

          return {
            paused: audio?.paused ?? true,
            ended: audio?.ended ?? false,
            readyState: audio?.readyState ?? 0,
            networkState: audio?.networkState ?? 0,
            duration:
              audio && Number.isFinite(audio.duration) ? Number(audio.duration.toFixed(2)) : null,
            bufferedEnd: Number(bufferedEnd.toFixed(2)),
            bufferedAhead: Number(getBufferedAheadSeconds(audio).toFixed(2)),
            contextState: audioNodes.audioContext?.state || 'unavailable',
            sampleRate: audioNodes.audioContext?.sampleRate || 0,
            baseLatencyMs: Number(((audioNodes.audioContext?.baseLatency || 0) * 1000).toFixed(2)),
            outputLatencyMs: Number(((audioNodes.audioContext?.outputLatency || 0) * 1000).toFixed(2)),
            pitchProcessorActive: audioNodes.soundtouch !== null,
            waitingCount: playbackWaitingCount,
            stalledEventCount: playbackStalledEventCount,
            maxWatchdogDelayMs: Math.round(playbackHealthMaxCheckDelayMs),
            rendererLoopDelayCount,
            rendererLoopMaxDelayMs: Math.round(rendererLoopMaxDelayMs),
            backgroundTimerDelayCount,
            backgroundTimerMaxDelayMs: Math.round(backgroundTimerMaxDelayMs),
            recentEvents: recentMediaEvents.map((event) => ({ ...event })),
            lastEvent: playbackHealthLastEvent,
            lastEventAt: new Date(playbackHealthLastEventAt).toISOString(),
            stalledForMs:
              audio && playing.value && !audio.paused
                ? Math.max(0, Date.now() - playbackHealthLastAdvanceAt)
                : 0,
            stallCount: playbackHealthStallCount,
            loadRevision: trackLoadRevision,
            mediaLoadRevision,
            sourceRetryCount: playbackSourceRetryCount,
            consecutivePlaybackFailures,
            recoveryCount: playbackStallRecoveryCount,
            recoveryInFlight: playbackHealthRecoveryInFlight
          }
        },
        get lyric() {
          const hasTLyric = lyrics.value.some((lrc) => lrc.tlyric && lrc.tlyric.text.trim() !== '')
          const hasRLyric = lyrics.value.some((lrc) => lrc.rlyric && lrc.rlyric.text.trim() !== '')

          const result = {
            lrc: lyrics.value.map((lrc) => `${formatTime(lrc.start)}${lrc.lyric.text}`).join('\n'),
            tlyric: hasTLyric
              ? lyrics.value
                  .filter((lrc) => lrc.tlyric)
                  .map((lrc) => `${formatTime(lrc.start)}${lrc.tlyric?.text}`)
                  .join('\n')
              : '',
            romalrc: hasRLyric
              ? lyrics.value
                  .filter((lrc) => lrc.rlyric)
                  .map((lrc) => `${formatTime(lrc.start)}${lrc.rlyric?.text}`)
                  .join('\n')
              : ''
          }
          return result
        }
      }
    }

    const retryPendingNeteaseListen = (): void => {
      neteaseDailyUpload.check()
      const accountId = currentNeteaseAccountId()
      setActiveNeteaseListenAccount(accountId)
      if (accountId !== 'anonymous' && hasPendingNeteaseListenEntries(accountId)) {
        void retryNeteaseScrobbleOutbox()
      }
    }

    watch(
      () => dataStore.user?.userId,
      (userId, previousUserId) => {
        const nextAccountId = String(userId || 'anonymous')
        const previousAccountId = String(previousUserId || 'anonymous')
        if (nextAccountId !== previousAccountId) {
          neteasePauseUpload.cancel()
          // Preserve already eligible old-account playback locally BEFORE
          // resetting the session. Never upload it with the new account cookie.
          if (currentTrack.value && neteaseSessionAccountId === previousAccountId) {
            commitNeteaseSessionProgress(currentTrack.value, { allowPreviousAccount: true })
          }
          // Cookie 已经随账号切换，不能再把旧会话提交到新账号。已落账片段保留在旧账号
          // 的独立队列中；当前歌曲从切换时刻开始建立一个全新的账号会话。
          neteasePlaybackClock.suspend()
          neteaseSessionListenedSeconds = 0
          neteaseSessionCommittedSeconds = 0
          neteaseSessionStartedAt = 0
          neteaseSessionCommittedAt = 0
          neteaseSessionId = createNeteaseSessionId()
          neteaseSessionAccountId = nextAccountId
          neteaseSessionSlices = []
          setProvisionalNeteaseListen()
          resumeNeteasePlaybackClock()
          flushNeteaseListenLedger(true)
        }
        retryPendingNeteaseListen()
      },
      { flush: 'post' }
    )

    onMounted(async () => {
      // Restore the independent disk mirror BEFORE sending any pending records.
      await recoverNeteaseListenLedgerBackup()
      if (disposed) return
      await Promise.all([fetchLocalMusic(), fetchStreamMusic()])
      await nextTick()
      if (disposed) return
      await setupAudioNode()
      if (disposed) {
        destroAudioNode()
        return
      }
      playing.value = false
      title.value = 'VutronMusic'
      handleIpcRenderer()
      initMediaSession()
      neteaseDailyUpload.start()
      retryPendingNeteaseListen()
      window.addEventListener('online', retryPendingNeteaseListen)
      window.addEventListener('pagehide', persistCurrentNeteaseListenOnExit)
      window.addEventListener('beforeunload', persistCurrentNeteaseListenOnExit)
      neteaseRetryTimer = window.setInterval(
        retryPendingNeteaseListen,
        NETEASE_RETRY_POLL_MS
      )
      if (enabled.value) {
        if (currentTrack.value?.type === 'stream') {
          if (
            !streamMusicStore.loginedServices.length ||
            !streamMusicStore.loginedServices
              .map((s) => s.name)
              .includes(currentTrack.value.source as serviceName)
          ) {
            resetPlayer(false)
            return
          }
        }
        replaceCurrentTrack(currentTrack.value!.id, false).then(() => {
          if (disposed) return
          playDiscordPresence(currentTrack.value!, audioNodes.audio!.currentTime)
          setTimeout(() => {
            window.mainApi?.send('updatePlayerState', {
              playing: playing.value,
              progress: audioNodes.audio?.currentTime || 0,
              isPersonalFM: isPersonalFM.value,
              like: isLiked.value,
              repeatMode: repeatMode.value,
              shuffle: shuffle.value
            })
          })
        })
      }
      if (
        _personalFMTrack.value.id === 0 ||
        _personalFMNextTrack.value.id === 0 ||
        _personalFMTrack.value.id === _personalFMNextTrack.value.id
      ) {
        personalFM()
          .then((result: any) => {
            if (disposed) return
            const tracks = Array.isArray(result?.data) ? result.data : []
            if (!tracks.length) return
            _personalFMTrack.value = tracks[0] ?? { id: 0 }
            _personalFMNextTrack.value = tracks[1] ?? { id: 0 }
          })
          .catch((error) => {
            console.warn('[Player] 初始化私人 FM 失败：', error)
          })
      }
    })

    /**
     * BrowserWindow teardown does not guarantee Vue's onBeforeUnmount hook.
     * Make the last local commit synchronous; do not start new network I/O
     * during page unload. The recovered outbox is retried after restart.
     */
    const persistCurrentNeteaseListenOnExit = (): void => {
      if (currentTrack.value) {
        commitNeteaseSessionProgress(currentTrack.value)
      }
      flushNeteaseListenLedger(true)
    }

    onBeforeUnmount(() => {
      disposed = true
      window.removeEventListener('message', handleOsdMessage)
      for (const cleanup of ipcCleanups.splice(0).reverse()) cleanup()
      if ('mediaSession' in navigator) {
        for (const action of [
          'play', 'pause', 'previoustrack', 'nexttrack', 'stop', 'seekto',
          'seekbackward', 'seekforward'
        ] as const) {
          navigator.mediaSession.setActionHandler(action, null)
        }
        navigator.mediaSession.metadata = null
      }
      window.mainApi?.closeMessagePort()
      neteaseDailyUpload.stop()
      neteasePauseUpload.cancel()
      clearCoverRetryTimer()
      if (currentTrack.value) {
        void scrobbleNetease(
          currentTrack.value,
          audioNodes.audio?.currentTime || seek.value
        )
      }
      // scrobbleNetease 会在首个 await 前把有效 session 写入账本；必须随后强制落盘。
      flushNeteaseListenLedger(true)
      window.removeEventListener('online', retryPendingNeteaseListen)
      window.removeEventListener('pagehide', persistCurrentNeteaseListenOnExit)
      window.removeEventListener('beforeunload', persistCurrentNeteaseListenOnExit)
      if (neteaseRetryTimer !== null) {
        window.clearInterval(neteaseRetryTimer)
        neteaseRetryTimer = null
      }
      trackLoadRevision += 1
      cancelQualitySwitch()
      trackLookupController?.abort()
      cancelDurationProbe?.()
      stopPlaybackHealthWatchdog()
      registerSleepTimerPauseHandler(null)
      progress.value = audioNodes.audio?.currentTime || 0
      if (pic.value.startsWith('blob:')) URL.revokeObjectURL(pic.value)
      mediaArtworkUrls.clear()
      destroAudioNode()
    })

    return {
      playing,
      enabled,
      progress,
      seek,
      pic,
      chorus,
      backRate,
      playbackRate,
      pitch,
      repeatMode,
      title,
      shuffle,
      lyricOffset,
      globalLyricOffset,
      volume,
      volumeBeforeMuted,
      _list,
      _shuffleList,
      _shuffle,
      _playNextList,
      list,
      currentTrack,
      isPersonalFM,
      source,
      currentTrackIndex,
      currentIndex,
      currentLyric,
      currentTrackDuration,
      outputDevice,
      biquadParams,
      biquadUser,
      convolverParams,
      listeningAccountId,
      isCurrentMediaPlaying,
      isLiked,
      isLocalList,
      lyrics,
      noLyric,
      personalFMTrack,
      personalFMNextTrack,
      playlistSource,
      fadeDuration,
      syncCurrentNeteaseListenCheckpoint,
      replayHistoricalNeteaseListens,
      setConvolver,
      setGlobalLyricOffset,
      replacePlaylist,
      playPrev,
      _playNextTrack,
      clearPlayNextList,
      updateLocalID2OnlineID,
      playOrPause,
      resetPlayer,
      setDevice,
      switchRepeatMode,
      addTrackToPlayNext,
      heartModeQueueStart,
      playingNext,
      updateHeartModeQueue,
      playQueuedHeartModeTrack,
      playPersonalFM,
      playNextFMTrack,
      moveToFMTrash,
      switchAudioQuality,
      qualitySwitch,
      playbackRecovery
    }
  },
  {
    persist: {
      // Rebuilt on every track load; broadcasting word arrays on each line change retains native StorageEvents.
      omit: ['pic', 'title', 'outputDevice', 'globalLyricOffset', 'pitch', 'lyrics', 'currentIndex', 'playbackRecovery', 'qualitySwitch']
    }
  }
)
