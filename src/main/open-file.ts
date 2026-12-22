import fs from 'node:fs/promises'
import path from 'node:path'
import type { OpenedFile } from '../shared/types'
import { toPlainText } from './session-io'

// Text files (configs, logs, notes…) shown read-only in a terminal-style tab.

const MAX_BYTES = 5 * 1024 * 1024
/** Every line costs terminal memory, however short it is. */
const MAX_LINES = 200_000

/** Text of a file, or undefined when it is not text. */
function decode(buf: Buffer): string | undefined {
  // UTF-16 text is full of zero bytes: look for its byte order mark before calling those binary.
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf)
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf)
  if (buf.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    // Older Windows files in Thai; plain ASCII reads the same in it.
    return new TextDecoder('windows-874').decode(buf)
  }
}

/** Printable text only: a captured log may hold codes that would clear or switch the screen. */
function clean(text: string): string {
  // Consoles often end lines with \r\r\n; very old Mac files with \r alone.
  const lines = text.replace(/\r+\n/g, '\n')
  return toPlainText(lines.includes('\n') ? lines : lines.replace(/\r/g, '\n')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
}

/** Throws an Error with a message for the user when the file can't be shown. */
export async function readTextFile(file: string): Promise<OpenedFile> {
  const { size } = await fs.stat(file)
  if (size > MAX_BYTES) throw new Error(`It is too large (${(size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_BYTES / 1024 / 1024} MB).`)
  const raw = decode(await fs.readFile(file))
  if (raw === undefined) throw new Error('It is not a text file.')
  const text = clean(raw)
  if (text.split('\n').length > MAX_LINES) throw new Error(`It has too many lines (the limit is ${MAX_LINES.toLocaleString('en-US')}).`)
  return { path: file, name: path.basename(file), text }
}
