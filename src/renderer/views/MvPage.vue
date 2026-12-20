<template>
  <div class="mv-page" :style="mainStyle">
    <div class="left">
      <div class="current-video">
        <div class="video">
          <video ref="videoPlayer" class="plyr"></video>
          <div v-if="loading || loadError" class="video-status" role="status">
            <p>{{ loading ? t('library.videos.loading') : loadError }}</p>
            <button v-if="!loading" type="button" @click="loadData">{{
              t('library.videos.retry')
            }}</button>
          </div>
        </div>
        <div class="video-info">
          <div class="title">
            <router-link v-if="mv.data.artistId" :to="`/artist/${mv.data.artistId}`">{{
              mv.data.artistName
            }}</router-link>
            <router-link v-else-if="mv.data.creatorId" :to="`/user/${mv.data.creatorId}`">{{
              mv.data.artistName
            }}</router-link>
            <span v-else>{{ mv.data.artistName }}</span>
            -
            {{ mv.data.name }}
          </div>
          <div class="desc">{{ mv.data.desc }}</div>
          <div class="info">
            <span>{{ t('mv.publishTime', { time: mv.data.publishTime }) }}</span>
            <span>{{ t('mv.playCount', { count: formatPlayCount(mv.data.playCount) }) }}</span>
          </div>
          <div class="video-actions">
            <button
              type="button"
              class="video-action rainbow-web-tab rainbow-web-tab-1"
              :class="{ active: mv.data.liked }"
              :aria-pressed="!!mv.data.liked"
              :aria-label="t(mv.data.liked ? 'mv.unlike' : 'mv.like')"
              :title="t(mv.data.liked ? 'mv.unlike' : 'mv.like')"
              :aria-busy="actionPending === 'like' || !likesReady"
              :disabled="!!actionPending || loading || !!loadError || !likesReady"
              @click="handleLikeMv"
            >
              <SvgIcon :icon-class="mv.data.liked ? 'liked' : 'like'" />
              <span>{{ t(mv.data.liked ? 'mv.liked' : 'mv.like') }}</span>
              <span class="action-count">{{ likesReady ? mv.data.likedCount || 0 : '—' }}</span>
            </button>
            <button
              type="button"
              class="video-action rainbow-web-tab rainbow-web-tab-3"
              :class="{ active: mv.data.subed }"
              :aria-pressed="!!mv.data.subed"
              :aria-label="t(mv.data.subed ? 'mv.uncollect' : 'mv.collect')"
              :title="t(mv.data.subed ? 'mv.uncollect' : 'mv.collect')"
              :aria-busy="actionPending === 'sub'"
              :disabled="!!actionPending || loading || !!loadError"
              @click="handleSubMv"
            >
              <SvgIcon :icon-class="mv.data.subed ? 'collected' : 'collect'" />
              <span>{{ t(mv.data.subed ? 'mv.collected' : 'mv.collect') }}</span>
              <span class="action-count">{{ mv.data.subCount || 0 }}</span>
            </button>
            <select
              v-if="sources.length > 1"
              class="video-quality"
              :aria-label="t('mv.quality')"
              :value="resolution"
              @change="changeResolution"
            >
              <option v-for="item in sources" :key="item.size" :value="item.size"
                >{{ item.size }}p</option
              >
            </select>
            <button v-if="infoFailed" class="video-retry" type="button" @click="retryLikes">{{
              t('mv.retryLikes')
            }}</button>
          </div>
        </div>
      </div>
    </div>
    <div class="right">
      <Comment
        v-if="mv.data.id && !loading && !loadError"
        :id="mv.data.id"
        :key="`${kind}:${mv.data.id}`"
        :type="kind"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, inject, onBeforeUnmount, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { likeAMV, subAMV, subAVideo, mvDetailInfo, videoDetailInfo } from '../api/mv'
import { VIDEO_SPEEDS, readVideoState, saveVideoState } from '../utils/videoPreferences'
import { loadVideoPlayback, type VideoSource } from '../services/videoPlayback'
import { videoIdentity } from '../utils/videoCollection'
import { tricklingProgress } from '../utils/tricklingProgress'
import { usePlayerStore } from '../store/player'
import { useDataStore } from '../store/data'
import { storeToRefs } from 'pinia'
import { formatPlayCount } from '../utils'
import SvgIcon from '../components/SvgIcon.vue'
import Comment from '../components/CommentPage.vue'
import '../assets/css/plyr.css'
import Plyr from 'plyr'
import { isAccountLoggedIn } from '../utils/auth'
import { useI18n } from 'vue-i18n'
import { useNormalStateStore } from '../store/state'

const mv = ref<{ data: Record<string, any> }>({ data: {} })
const videoPlayer = ref<HTMLVideoElement>()
let player: Plyr | undefined
let loadVersion = 0
const loading = ref(false)
const loadError = ref('')
const actionPending = ref('')
const route = useRoute()
const kind = computed(() => videoIdentity({ id: route.params.id, type: route.query.type }).kind)
const hasCustomTitleBar = inject('hasCustomTitleBar', ref(true))
const mainStyle = computed(() => ({
  height: `calc(100vh - ${hasCustomTitleBar.value ? 84 : 64}px)`
}))
const playerStore = usePlayerStore()
const { playing, volume } = storeToRefs(playerStore)
const dataStore = useDataStore()
const { liked, user } = storeToRefs(dataStore)
const { showToast } = useNormalStateStore()
const { t } = useI18n()
const updatePadding = inject('updatePadding', (_value: number) => {})

