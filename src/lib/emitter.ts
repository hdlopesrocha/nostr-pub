type AnyListener = (...args: any[]) => void

/** Tiny typed event emitter used by rooms, sessions and the API facade. */
export class Emitter<Events extends Record<string, AnyListener>> {
  private listeners = new Map<keyof Events, Set<AnyListener>>()

  on<K extends keyof Events>(event: K, cb: Events[K]): () => void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(cb)
    return () => {
      set?.delete(cb)
    }
  }

  emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>): void {
    const set = this.listeners.get(event)
    if (!set) return
    for (const cb of [...set]) {
      try {
        cb(...args)
      } catch (err) {
        console.error('[emitter] listener failed', err)
      }
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
