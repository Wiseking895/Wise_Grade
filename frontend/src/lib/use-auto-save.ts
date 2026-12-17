import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  AutoSaveEngine,
  type AutoSaveEngineOptions,
  type AutoSaveSnapshot,
} from './auto-save-engine'

export type { AutoSaveSnapshot, AutoSaveStatus } from './auto-save-engine'

export interface UseAutoSaveOptions<T> {
  value: T
  save: (value: T) => Promise<void>
  /** Loads only after the screen has its data; the first value is a baseline. */
  enabled?: boolean
  /** When false, debounced edits wait without calling the API (e.g. invalid). */
  canSave?: boolean
  /** Canonical comparison key for values; defaults to JSON.stringify. */
  serialize?: (value: T) => string
  delayMs?: number
}

export interface UseAutoSaveResult extends AutoSaveSnapshot {
  /**
   * Save pending edits immediately and resolve to true once the backend has
   * confirmed them. False means a validation rule or failed request still
   * blocks the newest value.
   */
  flush: () => Promise<boolean>
  /** Retry the last failed save with the newest value. */
  retry: () => Promise<void>
}

/**
 * React binding for the debounced auto-save engine. The engine owns the
 * single-flight queue, debounce timer and sequence guard, so a screen only has
 * to describe the value and the save call.
 */
export function useAutoSave<T>({
  value,
  save,
  enabled = true,
  canSave = true,
  serialize,
  delayMs = 800,
}: UseAutoSaveOptions<T>): UseAutoSaveResult {
  const [engine] = useState(
    () =>
      new AutoSaveEngine<T>(value, {
        save,
        serialize,
        delayMs,
      }),
  )

  // Screens usually pass an inline save callback, so keep the engine pointing
  // at the newest one. This effect runs before the effects that enable the
  // engine or publish values on the same commit.
  useEffect(() => {
    engine.updateOptions({ save, serialize, delayMs })
  }, [engine, save, serialize, delayMs])

  // Publish the newest value before enabling: a screen that finishes loading
  // flips `enabled` in the same commit, and the loaded value must become the
  // baseline rather than a pending edit.
  useEffect(() => {
    engine.setValue(value)
  }, [engine, value])

  useEffect(() => {
    engine.setEnabled(enabled)
  }, [engine, enabled])

  useEffect(() => {
    engine.setCanSave(canSave)
  }, [engine, canSave])

  // Dispose only after the current effect generation has settled. React's
  // StrictMode intentionally mounts, unmounts and remounts effects in
  // development; disposing inside that simulated unmount would permanently
  // disable the engine and leave edits stuck on "Unsaved changes".
  const generation = useRef(0)
  useEffect(() => {
    generation.current += 1
    const mountedGeneration = generation.current

    return () => {
      const timer = setTimeout(() => {
        if (generation.current === mountedGeneration) engine.dispose()
      }, 0)

      // The timer is intentionally left to run; the generation check decides
      // whether this was a real unmount or StrictMode's rehearsal.
      void timer
    }
  }, [engine])

  const snapshot = useSyncExternalStore(
    engine.subscribe,
    engine.getSnapshot,
    engine.getSnapshot,
  )

  return {
    ...snapshot,
    flush: engine.flush,
    retry: engine.retry,
  }
}

export type { AutoSaveEngineOptions }
