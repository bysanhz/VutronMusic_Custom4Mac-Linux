<template>
  <div
    :class="['heart-mode-assistant', { 'is-dark': isDarkMode, dragging: isDragging }]"
    :style="assistantStyle"
  >
    <button
      type="button"
      class="heart-mode-trigger"
      :title="texts.dragHint"
      @pointerdown="startDrag"
      @click="togglePanel"
    >
      ✨
    </button>

    <transition name="heart-mode-panel">
      <section
        v-if="panelOpen"
        :class="['heart-mode-panel', panelHorizontalClass, panelVerticalClass]"
        :style="panelStyle"
      >
        <header class="panel-header">
          <div class="panel-heading">
            <strong>{{ texts.title }}</strong>
            <span>{{ texts.subtitle }}</span>
          </div>
          <button type="button" class="close" :title="texts.close" @click.stop="panelOpen = false">
            ×
          </button>
        </header>

        <nav class="panel-tabs" role="tablist" :aria-label="texts.tabsLabel">
          <button
            type="button"
            class="panel-tab rainbow-heart-tab rainbow-heart-tab-1"
            :class="{ active: panelPage === 'main' }"
            role="tab"
            :aria-selected="panelPage === 'main'"
            @click="panelPage = 'main'"
          >
            {{ texts.currentTab }}
          </button>
          <button
            type="button"
            class="panel-tab rainbow-heart-tab rainbow-heart-tab-2"
            :class="{ active: panelPage === 'settings' }"
            role="tab"
            :aria-selected="panelPage === 'settings'"
            :title="texts.profileSettingsHint"
            @click="panelPage = 'settings'"
          >
            {{ texts.profileSettings }}
          </button>
          <button
            type="button"
            class="panel-tab rainbow-heart-tab rainbow-heart-tab-4"
            :class="{ active: panelPage === 'blocklist' }"
            role="tab"
            :aria-selected="panelPage === 'blocklist'"
            :title="texts.blocklistHint"
            @click="panelPage = 'blocklist'"
          >
            {{ texts.blocklistTab }}
          </button>
          <button
            type="button"
            class="panel-tab rainbow-heart-tab rainbow-heart-tab-3"
            :class="{ active: panelPage === 'guide' }"
            role="tab"
            :aria-selected="panelPage === 'guide'"
            :title="texts.guideHint"
            @click="panelPage = 'guide'"
          >
            {{ texts.guideTitle }}
          </button>
        </nav>

        <template v-if="panelPage === 'main'">
          <div class="section">
            <div class="section-title">{{ texts.why }}</div>
            <div v-if="reason" class="reason-card">
              <p v-if="reason.originalRank === -1" class="source">{{ texts.openingSeed }}</p>
              <p v-else-if="reason.sourceSeedId" class="source">
                {{ texts.sourceBeforeSeed }}<strong>{{ sourceSeedName }}</strong
                >{{ texts.sourceAfterSeed }}
              </p>
              <p v-else class="source">{{ texts.sourceUnknown }}</p>
              <p class="reason-summary">
                <strong>{{ texts.rankingLabel }}</strong>
                {{ rankingSummary }}
              </p>
              <details
                v-if="reason.originalRank !== -1 && (explanationItems.length > 1 || reason.origins?.length)"
                :key="reason.trackId"
                class="reason-details"
              >
                <summary>{{ texts.reasonDetails }}</summary>
                <ul>
                  <li v-for="item in explanationItems.slice(1)" :key="item">{{ item }}</li>
                  <li v-for="origin in reason.origins" :key="origin.seedId">
                    {{ seedNames[origin.seedId] || `${texts.seedFallback} #${origin.seedId}` }}
                    · {{ texts.upstreamRank.replace('{rank}', String(origin.rank + 1)) }}
                  </li>
                </ul>
              </details>
            </div>
            <div v-else class="muted">
              {{ customAlgorithmEnabled ? texts.noSnapshot : texts.basicModeReason }}
            </div>
          </div>

          <div class="actions">
            <button
              type="button"
              class="heart-action-button rainbow-heart-positive"
              :title="texts.moreLikeThis"
              :aria-label="texts.moreLikeThis"
              :disabled="!customAlgorithmEnabled || !session"
              @pointerdown.stop
              @click.stop="moreLikeThis"
            >
              <svg class="heart-feedback-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 6a1 1 0 0 1 .76-.97l8-2A1 1 0 0 1 18 4v4a1 1 0 0 1-.76.97L10 10.78V17a3.5 3.5 0 1 1-2-3.16V6Z" />
                <path
                  d="M14 16h7m-3.5-3.5v7"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="heart-action-button rainbow-heart-negative"
              :title="t('playbackInfo.lessLikeThis')"
              :aria-label="t('playbackInfo.lessLikeThis')"
              :disabled="!customAlgorithmEnabled || !session || !reason"
              @pointerdown.stop
              @click.stop="lessLikeThis"
            >
              <svg class="heart-feedback-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 6a1 1 0 0 1 .76-.97l8-2A1 1 0 0 1 18 4v4a1 1 0 0 1-.76.97L10 10.78V17a3.5 3.5 0 1 1-2-3.16V6Z" />
                <path
                  d="M14 16h7"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="heart-action-button rainbow-heart-explore"
              :title="texts.goFurther"
              :aria-label="texts.goFurther"
              :disabled="!customAlgorithmEnabled || !session"
              @pointerdown.stop
              @click.stop="goFurther"
            >
              <svg class="heart-feedback-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill-rule="evenodd"
                  d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.4 4.8a.6.6 0 0 1 .8.8l-2.5 6.8a.7.7 0 0 1-.4.4l-6.8 2.5a.6.6 0 0 1-.8-.8l2.5-6.8a.7.7 0 0 1 .4-.4l6.8-2.5Z"
                />
                <circle cx="12" cy="12" r="1.2" />
              </svg>
            </button>
            <button
              type="button"
              class="heart-action-button blocklist-shortcut"
              :title="texts.blocklistShortcut"
              :aria-label="texts.blocklistShort"
              @pointerdown.stop
              @click.stop="panelPage = 'blocklist'"
            >
              <svg class="heart-feedback-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill-rule="evenodd"
                  d="M11.65 2.16a.8.8 0 0 1 .7 0l7.13 3.24a.9.9 0 0 1 .52.82V11c0 5.16-2.94 8.75-7.63 10.82a.9.9 0 0 1-.74 0C6.94 19.75 4 16.16 4 11V6.22a.9.9 0 0 1 .52-.82l7.13-3.24Zm-1.83 6a.9.9 0 0 0-1.27 1.28L10.73 11.6l-2.18 2.17a.9.9 0 1 0 1.27 1.28L12 12.87l2.18 2.18a.9.9 0 0 0 1.27-1.28l-2.18-2.17 2.18-2.17a.9.9 0 1 0-1.27-1.28L12 10.33 9.82 8.15Z"
                />
              </svg>
            </button>
          </div>
          <p v-if="currentFeedback" class="explicit-feedback" role="status">{{ currentFeedback }}</p>

          <div v-if="customAlgorithmEnabled && session" class="section session-section">
            <div class="section-title">{{ texts.session }}</div>
            <div class="section-hint">{{ texts.sessionHint }}</div>

            <div class="metrics">
              <div class="rainbow-heart-metric rainbow-heart-metric-novelty">
                <span>{{ texts.explore }}</span>
                <strong>{{ effectiveProfile?.novelty ?? session.profile.novelty }}%</strong>
              </div>
              <div class="rainbow-heart-metric rainbow-heart-metric-diversity">
                <span>{{ texts.diversity }}</span>
                <strong>{{ effectiveProfile?.diversity ?? session.profile.diversity }}%</strong>
              </div>
              <div class="rainbow-heart-metric rainbow-heart-metric-familiarity">
                <span>{{ texts.familiarity }}</span>
                <strong>{{ effectiveProfile?.familiarity ?? session.profile.familiarity }}%</strong>
              </div>
            </div>

            <div class="queue-summary">
              <span class="rainbow-heart-count rainbow-heart-count-played"
                >{{ texts.played }} <strong>{{ session.playedTrackIDs.length }}</strong></span
              >
              <span aria-hidden="true">·</span>
              <span class="rainbow-heart-count rainbow-heart-count-queued"
                >{{ texts.queued }} <strong>{{ session.enqueuedTrackIDs.length }}</strong></span
              >
              <span aria-hidden="true">·</span>
              <span class="rainbow-heart-count rainbow-heart-count-pending"
                >{{ texts.pending }} <strong>{{ session.pendingTrackIDs.length }}</strong></span
              >
            </div>

            <div class="branch-section-title">{{ texts.branchTitle }}</div>
            <div class="branch-section-hint">{{ texts.branchHint }}</div>
            <div class="branches">
              <div v-for="branch in branchRows" :key="branch.seedId" class="branch-row">
                <span class="branch-name">{{ branch.name }}</span>
                <span :class="['branch-state', branch.tone]">{{ branch.label }}</span>
              </div>
            </div>

            <div
              v-if="
                session.steering.noveltyOffset ||
                session.steering.diversityOffset ||
                session.steering.familiarityOffset
              "
              class="steering-note"
            >
              {{ texts.sessionAdjusted }}
            </div>
          </div>

          <div class="reset-zone">
            <button
              type="button"
              class="heart-action-button reset-button"
              @pointerdown.stop
              @click.stop="resetLearning"
            >
              <span class="heart-action-icon" aria-hidden="true">↺</span>
              <span>{{ texts.reset }}</span>
            </button>
            <span>{{ texts.resetHint }}</span>
          </div>
        </template>

        <template v-else-if="panelPage === 'settings'">
          <div class="subpage-content profile-settings">
            <div class="settings-card">
              <div class="algorithm-toggle-row">
                <div>
                  <strong>{{ texts.algorithmEnabled }}</strong>
                  <small>{{
                    customAlgorithmEnabled ? texts.algorithmOnHint : texts.algorithmOffHint
                  }}</small>
                </div>
                <label class="mini-toggle">
                  <input v-model="customAlgorithmEnabled" type="checkbox" />
                  <span></span>
                </label>
              </div>
            </div>

            <div class="settings-card">
              <div class="profile-field">
                <strong>{{ texts.profileMode }}</strong>
                <!-- Preserve the native accessible select for non-rainbow themes. -->
                <select
                  v-model="selectedProfileMode"
                  class="profile-native-select"
                  :aria-label="texts.profileMode"
                >
                  <option
                    v-for="option in profileModeOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
                <div
                  ref="profileSelectRef"
                  class="rainbow-profile-select"
                  :class="`rainbow-profile-mode-${selectedProfileMode}`"
                >
                  <button
                    ref="profileSelectTriggerRef"
                    type="button"
                    class="rainbow-profile-trigger"
                    :aria-label="texts.profileMode"
                    aria-haspopup="listbox"
                    aria-controls="heart-profile-mode-options"
                    :aria-expanded="profileDropdownOpen"
                    @click.stop="toggleProfileDropdown"
                    @keydown.down.prevent="openProfileDropdown(0)"
                    @keydown.up.prevent="openProfileDropdown(profileModeOptions.length - 1)"
                    @keydown.esc.prevent="closeProfileDropdown()"
                  >
                    <span>{{ currentProfileModeLabel }}</span>
                    <span class="rainbow-profile-chevron" aria-hidden="true">⌄</span>
                  </button>
                  <div
                    v-if="profileDropdownOpen"
                    id="heart-profile-mode-options"
                    class="rainbow-profile-options"
                    role="listbox"
                    :aria-label="texts.profileMode"
                    @keydown.esc.stop.prevent="closeProfileDropdown(true)"
                  >
                    <button
                      v-for="(option, index) in profileModeOptions"
                      :key="option.value"
                      type="button"
                      role="option"
                      class="rainbow-profile-option"
                      :class="[
                        `rainbow-profile-mode-${option.value}`,
                        { selected: selectedProfileMode === option.value }
                      ]"
                      :aria-selected="selectedProfileMode === option.value"
                      @click.stop="selectProfileMode(option.value)"
                      @keydown.down.prevent="focusProfileOption(index + 1)"
                      @keydown.up.prevent="focusProfileOption(index - 1)"
                      @keydown.home.prevent="focusProfileOption(0)"
                      @keydown.end.prevent="focusProfileOption(profileModeOptions.length - 1)"
                    >
                      <span>{{ option.label }}</span>
                      <span v-if="selectedProfileMode === option.value" aria-hidden="true">✓</span>
                    </button>
                  </div>
                </div>
              </div>

              <div
                class="profile-description"
                :class="`rainbow-profile-mode-${selectedProfileMode}`"
              >
                <strong class="rainbow-profile-mode-label">{{ currentProfileModeLabel }}</strong>
                <p>{{ currentProfileModeDescription }}</p>
                <div class="profile-summary">
                  <span class="rainbow-heart-param rainbow-heart-param-novelty">
                    <span>{{ texts.noveltyShort }}</span>
                    <span>{{ heartModeProfile.novelty }}</span>
                  </span>
                  <span class="rainbow-heart-param rainbow-heart-param-diversity">
                    <span>{{ texts.diversityShort }}</span>
                    <span>{{ heartModeProfile.diversity }}</span>
                  </span>
                  <span class="rainbow-heart-param rainbow-heart-param-familiarity">
                    <span>{{ texts.familiarityShort }}</span>
                    <span>{{ heartModeProfile.familiarity }}</span>
                  </span>
                  <span class="rainbow-heart-param rainbow-heart-param-seed">
                    <span>{{ texts.seedShort }}</span>
                    <span>{{ heartModeProfile.seedCount }}</span>
                  </span>
                </div>
              </div>

              <div class="seed-concept">
                <strong>{{ texts.seedConceptTitle }}</strong>
                <p>{{ texts.seedConceptDesc }}</p>
              </div>

              <div v-if="!customAlgorithmEnabled" class="settings-disabled-note">
                {{ texts.profileDisabledHint }}
              </div>

              <div v-if="heartModeProfile.mode === 'custom'" class="profile-custom">
                <label
                  v-for="control in profileCoreControls"
                  :key="control.key"
                  class="profile-slider"
                  :class="`rainbow-profile-core-${control.key}`"
                >
                  <div>
                    <span>{{ control.label }}</span>
                    <strong>{{ control.value }}</strong>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="control.value"
                    @input="updateProfileCore(control.key, $event)"
                    @wheel="adjustProfileCoreOnWheel(control.key, $event)"
                  />
                  <small class="profile-control-hint">{{ control.hint }}</small>
                </label>

                <details class="profile-advanced">
                  <summary>{{ texts.advanced }}</summary>
                  <div class="profile-advanced-grid">
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.seedCount }}</strong>
                        <small>{{ texts.seedCountHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="1"
                        max="8"
                        step="1"
                        :value="heartModeProfile.seedCount"
                        @change="updateProfileAdvanced('seedCount', $event)"
                      />
                    </label>
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.shortCooldown }}</strong>
                        <small>{{ texts.shortCooldownHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="1"
                        max="168"
                        step="1"
                        :value="heartModeProfile.shortCooldownHours"
                        @change="updateProfileAdvanced('shortCooldownHours', $event)"
                      />
                    </label>
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.mediumCooldown }}</strong>
                        <small>{{ texts.mediumCooldownHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="1"
                        max="60"
                        step="1"
                        :value="heartModeProfile.mediumCooldownDays"
                        @change="updateProfileAdvanced('mediumCooldownDays', $event)"
                      />
                    </label>
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.longCooldown }}</strong>
                        <small>{{ texts.longCooldownHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="7"
                        max="365"
                        step="1"
                        :value="heartModeProfile.longCooldownDays"
                        @change="updateProfileAdvanced('longCooldownDays', $event)"
                      />
                    </label>
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.sameArtistDistance }}</strong>
                        <small>{{ texts.sameArtistDistanceHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="0"
                        max="10"
                        step="1"
                        :value="heartModeProfile.maxSameArtistDistance"
                        @change="updateProfileAdvanced('maxSameArtistDistance', $event)"
                      />
                    </label>
                    <label>
                      <span class="advanced-field-label">
                        <strong>{{ texts.sameSeedDistance }}</strong>
                        <small>{{ texts.sameSeedDistanceHint }}</small>
                      </span>
                      <input
                        type="number"
                        min="0"
                        max="10"
                        step="1"
                        :value="heartModeProfile.maxSameSeedDistance"
                        @change="updateProfileAdvanced('maxSameSeedDistance', $event)"
                      />
                    </label>
                  </div>
                </details>
              </div>
            </div>
          </div>
        </template>

        <template v-else-if="panelPage === 'blocklist'">
          <div class="subpage-content blocklist-page">
            <p class="blocklist-hint">{{ texts.blocklistHint }}</p>
            <div class="settings-card blocklist-card blocklist-card-current">
              <div class="blocklist-heading">{{ texts.blocklistCurrent }}</div>
              <template v-if="currentTrack">
                <button
                  type="button"
                  class="blocklist-action blocklist-action-song"
                  :class="{ active: currentSongBlocked }"
                  :aria-pressed="currentSongBlocked"
                  @click.stop="toggleCurrentSong"
                >
                  <SvgIcon icon-class="library" />
                  <span>
                    {{ currentSongBlocked ? texts.unblockSong : texts.blockSong }}
                    {{ currentTrack.name }}
                  </span>
                </button>
                <div class="blocklist-heading blocklist-artists-label">
                  {{
                    canSelectArtists ? texts.blocklistMultiArtists : texts.blocklistCurrentArtists
                  }}
                </div>
                <div
                  v-if="currentArtists.length"
                  role="group"
                  :aria-label="texts.blocklistCurrentArtists"
                >
                  <div class="blocklist-artist-actions">
                    <template v-for="artist in currentArtists" :key="artist.key">
                      <label
                        v-if="canSelectArtists && !artist.blocked"
                        class="blocklist-action blocklist-action-artist artist-choice"
                        :class="{ active: selectedArtistKeys.includes(artist.key) }"
                      >
                        <input v-model="selectedArtistKeys" type="checkbox" :value="artist.key" />
                        <span>{{ artist.name }}</span>
                      </label>
                      <button
                        v-else
                        type="button"
                        class="blocklist-action blocklist-action-artist"
                        :class="{ active: artist.blocked }"
                        :aria-pressed="artist.blocked"
                        @click.stop="toggleCurrentArtist(artist)"
                      >
                        <SvgIcon icon-class="user" />
                        <span>
                          {{ artist.blocked ? texts.unblockArtist : texts.blockArtist }}
                          {{ artist.name }}
                        </span>
                      </button>
                    </template>
                  </div>
                  <div v-if="canSelectArtists" class="artist-batch">
                    <label class="artist-select-all">
                      <input
                        v-model="allArtistsSelected"
                        type="checkbox"
                        :indeterminate="selectedArtists.length > 0 && !allArtistsSelected"
                      />
                      {{ texts.selectAllArtists }}
                    </label>
                    <button
                      type="button"
                      class="blocklist-action blocklist-action-artist artist-confirm"
                      :disabled="!selectedArtists.length"
                      @click.stop="blockSelectedArtists(selectedArtists)"
                    >
                      {{ texts.blockSelectedArtists }} ({{ selectedArtists.length }})
                    </button>
                  </div>
                </div>
                <div v-else class="blocklist-empty">{{ texts.blocklistNoArtist }}</div>
              </template>
              <div v-else class="blocklist-empty">{{ texts.blocklistNoTrack }}</div>
            </div>

            <div class="settings-card blocklist-card blocklist-card-songs">
              <div class="blocklist-heading"
                >{{ texts.blocklistSongs }} ({{ blockedSongs.length }})</div
              >
              <div v-if="!blockedSongs.length" class="blocklist-empty">{{
                texts.blocklistEmpty
              }}</div>
              <div v-for="item in blockedSongs" :key="item.key" class="blocklist-entry">
                <div class="blocklist-entry-text">
                  <strong>{{ item.name }}</strong>
                  <small v-if="item.artist">{{ item.artist }}</small>
                </div>
                <button
                  type="button"
                  class="blocklist-remove"
                  @click.stop="removeBlockedSong(item.key)"
                >
                  {{ texts.blocklistRemove }}
                </button>
              </div>
            </div>

            <div class="settings-card blocklist-card blocklist-card-artists">
              <div class="blocklist-heading"
                >{{ texts.blocklistArtists }} ({{ blockedArtists.length }})</div
              >
              <div v-if="!blockedArtists.length" class="blocklist-empty">{{
                texts.blocklistEmpty
              }}</div>
              <div v-for="item in blockedArtists" :key="item.key" class="blocklist-entry">
                <div class="blocklist-entry-text"
                  ><strong>{{ item.name }}</strong></div
                >
                <button
                  type="button"
                  class="blocklist-remove"
                  @click.stop="removeBlockedArtist(item.key)"
                >
                  {{ texts.blocklistRemove }}
                </button>
              </div>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="subpage-content guide-page">
            <p class="strategy-note">{{ texts.strategyNote }}</p>
            <div v-for="item in strategyItems" :key="item.title" class="guide-group">
              <strong>{{ item.title }}</strong>
              <ul>
                <li v-for="bullet in item.bullets" :key="bullet">{{ bullet }}</li>
              </ul>
            </div>
          </div>
        </template>
      </section>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { steppedRangeValue, wheelDirection } from '../utils/rangeWheel'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../store/player'
import { useNormalStateStore } from '../store/state'
import { useSettingsStore } from '../store/settings'
import {
  useMusicBlocklistStore,
  getSongBlockKey,
  getArtistBlockKey,
  getTrackBlockArtists,
  type BlockableArtist
} from '../store/musicBlocklist'
import { getTrackDetail } from '../api/track'
import SvgIcon from './SvgIcon.vue'
import {
  HEART_MODE_SESSION_CHANGE_EVENT,
  boostHeartModeCurrentBranch,
  reduceHeartModeCurrentBranch,
  getCurrentHeartModeSession,
  getEffectiveHeartModeProfile,
  resetCurrentHeartModeLearning,
  steerHeartModeFurther
} from '../utils/heartModeSession'

import {
  removePlaybackFeedbackForHeartModeSession,
  resetActivePlaybackFeedbackWindow
} from '../utils/playbackFeedback'
import { resolveFeatureLanguage } from '../utils/v327FeatureShared'
import {
  applyHeartModePreset,
  heartModeCustomAlgorithmEnabled,
  heartModeProfile,
  setHeartModeCustomAlgorithmEnabled,
  updateHeartModeProfile,
  type HeartModeMode
} from '../utils/heartModeProfile'

const { t } = useI18n()

const TEXTS = {
  zh: {
    title: '当前心动模式',
    subtitle: '推荐解释与本轮控制',
    close: '关闭',
    dragHint: '点击打开；拖动可移动位置',
    tabsLabel: '心动模式分页',
    currentTab: '当前',
    profileSettings: '设置',
    profileSettingsHint: '算法开关、风格和自定义参数',
    guideTitle: '说明',
    guideHint: '评分、播放反馈和快捷操作规则',
    modeContinuousDesc: '更强调熟悉和连贯，分支少、重复容忍更高，适合长时间顺听。',
    modeBalancedDesc: '在熟悉歌曲与新发现之间保持中间状态，适合作为稳妥的日常模式。',
    modeDiverseDesc: '从更多推荐分支取歌，降低熟歌比例。',
    modeExploreDesc: '更偏近期没听过的歌，尽量减少重复。',
    modeCustomDesc: '完全按下面的参数控制推荐倾向，适合你自己精细调节。',
    noveltyShort: '新鲜',
    diversityShort: '跳脱',
    familiarityShort: '熟悉',
    seedShort: '分支',
    profileDisabledHint:
      '自定义算法当前关闭：这些风格参数会保留，但下一次基础网易云心动模式不会使用它们。',
    algorithmEnabled: '使用自定义心动算法',
    algorithmOnHint: '已启用：多 Seed、个性化评分、反馈学习和滚动补歌。',
    algorithmOffHint: '已关闭：下次启动将使用网易云单 Seed 原始推荐顺序。',
    profileMode: '心动模式风格',
    modeContinuous: '连续',
    modeBalanced: '平衡',
    modeDiverse: '跳脱',
    modeExplore: '探索',
    modeCustom: '自定义',
    diversityLabel: '风格跳脱度',
    diversityHint: '提高后更容易听到其他种子带来的歌曲。',
    noveltyLabel: '新鲜度',
    noveltyHint: '调高后，更偏向近期没听过的歌。',
    familiarityLabel: '熟悉感',
    familiarityHint: '调高后，队列可容纳更多常听的歌。熟悉度来自实际收听，爱心单独加分。',
    repeatToleranceLabel: '重复容忍度',
    repeatToleranceHint: '调高后，最近听过的歌可以更早回来。',
    advanced: '高级参数',
    seedConceptTitle: '什么是兴趣分支（Seed）？',
    seedConceptDesc:
      '系统会从“我喜欢的音乐”中选若干首歌作为 Seed。每个 Seed 代表一条兴趣路线，并各自向网易云扩展候选；这些分支最后再合并评分。',
    seedCount: '兴趣分支数',
    seedCountHint: '1 更聚焦；数量越多，并行的兴趣路线越多、候选方向越广（1–8）。',
    shortCooldown: '短期强冷却（小时）',
    shortCooldownHint: '调大后，刚在心动模式中播过的歌要隔更久才容易再出现。',
    mediumCooldown: '中期冷却（天）',
    mediumCooldownHint: '调大后，中期重复惩罚恢复得更慢。',
    longCooldown: '长期衰减（天）',
    longCooldownHint: '调大后，心动模式会更久避开播过的歌。',
    sameArtistDistance: '同艺人最小间隔',
    sameArtistDistanceHint: '设为 2 时，同艺人的歌尽量隔开 2 首。设为 0 时不限。',
    sameSeedDistance: '同兴趣分支最小间隔',
    sameSeedDistanceHint: '设为 2 时，同一分支的歌尽量隔开 2 首。设为 0 时不限。',
    basicModeReason: '当前使用基础网易云心动模式，不运行自定义评分，因此没有推荐解释快照。',
    why: '为什么推荐这首？',
    sourceBeforeSeed: '网易云以「',
    sourceAfterSeed: '」为种子返回此候选。',
    sourceUnknown: '未记录候选的种子歌曲。',
    openingSeed: '本轮从你喜欢的歌曲中选中了这首作为主种子。',
    rankingLabel: '本地排序：',
    rankingOpening: '主种子固定在队首。',
    rankingDefault: '按综合得分和队列规则排位。',
    reasonDetails: '更多排序依据',
    upstreamRank: '网易云候选第 {rank} 位',
    reasonMore: '按你的反馈，优先安排了这个分支的歌。',
    reasonLess: '根据本轮反馈，优先换了一个分支。',
    reasonFurther: '优先选了其他分支里的不同候选。',
    blocklistShort: '屏蔽管理',
    noSnapshot: '这首歌暂无推荐依据。',
    moreLikeThis: '多来点这种',
    goFurther: '跳远一点',
    session: '本轮推荐偏好',
    sessionHint: '每次启动心动模式，就开始新一轮。',
    explore: '新鲜度',
    diversity: '风格分散',
    familiarity: '熟歌倾向',
    branchTitle: '兴趣分支的实时偏好',
    branchHint:
      '每行是一首种子带来的推荐分支。右侧显示整组在本轮的优先级。',
    played: '已听',
    queued: '已入队',
    pending: '待选',
    sessionAdjusted: '已按本轮反馈调整上面的数值。',
    boosted: '已提高这个分支的推荐优先级',
    further: '已提高探索优先级',
    seedFallback: '歌曲',
    reasonBranch: '本轮分支偏好加分',
    reasonNovel: '近期播放记录里未出现',
    reasonFamiliar: '你听过这首歌，熟悉度加分',
    reasonLiked: '已加入喜欢',
    reasonLikedCap: '部分已喜欢歌曲因比例限制让位',
    reasonBehavior: '过往播放反馈加分',
    reasonDiversity: '其他种子分支加分',
    reasonArtistSpacing: '前面的候选因同艺人间隔让位',
    reasonSeedSpacing: '前面的候选因同分支间隔让位',
    reasonFamiliarityCap: '部分熟歌因比例限制让位',
    reasonReordered: '队列重排调整了位置',
    reasonRank: '候选顺序加分',
    strategyScoreTitle: '推荐怎么排',
    strategyScoreBullets: [
      '从你喜欢的歌里选几首作种子，向网易云取候选。重复歌曲只排一次。',
      '结合网易云候选名次、你的播放记录和本轮偏好排序，尽量错开同艺人、同分支的歌曲。',
      '先播开场歌，候选够时补到 12 首。待播少于 5 首时，每次最多补 8 首。'
    ],
    strategyFeedbackTitle: '播放记录有什么用',
    strategyFeedbackBullets: [
      '很快点下一首会减分。实际听完大部分或播放时点爱心加入喜欢会加分。',
      '记录按账号保存在本机。以后再推荐这首时，近期多次一致的反馈影响更大。'
    ],
    strategyControlTitle: '四个按钮怎么用',
    strategyControlBullets: [
      '多来点这种、少来点这种，立即调整当前分支的后续推荐。',
      '跳远一点，优先找本轮较少听且候选重合较少的分支，必要时换种子。',
      '屏蔽管理可长期屏蔽单曲或歌手，随时可以解除。'
    ],
    strategyNote: '想多听或少听一点，可能只是当下的心情。前三个按钮只影响本轮的自动推荐。',
    reset: '重置本轮学习',
    resetHint: '清除本轮的按钮调整和播放反馈。',
    resetConfirm:
      '重置本轮学习？\n\n会清除本轮的按钮调整、分支偏好和播放反馈。当前队列、喜欢的歌曲、心动设置和推荐历史都会保留。',
    resetDone: '本轮学习已重置',
    removedFeedback: '已移除 {count} 条本轮播放反馈',
    blocklistTab: '黑名单',
    blocklistShortcut: '不想听？管理歌曲和歌手黑名单',
    blocklistHint: '拉黑规则长期保存，自动过滤心动推荐与播放；不会删除原歌单或喜欢记录。',
    blocklistCurrent: '当前歌曲',
    blocklistCurrentArtists: '当前歌曲的歌手',
    blocklistMultiArtists: '合唱歌手（可多选）',
    selectAllArtists: '全选',
    blockSelectedArtists: '拉黑所选',
    blocklistNoTrack: '请先播放一首歌，再从这里拉黑。',
    blocklistNoArtist: '当前歌曲没有可识别的歌手信息。',
    blockSong: '拉黑歌曲：',
    unblockSong: '解除歌曲拉黑：',
    blockArtist: '拉黑歌手：',
    unblockArtist: '解除歌手拉黑：',
    blocklistSongs: '已拉黑歌曲',
    blocklistArtists: '已拉黑歌手',
    blocklistRemove: '解除',
    blocklistEmpty: '暂无',
    blocklistAdded: '已加入黑名单',
    blocklistRemoved: '已解除拉黑',
    strongDown: '明显减少',
    down: '减少',
    neutral: '正常',
    up: '多推荐',
    strongUp: '明显多推荐'
  },
  zht: {
    title: '目前心動模式',
    subtitle: '推薦解釋與本輪控制',
    close: '關閉',
    dragHint: '點擊開啟；拖動可移動位置',
    tabsLabel: '心動模式分頁',
    currentTab: '目前',
    profileSettings: '設定',
    profileSettingsHint: '演算法開關、風格和自訂參數',
    guideTitle: '說明',
    guideHint: '評分、播放回饋和快捷操作規則',
    modeContinuousDesc: '更強調熟悉和連貫，分支少、重複容忍較高，適合長時間順聽。',
    modeBalancedDesc: '在熟悉歌曲與新發現之間保持中間狀態，適合作為穩妥的日常模式。',
    modeDiverseDesc: '從更多推薦分支取歌，降低熟歌比例。',
    modeExploreDesc: '更偏近期沒聽過的歌，盡量減少重複。',
    modeCustomDesc: '完全依下面的參數控制推薦傾向，適合自行精細調整。',
    noveltyShort: '新鮮',
    diversityShort: '跳脫',
    familiarityShort: '熟悉',
    seedShort: '分支',
    profileDisabledHint:
      '自訂演算法目前關閉：這些風格參數會保留，但下一次基礎網易雲心動模式不會使用它們。',
    algorithmEnabled: '使用自訂心動演算法',
    algorithmOnHint: '已啟用：多 Seed、個人化評分、回饋學習和滾動補歌。',
    algorithmOffHint: '已關閉：下次啟動將使用網易雲單 Seed 原始推薦順序。',
    profileMode: '心動模式風格',
    modeContinuous: '連續',
    modeBalanced: '平衡',
    modeDiverse: '跳脫',
    modeExplore: '探索',
    modeCustom: '自訂',
    diversityLabel: '風格跳脫度',
    diversityHint: '調高後，更容易聽到其他種子帶來的歌曲。',
    noveltyLabel: '新鮮度',
    noveltyHint: '調高後，更偏向近期沒聽過的歌。',
    familiarityLabel: '熟悉感',
    familiarityHint: '調高後，佇列可容納更多常聽的歌。熟悉度來自實際收聽，愛心另外加分。',
    repeatToleranceLabel: '重複容忍度',
    repeatToleranceHint: '調高後，最近聽過的歌可以更早回來。',
    advanced: '進階參數',
    seedConceptTitle: '什麼是興趣分支（Seed）？',
    seedConceptDesc:
      '系統會從「我喜歡的音樂」選若干首歌作為 Seed。每個 Seed 代表一條興趣路線，並各自向網易雲延伸候選；這些分支最後再合併評分。',
    seedCount: '興趣分支數',
    seedCountHint: '1 更聚焦；數量越多，平行的興趣路線越多、候選方向越廣（1–8）。',
    shortCooldown: '短期強冷卻（小時）',
    shortCooldownHint: '調大後，剛在心動模式中播過的歌較不容易再出現。',
    mediumCooldown: '中期冷卻（天）',
    mediumCooldownHint: '調大後，中期重複懲罰恢復得更慢。',
    longCooldown: '長期衰減（天）',
    longCooldownHint: '調大後，心動模式會更久避開播過的歌。',
    sameArtistDistance: '同藝人最小間隔',
    sameArtistDistanceHint: '設為 2 時，同藝人的歌盡量隔開 2 首。設為 0 時不限。',
    sameSeedDistance: '同興趣分支最小間隔',
    sameSeedDistanceHint: '設為 2 時，同一分支的歌盡量隔開 2 首。設為 0 時不限。',
    basicModeReason: '目前使用基礎網易雲心動模式，不執行自訂評分，因此沒有推薦解釋快照。',
    why: '為什麼推薦這首？',
    sourceBeforeSeed: '網易雲以「',
    sourceAfterSeed: '」為種子傳回此候選歌曲。',
    sourceUnknown: '未記錄候選歌曲的種子。',
    openingSeed: '本輪從你喜歡的歌曲中選中了這首作為主種子。',
    rankingLabel: '本機排序：',
    rankingOpening: '主種子固定在佇列開頭。',
    rankingDefault: '依綜合分數和佇列規則排序。',
    reasonDetails: '更多排序依據',
    upstreamRank: '網易雲候選第 {rank} 位',
    reasonMore: '依你的回饋，優先安排了這個分支的歌。',
    reasonLess: '根據本輪回饋，優先換了一個分支。',
    reasonFurther: '優先選了其他分支裡的不同候選歌曲。',
    blocklistShort: '封鎖管理',
    noSnapshot: '這首歌暫無推薦依據。',
    moreLikeThis: '多來點這種',
    goFurther: '跳遠一點',
    session: '本輪推薦偏好',
    sessionHint: '每次啟動心動模式，就開始新一輪。',
    explore: '新鮮度',
    diversity: '風格分散',
    familiarity: '熟歌傾向',
    branchTitle: '興趣分支的即時偏好',
    branchHint:
      '每一列是一首種子帶來的推薦分支。右側顯示整組在本輪的優先順序。',
    played: '已聽',
    queued: '已入隊',
    pending: '待選',
    sessionAdjusted: '已依本輪回饋調整上方的數值。',
    boosted: '已提高這個分支的推薦優先順序',
    further: '已提高探索優先順序',
    seedFallback: '歌曲',
    reasonBranch: '本輪分支偏好加分',
    reasonNovel: '近期播放記錄裡未出現',
    reasonFamiliar: '你聽過這首歌，熟悉度加分',
    reasonLiked: '已加入喜歡',
    reasonLikedCap: '部分已喜歡歌曲因比例限制讓位',
    reasonBehavior: '過往播放回饋加分',
    reasonDiversity: '其他種子分支加分',
    reasonArtistSpacing: '前面的候選歌曲因同藝人間隔讓位',
    reasonSeedSpacing: '前面的候選歌曲因同分支間隔讓位',
    reasonFamiliarityCap: '部分熟歌因比例限制讓位',
    reasonReordered: '佇列重排調整了位置',
    reasonRank: '候選順序加分',
    strategyScoreTitle: '推薦怎麼排',
    strategyScoreBullets: [
      '從你喜歡的歌裡選幾首當種子，向網易雲取得候選。重複歌曲只排一次。',
      '結合網易雲候選名次、你的播放記錄和本輪偏好排序，盡量錯開同藝人、同分支的歌曲。',
      '先播開場歌，候選足夠時補到 12 首。待播少於 5 首時，每次最多補 8 首。'
    ],
    strategyFeedbackTitle: '播放記錄有什麼用',
    strategyFeedbackBullets: [
      '很快按下一首會減分。實際聽完大部分或播放時點愛心加入喜歡會加分。',
      '記錄依帳號儲存在本機。之後再推薦這首時，近期多次一致的回饋影響更大。'
    ],
    strategyControlTitle: '四個按鈕怎麼用',
    strategyControlBullets: [
      '多來點這種、少來點這種，立即調整目前分支的後續推薦。',
      '跳遠一點，優先找本輪較少聽且候選重疊較少的分支，必要時換種子。',
      '封鎖管理可長期封鎖單曲或歌手，隨時可以解除。'
    ],
    strategyNote: '想多聽或少聽一點，可能只是當下的心情。前三個按鈕只影響本輪的自動推薦。',
    reset: '重置本輪學習',
    resetHint: '清除本輪的按鈕調整和播放回饋。',
    resetConfirm:
      '重置本輪學習？\n\n會清除本輪的按鈕調整、分支偏好和播放回饋。目前佇列、喜歡的歌曲、心動設定和推薦歷史都會保留。',
    resetDone: '本輪學習已重置',
    removedFeedback: '已移除 {count} 條本輪播放回饋',
    blocklistTab: '黑名單',
    blocklistShortcut: '不想聽？管理歌曲及歌手黑名單',
    blocklistHint: '封鎖規則會持久保存，自動過濾心動推薦與播放；不會刪除原歌單或喜歡記錄。',
    blocklistCurrent: '目前歌曲',
    blocklistCurrentArtists: '目前歌曲的歌手',
    blocklistMultiArtists: '合唱歌手（可多選）',
    selectAllArtists: '全選',
    blockSelectedArtists: '封鎖所選',
    blocklistNoTrack: '請先播放一首歌，再由此封鎖。',
    blocklistNoArtist: '目前歌曲沒有可識別的歌手資訊。',
    blockSong: '封鎖歌曲：',
    unblockSong: '取消封鎖歌曲：',
    blockArtist: '封鎖歌手：',
    unblockArtist: '取消封鎖歌手：',
    blocklistSongs: '已封鎖歌曲',
    blocklistArtists: '已封鎖歌手',
    blocklistRemove: '移除',
    blocklistEmpty: '暫無',
    blocklistAdded: '已加入黑名單',
    blocklistRemoved: '已取消封鎖',
    strongDown: '明顯減少',
    down: '減少',
    neutral: '正常',
    up: '多推薦',
    strongUp: '明顯多推薦'
  },
  en: {
    title: 'Heart Mode',
    subtitle: 'Recommendation explanation and session controls',
    close: 'Close',
    dragHint: 'Click to open; drag to move',
    tabsLabel: 'Heart Mode tabs',
    currentTab: 'Current',
    profileSettings: 'Settings',
    profileSettingsHint: 'Algorithm switch, style, and custom parameters',
    guideTitle: 'Guide',
    guideHint: 'Scoring, playback feedback, and quick-control rules',
    modeContinuousDesc:
      'Prioritizes familiarity and continuity with fewer branches and higher repeat tolerance; good for long listening sessions.',
    modeBalancedDesc:
      'Keeps a middle ground between familiar tracks and discovery; a stable everyday default.',
    modeDiverseDesc:
      'Draws from more recommendation branches and favors fewer familiar tracks.',
    modeExploreDesc:
      'Favors tracks you haven’t heard recently and discourages repeats.',
    modeCustomDesc:
      'Uses the controls below directly, for precise manual tuning of recommendation behavior.',
    noveltyShort: 'Novel',
    diversityShort: 'Diverse',
    familiarityShort: 'Familiar',
    seedShort: 'Seeds',
    profileDisabledHint:
      'The custom algorithm is off. These style settings stay saved, but the next basic NetEase Heart Mode run will not use them.',
    algorithmEnabled: 'Use custom Heart Mode algorithm',
    algorithmOnHint: 'Enabled: multi-seed scoring, feedback learning, and rolling refills.',
    algorithmOffHint:
      'Disabled: the next start will keep NetEase single-seed recommendation order.',
    profileMode: 'Heart Mode style',
    modeContinuous: 'Continuous',
    modeBalanced: 'Balanced',
    modeDiverse: 'Diverse',
    modeExplore: 'Explore',
    modeCustom: 'Custom',
    diversityLabel: 'Style diversity',
    diversityHint: 'Higher values favor tracks from other seeds.',
    noveltyLabel: 'Novelty',
    noveltyHint: 'Higher values favor tracks you have not heard recently.',
    familiarityLabel: 'Familiarity',
    familiarityHint: 'Higher values leave more room for tracks you often play. Listening builds familiarity, and a heart gives a separate boost.',
    repeatToleranceLabel: 'Repeat tolerance',
    repeatToleranceHint: 'Higher values let recently played tracks return sooner.',
    advanced: 'Advanced parameters',
    seedConceptTitle: 'What is an interest branch (Seed)?',
    seedConceptDesc:
      'The system picks liked tracks as Seeds. Each Seed represents one interest route and expands its own NetEase candidates; the branches are then merged and scored together.',
    seedCount: 'Interest branches',
    seedCountHint:
      '1 is focused; more branches broaden the parallel interest routes and candidate directions (1–8).',
    shortCooldown: 'Strong cooldown (hours)',
    shortCooldownHint: 'Higher values keep tracks you just played in Heart Mode from returning as quickly.',
    mediumCooldown: 'Medium cooldown (days)',
    mediumCooldownHint: 'Higher values make mid-term repeat penalties recover more slowly.',
    longCooldown: 'Long decay (days)',
    longCooldownHint: 'Higher values keep the repeat penalty for past Heart Mode plays active for longer.',
    sameArtistDistance: 'Same-artist minimum spacing',
    sameArtistDistanceHint:
      'Set to 2 to try to leave two tracks between songs by the same artist. Set to 0 for no limit.',
    sameSeedDistance: 'Same-interest-branch minimum spacing',
    sameSeedDistanceHint:
      'Set to 2 to try to leave two tracks between songs from the same branch. Set to 0 for no limit.',
    basicModeReason:
      'Basic NetEase Heart Mode is active. Custom scoring is disabled, so no recommendation explanation snapshot is generated.',
    why: 'Why this track?',
    sourceBeforeSeed: 'NetEase returned this candidate using “',
    sourceAfterSeed: '” as the seed.',
    sourceUnknown: 'The seed for this candidate was not recorded.',
    openingSeed: 'This track was selected from your likes as the main seed.',
    rankingLabel: 'Local ranking:',
    rankingOpening: 'The main seed opens the queue.',
    rankingDefault: 'Placed by the combined score and queue rules.',
    reasonDetails: 'More ranking factors',
    upstreamRank: 'NetEase rank {rank}',
    reasonMore: 'Your feedback prioritized this branch.',
    reasonLess: 'Your feedback prioritized another branch.',
    reasonFurther: 'Prioritized a different candidate from another branch.',
    blocklistShort: 'Blocklist',
    noSnapshot:
      'No recommendation details for this track.',
    moreLikeThis: 'More like this',
    goFurther: 'Go further',
    session: 'Current recommendation preference',
    sessionHint: 'Starting Heart Mode begins a new session.',
    explore: 'Novelty',
    diversity: 'Style spread',
    familiarity: 'Familiar-track tendency',
    branchTitle: 'Live preference for each interest branch',
    branchHint:
      'Each seed has its own branch. The label shows that branch’s priority in this session.',
    played: 'Played',
    queued: 'Queued',
    pending: 'Pending',
    sessionAdjusted:
      'The values above reflect your feedback this session.',
    boosted: 'Raised this branch’s priority',
    further: 'Raised exploration priority',
    seedFallback: 'Track',
    reasonBranch: 'Boosted by this session’s branch preference',
    reasonNovel: 'Absent from recent listening history',
    reasonFamiliar: 'Boosted by familiarity from past listening',
    reasonLiked: 'In your liked songs',
    reasonLikedCap: 'Earlier liked tracks moved back under the limit',
    reasonBehavior: 'Boosted by past playback feedback',
    reasonDiversity: 'Boosted for coming from another seed branch',
    reasonArtistSpacing: 'Earlier tracks moved back for artist spacing',
    reasonSeedSpacing: 'Earlier tracks moved back for seed spacing',
    reasonFamiliarityCap: 'Earlier familiar tracks moved back under the limit',
    reasonReordered: 'Moved during queue reordering',
    reasonRank: 'Boosted by candidate order',
    strategyScoreTitle: 'How tracks are ranked',
    strategyScoreBullets: [
      'Heart Mode uses songs from your likes as seeds to fetch NetEase candidates. Each track is queued once.',
      'NetEase rank, listening history, and session preferences shape the order. The queue tries to space tracks by the same artist or branch apart.',
      'The opening track plays first. The queue fills to 12 when enough candidates are available. With fewer than 5 tracks left, up to 8 are added.'
    ],
    strategyFeedbackTitle: 'How listening history helps',
    strategyFeedbackBullets: [
      'Skipping early lowers the score. Listening through most of a track or adding a heart during playback raises it.',
      'Feedback is saved on this device for each account and carries across sessions. Isolated or older feedback counts less.'
    ],
    strategyControlTitle: 'What the four buttons do',
    strategyControlBullets: [
      'More like this and Less like this immediately adjust upcoming recommendations from the current branch.',
      'Go further favors less-played branches with fewer shared candidates. It can bring in a new seed.',
      'Blocklist lets you block tracks or artists across sessions and unblock them anytime.'
    ],
    strategyNote: 'Wanting a little more or less of something might just be your mood right now. The first three buttons steer automatic recommendations for this session only.',
    reset: 'Reset session learning',
    resetHint: 'Clear this session’s button adjustments and playback feedback.',
    resetConfirm:
      'Reset learning for this session?\n\nThis clears button adjustments, branch preferences, and playback feedback for this session. Your queue, likes, Heart Mode settings, and recommendation history are kept.',
    resetDone: 'Session learning reset',
    removedFeedback: 'Removed {count} session feedback entries',
    blocklistTab: 'Blocklist',
    blocklistShortcut: 'Not for me? Manage blocked songs and artists',
    blocklistHint:
      'Blocks persist across sessions and filter recommendations and playback without deleting playlists or likes.',
    blocklistCurrent: 'Current track',
    blocklistCurrentArtists: 'Artists on this track',
    blocklistMultiArtists: 'Artists (select one or more)',
    selectAllArtists: 'Select all',
    blockSelectedArtists: 'Block selected',
    blocklistNoTrack: 'Play a track to block it or its artists.',
    blocklistNoArtist: 'No identifiable artists for the current track.',
    blockSong: 'Block track:',
    unblockSong: 'Unblock track:',
    blockArtist: 'Block artist:',
    unblockArtist: 'Unblock artist:',
    blocklistSongs: 'Blocked tracks',
    blocklistArtists: 'Blocked artists',
    blocklistRemove: 'Remove',
    blocklistEmpty: 'None yet',
    blocklistAdded: 'Added to blocklist',
    blocklistRemoved: 'Removed from blocklist',
    strongDown: 'Much less',
    down: 'Less',
    neutral: 'Normal',
    up: 'More',
    strongUp: 'Much more'
  }
} as const

const playerStore = usePlayerStore()
const stateStore = useNormalStateStore()
const settingsStore = useSettingsStore()
const musicBlocklistStore = useMusicBlocklistStore()
const { currentTrack } = storeToRefs(playerStore)
const { blockedSongs, blockedArtists } = storeToRefs(musicBlocklistStore)

const currentSongBlocked = computed(() =>
  currentTrack.value ? musicBlocklistStore.isSongBlocked(currentTrack.value) : false
)
const currentArtists = computed(() => {
  const track = currentTrack.value
  if (!track) return []
  const seen = new Set<string>()
  return getTrackBlockArtists(track).flatMap((artist) => {
    const key = getArtistBlockKey(artist, track)
    if (!key || seen.has(key)) return []
    seen.add(key)
    return [
      {
        id: artist.id,
        name: String(artist.name || '#' + artist.id),
        key,
        blocked: musicBlocklistStore.isArtistBlocked(artist, track)
      }
    ]
  })
})

const selectedArtistKeys = ref<string[]>([])
const availableArtists = computed(() => currentArtists.value.filter((artist) => !artist.blocked))
const canSelectArtists = computed(
  () => currentArtists.value.length > 1 && availableArtists.value.length > 0
)
const selectedArtists = computed(() =>
  availableArtists.value.filter((artist) => selectedArtistKeys.value.includes(artist.key))
)
const allArtistsSelected = computed({
  get: () => selectedArtists.value.length === availableArtists.value.length,
  set: (all: boolean) => {
    selectedArtistKeys.value = all ? availableArtists.value.map((artist) => artist.key) : []
  }
})

const skipBlockedCurrentTrack = (): void => {
  if (
    currentTrack.value &&
    playerStore.playing &&
    musicBlocklistStore.isTrackBlocked(currentTrack.value)
  ) {
    void playerStore._playNextTrack(playerStore.isPersonalFM)
  }
}

const toggleCurrentSong = (): void => {
  const track = currentTrack.value
  if (!track) return
  const key = getSongBlockKey(track)
  if (!key) return
  if (musicBlocklistStore.isSongBlocked(track)) {
    musicBlocklistStore.unblockSong(key)
    stateStore.showToast(texts.value.blocklistRemoved)
  } else if (musicBlocklistStore.blockSong(track)) {
    stateStore.showToast(texts.value.blocklistAdded)
    skipBlockedCurrentTrack()
  }
}

const blockSelectedArtists = (artists: BlockableArtist[]): void => {
  const track = currentTrack.value
  if (!track || !musicBlocklistStore.blockArtists(artists, track)) return
  selectedArtistKeys.value = []
  stateStore.showToast(texts.value.blocklistAdded)
  skipBlockedCurrentTrack()
}

const toggleCurrentArtist = (artist: (typeof currentArtists.value)[number]): void => {
  if (artist.blocked) removeBlockedArtist(artist.key)
  else blockSelectedArtists([artist])
}

const removeBlockedSong = (key: string): void => {
  musicBlocklistStore.unblockSong(key)
  stateStore.showToast(texts.value.blocklistRemoved)
}

const removeBlockedArtist = (key: string): void => {
  musicBlocklistStore.unblockArtist(key)
  stateStore.showToast(texts.value.blocklistRemoved)
}

type HeartModeCoreField = 'diversity' | 'novelty' | 'familiarity' | 'repeatTolerance'
type HeartModeAdvancedField =
  | 'seedCount'
  | 'shortCooldownHours'
  | 'mediumCooldownDays'
  | 'longCooldownDays'
  | 'maxSameArtistDistance'
  | 'maxSameSeedDistance'

const customAlgorithmEnabled = computed({
  get: () => heartModeCustomAlgorithmEnabled.value,
  set: (value: boolean) => setHeartModeCustomAlgorithmEnabled(value)
})

const selectedProfileMode = computed<HeartModeMode>({
  get: () => heartModeProfile.value.mode,
  set: (value) => applyHeartModePreset(value)
})

const profileModeOptions = computed(() => [
  { value: 'continuous' as const, label: texts.value.modeContinuous },
  { value: 'balanced' as const, label: texts.value.modeBalanced },
  { value: 'diverse' as const, label: texts.value.modeDiverse },
  { value: 'explore' as const, label: texts.value.modeExplore },
  { value: 'custom' as const, label: texts.value.modeCustom }
])

const profileSelectRef = ref<HTMLElement | null>(null)
const profileSelectTriggerRef = ref<HTMLButtonElement | null>(null)
const profileDropdownOpen = ref(false)

const focusProfileOption = (index: number): void => {
  const options =
    profileSelectRef.value?.querySelectorAll<HTMLButtonElement>('.rainbow-profile-option')
  if (!options?.length) return
  options[(index + options.length) % options.length]?.focus()
}

const openProfileDropdown = (index?: number): void => {
  profileDropdownOpen.value = true
  void nextTick(() => {
    const selectedIndex = profileModeOptions.value.findIndex(
      (option) => option.value === selectedProfileMode.value
    )
    focusProfileOption(index ?? Math.max(0, selectedIndex))
  })
}

const closeProfileDropdown = (restoreFocus = false): void => {
  profileDropdownOpen.value = false
  if (restoreFocus) void nextTick(() => profileSelectTriggerRef.value?.focus())
}

const toggleProfileDropdown = (): void => {
  if (profileDropdownOpen.value) closeProfileDropdown()
  else openProfileDropdown()
}

const selectProfileMode = (value: HeartModeMode): void => {
  selectedProfileMode.value = value
  closeProfileDropdown(true)
}

const closeProfileDropdownOnOutsideClick = (event: PointerEvent): void => {
  if (!profileSelectRef.value?.contains(event.target as Node)) closeProfileDropdown()
}

const profileCoreControls = computed<
  Array<{ key: HeartModeCoreField; label: string; value: number; hint: string }>
>(() => [
  {
    key: 'diversity',
    label: texts.value.diversityLabel,
    value: heartModeProfile.value.diversity,
    hint: texts.value.diversityHint
  },
  {
    key: 'novelty',
    label: texts.value.noveltyLabel,
    value: heartModeProfile.value.novelty,
    hint: texts.value.noveltyHint
  },
  {
    key: 'familiarity',
    label: texts.value.familiarityLabel,
    value: heartModeProfile.value.familiarity,
    hint: texts.value.familiarityHint
  },
  {
    key: 'repeatTolerance',
    label: texts.value.repeatToleranceLabel,
    value: heartModeProfile.value.repeatTolerance,
    hint: texts.value.repeatToleranceHint
  }
])

const updateProfileCore = (field: HeartModeCoreField, event: Event) => {
  const value = Number((event.target as HTMLInputElement).value)
  updateHeartModeProfile({ mode: 'custom', [field]: value })
}

const adjustProfileCoreOnWheel = (field: HeartModeCoreField, event: WheelEvent) => {
  const direction = wheelDirection(event)
  if (direction === 0) return
  const value = steppedRangeValue(heartModeProfile.value[field], 0, 100, 1, direction)
  updateHeartModeProfile({ mode: 'custom', [field]: value })
}

const updateProfileAdvanced = (field: HeartModeAdvancedField, event: Event) => {
  const value = Number((event.target as HTMLInputElement).value)
  updateHeartModeProfile({ mode: 'custom', [field]: value })
}

type HeartModePanelPage = 'main' | 'settings' | 'blocklist' | 'guide'

const panelOpen = ref(false)
const panelPage = ref<HeartModePanelPage>('main')
watch([panelOpen, panelPage], () => closeProfileDropdown())
watch(
  [
    panelOpen,
    panelPage,
    () => currentTrack.value && (getSongBlockKey(currentTrack.value) ?? currentTrack.value)
  ],
  () => {
    selectedArtistKeys.value = []
  }
)
const sessionVersion = ref(0)
const seedNames = ref<Record<string, string>>({})

const HEART_MODE_ASSISTANT_POSITION_KEY = 'vutronmusic-heart-mode-assistant-position-v1'
const ASSISTANT_SIZE = 42
const VIEWPORT_MARGIN = 10
const EDGE_STICK_THRESHOLD = 56
const DRAG_THRESHOLD = 4

const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
const assistantPosition = ref({ x: 0, y: 0 })
const isDragging = ref(false)
const suppressNextClick = ref(false)
let dragStart: {
  pointerId: number
  originX: number
  originY: number
  clientX: number
  clientY: number
} | null = null

const isDarkMode = computed(() => {
  const appearance = settingsStore.theme.appearance
  return appearance === 'dark' || (appearance === 'auto' && systemDark.value)
})

const clampAssistantPosition = (x: number, y: number) => ({
  x: Math.min(
    Math.max(VIEWPORT_MARGIN, x),
    Math.max(VIEWPORT_MARGIN, viewport.value.width - ASSISTANT_SIZE - VIEWPORT_MARGIN)
  ),
  y: Math.min(
    Math.max(VIEWPORT_MARGIN, y),
    Math.max(VIEWPORT_MARGIN, viewport.value.height - ASSISTANT_SIZE - VIEWPORT_MARGIN)
  )
})

const defaultAssistantPosition = () =>
  clampAssistantPosition(
    viewport.value.width - ASSISTANT_SIZE - VIEWPORT_MARGIN,
    viewport.value.height - 128
  )

const assistantStyle = computed(() => ({
  left: `${assistantPosition.value.x}px`,
  top: `${assistantPosition.value.y}px`
}))

const panelHorizontalClass = computed(() =>
  assistantPosition.value.x > viewport.value.width / 2 ? 'open-left' : 'open-right'
)
const panelVerticalClass = computed(() =>
  assistantPosition.value.y > viewport.value.height / 2 ? 'open-up' : 'open-down'
)
const panelStyle = computed(() => {
  const availableHeight =
    panelVerticalClass.value === 'open-up'
      ? assistantPosition.value.y - 20
      : viewport.value.height - assistantPosition.value.y - ASSISTANT_SIZE - 20
  return {
    maxHeight: `${Math.max(180, Math.min(620, availableHeight))}px`
  }
})

const texts = computed(() => TEXTS[resolveFeatureLanguage()])

const currentProfileModeLabel = computed(
  () =>
    profileModeOptions.value.find((option) => option.value === heartModeProfile.value.mode)
      ?.label ?? texts.value.modeCustom
)

const currentProfileModeDescription = computed(() => {
  switch (heartModeProfile.value.mode) {
    case 'continuous':
      return texts.value.modeContinuousDesc
    case 'balanced':
      return texts.value.modeBalancedDesc
    case 'diverse':
      return texts.value.modeDiverseDesc
    case 'explore':
      return texts.value.modeExploreDesc
    default:
      return texts.value.modeCustomDesc
  }
})

const sessionSnapshot = computed(() => ({
  version: sessionVersion.value,
  value: getCurrentHeartModeSession()
}))
const session = computed(() => sessionSnapshot.value.value)
// 所有平台都保留设置入口，不依赖当前队列或播放状态。
const effectiveProfile = computed(() => getEffectiveHeartModeProfile(session.value))
const reason = computed(() => {
  const activeSession = sessionSnapshot.value.value
  const trackId = Number(currentTrack.value?.id)
  if (!activeSession || !Number.isFinite(trackId) || trackId <= 0) return null
  return activeSession.recommendationReasons[String(trackId)] ?? null
})
const currentFeedback = computed(() => {
  const feedback = session.value?.explicitFeedback
    .filter((item) => item.trackId === Number(currentTrack.value?.id))
    .at(-1)
  return feedback?.type === 'less-like-this'
    ? t('playbackInfo.lessFeedback')
    : feedback?.type === 'more-like-this'
      ? texts.value.boosted
      : feedback?.type === 'go-further'
        ? texts.value.further
        : ''
})

const sourceSeedName = computed(() => {
  const seedId = reason.value?.sourceSeedId
  if (!seedId) return ''
  return seedNames.value[String(seedId)] || `${texts.value.seedFallback} #${seedId}`
})

const branchLabel = (score: number) => {
  if (score <= -0.6) return { label: texts.value.strongDown, tone: 'strong-down' }
  if (score <= -0.2) return { label: texts.value.down, tone: 'down' }
  if (score < 0.2) return { label: texts.value.neutral, tone: 'neutral' }
  if (score < 0.6) return { label: texts.value.up, tone: 'up' }
  return { label: texts.value.strongUp, tone: 'strong-up' }
}

const branchRows = computed(() => {
  const active = session.value
  if (!active) return []
  return (active.requestSeedIds ?? active.seedIds).map((seedId) => {
    const state = active.branchStates[String(seedId)]
    const score = Number(state?.branchScore) || 0
    return {
      seedId,
      name: seedNames.value[String(seedId)] || `Seed #${seedId}`,
      score,
      ...branchLabel(score)
    }
  })
})

const explanationItems = computed(() => {
  const current = reason.value
  if (!current) return []

  const separateLikes = current.score.likedPreference !== undefined
  const rerankReasons: string[] = []
  if (current.steering === 'more-like-this') rerankReasons.push(texts.value.reasonMore)
  if (current.steering === 'less-like-this') rerankReasons.push(texts.value.reasonLess)
  if (current.steering === 'go-further') rerankReasons.push(texts.value.reasonFurther)
  if (current.rerank.positionChanged !== false) {
    if (current.rerank.movedForArtistSpacing) rerankReasons.push(texts.value.reasonArtistSpacing)
    if (current.rerank.movedForSeedSpacing) rerankReasons.push(texts.value.reasonSeedSpacing)
    if (current.rerank.familiarityDeferred) {
      rerankReasons.push(separateLikes ? texts.value.reasonFamiliarityCap : texts.value.reasonLikedCap)
    }
    if (current.rerank.positionChanged && !rerankReasons.length) {
      rerankReasons.push(texts.value.reasonReordered)
    }
  }

  const score = current.score.contributions
  if (!score) return rerankReasons

  const scoreReasons = [
    { points: score.rankQuality, label: texts.value.reasonRank },
    { points: score.novelty, label: texts.value.reasonNovel },
    {
      points: score.familiarity,
      label: separateLikes ? texts.value.reasonFamiliar : texts.value.reasonLiked
    },
    { points: score.likedPreference ?? 0, label: texts.value.reasonLiked },
    { points: score.behavior, label: texts.value.reasonBehavior },
    { points: score.seedDiversity, label: texts.value.reasonDiversity },
    { points: score.branchPreference, label: texts.value.reasonBranch }
  ]
    .filter(({ points }) => Number.isFinite(points) && points > 0)
    .sort((a, b) => b.points - a.points)
    .map(({ label }) => label)

  return [...rerankReasons, ...scoreReasons]
})

const rankingSummary = computed(() =>
  reason.value?.originalRank === -1
    ? texts.value.rankingOpening
    : explanationItems.value[0] ?? texts.value.rankingDefault
)

const strategyItems = computed(() => [
  { title: texts.value.strategyScoreTitle, bullets: texts.value.strategyScoreBullets },
  { title: texts.value.strategyFeedbackTitle, bullets: texts.value.strategyFeedbackBullets },
  { title: texts.value.strategyControlTitle, bullets: texts.value.strategyControlBullets }
])

const persistAssistantPosition = () => {
  try {
    localStorage.setItem(HEART_MODE_ASSISTANT_POSITION_KEY, JSON.stringify(assistantPosition.value))
  } catch (error) {
    console.warn('[HeartModeAssistant] 保存浮动按钮位置失败：', error)
  }
}

const restoreAssistantPosition = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(HEART_MODE_ASSISTANT_POSITION_KEY) || 'null')
    if (stored && Number.isFinite(Number(stored.x)) && Number.isFinite(Number(stored.y))) {
      assistantPosition.value = clampAssistantPosition(Number(stored.x), Number(stored.y))
      return
    }
  } catch {
    // 使用默认位置。
  }
  assistantPosition.value = defaultAssistantPosition()
}

