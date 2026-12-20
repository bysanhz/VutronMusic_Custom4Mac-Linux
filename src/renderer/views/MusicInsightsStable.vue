<template>
  <div class="insights-page">
    <div class="hero rainbow-surface-hero">
      <div class="hero-intro">
        <div class="eyebrow">NETEASE INSIGHTS</div>
        <h1>{{ t('insights.title') }}</h1>
        <p>{{ t('insights.description') }}</p>
      </div>
      <div class="hero-account" :aria-label="t('insights.account.title')">
        <div class="hero-avatar">
          <img
            v-if="user.avatarUrl && !avatarFailed"
            :src="user.avatarUrl"
            alt=""
            @error="avatarFailed = true"
          />
          <svg-icon v-else icon-class="user" />
        </div>
        <div class="hero-account-details">
          <strong class="hero-nickname">{{
            user.nickname ||
            t(accountId === 'anonymous' ? 'insights.account.notLoggedIn' : 'insights.account.title')
          }}</strong>
          <span
            class="membership-badge"
            :class="membership.kind"
            role="status"
            :title="membershipExpiry"
          >
            <span class="membership-label">
              <svg
                v-if="!membershipLoading && ['vip', 'svip', 'music'].includes(membership.kind)"
                class="membership-mark"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m3 9 4-5h10l4 5-9 12L3 9Z M3 9h18 M7 4l5 17 5-17" />
              </svg>
              <span class="membership-name">{{
                membershipLoading
                  ? t('insights.account.loading')
                  : t(`insights.account.${membership.kind}`)
              }}</span>
            </span>
            <span v-if="!membershipLoading && membership.level !== null" class="membership-level"
              ><span class="membership-level-prefix">Lv.</span><strong>{{ membership.level }}</strong></span
            >
          </span>
        </div>
        <button
          type="button"
          class="refresh-button"
          :class="{ 'is-refreshing': refreshing }"
          :disabled="refreshing"
          :aria-busy="refreshing"
          :aria-label="refreshing ? t('common.refreshing') : t('common.refresh')"
          :title="
            refreshing
              ? t('common.refreshing')
              : activeTab === 'footprint'
                ? t('insights.footprint.refreshHint')
                : t('common.refresh')
          "
          @click="refreshCurrent"
        >
          <svg
            class="refresh-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path
              d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16 M8 16H3v5"
            />
          </svg>
        </button>
      </div>
      <div class="tabs">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          class="rainbow-web-tab"
          :class="{
            active: activeTab === tab.id,
            'rainbow-web-tab-1': tab.id === 'footprint',
            'rainbow-web-tab-6': tab.id === 'cloud'
          }"
          @click="activeTab = tab.id"
        >
          <svg
            class="insights-tab-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path v-if="tab.id === 'footprint'" d="M5 20v-7 M12 20V8 M19 20V3" />
            <path
              v-else
              d="M7 19a5 5 0 1 1 1.1-9.88A6.5 6.5 0 0 1 20.7 12 3.5 3.5 0 0 1 19.5 19H7Z"
            />
          </svg>
          {{ tab.label }}
        </button>
      </div>
      <svg
        class="hero-waveform"
        viewBox="0 0 160 44"
        fill="none"
        stroke="currentColor"
        stroke-width="3.5"
        stroke-linecap="round"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M5 15v14 M15 19v6 M25 17v10 M35 9v26 M45 18v8 M55 15v14 M65 7v30 M75 14v16 M85 18v8 M95 12v20 M105 5v34 M115 11v22 M125 17v10 M135 18v8 M145 20v4 M155 19v6"
        />
      </svg>
    </div>

    <section v-show="activeTab === 'footprint'" class="panel">
      <div class="section-head footprint-head">
        <div class="section-information">
          <h2>{{ t('insights.footprint.title') }}</h2>
          <p>{{ t('insights.footprint.description') }}</p>
          <dl class="sync-status-help">
            <div>
              <dt
                ><span class="sync-help-dot red" aria-hidden="true"></span
                >{{ t('insights.footprint.pendingUnsubmittedLabel') }}</dt
              >
              <dd>{{ t('insights.footprint.pendingUnsubmittedHelp') }}</dd>
            </div>
            <div>
              <dt
                ><span class="sync-help-dot amber" aria-hidden="true"></span
                >{{ t('insights.footprint.pendingSubmittedLabel') }}</dt
              >
              <dd>{{ t('insights.footprint.pendingSubmittedHelp') }}</dd>
            </div>
            <div>
              <dt
                ><span class="sync-help-dot green" aria-hidden="true"></span
                >{{ t('insights.footprint.pendingSyncedLabel') }}</dt
              >
              <dd>{{ t('insights.footprint.pendingSyncedHelp') }}</dd>
            </div>
          </dl>
          <div class="listen-threshold-setting">
            <label for="netease-listen-threshold">{{ t('insights.footprint.thresholdLabel') }}</label>
            <div class="listen-threshold-controls">
              <input
                id="netease-listen-threshold"
                type="text"
                inputmode="numeric"
                pattern="[0-9]*"
                autocomplete="off"
                :value="listenThresholdSeconds"
                @blur="updateListenThreshold"
                @keydown.enter.prevent="confirmListenThresholdOnEnter"
              />
              <span>{{ t('insights.footprint.thresholdUnit') }}</span>
            </div>
            <small>{{ t('insights.footprint.thresholdHelp', { seconds: listenThresholdSeconds }) }}</small>
          </div>
        </div>
        <div class="sync-status-panel">
          <div class="sync-status-heading">
            <strong class="sync-status-title">{{ t('insights.footprint.syncStatusTitle') }}</strong>
            <div class="sync-status-actions">
              <button
                ref="dateAuditTrigger"
                type="button"
                class="dated-audit-toggle"
                aria-haspopup="dialog"
                :disabled="!canOpenDateAudit"
                :aria-label="t('insights.footprint.dateAuditTitle')"
                :title="t('insights.footprint.dateAuditHint')"
                :aria-expanded="dateAuditExpanded"
                aria-controls="dated-audit-content"
                @click="dateAuditExpanded = !dateAuditExpanded"
              >
                {{ t('insights.footprint.dateAuditButton') }}
              </button>
              <button
                v-if="accountId !== 'anonymous'"
                type="button"
                class="clear-sync-button"
                :disabled="totalAwaitingSeconds <= 0"
                :title="
                  totalAwaitingSeconds <= 0
                    ? t('insights.footprint.clearAcceptedEmpty')
                    : t('insights.footprint.clearAcceptedHint')
                "
                @click="clearAcceptedBacklog"
              >
                {{ t('insights.footprint.clearAccepted') }}
              </button>
            </div>
          </div>
          <div class="sync-traffic-light" :lang="locale === 'zht' ? 'zh-Hant' : locale">
            <div class="sync-light-row" :class="{ active: totalUnsubmittedSeconds > 0 }">
              <b class="sync-light red" aria-hidden="true">{{
                t('insights.footprint.sendLight')
              }}</b>
              <div class="sync-light-detail">
                <span class="sync-screen-reader-only">{{
                  t('insights.footprint.pendingUnsubmittedLabel')
                }}</span>
                <strong>{{ formatPendingListenDuration(totalUnsubmittedSeconds) }}</strong>
                <small v-if="pendingUnsubmittedSeconds > 0">{{
                  t('insights.footprint.syncTodayDuration', {
                    duration: formatPendingListenDuration(pendingUnsubmittedSeconds)
                  })
                }}</small>
                <small v-if="earlierPendingNeteaseListenSeconds > 0">{{
                  t('insights.footprint.syncEarlierDuration', {
                    duration: formatPendingListenDuration(earlierPendingNeteaseListenSeconds)
                  })
                }}</small>
              </div>
            </div>
            <div class="sync-light-row" :class="{ active: submittedNeteaseListenSeconds > 0 }">
              <b class="sync-light amber" aria-hidden="true">{{
                t('insights.footprint.waitLight')
              }}</b>
              <div class="sync-light-detail">
                <span class="sync-screen-reader-only">{{
                  t('insights.footprint.pendingSubmittedLabel')
                }}</span>
                <strong>{{
                  unanchoredDayCount > 0
                    ? t('insights.footprint.dateAuditAwaitingDays', { count: awaitingDayCount })
                    : formatPendingListenDuration(submittedNeteaseListenSeconds)
                }}</strong>
                <small v-if="unanchoredDayCount > 0">{{
                  t('insights.footprint.unanchoredDays', { count: unanchoredDayCount })
                }}</small>
              </div>
            </div>
            <div
              class="sync-light-row"
              :class="{ active: visiblePendingNeteaseListenSeconds <= 0 }"
            >
              <b class="sync-light green" aria-hidden="true">{{
                t('insights.footprint.doneLight')
              }}</b>
              <div class="sync-light-detail">
                <span class="sync-screen-reader-only">{{
                  t('insights.footprint.pendingSyncedLabel')
                }}</span>
                <strong>{{
                  visiblePendingNeteaseListenSeconds <= 0
                    ? t('insights.footprint.pendingSynced')
                    : t('insights.footprint.syncWaiting')
                }}</strong>
              </div>
            </div>
          </div>
          <div
            v-if="monthReportHealth?.state !== 'stale' && monthReportAvailable === false"
            class="sync-report-unavailable"
            role="status"
          >
            {{ monthReportMessage }}
          </div>

        </div>
      </div>

      <Teleport to="body">
        <Transition name="dated-audit-popover">
          <section
            v-if="dateAuditExpanded && canOpenDateAudit"
            ref="dateAuditPanel"
            class="dated-audit-panel"
            :style="dateAuditPosition"
            role="dialog"
            :aria-label="t('insights.footprint.dateAuditTitle')"
            tabindex="-1"
          >
            <div id="dated-audit-content" class="dated-audit-content">
              <header class="dated-audit-header">
                <div>
                  <h3>{{ t('insights.footprint.dateAuditTitle') }}</h3>
                  <p>{{ t('insights.footprint.dateAuditScope') }}</p>
                </div>
                <button
                  type="button"
                  class="dated-audit-close"
                  :title="t('insights.footprint.dateAuditClose')"
                  :aria-label="t('insights.footprint.dateAuditClose')"
                  @click="closeDateAudit()"
                >
                  ×
                </button>
              </header>
              <div
                v-if="monthReportHealth?.state === 'stale' || monthReportRegressionCheckedAt"
                class="dated-audit-report-note"
                role="status"
              >
                <template v-if="monthReportHealth?.state === 'stale'">{{
                  monthReportMessage
                }}</template>
                <template v-else>
                  <span>{{ t('insights.footprint.reportWaitingForUpdate') }}</span>
                  <small>{{
                    t('insights.footprint.reportLastChecked', {
                      time: monthReportCheckFormatter.format(monthReportRegressionCheckedAt!)
                    })
                  }}</small>
                </template>
              </div>
              <div v-if="datedAudits.length" class="dated-audit-scroll">
                <table class="dated-audit-table">
                  <thead>
                    <tr>
                      <th>{{ t('insights.footprint.dateAuditDate') }}</th>
                      <th>{{ t('insights.footprint.dateAuditLocal') }}</th>
                      <th>{{ t('insights.footprint.dateAuditRemote') }}</th>
                      <th>{{ t('insights.footprint.dateAuditDifference') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <template v-for="row in datedAudits" :key="row.dateKey">
                      <tr class="dated-audit-values" :data-audit-date="row.dateKey">
                        <th scope="row">{{ row.dateKey }}</th>
                        <td>{{ formatPendingListenDuration(row.acceptedSeconds) }}</td>
                        <td>{{
                          row.reportedSeconds === null
                            ? '—'
                            : formatPendingListenDuration(row.reportedSeconds)
                        }}</td>
                        <td>{{ formatDayDifference(row.differenceSeconds) }}</td>
                      </tr>
                      <tr class="dated-audit-detail">
                        <td colspan="4">
                          <span>{{ t(`insights.footprint.dateAuditReason.${row.reason}`) }}</span>
                          <small v-if="row.withoutBaselineSeconds > 0">{{
                            t('insights.footprint.dateAuditLegacyRemainder', {
                              duration: formatPendingListenDuration(row.withoutBaselineSeconds)
                            })
                          }}</small>
                        </td>
                      </tr>
                    </template>
                  </tbody>
                </table>
              </div>
              <button
                v-if="historicalReplayPreview.count > 0"
                type="button"
                class="clear-sync-button historical-replay-button"
                :disabled="historicalReplayBusy"
                @click="replayHistoricalAccepted"
              >
                {{ t('insights.footprint.historicalReplayButton', { count: historicalReplayPreview.count }) }}
              </button>
            </div>
          </section>
        </Transition>
      </Teleport>

      <div class="metric-grid">
        <div class="metric-card rainbow-metric-card rainbow-metric-today">
          <span>{{ t('insights.footprint.todayMetric') }}</span>
          <strong>{{
            footprint.todayCount !== undefined
              ? t('insights.footprint.todayCount', { count: footprint.todayCount })
              : '—'
          }}</strong>
          <div class="metric-foot">
            <small>{{
              t('insights.footprint.todayListen', {
                duration: formatDisplayListenDuration(displayTodaySeconds)
              })
            }}</small>
            <small
              v-if="monthReportHealth && displayTodaySeconds === undefined"
              class="metric-warning"
            >
              {{ t('insights.footprint.todayDurationPending') }}
            </small>
            <small v-if="todayDataConflict" class="metric-warning">{{
              t('insights.footprint.todayDataConflict')
            }}</small>
          </div>
        </div>
        <div class="metric-card rainbow-metric-card rainbow-metric-week">
          <span>{{ t('insights.footprint.week') }}</span>
          <strong>{{ formatDisplayListenDuration(displayWeekSeconds) }}</strong>
        </div>
        <div class="metric-card rainbow-metric-card rainbow-metric-month">
          <span>{{ t('insights.footprint.month') }}</span>
          <strong>{{ formatDisplayListenDuration(displayMonthSeconds) }}</strong>
        </div>
        <div class="metric-card rainbow-metric-card rainbow-metric-total">
          <span>{{ t('insights.footprint.total') }}</span>
          <strong>{{ formatDisplayListenDuration(displayTotalSeconds) }}</strong>
        </div>
      </div>

      <ListenDurationTrend :points="recentSevenDayTrend" />

      <div class="sub-tabs">
        <button
          class="rainbow-web-tab rainbow-web-tab-4"
          :class="{ active: footprintRankMode === 'week' }"
          @click="footprintRankMode = 'week'"
        >
          {{ t('insights.footprint.weekTop') }}
        </button>
        <button
          class="rainbow-web-tab rainbow-web-tab-5"
          :class="{ active: footprintRankMode === 'all' }"
          @click="footprintRankMode = 'all'"
        >
          {{ t('insights.footprint.historyTop') }}
        </button>
        <button
          class="rainbow-web-tab rainbow-web-tab-6"
          :class="{ active: footprintRankMode === 'recent' }"
          @click="selectFootprintRankMode('recent')"
        >
          {{ t('userPage.crossDeviceRecent') }}
        </button>
      </div>

      <div class="stable-results">
        <p v-if="footprintRankMode === 'recent' && recentLoading">{{ t('userPage.recentLoading') }}</p>
        <p v-else-if="footprintRankMode === 'recent' && recentError">{{ t('userPage.recentError') }}</p>
        <InsightsTrackList
          v-show="footprintRankMode === 'week'"
          :items="footprint.weekTracks"
          :empty-text="t('insights.footprint.noWeek')"
        />
        <InsightsTrackList
          v-show="footprintRankMode === 'all'"
          :items="footprint.allTracks"
          :empty-text="t('insights.footprint.noHistory')"
        />
        <InsightsTrackList
          v-if="footprintRankMode === 'recent' && !recentLoading && !recentError"
          :items="recentTracks"
          :empty-text="t('userPage.recentEmpty')"
        />
      </div>
    </section>

    <section v-show="activeTab === 'cloud'" class="panel">
      <div class="section-head">
        <div>
          <h2>{{ t('insights.cloud.title') }}</h2>
          <p>{{ t('insights.cloud.description') }}</p>
        </div>
      </div>

      <div class="cloud-single-tools">
        <div class="cloud-tools-heading">
          <div>
            <h3>{{ t('insights.cloud.singleToolsTitle') }}</h3>
            <p>{{ t('insights.cloud.singleToolsDescription') }}</p>
          </div>
        </div>

        <div ref="cloudTrackPickerRef" class="cloud-track-select">
          <span class="cloud-track-label">{{ t('insights.cloud.track') }}</span>
          <button
            class="cloud-track-picker-trigger"
            type="button"
            :aria-expanded="cloudTrackPickerOpen"
            @click.stop="toggleCloudTrackPicker"
          >
            <span class="cloud-track-picker-value">
              {{
                selectedCloudTrack
                  ? `${cloudSongName(selectedCloudTrack)} · ${cloudSongId(selectedCloudTrack)}`
                  : t('insights.cloud.select')
              }}
            </span>
            <SvgIcon icon-class="dropdown" />
          </button>

          <div
            v-if="cloudTrackPickerOpen"
            class="cloud-track-picker-panel"
            @click.stop
            @keydown.esc.stop.prevent="closeCloudTrackPicker"
          >
            <div class="cloud-track-search">
              <SvgIcon icon-class="search" />
              <input
                ref="cloudTrackSearchInputRef"
                v-model="cloudSingleKeyword"
                type="search"
                :placeholder="
                  t('localMusic.search', {
                    target: t('insights.cloud.track')
                  })
                "
              />
            </div>

            <div class="cloud-track-picker-results">
              <button
                v-for="track in filteredCloudTracks"
                :key="cloudSongId(track)"
                type="button"
                class="cloud-track-picker-option"
                :class="{ active: cloudSongId(track) === selectedCloudSongId }"
                @click="selectCloudTrack(track)"
              >
                <span>{{ cloudSongName(track) }}</span>
                <small>{{ cloudSongId(track) }}</small>
              </button>
              <div v-if="!filteredCloudTracks.length" class="cloud-track-picker-empty">
                {{ t('insights.cloud.empty') }}
              </div>
            </div>
          </div>
        </div>

        <div class="cloud-tool-actions">
          <div class="cloud-tool-card">
            <div class="cloud-tool-card-copy">
              <strong>{{ t('insights.cloud.lyricToolTitle') }}</strong>
              <span>{{ t('insights.cloud.lyricToolDescription') }}</span>
            </div>
            <button :disabled="!selectedCloudSongId" @click="readCloudLyric">
              {{ t('insights.cloud.readLyric') }}
            </button>
          </div>

          <div class="cloud-tool-card cloud-rematch-card">
            <div class="cloud-tool-card-copy">
              <strong>{{ t('insights.cloud.rematch') }}</strong>
              <span>{{ t('insights.cloud.rematchDescription') }}</span>
            </div>
            <div class="cloud-rematch-controls">
              <label>
                <span>{{ t('insights.cloud.targetId') }}</span>
                <input
                  v-model.trim="cloudTargetSongId"
                  :placeholder="t('insights.cloud.targetPlaceholder')"
                />
                <small>{{ t('insights.cloud.targetIdHint') }}</small>
              </label>
              <button
                :disabled="!selectedCloudSongId || !cloudTargetSongId"
                @click="matchCloudSong"
              >
                {{ t('insights.cloud.rematch') }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="cloud-delete-entry">
        <div>
          <strong>{{ t('insights.cloud.deleteToolTitle') }}</strong>
          <span>{{ t('insights.cloud.deleteToolDescription') }}</span>
        </div>
        <button
          class="danger secondary-danger"
          :class="{ active: cloudBatchMode }"
          :disabled="cloudBatchDeleting || !cloudTracks.length"
          @click="toggleCloudBatchMode"
        >
          {{ cloudBatchMode ? t('insights.cloud.batchClose') : t('insights.cloud.batchDelete') }}
        </button>
      </div>

      <div v-show="cloudBatchMode && cloudTracks.length" class="cloud-batch-panel">
        <div class="cloud-batch-sticky-tools">
          <div class="cloud-batch-search">
            <SvgIcon icon-class="search" />
            <input
              v-model="cloudBatchKeyword"
              type="search"
              :placeholder="
                t('localMusic.search', {
                  target: t('insights.cloud.track')
                })
              "
            />
          </div>

          <div class="cloud-batch-toolbar">
            <label class="cloud-batch-select-all">
              <input
                type="checkbox"
                :checked="cloudBatchAllSelected"
                :disabled="cloudBatchDeleting"
                @change="toggleCloudBatchAll"
              />
              <span>{{ t('insights.cloud.batchSelectAll') }}</span>
            </label>
            <span class="cloud-batch-count">
              {{ t('insights.cloud.batchSelected', { count: cloudBatchSongIds.length }) }}
            </span>
            <button
              class="cloud-batch-clear"
              :disabled="cloudBatchDeleting || !cloudBatchSongIds.length"
              @click="clearCloudBatchSelection"
            >
              {{ t('insights.cloud.batchClearSelection') }}
            </button>
            <button
              class="danger cloud-batch-delete"
              :disabled="cloudBatchDeleting || !cloudBatchSongIds.length"
              @click="removeCloudSongs"
            >
              {{
                cloudBatchDeleting
                  ? t('insights.cloud.batchDeleting', { count: cloudBatchSongIds.length })
                  : t('insights.cloud.batchDeleteSelected', { count: cloudBatchSongIds.length })
              }}
            </button>
          </div>

          <div class="cloud-batch-range">
            <span class="cloud-batch-range-label">
              {{ t('insights.cloud.batchRange') }}
            </span>
            <span class="cloud-batch-range-hint">
              {{ t('insights.cloud.batchRangeHint') }}
            </span>
            <button
              :disabled="cloudBatchDeleting || cloudBatchSongIds.length < 2"
              @click="selectCloudBatchRange"
            >
              {{ t('insights.cloud.batchRangeSelect') }}
            </button>
          </div>
        </div>

        <div class="cloud-batch-list">
          <label
            v-for="(track, index) in filteredCloudBatchTracks"
            :key="`batch-${cloudSongId(track)}`"
            class="cloud-batch-item"
          >
            <input
              v-model="cloudBatchSongIds"
              type="checkbox"
              :value="cloudSongId(track)"
              :disabled="cloudBatchDeleting"
            />
            <span class="cloud-batch-index">{{ index + 1 }}</span>
            <span class="cloud-batch-name">{{ cloudSongName(track) }}</span>
            <span class="cloud-batch-id">{{ cloudSongId(track) }}</span>
          </label>
          <div v-if="!filteredCloudBatchTracks.length" class="cloud-batch-empty">
            {{ t('insights.cloud.searchNoResults') }}
          </div>
        </div>
      </div>

      <pre v-show="cloudLyricPreview" class="preview">{{ cloudLyricPreview }}</pre>
      <div v-show="!cloudTracks.length" class="empty">{{ t('insights.cloud.empty') }}</div>
    </section>

    <button
      class="insights-scroll-top"
      :title="t('localMusic.scrollToTop')"
      :aria-label="t('localMusic.scrollToTop')"
      @click="scrollToInsightsTop"
    >
      <SvgIcon icon-class="arrow-up-alt" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import InsightsTrackList from '../components/InsightsTrackList.vue'
import ListenDurationTrend from '../components/ListenDurationTrend.vue'
import { buildNeteaseLastSevenDays } from '../utils/neteaseListenTrend'
import SvgIcon from '../components/SvgIcon.vue'
import { useDataStore } from '../store/data'
import { usePlayerStore } from '../store/player'
import { useNormalStateStore } from '../store/state'
import {
  clearAcceptedNeteaseListenEntries,
  getNeteaseListenLedgerTotals,
  getNeteaseListenDayAudits,
  getNeteaseHistoricalReplayPreview,
  getNeteaseHistoricalReplayDiagnostics,
  getNeteaseListenReportStatus,
  getNeteaseListenSyncDiagnostics,
  localDateKey,
  neteaseListenEntries,
  provisionalNeteaseListen,
  reconcileNeteaseListenReport,
  setActiveNeteaseListenAccount
} from '../utils/neteaseListenLedger'
import { splitNeteaseSyncStatusByDay } from '../utils/neteaseSyncStatus'
import {
  getConfiguredNeteaseListenSeconds,
  setConfiguredNeteaseListenSeconds,
  MAX_NETEASE_LISTEN_SECONDS
} from '../../shared/neteaseListenThreshold'
import { deleteCloudSong, recentSongs } from '../api/discovery'
import {
  cloudLyricGet,
  cloudMatch,
  listenRealtimeReport,
  userPlayRecord,
  listenTodaySongs,
  listenTotal
} from '../api/modern'
import {
  deepFindValue,
  extractCalendarWeekListenSeconds,
  extractDailyListenSeconds,
  extractUserPlayRecord,
  extractRealtimeListenSeconds,
  extractTodayListenSeconds,
  extractTodaySongCount,
  extractTotalListenSeconds,
  getNeteaseMonthReportHealth,
  isRealtimeListenReportForMonth,
  isSuccessfulResponse
} from '../services/neteaseModern'
import { vipMembership } from '../api/auth'
import { readNeteaseMembership, unknownMembership } from '../services/neteaseMembership'

const { locale, t } = useI18n()

const tabs = computed(() => [
  { id: 'footprint' as const, label: t('insights.tabs.footprint') },
  { id: 'cloud' as const, label: t('insights.tabs.cloud') }
])

const activeTab = ref<'footprint' | 'cloud'>('footprint')
const dataStore = useDataStore()
const playerStore = usePlayerStore()
const stateStore = useNormalStateStore()
const { liked, user } = storeToRefs(dataStore)
const { showToast } = stateStore
const scrollMainTo = inject<(top: number, behavior?: string) => void>('scrollMainTo', () => {})
const scrollToInsightsTop = (): void => scrollMainTo(0, 'smooth')

const refreshing = ref(false)
const footprint = reactive<{
  todayCount?: number
  todaySeconds?: number
  weekSeconds?: number
  monthSeconds?: number
  totalSeconds?: number
  weekTracks: any[]
  allTracks: any[]
}>({ weekTracks: [], allTracks: [] })
const footprintRankMode = ref<'week' | 'all' | 'recent'>('week')
const recentTracks = ref<any[]>([])
const recentLoading = ref(false)
const recentError = ref(false)
let recentRequestId = 0
const loadRecentTracks = async (): Promise<void> => {
  if (accountId.value === 'anonymous') return
  const requestId = ++recentRequestId
  recentLoading.value = true
  recentError.value = false
  try {
    const response = await recentSongs(100)
    if (requestId !== recentRequestId) return
    if (!response || Number(response.code) !== 200) throw new Error('Recent plays unavailable')
    const items = Array.isArray(response.data?.list)
      ? response.data.list
      : Array.isArray(response.data) ? response.data : []
    recentTracks.value = items
      .map((item: any) => item?.data || item?.song || item)
      .filter((song: any) => song && (song.id || song.songId))
  } catch {
    if (requestId === recentRequestId) recentError.value = true
  } finally {
    if (requestId === recentRequestId) recentLoading.value = false
  }
}
const selectFootprintRankMode = (mode: 'week' | 'all' | 'recent'): void => {
  footprintRankMode.value = mode
  if (mode === 'recent') void loadRecentTracks()
}
const clockNow = ref(Date.now())
const listenThresholdSeconds = ref(getConfiguredNeteaseListenSeconds())
const updateListenThreshold = (event: Event): void => {
  const input = event.target as HTMLInputElement
  const raw = input.value.trim()
  // An empty input must not silently become zero (Number('') === 0).
  if (/^\d+$/.test(raw) && Number(raw) <= MAX_NETEASE_LISTEN_SECONDS) {
    listenThresholdSeconds.value = setConfiguredNeteaseListenSeconds(Number(raw))
  }
  input.value = String(listenThresholdSeconds.value)
}
const confirmListenThresholdOnEnter = (event: KeyboardEvent): void => {
  // Blur commits through the same path as clicking away from the field.
  ;(event.target as HTMLInputElement).blur()
}
const accountId = computed(() => String(user.value.userId || 'anonymous'))
const membership = ref(unknownMembership())
const membershipLoading = ref(false)
const avatarFailed = ref(false)
let membershipRevision = 0
let membershipController: AbortController | null = null
const membershipExpiry = computed(() =>
  membership.value.expiresAt === null
    ? ''
    : t('insights.account.validUntil', {
        date: new Date(membership.value.expiresAt).toLocaleDateString(locale.value)
      })
)
const refreshMembership = async (): Promise<void> => {
  const revision = ++membershipRevision
  const requestedAccount = accountId.value
  membershipController?.abort()
  membershipController = null
  if (requestedAccount === 'anonymous') {
    membership.value = unknownMembership()
    membershipLoading.value = false
    return
  }
  const controller = new AbortController()
  membershipController = controller
  membershipLoading.value = true
  try {
    const result = await vipMembership(requestedAccount, controller.signal)
    if (revision !== membershipRevision || accountId.value !== requestedAccount) return
    membership.value = readNeteaseMembership(result)
  } catch {
    if (revision === membershipRevision) membership.value = unknownMembership()
  } finally {
    if (revision === membershipRevision) {
      membershipLoading.value = false
      membershipController = null
    }
  }
}
watch(
  accountId,
  () => {
    membership.value = unknownMembership()
    avatarFailed.value = false
    void refreshMembership()
  },
  { immediate: true }
)

const startOfToday = computed(() => {
  const value = new Date(clockNow.value)
  value.setHours(0, 0, 0, 0)
  return value.getTime()
})
const endOfToday = computed(() => {
  const value = new Date(startOfToday.value)
  value.setHours(23, 59, 59, 999)
  return value.getTime()
})
const startOfWeek = computed(() => {
  const value = new Date(startOfToday.value)
  value.setDate(value.getDate() - ((value.getDay() + 6) % 7))
  return value.getTime()
})
const startOfMonth = computed(() => {
  const value = new Date(startOfToday.value)
  value.setDate(1)
  return value.getTime()
})

const todayPeriodKey = computed(() => `today:${localDateKey(startOfToday.value)}`)
const weekPeriodKey = computed(() => `week:${localDateKey(startOfWeek.value)}`)
const monthPeriodKey = computed(() => `month:${localDateKey(startOfMonth.value).slice(0, 7)}`)
const totalPeriodKey = 'total'
const monthReportAvailable = ref<boolean | null>(null)
const monthReportHealth = ref<ReturnType<typeof getNeteaseMonthReportHealth> | null>(null)
const monthReportCheck = shallowRef<{
  accountId: string
  periodKey: string
  checkedAt: number
  regressed: boolean
} | null>(null)
const monthReportRegressionCheckedAt = computed(() => {
  const check = monthReportCheck.value
  const account = accountId.value
  const period = monthPeriodKey.value
  if (account === 'anonymous') return null
  if (check?.accountId === account && check.periodKey === period) {
    return check.regressed ? check.checkedAt : null
  }
  const status = getNeteaseListenReportStatus(account, period)
  return status.regressionSeconds > 0 ? status.lastObservedAt : null
})
const monthReportCheckFormatter = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' })
)
const monthReportMessage = computed(() => {
  const health = monthReportHealth.value
  if (health?.state === 'stale') {
    return t('insights.footprint.reportDelayed', {
      date: health.latestDate ?? health.reportedMonth
    })
  }
  return t(
    health?.state === 'invalid'
      ? 'insights.footprint.reportInvalid'
      : 'insights.footprint.reportUnavailable'
  )
})
// Remote report snapshots are only retained in memory for the rolling 7-day chart.
// The durable local upload ledger is not a substitute for all cloud listening history.
const trendMonthReport = shallowRef<unknown>(undefined)
const trendWeekReport = shallowRef<unknown>(undefined)
const recentSevenDayTrend = computed(() =>
  buildNeteaseLastSevenDays(new Date(clockNow.value), trendMonthReport.value, trendWeekReport.value)
)
const sevenDaySpansLastMonth = computed(() => new Date(clockNow.value).getDate() <= 6)

const ledgerTotals = (start: number, end: number, periodKey: string) => {
  // 显式读取两个 ref，使日期范围和账本变化都能触发 computed 更新。
  void neteaseListenEntries.value
  return getNeteaseListenLedgerTotals(accountId.value, start, end, periodKey)
}
const todayLedger = computed(() =>
  ledgerTotals(startOfToday.value, endOfToday.value, todayPeriodKey.value)
)
const earlierMonthLedger = computed(() =>
  ledgerTotals(startOfMonth.value, startOfToday.value - 1, monthPeriodKey.value)
)
const ledgerUnconfirmedSeconds = (value: {
  pending: number
  accepted: number
  provisional: number
}) =>
  value.pending + value.accepted + (provisionalNeteaseListen.value.eligible ? value.provisional : 0)
// 状态栏展示今天和本月此前，避免把整周未确认时长误作今天新增。
// listen/total 的累计值更新较慢，仅用于后台轮询，不能代替本月状态。
const visiblePendingNeteaseListenSeconds = computed(
  () =>
    ledgerUnconfirmedSeconds(todayLedger.value) + ledgerUnconfirmedSeconds(earlierMonthLedger.value)
)
const backgroundPendingNeteaseListenSeconds = computed(() =>
  Math.max(
    visiblePendingNeteaseListenSeconds.value,
    ledgerUnconfirmedSeconds(
      getNeteaseListenLedgerTotals(
        accountId.value,
        Number.NEGATIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        totalPeriodKey
      )
    )
  )
)

/*
 * 四张统计卡只展示网易云服务端已经确认的账号数据。
 *
 * 本机账本属于设备局部状态；如果把 pending/accepted/provisional 直接叠加进卡片，
 * 同一账号在两台 Mac 上会因为各自 localStorage 不同而显示不同的“今日/本周/本月/累计”。
 * 未同步时长继续完整保留在右侧同步状态中，不再污染跨设备可比较的账号统计。
 */
const displayTodaySeconds = computed(() => footprint.todaySeconds)
const displayWeekSeconds = computed(() => footprint.weekSeconds)
const displayMonthSeconds = computed(() => footprint.monthSeconds)
const displayTotalSeconds = computed(() => footprint.totalSeconds)
const syncStatus = computed(() => {
  const status = splitNeteaseSyncStatusByDay(todayLedger.value, earlierMonthLedger.value)
  // The eligible in-memory remainder is already part of the same recording session.
  // On checkpoint it is replaced by a persisted entry, never added twice.
  if (provisionalNeteaseListen.value.eligible) {
    status.todayPending += status.todayProvisional
    status.earlierPending += status.earlierProvisional
  }
  return status
})
const pendingUnsubmittedSeconds = computed(() => syncStatus.value.todayPending)
const dateAuditExpanded = ref(false)
const dateAuditTrigger = ref<HTMLButtonElement | null>(null)
const dateAuditPanel = ref<HTMLElement | null>(null)
const dateAuditPosition = ref({ left: '0px', top: '0px', maxHeight: 'min(560px, 80vh)' })
const positionDateAudit = (): void => {
  if (!dateAuditExpanded.value || !dateAuditTrigger.value || !dateAuditPanel.value) return
  const anchor = dateAuditTrigger.value.getBoundingClientRect()
  const margin = 12
  const gap = 8
  if (anchor.bottom <= margin || anchor.top >= window.innerHeight - margin) {
    closeDateAudit(false)
    return
  }
  const below = Math.max(0, window.innerHeight - anchor.bottom - gap - margin)
  const above = Math.max(0, anchor.top - gap - margin)
  const opensUp = below < Math.min(280, above)
  const maxHeight = Math.min(560, opensUp ? above : below)
  const panel = dateAuditPanel.value
  const width = panel.offsetWidth
  const height = Math.min(panel.scrollHeight + 2, maxHeight)
  dateAuditPosition.value = {
    left: `${Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin))}px`,
    top: `${opensUp ? Math.max(margin, anchor.top - gap - height) : anchor.bottom + gap}px`,
    maxHeight: `${maxHeight}px`
  }
}
const closeDateAudit = (restoreFocus = true): void => {
  dateAuditExpanded.value = false
  if (restoreFocus) dateAuditTrigger.value?.focus({ preventScroll: true })
}
const handleDateAuditOutsidePointer = (event: PointerEvent): void => {
  const target = event.target as Node | null
  if (target && !dateAuditTrigger.value?.contains(target) && !dateAuditPanel.value?.contains(target)) {
    closeDateAudit(false)
  }
}
const handleDateAuditKeydown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  closeDateAudit()
}
const removeDateAuditListeners = (): void => {
  window.removeEventListener('pointerdown', handleDateAuditOutsidePointer)
  window.removeEventListener('keydown', handleDateAuditKeydown)
  window.removeEventListener('resize', positionDateAudit)
  window.removeEventListener('scroll', positionDateAudit, true)
}
watch(dateAuditExpanded, async (open) => {
  removeDateAuditListeners()
  if (!open) return
  window.addEventListener('pointerdown', handleDateAuditOutsidePointer)
  window.addEventListener('keydown', handleDateAuditKeydown)
  window.addEventListener('resize', positionDateAudit)
  window.addEventListener('scroll', positionDateAudit, true)
  await nextTick()
  positionDateAudit()
  dateAuditPanel.value?.focus({ preventScroll: true })
})
const datedAudits = computed(() => {
  void neteaseListenEntries.value
  void monthReportCheck.value
  return getNeteaseListenDayAudits(accountId.value, startOfMonth.value, endOfToday.value).filter(
    (row) =>
      row.unverifiedSeconds > 0 ||
      row.pendingSeconds > 0 ||
      row.dateKey === localDateKey(clockNow.value)
  )
})
const canOpenDateAudit = computed(
  () =>
    datedAudits.value.length > 0 ||
    monthReportHealth.value?.state === 'stale' ||
    !!monthReportRegressionCheckedAt.value
)
watch(canOpenDateAudit, (available) => {
  if (!available) closeDateAudit(false)
})
watch([datedAudits, monthReportHealth, monthReportRegressionCheckedAt], async () => {
  if (!dateAuditExpanded.value) return
  await nextTick()
  positionDateAudit()
})
const awaitingDayCount = computed(
  () => datedAudits.value.filter((row) => row.unverifiedSeconds > 0).length
)
const unanchoredDayCount = computed(
  () => datedAudits.value.filter((row) => row.withoutBaselineSeconds > 0).length
)
const submittedNeteaseListenSeconds = computed(
  () => syncStatus.value.todayAccepted + syncStatus.value.earlierAccepted
)
const earlierPendingNeteaseListenSeconds = computed(() => syncStatus.value.earlierPending)
const totalUnsubmittedSeconds = computed(
  () => pendingUnsubmittedSeconds.value + earlierPendingNeteaseListenSeconds.value
)
const totalAwaitingSeconds = computed(() => submittedNeteaseListenSeconds.value)
const formatDayDifference = (value: number | null): string => {
  if (value === null) return '—'
  const seconds = Math.round(value)
  return `${seconds > 0 ? '+' : seconds < 0 ? '−' : ''}${formatPendingListenDuration(Math.abs(seconds))}`
}
const historicalReplayBusy = ref(false)
const historicalReplayPreview = computed(() => {
  void neteaseListenEntries.value
  return getNeteaseHistoricalReplayPreview(accountId.value, clockNow.value)
})
const historicalReplayDiagnostics = computed(() => {
  void neteaseListenEntries.value
  return getNeteaseHistoricalReplayDiagnostics(accountId.value, clockNow.value)
})
const replayHistoricalAccepted = async (): Promise<void> => {
  if (historicalReplayBusy.value || historicalReplayPreview.value.count <= 0) return
  const preview = historicalReplayPreview.value
  if (
    !confirm(
      t('insights.footprint.historicalReplayConfirm', {
        count: preview.count,
        duration: formatPendingListenDuration(preview.seconds)
      })
    )
  ) {
    return
  }
  // Historical total-only attribution may have come from another device.
  // Keep this an explicitly accepted risk, never an automatic resend.
  const aggregateOnly = historicalReplayDiagnostics.value.aggregateOnlyEntries
  if (
    aggregateOnly > 0 &&
    !confirm(t('insights.footprint.historicalReplayAggregateWarning', { count: aggregateOnly }))
  ) {
    return
  }
  historicalReplayBusy.value = true
  try {
    const submitted = await playerStore.replayHistoricalNeteaseListens()
    showToast(t('insights.footprint.historicalReplayDone', { count: submitted }))
    await loadFootprint()
  } catch (error) {
    console.warn('[MusicInsights] 手动补报历史片段失败：', error)
    showToast(t('insights.footprint.historicalReplayFailed'))
  } finally {
    historicalReplayBusy.value = false
  }
}
const clearAcceptedBacklog = (): void => {
  const acceptedSeconds = totalAwaitingSeconds.value
  if (acceptedSeconds <= 0 || accountId.value === 'anonymous') return
  const duration = formatPendingListenDuration(acceptedSeconds)
  if (!confirm(t('insights.footprint.clearAcceptedConfirm', { duration }))) return
  const clearedToday = clearAcceptedNeteaseListenEntries({
    accountId: accountId.value,
    rangeStart: startOfToday.value,
    rangeEnd: endOfToday.value,
    periodKey: todayPeriodKey.value
  })
  const clearedEarlier = clearAcceptedNeteaseListenEntries({
    accountId: accountId.value,
    rangeStart: startOfMonth.value,
    rangeEnd: startOfToday.value - 1,
    periodKey: monthPeriodKey.value
  })
  if (clearedToday + clearedEarlier > 0) {
    dateAuditExpanded.value = false
    showToast(t('insights.footprint.clearAcceptedDone'))
  }
}
const todayDataConflict = computed(
  () => footprint.todayCount === 0 && Number(footprint.todaySeconds) > 0
)

const formatPendingListenDuration = (seconds: number): string => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0))
  const minutes = Math.floor(value / 60)
  const restSeconds = value % 60
  if (minutes > 0) {
    return t('insights.footprint.durationMinutesSeconds', {
      minutes,
      seconds: restSeconds
    })
  }
  return t('insights.footprint.durationSeconds', { seconds: restSeconds })
}

