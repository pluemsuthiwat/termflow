/**
 * Colours terminal output by inserting SGR codes as it streams in: IPv4 addresses
 * (optionally with a /prefix) and, when keywords are on, the status words of network
 * gear: "down" and errors in red, "up" and healthy neighbours in green, things switched
 * off on purpose or worth a look in yellow.
 *
 * Works on raw bytes: escape sequences pass through untouched, and nothing is coloured
 * while the remote side has set its own foreground colour or a full-screen app
 * (alternate screen) is up. Plain text between control bytes is collected into a
 * segment and matched as a whole.
 *
 * The end of a chunk may be the start of a word or address split across chunks
 * ("dow" + "n"), so while output is streaming in, a tail that could still become a
 * match is held back briefly and released when the next chunk arrives or after
 * HOLD_MS, whichever comes first. The echo of a typed key (a byte or two, on its own)
 * is never held, so typing stays immediate.
 */

const ESC = 0x1b
const HOLD_MS = 15
/** A chunk this small, after a pause this long, is keystroke echo rather than streamed output. */
const ECHO_BYTES = 2
const BURST_GAP_MS = 10
/** Longest tail held back for a possible match. */
const MAX_HOLD = 40
/** A line this long without a control byte is let through in pieces. */
const MAX_SEGMENT = 4096

// Parser states.
const TEXT = 0
const ESCAPE = 1 // after ESC
const ESC_INTER = 2 // ESC + intermediate bytes, e.g. ESC ( B
const CSI = 3 // ESC [ … final
const STRING = 4 // OSC / DCS / APC / PM / SOS: until BEL or ESC \
const STRING_ESC = 5 // ESC inside a string (maybe ST)

const TAB = 0x09
const ALT_SCREEN = new Set(['47', '1047', '1049'])

export interface HighlightColors {
  ip: string
  bad: string
  good: string
  warn: string
}

type Kind = keyof HighlightColors | 'none'

// A word may not run into letters, digits, "_" or "-" on either side ("shutdown", "set-up").
const B = '(?<![\\w-])'
const E = '(?![\\w-])'

/** In priority order: at the same position the first rule that matches wins. */
const RULES: { kind: Kind; re: string; keyword: boolean; check?: (s: string) => boolean }[] = [
  {
    kind: 'ip',
    // Not "v1.2.3.4", "11.2.3.4.5" or "1.2.3.4/245"; a full stop after it is fine.
    re: '(?<![\\w.])\\d{1,3}(?:\\.\\d{1,3}){3}(?:/\\d{1,2})?(?!\\w|\\.\\d|/\\d)',
    keyword: false,
    check: (s) => {
      const [addr, prefix] = s.split('/')
      return addr.split('.').every((o) => Number(o) <= 255) && (prefix === undefined || Number(prefix) <= 32)
    }
  },
  // Error counters: only a count above zero is news.
  { kind: 'bad', re: `(?<![\\w.])[1-9]\\d*\\s+(?:input errors|output errors|CRC)${E}`, keyword: true },
  { kind: 'none', re: `(?<![\\w.])0+\\s+(?:input errors|output errors|CRC)${E}`, keyword: true },
  { kind: 'warn', re: `${B}administratively\\s+down${E}`, keyword: true },
  { kind: 'bad', re: `${B}(?:up|down)/down${E}`, keyword: true },
  { kind: 'good', re: `${B}up/up${E}`, keyword: true },
  { kind: 'bad', re: `${B}err-disabled${E}`, keyword: true },
  { kind: 'bad', re: '%\\s*(?:invalid input(?: detected)?|incomplete command|ambiguous command)', keyword: true },
  { kind: 'bad', re: `${B}(?:down|failed|failure|error|unreachable|timed\\s+out|refused|denied)${E}`, keyword: true },
  // OSPF's FULL in capitals only, not the word "full".
  { kind: 'good', re: `${B}(?:up|connected|established|full)${E}`, keyword: true, check: (s) => s.toLowerCase() !== 'full' || s === 'FULL' },
  { kind: 'warn', re: `${B}(?:notconnect|warning|half-duplex)${E}`, keyword: true }
]

/** IPv4 addresses (with an optional /prefix) in one line of text, as [start, end) offsets. */
export function findIps(text: string): [number, number][] {
  const rule = RULES[0]
  const re = new RegExp(rule.re, 'g')
  const out: [number, number][] = []
  for (let m = re.exec(text); m; m = re.exec(text)) if (rule.check!(m[0])) out.push([m.index, m.index + m[0].length])
  return out
}

