// Time stamps for session logs: "[2026-12-11 02:14:07] " in front of every line,
// Mac local time when the line started to arrive. Kept free of Electron so tests can load it.

const pad = (n: number): string => String(n).padStart(2, '0')

export function stampOf(d: Date): string {
  return `[${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}] `
}

/** For log file names: "2026-12-11-02-14-07", Mac local time like the lines inside. */
export function fileStampOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

/**
 * Adds a stamp at the start of each line of plain text arriving in pieces. A line that
 * arrives over several chunks is stamped once; blank lines stay blank.
 */
export function lineStamper(now: () => Date = () => new Date()): (text: string) => string {
  let atLineStart = true
  return (text) => {
    if (!text) return text
    const stamp = stampOf(now())
    const lines = text.split('\n')
    let out = ''
    lines.forEach((line, i) => {
      if (line) {
        if (atLineStart) out += stamp
        out += line
        atLineStart = false
      }
      if (i < lines.length - 1) {
        out += '\n'
        atLineStart = true
      }
    })
    return out
  }
}
