// A popover as lines of text, each a row of spans. The terminal draws it cell by
// cell: every line padded to the card's width, so nothing behind shows through,
// and the lines counted, to place the card above the band.
export type Span = { text: string; color?: string; isDim?: boolean }
export type Line = Span[]

export const widthOf = (line: Line): number => line.reduce((sum, span) => sum + span.text.length, 0)

export const padded = (line: Line, width: number): Line => {
  const room = width - widthOf(line)

  return room > 0 ? [...line, { text: ' '.repeat(room) }] : line
}

// A text broken at spaces into lines of at most `width` cells; a longer word is cut.
export const wrapped = (text: string, width: number): string[] =>
  text.split(' ').reduce<string[]>((lines, word) => {
    const last = lines.at(-1)
    if (last !== undefined && last.length + 1 + word.length <= width) return [...lines.slice(0, -1), `${last} ${word}`]

    const pieces = word.match(new RegExp(`.{1,${Math.max(1, width)}}`, 'g')) ?? ['']

    return [...lines, ...pieces]
  }, [])

// Entries set side by side, `gap` cells apart, on as few lines of `width` as hold them.
export const packed = (entries: readonly Line[], width: number, gap: number): Line[] =>
  entries.reduce<Line[]>((lines, entry) => {
    const last = lines.at(-1)
    if (last !== undefined && widthOf(last) + gap + widthOf(entry) <= width) {
      return [...lines.slice(0, -1), [...last, { text: ' '.repeat(gap) }, ...entry]]
    }

    return [...lines, entry]
  }, [])

// A label, dim, and its value: the popovers' "Usage: 45%" lines.
export const labelled = (label: string, value: string): Line => [{ text: label, isDim: true }, { text: ` ${value}` }]

// A label and its value on one line where it fits `width`, else the value under it.
export const labelledIn = (label: string, value: string, width: number): Line[] =>
  label.length + 1 + value.length <= width
    ? [labelled(label, value)]
    : [...wrapped(label, width).map((text): Line => [{ text, isDim: true }]), ...wrapped(value, width).map((text): Line => [{ text }])]

// A text cut to `width` cells, an ellipsis marking the cut.
export const clipped = (text: string, width: number): string =>
  text.length <= width ? text : `${text.slice(0, Math.max(0, width - 1))}…`
