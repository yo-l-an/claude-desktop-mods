import type { History, Sample, UsageSource, UsageWindow, WindowHistory, WindowKind, WindowReadings } from '../types'

const HOUR_MS = 3_600_000
export const WINDOW_MS: Record<WindowKind, number> = { session: 5 * HOUR_MS, week: 7 * 24 * HOUR_MS }

// About this many samples per window: a reading closer than that to the one two
// before it takes the place of the one between.
const SAMPLES_PER_WINDOW = 200
// How far one window's reset time can drift between readings. A new window's
// reset is later than the last one's by more than that.
export const SAME_RESET_MS = 15 * 60_000
// Usage never falls within a window: a fall of more than this is a full reset.
const FALL_POINTS = 5

const isSample = (value: unknown): value is Sample =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Sample).at === 'number' &&
  typeof (value as Sample).percent === 'number'

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const readingsFrom = (value: unknown): WindowReadings | undefined => {
  if (typeof value !== 'object' || value === null) return undefined

  const { resetsAt, samples, startsAt, endsAt } = value as WindowReadings
  if (!isTime(resetsAt) || !Array.isArray(samples)) return undefined

  return {
    resetsAt,
    samples: samples.filter(isSample).sort((a, b) => a.at - b.at),
    ...(isTime(startsAt) && { startsAt }),
    ...(isTime(endsAt) && { endsAt }),
  }
}

const isSource = (value: unknown): value is UsageSource => value === 'card' || value === 'engine'

// A window without its source is from before readings kept to one source: dropped.
const windowHistoryFrom = (value: unknown): WindowHistory | undefined => {
  const current = readingsFrom(value)
  const { source } = (value ?? {}) as Partial<WindowHistory>
  if (current === undefined || !isSource(source)) return undefined

  const previous = readingsFrom((value as WindowHistory).previous)

  return { ...current, source, ...(previous && { previous }) }
}

// What the store holds, kept only where it has the expected shape.
export const historyFrom = (value: unknown): History => {
  if (typeof value !== 'object' || value === null) return {}

  const stored = value as Record<string, unknown>
  const session = windowHistoryFrom(stored.session)
  const week = windowHistoryFrom(stored.week)

  return { ...(session && { session }), ...(week && { week }) }
}

// Where the window began: a whole window before its reset, or where a full reset began it.
export const startOf = (kind: WindowKind, readings: WindowReadings): number =>
  Math.max(readings.resetsAt - WINDOW_MS[kind], readings.startsAt ?? -Infinity)

// The sample put in its place by time, as several instances add theirs in any
// order. One within a window's 200th of the sample two before it takes the place
// of the one between, so readings keep that far apart and the latest is kept.
const withInserted = (samples: readonly Sample[], sample: Sample, kind: WindowKind): Sample[] => {
  const gap = WINDOW_MS[kind] / SAMPLES_PER_WINDOW
  const sorted = [...samples.filter(kept => kept.at !== sample.at), sample].sort((a, b) => a.at - b.at)

  return sorted.reduce<Sample[]>((kept, next) => {
    const spaced = kept.length >= 2 && next.at - kept[kept.length - 2]!.at < gap ? kept.slice(0, -1) : kept
    return [...spaced, next]
  }, [])
}

// A new window, keeping the one that ended as the previous, cut where it ended.
const renewed = (history: WindowHistory, resetsAt: number, sample: Sample, endedAt: number, startsAt?: number): WindowHistory => {
  const ended: WindowReadings | undefined =
    history.samples.length > 0
      ? {
          resetsAt: history.resetsAt,
          samples: history.samples,
          ...(history.startsAt !== undefined && { startsAt: history.startsAt }),
          ...(endedAt < history.resetsAt && { endsAt: endedAt }),
        }
      : history.previous

  return {
    resetsAt,
    source: history.source,
    samples: [sample],
    ...(startsAt !== undefined && { startsAt }),
    ...(ended && { previous: ended }),
  }
}

const withSample = (
  history: WindowHistory | undefined,
  kind: WindowKind,
  resetsAt: number,
  sample: Sample,
  source: UsageSource,
): WindowHistory => {
  // The card wins over the engine: its readings start the history over.
  if (history === undefined || history.source !== source) return { resetsAt, source, samples: [sample] }

  const before = history.samples.filter(kept => kept.at < sample.at).at(-1)
  // A full reset: usage fell, so a new window began between the two readings.
  if (before !== undefined && sample.percent < before.percent - FALL_POINTS) {
    return renewed(history, resetsAt, sample, Math.min(sample.at, history.resetsAt), Math.max(resetsAt - WINDOW_MS[kind], before.at))
  }
  // The window ended and a later one began.
  if (resetsAt > history.resetsAt + SAME_RESET_MS) return renewed(history, resetsAt, sample, history.resetsAt)
  // Read after the window ended, yet still of it: a stale reading, of no window now.
  if (sample.at > history.resetsAt + SAME_RESET_MS) return history

  return { ...history, resetsAt, samples: withInserted(history.samples, sample, kind) }
}

// Adds a reading of each started window. The engine's readings are left out of a
// history the card keeps: they count other limits, and would pass for a new window.
export const record = (history: History, windows: readonly UsageWindow[], at: number, source: UsageSource): History =>
  windows.reduce<History>((next, window) => {
    const current = next[window.kind]
    if (window.resetsAt === undefined || (source === 'engine' && current?.source === 'card')) return next

    const sample = { at, percent: window.percentUsed }

    return { ...next, [window.kind]: withSample(current, window.kind, Date.parse(window.resetsAt), sample, source) }
  }, history)
