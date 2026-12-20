<template>
  <div
    ref="libraryElement"
    class="library-videos"
    :class="{ 'library-videos--managing': managing && !discovering }"
    :style="{ '--video-player-inset': playerBarInset + 'px' }"
  >
    <div class="video-source-tabs" role="group" :aria-label="t('library.videos.source')">
      <button
        type="button"
        class="video-source-tab"
        :class="{ active: !discovering }"
        :aria-pressed="!discovering"
        :disabled="removing"
        @click="changeSource(false)"
        >{{ t('library.videos.myCollection') }}</button
      >
      <button
        type="button"
        class="video-source-tab"
        :class="{ active: discovering }"
        :aria-pressed="discovering"
        :disabled="removing"
        @click="changeSource(true)"
        >{{ t('library.videos.discover') }}</button
      >
    </div>
    <VideoDiscovery v-if="discovering" @page-settled="onDiscoverySettled" />
    <template v-else>
      <div class="video-toolbar">
        <input
          v-model="query"
          type="search"
          :placeholder="t('library.videos.search')"
          :aria-label="t('library.videos.search')"
        />
        <button
          type="button"
          :disabled="refreshing || removing"
          :title="t('library.videos.refresh')"
          :aria-label="t('library.videos.refresh')"
          @click="refresh"
        >
          <SvgIcon icon-class="repeat" />
        </button>
        <button v-if="!managing" ref="manageButton" type="button" @click="toggleManagement">
          {{ t('library.videos.manage') }}
        </button>
      </div>
      <div
        v-if="managing"
        class="video-selection-bar"
        role="group"
        :aria-label="t('library.videos.manage')"
      >
        <button type="button" :disabled="!filtered.length || removing" @click="selectVisible">{{
          t('library.videos.selectAll')
        }}</button>
        <span aria-live="polite">{{
          t('library.videos.selected', { count: selectedKeys.length })
        }}</span>
        <button
          type="button"
          class="remove-button"
          :disabled="!selectedKeys.length || removing"
          @click="confirmationOpen = true"
        >
          <SvgIcon icon-class="x" />{{ t('library.videos.remove') }}
        </button>
        <button ref="doneButton" type="button" :disabled="removing" @click="toggleManagement">
          {{ t('library.videos.done') }}
        </button>
        <p v-if="message" class="collection-message" role="status">{{ message }}</p>
      </div>
      <p v-if="!managing && message" class="collection-message" role="status">{{ message }}</p>
      <p v-if="refreshing" class="collection-message" role="status">{{
        t('library.videos.loading')
      }}</p>
      <p v-if="!filtered.length && !refreshing" class="empty">{{
        t(query ? 'library.videos.noMatches' : 'library.videos.empty')
      }}</p>
      <div v-else ref="grid" class="saved-video-grid" :style="spacer">
        <MvRow
          :mvs="visibleVideos"
          :is-end="true"
          :column-number="4"
          :item-size="220"
          :gap="20"
          :padding-bottom="96"
          :enable-virtual-scroll="false"
          :show-type="true"
          :selectable="managing"
          :selected-keys="selectedKeys"
          @toggle-select="toggleSelection"
        />
      </div>
      <BaseModal
        :show="confirmationOpen"
        :close-fn="closeConfirmation"
        :title="t('library.videos.remove')"
        width="420px"
        :close-label="t('library.videos.cancel')"
      >
        <p class="confirmation-text">{{
          t('library.videos.confirmRemove', { count: selectedKeys.length })
        }}</p>
        <template #footer>
          <div class="confirmation-actions">
            <button type="button" :disabled="removing" @click="closeConfirmation">{{
              t('library.videos.cancel')
            }}</button>
            <button
              type="button"
              class="remove-button"
              :disabled="removing || !selectedKeys.length"
              @click="removeSelected"
              >{{ t(removing ? 'library.videos.removing' : 'library.videos.remove') }}</button
            >
          </div>
        </template>
      </BaseModal>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { useDataStore } from '../store/data'