const formatDisplayListenDuration = (seconds?: number): string => {
  if (!Number.isFinite(seconds) || Number(seconds) < 0) return '—'
  const value = Number(seconds)
  const days = Math.floor(value / 86400)
  const hours = Math.floor((value % 86400) / 3600)
  const minutes = Math.floor((value % 3600) / 60)
  if (days > 0) return t('insights.footprint.durationDaysHours', { days, hours })
  if (hours > 0) return t('insights.footprint.durationHoursMinutes', { hours, minutes })
  return t('insights.footprint.durationMinutes', {
    minutes: Math.max(value === 0 ? 0 : 1, minutes)
  })
}

const PENDING_SYNC_INTERVAL_MS = 10_000
const REMOTE_SNAPSHOT_INTERVAL_MS = 60_000
const FAILED_REPORT_RETRY_MS = 60_000
let footprintSyncInterval: number | null = null
let footprintRequestInFlight = false
let footprintSnapshotInFlight = false
let reportRetryAfter = 0

const selectedCloudSongId = ref('')
const cloudTrackPickerOpen = ref(false)
const cloudTrackPickerRef = ref<HTMLElement | null>(null)
const cloudTrackSearchInputRef = ref<HTMLInputElement | null>(null)
const cloudSingleKeyword = ref('')
const cloudTargetSongId = ref('')
const cloudLyricPreview = ref('')
const cloudBatchMode = ref(false)
const cloudBatchKeyword = ref('')
const cloudBatchSongIds = ref<string[]>([])
const cloudBatchDeleting = ref(false)
const cloudTracks = computed(() => liked.value.cloudDisk ?? [])

