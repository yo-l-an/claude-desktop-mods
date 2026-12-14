import type { AgentInfo, SessionContextUsage } from 'claude-code'

import type { ContextPart, ContextReading } from '../types'
import { levelOf } from './tokens'
import type { Level } from './tokens'
import type { Words } from './words'

// What the engine tells of the window, kept as plain values for the band's state.
// The breakdown's figures win, as the app's own context panel shows them: they
// measure against the compaction window, which may be smaller than the model's.
// A model id as a person reads it: `claude-opus-5-5` is Opus 5.5.
export const modelLabelOf = (id: string): string => {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:$|-)/.exec(id)
  if (!match) return id

  const [, family = '', major, minor] = match
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`
}

// An agent's window, from what the engine keeps of each agent: its tokens and
// its model's window, without a breakdown. Undefined before its model is known.
export const agentContextOf = (agent: AgentInfo): ContextReading | undefined => {
  const window = agent.contextWindowSize
  if (window === undefined || window <= 0) return undefined

  const tokens = agent.tokenCount
  return {
    tokens,
    window,
    percent: Math.round((tokens / window) * 100),
    ...(agent.model && { model: modelLabelOf(agent.model) }),
    parts: [
      { id: 'messages', name: 'Messages', tokens, color: '', kind: 'used' },
      { id: 'free', name: 'Free space', tokens: Math.max(0, window - tokens), color: '', kind: 'free' },
    ],
    agent: agent.name ?? agent.description,
  }
}

export const contextFrom = (usage: SessionContextUsage): ContextReading => {
  const { breakdown } = usage
  const parts: ContextPart[] = (breakdown?.categories ?? [])
    .filter(category => category.kind !== 'deferred' && category.tokens > 0)
    .map(category => ({
      ...(category.id && { id: category.id }),
      name: category.name,
      tokens: category.tokens,
      color: category.color,
      kind: category.kind === 'deferred' ? 'used' : category.kind,
    }))
  const tokens = breakdown?.totalTokens ?? usage.tokens
  const percent = breakdown?.percentage ?? usage.percent
  const autoCompactAt = breakdown?.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined
  const model = breakdown?.modelLabel ?? breakdown?.model

  return {
    ...(tokens !== undefined && { tokens }),
    window: breakdown?.rawMaxTokens ?? usage.window,
    ...(percent !== undefined && { percent: Math.round(percent) }),
    ...(autoCompactAt !== undefined && { autoCompactAt }),
    ...(model && { model }),
    parts,
  }
}

// How near the window is to compacting: against the auto-compaction point where
// it is on, the whole window otherwise.
export const contextLevel = (reading: ContextReading): Level =>
  levelOf(((reading.tokens ?? 0) / (reading.autoCompactAt ?? reading.window)) * 100)

// "850", "90k", "1.2M".
export const formatTokens = (tokens: number): string => {
  if (tokens < 1_000) return String(Math.round(tokens))
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`

  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

export const partName = (part: ContextPart, words: Words): string => (part.id && words.parts[part.id]) || part.name

// The parts in the bar's order: what fills the window, then the free space, then the reserve.
const RANK = { used: 0, free: 1, buffer: 2 } as const
export const orderedParts = (parts: readonly ContextPart[]): ContextPart[] =>
  [...parts].sort((a, b) => RANK[a.kind] - RANK[b.kind])

export type Segment = { part: ContextPart; cells: number }

// Each part's share of `cells`, rounded so the shares add up to `cells` exactly.
export const barSegments = (parts: readonly ContextPart[], cells: number): Segment[] => {
  const ordered = orderedParts(parts)
  const total = ordered.reduce((sum, part) => sum + part.tokens, 0)
  if (total <= 0) return []

  const shares = ordered.map(part => (part.tokens / total) * cells)
  const floors = shares.map(Math.floor)
  const leftover = cells - floors.reduce((sum, value) => sum + value, 0)
  const byRemainder = shares.map((share, i) => ({ i, rest: share - floors[i]! })).sort((a, b) => b.rest - a.rest)
  byRemainder.slice(0, leftover).forEach(({ i }) => (floors[i] = floors[i]! + 1))

  return ordered.map((part, i) => ({ part, cells: floors[i]! })).filter(segment => segment.cells > 0)
}

// The heaviest parts in use, the rest summed as one, then the free space and the reserve.
export const legendParts = (parts: readonly ContextPart[], words: Words, shown = 3): ContextPart[] => {
  const used = parts.filter(part => part.kind === 'used').sort((a, b) => b.tokens - a.tokens)
  const rest = used.slice(shown)
  const other: ContextPart[] =
    rest.length > 0
      ? [{ name: words.other, tokens: rest.reduce((sum, part) => sum + part.tokens, 0), color: 'inactive', kind: 'used' }]
      : []

  return [...used.slice(0, shown), ...other, ...orderedParts(parts.filter(part => part.kind !== 'used'))]
}