const likesReady = ref(false)
const infoFailed = ref(false)
const sources = ref<VideoSource[]>([])
const resolution = ref(0)
let loadingSources: AbortController | undefined
let releaseMedia: (() => void) | undefined
let account = ''
let preferences = readVideoState(String(user.value.userId || 'anonymous'))
const applyLikes = (result: any, version: number) => {
  if (version !== loadVersion) return
  likesReady.value = !!result
  infoFailed.value = !result
  if (result) {
    mv.value.data.liked = !!result.liked
    mv.value.data.likedCount = Number(result.likedCount) || 0
  }
}
const retryLikes = async () => {
  const version = loadVersion
  infoFailed.value = false
  const result = await (kind.value === 'mv'
    ? mvDetailInfo(Number(mv.value.data.id))
    : videoDetailInfo(mv.value.data.id))
  applyLikes(result?.code === 200 ? result : null, version)
}
const startVideo = (source: VideoSource, at: number, autoplay: boolean) => {
  if (!player) return
  releaseMedia?.()
  const key = kind.value + ':' + mv.value.data.id
  resolution.value = source.size
  player.autoplay = autoplay
  player.source = {
    type: 'video',
    title: mv.value.data.name,
    sources: [source],
    poster: (mv.value.data.cover || '').replace(/^http:/, 'https:')
  }
  const media = player.elements.container?.querySelector('video')
  if (!media) return
  const owner = account
  const state = preferences
  const events = new AbortController()
  const options = { signal: events.signal }
  let restored = false
  let last = 0
  const save = () => {
    if (!restored) return
    last = Date.now()
    saveVideoState(owner, state, key, media.ended ? 0 : media.currentTime, media.duration)
  }
  const restore = () => {
    if (at >= 0 && at < media.duration - 1) media.currentTime = at
    if (player) player.speed = state.speed
    restored = true
  }
  if (media.readyState >= 1) restore()
  else media.addEventListener('loadedmetadata', restore, { ...options, once: true })
  media.addEventListener(
    'timeupdate',
    () => {
      if (Date.now() - last > 5000) save()
    },
    options
  )
  media.addEventListener(
    'ratechange',
    () => {
      if (restored && VIDEO_SPEEDS.includes(media.playbackRate)) {
        state.speed = media.playbackRate
        save()
      }
    },
    options
  )
  for (const name of ['pause', 'ended', 'seeked']) media.addEventListener(name, save, options)
  releaseMedia = () => {
    save()
    events.abort()
    releaseMedia = undefined
  }
}
const changeResolution = (event: Event) => {
  const target = sources.value.find(
    (item) => item.size === Number((event.target as HTMLSelectElement).value)
  )
  if (!player || !target) return
  preferences.quality = target.size
  startVideo(target, player.currentTime, !player.paused)
}
const loadData = async () => {
  releaseMedia?.()
  loadingSources?.abort()
  const controller = new AbortController()
  loadingSources = controller
  account = String(user.value.userId || 'anonymous')
  preferences = readVideoState(account)
  likesReady.value = false
  infoFailed.value = false
  sources.value = []
  const version = ++loadVersion
  const id = String(route.params.id || '')
  const type = kind.value
  loading.value = true
  loadError.value = ''
  mv.value = { data: {} }
  player?.pause()
  const media = player?.elements.container?.querySelector('video')
  if (media) {
    media.removeAttribute('src')
    media.querySelectorAll('source').forEach((source) => source.remove())
    media.load()
  }
  tricklingProgress.start()
  try {
    const result = await loadVideoPlayback(id, type, preferences.quality, controller.signal)
    if (version !== loadVersion || !player) return
    const subscribed = liked.value.mvs.some((item) => videoIdentity(item).key === `${type}:${id}`)
    mv.value = { data: { ...result.data, subed: subscribed || result.data.subed } }
    sources.value = result.sources.slice(0, 1)
    startVideo(
      result.sources[0],
      preferences.positions[type + ':' + id] || 0,
      route.query.autoplay === 'true'
    )
    void result.info.then((info) => applyLikes(info, version))
    for (const job of result.qualities) {
      void job.then((batch) => {
        if (version !== loadVersion) return
        for (const item of batch)
          if (!sources.value.some((s) => s.size === item.size)) sources.value.push(item)
        sources.value.sort((a, b) => b.size - a.size)
      })
    }
  } catch {
    if (version === loadVersion) loadError.value = t('library.videos.unavailable')
  } finally {
    if (version === loadVersion) {
      loading.value = false
      tricklingProgress.done()
    }
  }
}