const startDrag = (event: PointerEvent) => {
  if (event.button !== 0) return
  dragStart = {
    pointerId: event.pointerId,
    originX: assistantPosition.value.x,
    originY: assistantPosition.value.y,
    clientX: event.clientX,
    clientY: event.clientY
  }
  isDragging.value = false
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
}

const moveDrag = (event: PointerEvent) => {
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  const dx = event.clientX - dragStart.clientX
  const dy = event.clientY - dragStart.clientY
  if (!isDragging.value && Math.hypot(dx, dy) < DRAG_THRESHOLD) return

  isDragging.value = true
  panelOpen.value = false
  assistantPosition.value = clampAssistantPosition(dragStart.originX + dx, dragStart.originY + dy)
}

const endDrag = (event: PointerEvent) => {
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  if (isDragging.value) {
    persistAssistantPosition()
    suppressNextClick.value = true
  }
  dragStart = null
  isDragging.value = false
}

const togglePanel = () => {
  if (suppressNextClick.value) {
    suppressNextClick.value = false
    return
  }
  panelOpen.value = !panelOpen.value
}

const handleViewportResize = () => {
  const previousViewport = viewport.value
  const previousPosition = assistantPosition.value

  const previousRightGap = previousViewport.width - ASSISTANT_SIZE - previousPosition.x
  const previousBottomGap = previousViewport.height - ASSISTANT_SIZE - previousPosition.y

  const stickToRight = previousRightGap <= EDGE_STICK_THRESHOLD
  const stickToBottom = previousBottomGap <= EDGE_STICK_THRESHOLD

  viewport.value = { width: window.innerWidth, height: window.innerHeight }

  const nextX = stickToRight
    ? viewport.value.width - ASSISTANT_SIZE - Math.max(VIEWPORT_MARGIN, previousRightGap)
    : previousPosition.x
  const nextY = stickToBottom
    ? viewport.value.height - ASSISTANT_SIZE - Math.max(VIEWPORT_MARGIN, previousBottomGap)
    : previousPosition.y

  assistantPosition.value = clampAssistantPosition(nextX, nextY)
  persistAssistantPosition()
}

