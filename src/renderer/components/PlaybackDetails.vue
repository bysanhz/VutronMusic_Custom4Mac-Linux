<template>
  <details
    v-if="currentTrack?.name"
    ref="root"
    class="playback-details"
    @click.stop
    @toggle="syncOpenState"
    @keydown.esc.stop.prevent="closeAndFocus"
  >
    <summary
      ref="trigger"
      class="quality-summary audio-quality-accent"
      :data-quality="badgeLevel"
      :title="badgeDescription"
      :aria-label="badgeDescription"
    >
      <strong class="quality-badge-label">{{ badge }}</strong>
    </summary>
    <section v-if="opened" class="playback-popover" :aria-label="t('playbackInfo.details')">
      <header
        ><strong>{{ t('playbackInfo.details') }}</strong
        ><button type="button" :aria-label="t('playbackInfo.close')" @click="closeAndFocus"
          >×</button
        ></header
      >
      <p class="actual-quality audio-quality-accent" :data-quality="info.actual">{{
        info.actual ? t(`playbackInfo.quality.${info.actual}`) : t('playbackInfo.unknownQuality')
      }}</p>
      <p
        >{{ t(`playbackInfo.source.${info.source}`)
        }}<template v-if="info.source === 'cache' && currentTrack.source === 'netease'">
          · {{ t('playbackInfo.source.netease') }}</template
        ><template v-else-if="info.provider"> · {{ info.provider }}</template></p
      >
      <p v-if="info.substituted" class="quality-note">{{
        t('playbackInfo.substituted', {
          requested: t(`playbackInfo.quality.${info.requested}`),
          actual: t(`playbackInfo.quality.${info.actual}`)
        })
      }}</p>
      <p v-else-if="!info.actual" class="quality-note">{{
        t('playbackInfo.unknownQualityHint')
      }}</p>
      <p v-if="info.automatic && info.requested" class="quality-reason">{{
        t('playbackInfo.autoChose', { level: t('playbackInfo.quality.' + info.requested) })
      }}</p>
      <p v-if="info.fallback" class="quality-reason">{{
        t('playbackInfo.reason.' + info.fallback)
      }}</p>
      <p class="audio-format">{{ formatDetails || '—' }}</p>
      <fieldset class="quality-options" aria-describedby="quality-options-hint">
        <legend>{{ t('playbackInfo.preferredQuality') }}</legend>
        <label class="quality-auto">
          <input
            type="radio"
            name="player-audio-quality"
            value="auto"
            :checked="general.musicQuality === 'auto'"
            @change="player.switchAudioQuality('auto')"
          />
          {{ t('playbackInfo.auto') }}
        </label>
        <div class="quality-grid">
          <label
            v-for="level in AUDIO_LEVELS"
            :key="level"
            class="quality-option audio-quality-accent"
            :data-quality="level"
          >
            <input
              :checked="general.musicQuality === level"
              type="radio"
              name="player-audio-quality"
              :value="level"
              @change="player.switchAudioQuality(level)"
            />
            {{ t(`playbackInfo.quality.${level}`) }}
          </label>
        </div>
        <p v-if="qualitySwitch !== 'idle'" class="switch-status" role="status">{{
          t('playbackInfo.switch.' + qualitySwitch)
        }}</p>
        <button v-if="qualitySwitch === 'failed'" type="button" @click="retry">{{
          t('playbackInfo.retry')
        }}</button>
        <button
          v-else-if="
            info.source === 'cache' &&
            qualitySwitch === 'idle' &&
            playbackRecovery.phase === 'ready'
          "
          type="button"
          @click="retry"
          >{{ t('playbackInfo.reloadOnline') }}</button
        >
        <p id="quality-options-hint" class="quality-options-hint">{{
          t('playbackInfo.preferredQualityHint')
        }}</p>
      </fieldset>
      <details class="quality-guide">
        <summary>{{ t('playbackInfo.qualityGuide.title') }}</summary>
        <p>{{ t('playbackInfo.qualityGuide.accountLevel') }}</p>
        <dl>
          <template v-for="(levels, group) in qualityGuide" :key="group">
            <dt>{{ levels.map((level) => t(`playbackInfo.quality.${level}`)).join(' · ') }}</dt>
            <dd>{{ t(`playbackInfo.qualityGuide.${group}`) }}</dd>
          </template>
        </dl>
      </details>
      <details class="diagnostic-disclosure" @toggle.stop="syncDiagnosticsState">
        <summary>{{ t('playbackInfo.diagnostics') }}</summary>
        <PlaybackDiagnostics v-if="diagnosticsOpened" compact />
      </details>
    </section>
  </details>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../store/player'