const cloudTrackSearchText = (track: any): string => {
  const song = track?.simpleSong ?? track
  const artists = song?.ar ?? song?.artists ?? track?.ar ?? track?.artists ?? []
  const aliases = song?.alia ?? song?.alias ?? track?.alia ?? track?.alias ?? []
  const album = song?.al ?? song?.album ?? track?.al ?? track?.album

  return [
    cloudSongName(track),
    cloudSongId(track),
    album?.name,
    ...artists.map((artist: any) => artist?.name),
    ...(Array.isArray(aliases) ? aliases : [aliases])
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase()
}

const filteredCloudTracks = computed(() => {
  const keyword = cloudSingleKeyword.value.trim().toLocaleLowerCase()
  if (!keyword) return cloudTracks.value
  return cloudTracks.value.filter((track) => cloudTrackSearchText(track).includes(keyword))
})

const selectedCloudTrack = computed(
  () => cloudTracks.value.find((track) => cloudSongId(track) === selectedCloudSongId.value) ?? null
)

const filteredCloudBatchTracks = computed(() => {
  const keyword = cloudBatchKeyword.value.trim().toLocaleLowerCase()
  if (!keyword) return cloudTracks.value
  return cloudTracks.value.filter((track) => cloudTrackSearchText(track).includes(keyword))
})

const closeCloudTrackPicker = (): void => {
  cloudTrackPickerOpen.value = false
}

const toggleCloudTrackPicker = (): void => {
  cloudTrackPickerOpen.value = !cloudTrackPickerOpen.value
  if (!cloudTrackPickerOpen.value) return
  void nextTick(() => {
    cloudTrackSearchInputRef.value?.focus()
    cloudTrackSearchInputRef.value?.select()
  })
}

const selectCloudTrack = (track: any): void => {
  selectedCloudSongId.value = cloudSongId(track)
  cloudSingleKeyword.value = ''
  cloudTrackPickerOpen.value = false
}

const handleCloudTrackPickerOutsidePointer = (event: PointerEvent): void => {
  if (!cloudTrackPickerOpen.value) return
  const target = event.target
  if (target instanceof Node && cloudTrackPickerRef.value?.contains(target)) return
  closeCloudTrackPicker()
}

const cloudBatchAllSelected = computed(() => {
  const ids = filteredCloudBatchTracks.value.map(cloudSongId).filter(Boolean)
  if (!ids.length) return false
  const selected = new Set(cloudBatchSongIds.value)
  return ids.every((id) => selected.has(id))
})

const safeRequest = async <T,>(request: Promise<T> | T, label: string): Promise<T | undefined> => {
  try {
    return await request
  } catch (error) {
    console.warn(`[MusicInsights] ${label} 失败：`, error)
    return undefined
  }
}

// A successful PLV/PLD upload receipt does not establish that NetEase's
// minute-granularity reports have ingested the corresponding playback duration.
// Persist a small summary when the accepted backlog has aged for 10+ minutes,
// so a later main.log can distinguish an upstream reporting delay from a local
// reconciliation error. No account ID or private source URL is logged.
let lastListenSyncHealthAt = 0
const reportListenSyncHealth = (monthReportSeconds?: number): void => {
  if (accountId.value === 'anonymous') return
  const now = Date.now()
  if (now - lastListenSyncHealthAt < 60_000) return

  const diagnosis = getNeteaseListenSyncDiagnostics(accountId.value)
  if (diagnosis.acceptedSeconds <= 0 || diagnosis.oldestAcceptedAgeMinutes < 10) return
  lastListenSyncHealthAt = now
  window.mainApi?.send('listen-sync-health', {
    ...diagnosis,
    dayAudits: getNeteaseListenDayAudits(accountId.value, startOfMonth.value, endOfToday.value)
      .filter((row) => row.unverifiedSeconds > 0)
      .slice(0, 14),
    monthReportAvailable: monthReportAvailable.value === true,
    monthReportState: monthReportHealth.value?.state ?? null,
    monthReportLatestDate: monthReportHealth.value?.latestDate ?? null,
    monthReportExpectedMonth: monthReportHealth.value?.expectedMonth ?? null,
    todayDurationAvailable: footprint.todaySeconds !== undefined,
    monthReportSeconds: monthReportSeconds ?? null,
    monthReportRegressionSeconds: diagnosis.monthReportRegressionSeconds,
    monthBaselineSeconds: diagnosis.monthBaselineSeconds
  })
}

const reconcileEarlierDaysFromMonthReport = (report: any, requestedAt: number): void => {
  if (!report) return
  const monthKey = monthPeriodKey.value.slice(6)
  const todayKey = localDateKey(clockNow.value)
  // Only explicitly dated rows can provide evidence for a particular closed day.
  for (const { dateKey, seconds } of extractDailyListenSeconds(report, true)) {
    if (!dateKey.startsWith(monthKey) || dateKey >= todayKey) continue
    if (
      !neteaseListenEntries.value.some(
        (entry) => entry.accountId === accountId.value && entry.dateKey === dateKey
      )
    ) {
      continue
    }
    const [year, month, day] = dateKey.split('-').map(Number)
    reconcileNeteaseListenReport({
      accountId: accountId.value,
      periodKey: `today:${dateKey}`,
      rangeStart: new Date(year, month - 1, day).getTime(),
      rangeEnd: new Date(year, month - 1, day + 1).getTime() - 1,
      remoteSeconds: seconds,
      finalizedDay: true,
      requestedAt
    })
  }
}

const reconcileMonthReport = (remoteSeconds: number | undefined): void => {
  if (remoteSeconds === undefined) return
  const account = accountId.value
  const period = monthPeriodKey.value
  reconcileNeteaseListenReport({
    accountId: account,
    periodKey: period,
    rangeStart: startOfMonth.value,
    rangeEnd: endOfToday.value,
    remoteSeconds
  })
  monthReportCheck.value = {
    accountId: account,
    periodKey: period,
    checkedAt: Date.now(),
    regressed: getNeteaseListenReportStatus(account, period).regressionSeconds > 0
  }
}

const loadFootprint = async (): Promise<void> => {
  if (footprintRequestInFlight) return
  footprintRequestInFlight = true
  const requestedAccount = accountId.value
  const requestedAt = Date.now()

  try {
    const uid = user.value.userId
    const [today, week, month, total, weekRecord, allRecord] = await Promise.all([
      safeRequest(listenTodaySongs(), '今日听歌'),
      safeRequest(listenRealtimeReport('week'), '本周听歌'),
      safeRequest(listenRealtimeReport('month'), '本月听歌'),
      safeRequest(listenTotal(), '累计听歌'),
      uid ? safeRequest(userPlayRecord(uid, 1), '本周真实播放记录') : Promise.resolve(undefined),
      uid ? safeRequest(userPlayRecord(uid, 0), '历史真实播放记录') : Promise.resolve(undefined)
    ])
    if (accountId.value !== requestedAccount) return
    const currentMonth = isRealtimeListenReportForMonth(month, monthPeriodKey.value.slice(6))
      ? month
      : undefined
    trendMonthReport.value = currentMonth
    trendWeekReport.value = week
    monthReportHealth.value = getNeteaseMonthReportHealth(month, new Date(clockNow.value))

    // 今日歌曲数继续使用专用接口；时长从 month 的逐日详情读取，避免周边界歧义。
    const nextTodayCount = extractTodaySongCount(today, week)
    if (nextTodayCount !== undefined) footprint.todayCount = nextTodayCount
    const currentDate = new Date(clockNow.value)
    const nextTodaySeconds =
      extractTodayListenSeconds(currentMonth, currentDate, true) ??
      extractTodayListenSeconds(week, currentDate, true)
    footprint.todaySeconds = nextTodaySeconds
    const confirmedTodaySeconds = nextTodaySeconds

    // UI 的“本周”固定定义为周一 00:00 至今天，不直接采用网易云 week 周期边界。
    const nextRemoteWeekSeconds = extractCalendarWeekListenSeconds(currentMonth, currentDate, week)
    footprint.weekSeconds = nextRemoteWeekSeconds
    const nextMonthSeconds = extractRealtimeListenSeconds(currentMonth)
    monthReportAvailable.value = nextMonthSeconds !== undefined
    footprint.monthSeconds = nextMonthSeconds
    reportRetryAfter =
      !isSuccessfulResponse(today) ||
      nextMonthSeconds === undefined ||
      extractTotalListenSeconds(total) === undefined
        ? Date.now() + FAILED_REPORT_RETRY_MS
        : 0

    reconcileNeteaseListenReport({
      accountId: accountId.value,
      periodKey: weekPeriodKey.value,
      rangeStart: startOfWeek.value,
      rangeEnd: endOfToday.value,
      remoteSeconds: nextRemoteWeekSeconds
    })
    const nextTotalSeconds = extractTotalListenSeconds(total)
    if (nextTotalSeconds !== undefined) footprint.totalSeconds = nextTotalSeconds

    reconcileNeteaseListenReport({
      accountId: accountId.value,
      periodKey: todayPeriodKey.value,
      rangeStart: startOfToday.value,
      rangeEnd: endOfToday.value,
      remoteSeconds: confirmedTodaySeconds,
      requestedAt
    })
    reconcileMonthReport(nextMonthSeconds)
    reconcileEarlierDaysFromMonthReport(currentMonth, requestedAt)
    reconcileNeteaseListenReport({
      accountId: accountId.value,
      periodKey: totalPeriodKey,
      rangeStart: Number.NEGATIVE_INFINITY,
      rangeEnd: Number.POSITIVE_INFINITY,
      remoteSeconds: nextTotalSeconds
    })

    reportListenSyncHealth(nextMonthSeconds)

    if (weekRecord) footprint.weekTracks = extractUserPlayRecord(weekRecord, 'week')
    if (allRecord) footprint.allTracks = extractUserPlayRecord(allRecord, 'all')
  } finally {
    footprintRequestInFlight = false
    if (accountId.value !== requestedAccount) void loadFootprint()
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms))

/**
 * 轻量刷新网易云账号统计快照。
 *
 * 今日歌曲数也必须跟随轻量轮询刷新；否则页面打开后它只在手动刷新/重新进入页面时更新，
 * 两台设备即使登录同一账号，也可能长时间显示不同的首数。
 *
 * 这里不请求两份播放排行，只更新今日歌曲数、今日/本周/本月时长及累计时长。
 */
const refreshPendingRemoteDuration = async (): Promise<void> => {
  if (footprintSnapshotInFlight || footprintRequestInFlight || Date.now() < reportRetryAfter) return
  footprintSnapshotInFlight = true
  const requestedAccount = accountId.value
  const requestedAt = Date.now()

  try {
    const [today, month, total] = await Promise.all([
      safeRequest(listenTodaySongs(), '刷新今日听歌'),
      safeRequest(listenRealtimeReport('month'), '确认听歌时长同步'),
      safeRequest(listenTotal(), '确认累计听歌时长同步')
    ])
    if (accountId.value !== requestedAccount) return
    const currentMonth = isRealtimeListenReportForMonth(month, monthPeriodKey.value.slice(6))
      ? month
      : undefined
    trendMonthReport.value = currentMonth

    const nextTodayCount = extractTodaySongCount(today)
    if (nextTodayCount !== undefined) footprint.todayCount = nextTodayCount

    const nextTotalSeconds = extractTotalListenSeconds(total)
    if (nextTotalSeconds !== undefined) {
      footprint.totalSeconds = nextTotalSeconds
      reconcileNeteaseListenReport({
        accountId: accountId.value,
        periodKey: totalPeriodKey,
        rangeStart: Number.NEGATIVE_INFINITY,
        rangeEnd: Number.POSITIVE_INFINITY,
        remoteSeconds: nextTotalSeconds
      })
    }
    monthReportHealth.value = getNeteaseMonthReportHealth(month, new Date(clockNow.value))
    const nextMonthSeconds = extractRealtimeListenSeconds(currentMonth)
    monthReportAvailable.value = nextMonthSeconds !== undefined
    footprint.monthSeconds = nextMonthSeconds
    reportRetryAfter =
      !isSuccessfulResponse(today) ||
      nextMonthSeconds === undefined ||
      nextTotalSeconds === undefined
        ? Date.now() + FAILED_REPORT_RETRY_MS
        : 0
    const currentDate = new Date(clockNow.value)
    let week: any
    let nextRemoteWeekSeconds = extractCalendarWeekListenSeconds(currentMonth, currentDate)
    let nextTodaySeconds = extractTodayListenSeconds(currentMonth, currentDate, true)

    // A delayed/missing month report must not suppress the independent week
    // request. It may already contain today's explicitly dated duration.
    if (
      !currentMonth ||
      nextTodaySeconds === undefined ||
      nextRemoteWeekSeconds === undefined ||
      nextTodayCount === undefined ||
      sevenDaySpansLastMonth.value
    ) {
      week = await safeRequest(listenRealtimeReport('week'), '确认本周听歌时长同步')
      if (accountId.value !== requestedAccount) return
      trendWeekReport.value = week
      nextRemoteWeekSeconds = extractCalendarWeekListenSeconds(currentMonth, currentDate, week)
      nextTodaySeconds ??= extractTodayListenSeconds(week, currentDate, true)
      if (nextTodayCount === undefined) {
        const fallbackCount = extractTodaySongCount(today, week)
        if (fallbackCount !== undefined) footprint.todayCount = fallbackCount
      }
    }
    const confirmedTodaySeconds = nextTodaySeconds
    footprint.todaySeconds = nextTodaySeconds
    footprint.weekSeconds = nextRemoteWeekSeconds

    if (nextRemoteWeekSeconds !== undefined) {
      footprint.weekSeconds = nextRemoteWeekSeconds
      reconcileNeteaseListenReport({
        accountId: accountId.value,
        periodKey: weekPeriodKey.value,
        rangeStart: startOfWeek.value,
        rangeEnd: endOfToday.value,
        remoteSeconds: nextRemoteWeekSeconds
      })
    }
    reconcileMonthReport(nextMonthSeconds)
    reconcileEarlierDaysFromMonthReport(currentMonth, requestedAt)
    if (nextTodaySeconds !== undefined) {
      footprint.todaySeconds = nextTodaySeconds
      reconcileNeteaseListenReport({
        accountId: accountId.value,
        periodKey: todayPeriodKey.value,
        rangeStart: startOfToday.value,
        rangeEnd: endOfToday.value,
        remoteSeconds: confirmedTodaySeconds,
        requestedAt
      })
    }
    reportListenSyncHealth(nextMonthSeconds)
  } finally {
    footprintSnapshotInFlight = false
  }
}

/**
 * 手动刷新时先 checkpoint 当前歌曲尚未提交的有效收听增量，再完整刷新并进行
 * 一小段“远端确认突发轮询”。网易云写入存在最终一致性，单次立即读取经常仍是旧值；
 * 后续切歌/自然结束只补交本次播放会话剩余增量，不会重复计算已经 checkpoint 的时长。
 */
const refreshFootprintWithConfirmation = async (): Promise<void> => {
  // “刷新”不仅重新读取网易云，还先把当前歌曲尚未提交的真实收听增量做一次 checkpoint。
  // 这样无需等切歌/自然结束，已经听过的当前歌曲时长也会立即进入远端同步流程。
  await playerStore.syncCurrentNeteaseListenCheckpoint()
  await loadFootprint()
  if (visiblePendingNeteaseListenSeconds.value <= 0) return
  if (Date.now() < reportRetryAfter) {
    showToast(t('insights.footprint.pendingRefreshNotice'))
    return
  }

  for (const delay of [900, 1800, 3200]) {
    await wait(delay)
    await refreshPendingRemoteDuration()
    if (visiblePendingNeteaseListenSeconds.value <= 0) return
  }

  showToast(t('insights.footprint.pendingRefreshNotice'))
}

const cloudSongId = (track: any): string =>
  String(track?.songId ?? track?.simpleSong?.id ?? track?.id ?? '')
const cloudSongName = (track: any): string =>
  track?.simpleSong?.name ?? track?.songName ?? track?.name ?? t('insights.cloud.unknownTrack')

const toggleCloudBatchMode = (): void => {
  if (cloudBatchDeleting.value) return
  cloudBatchMode.value = !cloudBatchMode.value
  if (!cloudBatchMode.value) {
    cloudBatchKeyword.value = ''
    cloudBatchSongIds.value = []
  }
}

const toggleCloudBatchAll = (): void => {
  if (cloudBatchDeleting.value) return

  const visibleIds = filteredCloudBatchTracks.value.map(cloudSongId).filter(Boolean)
  if (!visibleIds.length) return

  const nextSelected = new Set(cloudBatchSongIds.value)
  if (cloudBatchAllSelected.value) {
    visibleIds.forEach((id) => nextSelected.delete(id))
  } else {
    visibleIds.forEach((id) => nextSelected.add(id))
  }
  cloudBatchSongIds.value = Array.from(nextSelected)
}

const clearCloudBatchSelection = (): void => {
  if (cloudBatchDeleting.value) return
  cloudBatchSongIds.value = []
}

const selectCloudBatchRange = (): void => {
  if (cloudBatchDeleting.value) return

  const selectedIds = new Set(cloudBatchSongIds.value)
  const selectedIndexes = filteredCloudBatchTracks.value
    .map((track, index) => (selectedIds.has(cloudSongId(track)) ? index : -1))
    .filter((index) => index >= 0)

  if (selectedIndexes.length < 2) {
    showToast(t('insights.cloud.batchRangeNeedEndpoints'))
    return
  }

  // Treat the first and last checked songs in the current list as the two
  // endpoints, then add every song between them to the existing selection.
  const from = Math.min(...selectedIndexes)
  const to = Math.max(...selectedIndexes)
  const nextSelected = new Set(cloudBatchSongIds.value)

  for (const track of filteredCloudBatchTracks.value.slice(from, to + 1)) {
    const id = cloudSongId(track)
    if (id) nextSelected.add(id)
  }

  cloudBatchSongIds.value = Array.from(nextSelected)
}

const matchCloudSong = async (): Promise<void> => {
  const uid = user.value.userId
  if (!uid || !selectedCloudSongId.value || !cloudTargetSongId.value) {
    showToast(t('insights.cloud.selectAndTarget'))
    return
  }

  const result = await safeRequest(
    cloudMatch({ uid, sid: selectedCloudSongId.value, asid: cloudTargetSongId.value }),
    '云盘重新匹配'
  )
  if (!isSuccessfulResponse(result)) {
    showToast(t('insights.cloud.rematchFailed'))
    return
  }
  await safeRequest(dataStore.fetchCloudDisk(), '刷新云盘')
  showToast(t('insights.cloud.rematched'))
}

const readCloudLyric = async (): Promise<void> => {
  const uid = user.value.userId
  if (!uid || !selectedCloudSongId.value) {
    showToast(t('insights.cloud.selectFirst'))
    return
  }
  const result = await safeRequest(
    cloudLyricGet({ uid, sid: selectedCloudSongId.value }),
    '读取云盘歌词'
  )
  cloudLyricPreview.value = String(
    deepFindValue(result, ['lyric', 'lrc', 'yrc', 'content']) ?? t('insights.cloud.noLyric')
  ).slice(0, 3000)
}

const removeCloudSongs = async (): Promise<void> => {
  const ids = Array.from(
    new Set(
      cloudBatchSongIds.value.filter((id) => {
        const numericId = Number(id)
        return Boolean(id) && Number.isFinite(numericId) && numericId > 0
      })
    )
  )

  if (!ids.length) {
    showToast(t('insights.cloud.batchSelectFirst'))
    return
  }
  if (!confirm(t('insights.cloud.batchDeleteConfirm', { count: ids.length }))) return

  cloudBatchDeleting.value = true
  const failedIds: string[] = []
  let successCount = 0

  try {
    // Keep a small concurrency window: bulk deletion stays responsive without
    // flooding the NetEase endpoint when a cloud library contains many tracks.
    const DELETE_CONCURRENCY = 3
    for (let offset = 0; offset < ids.length; offset += DELETE_CONCURRENCY) {
      const batch = ids.slice(offset, offset + DELETE_CONCURRENCY)
      const results = await Promise.all(
        batch.map(async (id) => {
          const result = await safeRequest(deleteCloudSong(Number(id)), `批量删除云盘歌曲 ${id}`)
          return { id, ok: isSuccessfulResponse(result) }
        })
      )

      for (const result of results) {
        if (result.ok) successCount += 1
        else failedIds.push(result.id)
      }
    }

    selectedCloudSongId.value = failedIds.includes(selectedCloudSongId.value)
      ? selectedCloudSongId.value
      : ''
    if (!selectedCloudSongId.value) cloudLyricPreview.value = ''

    await safeRequest(dataStore.fetchCloudDisk(), '刷新云盘')
    cloudBatchSongIds.value = failedIds

    if (failedIds.length) {
      showToast(
        t('insights.cloud.batchPartial', {
          success: successCount,
          failed: failedIds.length
        })
      )
    } else {
      // Keep batch mode open after a successful deletion so the user can
      // immediately choose the next range without reopening the batch UI.
      showToast(t('insights.cloud.batchDeleted', { count: successCount }))
    }
  } finally {
    cloudBatchDeleting.value = false
  }
}

const refreshCurrent = async (): Promise<void> => {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await Promise.all([
      refreshMembership(),
      activeTab.value === 'footprint'
        ? refreshFootprintWithConfirmation()
        : safeRequest(dataStore.fetchCloudDisk(), '刷新云盘')
    ])
  } finally {
    refreshing.value = false
  }
}