const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
const handleColorSchemeChange = (event: MediaQueryListEvent) => {
  systemDark.value = event.matches
}

let seedNameRequest = 0
let requestedSeedIDs = ''
const loadSeedNames = async () => {
  const ids = [...new Set([...(session.value?.requestSeedIds ?? session.value?.seedIds ?? []),
    ...(reason.value?.sourceSeedId ? [reason.value.sourceSeedId] : []),
    ...(reason.value?.origins ?? []).map(({ seedId }) => seedId)])]
  const retained = new Set(ids)
  seedNames.value = Object.fromEntries(Object.entries(seedNames.value).filter(
    ([id]) => retained.has(Number(id))
  ))
  const missing = ids.filter((id) => !seedNames.value[id])
  const key = missing.join(',')
  if (key === requestedSeedIDs) return
  requestedSeedIDs = key
  const revision = ++seedNameRequest
  if (!missing.length) return

  try {
    const detail = await getTrackDetail(key)
    if (revision !== seedNameRequest) return
    const next = { ...seedNames.value }
    for (const song of detail?.songs ?? []) {
      const id = Number(song?.id)
      if (!retained.has(id)) continue
      const artists = Array.isArray(song?.ar) ? song.ar : song?.artists ?? []
      const names = artists.map((artist: any) => String(artist?.name || '').trim()).filter(Boolean)
      const name = String(song?.name || `#${id}`)
      next[id] = names.length ? `${name} — ${names.join('/')}` : name
    }
    seedNames.value = next
  } catch (error) {
    console.warn('[HeartModeAssistant] seed metadata unavailable:', error)
  } finally {
    if (revision === seedNameRequest) requestedSeedIDs = ''
  }
}

