import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, McpToolResult, Register, RenderChildren, Timer } from 'claude-code'

import type { ContextReading, History, OpenedDetails, PlanUsage, UsageSource, UsageWindow } from '../types'
import { accountKeyOf, isOwnHistory, storeKeysOf } from './account'
import { BAR_HEIGHT, BAR_WIDTH, contextBarSvg } from './bar'
import { padded } from './card'
import type { Line } from './card'
import { agentContextOf, contextFrom, contextLevel, formatTokens } from './context'
import { formatOutcome } from './format'
import { GRAPH_HEIGHT, GRAPH_WIDTH, graphSvg } from './graph'
import { historyFrom, record } from './history'
import { layout } from './layout'
import { CARD_EDGE_CELLS, CONTEXT_CELLS, contextLines, contextView, terminalCardCells, usageLines } from './popovers'
import type { ContextView } from './popovers'
import { project } from './projection'
import { RING_SIZE, SPINNER_SIZE, ringGlyph, ringSvg, spinnerSvg } from './ring'
import { THEME_KEYS } from './tokens'
import type { Level } from './tokens'
import { planFrom, sharedPlan, windowsFromCard, windowsFromRateLimits } from './usage'
import { wordsFor } from './words'

const plan = atom({ plugin: 'usage-glance', key: 'plan' } as const, null)
const now = atom({ plugin: 'usage-glance', key: 'now' } as const, 0)
const isSpinning = atom({ plugin: 'usage-glance', key: 'isSpinning' } as const, false)
const history = atom({ plugin: 'usage-glance', key: 'history' } as const, {})
const context = atom({ plugin: 'usage-glance', key: 'context' } as const, null)
const opened = atom({ plugin: 'usage-glance', key: 'opened' } as const, null)
const agentContext = atom({ plugin: 'usage-glance', key: 'agentContext' } as const, null)
// The readings outlive the session, so every session's popover draws the same
// curve, and every instance on the machine signed in to the same account adds to
// them: one history, and the latest reading any of them took, per account.
// The keys before readings were kept per account, taken over once.
const LEGACY_HISTORY_KEY = 'history'
const LEGACY_LATEST_KEY = 'latest'
// Tries at a versioned write before giving way to the other instances' writes.
const WRITE_TRIES = 5
// The popover is at least this wide, in cells, to hold the graph.
const POPOVER_MIN_CELLS = 18

const TICK_MS = 60_000
const REFRESH_EVERY_TICKS = 5
// How fresh a reading must be to skip a read: after a turn, and on a click or a session shown again.
const AFTER_TURN_MS = 30_000
const ON_DEMAND_MS = 1_500
// The spinner stays this long after a read, so a fast read is seen and a read
// starting meanwhile keeps the same spinner turning rather than a new one.
const SPINNER_LINGER_MS = 600

const SESSIONS_SERVER = 'ccd_session_mgmt'

// Cells between two limits, and the spinner's own width, to set it after the last limit.
const BETWEEN_CELLS = 3
const SPINNER_CELLS = { desktop: 2, terminal: 1 } as const
// How wide the desktop's small text draws against the cells the band is measured in.
const DESKTOP_TEXT_SCALE = 0.8

// While an agent's transcript is in view, its window is read this often: the
// engine samples an agent's tokens about every five seconds.
const AGENT_EVERY_MS = 2_000
// A drawing reuses the agent list this long, so redraws cost no new read.
const AGENTS_FRESH_MS = 1_000

let ticks = 0
let isStarted = false
let isReading = false
let hideSpinner: Timer | undefined
// The account this instance last read the limits of, and its id as the engine
// tells it: null where it does not, undefined before it is asked.
let accountKey: string | undefined
// The agent in view, the timer reading its window, and the agent list last read.
let viewedAgentId: string | undefined
let agentWatch: Timer | undefined
let agents: { at: number; list: AgentInfo[] } | undefined
let accountId: string | null | undefined

const textOf = (result: McpToolResult): string =>
  result.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')

async function readWindows($: EngineInterface): Promise<{ windows: UsageWindow[]; source: UsageSource }> {
  try {
    const result = await $.mcp.call(SESSIONS_SERVER, 'get_usage', {})
    if (result.isError) throw new Error(textOf(result))

    const windows = windowsFromCard(textOf(result))
    if (windows.length > 0) return { windows, source: 'card' }
  } catch {
    // The card is the desktop app's; the engine's reading follows.
  }

  const { rateLimits } = await $.session.usage()

  return { windows: windowsFromRateLimits(rateLimits), source: 'engine' }
}

