import type { ContextRow } from './popovers'
import { TRACK } from './tokens'

// The context bar on the desktop: each part in use in its hue, the free space as
// the rings' track, the compaction reserve hatched in it. Rounded at both ends.
export const BAR_WIDTH = 196
export const BAR_HEIGHT = 6
// A sliver between two parts in use, so neighbours read apart.
const GAP = 1

export const contextBarSvg = (rows: readonly ContextRow[]): string => {
  const total = rows.reduce((sum, row) => sum + row.tokens, 0)
  const widths = rows.map(row => (total > 0 ? (row.tokens / total) * BAR_WIDTH : 0))
  const rects = rows
    .map((row, i) => {
      const x = widths.slice(0, i).reduce((sum, width) => sum + width, 0)
      const isGapped = row.kind === 'used' && rows[i + 1]?.kind === 'used'
      const width = Math.max(0, widths[i]! - (isGapped ? GAP : 0))
      const fill = row.kind === 'used' ? `fill="${row.color}"` : row.kind === 'buffer' ? 'fill="url(#reserve)"' : `fill="${TRACK.color}" fill-opacity="${TRACK.opacity}"`

      return `<rect x="${x.toFixed(2)}" y="0" width="${width.toFixed(2)}" height="${BAR_HEIGHT}" ${fill}/>`
    })
    .join('')

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" viewBox="0 0 ${BAR_WIDTH} ${BAR_HEIGHT}">` +
    `<defs><clipPath id="round"><rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_HEIGHT / 2}"/></clipPath>` +
    `<pattern id="reserve" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="3" height="3" fill="${TRACK.color}" fill-opacity="${TRACK.opacity / 2}"/>` +
    `<rect width="1.2" height="3" fill="${TRACK.color}" fill-opacity="${TRACK.opacity * 1.6}"/></pattern></defs>` +
    `<g clip-path="url(#round)">${rects}</g></svg>`
  )
}