import { subAMV, subAVideo } from '../api/mv'
import { videoIdentity, videoSearchText, videoListScroll } from '../utils/videoCollection'
import MvRow from './MvRow.vue'
import SvgIcon from './SvgIcon.vue'
import BaseModal from './BaseModal.vue'
import VideoDiscovery from './VideoDiscovery.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const playerBarInset = inject(
  'playerBarInset',
  computed(() => 0)
)
const discovering = computed(() => route.query.videoView === 'discover')
const dataStore = useDataStore()
const { liked, user } = storeToRefs(dataStore)
const libraryElement = ref<HTMLElement>()
const main = inject('mainRef', ref<HTMLElement>())
const historyPosition = router.options.history.state.position
const savedPosition = videoListScroll.position
let pendingPosition =
  savedPosition?.path === route.fullPath &&
  savedPosition.historyPosition === historyPosition &&
  savedPosition.accountId === user.value.userId
    ? savedPosition
    : undefined
const query = ref(pendingPosition?.query ?? '')
if (pendingPosition) videoListScroll.position = undefined
const managing = ref(false)
const manageButton = ref<HTMLButtonElement>()
const doneButton = ref<HTMLButtonElement>()
const selectedKeys = ref<string[]>([])
const refreshing = ref(false)
const removing = ref(false)
const confirmationOpen = ref(false)
const message = ref('')
const items = computed(() => liked.value.mvs)
const filtered = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase()
  if (!keyword) return items.value
  return items.value.filter((item) => videoSearchText(item).includes(keyword))
})

// Virtualize against the outer page scroller, keeping search and selection on the whole list.
const grid = ref<HTMLElement>()
const rowHeight = ref(200)
const firstRow = ref(0)
const rows = ref(12)
const windowed = computed(() => filtered.value.length > 80)
const visibleVideos = computed(() =>
  windowed.value
    ? filtered.value.slice(firstRow.value * 4, (firstRow.value + rows.value) * 4)
    : filtered.value
)
const spacer = computed(() =>
  windowed.value
    ? {
        paddingTop: firstRow.value * rowHeight.value + 'px',
        paddingBottom:
          Math.max(0, Math.ceil(filtered.value.length / 4) - firstRow.value - rows.value) *
            rowHeight.value +
          'px',
        '--video-row-height': rowHeight.value + 'px'
      }
    : {}
)
const measureWindow = () => {
  const root = main.value
  if (!root || !grid.value || !windowed.value) return
  const height = Math.ceil((((grid.value.clientWidth - 60) / 4) * 9) / 16) + 66
  rowHeight.value = Math.max(height, 100)
  rows.value = Math.ceil(root.clientHeight / rowHeight.value) + 7
  const y = root.getBoundingClientRect().top - grid.value.getBoundingClientRect().top
  firstRow.value = Math.max(
    0,
    Math.min(Math.ceil(filtered.value.length / 4) - rows.value, Math.floor(y / rowHeight.value) - 3)
  )
}
let observer: ResizeObserver | undefined
let frame = 0
const scheduleWindow = () => {
  if (frame || !windowed.value) return
  frame = requestAnimationFrame(() => {
    frame = 0
    measureWindow()
  })
}
watch(
  [main, grid, filtered],
  ([root, element], _, cleanup) => {
    if (!element || !root || !windowed.value) return
    measureWindow()
    observer = new ResizeObserver(scheduleWindow)
    observer.observe(element)
    observer.observe(root)
    root.addEventListener('scroll', scheduleWindow, { passive: true })
    cleanup(() => {
      observer?.disconnect()
      root.removeEventListener('scroll', scheduleWindow)
      cancelAnimationFrame(frame)
      frame = 0
    })
  },
  { flush: 'post' }
)
let resizeObserver: ResizeObserver | undefined
let restoreTimer: number | undefined
const finishAfterLayout = () => {
  window.clearTimeout(restoreTimer)
  restoreTimer = window.setTimeout(stopRestoring, 500)
}
let discoverySettled = false
let observedScroller: HTMLElement | undefined
const findCard = (key: string) =>
  libraryElement.value?.querySelector<HTMLElement>(`[data-video-key="${CSS.escape(key)}"]`)

