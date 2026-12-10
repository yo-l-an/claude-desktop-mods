import type { PlanUsage, UsageSource, UsageWindow, WindowKind } from '../types'

// The app's usage card names its windows in English; the engine by kind.
const WINDOWS: readonly { kind: WindowKind; cardLabel: RegExp; engineKind: string }[] = [
  { kind: 'session', cardLabel: /5-hour/i, engineKind: 'five_hour' },
  { kind: 'week', cardLabel: /weekly.*all models/i, engineKind: 'seven_day' },
]

type Reading = { percentUsed: number; resetsAt?: string }
type CardWindow = Reading & { label: string }
type RateLimit = Reading & { kind: string }

// The desktop app's usage card, as `ccd_session_mgmt get_usage` answers it.
export const windowsFromCard = (text: string): UsageWindow[] => {
  const card = JSON.parse(text).plan
  if (card?.status !== 'ok') return []

  const cards: CardWindow[] = card.windows ?? []

  return WINDOWS.flatMap(({ kind, cardLabel }) => {
    const found = cards.find(window => cardLabel.test(window.label))

    return found ? [{ kind, percentUsed: found.percentUsed, resetsAt: found.resetsAt }] : []
  })
}

// Off the desktop app the card is not there: the engine's last reading stands in.
export const windowsFromRateLimits = (rateLimits: readonly RateLimit[]): UsageWindow[] =>
  WINDOWS.flatMap(({ kind, engineKind }) => {
    const limit = rateLimits.find(window => window.kind === engineKind)

    return limit ? [{ kind, percentUsed: limit.percentUsed, resetsAt: limit.resetsAt }] : []
  })

const isWindow = (value: unknown): value is UsageWindow => {
  const window = value as UsageWindow
  return (
    typeof value === 'object' &&
    value !== null &&
    (window.kind === 'session' || window.kind === 'week') &&
    typeof window.percentUsed === 'number' &&
    (window.resetsAt === undefined || typeof window.resetsAt === 'string')
  )
}

// The latest reading another instance stored, where it has the expected shape.
export const planFrom = (value: unknown): PlanUsage | undefined => {
  const plan = value as PlanUsage
  if (typeof value !== 'object' || value === null || typeof plan.fetchedAt !== 'number' || !Array.isArray(plan.windows)) {
    return undefined
  }
  const source: UsageSource | undefined = plan.source === 'card' || plan.source === 'engine' ? plan.source : undefined

  return { windows: plan.windows.filter(isWindow), fetchedAt: plan.fetchedAt, ...(source && { source }) }
}

// How long the card's reading stands for an instance that has no card: its
// engine reads other limits, so the card's numbers are shown while this fresh.
export const CARD_TRUST_MS = 10 * 60_000

// Which reading to show and share: this instance's, unless it is the engine's
// and another instance stored the card's moments ago.
export const sharedPlan = (mine: PlanUsage, stored: PlanUsage | undefined): PlanUsage =>
  mine.source === 'engine' && stored?.source === 'card' && mine.fetchedAt - stored.fetchedAt < CARD_TRUST_MS ? stored : mine
