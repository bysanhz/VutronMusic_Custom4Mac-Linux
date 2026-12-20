<template>
  <VirtualList
    ref="listRef"
    :list="mvs"
    :gap="gap"
    :column-number="columnNumber"
    :is-end="isEnd"
    :item-size="itemSize"
    :show-position="showPosition"
    :show-footer="false"
    :padding-bottom="paddingBottom"
    :load-more="loadMore"
    :enable-virtual-scroll="enableVirtualScroll"
  >
    <template #default="{ item }">
      <div
        class="mv"
        :class="{ selected: selectedKeys.includes(videoIdentity(item).key) }"
        :data-video-key="videoIdentity(item).key"
      >
        <div
          class="cover"
          role="button"
          tabindex="0"
          :aria-label="getTitle(item)"
          @mousemove="hoverVideoID = getID(item)"
          @mouseleave="hoverVideoID = 0"
          @click="activate(item)"
          @keydown.enter.prevent="activate(item)"
          @keydown.space.prevent="activate(item)"
        >
          <img :src="getUrl(item)" loading="lazy" decoding="async" fetchpriority="low" />
          <span v-if="showType" class="video-kind">{{
            videoIdentity(item).kind === 'mv' ? 'MV' : t('library.videos.video')
          }}</span>
          <input
            v-if="selectable"
            class="video-selection"
            type="checkbox"
            :checked="selectedKeys.includes(videoIdentity(item).key)"
            :aria-label="t('library.videos.selectVideo', { name: getTitle(item) })"
            @click.stop
            @keydown.stop
            @change="emit('toggle-select', item)"
          />
          <transition name="fade">
            <div
              v-show="hoverVideoID === getID(item)"
              class="shadow"
              :style="{ background: 'url(' + getUrl(item) + ')' }"
            ></div>
          </transition>
        </div>
        <div class="info">
          <div class="title" :title="getTitle(item)">
            <router-link :to="videoRoute(item)" @click="handleTitleClick($event, item)">{{
              getTitle(item)
            }}</router-link>
          </div>
          <div class="artist">
            <router-link
              v-if="subtitle === 'artist' && item.artistId"
              :to="`/artist/${item.artistId}`"
              >{{ getSubTitle(item) }}</router-link
            >
            <router-link
              v-else-if="subtitle === 'artist' && item.creator?.[0]?.userId"
              :to="`/user/${item.creator[0].userId}`"
              >{{ getSubTitle(item) }}</router-link
            >
            <span v-else>{{ getSubTitle(item) }}</span>
          </div>
        </div>
      </div>
    </template>
  </VirtualList>
</template>

<script setup lang="ts">
import { PropType, ref, toRefs } from 'vue'
import VirtualList from './VirtualScrollNoHeight.vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { videoIdentity, videoRoute, videoCreators } from '../utils/videoCollection'

const emit = defineEmits<{ 'toggle-select': [item: Record<string, any>] }>()
const { t } = useI18n()

const props = defineProps({
  mvs: {
    type: Array as () => any[],
    required: true
  },
  selectable: { type: Boolean, default: false },
  selectedKeys: { type: Array as PropType<string[]>, default: () => [] },
  showType: { type: Boolean, default: false },
  isEnd: {
    type: Boolean,
    default: false
  },
  subtitle: {
    type: String,
    default: 'artist'
  },
  gap: {
    type: Number,
    default: 20
  },
  columnNumber: {
    type: Number,
    default: 5
  },
  itemSize: {
    type: Number,
    default: 162.5
  },
  enableVirtualScroll: {
    type: Boolean,
    default: true
  },
  showPosition: {
    type: Boolean,
    default: false
  },
  paddingBottom: {
    type: Number,
    default: 64
  },
  loadMore: {
    type: Function as PropType<() => void>,
    default: () => {}
  }
})

const { mvs } = toRefs(props)
const hoverVideoID = ref(0)
const listRef = ref()
const router = useRouter()

const getID = (item: { [key: string]: any }) => {
  if (item.id !== undefined) {
    return item.id
  } else {
    return item.vid
  }
}

const activate = (item: Record<string, any>) => {
  if (props.selectable) emit('toggle-select', item)
  else router.push(videoRoute(item))
}

const handleTitleClick = (event: MouseEvent, item: Record<string, any>) => {
  if (!props.selectable) return
  event.preventDefault()
  emit('toggle-select', item)
}

const getTitle = (item: { [key: string]: any }) => {
  if (item.name !== undefined) {
    return item.name
  } else {
    return item.title
  }
}

const getSubTitle = (item: { [key: string]: any }) => {
  if (props.subtitle === 'artist') {
    return videoCreators(item)
  } else if (props.subtitle === 'publishTime') {
    return item.publishTime
  }
}

const getUrl = (item: { [key: string]: any }) => {
  const url = item.imgurl16v9 ?? item.cover ?? item.coverUrl ?? ''
  if (!url) return 'atom://get-default-pic'
  return url.replace(/^http:/, 'https:') + '?param=960y540'
}

// const updatePadding = inject('updatePadding') as (padding: number) => void

// onActivated(() => {
//   updatePadding(0)
// })
// onDeactivated(() => {
//   updatePadding(96)
// })

// onMounted(() => {
//   updatePadding(0)
// })
// onBeforeUnmount(() => {
//   updatePadding(96)
// })
</script>

<style scoped lang="scss">
.cover {
  position: relative;
  transition: transform 0.3s;
  &:hover {
    cursor: pointer;
  }
}
.video-kind {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 7px;
  border-radius: 5px;
  background: rgb(0 0 0 / 55%);
  color: white;
  font-size: 11px;
  pointer-events: none;
}
.video-selection {
  position: absolute;
  top: 9px;
  right: 9px;
  width: 18px;
  height: 18px;
  accent-color: var(--color-primary);
}
.selected .cover {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
  border-radius: 0.75em;
}
img {
  border-radius: 0.75em;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  user-select: none;
}
.shadow {
  position: absolute;
  top: 6px;
  height: 100%;
  width: 100%;
  filter: blur(16px) opacity(0.4);
  transform: scale(0.9, 0.9);
  z-index: -1;
  background-size: cover;
  border-radius: 0.75em;
}
.mv {
  color: var(--color-text);
  padding-bottom: 20px;
}
.title {
  font-size: 16px;
  font-weight: 600;
  opacity: 0.88;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  line-clamp: 1;
  overflow: hidden;
  word-break: break-all;
}
.artist {
  font-size: 12px;
  opacity: 0.68;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  line-clamp: 1;
  overflow: hidden;
}
</style>