const stopRestoring = () => {
  pendingPosition = undefined
  window.clearTimeout(restoreTimer)
  resizeObserver?.disconnect()
  observedScroller?.removeEventListener('wheel', stopRestoring)
  observedScroller?.removeEventListener('touchstart', stopRestoring)
}

const restorePosition = () => {
  const scroller = main.value
  const position = pendingPosition
  if (!position || !scroller || !libraryElement.value?.offsetHeight) return
  if (position.path !== route.fullPath || position.accountId !== user.value.userId) {
    stopRestoring()
    return
  }
  if (!discovering.value && windowed.value && grid.value && position.cardTop !== undefined) {
    const index = filtered.value.findIndex((item) => videoIdentity(item).key === position.cardKey)
    if (index >= 0) {
      measureWindow()
      const top =
        scroller.scrollTop +
        grid.value.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        Math.floor(index / 4) * rowHeight.value -
        position.cardTop
      finishAfterLayout()
      void nextTick(() => {
        scroller.scrollTo({ top, behavior: 'instant' })
        measureWindow()
      })
      return
    }
  }
  const card = findCard(position.cardKey)
  if (!card && (discovering.value ? !discoverySettled : !filtered.value.length)) return

  const top =
    card && position.cardTop !== undefined
      ? scroller.scrollTop +
        card.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        position.cardTop
      : position.scrollTop
  finishAfterLayout()
  scroller.scrollTo({ top, behavior: 'instant' })
}

const onDiscoverySettled = () => {
  discoverySettled = true
  void nextTick(restorePosition)
}

onBeforeRouteLeave((to, from) => {
  if (to.name !== 'mv' || !main.value) return
  const cardKey = videoIdentity({ id: to.params.id, type: to.query.type }).key
  const card = findCard(cardKey)
  videoListScroll.position = {
    path: from.fullPath,
    historyPosition,
    accountId: user.value.userId,
    query: query.value,
    scrollTop: main.value.scrollTop,
    cardKey,
    cardTop: card
      ? card.getBoundingClientRect().top - main.value.getBoundingClientRect().top
      : undefined
  }
})

onMounted(() => {
  if (!pendingPosition || !libraryElement.value || !main.value) return
  resizeObserver = new ResizeObserver(restorePosition)
  resizeObserver.observe(libraryElement.value)
  if (libraryElement.value.parentElement) resizeObserver.observe(libraryElement.value.parentElement)
  observedScroller = main.value
  observedScroller.addEventListener('wheel', stopRestoring, { passive: true })
  observedScroller.addEventListener('touchstart', stopRestoring, { passive: true })
  restorePosition()
})
onBeforeUnmount(stopRestoring)

const changeSource = (discover: boolean) => {
  managing.value = false
  selectedKeys.value = []
  message.value = ''
  return router.replace({ query: { ...route.query, videoView: discover ? 'discover' : undefined } })
}

