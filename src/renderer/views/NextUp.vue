<template>
  <div class="next-tracks">
    <h1>{{ $t('next.nowPlaying') }}</h1>
    <TrackList
      :id="playlistSource.id"
      :items="[currentTrack!]"
      :type="playlistSource.type"
      :colunm-number="1"
      :show-service="true"
      :show-position="false"
      :dbclick-enable="false"
      :is-end="false"
      :enable-virtual-scroll="false"
    />

    <h1 v-if="_playNextList.length > 0">
      {{ $t('next.insertPlaying') }}
      <button @click="clearPlayNextList">{{ t('next.clearQueue') }}</button>
    </h1>
    <TrackList
      v-if="tracks.length > 0"
      :id="playlistSource.id"
      :items="playNextTracks"
      :type="playlistSource.type"
      :colunm-number="1"
      :show-service="true"
      :highlight-playing-track="false"
      :show-position="false"
      :extra-context-menu-item="['removeTrackFromInsert']"
      :is-end="filteredTracks.length === 0"
      :enable-virtual-scroll="false"
    />

    <h1 class="next">{{ $t('next.nextPlaying') }}</h1>
    <TrackList
      v-if="filteredTracks.length > 0"
      :id="playlistSource.id"
      :items="filteredTracks"
      :type="playlistSource.type"
      :show-service="true"
      :show-position="true"
      :show-track-position="false"
      :highlight-playing-track="false"
      :colunm-number="1"
      :extra-context-menu-item="['removeTrackFromNext']"
      :is-end="true"
      :enable-virtual-scroll="false"
      :padding-bottom="96"
    />
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, watch } from 'vue'
import TrackList from '../components/VirtualTrackList.vue'
import { usePlayerStore } from '../store/player'
import { useLocalMusicStore } from '../store/localMusic'
import { useStreamMusicStore } from '../store/streamingMusic'
import { storeToRefs } from 'pinia'
import { getTrackDetail } from '../api/track'
import _ from 'lodash'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const playerStore = usePlayerStore()
const localMusicStore = useLocalMusicStore()
const streamMusicStore = useStreamMusicStore()
const { currentTrack, currentTrackIndex, list, _playNextList, playlistSource } =
  storeToRefs(playerStore)
const { localTracks } = storeToRefs(localMusicStore)
const { streamTracks } = storeToRefs(streamMusicStore)

const { clearPlayNextList } = playerStore

const tracks = ref<any[]>([])

/*
 * “接下来播放”最多只展示约 100 首待播歌曲。
 * 这里不使用内部虚拟滚动：三个 TrackList 连续堆叠时，如果每个列表都维护自己的
 * viewport/overflow，会和 App.vue 的 #main 外层滚动形成嵌套滚动，页面滚到底时
 * 最后一行可能停在内部容器裁剪边界上。数量上限很小，直接交给 #main 单层滚动
 * 更稳定，也没有实际性能压力。
 */

const automaticTrackIDs = computed(() =>
  list.value.slice(playerStore.heartModeQueueStart(), currentTrackIndex.value + 100)
)
const tracksByID = computed(() => new Map(tracks.value.map((track) => [track.id, track])))
const orderedTracks = (ids: number[]) => ids.map((id) => tracksByID.value.get(id)).filter(Boolean)

const playNextTracks = computed(() => orderedTracks(_playNextList.value))
const filteredTracks = computed(() => orderedTracks(automaticTrackIDs.value))

let loadRevision = 0
watch(
  () => [...new Set([...automaticTrackIDs.value, ..._playNextList.value])],
  async (ids, _previous, onCleanup) => {
    const revision = ++loadRevision
    const retained = new Set(ids)
    tracks.value = tracks.value.filter((track) => retained.has(track.id))
    const missing = new Set(ids.filter((id) => !tracksByID.value.has(id)))
    if (!missing.size) return

    const local = [
      ...localTracks.value.filter((track) => missing.has(track.id)),
      ..._.flatten(Object.values(streamTracks.value)).filter((track) => missing.has(track.id))
    ]
    for (const track of local) missing.delete(track.id)
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const online = missing.size
        ? ((await getTrackDetail([...missing].join(','), controller.signal))?.songs ?? [])
        : []
      if (revision === loadRevision && !controller.signal.aborted) {
        tracks.value = [
          ...tracks.value,
          ...local,
          ...online.filter((track) => missing.has(track.id))
        ]
      }
    } catch (error) {
      if (!controller.signal.aborted) console.warn('[NextUp] 获取待播歌曲失败', error)
    }
  },
  { immediate: true }
)
</script>

<style lang="scss" scoped>
.next {
  justify-content: flex-start;
}
h1 {
  margin-top: 36px;
  margin-bottom: 18px;
  cursor: default;
  color: var(--color-text);
  display: flex;
  justify-content: space-between;
  button {
    color: var(--color-text);
    border-radius: 8px;
    padding: 0 14px;
    display: flex;
    justify-content: center;
    align-items: center;
    transition: 0.2s;
    opacity: 0.68;
    font-size: 16px;
    font-weight: 500;
    &:hover {
      opacity: 1;
      background: var(--color-secondary-bg);
    }
    &:active {
      opacity: 1;
      transform: scale(0.92);
    }
  }
}
</style>
