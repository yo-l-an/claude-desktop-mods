export type WindowKind = 'session' | 'week'
// What the terminal can open details of: a limit, or the context.
export type OpenedDetails = WindowKind | 'context'

export type UsageWindow = {
  kind: WindowKind
  percentUsed: number
  // ISO time; absent while the window has not started (a session at 0%).
  resetsAt?: string
}

// The desktop app's usage card, or the engine's rate limits when there is no card:
// they count different limits, so one window's readings come from one of them.
export type UsageSource = 'card' | 'engine'

export type PlanUsage = { windows: UsageWindow[]; fetchedAt: number; source?: UsageSource }

// The readings of one window, sorted by time. `startsAt` and `endsAt` are set
// where a full reset cut the window short: it starts or ends there, not a whole
// window before its reset or at it.
export type Sample = { at: number; percent: number }
export type WindowReadings = { resetsAt: number; samples: Sample[]; startsAt?: number; endsAt?: number }
// The current window's readings, and the last window's until the next one starts.
export type WindowHistory = WindowReadings & { source: UsageSource; previous?: WindowReadings }
export type History = Partial<Record<WindowKind, WindowHistory>>

// The session's context window, as the status line and /context read it.
export type ContextPartKind = 'used' | 'free' | 'buffer'
// One part of the window: a category of what fills it, the free space or the
// compaction reserve; `color` is the theme key /context draws it in.
export type ContextPart = { id?: string; name: string; tokens: number; color: string; kind: ContextPartKind }
export type ContextReading = {
  // Tokens in use; absent before the first response.
  tokens?: number
  // The window measured against (the compaction window where it is smaller than
  // the model's), and the share of it in use.
  window: number
  percent?: number
  // Where auto-compaction runs, in tokens; absent when it is off.
  autoCompactAt?: number
  model?: string
  // The parts, which add up to `window`.
  parts: ContextPart[]
  // The agent whose window it is, by name; absent for the main conversation.
  agent?: string
}

// The window of the agent whose transcript is in view.
export type AgentContext = { agentId: string; reading: ContextReading }

declare module 'claude-code' {
  interface PluginState {
    'usage-glance': {
      plan: PlanUsage | null
      now: number
      isSpinning: boolean
      history: History
      context: ContextReading | null
      // The limit whose details the terminal shows above the band, opened by a click.
      opened: OpenedDetails | null
      agentContext: AgentContext | null
    }
  }
}
