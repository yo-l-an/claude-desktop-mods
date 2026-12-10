import type { Projection } from './projection'
import { valueAt } from './projection'
import { levelOf } from './tokens'
import type { Level } from './tokens'

// The terminal draws no SVG: the graph there is one row of blocks across the
// window, the usage so far, then its projection to the reset, dimmed.
const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const
const BLANK = '·'

export type Run = { text: string; level?: Level; isProjected: boolean }

const blockOf = (percent: number): string =>
  BLOCKS[Math.min(BLOCKS.length - 1, Math.max(0, Math.ceil((percent / 100) * BLOCKS.length) - 1))]!

// The projection's usage at `at`, on its straight line to the target, then held at the limit.
const projectedAt = (projection: Projection, at: number): number | undefined => {
  const { outcome, now, end, percent } = projection
  if (outcome.kind === 'reached') return 100
  if (outcome.kind === 'early') return undefined

  const target = outcome.kind === 'hits' ? { at: outcome.at, percent: 100 } : { at: end, percent: outcome.percent }
  if (at >= target.at) return target.percent

  return percent + ((target.percent - percent) * (at - now)) / (target.at - now)
}

// The cells, run together where they share a look, so each run is one Text.
export const sparkRuns = (projection: Projection, cells: number): Run[] => {
  const { start, end, now, path } = projection
  const cellsOf = Array.from({ length: cells }, (_, i) => {
    const at = start + ((i + 0.5) / cells) * (end - start)
    const isProjected = at > now
    const value = isProjected ? projectedAt(projection, at) : valueAt(path, at)

    return value === undefined || value <= 0
      ? { text: BLANK, isProjected }
      : { text: blockOf(value), level: levelOf(value), isProjected }
  })

  return cellsOf.reduce<Run[]>((runs, cell) => {
    const last = runs.at(-1)
    if (last && last.level === cell.level && last.isProjected === cell.isProjected) {
      return [...runs.slice(0, -1), { ...last, text: last.text + cell.text }]
    }

    return [...runs, cell]
  }, [])
}
