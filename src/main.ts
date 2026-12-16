import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { app } from './lib/app'
import { api } from './lib/api'

app.init()
window.NostrWebRTC = api
createApp(App).mount('#app')