const toggleSelection = (item: Record<string, any>) => {
  if (removing.value) return
  const key = videoIdentity(item).key
  selectedKeys.value = selectedKeys.value.includes(key)
    ? selectedKeys.value.filter((selected) => selected !== key)
    : [...selectedKeys.value, key]
}
const selectVisible = () => {
  selectedKeys.value = [
    ...new Set([...selectedKeys.value, ...filtered.value.map((item) => videoIdentity(item).key)])
  ]
}
const toggleManagement = async () => {
  managing.value = !managing.value
  selectedKeys.value = []
  message.value = ''
  await nextTick()
  const button = managing.value ? doneButton.value : manageButton.value
  button?.focus({ preventScroll: true })
}
const refresh = async () => {
  refreshing.value = true
  const accountId = user.value.userId
  try {
    const success = await dataStore.fetchLikedMVs()
    if (user.value.userId === accountId)
      message.value = success ? '' : t('library.videos.refreshFailed')
  } finally {
    refreshing.value = false
  }
}
const closeConfirmation = () => {
  if (!removing.value) confirmationOpen.value = false
}
const removeSelected = async () => {
  if (removing.value || !user.value.userId) return
  const accountId = user.value.userId
  const keys = new Set(selectedKeys.value)
  const selected = items.value.filter((item) => keys.has(videoIdentity(item).key))
  removing.value = true
  let success = 0
  let failed = 0
  try {
    for (const item of selected) {
      if (user.value.userId !== accountId) break
      const { id, kind, key } = videoIdentity(item)
      const result =
        kind === 'mv' ? await subAMV({ mvid: Number(id), t: 0 }) : await subAVideo(id, 0)
      if (user.value.userId !== accountId) break
      if (result?.code === 200) {
        dataStore.updateLikedVideo(item, false)
        selectedKeys.value = selectedKeys.value.filter((selectedKey) => selectedKey !== key)
        success++
      } else failed++
    }
    if (user.value.userId === accountId) {
      message.value = failed
        ? t('library.videos.removePartial', { success, failed })
        : t('library.videos.removed', { count: success })
    }
  } finally {
    removing.value = false
    confirmationOpen.value = false
  }
}
watch(items, (videos) => {
  const keys = new Set(videos.map((item) => videoIdentity(item).key))
  selectedKeys.value = selectedKeys.value.filter((key) => keys.has(key))
})
watch(
  () => user.value.userId,
  () => {
    selectedKeys.value = []
    managing.value = false
    confirmationOpen.value = false
    message.value = ''
  }
)
</script>

<style scoped lang="scss">
@use '../assets/css/compact-controls' as controls;
.saved-video-grid {
  :deep(.infinite-list-item-container) {
    height: var(--video-row-height, auto);
  }
}
.video-source-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  margin-bottom: 14px;
  border: 1px solid var(--color-border);
  border-radius: 9px;
  background: var(--color-secondary-bg);
}
.video-source-tabs .video-source-tab {
  min-height: 28px;
  padding: 5px 10px;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--color-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
}
.video-source-tabs .video-source-tab.active {
  background: var(--color-body-bg);
  color: var(--color-primary);
  box-shadow: none;
}
.video-source-tabs .video-source-tab:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 1px;
}
.library-videos {
  color: var(--color-text);
}
.library-videos--managing {
  padding-bottom: max(
    0px,
    calc(var(--video-player-inset) + 96px - var(--main-content-bottom, 0px))
  );
}
.video-toolbar,
.video-selection-bar,
.confirmation-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.video-toolbar {
  font-size: 13px;
  margin-bottom: 18px;
}
.video-toolbar input {
  min-width: min(12em, 100%);
  flex: 1;
  max-width: 340px;
  padding: 9px 12px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-secondary-bg);
  color: inherit;
  font: inherit;
}
button {
  @include controls.button;
}
button .svg-icon {
  width: 18px;
  height: 18px;
}
.video-selection-bar {
  position: fixed;
  z-index: 25;
  left: var(--main-content-left, 130px);
  right: 30px;
  bottom: calc(var(--video-player-inset) + 10px);
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-body-bg);
  box-shadow: 0 4px 16px rgb(0 0 0 / 10%);
  font-size: 14px;
  -webkit-app-region: no-drag;
}
.video-selection-bar .remove-button {
  margin-left: auto;
}
.video-selection-bar .collection-message {
  flex: 0 0 100%;
  margin: 0;
}
button.remove-button {
  color: #c43e50;
  background: color-mix(in srgb, #c43e50 9%, transparent);
}
.empty,
.collection-message {
  margin: 12px 0 20px;
  opacity: 0.75;
}
.confirmation-text {
  line-height: 1.6;
}
.confirmation-actions {
  justify-content: flex-end;
}
</style>