// The signed-in account's id, asked once: a mod may be refused it.
async function readAccountId($: EngineInterface): Promise<string | undefined> {
  if (accountId === undefined) {
    try {
      const identity = await $.session.identity()
      accountId = identity.accountId ?? null
    } catch {
      accountId = null
    }
  }
  return accountId ?? undefined
}

// Adds this reading to the history every instance of the account keeps: a
// versioned write, tried again on top of another instance's write that came first.
async function saveHistory($: EngineInterface, key: string, windows: UsageWindow[], at: number, source: UsageSource): Promise<History> {
  for (let tries = 0; tries < WRITE_TRIES; tries += 1) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const legacy = version === 0 ? historyFrom(await $.store.get(LEGACY_HISTORY_KEY)) : {}
    const base = value === undefined && isOwnHistory(legacy.week, windows) ? legacy : historyFrom(value)
    const recorded = record(base, windows, at, source)
    const { isSet } = await $.store.set(key, recorded, { ifVersion: version })
    if (isSet) {
      if (base === legacy) await Promise.all([$.store.delete(LEGACY_HISTORY_KEY), $.store.delete(LEGACY_LATEST_KEY)])
      return recorded
    }
  }

  return historyFrom(await $.store.get(key))
}

// Shows a reading another instance of the account took, with the history as the store holds it now.
async function show($: EngineInterface, reading: PlanUsage, at: number, historyKey: string): Promise<void> {
  const stored = historyFrom(await $.store.get(historyKey))
  await update($, history, () => stored)
  await update($, plan, () => reading)
  await update($, now, () => at)
}

// Reads the limits unless the latest reading, this instance's or another's of
// the same account, is younger than `maxAgeMs`, or a read is under way. Only a
// read the person asked for, by clicking the band, shows the spinner.
async function refresh($: EngineInterface, maxAgeMs: number, isAsked = false): Promise<void> {
  if (isReading) return

  const at = await $.clock.now()
  const known = accountKey === undefined ? undefined : storeKeysOf(accountKey)
  const stored = known && planFrom(await $.store.get(known.latest))
  const last = await read($, plan)
  const newest = [last, stored].reduce<PlanUsage | undefined>(
    (best, reading) => (reading && (!best || reading.fetchedAt > best.fetchedAt) ? reading : best),
    undefined,
  )
  if (newest && at - newest.fetchedAt < maxAgeMs) {
    if (known && newest !== last) await show($, newest, at, known.history)
    return
  }

  isReading = true
  if (isAsked) {
    hideSpinner?.cancel()
    await update($, isSpinning, () => true)
  }
  try {
    const { windows, source } = await readWindows($)
    accountKey = accountKeyOf(await readAccountId($), windows)
    const keys = accountKey === undefined ? undefined : storeKeysOf(accountKey)
    // Another account's reading is never shown: the key is checked again on the reading's own windows.
    const shared = keys === undefined ? undefined : keys.latest === known?.latest ? stored : planFrom(await $.store.get(keys.latest))
    const reading = sharedPlan({ windows, fetchedAt: at, source }, shared)
    // With no account known, the history stays this session's own.
    const recorded = keys ? await saveHistory($, keys.history, windows, at, source) : record(await read($, history), windows, at, source)

    if (keys && reading.source === source) await $.store.set(keys.latest, reading)
    await update($, history, () => recorded)
    await update($, plan, () => reading)
    await update($, now, () => at)
  } catch (error) {
    $.ui.log(`usage-glance: could not read the plan's usage (${String(error)})`)
  } finally {
    isReading = false
    if (isAsked) hideSpinner = $.clock.after(SPINNER_LINGER_MS, () => void update($, isSpinning, () => false))
  }
}

// The session's context window, broken down as /context does, estimated locally.
async function readContext($: EngineInterface): Promise<void> {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    await update($, context, () => contextFrom(usage.context))
  } catch (error) {
    $.ui.log(`usage-glance: could not read the context window (${String(error)})`)
  }
}

async function listAgents($: EngineInterface, maxAgeMs: number): Promise<AgentInfo[]> {
  const at = await $.clock.now()
  if (agents && at - agents.at < maxAgeMs) return agents.list

  agents = { at, list: await $.agent.list() }
  return agents.list
}

