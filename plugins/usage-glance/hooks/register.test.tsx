import type { On, SessionContextUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { PlanUsage } from '../types'
import { formatOutcome, formatRemaining, formatResetAt } from './format'
import { packed, wrapped } from './card'
import { barSegments, contextFrom, formatTokens, legendParts } from './context'
import { historyFrom, record } from './history'
import { contextLines, contextView, terminalCardCells, usageLines } from './popovers'
import { sparkRuns } from './spark'
import { planFrom, sharedPlan } from './usage'
import { accountKeyOf, weekHourOf } from './account'
import { agentContextOf, modelLabelOf } from './context'
import { project } from './projection'
import { layout } from './layout'
import { levelOf } from './tokens'
import { wordsFor } from './words'

const NOW = Date.parse('2026-11-14T12:00:00.000Z')
const SESSION_RESET = '2026-11-14T13:26:00.000Z'
const WEEK_RESET = '2026-11-20T04:00:00.000Z'
const EN = wordsFor('en')
const FR = wordsFor('fr')


const card = (status: string, windows: unknown[]) => ({
  value: {
    content: [{ type: 'text', text: JSON.stringify({ plan: { status, windows } }) }],
    isError: false,
  },
})

const engineReading = {
  value: {
    startedAt: NOW,
    context: { window: 1_000_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 12, resetsAt: SESSION_RESET },
      { kind: 'seven_day', percentUsed: 40, resetsAt: WEEK_RESET },
    ],
  },
}