const updateAction = async (action: 'like' | 'sub') => {
  if (!isAccountLoggedIn()) {
    showToast(t('toast.needToLogin'))
    return
  }
  if (actionPending.value || loading.value || loadError.value) return
  const version = loadVersion
  const accountId = user.value.userId
  const data = mv.value.data
  const type = kind.value
  const enabled = !(action === 'like' ? data.liked : data.subed)
  actionPending.value = action
  try {
    const result =
      action === 'like'
        ? await likeAMV({ id: data.id, type: type === 'mv' ? 1 : 5, t: enabled ? 1 : 0 })
        : type === 'mv'
          ? await subAMV({ mvid: Number(data.id), t: enabled ? 1 : 0 })
          : await subAVideo(data.id, enabled ? 1 : 0)
    if (user.value.userId !== accountId) return
    if (result?.code !== 200) {
      showToast(t('library.videos.actionFailed'))
      return
    }
    if (action === 'sub')
      dataStore.updateLikedVideo(
        {
          id: data.id,
          type,
          name: data.name,
          artistName: data.artistName,
          artistId: data.artistId,
          creator: data.creatorId ? [{ userId: data.creatorId, userName: data.artistName }] : [],
          cover: data.cover
        },
        enabled
      )
    if (version !== loadVersion) return
    if (action === 'like') {
      data.liked = enabled
      data.likedCount = Math.max(0, data.likedCount + (enabled ? 1 : -1))
    } else {
      data.subed = enabled
      data.subCount = Math.max(0, data.subCount + (enabled ? 1 : -1))
    }
  } finally {
    actionPending.value = ''
  }
}
const handleLikeMv = () => updateAction('like')
const handleSubMv = () => updateAction('sub')

watch(
  () => [route.params.id, route.query.type, user.value.userId],
  () => {
    if (player) void loadData()
  }
)
onMounted(() => {
  updatePadding(0)
  player = new Plyr(videoPlayer.value!, {
    settings: ['speed'],
    storage: { enabled: false },
    autoplay: route.query.autoplay === 'true',
    speed: { selected: preferences.speed, options: VIDEO_SPEEDS }
  })
  player.volume = volume.value
  player.on('playing', () => {
    if (playing.value) playerStore.playOrPause()
  })
  player.on('error', () => {
    if (!loading.value) loadError.value = t('library.videos.unavailable')
  })
  void loadData()
})
onBeforeUnmount(() => {
  loadVersion++
  loadingSources?.abort()
  releaseMedia?.()
  player?.destroy()
  player = undefined
  tricklingProgress.done()
  updatePadding(96)
})
</script>

<style lang="scss" scoped>
.mv-page {
  width: 100%;
  display: flex;
}

.left {
  width: 56%;
  max-height: 100vh;
  overflow-y: auto;
  scrollbar-width: none;
}

.current-video {
  width: 100%;
}

.video {
  position: relative;
  --plyr-color-main: var(--color-primary);
  --plyr-control-radius: 8px;
  aspect-ratio: 16 / 9;
  border-radius: 12px;
  background: transparent;
  overflow: hidden;
  max-height: 100vh;
}

.video-info {
  margin-top: 20px;
  color: var(--color-text);

  .title {
    font-size: 24px;
    font-weight: 600;
  }

  .desc {
    margin-top: 12px;
    font-size: 15px;
    opacity: 0.88;
    max-height: 32vh;
    overflow-y: auto;
    scrollbar-width: none;
  }

  .info {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
    font-size: 13px;
    line-height: 1.5;
    opacity: 0.68;
    margin-top: 12px;
  }
}

.buttons {
  display: inline-block;
  margin-left: 10px;
  .button {
    display: inline-block;
    padding: 0 8px;
  }
  .svg-icon {
    height: 18px;
    width: 18px;
    color: var(--color-primary);
  }
}

.right {
  width: 44%;
  padding: 0 0 10px 4vw;
}

.video-status {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20px;
  text-align: center;
  background: var(--color-secondary-bg);
  color: var(--color-text);
}
.video-status button {
  margin-top: 14px;
  padding: 8px 18px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  color: var(--color-primary);
  cursor: pointer;
}
.video-quality,
.video-retry {
  max-width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  font: inherit;
  font-size: 13px;
  color: var(--color-primary);
  background: var(--color-secondary-bg);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  cursor: pointer;
}
.left,
.right {
  min-width: 0;
  box-sizing: border-box;
}
.video-info {
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .mv-page {
    flex-direction: column;
    overflow-y: auto;
    gap: 18px;
  }
  .mv-page .left,
  .mv-page .right {
    width: 100%;
    max-height: none;
    flex: none;
    padding: 0;
  }
}
.video-action:disabled {
  opacity: 0.4;
  cursor: default;
}

.video-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 18px;
}
.video-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  min-width: 132px;
  padding: 9px 14px;
  box-sizing: border-box;
  border-radius: 10px;
  background: var(--color-secondary-bg);
  box-shadow: inset 0 -2px var(--color-border);
  color: var(--color-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
}
.video-action .svg-icon {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
}
.video-action:hover:not(:disabled),
.video-action.active {
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 12%, var(--color-secondary-bg));
}
.video-action.active {
  box-shadow: inset 0 -3px var(--color-primary);
}
.video-action:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
}
.action-count {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
</style>