const stopPendingSyncPolling = (): void => {
  if (footprintSyncInterval === null) return
  window.clearInterval(footprintSyncInterval)
  footprintSyncInterval = null
}

const startPendingSyncPolling = (): void => {
  if (
    footprintSyncInterval !== null ||
    activeTab.value !== 'footprint' ||
    backgroundPendingNeteaseListenSeconds.value <= 0
  ) {
    return
  }

  footprintSyncInterval = window.setInterval(() => {
    if (activeTab.value !== 'footprint' || backgroundPendingNeteaseListenSeconds.value <= 0) {
      stopPendingSyncPolling()
      return
    }
    void refreshPendingRemoteDuration()
  }, PENDING_SYNC_INTERVAL_MS)
}

const handleNeteaseScrobble = (): void => {
  if (activeTab.value !== 'footprint') return

  // scrobble 已经提交后，先快速确认一次；若仍未落库，10 秒轻量轮询会继续确认。
  window.setTimeout(() => {
    if (!refreshing.value) void refreshPendingRemoteDuration()
  }, 1200)
}

watch(
  cloudTracks,
  (tracks) => {
    const availableIds = new Set(tracks.map(cloudSongId).filter(Boolean))
    cloudBatchSongIds.value = cloudBatchSongIds.value.filter((id) => availableIds.has(id))
    if (!tracks.length) cloudBatchMode.value = false
  },
  { deep: false }
)