// Starts a session and answers the plan the mod saved from what it read.
const startAndReadPlan = async ($: Engine, on: On): Promise<PlanUsage | undefined> => {
  let plan: PlanUsage | undefined
  mock.store(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('state.set', (_, e, next) => {
    if ('key' in e && e.key === 'plan') plan = e.value as PlanUsage
    return next(e)
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  return plan
}

// Local time, as the machine running the tests sees it.
const pad = (value: number) => String(value).padStart(2, '0')
const clock = (iso: string) => `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}`

// Data

test("the desktop app's usage card gives the session and all-models week", async ($, on) => {
  // Arrange
  on('mcp.call', () =>
    card('ok', [
      { label: '5-hour limit', percentUsed: 77, resetsAt: SESSION_RESET },
      { label: 'Weekly · all models', percentUsed: 53, resetsAt: WEEK_RESET },
      { label: 'Weekly · Fable', percentUsed: 26, resetsAt: WEEK_RESET },
    ]),
  )
  on('session.usage', () => engineReading)

  // Act
  const plan = await startAndReadPlan($, on)

  // Assert
  expect(plan).toEqual({
    windows: [
      { kind: 'session', percentUsed: 77, resetsAt: SESSION_RESET },
      { kind: 'week', percentUsed: 53, resetsAt: WEEK_RESET },
    ],
    fetchedAt: NOW,
    source: 'card',
  })
})

test('without the usage card, the engine reading stands in', async ($, on) => {
  // Arrange
  on('mcp.call', () => ({ deny: 'no such server' }))
  on('session.usage', () => engineReading)

  // Act
  const plan = await startAndReadPlan($, on)

  // Assert
  expect(plan?.windows).toEqual([
    { kind: 'session', percentUsed: 12, resetsAt: SESSION_RESET },
    { kind: 'week', percentUsed: 40, resetsAt: WEEK_RESET },
  ])
})

test('a card that cannot read the plan also falls back to the engine', async ($, on) => {
  // Arrange
  on('mcp.call', () => card('unavailable', []))
  on('session.usage', () => engineReading)

  // Act
  const plan = await startAndReadPlan($, on)

  // Assert
  expect(plan?.windows).toHaveLength(2)
})

// Refresh triggers

test('after a /reload-plugins, with no session start, the band still reads the limits', { timeoutMs: 20_000 }, async ($, on) => {
  // Arrange: a reload draws the band without raising session.start.
  mock.store(on)
  const clock = mock.clock(on, { now: NOW })
  on('mcp.call', () => card('ok', [{ label: '5-hour limit', percentUsed: 60, resetsAt: SESSION_RESET }]))
  const ui = await $.ui.mount({
    plugin: 'usage-glance',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 120,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  })

  // Act: the read the first draw scheduled runs.
  await clock.advance(0)

  // Assert
  expect((await ui.find({ type: 'Text', text: /^60%$/ }))?.text).toBe('60%')
  await ui.unmount()
})

// Starts a session on a clock the test moves, counting the usage card reads.
const startCounting = async ($: Engine, on: On) => {
  const clock = { at: NOW }
  const reads = { count: 0 }
  mock.store(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: clock.at }))
  on('clock.every', () => ({ value: undefined }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('mcp.call', () => {
    reads.count += 1
    return card('ok', [{ label: '5-hour limit', percentUsed: 10, resetsAt: SESSION_RESET }])
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  return { clock, reads }
}

test('a session shown again reads the limits, at most once every 1.5 seconds', async ($, on) => {
  // Arrange
  const { clock, reads } = await startCounting($, on)

  // Act
  clock.at += 1_000
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:a' })
  const afterEarly = reads.count
  clock.at += 1_000
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:b' })

  // Assert: the start read, none 1 s later, one 2 s later.
  expect(afterEarly).toBe(1)
  expect(reads.count).toBe(2)
})

test('after a turn the limits are read again once 30 seconds have passed', async ($, on) => {
  // Arrange
  const { clock, reads } = await startCounting($, on)

  // Act
  clock.at += 10_000
  await $.session.measure({ changed: ['turn'] } as never)
  const afterEarly = reads.count
  clock.at += 25_000
  await $.session.measure({ changed: ['turn'] } as never)

  // Assert
  expect(afterEarly).toBe(1)
  expect(reads.count).toBe(2)
})

test('each read adds to the history kept across sessions', async ($, on) => {
  // Arrange
  let stored: unknown
  on('state.set', (_, e, next) => {
    if ('key' in e && e.key === 'history') stored = e.value
    return next(e)
  })
  const { clock } = await startCounting($, on)

  // Act
  clock.at += 30 * 60_000
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:a' })

  // Assert
  expect(historyFrom(stored).session?.samples).toHaveLength(2)
})

// History

const HOUR = 3_600_000
const sessionAt = (percent: number) => [{ kind: 'session' as const, percentUsed: percent, resetsAt: SESSION_RESET }]

test('the history keeps a reading per window and starts over at a new reset', () => {
  // Act
  const first = record({}, sessionAt(10), NOW, 'card')
  const later = record(first, sessionAt(20), NOW + 10 * 60_000, 'card')
  const close = record(later, sessionAt(21), NOW + 10 * 60_000 + 5_000, 'card')
  const closer = record(close, sessionAt(22), NOW + 10 * 60_000 + 10_000, 'card')
  const renewed = record(closer, [{ kind: 'session', percentUsed: 1, resetsAt: '2026-11-14T18:26:00.000Z' }], NOW + 2 * HOUR, 'card')

  // Assert: of readings close together, the latest stays and the one between goes.
  expect(later.session?.samples.map(sample => sample.percent)).toEqual([10, 20])
  expect(close.session?.samples.map(sample => sample.percent)).toEqual([10, 20, 21])
  expect(closer.session?.samples.map(sample => sample.percent)).toEqual([10, 20, 22])
  expect(renewed.session?.samples.map(sample => sample.percent)).toEqual([1])
  expect(renewed.session?.previous?.samples.map(sample => sample.percent)).toEqual([10, 20, 22])
})

test('only the window that ended last is kept as the previous', () => {
  // Act
  const first = record({}, sessionAt(30), NOW, 'card')
  const second = record(first, [{ kind: 'session', percentUsed: 5, resetsAt: '2026-11-14T18:26:00.000Z' }], NOW + 6 * HOUR, 'card')
  const third = record(second, [{ kind: 'session', percentUsed: 2, resetsAt: '2026-11-14T23:26:00.000Z' }], NOW + 11 * HOUR, 'card')

  // Assert
  expect(third.session?.previous?.samples.map(sample => sample.percent)).toEqual([5])
  expect(historyFrom(JSON.parse(JSON.stringify(third)))).toEqual(third)
})

test('a stored history of the wrong shape is dropped', () => {
  expect(historyFrom('nope')).toEqual({})
  expect(historyFrom({ session: { resetsAt: 'x', samples: [] } })).toEqual({})
  expect(historyFrom({ week: { resetsAt: 1, source: 'card', samples: [{ at: 1, percent: 2 }, { at: 'bad' }] } })).toEqual({
    week: { resetsAt: 1, source: 'card', samples: [{ at: 1, percent: 2 }] },
  })
  // Kept before readings had a source, it may mix the card's and the engine's limits.
  expect(historyFrom({ week: { resetsAt: 1, samples: [{ at: 1, percent: 2 }] } })).toEqual({})
})

test('a reading still of the window that ended is left out, so the next window keeps the right previous', () => {
  // Arrange: the session ends at 13:26; a reading at 14:00 still reports it.
  const first = record({}, sessionAt(40), NOW, 'card')

  // Act
  const stale = record(first, sessionAt(40), Date.parse(SESSION_RESET) + 34 * 60_000, 'card')
  const next = record(stale, [{ kind: 'session', percentUsed: 3, resetsAt: '2026-11-14T19:00:00.000Z' }], Date.parse(SESSION_RESET) + HOUR, 'card')

  // Assert
  expect(stale).toEqual(first)
  expect(next.session?.previous?.samples.map(sample => sample.percent)).toEqual([40])
})

test('a full reset mid-window starts a new window where usage fell', () => {
  // Arrange: the week at 60%, then emptied, its reset moved.
  const week = (percent: number, resetsAt: string) => [{ kind: 'week' as const, percentUsed: percent, resetsAt }]
  const first = record({}, week(60, WEEK_RESET), NOW, 'card')

  // Act
  const reset = record(first, week(1, '2026-11-21T10:00:00.000Z'), NOW + 3 * HOUR, 'card')

  // Assert: it began after the last reading before the fall, the old week ended at the fall.
  expect(reset.week?.startsAt).toBe(NOW)
  expect(reset.week?.previous).toMatchObject({ endsAt: NOW + 3 * HOUR, samples: [{ at: NOW, percent: 60 }] })
})

test('readings from several instances, written in any order, are kept in time order', () => {
  // Act: the later reading is written first.
  const later = record({}, sessionAt(30), NOW + 20 * 60_000, 'card')
  const both = record(later, sessionAt(20), NOW, 'card')

  // Assert
  expect(both.session?.samples.map(sample => sample.percent)).toEqual([20, 30])
})

test('an instance without the card shows the card reading another instance took moments ago', () => {
  // Arrange
  const fromCard = { windows: sessionAt(40), fetchedAt: NOW, source: 'card' as const }
  const fromEngine = { windows: sessionAt(2), fetchedAt: NOW + 5 * 60_000, source: 'engine' as const }

  // Act + Assert
  expect(sharedPlan(fromEngine, fromCard)).toBe(fromCard)
  expect(sharedPlan({ ...fromEngine, fetchedAt: NOW + HOUR }, fromCard)).toEqual({ ...fromEngine, fetchedAt: NOW + HOUR })
  expect(planFrom({ windows: [{ kind: 'nope' }], fetchedAt: NOW })).toEqual({ windows: [], fetchedAt: NOW })
})

test('a reset time that drifts within a window is not a new window', () => {
  // Act: the same session read with its reset 10 minutes off.
  const first = record({}, sessionAt(10), NOW, 'card')
  const drifted = record(first, [{ kind: 'session', percentUsed: 25, resetsAt: '2026-11-14T13:36:00.000Z' }], NOW + 10 * 60_000, 'card')

  // Assert
  expect(drifted.session?.samples.map(sample => sample.percent)).toEqual([10, 25])
  expect(drifted.session?.previous).toBeUndefined()
})

test("the engine's readings stay out of a history the card keeps", () => {
  // Arrange: the engine counts another weekly limit, with its own reset.
  const fromCard = record({}, sessionAt(40), NOW, 'card')
  const engineWindows = [{ kind: 'session' as const, percentUsed: 2, resetsAt: '2026-11-14T18:00:00.000Z' }]

  // Act
  const withEngine = record(fromCard, engineWindows, NOW + HOUR, 'engine')
  const engineFirst = record(record({}, engineWindows, NOW, 'engine'), sessionAt(40), NOW + HOUR, 'card')

  // Assert: the card's readings start over a history the engine began, with no ghost.
  expect(withEngine).toEqual(fromCard)
  expect(engineFirst.session).toEqual({ resetsAt: Date.parse(SESSION_RESET), source: 'card', samples: [{ at: NOW + HOUR, percent: 40 }] })
})

// Projection: the session window runs from 08:26 to 13:26 UTC.

const SESSION_START = Date.parse(SESSION_RESET) - 5 * HOUR
const sessionWindow = (percent: number) => ({ kind: 'session' as const, percentUsed: percent, resetsAt: SESSION_RESET })

test('at a fast pace the projection says when the limit is reached', () => {
  // Arrange: 60% used 2.5 hours in, so 24% an hour.
  const at = SESSION_START + 2.5 * HOUR

  // Act
  const projection = project(sessionWindow(60), undefined, at)

  // Assert: the remaining 40% takes 1h40, 50 minutes before the reset.
  const hitsAt = at + (100 / 60) * HOUR
  expect(projection?.outcome).toEqual({ kind: 'hits', at: hitsAt })
  expect(formatOutcome('session', projection!, EN)).toBe(
    `Limit hit around ${clock(new Date(hitsAt).toISOString())}, 50m before reset.`,
  )
})

test('at a slow pace the projection says how much is used by the reset', () => {
  // Act: 20% used 2.5 hours in carries to 40% at the reset.
  const projection = project(sessionWindow(20), undefined, SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.outcome).toEqual({ kind: 'lasts', percent: 40 })
  expect(formatOutcome('session', projection!, EN)).toBe('About 40% used by reset.')
})

// 40% used 2.5 hours in: 16% an hour on average, so 80% by the reset without readings.
const readingAt = (hours: number, percent: number) => ({
  resetsAt: Date.parse(SESSION_RESET),
  source: 'card' as const,
  samples: [{ at: SESSION_START + hours * HOUR, percent }],
})

test('a burst in the last hour brings the limit forward', () => {
  // Act: 30% of the 40% went in the last hour.
  const projection = project(sessionWindow(40), readingAt(1.5, 10), SESSION_START + 2.5 * HOUR)

  // Assert: 0.6 × 30 + 0.4 × 16 = 24.4% an hour, the remaining 60% in about 2h28.
  expect(project(sessionWindow(40), undefined, SESSION_START + 2.5 * HOUR)?.outcome).toEqual({ kind: 'lasts', percent: 80 })
  expect(projection?.outcome.kind).toBe('hits')
  if (projection?.outcome.kind === 'hits') {
    expect(Math.round((projection.outcome.at - SESSION_START) / 60_000)).toBe(Math.round(150 + (60 / 24.4) * 60))
  }
})

test('a pause in the last hour pushes the limit back', () => {
  // Act: nothing used in the last hour, so 0.6 × 0 + 0.4 × 16 = 6.4% an hour.
  const projection = project(sessionWindow(40), readingAt(1.5, 40), SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.outcome).toEqual({ kind: 'lasts', percent: 56 })
})

// The last session ran the day before; only its readings matter, shifted onto this one.
const withPrevious = (previous: [number, number][]) => ({
  resetsAt: Date.parse(SESSION_RESET),
  source: 'card' as const,
  samples: [],
  previous: {
    resetsAt: Date.parse(SESSION_RESET) - 24 * HOUR,
    samples: previous.map(([hours, percent]) => ({ at: SESSION_START - 24 * HOUR + hours * HOUR, percent })),
  },
})

test('a last session that kept going raises the projection', () => {
  // Act: it went from 20% to 80% over the 2.5 hours still to come, 24% an hour,
  // so 0.45 × 16 + 0.25 × 16 + 0.3 × 24 = 18.4% an hour.
  const projection = project(sessionWindow(40), withPrevious([[2.5, 20], [5, 80]]), SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.outcome).toEqual({ kind: 'lasts', percent: 86 })
  expect(projection?.previous?.map(sample => sample.percent)).toEqual([0, 20, 80])
  expect(projection?.previous?.[1]?.at).toBe(SESSION_START + 2.5 * HOUR)
})

test('a last session that stopped here lowers the projection', () => {
  // Act: nothing used after this point, so 0.7 × 16 = 11.2% an hour.
  const projection = project(sessionWindow(40), withPrevious([[2.5, 20], [4, 20]]), SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.outcome).toEqual({ kind: 'lasts', percent: 68 })
})

test('a history of another window is not drawn into this one', () => {
  // Arrange: readings of a session that reset at 08:00.
  const other = { resetsAt: Date.parse('2026-11-14T08:00:00.000Z'), source: 'card' as const, samples: [{ at: SESSION_START + HOUR, percent: 90 }] }

  // Act
  const projection = project(sessionWindow(40), other, SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.path.map(sample => sample.percent)).toEqual([0, 40])
  expect(projection?.previous).toBeUndefined()
})

test("the last session's ghost holds its last reading until it ended", () => {
  // Act: its last reading was 2.5 hours in.
  const projection = project(sessionWindow(40), withPrevious([[1, 20], [2.5, 50]]), SESSION_START + 2.5 * HOUR)

  // Assert
  expect(projection?.previous?.at(-1)).toEqual({ at: Date.parse(SESSION_RESET), percent: 50 })
})

test('too early in a window, or at the limit, there is no pace to carry on', () => {
  expect(project(sessionWindow(5), undefined, SESSION_START + 5 * 60_000)?.outcome).toEqual({ kind: 'early' })
  expect(project(sessionWindow(100), undefined, SESSION_START + HOUR)?.outcome).toEqual({ kind: 'reached' })
  expect(project({ kind: 'session', percentUsed: 0 }, undefined, NOW)).toBeUndefined()
})

test('the projected path runs from the window start through the readings to now', () => {
  // Arrange
  const at = SESSION_START + 2 * HOUR
  const history = { resetsAt: Date.parse(SESSION_RESET), source: 'card' as const, samples: [{ at: SESSION_START - HOUR, percent: 90 }, { at: SESSION_START + HOUR, percent: 30 }] }

  // Act
  const projection = project(sessionWindow(50), history, at)

  // Assert: the reading from before the window is left out.
  expect(projection?.path).toEqual([
    { at: SESSION_START, percent: 0 },
    { at: SESSION_START + HOUR, percent: 30 },
    { at, percent: 50 },
  ])
})

// Responsive

const WINDOWS = [
  { kind: 'session' as const, percentUsed: 77, resetsAt: SESSION_RESET },
  { kind: 'week' as const, percentUsed: 53, resetsAt: WEEK_RESET },
]

test('with room, the band shows labels and the whole reset', () => {
  // Act
  const [session, week] = layout(WINDOWS, NOW, EN, 120).items

  // Assert
  expect(session?.isLabelShown).toBe(true)
  expect(session?.detail).toBe(`${clock(SESSION_RESET)} (1h26)`)
  expect(week?.detail).toBe(week?.reset)
})

test('short of room, the band keeps only the countdown', () => {
  // Act
  const [session, week] = layout(WINDOWS, NOW, EN, 45).items

  // Assert
  expect(session?.isLabelShown).toBe(true)
  expect(session?.detail).toBe('1h26')
  expect(week?.detail).toBe('5d 16h')
  expect(session?.reset).toBe(`${clock(SESSION_RESET)} (1h26)`)
})

test('narrower still, the labels go too', () => {
  // Act
  const { items } = layout(WINDOWS, NOW, EN, 30)

  // Assert
  expect(items.map(item => item.isLabelShown)).toEqual([false, false])
  expect(items.map(item => item.detail)).toEqual(['1h26', '5d 16h'])
})

test('the context keeps its place while the limits drop detail around it', () => {
  // Act: the whole line takes 61 cells, the context 9 more.
  const wide = layout(WINDOWS, NOW, EN, 70, { contextPercent: 45 })
  const short = layout(WINDOWS, NOW, EN, 65, { contextPercent: 45 })

  // Assert
  expect(wide.isContextShown).toBe(true)
  expect(wide.items[0]?.detail).toBe(`${clock(SESSION_RESET)} (1h26)`)
  expect(short.isContextShown).toBe(true)
  expect(short.items[0]?.detail).toBe('1h26')
})

test('at the narrowest, the context goes before the limits do', () => {
  // Act: the barest limits take 27 cells.
  const room = layout(WINDOWS, NOW, EN, 36, { contextPercent: 45 })
  const none = layout(WINDOWS, NOW, EN, 30, { contextPercent: 45 })

  // Assert
  expect(room.isContextShown).toBe(true)
  expect(none.isContextShown).toBe(false)
  expect(none.items.map(item => item.detail)).toEqual(['1h26', '5d 16h'])
})

test("the desktop's narrower text keeps the whole line at widths the terminal cannot", () => {
  // Act: 61 cells on the terminal.
  const terminal = layout(WINDOWS, NOW, EN, 55)
  const desktop = layout(WINDOWS, NOW, EN, 55, { textScale: 0.8 })

  // Assert
  expect(terminal.items[0]?.isLabelShown && terminal.items[0]?.detail).toBe('1h26')
  expect(desktop.items[0]?.detail).toBe(`${clock(SESSION_RESET)} (1h26)`)
})

test('a session that has not started has no reset', () => {
  // Act
  const [session] = layout([{ kind: 'session', percentUsed: 0 }], NOW, EN, 120).items

  // Assert
  expect(session?.detail).toBe('not started')
  expect(session?.reset).toBe('not started')
})

// Formatting and levels

test('resets read as a clock for the session and a weekday for the week', () => {
  const at = Date.parse(WEEK_RESET)
  const weekday = new Date(at).getDay()

  expect(formatResetAt('session', Date.parse(SESSION_RESET), EN)).toBe(clock(SESSION_RESET))
  expect(formatResetAt('week', at, EN)).toBe(`${EN.weekdays[weekday]} ${clock(WEEK_RESET)}`)
  expect(formatResetAt('week', at, FR)).toBe(`${FR.weekdays[weekday]} ${clock(WEEK_RESET)}`)
})

test('countdowns', () => {
  expect(formatRemaining(0, EN)).toBe('now')
  expect(formatRemaining(30_000, EN)).toBe('1m')
  expect(formatRemaining(86 * 60_000, EN)).toBe('1h26')
  expect(formatRemaining((5 * 24 + 16) * 3_600_000, EN)).toBe('5d 16h')
  expect(formatRemaining((5 * 24 + 16) * 3_600_000, FR)).toBe('5j 16h')
})

test('levels follow the app: yellow from 75%, red from 90%', () => {
  expect(levelOf(74)).toBe('normal')
  expect(levelOf(75)).toBe('warn')
  expect(levelOf(89)).toBe('warn')
  expect(levelOf(90)).toBe('danger')
})

// Context

const category = (id: string, tokens: number, kind: string, color = 'promptBorder') => ({
  id,
  name: id,
  tokens,
  color,
  isDeferred: kind === 'deferred',
  kind,
})

// What the engine answers for a window of 200k, 90k of it in use, compacting at 167k.
const engineContext = (isAutoCompactEnabled = true) =>
  ({
    // The status line measures against the model's whole window.
    tokens: 88_000,
    window: 1_000_000,
    percent: 9,
    breakdown: {
      categories: [
        category('system_prompt', 4_000, 'used', 'promptBorder'),
        category('system_tools', 16_000, 'used', 'inactive'),
        category('mcp_tools_deferred', 30_000, 'deferred'),
        category('skills', 0, 'used'),
        category('messages', 70_000, 'used', 'permission'),
        category('free_space', 77_000, 'free', 'inactive'),
        category('autocompact_buffer', 33_000, 'buffer', 'inactive'),
      ],
      totalTokens: 90_000,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      autocompactSource: 'model-default',
      percentage: 45,
      gridRows: [],
      model: 'claude-opus-5-5',
      modelLabel: 'Opus 5.5',
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      autoCompactThreshold: 167_000,
      isAutoCompactEnabled,
      apiUsage: null,
    },
  }) as unknown as SessionContextUsage

test("the engine's context reading keeps the parts in the window and where it compacts", () => {
  // Act
  const reading = contextFrom(engineContext())

  // Assert: the breakdown's figures, against the compaction window; deferred
  // schemas and empty rows are not in the window.
  expect(reading.parts.map(part => part.id)).toEqual(['system_prompt', 'system_tools', 'messages', 'free_space', 'autocompact_buffer'])
  expect(reading).toMatchObject({ tokens: 90_000, window: 200_000, percent: 45, autoCompactAt: 167_000, model: 'Opus 5.5' })
  expect(contextFrom(engineContext(false)).autoCompactAt).toBeUndefined()
})

test('before its first response a session has the estimate alone', () => {
  // Act
  const reading = contextFrom({ window: 1_000_000 } as SessionContextUsage)

  // Assert
  expect(reading).toEqual({ window: 1_000_000, parts: [] })
})

test('the bar shares its cells among the parts, used first, then free, then the reserve', () => {
  // Arrange
  const { parts } = contextFrom(engineContext())

  // Act
  const segments = barSegments(parts, 30)

  // Assert
  expect(segments.reduce((sum, segment) => sum + segment.cells, 0)).toBe(30)
  expect(segments.map(segment => segment.part.kind)).toEqual(['used', 'used', 'used', 'free', 'buffer'])
})

test('the legend names the heaviest parts and sums the rest', () => {
  // Arrange
  const parts = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, name: id, tokens: (i + 1) * 1_000, color: 'text', kind: 'used' as const }))

  // Act
  const legend = legendParts(parts, EN)

  // Assert: f, e, d, then a, b and c as one.
  expect(legend.map(part => part.name)).toEqual(['f', 'e', 'd', 'Other'])
  expect(legend.at(-1)?.tokens).toBe(6_000)
})

test('the context popover says how much is used, where it compacts, and its heaviest parts', () => {
  // Act
  const view = contextView(contextFrom(engineContext()), EN)
  const lines = contextLines(view, 42).map(line => line.map(span => span.text).join(''))

  // Assert
  expect(view).toMatchObject({ model: 'Opus 5.5', used: '90k', of: '/ 200k · 45%', compact: 'Autocompact at 167k · 77k left' })
  expect(view.rows.map(row => row.name)).toEqual(['Messages', 'System tools', 'System prompt'])
  expect(view.bar.map(row => row.kind)).toEqual(['used', 'used', 'used', 'free', 'buffer'])
  expect(lines.every(line => line.length <= 42)).toBe(true)
  expect(lines.at(-3)).toMatch(/^■ Messages +70k$/)
  expect(formatTokens(1_250_000)).toBe('1.3M')
})

// Terminal

test("the terminal's cards fit the width the terminal has, each line at most that wide", () => {
  // Arrange: a terminal of 30 columns.
  const cells = terminalCardCells(30)
  const item = layout(WINDOWS, NOW, FR, 120).items[0]!
  const projection = project(sessionWindow(40), undefined, SESSION_START + 2.5 * HOUR)
  const widths = (lines: { text: string }[][]) => lines.map(line => line.map(span => span.text).join('').length)

  // Act
  const usage = widths(usageLines(item, projection, FR, cells))
  const context = widths(contextLines(contextView(contextFrom(engineContext()), FR), cells))

  // Assert
  expect(cells).toBe(26)
  expect(terminalCardCells(200)).toBe(42)
  expect(Math.max(...usage, ...context)).toBeLessThanOrEqual(cells)
})

test("the terminal's graph is a row of blocks: the usage so far, then the projection", () => {
  // Arrange: 60% used 2.5 hours in, so the limit is hit before the reset.
  const projection = project(sessionWindow(60), undefined, SESSION_START + 2.5 * HOUR)!

  // Act
  const runs = sparkRuns(projection, 20)

  // Assert
  expect(runs.map(run => run.text).join('')).toHaveLength(20)
  expect(runs.filter(run => !run.isProjected).map(run => run.text).join('')).toHaveLength(10)
  expect(runs.at(-1)).toMatchObject({ level: 'danger', isProjected: true })
  expect(runs.at(-1)?.text.endsWith('█')).toBe(true)
})

test("the terminal's cards wrap at spaces and set entries side by side", () => {
  expect(wrapped('Limit hit around 21:43, 1d 0h before reset.', 20)).toEqual(['Limit hit around', '21:43, 1d 0h before', 'reset.'])
  expect(packed([[{ text: 'aaaa' }], [{ text: 'bbbb' }], [{ text: 'cccc' }]], 10, 2).map(line => line.length)).toEqual([3, 1])
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`on the ${surface}, the band shows the context the engine reports on its right`, { timeoutMs: 20_000 }, async ($, on) => {
    // Arrange
    mock.store(on)
    const clock = mock.clock(on, { now: NOW })
    on('mcp.call', () => card('ok', [{ label: '5-hour limit', percentUsed: 60, resetsAt: SESSION_RESET }]))
    on('session.usage', () => ({ value: { ...engineReading.value, context: engineContext() } }))
    const ui = await $.ui.mount({
      plugin: 'usage-glance',
      component: 'AbovePrompt',
      surface,
      props: {
        hasSurvey: false,
        isCollapsed: false,
        isWorking: false,
        maxRows: 10,
        bodyColumns: 120,
        scroll: { offset: 0, bodyRows: 10 },
        view: {},
      },
    })

    // Act
    await clock.advance(0)

    // Assert
    expect((await ui.find({ type: 'Text', text: /^45%$/ }))?.text).toBe('45%')
    if (surface === 'desktop') expect(await ui.find({ type: 'Text', text: /Autocompact at 167k/ })).toBeDefined()
    await ui.unmount()
  })
}

test('on the terminal, a click on a limit opens its details above the line, and a second puts them away', { timeoutMs: 20_000 }, async ($, on) => {
  // Arrange
  mock.store(on)
  const clock = mock.clock(on, { now: NOW })
  on('mcp.call', () => card('ok', [{ label: '5-hour limit', percentUsed: 60, resetsAt: SESSION_RESET }]))
  on('session.usage', () => ({ value: { ...engineReading.value, context: engineContext() } }))
  const ui = await $.ui.mount({
    plugin: 'usage-glance',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 20,
      bodyColumns: 120,
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  })
  await clock.advance(0)
  const compactLine = { type: 'Text', text: /Autocompact at 167k/ } as const

  // Act + Assert
  expect(await ui.find(compactLine)).toBeUndefined()
  await ui.press({ key: 'context' })
  expect(await ui.find(compactLine)).toBeDefined()
  await ui.press({ key: 'session' })
  expect(await ui.find(compactLine)).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Usage/ })).toBeDefined()
  await ui.press({ key: 'session' })
  expect(await ui.find({ type: 'Text', text: /Usage/ })).toBeUndefined()
  await ui.unmount()
})