const refreshSession = () => {
  sessionVersion.value += 1
  void loadSeedNames()
}

const moreLikeThis = () => {
  if (!customAlgorithmEnabled.value) return
  const trackId = Number(currentTrack.value?.id)
  if (!Number.isFinite(trackId) || trackId <= 0) return
  const updated = boostHeartModeCurrentBranch(trackId)
  if (!updated) return
  stateStore.showToast(texts.value.boosted)
  refreshSession()
}

const lessLikeThis = () => {
  const trackId = Number(currentTrack.value?.id)
  if (!Number.isFinite(trackId) || trackId <= 0 || !customAlgorithmEnabled.value) return
  if (!reduceHeartModeCurrentBranch(trackId)) return
  stateStore.showToast(t('playbackInfo.lessFeedback'))
  refreshSession()
}

const goFurther = () => {
  if (!customAlgorithmEnabled.value) return
  const trackId = Number(currentTrack.value?.id)
  if (!Number.isFinite(trackId) || trackId <= 0) return
  const updated = steerHeartModeFurther(trackId)
  if (!updated) return
  stateStore.showToast(texts.value.further)
  refreshSession()
}

const resetLearning = () => {
  const active = session.value
  if (!active) return
  if (!window.confirm(texts.value.resetConfirm)) return

  const removed = removePlaybackFeedbackForHeartModeSession(active.id)
  resetActivePlaybackFeedbackWindow()
  resetCurrentHeartModeLearning()
  stateStore.showToast(
    `${texts.value.resetDone} · ${texts.value.removedFeedback.replace('{count}', String(removed))}`
  )
  refreshSession()
}