watch(
  () => [activeTab.value, backgroundPendingNeteaseListenSeconds.value] as const,
  ([tab, pendingSeconds]) => {
    if (tab === 'footprint' && pendingSeconds > 0) startPendingSyncPolling()
    else stopPendingSyncPolling()

    if (tab === 'cloud' && !cloudTracks.value.length) {
      void safeRequest(dataStore.fetchCloudDisk(), '加载云盘')
    }
  }
)

watch(accountId, () => {
  recentRequestId++
  recentTracks.value = []
  recentLoading.value = false
  recentError.value = false
  if (footprintRankMode.value === 'recent') void loadRecentTracks()
  trendMonthReport.value = undefined
  trendWeekReport.value = undefined
  monthReportAvailable.value = null
  monthReportHealth.value = null
  monthReportCheck.value = null
  footprint.todayCount = undefined
  footprint.todaySeconds = undefined
  footprint.weekSeconds = undefined
  footprint.monthSeconds = undefined
  footprint.totalSeconds = undefined
  setActiveNeteaseListenAccount(accountId.value)
  void loadFootprint()
})

let dateBoundaryTimer: number | null = null

onMounted(() => {
  setActiveNeteaseListenAccount(accountId.value)
  window.addEventListener('vutronmusic-netease-scrobble', handleNeteaseScrobble)
  window.addEventListener('pointerdown', handleCloudTrackPickerOutsidePointer)
  void loadFootprint()
  startPendingSyncPolling()
  dateBoundaryTimer = window.setInterval(() => {
    const previousDate = localDateKey(clockNow.value)
    clockNow.value = Date.now()
    if (localDateKey(clockNow.value) !== previousDate) {
      trendMonthReport.value = undefined
      trendWeekReport.value = undefined
      monthReportAvailable.value = null
      monthReportHealth.value = null
      footprint.todayCount = undefined
      footprint.todaySeconds = undefined
      footprint.weekSeconds = undefined
      footprint.monthSeconds = undefined
      void loadFootprint()
      return
    }

    // 即使本机没有 pending，也定期拉一次轻量服务端快照。
    // 这样另一台设备产生的听歌记录会在一分钟内反映到当前页面。
    if (activeTab.value === 'footprint' && !refreshing.value) {
      void refreshPendingRemoteDuration()
    }
  }, REMOTE_SNAPSHOT_INTERVAL_MS)
})

