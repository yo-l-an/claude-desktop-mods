import type { UsageWindow, WindowHistory } from '../types'

const HOUR_MS = 3_600_000
const WEEK_HOURS = 7 * 24

// Several instances of the app can run side by side on one machine, each signed
// in to its own account, while they share one plugin store. What they share
// (the history and the latest reading) is kept under the account's key, so one
// account's usage never shows in another's band.

// A short, stable digest of a text (FNV-1a), so the store holds no account id.
export const digestOf = (text: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

// The hour of the week a reset falls on. An account's week renews at the same
// hour every week, and that hour is the account's own.
export const weekHourOf = (resetsAt: number): number =>
  ((Math.round(resetsAt / HOUR_MS) % WEEK_HOURS) + WEEK_HOURS) % WEEK_HOURS

const weekResetOf = (windows: readonly UsageWindow[]): number | undefined => {
  const week = windows.find(window => window.kind === 'week' && window.resetsAt !== undefined)
  return week?.resetsAt === undefined ? undefined : Date.parse(week.resetsAt)
}

// The account's key: its id where the engine tells it, else the hour its week
// renews. Undefined where neither is known: nothing is then shared.
export const accountKeyOf = (accountId: string | undefined, windows: readonly UsageWindow[]): string | undefined => {
  if (accountId) return `a${digestOf(accountId)}`

  const weekReset = weekResetOf(windows)
  return weekReset === undefined ? undefined : `w${weekHourOf(weekReset)}`
}

export const storeKeysOf = (account: string) => ({ history: `history:${account}`, latest: `latest:${account}` })

// A history stored before readings were kept per account is taken over by the
// account whose week it matches; another account's is left alone.
export const isOwnHistory = (week: WindowHistory | undefined, windows: readonly UsageWindow[]): boolean => {
  const weekReset = weekResetOf(windows)
  return week !== undefined && weekReset !== undefined && weekHourOf(week.resetsAt) === weekHourOf(weekReset)
}
