/**
 * App version comes from package.json at build time (Vite `define`), keeping the
 * web UI, JS API and Android wrapper (Gradle reads package.json too) in sync.
 */
declare const __APP_VERSION__: string | undefined

export const APP_VERSION =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim() ? __APP_VERSION__.trim() : '0.0.0'