onBeforeUnmount(() => {
  removeDateAuditListeners()
  membershipRevision++
  membershipController?.abort()
  window.removeEventListener('vutronmusic-netease-scrobble', handleNeteaseScrobble)
  window.removeEventListener('pointerdown', handleCloudTrackPickerOutsidePointer)
  stopPendingSyncPolling()
  if (dateBoundaryTimer !== null) window.clearInterval(dateBoundaryTimer)
})
</script>

<style scoped lang="scss">
.insights-page {
  max-width: 1380px;
  margin: 0 auto;
  padding: 4px 0 136px;
}

.hero,
.section-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 24px;
}

.footprint-head {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(280px, 3fr);
  align-items: start;
}

.section-information {
  min-width: 0;
}

.hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, 0.9fr);
  grid-template-areas: 'intro account' 'tabs waveform';
  align-items: center;
  row-gap: 28px;
  position: relative;
  overflow: hidden;
  padding: 32px 36px;
  border-radius: 22px;
  background:
    radial-gradient(
      circle at 88% 18%,
      color-mix(in srgb, var(--color-primary) 14%, transparent) 0,
      transparent 34%
    ),
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--color-primary) 11%, var(--color-secondary-bg)),
      color-mix(in srgb, #8fa7ff 7%, var(--color-secondary-bg))
    );
  border: 1px solid color-mix(in srgb, var(--color-primary) 11%, transparent);
  box-shadow: 0 12px 28px color-mix(in srgb, var(--color-text) 6%, transparent);
  margin-bottom: 24px;

  h1 {
    margin: 4px 0 10px;
    font-size: 38px;
    line-height: 1.06;
    letter-spacing: -0.02em;
  }

  p {
    margin: 0;
    max-width: 760px;
    font-size: 15px;
    line-height: 1.65;
    opacity: 0.66;
  }

  .tabs {
    grid-area: tabs;
    margin: 0;
    align-self: end;
  }
}

.hero-intro {
  grid-area: intro;
  align-self: center;
  min-width: 0;
  flex: 1;
}