const isSameReading = (a: ContextReading | undefined, b: ContextReading | undefined): boolean =>
  a?.tokens === b?.tokens && a?.window === b?.window && a?.model === b?.model && a?.agent === b?.agent

// The window of the agent in view, written only when it moved, so the band redraws only then.
async function readAgentContext($: EngineInterface): Promise<void> {
  const agentId = viewedAgentId
  if (agentId === undefined) return

  try {
    const agent = (await listAgents($, 0)).find(candidate => candidate.id === agentId)
    const reading = agent && agentContextOf(agent)
    const held = await read($, agentContext)
    if (reading === undefined || (held?.agentId === agentId && isSameReading(held.reading, reading))) return

    await update($, agentContext, () => ({ agentId, reading }))
  } catch (error) {
    $.ui.log(`usage-glance: could not read the agent's context window (${String(error)})`)
  }
}

// Reads the window of the agent in view, and keeps reading it while it stays in
// view; once the main conversation is back, the timer stops.
async function watchAgent($: EngineInterface): Promise<void> {
  if (viewedAgentId === undefined) {
    agentWatch?.cancel()
    agentWatch = undefined
    return
  }
  agentWatch ??= $.clock.every(AGENT_EVERY_MS, () => readAgentContext($))
  await readAgentContext($)
}

// The first read and the timer, once per load of this module. `session.start`
// runs it; a `/reload-plugins` reloads the module without that event, so the
// band's first draw schedules it then (a draw itself may not write state).
async function start($: EngineInterface): Promise<void> {
  if (isStarted) return

  isStarted = true
  $.clock.every(TICK_MS, () => tick($))
  await Promise.all([refresh($, AFTER_TURN_MS), readContext($)])
}

async function tick($: EngineInterface): Promise<void> {
  ticks += 1
  // Every few minutes, unless another instance read the limits since.
  if (ticks % REFRESH_EVERY_TICKS === 0) return refresh($, (REFRESH_EVERY_TICKS - 0.5) * TICK_MS)

  const at = await $.clock.now()
  await update($, now, () => at)
}

// The window of the agent whose transcript is in view, else the main
// conversation's. A switch is drawn at once from the agent list (reused for a
// second across redraws), and a timer keeps the agent's window current.
async function contextInView($: EngineInterface, agentId: string | undefined): Promise<ContextReading | null> {
  if (agentId !== viewedAgentId) {
    viewedAgentId = agentId
    $.clock.after(0, () => void watchAgent($))
  }
  const main = await read($, context)
  if (agentId === undefined) return main

  const held = await read($, agentContext)
  if (held?.agentId === agentId) return held.reading

  try {
    const agent = (await listAgents($, AGENTS_FRESH_MS)).find(candidate => candidate.id === agentId)
    return (agent && agentContextOf(agent)) ?? main
  } catch {
    return main
  }
}

