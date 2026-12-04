import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import './styles/global.css'
import { migrationBrowser } from './api/migration-browser'
import * as localService from './api/local-service'

const app = createApp(App)
app.use(router)
app.mount('#app')

// 本地工作台调试/验收入口：可在浏览器控制台或验收脚本中直接驱动迁移仲裁。
declare global {
  interface Window {
    __FIELD_SAMPLER__?: {
      migration: typeof migrationBrowser
      localService: typeof localService
    }
  }
}

if (typeof window !== 'undefined') {
  window.__FIELD_SAMPLER__ = { migration: migrationBrowser, localService }
}