.hero-account {
  --membership-script: 'Xingkai SC', 'Xingkai TC', STXingkai, 'Kaiti SC', STKaiti, KaiTi, cursive;
  grid-area: account;
  justify-self: end;
  width: 100%;
  --membership-ink: #87632c;
  flex: 0 1 284px;
  min-width: 0;
  max-width: 360px;
  align-self: center;
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  box-sizing: border-box;

  .hero-avatar {
    width: 112px;
    height: 112px;
    border-radius: 50%;
    overflow: hidden;
    display: grid;
    place-items: center;
    background: var(--color-secondary-bg);
    color: var(--color-secondary);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-body-bg) 85%, transparent);
    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .svg-icon {
      width: 56px;
      height: 56px;
    }
  }
  .hero-account-details {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .hero-nickname {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 15px;
    font-weight: 650;
    line-height: 1.35;
  }
  .membership-badge {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 11px;
    line-height: 1.5;
    color: var(--color-secondary);
    &.vip,
    &.svip,
    &.music {
      color: var(--membership-ink);
      .membership-name,
      .membership-level {
        font-family: var(--membership-script);
        font-weight: 400;
      }
      .membership-name {
        font-size: 14px;
        letter-spacing: 0.03em;
      }
      .membership-label {
        padding: 2px 7px;
        border-radius: 5px;
        background: color-mix(in srgb, var(--membership-ink) 12%, transparent);
      }
    }
    .membership-label {
      display: inline-flex;
      align-items: center;
      min-width: 0;
      gap: 5px;
    }
    .membership-mark {
      flex: 0 0 13px;
      width: 13px;
      height: 13px;
    }
    .membership-name {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .membership-level {
      display: inline-flex;
      align-items: baseline;
      gap: 1px;
      color: var(--color-secondary);
      font-size: 12px;
      font-weight: 400;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.03em;
      white-space: nowrap;
      .membership-level-prefix {
        font-size: 12px;
      }
      strong {
        font-size: 16px;
        font-weight: 400;
        line-height: 1;
      }
    }
  }
  .refresh-button {
    position: absolute;
    top: 20px;
    right: 20px;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    margin: 0;
    border: 1px solid color-mix(in srgb, var(--color-text) 10%, transparent);
    border-radius: 50%;
    color: var(--color-secondary);
    background: color-mix(in srgb, var(--color-body-bg) 65%, transparent);
    transition:
      color 0.18s ease,
      border-color 0.18s ease,
      background-color 0.18s ease;

    .refresh-icon {
      width: 16px;
      height: 16px;
    }
    &:hover:not(:disabled) {
      color: var(--color-primary);
      border-color: color-mix(in srgb, var(--color-primary) 32%, transparent);
      background: color-mix(in srgb, var(--color-primary) 8%, var(--color-body-bg));
    }
    &:active:not(:disabled) {
      background: color-mix(in srgb, var(--color-primary) 15%, var(--color-body-bg));
    }
    &:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 3px;
    }
    &.is-refreshing {
      color: var(--color-primary);
      opacity: 0.7;
      .refresh-icon {
        animation: insights-refresh-turn 1s linear infinite;
      }
    }
  }
}

.hero-waveform {
  grid-area: waveform;
  justify-self: end;
  align-self: center;
  width: 160px;
  height: 44px;
  color: var(--color-primary);
  opacity: 0.28;
  pointer-events: none;
}

.insights-tab-icon {
  width: 16px;
  height: 16px;
  margin-right: 7px;
  vertical-align: -2px;
}

body[data-theme='dark'] .hero-account {
  --membership-ink: #dfc38d;
}

@keyframes insights-refresh-turn {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .hero-account .refresh-button.is-refreshing .refresh-icon {
    animation: none;
  }
}

.eyebrow {
  display: inline-block;
  margin-bottom: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.18em;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 9%, transparent);
}

.refresh-button,
.action-row button,
.load-more,
.tabs button,
.sub-tabs button,
.tag-list button {
  border: 0;
  cursor: pointer;
  color: var(--color-text);
  background: var(--color-secondary-bg);
}

button:disabled {
  cursor: wait;
  opacity: 0.55;
}

.refresh-button,
.action-row button,
.load-more {
  padding: 10px 16px;
  border-radius: 9px;
  font-weight: 650;
}

.tabs {
  display: flex;
  gap: 8px;
  margin: 18px 0;
  flex-wrap: wrap;

  button {
    padding: 9px 16px;
    border-radius: 999px;
    opacity: 0.68;
  }

  button.active {
    opacity: 1;
    background: var(--color-primary);
    color: white;
  }
}

.panel {
  padding: 24px 26px 30px;
  border-radius: 18px;
  background: var(--color-secondary-bg);

  h2 {
    margin: 0 0 5px;
    font-size: 25px;
  }

  h3 {
    margin: 28px 0 14px;
  }

  p {
    margin: 0;
    opacity: 0.6;
  }
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 20px 0 18px;
}

.metric-grid.compact {
  grid-template-columns: minmax(170px, 0.3fr) minmax(0, 1fr);
}

.metric-card {
  min-height: 136px;
  padding: 18px 20px;
  border-radius: 14px;
  background: var(--color-body-bg);
  display: grid;
  grid-template-rows: auto 1fr auto;
  row-gap: 8px;
  align-items: end;
  box-sizing: border-box;
  min-width: 0;

  > span {
    align-self: start;
    font-size: 12px;
    line-height: 1.35;
    opacity: 0.58;
  }

  strong {
    align-self: end;
    font-size: clamp(21px, 2vw, 25px);
    line-height: 1.2;
    letter-spacing: -0.02em;
  }

  small {
    display: block;
    align-self: end;
    min-height: 18px;
    margin-top: 0;
    font-size: 12px;
    font-weight: 650;
    line-height: 1.4;
    opacity: 0.58;
  }

  .metric-foot {
    display: grid;
    gap: 3px;
  }

  .metric-warning {
    color: #d97706;
    opacity: 0.9;
  }
}

.sync-status-panel {
  display: grid;
  align-content: start;
  gap: 8px;
  box-sizing: border-box;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--color-primary) 18%, transparent);
  border-radius: 16px;
  background: color-mix(in srgb, var(--color-body-bg) 70%, transparent);
  backdrop-filter: blur(16px) saturate(125%);
  -webkit-backdrop-filter: blur(16px) saturate(125%);
}

.sync-status-title {
  color: var(--color-text);
  font-size: 13px;
  white-space: nowrap;
}

.sync-status-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
}

.sync-status-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: 12px;

  .clear-sync-button,
  .dated-audit-toggle {
    min-height: 26px;
    margin: 0;
    padding: 3px 8px;
    border: 0;
    border-radius: 9px;
    color: var(--sync-action-accent);
    background: color-mix(
      in srgb, var(--sync-action-accent) var(--rainbow-pill-rest, 7%), transparent
    );
    box-shadow: inset 0 -2px color-mix(
      in srgb, var(--sync-action-accent) var(--rainbow-pill-line, 32%), transparent
    );
    font: inherit;
    font-size: inherit;
    font-weight: 650;
    line-height: 1.4;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background 0.12s ease,
      box-shadow 0.12s ease;

    &:hover:not(:disabled) {
      background: color-mix(
        in srgb, var(--sync-action-accent) var(--rainbow-pill-hover, 14%), transparent
      );
    }

    &:active:not(:disabled),
    &[aria-expanded='true']:not(:disabled) {
      background: color-mix(
        in srgb, var(--sync-action-accent) var(--rainbow-pill-active, 20%), transparent
      );
      box-shadow: inset 0 -3px var(--sync-action-accent);
    }

    &:focus-visible {
      outline: 2px solid var(--sync-action-accent);
      outline-offset: 2px;
    }

    &:disabled,
    &:disabled:hover {
      background: color-mix(
        in srgb, var(--sync-action-accent) var(--rainbow-pill-rest, 7%), transparent
      );
      opacity: 0.48;
      cursor: default;
    }
  }

  .dated-audit-toggle {
    --sync-action-accent: var(--date-audit-accent);
  }

  .clear-sync-button {
    --sync-action-accent: var(--color-danger, #d9534f);
  }
}