// Accounts and agents

test('each account keeps its own readings: by its id, else by the hour its week renews', () => {
  // Arrange: two accounts whose weeks renew at different hours.
  const week = (resetsAt: string) => [{ kind: 'week' as const, percentUsed: 10, resetsAt }]
  const mine = week('2026-11-20T20:59:59.782Z')

  // Act + Assert
  expect(accountKeyOf(undefined, mine)).toBe(`w${weekHourOf(Date.parse('2026-11-20T21:00:00Z'))}`)
  expect(accountKeyOf(undefined, week('2026-11-27T21:00:01.000Z'))).toBe(accountKeyOf(undefined, mine))
  expect(accountKeyOf(undefined, week('2026-11-22T09:00:00.000Z'))).not.toBe(accountKeyOf(undefined, mine))
  expect(accountKeyOf('account-1', mine)).not.toBe(accountKeyOf('account-2', mine))
  expect(accountKeyOf(undefined, sessionAt(10))).toBeUndefined()
})

test('the history is kept under the account, taking over the one stored before', async ($, on) => {
  // Arrange: a history of this account's week, stored before readings were per account.
  const legacy = { week: { resetsAt: Date.parse(WEEK_RESET), source: 'card', samples: [{ at: NOW - HOUR, percent: 50 }] } }
  // A store in memory, kept here to read back what the mod wrote.
  const store = new Map<string, { value: unknown; version: number }>([['history', { value: legacy, version: 1 }]])
  on('store.get', (_, e) => {
    const held = store.get(e.key)
    return e.isVersioned ? ({ value: held?.value, version: held?.version ?? 0 } as never) : { value: held?.value }
  })
  on('store.set', (_, e) => {
    const version = store.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    store.set(e.key, { value: e.value, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } }
  })
  on('store.delete', (_, e) => ({ value: { isDeleted: store.delete(e.key), version: 0 } }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.identity', () => ({ value: { deny: 'refused' } }))
  on('mcp.call', () => card('ok', [{ label: 'Weekly · all models', percentUsed: 53, resetsAt: WEEK_RESET }]))
  on('session.usage', () => engineReading)

  // Act
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const key = `history:${accountKeyOf(undefined, [{ kind: 'week', percentUsed: 53, resetsAt: WEEK_RESET }])}`

  // Assert
  expect(historyFrom(store.get(key)?.value).week?.samples.map(sample => sample.percent)).toEqual([50, 53])
  expect([...store.keys()].sort()).toEqual([key, key.replace('history:', 'latest:')])
})

test("an agent's window is its tokens over its model's window", () => {
  // Act
  const reading = agentContextOf({ id: 'a1', name: 'explorer', description: 'Find the bug', tokenCount: 50_000, contextWindowSize: 200_000, model: 'claude-sonnet-5-5' } as never)

  // Assert
  expect(reading).toMatchObject({ tokens: 50_000, window: 200_000, percent: 25, model: 'Sonnet 5.5', agent: 'explorer' })
  expect(modelLabelOf('claude-opus-5-5-20261001')).toBe('Opus 5.5')
  expect(agentContextOf({ id: 'a2', description: 'x', tokenCount: 0 } as never)).toBeUndefined()
})

test("with an agent's transcript in view, the band shows that agent's context", { timeoutMs: 20_000 }, async ($, on) => {
  // Arrange
  mock.store(on)
  const clock = mock.clock(on, { now: NOW })
  on('mcp.call', () => card('ok', [{ label: '5-hour limit', percentUsed: 60, resetsAt: SESSION_RESET }]))
  on('session.usage', () => ({ value: { ...engineReading.value, context: engineContext() } }))
  on('agent.list', () => ({
    value: [{ id: 'a1', name: 'explorer', description: 'Find the bug', tokenCount: 24_000, contextWindowSize: 200_000, model: 'claude-sonnet-5-5' }] as never,
  }))
  const mount = (view: { agentId?: string }) =>
    $.ui.mount({
      plugin: 'usage-glance',
      component: 'AbovePrompt',
      surface: 'desktop',
      props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view },
    })
  const main = await mount({})
  await clock.advance(0)
  await main.unmount()

  // Act
  const ui = await mount({ agentId: 'a1' })

  // Assert: 24k of 200k, where the main conversation is at 45%.
  expect(await ui.find({ type: 'Text', text: /^12%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'explorer' })).toBeDefined()
  await ui.unmount()
})
