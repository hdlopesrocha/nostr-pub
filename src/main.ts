import { createApp } from 'vue'
import App from './App.vue'
import 'leaflet/dist/leaflet.css'
import './style.css'
import { app } from './lib/app'
import { api } from './lib/api'

app.init()
window.NostrWebRTC = api
window.NostrHall = api
createApp(App).mount('#app')