.dated-audit-panel {
  position: fixed;
  z-index: 530;
  width: min(480px, calc(100vw - 24px));
  box-sizing: border-box;
  overflow: auto;
  border: 1px solid rgb(128 128 128 / 36%);
  border-radius: 14px;
  color: var(--color-text, #202124);
  background: color-mix(in srgb, var(--color-body-bg, #fff) 92%, transparent);
  box-shadow:
    0 18px 48px rgb(0 0 0 / 30%),
    0 0 0 1px rgb(255 255 255 / 3.5%) inset;
  backdrop-filter: blur(22px);
  -webkit-app-region: no-drag;
}

.dated-audit-toggle {
  --date-audit-accent: var(--rainbow-5, #08788d);
}

body[data-theme='dark'] .dated-audit-toggle {
  --date-audit-accent: var(--rainbow-5, #74d4e5);
}

.dated-audit-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 30px;
  align-items: start;
  gap: 9px;
}

.dated-audit-close {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid rgb(128 128 128 / 18%);
  border-radius: 8px;
  background: var(--color-secondary-bg-for-transparent, rgb(128 128 128 / 8%));
  color: inherit;
  font: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;

  &:hover {
    border-color: rgb(128 128 128 / 38%);
  }
}

.dated-audit-popover-enter-active,
.dated-audit-popover-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.dated-audit-popover-enter-from,
.dated-audit-popover-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .dated-audit-popover-enter-active,
  .dated-audit-popover-leave-active {
    transition: none;
  }
}

.dated-audit-content {
  padding: 16px;

  h3 {
    margin: 0 0 5px;
    font-size: 15px;
  }

  header p {
    margin: 0 0 12px;
    color: var(--color-secondary);
    font-size: 12px;
    line-height: 1.5;
  }
}

.dated-audit-scroll {
  overflow-x: auto;
}

.dated-audit-report-note {
  margin-bottom: 12px;
  padding: 9px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--color-text, #202124) 4%, transparent);
  color: var(--color-secondary, #666);
  font-size: 12px;
  line-height: 1.5;

  small {
    display: block;
    opacity: 0.7;
  }
}

.dated-audit-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  th,
  td {
    padding: 8px;
    text-align: left;
  }
  thead {
    color: var(--color-secondary);
    font-size: 12px;
  }
  .dated-audit-values {
    border-top: 1px solid var(--color-border);
  }
  .dated-audit-values th {
    white-space: nowrap;
    font-weight: 600;
  }
  .dated-audit-detail td {
    padding-top: 0;
    font-size: 12px;
    color: var(--color-secondary);
    line-height: 1.5;
  }
  small {
    display: block;
    margin-top: 4px;
  }
}

.historical-replay-button {
  width: 100%;
  text-align: center;
  white-space: normal;
}

.sync-traffic-light {
  display: grid;
  align-content: start;
  gap: 1px;
  padding: 5px;
  border: 1px solid color-mix(in srgb, var(--color-text) 9%, transparent);
  border-radius: 17px;
  background: color-mix(in srgb, var(--color-body-bg) 50%, transparent);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.sync-light-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 1px 4px;
  border-radius: 12px;
}

.sync-light-row.active {
  background: color-mix(in srgb, var(--color-body-bg) 38%, transparent);
}

.sync-light {
  display: grid;
  width: 36px;
  height: 36px;
  place-content: center;
  border-radius: 50%;
  box-shadow: inset 0 2px 5px rgb(0 0 0 / 22%);
  color: #fff;
  font-size: clamp(11px, var(--app-global-font-size, 11px), 14px);
  font-weight: 800;
  line-height: 1;
  white-space: nowrap;
  letter-spacing: 0.02em;
  opacity: 0.58;
  transition:
    opacity 0.2s ease,
    box-shadow 0.2s ease;

  &:lang(en) {
    font-size: 10px;
    letter-spacing: normal;
  }
}

.sync-light.red,
.sync-help-dot.red {
  background: #dc2626;
}

.sync-light.amber,
.sync-help-dot.amber {
  background: #facc15;
}

.sync-light.amber {
  color: #3f2b00;
}

.sync-light.green,
.sync-help-dot.green {
  background: #16a34a;
}

.sync-light-row.active .sync-light {
  box-shadow:
    inset 0 1px 3px rgb(255 255 255 / 22%),
    0 0 0 3px rgb(255 255 255 / 58%);
  opacity: 1;
}

.sync-light-detail {
  display: grid;
  min-width: 0;
  gap: 1px;
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
  line-height: 1.35;
}

.sync-light-detail strong {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 700;
}

.sync-light-detail small {
  overflow-wrap: anywhere;
  font-size: 10px;
  opacity: 0.7;
}

.sync-screen-reader-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.sync-light-row:not(.active) .sync-light-detail {
  opacity: 0.55;
}

.clear-sync-button {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  margin-left: auto;
  padding: 4px 6px;
  border: 1px solid color-mix(in srgb, #b45309 28%, transparent);
  border-radius: 9px;
  color: #b45309;
  background: color-mix(in srgb, #f59e0b 7%, transparent);
  cursor: pointer;
  font-size: 10px;
  font-weight: 650;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: center;
  line-height: 1.4;
}

.sync-report-unavailable {
  color: #b45309;
  font-size: 11px;
  line-height: 1.45;

  small {
    display: block;
    color: var(--color-text);
    font-size: inherit;
    opacity: 0.7;
  }
}

.clear-sync-button:hover,
.clear-sync-button:focus-visible {
  background: color-mix(in srgb, #f59e0b 12%, transparent);
}

.clear-sync-button:disabled {
  cursor: default;
  opacity: 0.48;
}

.clear-sync-button:disabled:hover {
  background: color-mix(in srgb, #f59e0b 7%, transparent);
}

.listen-threshold-setting {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 10px;
  row-gap: 6px;
  margin-top: 12px;
  color: var(--color-text);
  font-size: 12px;
}

.listen-threshold-setting label {
  font-weight: 700;
}

.listen-threshold-controls {
  display: flex;
  align-items: center;
  gap: 5px;
}

.listen-threshold-controls input {
  box-sizing: border-box;
  width: 64px;
  min-height: 29px;
  padding: 3px 7px;
  border: 1px solid color-mix(in srgb, var(--color-text) 20%, transparent);
  border-radius: 8px;
  background: var(--color-body-bg);
  color: var(--color-primary);
  caret-color: var(--color-primary);
  font: inherit;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.listen-threshold-controls input:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.listen-threshold-setting small {
  flex-basis: 100%;
  font-size: 11px;
  line-height: 1.5;
  opacity: 0.7;
}

.sync-status-help {
  display: grid;
  grid-template-columns: fit-content(38%) minmax(0, 1fr);
  gap: 0 8px;
  max-width: 680px;
  margin: 12px 0 0;
  padding: 4px 12px;
  border-radius: 12px;
  color: var(--color-text);
  background: color-mix(in srgb, var(--color-primary) 5%, transparent);
  font-size: 11px;
  line-height: 1.45;
  container-type: inline-size;
}

.sync-status-help > div {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.sync-status-help > div + div {
  border-top: 1px solid color-mix(in srgb, var(--color-text) 8%, transparent);
}

.sync-status-help dt {
  min-width: 70px;
  overflow-wrap: anywhere;
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
}

.sync-help-dot {
  flex: 0 0 9px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.sync-status-help dd {
  min-width: 0;
  margin: 0;
  opacity: 0.76;
  overflow-wrap: anywhere;
}

@container (max-width: 260px) {
  .sync-status-help > div {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    padding-block: 8px;
  }
}

.metric-grid:not(.compact) .metric-card:nth-child(4) strong {
  white-space: nowrap;
  font-size: clamp(19px, 1.8vw, 24px);
}

.metric-card.wide strong,
.summary-text {
  font-size: 14px;
  line-height: 1.65;
  font-weight: 500;
}

.sub-tabs,
.tag-list,
.action-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin: 14px 0;
}

.sub-tabs button,
.tag-list button {
  padding: 7px 12px;
  border-radius: 8px;
  opacity: 0.66;
}

.sub-tabs button.active,
.tag-list button.active {
  opacity: 1;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 13%, var(--color-secondary-bg));
}

.tag-list {
  max-height: 168px;
  overflow: auto;
  align-content: flex-start;
}

.results-header {
  min-height: 22px;
  margin: 8px 0 10px;
  font-size: 12px;
  opacity: 0.5;
}

.stable-results {
  min-height: 80px;
  transition: opacity 0.15s ease;

  &.loading {
    opacity: 0.62;
    pointer-events: none;
  }
}

.cloud-single-tools {
  margin-top: 22px;
  padding: 16px;
  border-radius: 14px;
  background: var(--color-body-bg);
  border: 1px solid color-mix(in srgb, var(--color-text) 8%, transparent);
}

.cloud-tools-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;

  h3 {
    margin: 0 0 4px;
    font-size: 16px;
  }

  p {
    margin: 0;
    font-size: 12px;
    opacity: 0.52;
  }
}

.cloud-track-select {
  position: relative;
  display: grid;
  gap: 7px;
  margin-bottom: 12px;
}

.cloud-track-label {
  font-size: 12px;
  opacity: 0.62;
}

.cloud-track-picker-trigger {
  width: 100%;
  min-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
  border-radius: 9px;
  color: var(--color-text);
  background: var(--color-secondary-bg);
  cursor: pointer;
  text-align: left;

  .svg-icon {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    opacity: 0.58;
  }
}

.cloud-track-picker-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-track-picker-panel {
  position: absolute;
  z-index: 120;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  padding: 10px;
  border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
  border-radius: 12px;
  background: var(--color-body-bg);
  box-shadow: 0 14px 36px color-mix(in srgb, var(--color-text) 18%, transparent);
}

.cloud-track-search {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 0 10px;
  border-radius: 9px;
  background: var(--color-secondary-bg);

  .svg-icon {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    opacity: 0.42;
  }

  input {
    min-height: 38px;
    padding: 0;
    border: 0;
    outline: 0;
    background: transparent;
  }
}

.cloud-track-picker-results {
  max-height: min(360px, 48vh);
  margin-top: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.cloud-track-picker-option {
  width: 100%;
  min-height: 42px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  color: var(--color-text);
  background: transparent;
  cursor: pointer;
  text-align: left;

  &:hover,
  &.active {
    background: var(--color-secondary-bg);
  }

  > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  small {
    opacity: 0.46;
    font-variant-numeric: tabular-nums;
  }
}

.cloud-track-picker-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 12px;
  opacity: 0.5;
}

.cloud-tool-actions {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
  gap: 12px;
}

.cloud-tool-card {
  min-width: 0;
  padding: 13px;
  border-radius: 11px;
  background: var(--color-secondary-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.cloud-tool-card-copy {
  min-width: 0;
  display: grid;
  gap: 4px;

  strong {
    font-size: 13px;
  }

  span {
    font-size: 11px;
    line-height: 1.45;
    opacity: 0.52;
  }
}

.cloud-tool-card button,
.cloud-delete-entry button {
  flex: 0 0 auto;
  padding: 9px 13px;
  border: 0;
  border-radius: 9px;
  cursor: pointer;
  color: var(--color-text);
  background: var(--color-body-bg);
  font-weight: 650;
}

.cloud-rematch-card {
  align-items: flex-end;
}

.cloud-rematch-controls {
  flex: 1 1 360px;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 10px;

  label {
    display: grid;
    min-width: 0;
    gap: 5px;
    input {
      min-width: 0;
      width: 100%;
      box-sizing: border-box;
    }
  }

  small {
    overflow-wrap: anywhere;
    margin-top: -1px;
    font-size: 10px;
    line-height: 1.4;
    opacity: 0.45;
  }
}

.cloud-delete-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  margin: 12px 0 4px;
  padding: 12px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, #d94a4a 5%, var(--color-body-bg));

  > div {
    min-width: 0;
    display: grid;
    gap: 3px;
  }

  strong {
    font-size: 13px;
  }

  span {
    font-size: 11px;
    opacity: 0.5;
  }

  .danger {
    color: #d94a4a;
  }
}

label {
  display: flex;
  flex-direction: column;
  gap: 7px;

  span {
    font-size: 12px;
    opacity: 0.62;
  }
}

select,
input {
  width: 100%;
  min-height: 40px;
  padding: 8px 11px;
  color: var(--color-text);
  background: var(--color-body-bg);
  border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
  border-radius: 8px;
  outline: none;
}

.action-row button {
  background: var(--color-body-bg);
}

.action-row button:hover,
.load-more:hover,
.refresh-button:hover {
  color: var(--color-primary);
}

.action-row .danger,
.cloud-batch-toolbar .danger {
  color: #d94a4a;
}

.action-row .secondary-danger.active {
  background: color-mix(in srgb, #d94a4a 10%, var(--color-body-bg));
}

.cloud-batch-panel {
  margin: 8px 0 16px;
  padding-top: 4px;
}

.cloud-batch-sticky-tools {
  position: sticky;
  top: 8px;
  z-index: 6;
  margin: 0 -6px 6px;
  padding: 8px 6px 10px;
  border-radius: 12px;
  background: var(--color-secondary-bg);
  box-shadow: 0 8px 18px color-mix(in srgb, var(--color-text) 7%, transparent);
}

.cloud-batch-search {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  margin-bottom: 8px;
  padding: 0 10px;
  border-radius: 9px;
  background: var(--color-body-bg);

  .svg-icon {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    opacity: 0.42;
  }

  input {
    min-height: 38px;
    padding: 0;
    border: 0;
    outline: 0;
    background: transparent;
  }
}

.cloud-batch-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  margin-bottom: 8px;
}

.cloud-batch-select-all {
  flex-direction: row;
  align-items: center;
  gap: 7px;

  input {
    width: 16px;
    min-height: 16px;
    margin: 0;
  }

  span {
    font-size: 13px;
    opacity: 0.82;
  }
}

.cloud-batch-count {
  font-size: 12px;
  opacity: 0.58;
}

.cloud-batch-clear,
.cloud-batch-range button,
.cloud-batch-delete {
  padding: 8px 12px;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
  color: var(--color-text);
  background: var(--color-body-bg);
  font-weight: 650;
}

.cloud-batch-clear {
  margin-left: auto;
}

.cloud-batch-delete {
  background: color-mix(in srgb, #d94a4a 10%, var(--color-secondary-bg));
}

.cloud-batch-clear:disabled,
.cloud-batch-range button:disabled,
.cloud-batch-delete:disabled {
  cursor: wait;
  opacity: 0.5;
}

.cloud-batch-range {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 10px;
}

.cloud-batch-range-label {
  font-size: 12px;
  font-weight: 650;
  opacity: 0.72;
}

.cloud-batch-range-hint {
  flex: 1 1 280px;
  font-size: 12px;
  opacity: 0.52;
}

.cloud-batch-list {
  display: grid;
  gap: 4px;
}

.cloud-batch-empty {
  padding: 24px 10px;
  text-align: center;
  font-size: 12px;
  opacity: 0.5;
}

.cloud-batch-item {
  display: grid;
  grid-template-columns: auto 34px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  min-height: 38px;
  padding: 6px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.12s ease;

  &:hover {
    background: color-mix(in srgb, var(--color-text) 5%, transparent);
  }

  input {
    width: 16px;
    min-height: 16px;
    margin: 0;
  }
}

.cloud-batch-index {
  text-align: right;
  font-size: 11px;
  opacity: 0.42;
  font-variant-numeric: tabular-nums;
}

.cloud-batch-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.cloud-batch-id {
  font-size: 11px;
  opacity: 0.45;
  font-variant-numeric: tabular-nums;
}

.preview {
  margin-top: 16px;
  max-height: 280px;
  overflow: auto;
  white-space: pre-wrap;
  padding: 16px;
  border-radius: 10px;
  background: var(--color-body-bg);
  font-family: inherit;
  line-height: 1.6;
}

.dynamic-cover {
  display: block;
  max-width: 360px;
  max-height: 360px;
  object-fit: cover;
  border-radius: 14px;
  margin: 20px 0;
}

.load-more {
  display: block;
  margin: 18px auto 0;
}

.empty {
  padding: 34px 0;
  text-align: center;
  opacity: 0.5;
}

.insights-scroll-top {
  position: fixed;
  right: 24px;
  bottom: 52px;
  z-index: 15;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border: 1px solid rgba(60, 60, 60, 0.08);
  border-radius: 9999px;
  color: var(--color-text);
  background: var(--color-secondary-bg);
  box-shadow: 0 8px 12px -6px rgba(0, 0, 0, 0.1);
  opacity: 0.75;
  transform: translateY(-50%);
  cursor: pointer;
  transition:
    opacity 0.3s ease,
    transform 0.2s ease;
}

.insights-scroll-top:hover {
  opacity: 0.9;
}

.insights-scroll-top:active {
  transform: translateY(-50%) scale(0.96);
}

@media (max-width: 900px) {
  .footprint-head {
    grid-template-columns: minmax(0, 7fr) minmax(240px, 3fr);
  }

  .metric-grid,
  .metric-grid.compact {
    grid-template-columns: 1fr 1fr;
  }

  .cloud-tool-actions {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .hero {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'intro' 'account' 'tabs';
    row-gap: 20px;
  }

  .hero-waveform {
    display: none;
  }

  .hero-account {
    flex-basis: auto;
    align-self: stretch;
    width: 100%;
    max-width: none;
  }

  .footprint-head {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .sync-status-panel {
    padding: 10px;
  }

  .metric-grid,
  .metric-grid.compact,
  .cloud-tool-actions,
  .cloud-rematch-controls {
    grid-template-columns: 1fr;
  }

  .cloud-delete-entry,
  .cloud-tool-card {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