/** What a tail held back could still grow into ("#" = digits, " " = any spaces). */
const PREFIXES = [
  'up/up',
  'up/down',
  'down/down',
  'administratively down',
  'err-disabled',
  '% invalid input detected',
  '% incomplete command',
  '% ambiguous command',
  'failed',
  'failure',
  'error',
  'unreachable',
  'timed out',
  'refused',
  'denied',
  'connected',
  'established',
  'full',
  'notconnect',
  'warning',
  'half-duplex',
  '# input errors',
  '# output errors',
  '# crc'
]

const isDigit = (c: string): boolean => c >= '0' && c <= '9'
const isSpace = (c: string): boolean => c === ' ' || c === '\t'
const isWord = (c: string): boolean => /[\w-]/.test(c)

/** Whether `tail` (lower case) could be the start of something matching `tpl`. */
function couldBecome(tail: string, tpl: string): boolean {
  let i = 0
  for (let j = 0; i < tail.length; j++) {
    if (j >= tpl.length) return false
    const t = tpl[j]
    if (t === '#' || t === ' ') {
      const ok = t === '#' ? isDigit : isSpace
      if (!ok(tail[i])) return false
      while (i < tail.length && ok(tail[i])) i++
    } else if (tail[i++] !== t) return false
  }
  return true
}

function mayGrow(tail: string, keywords: boolean): boolean {
  // An address (or its start): digits, dots and a /prefix.
  if (/^\d[\d./]*$/.test(tail) && tail.length <= 19) return true
  if (!keywords) return false
  const t = tail.toLowerCase()
  return PREFIXES.some((p) => couldBecome(t, p))
}

function buildMatcher(keywords: boolean): { re: RegExp; rules: typeof RULES } {
  const rules = RULES.filter((r) => keywords || !r.keyword)
  return { re: new RegExp(rules.map((r) => `(${r.re})`).join('|'), 'gi'), rules }
}

const bytes = (s: string): number[] => [...new TextEncoder().encode(s)]
/** One char per byte, so string indices are byte offsets; every pattern is ASCII. */
function latin1(b: number[], from = 0, to = b.length): string {
  let s = ''
  for (let i = from; i < to; i++) s += String.fromCharCode(b[i])
  return s
}

function sgrColor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `38;2;${r};${g};${b}`
}

export class Highlighter {
  private state = TEXT
  private csi = ''
  /** The remote has set a foreground colour or inverse video; leave its text alone. */
  private fg = false
  private inverse = false
  private bold = false
  private altScreen = false
  /** Last text byte emitted, for the left boundary of the next segment. */
  private prev = 0x20
  /** Plain text since the last control byte, not yet written. */
  private seg: number[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastPush = 0
  private keywords: boolean
  private matcher: ReturnType<typeof buildMatcher>
  private readonly on: Record<Exclude<Kind, 'none'>, string>

  constructor(
    colors: HighlightColors,
    private readonly write: (data: Uint8Array) => void,
    keywords = true
  ) {
    this.on = { ip: sgrColor(colors.ip), bad: sgrColor(colors.bad), good: sgrColor(colors.good), warn: sgrColor(colors.warn) }
    this.keywords = keywords
    this.matcher = buildMatcher(keywords)
  }

  /** Turn keyword colours on or off for output from now on (addresses are always coloured). */
  setKeywords(on: boolean): void {
    if (on === this.keywords) return
    this.keywords = on
    this.matcher = buildMatcher(on)
  }

  /** Forget remote colour/screen state, e.g. for a fresh connection. */
  reset(): void {
    this.flushHeld()
    this.state = TEXT
    this.csi = ''
    this.fg = false
    this.inverse = false
    this.bold = false
    this.altScreen = false
    this.prev = 0x20
  }

  dispose(): void {
    clearTimeout(this.timer)
  }

  push(data: Uint8Array): void {
    clearTimeout(this.timer)
    const now = performance.now()
    const streaming = data.length > ECHO_BYTES || now - this.lastPush < BURST_GAP_MS
    this.lastPush = now
    const out: number[] = []
    for (let i = 0; i < data.length; i++) this.step(data[i], out)
    if (this.seg.length) this.emitSegment(out, streaming ? this.holdFrom() : this.seg.length)
    if (out.length) this.write(Uint8Array.from(out))
    if (this.seg.length) this.timer = setTimeout(() => this.flushHeld(), HOLD_MS)
  }

  private flushHeld(): void {
    clearTimeout(this.timer)
    if (!this.seg.length) return
    const out: number[] = []
    this.emitSegment(out, this.seg.length)
    this.write(Uint8Array.from(out))
  }

  /** Where the tail that may still grow into a match starts (seg.length = hold nothing). */
  private holdFrom(): number {
    const s = this.seg
    for (let p = Math.max(0, s.length - MAX_HOLD); p < s.length; p++) {
      const before = p === 0 ? this.prev : s[p - 1]
      // Only from the start of a word, an address or a "%" message.
      if (isWord(String.fromCharCode(before)) || isSpace(String.fromCharCode(s[p]))) continue
      if (mayGrow(latin1(s, p), this.keywords)) return p
    }
    return s.length
  }

  /** Write seg[0, end) with colours added and keep the rest; a match never gets cut in two. */
  private emitSegment(out: number[], end: number): void {
    const s = this.seg
    const plain = this.fg || this.inverse || this.altScreen
    let at = 0
    if (!plain) {
      // The byte before the segment gives the lookbehinds their context.
      const text = String.fromCharCode(this.prev) + latin1(s)
      const { re, rules } = this.matcher
      re.lastIndex = 1
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const from = m.index - 1
        const to = from + m[0].length
        if (to > end) {
          // Matched across the cut: hold it back whole.
          if (from < end) end = from
          break
        }
        const rule = rules[m.slice(1).findIndex((g) => g !== undefined)]
        if (rule.kind === 'none' || (rule.check && !rule.check(m[0]))) continue
        for (let i = at; i < from; i++) out.push(s[i])
        const bold = rule.kind === 'good' && !this.bold
        out.push(...bytes(`\x1b[${bold ? '1;' : ''}${this.on[rule.kind]}m`))
        for (let i = from; i < to; i++) out.push(s[i])
        out.push(...bytes(bold ? '\x1b[22;39m' : '\x1b[39m'))
        at = to
      }
    }
    for (let i = at; i < end; i++) out.push(s[i])
    if (end > 0) this.prev = s[end - 1]
    this.seg = s.slice(end)
  }

