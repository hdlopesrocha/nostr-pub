import fs from 'node:fs'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string }

export default defineConfig(({ command }) => ({
  // Project site on GitHub Pages: https://<user>.github.io/nostr-webrtc/
  // Keep dev/test at the root, build for the repository subpath.
  base: command === 'build' ? '/nostr-webrtc/' : '/',
  define: { __APP_VERSION__: JSON.stringify(pkg.version || '0.0.0') },
  plugins: [vue()],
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
