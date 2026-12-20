<template>
  <details class="cache-manager" @toggle="toggle">
    <summary>{{ t('cacheManager.title') }}</summary>
    <template v-if="open">
      <input
        v-model.trim="query"
        type="search"
        :placeholder="t('cacheManager.search')"
        :aria-label="t('cacheManager.search')"
      />
      <p v-if="loading" role="status">{{ t('library.videos.loading') }}</p>
      <p v-else-if="error" role="alert"
        >{{ t('cacheManager.error') }}
        <button @click="load">{{ t('playbackInfo.retry') }}</button></p
      >
      <p v-else-if="!filtered.length">{{ t('cacheManager.empty') }}</p>
      <article v-for="song in page" :key="song.id">
        <div>
          <strong>{{ song.name }}</strong>
          <small>
            <b class="audio-quality-accent" :data-quality="song.audioQuality.actual">{{
              song.audioQuality.actual
                ? t('playbackInfo.quality.' + song.audioQuality.actual)
                : t('playbackInfo.qualityUnknownShort')
            }}</b>
            ·
            {{ song.source === 'netease' ? t('playbackInfo.source.netease') : song.source || '—' }}
            · {{ (song.size / 1048576).toFixed(1) }} MiB
          </small>
          <small v-if="!song.managed">{{ t('cacheManager.oldPath') }}</small>
          <small v-else-if="currentTrack?.cache && currentTrack.id === song.id">{{
            t('cacheManager.inUse')
          }}</small>
        </div>
        <div
          v-if="song.managed && !(currentTrack?.cache && currentTrack.id === song.id)"
          class="cache-actions"
        >
          <button type="button" :disabled="!!busy" @click="run(song.id, false)">{{
            t('cacheManager.refresh')
          }}</button>
          <button type="button" :disabled="!!busy" @click="run(song.id, true)">{{
            t(confirmId === song.id ? 'cacheManager.confirm' : 'cacheManager.remove')
          }}</button>
        </div>
      </article>
      <p v-if="busy || status" role="status">{{ t(busy ? 'cacheManager.pending' : status) }}</p>
      <div v-if="filtered.length > limit" class="cache-actions">
        <button :disabled="!index" @click="index--">‹</button>
        {{ index + 1 }} / {{ Math.ceil(filtered.length / limit) }}
        <button :disabled="(index + 1) * limit >= filtered.length" @click="index++">›</button>
      </div>
    </template>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, watch, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useDataStore } from '../store/data'
import { useSettingsStore } from '../store/settings'
import { usePlayerStore } from '../store/player'
import { membershipCeiling } from '../services/audioPreference'
import type { AudioQuality } from '../../shared/playbackInfo'

const props = defineProps<{ revision: number }>()
const { t } = useI18n()
const { currentTrack } = storeToRefs(usePlayerStore())
const data = useDataStore()
const settings = useSettingsStore()
const open = ref(false)
const loading = ref(false)
const error = ref(false)
const status = ref('')
const busy = ref(0)
const confirmId = ref(0)
const query = ref('')
const index = ref(0)
const limit = 12
const songs = shallowRef<
  Array<{
    id: number
    name: string
    source: string
    size: number
    audioQuality: AudioQuality
    managed: boolean
  }>
>([])
const filtered = computed(() =>
  songs.value.filter((row) => row.name.toLowerCase().includes(query.value.toLowerCase()))
)
const page = computed(() => filtered.value.slice(index.value * limit, (index.value + 1) * limit))
let generation = 0
const load = async () => {
  if (!open.value) return
  const version = ++generation
  loading.value = true
  error.value = false
  try {
    const list = await window.mainApi?.invoke('list-cache-tracks')
    if (version !== generation) return
    if (!Array.isArray(list)) throw new Error()
    songs.value = list
    index.value = Math.max(0, Math.min(index.value, Math.ceil(filtered.value.length / limit) - 1))
  } catch {
    if (version === generation) error.value = true
  } finally {
    if (version === generation) loading.value = false
  }
}
const toggle = (event: Event) => {
  open.value = (event.currentTarget as HTMLDetailsElement).open
  confirmId.value = 0
  if (open.value) void load()
  else {
    generation++
    songs.value = []
  }
}
watch(() => props.revision, load)
watch(query, () => {
  index.value = 0
  confirmId.value = 0
})
const run = async (id: number, remove: boolean) => {
  if (busy.value) return
  if (remove && confirmId.value !== id) {
    confirmId.value = id
    return
  }
  confirmId.value = 0
  busy.value = id
  try {
    const ceiling =
      !remove && settings.general.musicQuality === 'auto'
        ? await membershipCeiling(String(data.user?.userId))
        : undefined
    const ok = await window.mainApi?.invoke(
      remove ? 'deleteACacheTrack' : 'refresh-cache-track',
      id,
      ceiling
    )
    status.value = ok ? 'cacheManager.done' : 'cacheManager.error'
    if (ok) await load()
  } catch {
    status.value = 'cacheManager.error'
  } finally {
    busy.value = 0
  }
}
</script>

<style scoped lang="scss">
@use '../assets/css/compact-controls' as controls;
.cache-manager {
  margin-block: 16px;
  color: var(--color-text);
  summary {
    color: var(--color-primary);
    cursor: pointer;
    font-weight: 600;
  }
  input {
    box-sizing: border-box;
    width: 100%;
    padding: 10px;
    margin-block: 12px;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    font: inherit;
    color: inherit;
    background: var(--color-secondary-bg);
  }
  article,
  .cache-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
  }
  article {
    border-bottom: 1px solid var(--color-border);
    padding: 10px 0;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    color: var(--color-secondary);
    margin-top: 4px;
  }
  button {
    @include controls.button;
  }
}
</style>
