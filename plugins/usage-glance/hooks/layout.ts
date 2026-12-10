import type { UsageWindow, WindowKind } from '../types'
import { formatRemaining, formatResetAt } from './format'
import { levelOf } from './tokens'
import type { Level } from './tokens'
import type { Words } from './words'

export type Item = {
  kind: WindowKind
  label: string
  isLabelShown: boolean
  percent: number
  level: Level
  // What the band shows after the percent: the reset, or the countdown alone when room is short.
  detail: string
  // The whole reset, "14:39 (1h26)", for the popover.
  reset: string
}

// Cells besides the text: the ring and its gap, a gap after the label and
// after the percent, three between two limits.
const RING_CELLS = 3
const GAP_CELLS = 1
const BETWEEN_CELLS = 3

type Density = 'full' | 'countdown' | 'bare'
const DENSITIES: readonly Density[] = ['full', 'countdown', 'bare']

const itemsAt = (windows: readonly UsageWindow[], at: number, words: Words, density: Density): Item[] =>
  windows.map(window => {
    const percent = Math.round(window.percentUsed)
    const resetsAt = window.resetsAt === undefined ? undefined : Date.parse(window.resetsAt)
    const remaining = resetsAt === undefined ? words.notStarted : formatRemaining(resetsAt - at, words)
    const reset =
      resetsAt === undefined ? words.notStarted : `${formatResetAt(window.kind, resetsAt, words)} (${remaining})`

    return {
      kind: window.kind,
      label: words[window.kind],
      isLabelShown: density !== 'bare',
      percent,
      level: levelOf(percent),
      detail: density === 'full' ? reset : remaining,
      reset,
    }
  })

// The cells a line takes. `textScale` is how wide a character draws against a
// cell: 1 on the terminal, less on the desktop, whose small proportional text is
// narrower than the cells `bodyColumns` counts.
const widthOf = (items: readonly Item[], textScale: number): number =>
  items.reduce((sum, item, index) => {
    const text = (item.isLabelShown ? item.label.length : 0) + `${item.percent}%`.length + item.detail.length
    const gaps = (item.isLabelShown ? GAP_CELLS : 0) + GAP_CELLS

    return sum + (index > 0 ? BETWEEN_CELLS : 0) + RING_CELLS + gaps + text * textScale
  }, 0)

// The context on the right: its ring and percent, apart from the limits by at least a gap.
const contextCells = (percent: number, textScale: number): number =>
  BETWEEN_CELLS + RING_CELLS + `${percent}%`.length * textScale

export type Layout = { items: Item[]; isContextShown: boolean }
export type LayoutOptions = { contextPercent?: number; textScale?: number }

// The widest density that fits on one line beside the context. The limits matter
// more: the context goes only once even the barest limits would not fit beside it.
export const layout = (
  windows: readonly UsageWindow[],
  at: number,
  words: Words,
  columns: number,
  { contextPercent, textScale = 1 }: LayoutOptions = {},
): Layout => {
  const densities = DENSITIES.map(density => itemsAt(windows, at, words, density))
  const besideContext =
    contextPercent === undefined
      ? undefined
      : densities.find(items => widthOf(items, textScale) + contextCells(contextPercent, textScale) <= columns)
  if (besideContext) return { items: besideContext, isContextShown: true }

  const alone = densities.find(items => widthOf(items, textScale) <= columns) ?? itemsAt(windows, at, words, 'bare')

  return { items: alone, isContextShown: false }
}
