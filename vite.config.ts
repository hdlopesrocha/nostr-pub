import fs from 'node:fs'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string }

export default defineConfig(({ command }) => ({
  // Keep dev/test at the root. The default build path matches the Android
  // WebView shell and legacy Pages URL; VITE_BASE_PATH overrides it for other
  // project-site deployments (for example /nostr-pub/).
  base: command === 'build' ? (process.env.VITE_BASE_PATH || '/nostr-webrtc/') : '/',
  define: { __APP_VERSION__: JSON.stringify(pkg.version || '0.0.0') },
  plugins: [vue()],
  optimizeDeps: {
    include: ['@noble/curves/ed25519.js', '@noble/hashes/hmac.js'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
}))