watch(
  () => [session.value?.id, currentTrack.value?.id] as const,
  () => {
    void loadSeedNames()
  },
  { immediate: true }
)

const onSessionChange = () => refreshSession()

onMounted(() => {
  restoreAssistantPosition()
  window.addEventListener(HEART_MODE_SESSION_CHANGE_EVENT, onSessionChange)
  window.addEventListener('pointermove', moveDrag)
  document.addEventListener('pointerdown', closeProfileDropdownOnOutsideClick)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
  window.addEventListener('resize', handleViewportResize)
  colorSchemeQuery.addEventListener('change', handleColorSchemeChange)
  void loadSeedNames()
})

onBeforeUnmount(() => {
  window.removeEventListener(HEART_MODE_SESSION_CHANGE_EVENT, onSessionChange)
  window.removeEventListener('pointermove', moveDrag)
  document.removeEventListener('pointerdown', closeProfileDropdownOnOutsideClick)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
  window.removeEventListener('resize', handleViewportResize)
  colorSchemeQuery.removeEventListener('change', handleColorSchemeChange)
})
</script>

<style scoped lang="scss">
.heart-mode-assistant {
  position: fixed;
  z-index: 520;
  color: var(--color-text);
  -webkit-app-region: no-drag;
}

.heart-mode-panel,
.heart-mode-panel button,
.heart-mode-panel input,
.heart-mode-panel select,
.heart-mode-panel label,
.heart-mode-panel summary {
  -webkit-app-region: no-drag;
}

