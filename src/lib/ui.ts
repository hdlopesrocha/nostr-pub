import { reactive } from 'vue'

export interface Toast {
  id: number
  type: 'info' | 'success' | 'error' | 'warning'
  message: string
}

export const toasts = reactive<Toast[]>([])

let toastSeq = 0

export function toast(message: string, type: Toast['type'] = 'info', ttlMs = 5000): void {
  const id = ++toastSeq
  toasts.push({ id, type, message })
  if (toasts.length > 5) toasts.splice(0, toasts.length - 5)
  if (ttlMs > 0) {
    window.setTimeout(() => dismissToast(id), ttlMs)
  }
}

export function dismissToast(id: number): void {
  const idx = toasts.findIndex((t) => t.id === id)
  if (idx >= 0) toasts.splice(idx, 1)
}

/** Turn any thrown value into a user-friendly one-line message. */
export function describeError(err: unknown): string {
  if (!err) return 'Unknown error'
  if (typeof err === 'string') return err
  const e = err as { name?: string; message?: string }
  switch (e.name) {
    case 'NotAllowedError':
      return 'Permission denied by the browser or user'
    case 'NotFoundError':
      return 'No matching media device was found'
    case 'NotReadableError':
      return 'The media device is already in use or could not be read'
    case 'OverconstrainedError':
      return 'The requested media constraints are not supported by this device'
    case 'WrongPasswordError':
      return e.message || 'Wrong password or corrupted data'
    case 'PasswordRequiredError':
      return e.message || 'A password is required'
    default:
      return e.message || String(err)
  }
}
