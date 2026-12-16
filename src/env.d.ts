/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>
  export default component
}

/** Native bridge exposed by the bundled Nostr Hall Android WebView shell. */
interface NostrHallAndroidBridge {
  beginDownload(filename: string, mime: string): boolean
  appendDownloadChunk(base64: string): boolean
  finishDownload(): string
  abortDownload(): void
  getDeviceInfo(): string
}

interface Window {
  NostrHallAndroid?: NostrHallAndroidBridge
}