.heart-mode-trigger {
  width: 42px;
  height: 42px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 50%;
  cursor: grab;
  touch-action: none;
  font: inherit;
  font-size: 18px;
  color: #202124;
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(16px);
  box-shadow:
    0 10px 28px rgba(0, 0, 0, 0.22),
    0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  transition:
    transform 0.15s ease,
    box-shadow 0.15s ease,
    border-color 0.15s ease;

  &:hover {
    transform: translateY(-1px);
    border-color: rgba(0, 0, 0, 0.22);
    box-shadow:
      0 12px 32px rgba(0, 0, 0, 0.26),
      0 0 0 1px rgba(255, 255, 255, 0.06) inset;
  }

  &:active {
    transform: translateY(0) scale(0.97);
  }
}

.heart-mode-assistant.dragging .heart-mode-trigger {
  cursor: grabbing;
  transform: scale(1.03);
}

.heart-mode-assistant.is-dark .heart-mode-trigger {
  color: #f5f6f7;
  background: rgba(34, 36, 40, 0.96);
  border-color: rgba(255, 255, 255, 0.18);
  box-shadow:
    0 10px 28px rgba(0, 0, 0, 0.42),
    0 0 0 1px rgba(255, 255, 255, 0.05) inset;

  &:hover {
    border-color: rgba(255, 255, 255, 0.3);
  }
}

