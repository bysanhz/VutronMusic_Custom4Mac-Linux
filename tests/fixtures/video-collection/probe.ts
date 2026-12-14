import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
import LibraryVideos from '../../../src/renderer/components/LibraryVideos.vue'
import LibraryMusic from '../../../src/renderer/views/LibraryMusic.vue'
import MvPage from '../../../src/renderer/views/MvPage.vue'
import { useDataStore } from '../../../src/renderer/store/data'
import zh from '../../../src/renderer/locales/zh-hans.json'
import '../../../src/renderer/assets/css/global.scss'
import '../../../src/renderer/assets/css/rainbow-theme.scss'
import 'virtual:svg-icons-register'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', component: LibraryVideos },
    { path: '/library', component: LibraryMusic },
    { path: '/mv/:id', name: 'mv', component: MvPage }
  ]
})
const mainRef = ref<HTMLElement>()
router.beforeEach(() => {
  if (mainRef.value) mainRef.value.scrollTop = 0
})
const app = createApp({
  setup() {
    const data = useDataStore()
    data.user.userId = 123
    data.liked.mvs = [
      { vid: '123', type: 0, title: 'MV one', creator: [{ userId: 10, userName: 'Singer' }] },
      {
        vid: 'A1B2C3',
        type: 1,
        title: 'Video lesson',
        creator: [{ userId: 11, userName: 'Teacher' }]
      },
      { vid: 'GONE', type: 1, title: 'Unavailable video', creator: [] }
    ]
    ;(window as any).videoProbe = { data, router }
    return () =>
      h(
        'main',
        {
          id: 'main',
          ref: mainRef,
          style: {
            height: '100vh',
            overflowY: 'auto',
            boxSizing: 'border-box',
            paddingBottom: '120px'
          }
        },
        [h(RouterView)]
      )
  }
})
document.documentElement.setAttribute('data-accent-theme', 'rainbow')
document.documentElement.style.setProperty('--color-primary', '#7857c6')
localStorage.setItem('cookie-MUSIC_U', 'fixture-only')
app
  .use(createPinia())
  .use(router)
  .use(createI18n({ legacy: false, locale: 'zh', messages: { zh } }))
app.provide('updatePadding', () => {})
app.provide('mainRef', mainRef)
app.provide('playerBarInset', ref(64))
app.mount('#app')