import { useSettingsStore } from '../store/settings'
import { AUDIO_LEVELS, audioLevel, playbackInfo, type AudioLevel } from '../../shared/playbackInfo'
import PlaybackDiagnostics from './PlaybackDiagnostics.vue'
const { t } = useI18n()
const qualityGuide = {
  basic: ['standard', 'higher', 'exhigh'],
  vip: ['lossless', 'hires', 'jyeffect'],
  svip: ['vivid', 'sky', 'jymaster']
} satisfies Record<string, AudioLevel[]>
const player = usePlayerStore()
const { currentTrack, playbackRecovery, qualitySwitch } = storeToRefs(player)
const retry = () => player.switchAudioQuality(audioLevel(general.value.musicQuality) ?? 'auto')
const { general } = storeToRefs(useSettingsStore())
const root = ref<HTMLDetailsElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
const opened = ref(false)
const diagnosticsOpened = ref(false)
const info = computed(() => playbackInfo(currentTrack.value))
const resolvingSource = computed(() =>
  ['loading', 'retrying'].includes(playbackRecovery.value.phase)
)
const badgeLevel = computed(() => (resolvingSource.value ? undefined : info.value.actual))
const badge = computed(() =>
  resolvingSource.value
    ? '…'
    : badgeLevel.value
      ? t(`playbackInfo.qualityBadge.${badgeLevel.value}`)
      : t('playbackInfo.qualityBadge.unknown')
)
const badgeDescription = computed(() =>
  [
    t('playbackInfo.details'),
    resolvingSource.value
      ? t(`playbackInfo.issue.${playbackRecovery.value.phase}`)
      : badgeLevel.value
        ? t(`playbackInfo.quality.${badgeLevel.value}`)
        : t('playbackInfo.qualityUnknownShort'),
    t(`playbackInfo.source.${info.value.source}`)
  ].join(' · ')
)
const formatDetails = computed(() =>
  [
    info.value.format,
    info.value.bitrate ? `${Math.round(info.value.bitrate / 1000)} kbps` : '',
    info.value.sampleRate ? `${info.value.sampleRate / 1000} kHz` : '',
    info.value.bitDepth ? `${info.value.bitDepth} bit` : ''
  ]
    .filter(Boolean)
    .join(' · ')
)
const close = () => {
  if (root.value) root.value.open = false
}
const closeAndFocus = () => {
  close()
  trigger.value?.focus({ preventScroll: true })
}
const syncOpenState = () => {
  opened.value = Boolean(root.value?.open)
  if (!opened.value) diagnosticsOpened.value = false
}
const syncDiagnosticsState = (event: Event) => {
  diagnosticsOpened.value = (event.currentTarget as HTMLDetailsElement).open
}
const outside = (event: PointerEvent) => {
  if (root.value && !root.value.contains(event.target as Node)) close()
}
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
</script>