.heart-mode-panel {
  position: absolute;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  width: min(380px, calc(100vw - 32px));
  overflow: auto;
  scrollbar-width: none;
  box-sizing: border-box;
  padding: 16px;
  border-radius: 14px;
  background: var(--color-body-bg);
  border: 1px solid rgba(128, 128, 128, 0.36);
  box-shadow:
    0 18px 48px rgba(0, 0, 0, 0.3),
    0 0 0 1px rgba(255, 255, 255, 0.035) inset;
  backdrop-filter: blur(22px);

  &.open-left {
    right: 0;
    left: auto;
  }

  &.open-right {
    left: 0;
    right: auto;
  }

  &.open-up {
    bottom: 52px;
    top: auto;
  }

  &.open-down {
    top: 52px;
    bottom: auto;
  }

  .panel-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: flex-start;
    gap: 9px;
  }
}

.panel-heading {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;

  strong {
    font-size: 16px;
  }

  span {
    font-size: 12px;
    line-height: 1.4;
    opacity: 0.56;
  }
}

.close {
  min-width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid rgba(128, 128, 128, 0.18);
  border-radius: 8px;
  background: var(--color-secondary-bg-for-transparent);
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-size: 20px;
  line-height: 1;
  opacity: 0.72;
  transition:
    background 0.12s ease,
    border-color 0.12s ease;

  &:hover {
    border-color: rgba(128, 128, 128, 0.38);
    background: color-mix(
      in srgb,
      var(--color-primary) 8%,
      var(--color-secondary-bg-for-transparent)
    );
  }
}

.panel-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: end;
  gap: 3px;
  margin: 14px -4px 0;
  padding: 0 4px;
  border-bottom: 1px solid rgba(128, 128, 128, 0.24);
}

.panel-tab {
  position: relative;
  min-width: 0;
  height: 35px;
  padding: 0 5px;
  overflow: hidden;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 9px 9px 0 0;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.58;
  transition:
    background 0.12s ease,
    border-color 0.12s ease,
    opacity 0.12s ease;

  &:hover {
    background: color-mix(
      in srgb,
      var(--color-primary) 7%,
      var(--color-secondary-bg-for-transparent)
    );
    opacity: 0.86;
  }

  &.active {
    top: 1px;
    border-color: rgba(128, 128, 128, 0.28);
    border-bottom-color: var(--color-body-bg);
    background: var(--color-body-bg);
    font-weight: 700;
    opacity: 1;
    box-shadow: 0 -2px 7px rgba(0, 0, 0, 0.05);
  }

  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--color-primary) 55%, transparent);
    outline-offset: -2px;
  }
}


.blocklist-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.blocklist-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  opacity: 0.75;
}

.blocklist-heading {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 10px;
}

.blocklist-artists-label {
  margin-top: 14px;
}

.blocklist-artist-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.blocklist-action,
.blocklist-remove {
  border: 1px solid rgba(128, 128, 128, 0.28);
  border-radius: 8px;
  background: var(--color-secondary-bg-for-transparent);
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  padding: 7px 10px;

  &:hover {
    border-color: var(--color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
}

.blocklist-action {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  text-align: start;

  > .svg-icon {
    flex: 0 0 16px;
  }

  > span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
}

.blocklist-action.active {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.artist-choice {
  box-sizing: border-box;
  padding: 6px 8px;
  gap: 5px;
}

.artist-choice input,
.artist-select-all input {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--rainbow-5, var(--mono-accent-ink, var(--color-primary))) !important;
  cursor: pointer;
}

.artist-batch {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.artist-select-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 9px;
  font-size: 12px;
  cursor: pointer;
}

.artist-confirm {
  margin-inline-start: auto;
  overflow-wrap: anywhere;

  &:disabled {
    cursor: default;
    opacity: 0.5;
  }
}

.blocklist-entry {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 9px;
  padding: 8px 0;
  border-top: 1px solid rgba(128, 128, 128, 0.15);
}

.blocklist-entry-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
  overflow-wrap: anywhere;

  strong {
    font-size: 12px;
  }

  small {
    font-size: 11px;
    opacity: 0.65;
  }
}

.blocklist-remove {
  flex-shrink: 0;
}

.blocklist-empty {
  font-size: 12px;
  opacity: 0.64;
}

.profile-card {
  margin-top: 14px;
  border: 1px solid rgba(128, 128, 128, 0.24);
  border-radius: 11px;
  background: var(--color-secondary-bg-for-transparent);
  overflow: hidden;

  > summary {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 11px 12px;
    cursor: pointer;
    user-select: none;
    list-style: none;

    &::-webkit-details-marker {
      display: none;
    }

    span {
      font-size: 13px;
      font-weight: 700;
    }

    small {
      font-size: 10.5px;
      opacity: 0.56;
    }
  }

  &[open] > summary {
    border-bottom: 1px solid rgba(128, 128, 128, 0.16);
  }
}

.profile-content {
  padding: 11px 12px 12px;
}

.profile-settings {
  --heart-settings-body-size: var(--app-global-font-size, 16px);

  .algorithm-toggle-row strong,
  .profile-field > strong,
  .profile-description > strong,
  .seed-concept > strong {
    font-size: calc(var(--heart-settings-body-size) * 1.125);
    line-height: 1.3;
  }

  .algorithm-toggle-row small,
  .profile-description > p,
  .seed-concept > p {
    font-size: var(--heart-settings-body-size);
  }
}

.algorithm-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 11px;

  > div {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 2px;
  }

  small {
    line-height: 1.4;
    opacity: 0.56;
  }
}

.mini-toggle {
  position: relative;
  flex: 0 0 42px;
  width: 42px;
  height: 24px;
  cursor: pointer;

  input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  span {
    position: absolute;
    inset: 0;
    border: 1px solid rgba(128, 128, 128, 0.28);
    border-radius: 999px;
    background: rgba(128, 128, 128, 0.22);
    transition: 0.16s ease;

    &::after {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22);
      content: '';
      transition: transform 0.16s ease;
    }
  }

  input:checked + span {
    border-color: var(--color-primary);
    background: var(--color-primary);

    &::after {
      transform: translateX(18px);
    }
  }

  input:focus-visible + span {
    outline: 2px solid color-mix(in srgb, var(--color-primary) 55%, transparent);
    outline-offset: 2px;
  }
}

.profile-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  > strong {
    min-width: 0;
    font-weight: 650;
  }

  select {
    min-width: 120px;
    min-height: 34px;
    padding: 0 30px 0 10px;
    border: 1px solid rgba(128, 128, 128, 0.28);
    border-radius: 8px;
    color: var(--color-text);
    background: var(--color-body-bg);
    font: inherit;
    cursor: pointer;
  }
}

