// Terminal font, chosen in the View menu and remembered per user (localStorage).

export interface TermFont {
  family: string
  size: number
}

export const DEFAULT_FONT: TermFont = { family: 'Menlo', size: 13 }
export const FONT_MIN = 9
export const FONT_MAX = 28
export const FONT_FAMILIES = ['Menlo', 'SF Mono', 'Monaco', 'Courier New', 'Andale Mono']
/** Sizes keep one decimal, so zoom steps of 10% land exactly (13 × 110% = 14.3). */
export const clampFontSize = (n: number): number => Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(n * 10) / 10))

/** Text size as a percentage of the default size. */
export const zoomPercent = (size: number): number => Math.round((size / DEFAULT_FONT.size) * 100)
export const ZOOM_MIN = 70
export const ZOOM_MAX = 210

/** ⌘+ / ⌘−: the next 10% step up or down (a size set in the font dialog snaps to the step beyond it). */
export function zoomStep(size: number, dir: 1 | -1): number {
  const pct = (size / DEFAULT_FONT.size) * 100
  const next = dir > 0 ? Math.floor(pct / 10 + 1e-6) * 10 + 10 : Math.ceil(pct / 10 - 1e-6) * 10 - 10
  return clampFontSize((DEFAULT_FONT.size * Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next))) / 100)
}

/** CSS font-family with fallbacks, for a name the user typed. */
export const fontStack = (family: string): string => `"${family.replace(/"/g, '')}", Menlo, monospace`
