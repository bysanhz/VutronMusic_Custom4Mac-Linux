<template>
  <div class="video-discovery">
    <div class="discovery-toolbar">
      <select
        :value="source"
        :aria-label="t('library.videos.contentSource')"
        @change="changeSource"
      >
        <option value="recommend">{{ t('library.videos.neteaseRecommendations') }}</option>
        <option value="latest">{{ t('library.videos.latestMvs') }}</option>
        <option value="search">{{ t('library.videos.searchVideos') }}</option>
      </select>
      <form v-if="source === 'search'" class="video-search" @submit.prevent="submitSearch">
        <input
          v-model="keywordInput"
          type="search"
          :placeholder="t('library.videos.keyword')"
          :aria-label="t('library.videos.keyword')"
        />
        <button type="submit" :disabled="loading || !keywordInput.trim()">{{
          t('library.videos.searchAction')
        }}</button>
      </form>
      <button type="button" :disabled="loading || needsKeyword" @click="reload">{{
        t('library.videos.reload')
      }}</button>
      <button
        type="button"
        class="rainbow-web-tab rainbow-web-tab-5"
        :disabled="loading || !hasMore || needsKeyword"
        @click="nextPage"
        >{{ t('library.videos.nextBatch') }}</button
      >
    </div>
    <p
      v-if="loading || error || endReached || needsKeyword || !videos.length"
      class="discovery-status"
      role="status"
    >
      {{
        loading
          ? t('library.videos.loadingVideos')
          : error ||
            t(
              needsKeyword
                ? 'library.videos.enterKeyword'
                : endReached
                  ? 'library.videos.recommendationsEnd'
                  : 'library.videos.noRecommendations'
            )
      }}
    </p>
    <MvRow
      v-if="videos.length"
      :mvs="videos"
      :is-end="true"
      :column-number="4"
      :item-size="220"
      :gap="20"
      :padding-bottom="96"
      :enable-virtual-scroll="false"
      :show-type="true"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useDataStore } from '../store/data'
import { recommendedVideos, latestMVs } from '../api/mv'
import { search } from '../api/other'
import { discoveryVideoPage, type VideoDiscoverySource } from '../utils/videoCollection'
import MvRow from './MvRow.vue'

const { t } = useI18n()
const emit = defineEmits<{ 'page-settled': [] }>()
const route = useRoute()
const router = useRouter()
const { user } = storeToRefs(useDataStore())
const source = computed<VideoDiscoverySource>(() =>
  route.query.videoSource === 'latest' || route.query.videoSource === 'search'
    ? route.query.videoSource
    : 'recommend'
)
const keyword = computed(() => String(route.query.videoKeyword || '').trim())
const keywordInput = ref(keyword.value)
const needsKeyword = computed(() => source.value === 'search' && !keyword.value)
const videos = ref<Array<Record<string, any>>>([])
const loading = ref(false)
const error = ref('')
const hasMore = ref(false)
const endReached = ref(false)
const nextOffset = ref(0)
const loadedOffset = ref<number | null>(null)
const offset = computed(() => {
  const value = Number(route.query.videoOffset)
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
})
let requestVersion = 0

const loadPage = async (pageOffset: number) => {
  const version = ++requestVersion
  const accountId = user.value.userId
  const requestedSource = source.value
  const requestedKeyword = keyword.value
  loading.value = true
  error.value = ''
  endReached.value = false
  try {
    const response =
      requestedSource === 'recommend'
        ? await recommendedVideos(pageOffset)
        : requestedSource === 'latest'
          ? await latestMVs(pageOffset)
          : await search({ keywords: requestedKeyword, type: 1014, limit: 12, offset: pageOffset })
    if (version !== requestVersion || user.value.userId !== accountId) return
    const page = discoveryVideoPage(response, pageOffset, requestedSource)
    if (!page.items.length && pageOffset > 0) {
      if (!videos.value.length) {
        // Recover old bookmarks that point beyond the current feed's last page.
        await loadPage(0)
        return
      }
      hasMore.value = false
      endReached.value = true
      return
    }
    videos.value = page.items
    loadedOffset.value = pageOffset
    nextOffset.value = page.nextOffset
    hasMore.value = page.hasMore
    if (offset.value !== pageOffset) {
      await router.replace({
        query: { ...route.query, videoOffset: pageOffset ? String(pageOffset) : undefined }
      })
    }
  } catch {
    if (version === requestVersion && user.value.userId === accountId) {
      error.value = t(
        requestedSource === 'recommend'
          ? 'library.videos.recommendationsFailed'
          : 'library.videos.contentFailed'
      )
    }
  } finally {
    if (version === requestVersion) {
      loading.value = false
      emit('page-settled')
    }
  }
}
const nextPage = () => loadPage(nextOffset.value)
const reload = () => loadPage(0)
const changeSource = (event: Event) =>
  router.replace({
    query: {
      ...route.query,
      videoSource: (event.target as HTMLSelectElement).value,
      videoOffset: undefined
    }
  })
const submitSearch = () => {
  const value = keywordInput.value.trim()
  if (value === keyword.value) return reload()
  return router.replace({ query: { ...route.query, videoKeyword: value, videoOffset: undefined } })
}
watch(keyword, (value) => {
  keywordInput.value = value
})
watch(
  [offset, () => user.value.userId, source, keyword],
  ([pageOffset, accountId, contentSource, searchKeyword], previous) => {
    const contextChanged =
      accountId !== previous?.[1] ||
      contentSource !== previous?.[2] ||
      searchKeyword !== previous?.[3]
    if (contextChanged) {
      requestVersion++
      videos.value = []
      loadedOffset.value = null
      hasMore.value = false
      loading.value = false
      error.value = ''
      endReached.value = false
    }
    if (!needsKeyword.value && loadedOffset.value !== pageOffset) void loadPage(pageOffset)
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  requestVersion++
})
</script>

<style scoped lang="scss">
.video-discovery {
  color: var(--color-text);
}
.discovery-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 18px;
  font-size: 13px;
}
button {
  min-height: 32px;
  padding: 8px 12px;
  border-radius: 9px;
  color: inherit;
  background: var(--color-secondary-bg);
  font: inherit;
  cursor: pointer;
}
button:hover:not(:disabled) {
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
select,
input {
  box-sizing: border-box;
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-secondary-bg);
  color: inherit;
  font: inherit;
}
.video-search {
  display: flex;
  align-items: center;
  gap: 6px;
}
.video-search input {
  min-width: 0;
  width: 190px;
}
.discovery-status {
  margin: 12px 0 20px;
  opacity: 0.75;
}
</style>