/* The native select remains visible outside rainbow mode. Its custom
   counterpart is enabled by the rainbow stylesheet only. */
.rainbow-profile-select {
  display: none;
}

.seed-concept {
  margin-top: 10px;
  padding: 9px 10px;
  border: 1px solid color-mix(in srgb, var(--color-primary) 20%, transparent);
  border-radius: 9px;
  background: color-mix(
    in srgb,
    var(--color-primary) 6%,
    var(--color-secondary-bg-for-transparent)
  );

  strong {
    display: block;
    margin-bottom: 3px;
  }

  p {
    margin: 0;
    line-height: 1.48;
    opacity: 0.66;
  }
}

.profile-custom {
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px solid rgba(128, 128, 128, 0.14);
}

.profile-slider {
  display: block;
  margin-bottom: 9px;

  > div {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    font-size: 10.5px;
  }

  input[type='range'] {
    width: 100%;
    accent-color: var(--color-primary);
    cursor: pointer;
  }
}

.profile-control-hint {
  display: block;
  margin-top: 3px;
  font-size: 9.8px;
  line-height: 1.42;
  opacity: 0.56;
}

.profile-advanced {
  margin-top: 10px;

  > summary {
    cursor: pointer;
    font-size: 11px;
    font-weight: 650;
    opacity: 0.74;
  }
}

.profile-advanced-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 9px;

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;

    .advanced-field-label {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: 2px;

      strong {
        font-size: 9.8px;
        font-weight: 650;
        line-height: 1.3;
      }

      small {
        font-size: 8.8px;
        line-height: 1.35;
        opacity: 0.52;
      }
    }

    input {
      min-width: 0;
      height: 30px;
      box-sizing: border-box;
      padding: 0 7px;
      border: 1px solid rgba(128, 128, 128, 0.26);
      border-radius: 7px;
      color: var(--color-text);
      background: var(--color-body-bg);
      font: inherit;
    }
  }
}

.subpage-content {
  margin-top: 14px;
}

.settings-card {
  padding: 12px;
  border: 1px solid rgba(128, 128, 128, 0.22);
  border-radius: 11px;
  background: var(--color-secondary-bg-for-transparent);

  & + & {
    margin-top: 10px;
  }
}

.profile-description {
  margin-top: 11px;
  padding: 10px;
  border-radius: 9px;
  background: color-mix(
    in srgb,
    var(--color-primary) 7%,
    var(--color-secondary-bg-for-transparent)
  );

  > strong {
    display: block;
    margin-bottom: 4px;
  }

  p {
    margin: 0;
    line-height: 1.5;
    opacity: 0.68;
  }
}

.profile-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-top: 8px;

  > span {
    display: flex;
    flex-wrap: wrap;
    align-content: center;
    align-items: center;
    justify-content: center;
    gap: 0 4px;
    min-height: 24px;
    padding: 2px 3px;
    white-space: nowrap;
    border: 1px solid rgba(128, 128, 128, 0.18);
    border-radius: 999px;
    background: var(--color-body-bg);
    font-size: 9.5px;
    opacity: 0.72;
  }
}

.settings-disabled-note {
  margin-top: 9px;
  padding: 8px 9px;
  border-radius: 8px;
  background: rgba(128, 128, 128, 0.1);
  font-size: 10.5px;
  line-height: 1.45;
  opacity: 0.68;
}

.guide-page {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.guide-group {
  padding: 11px 12px;
  border: 1px solid rgba(128, 128, 128, 0.18);
  border-radius: 10px;
  background: var(--color-secondary-bg-for-transparent);

  > strong {
    display: block;
    margin-bottom: 6px;
    font-size: 13px;
  }

  ul {
    margin: 0;
    padding-left: 18px;
  }

  li {
    margin: 4px 0;
    font-size: 11.5px;
    line-height: 1.48;
    opacity: 0.72;
  }
}

.section {
  margin-top: 16px;
}

.section-title {
  margin-bottom: 5px;
  font-size: 13px;
  font-weight: 650;
  opacity: 0.82;
}

.section-hint {
  margin-bottom: 9px;
  font-size: 10.5px;
  line-height: 1.45;
  opacity: 0.52;
}

.reason-card {
  padding: 9px 10px;
  border: 1px solid rgba(128, 128, 128, 0.18);
  border-radius: 10px;
  background: var(--color-secondary-bg-for-transparent);

  .source {
    margin: 0;
    font-size: 12px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .reason-summary {
    margin: 6px 0;
    font-size: 12px;
    line-height: 1.45;
    opacity: 0.82;
  }

  .reason-details {
    font-size: 11px;
    line-height: 1.45;

    summary {
      width: fit-content;
      color: var(--color-secondary);
      cursor: pointer;
    }
  }

  ul {
    margin: 6px 0 0;
    padding-left: 16px;
    font-size: 11px;
    line-height: 1.5;
    opacity: 0.78;
  }
}

.muted {
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.55;
}

.actions {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 10px 0 12px;

  .heart-action-button {
    display: grid;
    place-items: center;
    min-width: 0;
    min-height: 34px;
    padding: 0;
    border: 0;
    transition: background-color 160ms ease, box-shadow 160ms ease;

    &:is(:hover, :active) {
      transform: none;
      filter: none;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }

    &:disabled {
      opacity: 0.42;
      cursor: default;
    }
  }

  .heart-feedback-icon {
    display: block;
    width: 20px;
    height: 20px;
    fill: currentColor;
  }
}
.explicit-feedback {
  margin: 10px 0;
  line-height: 1.6;
  font-size: 12px;
  color: var(--color-primary);
}

.heart-action-button {
  position: relative;
  z-index: 1;
  min-height: 42px;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  padding: 0 14px;
  border: 1px solid color-mix(in srgb, var(--color-primary) 78%, #ffffff 22%);
  border-radius: 10px;
  cursor: pointer;
  font: inherit;
  font-weight: 700;
  color: #fff;
  background: var(--color-primary);
  box-shadow:
    0 5px 14px color-mix(in srgb, var(--color-primary) 32%, transparent),
    0 1px 0 rgba(255, 255, 255, 0.2) inset,
    0 -1px 0 rgba(0, 0, 0, 0.1) inset;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  user-select: none;
  transition:
    transform 0.12s ease,
    box-shadow 0.12s ease,
    filter 0.12s ease,
    border-color 0.12s ease;

  &:hover {
    transform: translateY(-1px);
    filter: brightness(1.08);
    border-color: color-mix(in srgb, var(--color-primary) 58%, #ffffff 42%);
    box-shadow:
      0 7px 18px color-mix(in srgb, var(--color-primary) 38%, transparent),
      0 1px 0 rgba(255, 255, 255, 0.24) inset,
      0 -1px 0 rgba(0, 0, 0, 0.12) inset;
  }

  &:active {
    transform: translateY(1px) scale(0.985);
    filter: brightness(0.96);
    box-shadow:
      0 2px 7px color-mix(in srgb, var(--color-primary) 24%, transparent),
      0 1px 2px rgba(0, 0, 0, 0.14) inset;
  }

  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--color-primary) 65%, #ffffff 35%);
    outline-offset: 2px;
  }

  &:disabled {
    cursor: not-allowed;
    filter: grayscale(0.35);
    opacity: 0.42;
    transform: none;
    box-shadow: none;
  }
}

.heart-action-icon {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 18px;
  background: rgba(255, 255, 255, 0.18);
  font-size: 13px;
  font-weight: 800;
  line-height: 1;
}

.metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;

  > div {
    display: grid;
    grid-template-rows: 1fr auto;
    gap: 4px;
    min-width: 0;
    padding: 10px 8px 8px;
    border-radius: 9px;
  }

  span {
    font-size: 11px;
    line-height: 1.35;
    overflow-wrap: anywhere;
    opacity: 0.64;
  }

  strong {
    font-size: 16px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
}

.queue-summary,
.steering-note {
  margin-top: 9px;
  font-size: 11px;
  line-height: 1.45;
  opacity: 0.62;
}

.branch-section-title {
  margin-top: 12px;
  margin-bottom: 3px;
  font-size: 11.5px;
  font-weight: 650;
  opacity: 0.68;
}

.branch-section-hint {
  margin-bottom: 7px;
  font-size: 9.8px;
  line-height: 1.4;
  opacity: 0.5;
}

.branches {
  margin-top: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.branch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.branch-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.branch-state {
  flex: 0 0 auto;
  font-size: 11px;
  opacity: 0.75;

  &.strong-down,
  &.down {
    opacity: 0.52;
  }

  &.up,
  &.strong-up {
    font-weight: 650;
    opacity: 0.9;
  }
}

.strategy-card {
  margin-top: 16px;
  border: 1px solid rgba(128, 128, 128, 0.24);
  border-radius: 10px;
  background: var(--color-secondary-bg-for-transparent);
  overflow: hidden;

  summary {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 11px 12px;
    cursor: pointer;
    user-select: none;
    list-style: none;

    &::-webkit-details-marker {
      display: none;
    }

    span {
      font-size: 13.5px;
      font-weight: 700;
    }

    small {
      font-size: 11px;
      line-height: 1.4;
      opacity: 0.52;
    }
  }

  &[open] summary {
    border-bottom: 1px solid rgba(128, 128, 128, 0.18);
  }
}

.strategy-content {
  padding: 4px 12px 12px;
}

.strategy-group {
  padding: 9px 0;
  border-bottom: 1px solid rgba(128, 128, 128, 0.12);

  &:last-of-type {
    border-bottom: 0;
  }

  strong {
    display: block;
    margin-bottom: 5px;
    font-size: 13px;
    line-height: 1.4;
    font-weight: 700;
  }

  ul {
    margin: 0;
    padding-left: 17px;
  }

  li {
    margin: 3px 0;
    font-size: 11.5px;
    line-height: 1.48;
    opacity: 0.7;
  }
}

.strategy-note {
  margin: 0;
  padding: 9px 10px;
  border-radius: 8px;
  background: rgba(128, 128, 128, 0.1);
  font-size: 11.5px;
  line-height: 1.55;
  opacity: 0.72;
}

.reset-zone {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid rgba(128, 128, 128, 0.16);
  display: flex;
  flex-direction: column;
  gap: 6px;

  span {
    font-size: 10px;
    line-height: 1.45;
    opacity: 0.48;
  }
}

.reset-button {
  align-self: flex-start;
  min-height: 36px;
  padding: 0 12px;
  border-color: rgba(128, 128, 128, 0.42);
  color: var(--color-text);
  background: var(--color-secondary-bg-for-transparent);
  box-shadow:
    0 3px 9px rgba(0, 0, 0, 0.12),
    0 1px 0 rgba(255, 255, 255, 0.08) inset;

  .heart-action-icon {
    background: rgba(128, 128, 128, 0.18);
  }

  &:hover {
    border-color: color-mix(in srgb, var(--color-primary) 62%, transparent);
    background: color-mix(
      in srgb,
      var(--color-primary) 12%,
      var(--color-secondary-bg-for-transparent)
    );
    box-shadow: 0 5px 12px rgba(0, 0, 0, 0.15);
  }
}

.heart-mode-panel-enter-active,
.heart-mode-panel-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.heart-mode-panel-enter-from,
.heart-mode-panel-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}

@media (max-width: 680px) {
  .heart-mode-panel {
    width: min(360px, calc(100vw - 28px));
    max-height: 64vh;
  }
}
</style>