export const register: Register = (on, options) => {
  const words = wordsFor(options.language)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await start($)

    return started
  })

  // After each turn, and when a window moves a whole point.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    await Promise.all([refresh($, AFTER_TURN_MS), readContext($)])

    return measured
  })

  // A surface joining the session, as when it is shown again.
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    await Promise.all([refresh($, ON_DEMAND_MS), readContext($)])

    return attached
  })

  // A click on the band takes its focus ring. A failed read never holds the focus back.
  on('ui.focus', { component: 'AbovePrompt' }, async ($, e, next) => {
    const focused = await next(e)
    await Promise.all([refresh($, ON_DEMAND_MS, true), readContext($)])

    return focused
  }).catch(($, e, next) => next(e))

  // Sending a prompt puts away the details the terminal opened.
  on('prompt.submit', async ($, e, next) => {
    if ((await read($, opened)) !== null) await update($, opened, () => null)
    return next(e)
  }).catch(($, e, next) => next(e))

  // A compaction empties the window.
  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)
    await readContext($)

    return compacted
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isStarted) $.clock.after(0, () => void start($))
    const current = await read($, plan)
    if (e.props.hasSurvey || current === null || current.windows.length === 0) return next(e)

    const isTerminal = e.surface === 'terminal'
    const cardCells = terminalCardCells(e.props.bodyColumns)

    const at = Math.max(await read($, now), current.fetchedAt)
    const spinning = await read($, isSpinning)
    const openedDetails = isTerminal ? await read($, opened) : null
    const readings = await read($, history)
    const window = await contextInView($, e.props.view.agentId)
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    const { items, isContextShown } = layout(current.windows, at, words, e.props.bodyColumns, {
      ...(window?.percent !== undefined && { contextPercent: window.percent }),
      textScale: isTerminal ? 1 : DESKTOP_TEXT_SCALE,
    })
    // The terminal's table carries an Svg too, drawn as a raster: a glyph reads better there.
    const Svg = !isTerminal && 'Svg' in elements ? elements.Svg : undefined

    const ring = (percent: number, level: Level, alt: string) =>
      Svg ? (
        <Svg source={ringSvg(percent, level)} alt={alt} width={RING_SIZE} height={RING_SIZE} />
      ) : (
        <Text color={THEME_KEYS[level]}>{ringGlyph(percent)}</Text>
      )

    const lineOf = (line: Line, key: string, width?: number) => (
      <Text key={key} size="footnote">
        {(width === undefined ? line : padded(line, width)).map((span, i) => (
          <Text key={String(i)} {...(span.color && { color: span.color })} {...(span.isDim && { dimColor: true })}>
            {span.text}
          </Text>
        ))}
      </Text>
    )

    // On the terminal, the details of the limit clicked, bordered, in the band
    // above its line: the terminal neither reports a hover nor paints a card past
    // the band. The desktop shows it while the limit is hovered, placed its own way.
    // The lines are laid out for `cells`, the width the terminal has for a card.
    const card = (lines: Line[], side: 'left' | 'right', cells: number) => {
      return isTerminal ? (
        <Box
          key="details"
          alignSelf={side === 'left' ? 'flex-start' : 'flex-end'}
          width={cells + CARD_EDGE_CELLS}
          flexDirection="column"
          borderStyle="round"
          borderDimColor
          paddingX={1}
        >
          {lines.map((line, i) => lineOf(line, String(i), cells))}
        </Box>
      ) : (
        <Box position="absolute" top={0} {...{ [side]: 0 }} width={cells} flexDirection="column" display="none" hover={{ display: 'flex' }}>
          {lines.map((line, i) => lineOf(line, String(i)))}
        </Box>
      )
    }

    const usagePopover = (item: (typeof items)[number]) => {
      const usage = current.windows.find(candidate => candidate.kind === item.kind)
      // From the reading's own time: that is where its usage stands.
      const projection = usage && project(usage, readings[item.kind], current.fetchedAt)
      if (isTerminal) return card(usageLines(item, projection, words, cardCells), 'left', cardCells)
      if (!Svg) return null

      const lines = [
        { key: 'usage', label: words.usage, value: `${item.percent}%` },
        { key: 'reset', label: words.reset, value: item.reset },
      ]
      return (
        <Box
          position="absolute"
          top={0}
          left={0}
          width={Math.max(POPOVER_MIN_CELLS, ...lines.map(line => line.label.length + line.value.length + 2))}
          flexDirection="column"
          display="none"
          hover={{ display: 'flex' }}
        >
          <Text size="caption">{item.label}</Text>
          {lines.map(line => (
            <Box key={line.key} flexDirection="row" columnGap={1}>
              <Text size="footnote" dimColor>
                {line.label}
              </Text>
              <Text size="footnote" tabular>
                {line.value}
              </Text>
            </Box>
          ))}
          {projection && (
            <Box flexDirection="column" marginTop={1}>
              {(
                // Interactive when there is a ghost: the drawing's own hover lights it.
                <Svg
                  source={graphSvg(projection, words.previous[item.kind])}
                  alt={words.graphAlt}
                  width={GRAPH_WIDTH}
                  height={GRAPH_HEIGHT}
                  {...(projection.previous && { isInteractive: true })}
                />
              )}
              <Text size="footnote" dimColor>
                {formatOutcome(item.kind, projection, words)}
              </Text>
            </Box>
          )}
        </Box>
      )
    }

    // Read top down: how much is used, a bar of its parts and where it compacts, then the heaviest parts.
    const contextPopover = (view: ContextView) => {
      if (isTerminal || !Svg) return card(contextLines(view, cardCells), 'right', isTerminal ? cardCells : CONTEXT_CELLS)

      return (
        <Box position="absolute" top={0} right={0} width={CONTEXT_CELLS} flexDirection="column" display="none" hover={{ display: 'flex' }}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text size="caption">{view.title}</Text>
            {view.model && (
              <Text size="footnote" dimColor>
                {view.model}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" columnGap={1}>
            <Text size="footnote" tabular>
              {view.used}
            </Text>
            <Text size="footnote" dimColor tabular>
              {view.of}
            </Text>
          </Box>
          {view.bar.length > 0 && (
            <Box marginTop={1}>
              <Svg source={contextBarSvg(view.bar)} alt={view.title} width={BAR_WIDTH} height={BAR_HEIGHT} />
            </Box>
          )}
          {view.compact && (
            <Text size="footnote" dimColor>
              {view.compact}
            </Text>
          )}
          {view.rows.length > 0 && (
            <Box flexDirection="column" marginTop={1}>
              {view.rows.map(row => (
                <Box key={row.key} flexDirection="row" justifyContent="space-between" columnGap={2}>
                  <Box flexDirection="row" columnGap={1}>
                    <Text size="footnote" color={row.color}>
                      ●
                    </Text>
                    <Text size="footnote" dimColor>
                      {row.name}
                    </Text>
                  </Box>
                  <Text size="footnote" tabular>
                    {formatTokens(row.tokens)}
                  </Text>
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )
    }

    const isContextOn = isContextShown && window?.percent !== undefined
    // On the terminal a click opens a limit's details and a second one puts them away.
    const toggle = (kind: OpenedDetails) => () => void update($, opened, was => (was === kind ? null : kind))
    // Clickable on the terminal; on the desktop, a hover scope that shows its card.
    const target = (kind: OpenedDetails, children: RenderChildren[], popover: RenderChildren) =>
      isTerminal ? (
        <Button key={kind} plain label={kind === 'context' ? words.context : (items.find(item => item.kind === kind)?.label ?? kind)} onPress={toggle(kind)}>
          {children}
        </Button>
      ) : (
        <Box key={kind} flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={1} flexShrink={0}>
          {children}
          {popover}
        </Box>
      )
    const gap = (key: string) => (isTerminal ? <Text key={key}> </Text> : null)

    const shownItem = items.find(item => item.kind === openedDetails)
    const details = shownItem
      ? usagePopover(shownItem)
      : openedDetails === 'context' && isContextOn && window
        ? contextPopover(contextView(window, words))
        : null

    const line = (
      <Box key="line" width="100%" flexDirection="row" flexWrap="nowrap" alignItems="center" justifyContent="space-between" overflow="hidden">
        <Box flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={BETWEEN_CELLS} flexShrink={1}>
          {items.map(item =>
            // Hovering anywhere on the limit, or clicking it on the terminal, opens its details.
            target(
              item.kind,
              [
                ring(item.percent, item.level, `${item.label} · ${words.usage} ${item.percent}%`),
                gap('a'),
                item.isLabelShown && (
                  <Text key="label" size="footnote" dimColor>
                    {item.label}
                  </Text>
                ),
                item.isLabelShown && gap('b'),
                <Text key="percent" size="footnote" dimColor tabular>
                  {item.percent}%
                </Text>,
                gap('c'),
                <Text key="detail" size="footnote" dimColor tabular>
                  {item.detail}
                </Text>,
              ],
              isTerminal ? null : usagePopover(item),
            ),
          )}
          {spinning && (
            // Out of the flow, one gap after the last limit: it never moves or wraps the line.
            <Box
              key="spinner"
              position="absolute"
              top={0}
              bottom={0}
              right={-(BETWEEN_CELLS + SPINNER_CELLS[isTerminal ? 'terminal' : 'desktop'])}
              width={SPINNER_CELLS[isTerminal ? 'terminal' : 'desktop']}
              alignItems="center"
            >
              {Svg ? (
                <Svg source={spinnerSvg()} alt={words.refreshing} width={SPINNER_SIZE} height={SPINNER_SIZE} />
              ) : (
                <Text dimColor>⟳</Text>
              )}
            </Box>
          )}
        </Box>
        {isContextOn &&
          window &&
          window.percent !== undefined &&
          target(
            'context',
            [
              ring(window.percent, contextLevel(window), `${words.context} · ${words.usage} ${window.percent}%`),
              gap('a'),
              <Text key="percent" size="footnote" dimColor tabular>
                {window.percent}%
              </Text>,
            ],
            isTerminal ? null : contextPopover(contextView(window, words)),
          )}
      </Box>
    )

    if (!isTerminal || details === null) return line

    return (
      <Box width="100%" flexDirection="column">
        {details}
        {line}
      </Box>
    )
  })
}