  private step(b: number, out: number[]): void {
    switch (this.state) {
      case TEXT:
        if ((b >= 0x20 && b !== 0x7f) || b === TAB) {
          this.seg.push(b)
          if (this.seg.length >= MAX_SEGMENT) this.emitSegment(out, this.seg.length)
          return
        }
        if (this.seg.length) this.emitSegment(out, this.seg.length)
        if (b === ESC) this.state = ESCAPE
        out.push(b)
        this.prev = b
        return
      case ESCAPE:
        out.push(b)
        if (b === 0x5b) {
          this.state = CSI
          this.csi = ''
        } else if (b === 0x5d || b === 0x50 || b === 0x58 || b === 0x5e || b === 0x5f) this.state = STRING
        else if (b >= 0x20 && b <= 0x2f) this.state = ESC_INTER
        else this.state = TEXT
        return
      case ESC_INTER:
        out.push(b)
        if (b < 0x20 || b > 0x2f) this.state = TEXT
        return
      case CSI:
        out.push(b)
        if (b >= 0x40 && b <= 0x7e) {
          this.onCsi(this.csi, b)
          this.state = TEXT
        } else this.csi += String.fromCharCode(b)
        return
      case STRING:
        out.push(b)
        if (b === 0x07) this.state = TEXT
        else if (b === ESC) this.state = STRING_ESC
        return
      case STRING_ESC:
        out.push(b)
        this.state = b === 0x5c ? TEXT : STRING
        return
    }
  }

  private onCsi(params: string, final: number): void {
    if (final === 0x6d /* m */) this.onSgr(params)
    else if ((final === 0x68 || final === 0x6c) /* h / l */ && params.startsWith('?')) {
      if (params.slice(1).split(';').some((p) => ALT_SCREEN.has(p))) this.altScreen = final === 0x68
    }
  }

  private onSgr(params: string): void {
    const ps = params === '' ? ['0'] : params.split(/[;:]/)
    for (let i = 0; i < ps.length; i++) {
      const n = ps[i] === '' ? 0 : Number(ps[i])
      if (n === 0) this.fg = this.inverse = this.bold = false
      else if (n === 1) this.bold = true
      else if (n === 22) this.bold = false
      else if (n === 39) this.fg = false
      else if (n === 7) this.inverse = true
      else if (n === 27) this.inverse = false
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) this.fg = true
      else if (n === 38 || n === 48) {
        if (n === 38) this.fg = true
        // Skip the colour's arguments: 5;idx or 2;r;g;b.
        i += ps[i + 1] === '5' ? 2 : ps[i + 1] === '2' ? 4 : 0
      }
    }
  }
}
