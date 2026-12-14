import type { ContextPart, ContextReading } from '../types'
import { clipped, labelledIn, padded, wrapped } from './card'
import type { Line } from './card'
import { barSegments, formatTokens, legendParts, partName } from './context'
import { formatOutcome } from './format'
import type { Item } from './layout'
import type { Projection } from './projection'
import { sparkRuns } from './spark'
import { OTHER_PART_COLOR, PART_COLORS, THEME_KEYS, TRACK } from './tokens'
import type { Words } from './words'

// The desktop's context popover width, in cells.
export const CONTEXT_CELLS = 28
// Every terminal card's width inside its edges: one width for all, wide enough
// that a prediction takes a line or two, and narrower where the terminal is.
const TERMINAL_CARD_CELLS = 42
const TERMINAL_CARD_MIN_CELLS = 16
// The border and a cell of padding each side.
export const CARD_EDGE_CELLS = 4

// The width the terminal's cards are laid out in, for a band of `columns` cells.
export const terminalCardCells = (columns: number): number =>
  Math.max(TERMINAL_CARD_MIN_CELLS, Math.min(TERMINAL_CARD_CELLS, columns - CARD_EDGE_CELLS))

// The usage popover as the terminal draws it: the graph a row of blocks.
// Every line fits `cells`.
export const usageLines = (item: Item, projection: Projection | undefined, words: Words, cells: number): Line[] => {
  const details = [...labelledIn(words.usage, `${item.percent}%`, cells), ...labelledIn(words.reset, item.reset, cells)]
  const graph: Line[] = projection
    ? [
        sparkRuns(projection, cells).map(run => ({
          text: run.text,
          ...(run.level && { color: THEME_KEYS[run.level] }),
          isDim: run.isProjected || run.level === undefined,
        })),
        ...wrapped(formatOutcome(item.kind, projection, words), cells).map(text => [{ text, isDim: true }]),
      ]
    : []

  return [[{ text: clipped(item.label, cells) }], ...details, ...graph]
}

// One part of the window as the popover shows it: the terminal's theme key, the desktop's hue.
export type ContextRow = { key: string; name: string; tokens: number; themeColor: string; color: string; kind: ContextPart['kind'] }

// The context popover read top down: how much is used, a bar of its parts, where
// it compacts, then the heaviest parts.
export type ContextView = {
  title: string
  model?: string
  used: string
  of: string
  // Where it compacts; absent for an agent, whose compaction the engine does not tell.
  compact?: string
  bar: ContextRow[]
  rows: ContextRow[]
}

const rowOf = (part: ContextPart, words: Words, index: number): ContextRow => ({
  key: part.id ?? `part-${index}`,
  name: partName(part, words),
  tokens: part.tokens,
  themeColor: part.color,
  color: part.kind === 'used' ? ((part.id && PART_COLORS[part.id]) || OTHER_PART_COLOR) : TRACK.color,
  kind: part.kind,
})

export const contextView = ({ tokens, window, percent, autoCompactAt, model, parts, agent }: ContextReading, words: Words): ContextView => {
  const bar = legendParts(parts, words).map((part, index) => rowOf(part, words, index))

  return {
    title: agent ?? words.context,
    ...(model && { model }),
    used: formatTokens(tokens ?? 0),
    of: [`/ ${formatTokens(window)}`, percent !== undefined ? `${percent}%` : undefined].filter(Boolean).join(' · '),
    ...(agent === undefined && {
      compact:
        autoCompactAt === undefined
          ? words.compactOff
          : words.compactsAt(formatTokens(autoCompactAt), formatTokens(Math.max(0, autoCompactAt - (tokens ?? 0)))),
    }),
    bar,
    // An agent's window has one part: the bar says it all.
    rows: agent === undefined ? bar.filter(row => row.kind === 'used') : [],
  }
}

const BAR_GLYPHS = { used: '━', free: '─', buffer: '╌' } as const

// The same popover in text cells, for the terminal: names left, counts right,
// every line fitting `cells`; the model goes under the title where both do not.
export const contextLines = (view: ContextView, cells: number): Line[] => {
  const model = view.model && clipped(view.model, cells)
  const title: Line[] = !model
    ? [[{ text: clipped(view.title, cells) }]]
    : view.title.length + 1 + model.length <= cells
      ? [padded([{ text: view.title }], cells - model.length).concat({ text: model, isDim: true })]
      : [[{ text: clipped(view.title, cells) }], [{ text: model, isDim: true }]]
  const used: Line[] =
    view.used.length + 1 + view.of.length <= cells
      ? [[{ text: view.used }, { text: ` ${view.of}`, isDim: true }]]
      : [[{ text: view.used }], ...wrapped(view.of, cells).map((text): Line => [{ text, isDim: true }])]
  const bar: Line = barSegments(
    view.bar.map(row => ({ name: row.name, tokens: row.tokens, color: row.themeColor, kind: row.kind })),
    cells,
  ).map(({ part, cells: width }) => ({ text: BAR_GLYPHS[part.kind].repeat(width), color: part.color, isDim: part.kind !== 'used' }))
  const compact = view.compact === undefined ? [] : wrapped(view.compact, cells).map((text): Line => [{ text, isDim: true }])
  const rows = view.rows.map((row): Line => {
    const count = formatTokens(row.tokens)
    const name = clipped(row.name, cells - count.length - 3)
    return padded([{ text: '■ ', color: row.themeColor }, { text: name, isDim: true }], cells - count.length).concat({ text: count })
  })

  return [...title, ...used, ...(view.bar.length > 0 ? [bar] : []), ...compact, ...rows]
}
