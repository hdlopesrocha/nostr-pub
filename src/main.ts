import { createApp } from 'vue'
import App from './App.vue'
import 'leaflet/dist/leaflet.css'
import './style.css'
import { app } from './lib/app'
import { api } from './lib/api'
import { initAndroidApkUpdate } from './lib/androidUpdate'
import { startBackgroundCallListener } from './lib/backgroundCallListener'

const isBackgroundCallListener =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('callListener') === '1'

if (isBackgroundCallListener) {
  // Android foreground CallListenerService hidden WebView: relay/DM listener only, no Vue UI.
  startBackgroundCallListener()
} else {
  app.init()
  window.NostrPub = api
  window.NostrWebRTC = api
  window.NostrHall = api
  initAndroidApkUpdate()
  try {
    window.NostrHallAndroid?.startCallListenerService?.()
  } catch {
    /* native bridge unavailable / background start restricted */
  }
  createApp(App).mount('#app')
}
