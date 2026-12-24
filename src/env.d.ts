/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>
  export default component
}

/** Native bridge exposed by the bundled Nostr Pub Android WebView shell. */
interface NostrHallAndroidBridge {
  beginDownload(filename: string, mime: string): boolean
  appendDownloadChunk(base64: string): boolean
  finishDownload(): string
  abortDownload(): void
  getDeviceInfo(): string
  /** Show a high-priority Android incoming-call notification with Accept/Decline and ring/vibrate. */
  showIncomingCall?(callId: string, callerName: string, media: string): void
  /** Dismiss the native call notification and stop ringing when the call is answered/declined/ends. */
  cancelIncomingCall?(callId: string): void
  /** Start/refresh the persistent Android foreground call-listener service. */
  startCallListenerService?(): void
}

interface Window {
  NostrHallAndroid?: NostrHallAndroidBridge
  /** Invoked by the Android notification Accept/Decline actions. */
  __nostrHallNativeCallAction?: (action: 'accept' | 'decline', callId?: string) => boolean
  /** Set by the lightweight `?callListener=1` headless background listener mode. */
  __nostrHallBackgroundListener?: boolean
}


declare module 'qrcode' {
  const QRCode: {
    toCanvas(
      canvas: HTMLCanvasElement,
      text: string,
      options?: {
        width?: number
        margin?: number
        color?: { dark?: string; light?: string }
      },
    ): Promise<void>
  }
  export default QRCode
}