<style scoped lang="scss">
@use '../assets/css/compact-controls' as controls;
.playback-details {
  flex: 0 0 auto;
  position: relative;
  min-width: 0;
  font-size: 11px;
}
.quality-summary {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  min-width: var(--player-center-slot, 38px);
  height: var(--player-center-slot, 38px);
  white-space: nowrap;
  cursor: pointer;
  font-family:
    'Yuanti SC', 'Yuanti TC', YouYuan, 'Hiragino Maru Gothic ProN', 'Arial Rounded MT Bold',
    ui-rounded, system-ui, sans-serif;
  font-size: var(--player-control-icon, 18px);
  font-weight: 600;
  line-height: 1;
  list-style: none;
}
.quality-badge-label {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  min-height: calc(1em + 8px);
  min-width: 22px;
  padding-inline: 4px;
  font: inherit;
  border: 1px solid color-mix(in srgb, var(--quality-swatch) 65%, transparent);
  border-radius: 7px;
  background: var(--quality-fill);
}
.quality-summary:hover .quality-badge-label,
.playback-details[open] .quality-badge-label {
  background: var(--quality-fill-active);
}
.quality-summary::-webkit-details-marker {
  display: none;
}
.player .playback-details {
  position: static;
}
summary:focus-visible,
button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
}
.playback-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 18px);
  width: min(340px, calc(100vw - 32px));
  max-height: min(560px, calc(100vh - 110px));
  overflow: auto;
  padding: 12px 14px;
  @include controls.popover;
  overflow-x: hidden;
  font-size: 13px;
}
.player .playback-popover {
  right: clamp(12px, 4vw, 44px);
  bottom: calc(100% + 8px);
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
button {
  background: transparent;
  border: 0;
  color: var(--color-primary);
  cursor: pointer;
  font: inherit;
}
header button {
  @include controls.close;
}
p {
  margin: 4px 0;
  line-height: 1.4;
}
.actual-quality {
  font-weight: 650;
}
.quality-note,
.quality-options-hint,
.audio-format {
  color: var(--color-secondary);
  font-size: 12px;
}
.quality-options {
  min-width: 0;
  margin: 10px 0 0;
  padding: 0;
  border: 0;
}
.quality-options legend {
  padding: 0;
  margin-bottom: 6px;
  font-weight: 650;
}
.quality-auto {
  display: flex;
  gap: 6px;
  margin: 6px 0 8px;
  align-items: center;
  cursor: pointer;
  accent-color: var(--color-primary);
}
.switch-status {
  color: var(--color-primary);
}
.quality-reason {
  color: var(--color-secondary);
}
.quality-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}
.quality-option {
  position: relative;
  display: grid;
  place-items: center;
  padding: 4px;
  min-height: 30px;
  box-sizing: border-box;
  line-height: 1.2;
  text-align: center;
  overflow-wrap: anywhere;
  border: 1px solid transparent;
  border-radius: 7px;
  background: color-mix(in srgb, var(--quality-swatch) var(--rainbow-pill-rest, 8%), transparent);
  box-shadow: inset 0 -2px
    color-mix(in srgb, var(--quality-swatch) var(--rainbow-pill-line, 38%), transparent);
  cursor: pointer;

  &:hover {
    background: color-mix(
      in srgb,
      var(--quality-swatch) var(--rainbow-pill-hover, 16%),
      transparent
    );
    box-shadow: inset 0 -2px color-mix(in srgb, var(--quality-swatch) 68%, transparent);
  }
  &:active,
  &:has(input:checked) {
    background: color-mix(in srgb, var(--quality-swatch) 32%, transparent);
    box-shadow: inset 0 -3px var(--quality-swatch);
  }
  &:has(input:checked) {
    font-weight: 650;
  }
  &:has(input:focus-visible) {
    outline: 2px solid var(--quality-ink);
    outline-offset: 1px;
  }
  input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
  }
}
.quality-guide,
.diagnostic-disclosure {
  margin-top: 8px;
  border-top: 1px solid var(--color-border);
}
.quality-guide > summary,
.diagnostic-disclosure > summary {
  padding-top: 6px;
  cursor: pointer;
}
.quality-guide p,
.quality-guide dl {
  font-size: 12px;
  overflow-wrap: anywhere;
}
.quality-guide dl {
  margin: 6px 0 0;
}
.quality-guide dt {
  margin-top: 6px;
  font-weight: 650;
}
.quality-guide p,
.quality-guide dd {
  color: var(--color-secondary);
}
.quality-guide dd {
  margin: 0;
  line-height: 1.4;
}
</style>
