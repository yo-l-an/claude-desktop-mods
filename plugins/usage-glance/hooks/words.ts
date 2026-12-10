// Every word the band draws. The engine does not tell a mod the app's
// language, so it is the `language` option: `system` follows the system locale.
export type Words = {
  session: string
  week: string
  notStarted: string
  refreshing: string
  now: string
  days: string
  minutes: string
  weekdays: readonly string[]
  // The popover's line labels, colon included.
  usage: string
  reset: string
  // The popover's projection, from the usage so far.
  early: string
  reached: (resetAt: string) => string
  hits: (at: string, beforeReset: string) => string
  lasts: (percent: number) => string
  graphAlt: string
  // The line under the graph while its ghost, the last window, is hovered.
  previous: Record<'session' | 'week', string>
  // The context window, on the right of the band.
  context: string
  compactsAt: (at: string, left: string) => string
  compactOff: string
  other: string
  // The /context categories by their id; one the band does not know keeps the engine's name.
  parts: Record<string, string>
}

const EN: Words = {
  session: 'Session',
  week: 'Week',
  notStarted: 'not started',
  refreshing: 'Refreshing usage',
  now: 'now',
  days: 'd',
  minutes: 'm',
  weekdays: ['Sun.', 'Mon.', 'Tue.', 'Wed.', 'Thu.', 'Fri.', 'Sat.'],
  usage: 'Usage:',
  reset: 'Reset:',
  early: 'Too early to project.',
  reached: resetAt => `Limit reached until ${resetAt}.`,
  hits: (at, beforeReset) => `Limit hit around ${at}, ${beforeReset} before reset.`,
  lasts: percent => `About ${percent}% used by reset.`,
  graphAlt: 'Usage so far and its projection to the reset',
  previous: { session: 'Previous session', week: 'Previous week' },
  context: 'Context',
  compactsAt: (at, left) => `Autocompact at ${at} · ${left} left`,
  compactOff: 'Autocompact off',
  other: 'Other',
  parts: {
    system_prompt: 'System prompt',
    system_tools: 'System tools',
    mcp_tools: 'MCP tools',
    mcp_instructions: 'MCP instructions',
    custom_agents: 'Agents',
    memory_files: 'Memory',
    skills: 'Skills',
    messages: 'Messages',
    autocompact_buffer: 'Compact reserve',
    compact_buffer: 'Compact reserve',
    free_space: 'Free',
  },
}

const FR: Words = {
  session: 'Session',
  week: 'Semaine',
  notStarted: 'non démarrée',
  refreshing: "Actualisation de l'utilisation",
  now: 'maintenant',
  days: 'j',
  minutes: 'min',
  weekdays: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
  usage: 'Utilisation :',
  reset: 'Réinitialisation :',
  early: 'Trop tôt pour une projection.',
  reached: resetAt => `Limite atteinte jusqu'à ${resetAt}.`,
  hits: (at, beforeReset) => `Limite atteinte vers ${at}, ${beforeReset} avant la réinitialisation.`,
  lasts: percent => `Environ ${percent} % utilisés à la réinitialisation.`,
  graphAlt: "L'utilisation jusqu'ici et sa projection jusqu'à la réinitialisation",
  previous: { session: 'Session précédente', week: 'Semaine précédente' },
  context: 'Contexte',
  compactsAt: (at, left) => `Compactage auto à ${at} · encore ${left}`,
  compactOff: 'Compactage auto désactivé',
  other: 'Autres',
  parts: {
    system_prompt: 'Prompt système',
    system_tools: 'Outils système',
    mcp_tools: 'Outils MCP',
    mcp_instructions: 'Instructions MCP',
    custom_agents: 'Agents',
    memory_files: 'Mémoire',
    skills: 'Skills',
    messages: 'Messages',
    autocompact_buffer: 'Réserve de compactage',
    compact_buffer: 'Réserve de compactage',
    free_space: 'Libre',
  },
}

const systemLocale = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return 'en'
  }
}

export const wordsFor = (language: unknown): Words => {
  const locale = language === 'en' || language === 'fr' ? language : systemLocale()

  return locale.toLowerCase().startsWith('fr') ? FR : EN
}
