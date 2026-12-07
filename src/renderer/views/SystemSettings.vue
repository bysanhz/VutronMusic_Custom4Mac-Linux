<template>
  <div
    ref="settingsRoot"
    class="system-settings"
    :data-settings-section="tab"
    :style="mainStyle"
    @click="clickOutside"
  >
    <header class="settings-header">
      <div
        ><h1>{{ t('nav.settings') }}</h1
        ><p>{{ t('settingsLayout.intro') }}</p></div
      >
      <div class="settings-search">
        <input
          v-model="settingsQuery"
          type="search"
          :placeholder="t('playbackInfo.settingsSearch')"
          :aria-label="t('playbackInfo.settingsSearch')"
          aria-controls="settings-search-results"
          @keydown.enter.prevent="searchResults[0] && selectSearchResult(searchResults[0])"
          @keydown.esc="settingsQuery = ''"
        />
        <ul
          v-if="settingsQuery.trim()"
          id="settings-search-results"
          class="settings-search-results"
          :aria-label="t('settingsLayout.results')"
        >
          <li v-for="(result, index) in searchResults" :key="index"
            ><button type="button" @click="selectSearchResult(result)"
              ><strong>{{ result.title }}</strong
              ><small>{{ result.sectionLabel }}</small></button
            ></li
          >
          <li v-if="!searchResults.length" class="settings-search-empty" role="status">{{
            t('playbackInfo.noSettings')
          }}</li>
        </ul>
      </div>
    </header>
    <div class="settings-workspace">
      <aside class="slide-container" :aria-label="t('settingsLayout.categories')">
        <div class="slideBar">
          <button
            v-for="section in settingsSections"
            :key="section.key"
            type="button"
            :class="[
              'tab',
              'rainbow-settings-tab',
              `rainbow-settings-${section.key}`,
              { active: tab === section.key }
            ]"
            :aria-current="tab === section.key ? 'page' : undefined"
            @click="updateTab(section.index)"
            >{{ section.label }}</button
          >
        </div>
      </aside>
      <div
        class="main-container settings-content-scroll"
        role="region"
        :aria-label="activeSection.label"
        tabindex="0"
      >
        <header ref="sectionHeading" class="settings-section-heading"
          ><h2>{{ activeSection.label }}</h2
          ><p>{{ activeSection.description }}</p></header
        >
        <div class="container">
          <div v-show="tab === 'general'" key="general" data-settings-page="general">
            <section class="settings-group" data-settings-group="appearance">
              <h3>{{ t('settingsLayout.groups.appearance') }}</h3>
              <div class="item">
                <div>{{ $t('settings.nav.appearance') }}：</div>
                <div
                  class="appearance"
                  :class="{ selected: appearance === 'light' }"
                  @click="updateAppearance('light')"
                >
                  <img src="../assets/images/light.jpg" />
                  {{ $t('settings.theme.light') }}</div
                >
                <div
                  class="appearance"
                  :class="{ selected: appearance === 'dark' }"
                  @click="updateAppearance('dark')"
                  ><img src="../assets/images/dark.jpg" /> {{ $t('settings.theme.dark') }}</div
                >
                <div
                  class="appearance"
                  :class="{ selected: appearance === 'auto' }"
                  @click="updateAppearance('auto')"
                  ><img src="../assets/images/auto.png" /> {{ $t('settings.theme.auto') }}</div
                >
              </div>
              <div class="item">
                <div>{{ $t('settings.theme.themeColor') }}：</div>
                <div class="colors">
                  <div
                    v-for="color of standardThemeColors"
                    :key="color.name"
                    class="color theme-color"
                    @click="changeColor(color)"
                  >
                    <div v-show="color.selected" class="selected-icon"></div>
                    <div
                      class="theme-color-item"
                      :class="{ 'rainbow-theme-swatch': color.name === 'rainbow' }"
                      :style="
                        color.name === 'rainbow' ? undefined : { backgroundColor: color.color }
                      "
                    ></div>
                    {{ $t(`settings.theme.${color.name}`) }}
                  </div>
                  <div
                    class="color theme-color custom-theme-color"
                    @click.capture="applyCustomizeColor"
                  >
                    <div v-show="customizeColor.selected" class="selected-icon"></div>
                    <pick-colors
                      v-model:value="customizeColor.color"
                      class="theme-color-picker"
                      :width="54"
                      :height="54"
                      :theme="currentTheme ?? 'light'"
                      format="rgb"
                      @update:value="selectCustomizeColor"
                    />
                    {{ $t(`settings.theme.${customizeColor.name}`) }}
                  </div>
                </div>
              </div></section
            >

            <section class="settings-group" data-settings-group="interface">
              <h3>{{ t('settingsLayout.groups.interface') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.showBanner') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="showBanner"
                      v-model="general.showBanner"
                      type="checkbox"
                      name="showBanner"
                    />
                    <label for="showBanner"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.language.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="selectLanguage" :options="languageOption" />
                </div>
              </div>
              <div class="item" data-setting="app-font-family">
                <div class="left">
                  <div class="title">{{ t('settings.general.appFont.text') }}</div>
                  <div class="description">{{ t('settings.general.appFont.desc') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="appFontFamily" :options="appFontOptions" searchable />
                </div>
              </div>
            </section>

            <section class="settings-group" data-settings-group="window">
              <h3>{{ t('settingsLayout.groups.window') }}</h3>
              <div v-if="isWindows" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.forceFactor') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="forceFactor"
                      v-model="forceFactor"
                      type="checkbox"
                      name="forceFactor"
                    />
                    <label for="forceFactor"></label>
                  </div>
                </div>
              </div>
              <div v-if="isElectron && isLinux" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.useCustomTitlebar') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="linux-title-bar"
                      v-model="useCustomTitlebar"
                      type="checkbox"
                      name="linux-title-bar"
                    />
                    <label for="linux-title-bar"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.appFontSize.text') }}</div>
                  <div class="description">{{ $t('settings.general.appFontSize.desc') }}</div>
                </div>
                <div class="right">
                  <div class="app-font-size-setting">
                    <button class="font-size-btn" @click="decreaseAppGlobalFontSize">A-</button>
                    <div class="font-size-value">{{ appGlobalFontSize }}</div>
                    <button class="font-size-btn" @click="increaseAppGlobalFontSize">A+</button>
                  </div>
                </div>
              </div>
              <div v-if="!isMac" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.closeAppOption.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="closeAppOption" :options="closeOptions" />
                </div>
              </div>
              <div v-if="!isMac" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.trayColor.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="trayColor" :options="trayColorOptions" />
                </div> </div></section
          ></div>
          <div v-show="tab === 'lyric'" key="lyric" data-settings-page="lyric">
            <section class="settings-group" data-settings-group="lyricPage">
              <h3>{{ t('settingsLayout.groups.lyricPage') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.clickToLyric') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="click-to-lyric-page"
                      v-model="clickToLyric"
                      type="checkbox"
                      name="click-to-lyric-page"
                    />
                    <label for="click-to-lyric-page"></label>
                  </div>
                </div> </div
            ></section>
            <div v-if="!isWindows" class="lyric-tab">
              <button
                v-if="isElectron && !isWindows"
                :class="{
                  'lyric-button': true,
                  'lyric-button--selected': lyricTab === 'trayLyric'
                }"
                @click="lyricTab = 'trayLyric'"
                >{{ $t('settings.nav.trayLyric') }}</button
              >
              <button
                :class="{ 'lyric-button': true, 'lyric-button--selected': lyricTab === 'osdLyric' }"
                @click="lyricTab = 'osdLyric'"
                >{{ $t('settings.nav.osdLyric') }}</button
              >
            </div>
            <div v-show="lyricTab === 'osdLyric'" data-settings-subsection="osdLyric">
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.isLock') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input id="isLock" v-model="isLock" type="checkbox" name="isLock" />
                    <label for="isLock"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.isWordByWord') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="isWordByWord"
                      v-model="isWordByWord"
                      type="checkbox"
                      name="isWordByWord"
                    />
                    <label for="isWordByWord"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.showButtonWhenLock.text') }}</div>
                  <div class="description">
                    {{ $t('settings.osdLyric.showButtonWhenLock.desc') }}
                  </div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="showButtonWhenLock"
                      v-model="showButtonWhenLock"
                      type="checkbox"
                      name="showButtonWhenLock"
                    />
                    <label for="showButtonWhenLock"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"> {{ $t('settings.osdLyric.staticTime.text') }} </div>
                  <div class="description"> {{ $t('settings.osdLyric.staticTime.desc') }} </div>
                  <div class="description"> {{ $t('settings.osdLyric.staticTime.desc2') }} </div>
                </div>
                <div class="right">
                  <input
                    v-model="staticTime"
                    :disabled="!showButtonWhenLock"
                    type="number"
                    step="100"
                    class="text-input margin-right-0"
                  />
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"> {{ $t('settings.osdLyric.font') }} </div>
                </div>
                <div class="right">
                  <CustomSelect v-model="font" :options="fontList" :searchable="true">
                    <template #option="{ option }">
                      <div :style="{ fontFamily: option.value as string }">{{ option.label }}</div>
                    </template>
                  </CustomSelect>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"> {{ $t('settings.osdLyric.fontSize') }} </div>
                </div>
                <div class="right">
                  <input
                    v-model="inputFontSizeValue"
                    type="number"
                    class="text-input margin-right-0"
                    @input="inputFontSizeDebounce"
                  />
                </div>
              </div>
              <!-- ======== newADD start====== -->
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.textAlign.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="align" :options="osdLyricAlignOptions" />
                </div>
              </div>
              <!-- =========== newADD end ======== -->
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.type.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="type" :options="typeOptions" />
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.mode.text') }}</div>
                  <div class="description">{{ $t('settings.osdLyric.mode.desc') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="mode" :options="modeOptions" />
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.osdLyric.translationMode.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="translationMode" :options="translateOptions" />
                </div>
              </div>
              <div class="item">
                <div class="color">
                  <pick-colors
                    v-model:value="backgroundColor"
                    :width="100"
                    :height="100"
                    :theme="currentTheme ?? 'light'"
                    format="rgb"
                    show-alpha
                  />
                  <div class="text">{{ $t('settings.osdLyric.colors.background') }}</div>
                </div>
                <div class="color">
                  <pick-colors
                    v-model:value="playedLrcColor"
                    :width="100"
                    :height="100"
                    :theme="currentTheme ?? 'light'"
                    format="rgb"
                    show-alpha
                  />
                  <div class="text">{{ $t('settings.osdLyric.colors.played') }}</div>
                </div>
                <div class="color">
                  <pick-colors
                    v-model:value="unplayLrcColor"
                    :width="100"
                    :height="100"
                    :theme="currentTheme ?? 'light'"
                    format="rgb"
                    show-alpha
                  />
                  <div class="text">{{ $t('settings.osdLyric.colors.unplayed') }}</div>
                </div>
                <div class="color">
                  <pick-colors
                    v-model:value="textShadow"
                    :width="100"
                    :height="100"
                    :theme="currentTheme ?? 'light'"
                    format="rgb"
                    show-alpha
                  />
                  <div class="text">{{ $t('settings.osdLyric.colors.shadow') }}</div>
                </div>
              </div>
            </div>
            <div
              v-if="!isWindows"
              v-show="lyricTab === 'trayLyric'"
              data-settings-subsection="trayLyric"
            >
              <div v-if="isMac">
                <div class="item">
                  <div class="left">
                    <div class="title">
                      {{ $t('settings.tray.showLyric') }}
                    </div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="show-lyric"
                        v-model="showLyric"
                        type="checkbox"
                        name="show-lyric"
                      />
                      <label for="show-lyric"></label>
                    </div>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">
                      {{ $t('settings.tray.showControl') }}
                    </div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="show-control"
                        v-model="showControl"
                        type="checkbox"
                        name="show-control"
                      />
                      <label for="show-control"></label>
                    </div>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title"> {{ $t('settings.tray.lyricFrameWidth') }} </div>
                  </div>
                  <div class="right">
                    <input
                      v-model="inputValue"
                      type="number"
                      class="text-input margin-right-0"
                      @input="inputDebounce()"
                    />
                  </div>
                </div>
              </div>
              <div v-else-if="isLinux">
                <div class="item">
                  <div class="left">
                    <div class="title"
                      >{{ $t('settings.extension.status') }}：{{
                        extensionCheckResult
                          ? $t('settings.extension.enabled')
                          : $t('settings.extension.disabled')
                      }}</div
                    >
                    <div class="description"
                      >{{ $t('settings.extension.installPrefix') }}
                      <a @click="openOnBrowser('https://github.com/stark81/media-controls')">{{
                        $t('settings.extension.here')
                      }}</a>
                      {{ $t('settings.extension.downloadSuffix') }}</div
                    >
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.extension.showLyric.text') }}</div>
                    <div class="description">{{ $t('settings.extension.showLyric.desc') }}</div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="enable-extension"
                        v-model="enableExtension"
                        type="checkbox"
                        name="enable-extension"
                      />
                      <label for="enable-extension"></label>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-show="tab === 'music'" key="music" data-settings-page="music">
            <section class="settings-group" data-settings-group="audio">
              <h3>{{ t('settingsLayout.groups.audio') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.musicQuality.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect
                    v-model="musicQuality"
                    :options="musicQualityOptions"
                    class="quality-setting-select"
                  >
                    <template #selected="{ option }">
                      <strong class="audio-quality-accent" :data-quality="option?.value">{{
                        option?.label ?? t('common.selectPlaceholder')
                      }}</strong>
                    </template>
                    <template #option="{ option }">
                      <strong class="audio-quality-accent" :data-quality="option.value">{{
                        option.label
                      }}</strong>
                    </template>
                  </CustomSelect>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.outputDevice.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="selectedOutputDevice" :options="devicesOptions" />
                </div> </div
            ></section>

            <section class="settings-group" data-settings-group="playback">
              <h3>{{ t('settingsLayout.groups.playback') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('player.fade.fadeDuration') }}</div>
                  <div class="description">{{ $t('player.fade.fadeDurationDesc') }}</div>
                </div>
                <div class="right">
                  <input
                    v-model.number="general.fadeDuration"
                    type="number"
                    step="0.1"
                    class="text-input margin-right-0"
                  />
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.showSongChorus') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="show-song-chorus"
                      v-model="showChorus"
                      type="checkbox"
                      name="show-song-chorus"
                    />
                    <label for="show-song-chorus"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.jumpToLyricBegin') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="jump-to-lyric-begin"
                      v-model="general.jumpToLyricBegin"
                      type="checkbox"
                      name="jump-to-lyric-begin"
                    />
                    <label for="jump-to-lyric-begin"></label>
                  </div>
                </div>
              </div>
              <div v-if="isElectron" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.perventSuspend') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="pervent-suspend"
                      v-model="general.preventSuspension"
                      type="checkbox"
                      name="pervent-suspend"
                    />
                    <label for="pervent-suspend"></label>
                  </div>
                </div> </div></section
          ></div>
          <div v-show="tab === 'library'" key="library" data-settings-page="library">
            <section v-if="isElectron" class="settings-group" data-settings-group="local">
              <h3>{{ t('settingsLayout.groups.local') }}</h3>
              <template v-if="isElectron">
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('localMusic.enableLocalMusic') }}</div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="local-enable"
                        v-model="enble"
                        type="checkbox"
                        name="local-enable"
                      />
                      <label for="local-enable"></label>
                    </div>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">
                      <label>{{ $t('localMusic.localMusicFolder.text') }}：</label>
                      <template v-if="scanDir.length === 1">
                        <label>{{ scanDir[0] }}</label>
                      </template>
                      <template v-else>
                        <div v-for="(value, n) in scanDir" :key="value" class="hover" :title="value"
                          >{{ n + 1 }}
                        </div>
                      </template>
                    </div>
                    <div class="description">{{ $t('localMusic.localMusicFolder.desc') }}</div>
                  </div>
                  <div class="right">
                    <button class="input-btn" @click="selectDirModal = true">{{
                      $t('common.input')
                    }}</button>
                    <button @click="chooseDir(true)">{{ $t('common.select') }}</button>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('localMusic.clearLocalMusic.text') }}</div>
                    <div class="description">{{ $t('localMusic.clearLocalMusic.desc') }}</div>
                  </div>
                  <div class="right">
                    <button @click="deleteLocalMusic">{{ $t('common.confirm') }}</button>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('localMusic.embedCoverArt.text') }}</div>
                  </div>
                  <div class="right">
                    <CustomSelect
                      v-model="localMusic.embedCoverArt"
                      :options="embedCoverArtOption"
                    />
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('localMusic.embedStyle.text') }}</div>
                  </div>
                  <div class="right">
                    <CustomSelect v-model="localMusic.embedStyle" :options="embedStyleOption" />
                  </div>
                </div>
                <div class="item no-flex">
                  <div class="left">
                    <div class="title">{{ $t('localMusic.trackInfoOrder.text') }}</div>
                    <div class="description">{{ $t('localMusic.trackInfoOrder.desc') }}</div>
                  </div>
                  <VueDraggable v-model="trackInfoOrder">
                    <div v-for="(item, index) in trackInfoOrder" :key="item" class="info-order">{{
                      (index + 1).toString() + ' - ' + $t(`localMusic.trackInfoOrder.${item}`)
                    }}</div>
                  </VueDraggable>
                </div></template
              ></section
            >

            <section class="settings-group" data-settings-group="trackList">
              <h3>{{ t('settingsLayout.groups.trackList') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.general.showTimeOrID.text') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="showTrackInfo" :options="trackInfoOptions" />
                </div> </div
            ></section>

            <section class="settings-group" data-settings-group="cache">
              <h3>{{ t('settingsLayout.groups.cache') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.autoCacheTrack.enable') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="autoCacheTrack"
                      v-model="autoCacheTrack.enable"
                      type="checkbox"
                      name="autoCacheTrack"
                    />
                    <label for="autoCacheTrack"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"
                    >{{ $t('settings.autoCacheTrack.path') }}: {{ autoCacheTrack.path }}</div
                  >
                </div>
                <div class="right" :style="{ minWidth: '120px' }">
                  <button :style="{ marginRight: '16px' }" @click="autoCacheTrack.path = ''">{{
                    $t('common.reset')
                  }}</button>
                  <button @click="chooseDir(false)">{{
                    autoCacheTrack.path ? $t('common.change') : $t('common.select')
                  }}</button>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.autoCacheTrack.sizeLimit') }}</div>
                </div>
                <div class="right">
                  <CustomSelect v-model="cacheSizeLimitSelection" :options="sizeLimitOptions" />
                </div>
              </div>
              <div v-if="cacheSizeLimitSelection === 'custom'" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.autoCacheTrack.customLimit') }}</div>
                  <div class="description">{{ $t('settings.autoCacheTrack.customLimitDesc') }}</div>
                </div>
                <div class="right">
                  <div class="cache-custom-limit">
                    <input
                      v-model.number="customCacheLimitGb"
                      type="number"
                      min="0.1"
                      max="1024"
                      step="0.1"
                      inputmode="decimal"
                      @change="commitCustomCacheLimit"
                    />
                    <span>GB</span>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"
                    >{{
                      $t('settings.autoCacheTrack.sizeCached', { song: cacheTracksInfo.length })
                    }}
                    ({{ cacheSize }})</div
                  >
                </div>
                <div class="right">
                  <button class="clear-cache" @click="clearCache">{{
                    $t('settings.autoCacheTrack.clearCache')
                  }}</button>
                </div>
              </div></section
            >
          </div>
          <div
            v-if="isElectron"
            v-show="tab === 'unblock'"
            key="unblock"
            data-settings-page="unblock"
          >
            <div class="settings-explainer">
              <strong>{{ t('settingsLayout.sourceTitle') }}</strong>
              <p>{{ t('settingsLayout.sourceDescription') }}</p>
              <small>{{ t('settingsLayout.sourceHint') }}</small>
            </div>
            <div class="item">
              <div class="left">
                <div class="title">{{ $t('settings.unblock.enable') }}</div>
              </div>
              <div class="right">
                <div class="toggle">
                  <input
                    id="unblock-netease"
                    v-model="unblockNeteaseMusic.enable"
                    :aria-label="t('settings.unblock.enable')"
                    type="checkbox"
                    name="unblock-netease"
                  />
                  <label for="unblock-netease"></label>
                </div>
              </div>
            </div>
            <details class="settings-advanced">
              <summary>{{ t('settingsLayout.sourceAdvanced') }}</summary>
              <p class="settings-advanced-hint">{{ t('settingsLayout.sourceAdvancedHint') }}</p>
              <fieldset class="settings-dependent" :disabled="!unblockNeteaseMusic.enable">
                <legend class="visually-hidden">{{ t('settingsLayout.sourceAdvanced') }}</legend>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.unblock.enableFlac.text') }}</div>
                    <div class="description">{{ $t('settings.unblock.enableFlac.desc') }}</div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="unblock-flac"
                        v-model="unblockNeteaseMusic.enableFlac"
                        :aria-label="t('settings.unblock.enableFlac.text')"
                        type="checkbox"
                        name="unblock-flac"
                      />
                      <label for="unblock-flac"></label>
                    </div>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.unblock.sourceSearchMode.text') }}</div>
                  </div>
                  <div class="right">
                    <CustomSelect
                      v-model="unblockNeteaseMusic.orderFirst"
                      :disabled="!unblockNeteaseMusic.enable"
                      :options="orderFirstOptions"
                    />
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.unblock.source.text') }}</div>
                    <div class="description">
                      <label>{{ $t('settings.unblock.source.desc1') }}</label>
                      <a
                        @click="
                          openOnBrowser(
                            'https://github.com/UnblockNeteaseMusic/server#%E9%9F%B3%E6%BA%90%E6%B8%85%E5%8D%95'
                          )
                        "
                      >
                        {{ $t('settings.unblock.source.linkText') }}</a
                      ><br />
                      {{ $t('settings.unblock.source.desc2') }}<br />
                      {{ $t('settings.unblock.source.desc3') }}
                    </div>
                  </div>
                  <div class="right">
                    <textarea
                      v-model="unblockSource"
                      :aria-label="t('settings.unblock.source.text')"
                      rows="2"
                      class="text-input margin-right-0"
                      :placeholder="t('settings.unblockSourcePlaceholder')"
                      @input="updateUnblockSource"
                    ></textarea>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.unblock.jooxCookie.text') }}</div>
                    <div class="description">
                      <a
                        @click="
                          openOnBrowser(
                            'https://github.com/UnblockNeteaseMusic/server#%E7%8E%AF%E5%A2%83%E5%8F%98%E9%87%8F'
                          )
                        "
                        >{{ $t('settings.unblock.qqCookie.desc1') }}</a
                      >
                      <label>, {{ $t('settings.unblock.qqCookie.desc2') }}</label>
                    </div>
                  </div>
                  <div class="right">
                    <input
                      v-model="unblockNeteaseMusic.jooxCookie"
                      :aria-label="t('settings.unblock.jooxCookie.text')"
                      type="password"
                      autocomplete="off"
                      :spellcheck="false"
                      class="text-input margin-right-0"
                      placeholder="wmid=..; session_key=.."
                    />
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.unblock.qqCookie.text') }}</div>
                    <div class="description">
                      <a
                        @click="
                          openOnBrowser(
                            'https://github.com/UnblockNeteaseMusic/server#%E7%8E%AF%E5%A2%83%E5%8F%98%E9%87%8F'
                          )
                        "
                        >{{ $t('settings.unblock.qqCookie.desc1') }}</a
                      >
                      <label>, {{ $t('settings.unblock.qqCookie.desc2') }}</label>
                    </div>
                  </div>
                  <div class="right">
                    <input
                      v-model="unblockNeteaseMusic.qqCookie"
                      :aria-label="t('settings.unblock.qqCookie.text')"
                      type="password"
                      autocomplete="off"
                      :spellcheck="false"
                      class="text-input margin-right-0"
                      placeholder="uin=..; qm_keyst=..;"
                    />
                  </div>
                </div>
              </fieldset>
            </details>
          </div>
          <div
            v-if="isElectron"
            v-show="tab === 'shortcut'"
            key="shortcut"
            data-settings-page="shortcut"
          >
            <div class="item">
              <div class="left">
                <div class="title"> {{ $t('settings.shortcut.enableGlobalShortcut') }} </div>
              </div>
              <div class="right">
                <div class="toggle">
                  <input
                    id="enable-global-shortcut"
                    v-model="enableGlobalShortcut"
                    type="checkbox"
                    name="enable-global-shortcut"
                  />
                  <label for="enable-global-shortcut"></label>
                </div>
              </div>
            </div>
            <div
              id="shortcut-table"
              :class="{ 'global-disabled': !enableGlobalShortcut }"
              tabindex="0"
              @keydown="handleShortcutKeydown"
            >
              <div class="row row-head">
                <div class="col">{{ $t('settings.shortcut.function') }}</div>
                <div class="col">{{ $t('settings.shortcut.shortcut') }}</div>
                <div class="col">{{ $t('settings.shortcut.globalShortcut') }}</div>
              </div>
              <div v-for="shortcut in shortcuts" :key="shortcut.id" class="row">
                <div class="col">{{ $t(`settings.shortcut.${shortcut.id}`) }}</div>
                <div class="col">
                  <div
                    class="keyboard-input"
                    :class="{
                      active: shortcutInput.id === shortcut.id && shortcutInput.type === 'shortcut'
                    }"
                    @click.stop="readyToRecordShortcut(shortcut.id, 'shortcut')"
                    >{{
                      shortcutInput.id === shortcut.id &&
                      shortcutInput.type === 'shortcut' &&
                      recordedShortcutComputed !== ''
                        ? formatShortcut(recordedShortcutComputed)
                        : formatShortcut(shortcut.shortcut)
                    }}</div
                  >
                </div>
                <div class="col">
                  <div
                    class="keyboard-input"
                    :class="{
                      active:
                        shortcutInput.id === shortcut.id && shortcutInput.type === 'globalShortcut'
                    }"
                    @click.stop="readyToRecordShortcut(shortcut.id, 'globalShortcut')"
                    >{{
                      shortcutInput.id === shortcut.id &&
                      shortcutInput.type === 'globalShortcut' &&
                      recordedShortcutComputed !== ''
                        ? formatShortcut(recordedShortcutComputed)
                        : formatShortcut(shortcut.globalShortcut)
                    }}</div
                  >
                </div>
              </div>
            </div>
            <button class="restore-default-shortcut" @click="restoreDefaultShortcuts">{{
              $t('settings.shortcut.resetShortcut')
            }}</button>
          </div>
          <div v-show="tab === 'misc'" key="misc" data-settings-page="misc">
            <section class="settings-group" data-settings-group="stream">
              <h3>{{ t('settingsLayout.groups.stream') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.stream.enable') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input id="stream" v-model="enable" type="checkbox" name="stream" />
                    <label for="stream"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div>{{ $t('settings.stream.service') }}：</div>
                <!-- :class="{ itemSelected: service.selected }" -->
                <div
                  v-for="service of services"
                  :key="service.name"
                  :title="serviceTitle(service)"
                  class="stream-item"
                  @click.right="loginOrlogout(service)"
                >
                  <img :src="getImagePath(service.name)" />
                  <div class="service-name">
                    <div
                      class="service-status"
                      :title="$t(`settings.stream.${service.status}`)"
                      :style="{ background: getStatusColor(service) }"
                    ></div>
                    <div>{{ service.name }}</div>
                  </div>
                </div>
              </div></section
            >

            <section class="settings-group" data-settings-group="integrations">
              <h3>{{ t('settingsLayout.groups.integrations') }}</h3>
              <template v-if="isElectron">
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.misc.enableAmuseServer') }}</div>
                    <div v-if="stateStore.amuseServerRunning" class="description">
                      {{ $t('settings.amuseServer.running') }}
                    </div>
                    <div v-else-if="stateStore.amuseServerErrorMsg" class="description">
                      {{ $t('settings.amuseServer.error', [stateStore.amuseServerErrorMsg]) }}
                    </div>
                    <div v-else class="description">
                      {{ $t('settings.amuseServer.notRunning') }}
                    </div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="enableAmuseServer"
                        v-model="misc.enableAmuseServer"
                        type="checkbox"
                        name="enableAmuseServer"
                      />
                      <label for="enableAmuseServer"></label>
                    </div>
                  </div>
                </div>
                <div class="item">
                  <div class="left">
                    <div class="title">{{ $t('settings.misc.enableDiscordRichPresence') }}</div>
                  </div>
                  <div class="right">
                    <div class="toggle">
                      <input
                        id="enableDiscordRichPresence"
                        v-model="misc.enableDiscordRichPresence"
                        type="checkbox"
                        name="enableDiscordRichPresence"
                      />
                      <label for="enableDiscordRichPresence"></label>
                    </div>
                  </div>
                </div>
              </template>
              <div class="item">
                <div class="left">
                  <div class="title">
                    {{
                      misc.lastfm.enable
                        ? $t('settings.misc.FmStatusConnected', { username: misc.lastfm.name })
                        : $t('settings.misc.connectToFM')
                    }}
                  </div>
                </div>
                <div class="right">
                  <button v-if="misc.lastfm.enable" @click="lastfmDisconnect">{{
                    $t('settings.misc.disconnectToFM')
                  }}</button>
                  <button v-else @click="lastfmConnect">{{ $t('settings.misc.authToFM') }}</button>
                </div>
              </div></section
            >

            <section class="settings-group" data-settings-group="network">
              <h3>{{ t('settingsLayout.groups.network') }}</h3>
              <div class="item">
                <div class="left item-row" :class="{ disabled: proxyType === ProxyType.Disable }">
                  <CustomSelect v-model="proxyType" :options="proxyTypeOption" />
                  <input
                    v-model="proxyServe"
                    :disabled="proxyType === ProxyType.Disable"
                    class="text-input margin-right-0"
                    :placeholder="$t('settings.misc.proxy.address')"
                  />
                  <input
                    v-model="port"
                    :disabled="proxyType === ProxyType.Disable"
                    class="text-input margin-right-0"
                    :placeholder="$t('settings.misc.proxy.port')"
                  />
                </div>
                <div class="right">
                  <button @click="updateProxy">{{ $t('settings.misc.updateProxy') }}</button>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"> {{ $t('settings.misc.realIp.text') }}： </div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input id="real-ip" v-model="realIp.enable" type="checkbox" name="real-ip" />
                    <label for="real-ip"></label>
                  </div>
                </div>
              </div>
              <div class="item" :class="{ disabled: !realIp.enable }">
                <input
                  v-model="realIp.ip"
                  :disabled="!realIp.enable"
                  class="text-input margin-right-0"
                  :placeholder="$t('settings.misc.realIp.ip')"
                /> </div></section
          ></div>
          <div v-if="isElectron" v-show="tab === 'update'" key="update" data-settings-page="update">
            <section class="settings-group" data-settings-group="version">
              <h3>{{ t('settingsLayout.groups.version') }}</h3>
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.update.receiveBetas') }}</div>
                  <div class="description">{{ $t('settings.update.receiveBetasDescription') }}</div>
                </div>
                <div class="right">
                  <div class="toggle">
                    <input
                      id="receive-beta-updates"
                      v-model="receiveBetaUpdates"
                      type="checkbox"
                      name="receive-beta-updates"
                    />
                    <label for="receive-beta-updates"></label>
                  </div>
                </div>
              </div>
              <div class="item">
                <div class="left">
                  <div class="title"
                    >{{ $t('settings.update.currentVersion') + '：' + appVersion }}
                    <label v-if="latestVersion?.isUpdateAvailable" class="update-ext">{{
                      $t(
                        isDownloading
                          ? 'settings.update.updating'
                          : 'settings.update.updateAvailable'
                      )
                    }}</label>
                  </div>
                  <div class="description">{{ $t('settings.update.manualOnly') }}</div
                  ><p class="build-identity">{{ t('playbackInfo.build') }}: {{ buildLabel }}</p>
                </div>
                <div class="right">
                  <button
                    :class="{ loading: updateStatus, disabled: isDownloading }"
                    @click="handleUpdate"
                    >{{
                      latestVersion?.isUpdateAvailable
                        ? $t(
                            latestVersion?.manualDownload
                              ? 'settings.update.goToDownload'
                              : 'settings.update.downloadUpdate'
                          )
                        : $t(
                            updateStatus
                              ? 'settings.update.updateChecking'
                              : 'settings.update.updateCheck'
                          )
                    }}</button
                  >
                </div>
              </div>
              <div v-if="latestVersion?.updateInfo" class="item">
                <div class="left">
                  <div class="title">{{
                    $t('settings.update.latestVersion') +
                    '：' +
                    (latestVersion?.updateInfo?.version || 'unknown')
                  }}</div>
                </div>
                <div class="right">
                  {{
                    Utils.formatDate(
                      latestVersion?.updateInfo?.releaseDate || '',
                      'YYYY-MM-DD HH:mm:ss'
                    )
                  }}
                </div>
              </div>
              <div v-if="latestVersion?.updateInfo?.releaseNotes" class="item">
                <div class="left">
                  <div class="title">{{ $t('settings.update.changelog') }}：</div>
                </div>
              </div>
              <LatestVersion />
            </section>

            <section class="settings-group" data-settings-group="troubleshooting">
              <h3>{{ t('settingsLayout.groups.troubleshooting') }}</h3>
              <PlaybackDiagnostics v-if="tab === 'update'" />
              <UpdateDiagnostics v-if="tab === 'update'" :app-version="appVersion" />
              <div class="item">
                <div class="left">
                  <div class="title">{{ $t('player.resetPlayer') }}</div>
                  <div class="description">{{ t('player.resetPlayerDescription') }}</div>
                </div>
                <div class="right">
                  <button type="button" @click="confirmResetPlayer">{{ t('player.resetPlayerAction') }}</button>
                </div>
              </div>
            </section>

            <section class="settings-group" data-settings-group="backup">
              <h3>{{ t('settingsLayout.groups.backup') }}</h3>
              <div id="vutronmusic-settings-backup-anchor" hidden></div>
            </section> </div
        ></div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  ref,
  toRefs,
  computed,
  inject,
  onMounted,
  onBeforeUnmount,
  reactive,
  watch,
  nextTick
} from 'vue'
import pickColors, { Theme } from 'vue-pick-colors'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../store/settings'
import { usePlayerStore } from '../store/player'
import { useLocalMusicStore } from '../store/localMusic'
import { useNormalStateStore } from '../store/state'
import { useOsdLyricStore } from '../store/osdLyric'
import { useStreamMusicStore } from '../store/streamingMusic'
import { storeToRefs } from 'pinia'
import CustomSelect from '../components/CustomSelect.vue'
import LatestVersion from '../components/LatestVersion.vue'
import UpdateDiagnostics from '../components/UpdateDiagnostics.vue'
import Utils from '../utils'
import { VueDraggable } from 'vue-draggable-plus'
import { useRouter, useRoute } from 'vue-router'
import PlaybackDiagnostics from '../components/PlaybackDiagnostics.vue'
import { BUILD_INFO } from '../../shared/buildInfo'
import { AUDIO_LEVELS, type AudioLevel } from '../../shared/playbackInfo'
import { serviceType, serviceName, Appearance, ProxyType } from '@/types/music.d'
import {
  observeV327SettingsRoot,
  setFeatureLanguage,
  type SupportedLanguage
} from '../utils/v327FeatureShared'

const router = useRouter()
const route = useRoute()
const { locale, t } = useI18n()

const settingsStore = useSettingsStore()
const {
  localMusic,
  general,
  tray,
  theme,
  shortcuts,
  misc,
  autoCacheTrack,
  unblockNeteaseMusic,
  enableGlobalShortcut
} = storeToRefs(settingsStore)

const { deleteCacheTracks } = settingsStore

const { scanDir, enble, trackInfoOrder } = toRefs(localMusic.value)
const {
  showTrackTimeOrID,
  useCustomTitlebar,
  language,
  musicQuality,
  closeAppOption,
  trayColor,
  showChorus,
  clickToLyric,
  forceFactor
} = toRefs(general.value)
const { appearance, colors } = toRefs(theme.value)
const standardThemeColors = computed(() =>
  colors.value.filter((color) => color.name !== 'Customize')
)
const customizeColor = computed(() => colors.value.find((color) => color.name === 'Customize')!)
const { showLyric, showControl, lyricWidth, enableExtension } = toRefs(tray.value)
const { proxy, realIp } = toRefs(misc.value)

const streamMusicStore = useStreamMusicStore()
const { enable, services } = storeToRefs(streamMusicStore)
const { handleStreamLogout } = streamMusicStore

const stateStore = useNormalStateStore()
const {
  extensionCheckResult,
  updateStatus,
  latestVersion,
  isDownloading,
  fontList,
  selectDirModal
} = toRefs(stateStore)
const { showToast, checkUpdate, getFontList } = stateStore

// Save the real CSS family chain, so the chosen font works immediately on restart
// without enumerating system fonts until the settings page is opened.
const appFontOptions = computed(() =>
  fontList.value.map((option) => ({
    ...option,
    value: option.value === 'system-ui' ? '' : option.fontFamily
  }))
)
const appFontFamily = computed({
  get: () => general.value.appFontFamily || '',
  set: (value: string) => {
    general.value.appFontFamily = value
  }
})

const osdLyric = useOsdLyricStore()
const {
  isLock,
  type,
  mode,
  isWordByWord,
  translationMode,
  fontSize,
  align,
  backgroundColor,
  playedLrcColor,
  unplayLrcColor,
  textShadow,
  staticTime,
  showButtonWhenLock,
  font
} = storeToRefs(osdLyric)

const playerStore = usePlayerStore()
const { resetPlayer } = playerStore
const { outputDevice, currentTrack } = storeToRefs(playerStore)

const confirmResetPlayer = () => {
  if (!window.confirm(t('player.resetPlayerConfirm'))) return
  resetPlayer()
  showToast(t('player.resetPlayerDone'))
}

const localMusicStore = useLocalMusicStore()
const { resetLocalMusic } = localMusicStore

const { restoreDefaultShortcuts, updateShortcut, lastfmConnect, lastfmDisconnect } =
  useSettingsStore()

const cacheTracksInfo = reactive({ length: 0, size: 0 })

const getImagePath = (platform: serviceName) => {
  return new URL(`../assets/images/${platform}.png`, import.meta.url).href
}

const isElectron = window.env?.isElectron || false
const isMac = window.env?.isMac
const isLinux = window.env?.isLinux
const isWindows = window.env?.isWindows

const showTrackInfo = computed({
  get: () => showTrackTimeOrID.value,
  set: (value) => {
    showTrackTimeOrID.value = value
  }
})

const cacheSize = computed(() => {
  const size = cacheTracksInfo.size
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(2)} KB`
  } else if (size < 1024 * 1024 * 1024) {
    return `${(size / 1024 / 1024).toFixed(2)} MB`
  } else {
    return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
  }
})

const serviceTitle = (platform: serviceType) => {
  const action = t(platform.status === 'logout' ? 'common.login' : 'common.logout')
  return t('settings.stream.serviceAction', { action })
}

const receiveBetaUpdates = computed({
  get: () => general.value.updateChannel === 'beta',
  set: (enabled: boolean) => {
    general.value.updateChannel = enabled ? 'beta' : 'stable'
    latestVersion.value = null
  }
})

const handleUpdate = () => {
  if (isDownloading.value) return

  if (!latestVersion.value?.isUpdateAvailable) {
    void checkUpdate()
    return
  }

  if (latestVersion.value.manualDownload) {
    void window.mainApi?.invoke('show-update-dialog', latestVersion.value)
    return
  }

  window.mainApi?.send('downloadUpdate')
}

const loginOrlogout = (platform: serviceType) => {
  if (platform.status === 'logout') {
    router.push(`/streamLogin/${platform.name}`)
  } else {
    if (confirm(t('settings.stream.logoutConfirm', { service: platform.name }))) {
      handleStreamLogout(platform.name)
    }
  }
}

const proxyType = ref(proxy.value.type)
const proxyServe = ref(proxy.value.address)
const port = ref(proxy.value.port)

const shortcutInput = ref({
  id: '',
  type: '',
  recording: false
})

const recordedShortcut = ref<any[]>([])
const mainStyle = ref({})

const selectLanguage = computed({
  get: () => language.value,
  set: (value) => {
    language.value = value
    locale.value = value
    setFeatureLanguage(value as SupportedLanguage)
  }
})

const languageOption = computed(() => [
  { label: t('settings.general.language.zhHans'), value: 'zh' },
  { label: t('settings.general.language.zhHant'), value: 'zht' },
  { label: t('settings.general.language.en'), value: 'en' }
])

const closeOptions = computed(() => [
  { label: t('settings.general.closeAppOption.ask'), value: 'ask' },
  { label: t('settings.general.closeAppOption.minimizeToTray'), value: 'minimizeToTray' },
  { label: t('settings.general.closeAppOption.exit'), value: 'exit' }
])

const trayColorOptions = computed(() => [
  { label: t('settings.general.trayColor.color'), value: 0 },
  { label: t('settings.general.trayColor.white'), value: 1 },
  { label: t('settings.general.trayColor.black'), value: 2 },
  { label: t('settings.general.trayColor.auto'), value: 3 }
])

const typeOptions = computed(() => [
  { label: t('settings.osdLyric.type.small'), value: 'small' },
  { label: t('settings.osdLyric.type.normal'), value: 'normal' }
])

const modeOptions = computed(() => [
  { label: t('settings.osdLyric.mode.oneLine'), value: 'oneLine' },
  { label: t('settings.osdLyric.mode.twoLines'), value: 'twoLines' }
])

const translateOptions = computed(() => [
  { label: t('settings.osdLyric.translationMode.none'), value: 'none' },
  { label: t('settings.osdLyric.translationMode.tlyric'), value: 'tlyric' },
  { label: t('settings.osdLyric.translationMode.romalrc'), value: 'rlyric' }
])

// ======== newADD start======
// 桌面歌词对齐方式选项。
const osdLyricAlignOptions = computed(() => [
  { label: t('settings.osdLyric.textAlign.start'), value: 'left' },
  { label: t('settings.osdLyric.textAlign.center'), value: 'center' },
  { label: t('settings.osdLyric.textAlign.end'), value: 'right' }
])
// =========== newADD end ========

const CACHE_SIZE_PRESETS = [512, 1024, 2048, 4096, 8192] as const

const sizeLimitOptions = computed(() => [
  { label: t('settings.autoCacheTrack.noLimit'), value: false },
  { label: '500M', value: 512 },
  { label: '1G', value: 1024 },
  { label: '2G', value: 2048 },
  { label: '4G', value: 4096 },
  { label: '8G', value: 8192 },
  { label: t('settings.autoCacheTrack.custom'), value: 'custom' }
])

const customCacheLimitGb = ref(
  Math.max(0.1, Number(autoCacheTrack.value.customSizeLimit || 10240) / 1024)
)

const cacheSizeLimitSelection = computed<boolean | number | string>({
  get: () => {
    const value = autoCacheTrack.value.sizeLimit
    if (value === false) return false
    return CACHE_SIZE_PRESETS.includes(value as (typeof CACHE_SIZE_PRESETS)[number])
      ? value
      : 'custom'
  },
  set: (value) => {
    if (value === 'custom') {
      const customLimitMb = Math.max(
        1,
        Math.round(Number(autoCacheTrack.value.customSizeLimit || 10240))
      )
      autoCacheTrack.value.sizeLimit = customLimitMb
      customCacheLimitGb.value = customLimitMb / 1024
      return
    }
    autoCacheTrack.value.sizeLimit = value as boolean | number
  }
})

const commitCustomCacheLimit = () => {
  const gb = Number(customCacheLimitGb.value)
  if (!Number.isFinite(gb)) {
    customCacheLimitGb.value = Math.max(
      0.1,
      Number(autoCacheTrack.value.customSizeLimit || 10240) / 1024
    )
    return
  }

  const clampedGb = Math.min(1024, Math.max(0.1, gb))
  const limitMb = Math.max(1, Math.round(clampedGb * 1024))
  customCacheLimitGb.value = Number(clampedGb.toFixed(1))
  autoCacheTrack.value.customSizeLimit = limitMb
  autoCacheTrack.value.sizeLimit = limitMb
}

const qualityLabelPrefixes: Partial<Record<AudioLevel, string>> = {
  standard: 'low',
  higher: 'medium',
  exhigh: 'high'
}
const musicQualityOptions = computed(() =>
  AUDIO_LEVELS.map((value) => {
    const prefix = qualityLabelPrefixes[value]
    const label = value === 'hires' ? 'Hi-Res' : t(`settings.general.musicQuality.${value}`)
    return {
      label: prefix ? `${t(`settings.general.musicQuality.${prefix}`)} - ${label}` : label,
      value
    }
  })
)

const embedCoverArtOption = computed(() => [
  { label: t('localMusic.embedCoverArt.none'), value: 0 },
  { label: t('localMusic.embedCoverArt.embedded'), value: 1 },
  { label: t('localMusic.embedCoverArt.path'), value: 2 },
  { label: t('localMusic.embedCoverArt.both'), value: 3 }
])

const embedStyleOption = computed(() => [
  { label: t('localMusic.embedStyle.ignore'), value: 0 },
  { label: t('localMusic.embedStyle.rewrite'), value: 1 }
])

const trackInfoOptions = computed(() => [
  { label: t('settings.general.showTimeOrID.time'), value: 'time' },
  { label: t('settings.general.showTimeOrID.ID'), value: 'ID' }
])

const devicesOptions = computed(() => {
  return allOutputDevices.value.map((device) => ({
    label: device.label || 'Unknown Device',
    value: device.deviceId
  }))
})

const orderFirstOptions = computed(() => [
  { label: t('settings.unblock.sourceSearchMode.orderFirst'), value: true },
  { label: t('settings.unblock.sourceSearchMode.speedFirst'), value: false }
])

const proxyTypeOption = computed(() => [
  { label: t('settings.misc.proxy.disable'), value: ProxyType.Disable },
  { label: t('settings.misc.proxy.http'), value: ProxyType.Http },
  { label: t('settings.misc.proxy.https'), value: ProxyType.Https }
])

const currentTheme = ref(
  (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') as Theme
)

// ======== newADD start======
// 主窗口全局字体大小设置。
// 只影响主窗口界面，不影响桌面歌词 OSD 和 macOS 菜单栏歌词。
const APP_FONT_SIZE_KEY = 'appGlobalFontSize'

const readAppGlobalFontSize = () => {
  const saved = Number(localStorage.getItem(APP_FONT_SIZE_KEY))

  if (Number.isFinite(saved) && saved >= 10 && saved <= 28) {
    return saved
  }

  return 16
}

const appGlobalFontSize = ref(readAppGlobalFontSize())

const saveAppGlobalFontSize = () => {
  localStorage.setItem(APP_FONT_SIZE_KEY, String(appGlobalFontSize.value))
  window.dispatchEvent(new Event('app-global-font-size-change'))
}

const increaseAppGlobalFontSize = () => {
  appGlobalFontSize.value = Math.min(appGlobalFontSize.value + 1, 28)
  saveAppGlobalFontSize()
}

const decreaseAppGlobalFontSize = () => {
  appGlobalFontSize.value = Math.max(appGlobalFontSize.value - 1, 10)
  saveAppGlobalFontSize()
}
// =========== newADD end ========

const observer = new MutationObserver((mutations) => {
  mutations.forEach((mutation) => {
    if (mutation.attributeName === 'data-theme') {
      currentTheme.value = document.body.getAttribute('data-theme') as Theme
    }
  })
})

const selectedOutputDevice = computed({
  get: () => {
    const isValidDevice = allOutputDevices.value.find(
      (device) => device.deviceId === outputDevice.value
    )
    if (
      outputDevice.value === undefined ||
      // outputDevice.value === 'default' ||
      isValidDevice === undefined
    )
      return allOutputDevices.value[0]?.deviceId
    return outputDevice.value
  },
  set: (deviceId) => {
    if (deviceId === outputDevice.value || deviceId === undefined) return
    outputDevice.value = deviceId === 'default' ? '' : deviceId
  }
})

const allOutputDevices = ref<MediaDeviceInfo[]>([])
const getAllOutputDevices = () => {
  navigator.mediaDevices.enumerateDevices().then((devices: MediaDeviceInfo[]) => {
    allOutputDevices.value = devices.filter(
      (device: MediaDeviceInfo) => device.kind === 'audiooutput' // && device.deviceId !== 'default'
    )
    if (allOutputDevices.value.length === 0 || allOutputDevices.value[0].label === '') {
      allOutputDevices.value = []
    }
  })
}

const tab = ref('general')
watch(tab, (section) => {
  if (section === 'music') getAllOutputDevices()
})
const lyricTab = ref(isWindows ? 'osdLyric' : 'trayLyric')
const settingsQuery = ref('')
const sectionHeading = ref<HTMLElement | null>(null)
const sectionKeys = [
  'general',
  'music',
  'lyric',
  'library',
  'unblock',
  'shortcut',
  'misc',
  'update'
]
const settingsSections = computed(() =>
  sectionKeys.flatMap((key, index) =>
    !isElectron && ['unblock', 'shortcut', 'update'].includes(key)
      ? []
      : [
          {
            key,
            index,
            label: t(`settingsLayout.sections.${key}.title`),
            description: t(`settingsLayout.sections.${key}.description`)
          }
        ]
  )
)
const activeSection = computed(
  () =>
    settingsSections.value.find((section) => section.key === tab.value) || settingsSections.value[0]
)
type SettingSearchResult = {
  section: string
  sectionLabel: string
  title: string
  target?: HTMLElement
  subsection?: string
}
const searchResults = ref<SettingSearchResult[]>([])
let searchHighlightTimer: ReturnType<typeof setTimeout> | undefined
let highlightedSetting: HTMLElement | null = null
const updateTab = (index: number, scroll = true) => {
  const key = sectionKeys[index]
  if (!settingsSections.value.some((section) => section.key === key)) return
  tab.value = key
  if (scroll) void nextTick(() => sectionHeading.value?.scrollIntoView({ block: 'start' }))
}
const refreshSettingsSearch = async () => {
  await nextTick()
  const query = settingsQuery.value.trim().toLocaleLowerCase()
  if (!query || !settingsRoot.value) {
    searchResults.value = []
    return
  }
  const results: SettingSearchResult[] = []
  const categoryResults: SettingSearchResult[] = []
  for (const section of settingsSections.value) {
    if (`${section.label} ${section.description}`.toLocaleLowerCase().includes(query))
      categoryResults.push({
        section: section.key,
        sectionLabel: section.label,
        title: section.label
      })
    const page = settingsRoot.value.querySelector(`[data-settings-page="${section.key}"]`)
    for (const target of page?.querySelectorAll<HTMLElement>('.item') || []) {
      const title =
        target.querySelector('.title')?.textContent?.trim() ||
        target.firstElementChild?.textContent?.trim()
      if (!title) continue
      const description = target.querySelector('.description')?.textContent || ''
      if (!`${title} ${description}`.toLocaleLowerCase().includes(query)) continue
      results.push({
        section: section.key,
        sectionLabel: section.label,
        title,
        target,
        subsection: target.closest<HTMLElement>('[data-settings-subsection]')?.dataset
          .settingsSubsection
      })
    }
  }
  searchResults.value = [...results, ...categoryResults].slice(0, 12)
}
watch([settingsQuery, locale], refreshSettingsSearch)
const selectSearchResult = async (result: SettingSearchResult) => {
  updateTab(sectionKeys.indexOf(result.section), false)
  if (result.section === 'lyric' && result.subsection) lyricTab.value = result.subsection
  settingsQuery.value = ''
  let disclosure = result.target?.closest('details')
  while (disclosure && settingsRoot.value?.contains(disclosure)) {
    disclosure.open = true
    disclosure = disclosure.parentElement?.closest('details') || null
  }
  await nextTick()
  highlightedSetting?.classList.remove('setting-search-match')
  if (searchHighlightTimer) clearTimeout(searchHighlightTimer)
  const target = result.target || sectionHeading.value
  target?.scrollIntoView({ block: result.target ? 'center' : 'start' })
  if (result.target) {
    highlightedSetting = result.target
    highlightedSetting.classList.add('setting-search-match')
    highlightedSetting.tabIndex = -1
    highlightedSetting.focus({ preventScroll: true })
    searchHighlightTimer = setTimeout(
      () => highlightedSetting?.classList.remove('setting-search-match'),
      2500
    )
  }
}
const buildLabel = `${BUILD_INFO.revision}${BUILD_INFO.modified ? ' *' : ''}${BUILD_INFO.builtAt ? ' · ' + new Date(BUILD_INFO.builtAt).toLocaleString() : ''}`
const openQuickSetting = (section: string) => updateTab(sectionKeys.indexOf(section), false)
watch(
  () => route.query.section,
  (section) => openQuickSetting(String(section || 'general'))
)

const getCacheTracksInfo = () => {
  window.mainApi?.invoke('getCacheTracksInfo').then((res) => {
    cacheTracksInfo.length = res.length
    cacheTracksInfo.size = res.size
  })
}

watch(currentTrack, () => {
  setTimeout(getCacheTracksInfo, 5000)
})

window.mainApi?.on('receiveCacheInfo', (_: any, data: { length: number; size: number }) => {
  cacheTracksInfo.length = data.length
  cacheTracksInfo.size = data.size
})

const chooseDir = (scan = true) => {
  window.mainApi?.invoke('selecteFolder', { multi: scan }).then((folderPath: string[]) => {
    if (!folderPath) return
    if (scan) {
      scanDir.value = folderPath
    } else {
      autoCacheTrack.value.path = folderPath[0]
    }
  })
}

const updatePadding = inject('updatePadding') as (value: number) => void

const appVersion = ref('Unknown')
const getVersion = () => {
  window.mainApi?.invoke('msgRequestGetVersion').then((result: string) => {
    appVersion.value = `v${result}`
  })
}

const clearCache = () => {
  deleteCacheTracks(true).then((res) => {
    if (res) {
      showToast(t('settings.autoCacheTrack.cacheCleared'))
      getCacheTracksInfo()
    }
  })
}

const updateAppearance = (mode: Appearance) => {
  appearance.value = mode
  Utils.changeAppearance(mode)
}

const inputValue = ref<number>(lyricWidth.value)
let lyricWidthDebounceTimeout: ReturnType<typeof setTimeout> | undefined
let fontSizeDebounceTimeout: ReturnType<typeof setTimeout> | undefined
let unblockSourceDebounceTimeout: ReturnType<typeof setTimeout> | undefined
const inputDebounce = () => {
  if (lyricWidthDebounceTimeout) clearTimeout(lyricWidthDebounceTimeout)
  lyricWidthDebounceTimeout = setTimeout(() => {
    if (inputValue.value >= 100) lyricWidth.value = inputValue.value
  }, 500)
}

const inputFontSizeValue = ref<number>(fontSize.value)
const inputFontSizeDebounce = () => {
  if (fontSizeDebounceTimeout) clearTimeout(fontSizeDebounceTimeout)
  fontSizeDebounceTimeout = setTimeout(() => {
    fontSize.value = inputFontSizeValue.value
  }, 500)
}

const unblockSource = ref(unblockNeteaseMusic.value.source)
const updateUnblockSource = () => {
  if (unblockSourceDebounceTimeout) clearTimeout(unblockSourceDebounceTimeout)
  unblockSourceDebounceTimeout = setTimeout(() => {
    unblockNeteaseMusic.value.source = unblockSource.value
  }, 500)
}

const getStatusColor = (platform: serviceType) => {
  const colorMap = {
    login: 'green',
    logout: 'red',
    offline: 'orange'
  }
  return colorMap[platform.status]
}

const updateProxy = () => {
  proxy.value.type = proxyType.value
  proxy.value.address = proxyServe.value
  proxy.value.port = port.value
  showToast(
    proxyType.value === ProxyType.Disable
      ? t('settings.misc.proxyDisabled')
      : t('settings.misc.proxyUpdated')
  )
}

const deleteLocalMusic = () => {
  resetPlayer()
  resetLocalMusic()
  scanDir.value = []
  window.mainApi?.send('deleteLocalMusicDB')
}

const openOnBrowser = (url: string) => {
  Utils.openExternal(url)
}

const handleShortcutKeydown = (e: KeyboardEvent) => {
  if (shortcutInput.value.recording === false) return
  e.preventDefault()
  if (recordedShortcut.value.find((s) => s.keyCode === e.keyCode)) return
  recordedShortcut.value.push(e)
  if (
    (e.keyCode >= 65 && e.keyCode <= 90) || // A-Z
    (e.keyCode >= 48 && e.keyCode <= 57) || // 0-9
    (e.keyCode >= 112 && e.keyCode <= 123) || // F1-F12
    e.keyCode === 32 || // Space
    ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key) ||
    ['=', '-', '~', '[', ']', ';', "'", ',', '.', '/'].includes(e.key)
  ) {
    saveShortcut()
  }
}

const recordedShortcutComputed = computed(() => {
  let shortcut: string[] = []
  recordedShortcut.value.map((e) => {
    if (e.keyCode >= 65 && e.keyCode <= 90) {
      shortcut.push(e.code.replace('Key', ''))
    } else if (e.key === 'Meta') {
      shortcut.push('Command')
    } else if (['Alt', 'Control', 'Shift'].includes(e.key)) {
      shortcut.push(e.key)
    } else if (e.keyCode >= 48 && e.keyCode <= 57) {
      shortcut.push(e.code.replace('Digit', ''))
    } else if (e.keyCode >= 112 && e.keyCode <= 123) {
      shortcut.push(e.code)
    } else if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      shortcut.push(e.code.replace('Arrow', ''))
    } else if (e.keyCode === 32) {
      shortcut.push('Space')
    } else if (['=', '-', '~', '[', ']', ';', "'", ',', '.', '/'].includes(e.key)) {
      shortcut.push(e.key)
    }
  })
  const sortTable = {
    Control: 1,
    Shift: 2,
    Alt: 3,
    Command: 4
  }
  shortcut = shortcut.sort((a, b) => {
    if (!sortTable[a] || !sortTable[b]) return 0
    if (sortTable[a] - sortTable[b] <= -1) {
      return -1
    } else if (sortTable[a] - sortTable[b] >= 1) {
      return 1
    } else {
      return 0
    }
  })
  return shortcut.join('+')
})

const clickOutside = () => {
  exitRecordShortcut()
}

const exitRecordShortcut = () => {
  if (shortcutInput.value.recording === false) return
  shortcutInput.value = { id: '', type: '', recording: false }
  recordedShortcut.value = []
}

const saveShortcut = () => {
  const { id, type } = shortcutInput.value
  const payload = {
    id,
    type,
    shortcut: recordedShortcutComputed.value
  }
  updateShortcut(payload)
}

const readyToRecordShortcut = (id: string, type: string) => {
  if (type === 'globalShortcut' && !enableGlobalShortcut.value) return
  shortcutInput.value = {
    id,
    type,
    recording: true
  }
  recordedShortcut.value = []
}

const formatShortcut = (shortcut: string) => {
  shortcut = shortcut
    .replaceAll('+', ' + ')
    .replace('Up', '↑')
    .replace('Down', '↓')
    .replace('Left', '←')
    .replace('Right', '→')
  if (language.value === 'zh') {
    shortcut = shortcut.replace('Space', t('common.space'))
  }
  if (isMac) {
    return shortcut
      .replace('CommandOrControl', '⌘')
      .replace('Command', '⌘')
      .replace('Alt', '⌥')
      .replace('Shift', '⇧')
      .replace('Control', '⌃')
  }
  return shortcut.replace('CommandOrControl', 'Ctrl').replace('Control', 'Ctrl')
}

const changeColor = (color: { name: string }) => {
  colors.value.forEach((c) => {
    c.selected = false
  })
  const colorObj = colors.value.find((c) => c.name === color.name)!
  colorObj.selected = true
}

const applyCustomizeColor = () => {
  changeColor(customizeColor.value)
}

const selectCustomizeColor = (value: string) => {
  customizeColor.value.color = value
  changeColor(customizeColor.value)
}

const settingsRoot = ref<HTMLElement | null>(null)
let stopObservingSettings: (() => void) | undefined

onMounted(() => {
  openQuickSetting(String(route.query.section || 'general'))
  if (settingsRoot.value) stopObservingSettings = observeV327SettingsRoot(settingsRoot.value)
  mainStyle.value = {
    marginTop: isMac || !useCustomTitlebar.value ? '20px' : '0',
    '--settings-top-margin': isMac || !useCustomTitlebar.value ? '20px' : '0px'
  }
  if (!Number.isFinite(Number(autoCacheTrack.value.customSizeLimit))) {
    autoCacheTrack.value.customSizeLimit = 10240
  }
  getCacheTracksInfo()
  updatePadding(64)
  getVersion()
  getFontList()
  // 开始监听 body 元素的属性变化
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-theme']
  })
})
onBeforeUnmount(() => {
  if (searchHighlightTimer) clearTimeout(searchHighlightTimer)
  searchResults.value = []
  highlightedSetting = null
  stopObservingSettings?.()
  updatePadding(96)
  observer.disconnect()
  if (lyricWidthDebounceTimeout) clearTimeout(lyricWidthDebounceTimeout)
  if (fontSizeDebounceTimeout) clearTimeout(fontSizeDebounceTimeout)
  if (unblockSourceDebounceTimeout) clearTimeout(unblockSourceDebounceTimeout)
})
</script>

<style scoped lang="scss">
.quality-setting-select .audio-quality-accent[data-quality]::before {
  content: '';
  display: inline-block;
  width: 0.55em;
  height: 0.55em;
  margin-inline-end: 0.4em;
  border-radius: 50%;
  background: var(--quality-swatch);
}
.quality-setting-select :deep(.custom-select-item:is(:hover, .highlighted, .active)) {
  background: color-mix(in srgb, var(--color-text) 10%, var(--color-secondary-bg));
}
.system-settings {
  width: 100%;
}
.main-container {
  position: relative;
  height: 100%;
  padding: 0 30px 0 180px;
  transition: all 0.3s;
  margin-bottom: 32px;
  .container {
    width: 100%;
    padding-top: 30px;
    min-height: 200px;
    height: 100%;

    .appearance {
      width: 160px;
      border-radius: 14px;
      text-align: center;
      img {
        width: 100%;
        border-radius: 14px;
        border: 2px solid var(--color-secondary-bg);
      }
    }

    .selected {
      img {
        border: 2px solid var(--color-primary);
        transition: border 0.3s;
      }
    }

    .lyric-tab {
      margin-bottom: 10px;
    }
  }
}
#shortcut-table {
  font-size: 14px;
  /* border: 1px solid black; */
  user-select: none;
  color: var(--color-text);
  margin-bottom: 20px;
  .row {
    display: flex;
  }
  .row.row-head {
    opacity: 0.58;
    font-size: 13px;
    font-weight: 500;
  }
  .col {
    min-width: 192px;
    padding: 8px;
    display: flex;
    align-items: center;
    &:first-of-type {
      padding-left: 0;
      min-width: 128px;
    }
  }
  .keyboard-input {
    color: var(--color-primary);
    font-weight: 600;
    background-color: var(--color-secondary-bg);
    padding: 0 12px;
    border-radius: 0.5rem;
    min-width: 164px;
    height: 34px;
    line-height: 34px;
    box-sizing: border-box;
    &.active {
      color: var(--color-primary);
      background: color-mix(in oklab, var(--color-primary) var(--bg-alpha), white);
    }
  }
  .restore-default-shortcut {
    margin-top: 12px;
  }
  &.global-disabled {
    .row .col:last-child {
      opacity: 0.48;
    }
    .row.row-head .col:last-child {
      opacity: 1;
    }
  }
  &:focus {
    outline: none;
  }
}
[data-setting='app-font-family'] :deep(.custom-dropdown) {
  width: min(320px, calc(100vw - 48px));
  min-width: 100%;
  left: auto !important;
  right: 0;
}

.item.no-flex {
  display: unset;
}
.item {
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--color-text);
  padding: 0 24px 10px 0;

  > .right {
    width: 164px;
    min-width: 164px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    box-sizing: border-box;
  }

  .left {
    min-width: 0;
    flex: 1;
    padding-right: clamp(12px, 2vw, 24px);
  }
  .info-order {
    margin-top: 12px;
    display: inline-block;
    margin-right: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 2px var(--color-primary) solid;
    cursor: move;

    &:last-child {
      margin-right: unset;
    }
  }
  .title {
    display: flex;
    font-size: 16px;
    font-weight: 500;
    line-height: 1.4;
    opacity: 0.78;
    overflow: hidden;
    -webkit-line-clamp: 1;
    line-clamp: 1;

    .update-ext {
      margin-left: 20px;
      font-size: 14px;
      color: red;
    }

    .hover {
      display: flex;
      width: 40px;
      margin-left: 14px;
      border-radius: 4px;
      color: #fff;
      align-items: center;
      justify-content: center;
      background-color: var(--color-primary);
    }
  }
  .description {
    font-size: 14px;
    opacity: 0.7;
  }
  .colors {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-start;
    gap: 12px 18px;
    width: 100%;
  }
  .color {
    margin-top: 10px;
    text-align: center;
    .text {
      margin-top: 6px;
    }
  }
  .theme-color {
    display: flex;
    flex-direction: column;
    margin-left: 0;
    position: relative;

    .rainbow-theme-swatch {
      // Seven adjacent solid colors, not a continuously blended gradient.
      background: var(--rainbow-stripes);
    }

    .theme-color-item,
    :deep(.theme-color-picker) {
      height: 54px !important;
      width: 54px !important;
      border-radius: 5px;
      margin: 5px;
      box-sizing: border-box;
    }

    :deep(.theme-color-picker > *) {
      max-width: 100% !important;
      max-height: 100% !important;
      box-sizing: border-box;
    }

    .selected-icon {
      position: absolute;
      top: 25px;
      left: 50%;
      transform: translateX(-50%);
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background-color: #dddddd;
    }
  }
  .stream-item {
    height: 200px;
    width: 140px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    border-radius: 12px;

    .service-name {
      margin-top: 10px;
      display: flex;
      align-items: center;
      justify-content: center;

      .service-status {
        height: 18px;
        width: 18px;
        margin-right: 6px;
        border-radius: 50%;
      }
    }

    img {
      width: 100px;
    }
  }
  .itemSelected {
    border: 4px solid var(--color-primary);
  }
  .item-row {
    padding-right: unset;
    display: flex;
    gap: 0 20px;
    justify-content: space-between;

    &.disabled {
      input {
        opacity: 0.5;
      }
    }
  }
}
.item.lyric-source {
  input {
    width: 300px;
  }
  .right button {
    height: 35px;
    width: 56px;
    margin-left: 12px;
  }
}
.item.disabled {
  input {
    opacity: 0.5;
  }
}
button {
  position: relative;
  color: var(--color-text);
  background: var(--color-secondary-bg);
  padding: 8px 12px;
  font-weight: 600;
  border-radius: 8px;
  transition: 0.2s;
}
button.input-btn {
  margin-right: 10px;
}
button.lyric-button {
  color: var(--color-text);
  background: unset;
  border-radius: 8px;
  margin-bottom: 12px;
  margin-right: 10px;
  transition: 0.2s;
  opacity: 0.68;
  font-weight: 500;
  cursor: pointer;
  &:hover {
    opacity: 1;
    background: var(--color-secondary-bg);
  }
}
button.lyric-button--selected {
  color: var(--color-text);
  background: var(--color-secondary-bg);
  opacity: 1;
  font-weight: 700;
}
button.clear-cache {
  height: 40px;
  padding: 0 12px;
  box-sizing: border-box;
  font-size: 16px;
  font-weight: 600;
  width: 164px;
}
button.loading {
  padding-left: 42px;
}
button.disabled {
  cursor: not-allowed;
}
button.loading::before {
  content: '';
  position: absolute;
  left: 0.75rem;
  top: 50%;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  border: 2px solid transparent;
  border-top-color: var(--color-text);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}
select {
  font-weight: 600;
  border: none;
  min-width: 164px;
  text-align: center;
  padding: 8px 12px 8px 12px;
  border-radius: 8px;
  background-color: var(--color-secondary-bg);
  appearance: none;
  color: var(--color-primary);
  outline: none;
}

:deep(.select-wrapper) {
  width: 164px;
  min-width: 164px;
  flex: 0 0 164px;
}

:deep(.custom-select) {
  width: 164px;
  min-width: 164px;
}

:deep(.custom-select .custom-text) {
  color: var(--color-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.2;
}

.toggle {
  margin: 0;
}
.toggle input {
  opacity: 0;
  position: absolute;
}
.toggle input + label {
  position: relative;
  display: inline-block;
  box-sizing: border-box;
  -webkit-user-select: none;
  -moz-user-select: none;
  -ms-user-select: none;
  user-select: none;
  -webkit-transition: 0.2s ease;
  transition: 0.2s ease;
  height: 24px;
  width: 44px;
  background: color-mix(in srgb, var(--color-text), transparent 82%);
  border-radius: 999px;
}
.toggle input + label:before {
  content: '';
  position: absolute;
  display: block;
  -webkit-transition: 0.2s cubic-bezier(0.24, 0, 0.5, 1);
  transition: 0.2s cubic-bezier(0.24, 0, 0.5, 1);
  height: 24px;
  width: 44px;
  top: 0;
  left: 0;
  border-radius: 999px;
}

.toggle input + label:after {
  content: '';
  position: absolute;
  display: block;
  box-shadow:
    0 0 0 1px hsla(0, 0%, 0%, 0.02),
    0 4px 0px 0 hsla(0, 0%, 0%, 0.01),
    0 4px 9px hsla(0, 0%, 0%, 0.08),
    0 3px 3px hsla(0, 0%, 0%, 0.03);
  -webkit-transition: 0.2s cubic-bezier(0.24, 0, 0.5, 1);
  transition: 0.2s cubic-bezier(0.24, 0, 0.5, 1);
  background: #fff;
  height: 18px;
  width: 18px;
  top: 3px;
  left: 3px;
  border-radius: 50%;
}
.toggle input:checked + label:before {
  background: var(--color-primary);
}
.toggle input:checked + label:after {
  left: 23px;
}

input.text-input.margin-right-0 {
  margin-right: 0;
}

input.text-input {
  background: var(--color-secondary-bg);
  border: none;
  margin-right: 22px;
  padding: 0 12px;
  border-radius: 8px;
  color: var(--color-primary);
  font-weight: 600;
  font-size: 16px;
  width: 164px;
  height: 40px;
  text-align: center;
  box-sizing: border-box;
}

.cache-custom-limit {
  width: 164px;
  height: 40px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  overflow: hidden;
  border-radius: 8px;
  background: var(--color-secondary-bg);

  input {
    width: 118px;
    height: 40px;
    box-sizing: border-box;
    border: 0;
    outline: 0;
    padding: 0 8px 0 12px;
    background: transparent;
    color: var(--color-primary);
    font: inherit;
    font-size: 16px;
    font-weight: 600;
    text-align: right;
  }

  span {
    width: 46px;
    padding-right: 12px;
    box-sizing: border-box;
    color: var(--color-text);
    font-size: 14px;
    font-weight: 600;
    text-align: right;
    opacity: 0.68;
  }
}

.version-info {
  text-align: center;
  color: var(--color-text);
  font-weight: 600;
  .author {
    font-size: 0.9rem;
  }
  .version {
    font-size: 0.88rem;
    opacity: 0.58;
  }
}

@keyframes spin {
  0% {
    transform: translateY(-50%) rotate(0deg);
  }
  100% {
    transform: translateY(-50%) rotate(360deg);
  }
}

.slider-value {
  min-width: 50px;
  text-align: right;
  margin-left: 8px;
  color: var(--color-primary);
  font-size: 14px;
  font-weight: 650;
  opacity: 0.9;
}

.reset-btn {
  margin-left: 8px;
  padding: 4px 10px;
  font-size: 12px;
  border: none;
  border-radius: 6px;
  background: var(--color-secondary-bg);
  color: var(--color-text);
  cursor: pointer;
  opacity: 0.7;
  transition: all 0.2s;

  &:hover {
    opacity: 1;
    background: var(--color-primary);
    color: white;
  }
}
/* ======== newADD start====== */
/* 通用设置页：主界面全局字号调节控件 */
.app-font-size-setting {
  min-width: 164px;
  height: 40px;
  padding: 0 8px;
  box-sizing: border-box;

  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;

  border-radius: 8px;
  background: var(--color-secondary-bg);
  color: var(--color-text);
}

.font-size-btn {
  min-width: 42px;
  height: 30px;
  padding: 0 8px;

  border: none;
  outline: none;
  border-radius: 6px;

  background: transparent;
  color: var(--color-text);

  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}

.font-size-btn:hover {
  background: color-mix(in srgb, var(--color-text), transparent 88%);
}

.font-size-value {
  min-width: 36px;
  text-align: center;

  color: var(--color-primary);
  font-size: 15px;
  font-weight: 700;
}
/* =========== newADD end ======== */
.build-identity {
  font-size: 12px;
  overflow-wrap: anywhere;
  color: var(--color-secondary);
}
</style>
