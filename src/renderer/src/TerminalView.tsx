import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { isSameCable } from '../../shared/serial-ports'
import type { OpenedFile, SerialSettings, SessionStatus } from '../../shared/types'
import { Modal } from './dialogs'
import { fadeClass, useScrollEdges } from './scrollEdges'
import { IconBroadcast, IconLogs, IconMaximize, IconSplit } from './icons'
import { findIps, Highlighter, type HighlightColors } from './highlight'
import { fontStack, type TermFont } from './font'
import type { Rect } from './layout'

/** Terminal palette: one soft green for text, magenta for IPv4 addresses, on deep navy. */
const BACKGROUND = '#141728'
const TEXT_COLOR = '#3ccf6e'
/** Addresses; with keywords on, red = down/errors, bold neon green = up, yellow = off on purpose or a warning. */
const HIGHLIGHT: HighlightColors = { ip: '#e2479f', bad: '#ff5c57', good: '#00ff66', warn: '#f3c94a' }

/** Pause between lines for "Paste line by line", so slow consoles and device buffers keep up. */
const LINE_DELAY_MS = 150
/** A file goes to the terminal in pieces of this size. */
const FILE_CHUNK = 64 * 1024
/** Matches highlighted at once; the count shows "1000+" beyond that. */
const HIGHLIGHT_LIMIT = 1000

export interface Tab {
  sessionId: string
  hostId: string
  title: string
  secret?: string
  status: SessionStatus
  /** Serial console tab; `serial` is only set for quick port sessions. Local = shell on this Mac.
   *  File = a text file shown read-only; it has no session and its status is always ready. */
  kind?: 'ssh' | 'serial' | 'local' | 'file'
  /** File tab: its text and where it came from. */
  file?: OpenedFile
  serial?: SerialSettings
  /** Quick serial session that writes a session log. */
  log?: boolean
  /** e.g. "cu.usbserial-A10K · 9600 8N1", shown when connected. */
  detail?: string
  /** Console cable was pulled: reconnect by itself when it comes back (cleared once connected). */
  waitingForCable?: boolean
  /** Local shell: typed once it starts, e.g. "ping 10.1.1.1". */
  startCommand?: string
  /** Text size of this pane alone (⌘+ / ⌘−); unset = the size all panes use. */
  fontSize?: number
}

/** Commands from the menu, sent to the focused pane. */
export interface PaneHandle {
  find(): void
  findNext(): void
  findPrevious(): void
  /** Give the terminal keyboard focus again (after a button took it). */
  focus(): void
  /** The selected text, or (nothing selected) everything in the scrollback, as plain text. */
  output(): { text: string; selection: boolean }
}

interface Props {
  tab: Tab
  /** Its tab is the one shown. */
  visible: boolean
  /** Receives keyboard input and menu commands. */
  focused: boolean
  /** Shares its tab with other panes: show a header. */
  split: boolean
  /** Shown alone over its tab. */
  zoomed: boolean
  rect: Rect
  font: TermFont
  /** Colour status words such as down, up and err-disabled. */
  keywords: boolean
  /** Send input; `typed` = the user's own keys or paste (not the terminal's automatic replies). */
  onInput: (data: string, typed: boolean) => void
  /** Broadcast in its tab: undefined = off; else whether this pane takes part and how many panes get its typing. */
  broadcast?: { included: boolean; panes: number }
  onToggleBroadcast: () => void
  /** Right-click on an IP address in the output (without a /prefix), at window point x, y. */
  onIpMenu: (ip: string, x: number, y: number) => void
  onFocus: () => void
  onClose: () => void
  onMoveToTab: () => void
  /** Open the split picker for this pane, hanging from `anchor`. */
  onSplit: (anchor: HTMLElement) => void
  onZoom: () => void
  /** Pointer down on the header: the pane may be dragged to another place. */
  onDragStart: (e: React.PointerEvent) => void
  register: (sessionId: string, handle: PaneHandle | null) => void
  /** Console tab: the cable it uses (quick session or saved host), to reconnect when it is plugged back in. */
  cable?: SerialSettings
}

const searchDecorations: ISearchOptions['decorations'] = {
  matchBackground: '#3b4261',
  matchOverviewRuler: '#7aa2f7',
  activeMatchBackground: '#e0af68',
  activeMatchColorOverviewRuler: '#e0af68'
}

/** A dropped SSH session tries again after these many seconds, then every 15 s, for up to 15 minutes. */
const RETRY_DELAYS_S = [3, 5, 10]
const RETRY_EVERY_S = 15
const RETRY_FOR_MS = 15 * 60_000

/** Wait after a cable reappears before opening it, so the device finishes enumerating. */
const REPLUG_DELAY_MS = 500

/** Text split into the lines it would send; one entry = a single line. */
function pasteLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
}

export default function TerminalView({ tab, visible, focused, split, zoomed, rect, font, keywords, onInput, broadcast, onToggleBroadcast, onIpMenu, onFocus, onClose, onMoveToTab, onSplit, onZoom, onDragStart, register, cable }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const highlighterRef = useRef<Highlighter | null>(null)
  // Latest callback for the handlers set up once on mount.
  const onInputRef = useRef(onInput)
  onInputRef.current = onInput
  const onIpMenuRef = useRef(onIpMenu)
  onIpMenuRef.current = onIpMenu
  const startSent = useRef(false)
  /** Set just before onData fires for the user's own keys or paste (not the terminal's automatic replies). */
  const typing = useRef(false)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const statusRef = useRef<SessionStatus>(tab.status)
  statusRef.current = tab.status
  const secretRef = useRef(tab.secret)
  secretRef.current = tab.secret
  const prevState = useRef(tab.status.state)
  /** Reconnecting by itself after a dropped SSH session. */
  const retry = useRef<{ active: boolean; attempt: number; since: number; timer?: ReturnType<typeof setTimeout> }>({
    active: false,
    attempt: 0,
    since: 0
  })
  const reconnectRef = useRef<() => void>(() => {})
  const cableRef = useRef(cable)
  cableRef.current = cable
  const waitingForCable = useRef(!!tab.waitingForCable)
  waitingForCable.current = !!tab.waitingForCable
  const alive = useRef(true)

  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [results, setResults] = useState<{ index: number; count: number } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<string | null>(null)
  // "Paste line by line" in progress; its Stop button sets stopFeed.
  const [feeding, setFeeding] = useState<{ sent: number; total: number } | null>(null)
  const stopFeed = useRef(false)

  const searchOpts = (incremental = false): ISearchOptions => ({ caseSensitive, incremental, decorations: searchDecorations })
  const findNext = (incremental = false): void => {
    if (query) searchRef.current?.findNext(query, searchOpts(incremental))
  }
  const findPrevious = (): void => {
    if (query) searchRef.current?.findPrevious(query, searchOpts())
  }
  const openFind = (): void => {
    setFindOpen(true)
    // Already open: just select the text to type over it.
    requestAnimationFrame(() => findInput.current?.select())
  }
  const closeFind = (): void => {
    setFindOpen(false)
    setResults(null)
    searchRef.current?.clearDecorations()
    termRef.current?.focus()
  }

  // Menu commands read the latest query through this ref.
  const handle = useRef<Omit<PaneHandle, 'focus' | 'output'>>(null!)
  handle.current = {
    find: openFind,
    findNext: () => (findOpen ? findNext() : openFind()),
    findPrevious: () => (findOpen ? findPrevious() : openFind())
  }

  useEffect(() => {
    const { file } = tab
    // ⌘-click opens a link, so selecting text never launches the browser.
    // window.open is limited to http(s) links by the main process.
    const openLink = (e: MouseEvent, uri: string): void => {
      if (e.metaKey || e.ctrlKey) window.open(uri)
    }
    const term = new Terminal({
      // Links a program marks itself (OSC 8). xterm's own handler opens a blank window first, which is refused here.
      linkHandler: { activate: openLink },
      fontFamily: fontStack(font.family),
      fontSize: font.size,
      cursorBlink: !file,
      cursorInactiveStyle: file ? 'none' : 'outline',
      disableStdin: !!file,
      scrollOnUserInput: !file,
      // A file is kept whole, with room for its long lines to wrap in a narrow pane.
      scrollback: file ? file.text.split('\n').length + Math.ceil(file.text.length / 20) : 20000,
      macOptionIsMeta: true,
      // Search highlights use the decoration API.
      allowProposedApi: true,
      theme: {
        background: BACKGROUND,
        foreground: TEXT_COLOR,
        cursor: TEXT_COLOR,
        cursorAccent: BACKGROUND,
        // Text green, see-through; shaped into a thin pill in styles.css.
        scrollbarSliderBackground: 'rgba(60, 207, 110, 0.25)',
        scrollbarSliderHoverBackground: 'rgba(60, 207, 110, 0.45)',
        scrollbarSliderActiveBackground: 'rgba(60, 207, 110, 0.6)',
        selectionBackground: '#3b4261'
      }
    })
    const fit = new FitAddon()
    const search = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT })
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new WebLinksAddon(openLink))
    term.open(el.current!)
    fit.fit()
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search
    const resultsSub = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResults({ index: resultIndex, count: resultCount })
    )

    const { sessionId } = tab
    register(sessionId, {
      find: () => handle.current.find(),
      findNext: () => handle.current.findNext(),
      findPrevious: () => handle.current.findPrevious(),
      focus: () => term.focus(),
      output: () => {
        const selected = term.getSelection()
        if (selected) return { text: selected, selection: true }
        // Lines wrapped by the terminal's width join back into one.
        const buf = term.buffer.normal
        const lines: string[] = []
        for (let i = 0; i < buf.length; i++) {
          const line = buf.getLine(i)
          if (!line) continue
          const text = line.translateToString(true)
          if (line.isWrapped && lines.length) lines[lines.length - 1] += text
          else lines.push(text)
        }
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
        return { text: lines.join('\n') + '\n', selection: false }
      }
    })
    const ips = new Highlighter(HIGHLIGHT, (data) => term.write(data), keywords)
    highlighterRef.current = ips
    const offData = window.shell.onData((id, data) => {
      if (id === sessionId) ips.push(data)
    })

    const connect = (secret?: string): void => {
      ips.reset()
      if (tab.kind !== 'local') term.write(`\x1b[90mConnecting to ${tab.title}…\x1b[0m\r\n`)
      window.shell
        .connect({ sessionId, hostId: tab.hostId, secret, serial: tab.serial, log: tab.log, rows: term.rows, cols: term.cols })
        .catch((err: Error) => {
          const msg = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          statusRef.current = { state: 'closed', error: msg }
          prevState.current = 'closed'
          term.write(`\r\n\x1b[31m${msg}\x1b[0m\r\n\x1b[90mPress Enter to retry.\x1b[0m\r\n`)
        })
    }

    reconnectRef.current = () => connect(secretRef.current)

    let replug: ReturnType<typeof setTimeout> | undefined
    const offPorts = window.shell.onSerialPorts((_ports, added) => {
      const c = cableRef.current
      if (!waitingForCable.current || !c || statusRef.current.state !== 'closed' || !added.some((p) => isSameCable(c, p))) return
      clearTimeout(replug)
      replug = setTimeout(() => {
        if (!alive.current || !waitingForCable.current || statusRef.current.state !== 'closed') return
        term.write(`\x1b[90mConsole cable is back.\x1b[0m\r\n`)
        connect(secretRef.current)
      }, REPLUG_DELAY_MS)
    })

    const inputSub = term.onData((data) => {
      if (statusRef.current.state === 'closed') {
        const r = retry.current
        // Reuse a password typed for this tab (not saved) on reconnect.
        if (data === '\r') {
          clearTimeout(r.timer)
          connect(secretRef.current)
        } else if (data === '\x1b' && r.active) {
          clearTimeout(r.timer)
          r.active = false
          term.write(`\x1b[90mStopped reconnecting. Press Enter to reconnect.\x1b[0m\r\n`)
        }
        return
      }
      const typed = typing.current
      typing.current = false
      // Mouse reports (clicks in vim, htop…) belong to this pane only.
      onInputRef.current(data, typed && !/^\x1b\[(?:M|<)/.test(data))
    })
    const resizeSub = term.onResize(({ rows, cols }) => !file && window.shell.resize(sessionId, rows, cols))

    // Several lines pasted at once run as commands on the device: confirm first.
    const onPaste = (e: ClipboardEvent): void => {
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (file || statusRef.current.state !== 'ready' || pasteLines(text).length < 2) return
      e.preventDefault()
      e.stopImmediatePropagation()
      setPending(text)
    }
    el.current!.addEventListener('paste', onPaste, true)

    /** The address shown at a window point, if any: the cell under it, from the screen's size in cells. */
    const ipAt = (x: number, y: number): string | undefined => {
      const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
      if (!screen || !screen.width || !screen.height) return undefined
      const col = Math.floor(((x - screen.left) / screen.width) * term.cols)
      const row = Math.floor(((y - screen.top) / screen.height) * term.rows)
      if (col < 0 || col >= term.cols || row < 0 || row >= term.rows) return undefined
      const buf = term.buffer.active
      const line = buf.getLine(buf.viewportY + row)
      if (!line) return undefined
      // Text of the row with the column each character sits in (wide characters take two).
      let text = ''
      const colOf: number[] = []
      for (let c = 0; c < term.cols; c++) {
        const cell = line.getCell(c)
        if (!cell || cell.getWidth() === 0) continue
        const chars = cell.getChars() || ' '
        for (const ch of chars) {
          text += ch
          colOf.push(c)
        }
      }
      const hit = findIps(text).find(([from, to]) => colOf[from] <= col && col <= colOf[to - 1])
      return hit && text.slice(hit[0], hit[1]).split('/')[0]
    }
    const onContextMenu = (e: MouseEvent): void => {
      const ip = ipAt(e.clientX, e.clientY)
      if (!ip) return
      e.preventDefault()
      e.stopPropagation()
      onIpMenuRef.current(ip, e.clientX, e.clientY)
    }
    el.current!.addEventListener('contextmenu', onContextMenu, true)
    // xterm flags its own user input right before onData; it has no public API for it.
    const core = (term as unknown as { _core?: { coreService?: { onUserInput?: (cb: () => void) => { dispose(): void } } } })._core
    const userInputSub = core?.coreService?.onUserInput?.(() => (typing.current = true))

    const ro = new ResizeObserver(() => {
      if (el.current && el.current.offsetParent !== null) fit.fit()
    })
    ro.observe(el.current!)

    if (file) {
      // Keys move through the file, like a pager.
      term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown' || e.metaKey || e.ctrlKey || e.altKey) return true
        if (e.key === 'ArrowUp') term.scrollLines(-1)
        else if (e.key === 'ArrowDown') term.scrollLines(1)
        else if (e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) term.scrollPages(-1)
        else if (e.key === 'PageDown' || e.key === ' ') term.scrollPages(1)
        else if (e.key === 'Home') term.scrollToTop()
        else if (e.key === 'End') term.scrollToBottom()
        else return true
        e.preventDefault()
        return false
      })
      term.write('\x1b[?25l') // no cursor
      const bytes = new TextEncoder().encode(file.text.replace(/\n$/, '').replace(/\n/g, '\r\n'))
      for (let i = 0; i < bytes.length; i += FILE_CHUNK) ips.push(bytes.subarray(i, i + FILE_CHUNK))
      ips.reset() // writes out what it still holds back
      // Start at the top. xterm can only scroll once the pane has been drawn (a file opened together
      // with others stays hidden until its tab is shown), so check after each draw until it is there.
      term.write('', () => {
        let tries = 0
        const sub = term.onRender(() =>
          requestAnimationFrame(() => {
            if (!alive.current) return
            if (term.buffer.active.viewportY === 0 || ++tries > 60) sub.dispose()
            else term.scrollToTop()
          })
        )
        term.refresh(0, term.rows - 1)
      })
    } else connect(tab.secret)

    const node = el.current!
    return () => {
      alive.current = false
      register(sessionId, null)
      ro.disconnect()
      node.removeEventListener('paste', onPaste, true)
      node.removeEventListener('contextmenu', onContextMenu, true)
      userInputSub?.dispose()
      offData()
      offPorts()
      clearTimeout(replug)
      clearTimeout(retry.current.timer)
      ips.dispose()
      inputSub.dispose()
      resizeSub.dispose()
      resultsSub.dispose()
      if (!file) window.shell.close(sessionId)
      term.dispose()
    }
    // A tab connects exactly once on mount; reconnects are driven by Enter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Print disconnect reason inside the terminal.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const s = tab.status
    const r = retry.current
    // A dropped SSH session (device reboot, network) reconnects by itself; a rejected login stops it.
    if (s.state === 'closed' && prevState.current !== 'closed' && tab.kind === 'ssh' && (s.dropped || r.active)) {
      const reason = s.error ? `: ${s.error}` : ''
      if (s.error && /did not accept the login/.test(s.error)) {
        r.active = false
        term.write(`\r\n\x1b[33mDisconnected${reason}\x1b[0m\r\n\x1b[90mPress Enter to reconnect.\x1b[0m\r\n`)
      } else {
        if (!r.active) {
          Object.assign(r, { active: true, attempt: 0, since: Date.now() })
          term.write(`\r\n\x1b[33mConnection lost${reason}\x1b[0m\r\n`)
        } else term.write(`\x1b[90mAttempt ${r.attempt} failed${reason}\x1b[0m\r\n`)
        if (Date.now() - r.since > RETRY_FOR_MS) {
          r.active = false
          term.write(`\x1b[33mGave up reconnecting after ${RETRY_FOR_MS / 60_000} minutes.\x1b[0m \x1b[90mPress Enter to reconnect.\x1b[0m\r\n`)
        } else {
          const delay = RETRY_DELAYS_S[r.attempt] ?? RETRY_EVERY_S
          r.attempt++
          term.write(`\x1b[90mReconnecting in ${delay} s (attempt ${r.attempt}) — Enter: now · Esc: stop\x1b[0m\r\n`)
          clearTimeout(r.timer)
          r.timer = setTimeout(() => {
            if (r.active && statusRef.current.state === 'closed') reconnectRef.current()
          }, delay * 1000)
        }
      }
      setPending(null)
    } else if (s.state === 'closed' && prevState.current !== 'closed') {
      const reason = s.error ? `: ${s.error}` : ''
      const ended = tab.kind === 'local' ? 'Shell ended' : 'Disconnected'
      const again = tab.kind === 'local' ? 'start a new shell' : 'reconnect'
      const hint = waitingForCable.current
        ? 'Reconnects by itself when the cable is plugged back in (or the device finishes rebooting). Press Enter to retry now.'
        : `Press Enter to ${again}.`
      term.write(`\r\n\x1b[33m${ended}${reason}\x1b[0m\r\n\x1b[90m${hint}\x1b[0m\r\n`)
      setPending(null)
    }
    if (s.state === 'ready' && r.active) {
      clearTimeout(r.timer)
      r.active = false
      term.write(`\x1b[32mReconnected.\x1b[0m\r\n`)
    }
    // A local shell opened for a command (e.g. Ping from the address menu) types it once.
    if (s.state === 'ready' && tab.kind === 'local' && tab.startCommand && !startSent.current) {
      startSent.current = true
      window.shell.write(tab.sessionId, tab.startCommand + '\r')
    }
    if (s.state === 'ready' && tab.kind === 'serial') {
      // Consoles stay silent until they get a keypress.
      term.write(`\x1b[90mConnected to ${tab.detail ?? 'console port'} — press Enter if nothing appears. ⌘B sends Break.\x1b[0m\r\n`)
    }
    if (s.state === 'ready' && visible && focused && !findOpen) term.focus()
    prevState.current = s.state
  }, [tab.status])

  useEffect(() => {
    if (visible) fitRef.current?.fit()
    if (visible && focused && !findOpen) termRef.current?.focus()
  }, [visible, focused])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontFamily = fontStack(font.family)
    term.options.fontSize = font.size
    if (visible) fitRef.current?.fit()
  }, [font.family, font.size])

  // New output only; what is on screen keeps its colours.
  useEffect(() => highlighterRef.current?.setKeywords(keywords), [keywords])

  // Re-run the search as the text or options change.
  useEffect(() => {
    if (!findOpen) return
    // Start over: the addon keeps its last matches when only the options change.
    searchRef.current?.clearDecorations()
    if (query) findNext(true)
    else setResults(null)
  }, [query, caseSensitive, findOpen])

  const cancelPaste = (): void => {
    setPending(null)
    termRef.current?.focus()
  }

  const paste = (lineByLine: boolean): void => {
    const text = pending
    setPending(null)
    termRef.current?.focus()
    if (text === null) return
    // term.paste goes through xterm's user input, so it is broadcast like typing.
    if (!lineByLine) return termRef.current?.paste(text)
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const total = lines[lines.length - 1] ? lines.length : lines.length - 1
    stopFeed.current = false
    setFeeding({ sent: 0, total })
    void (async () => {
      for (let i = 0; i < total; i++) {
        if (!alive.current || stopFeed.current || statusRef.current.state !== 'ready') break
        const last = i === lines.length - 1
        onInputRef.current(last ? lines[i] : lines[i] + '\r', true)
        setFeeding({ sent: i + 1, total })
        if (i < total - 1) await new Promise((r) => setTimeout(r, LINE_DELAY_MS))
      }
      if (alive.current) setFeeding(null)
    })()
  }

  const total = results && (results.count >= HIGHLIGHT_LIMIT ? `${HIGHLIGHT_LIMIT}+` : String(results.count))
  const count = !results ? '' : results.count === 0 ? 'No results' : results.index < 0 ? `${total} found` : `${results.index + 1}/${total}`
  const pendingLines = pending === null ? [] : pasteLines(pending)
  const s = tab.status

  return (
    <div
      className={`pane ${focused ? 'focused' : ''} ${split ? 'split' : ''} ${zoomed ? 'zoomed' : ''} ${broadcast?.included ? 'broadcast' : ''}`}
      data-session={tab.sessionId}
      hidden={!visible}
      style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
      onMouseDownCapture={() => !focused && onFocus()}
      onFocusCapture={() => !focused && onFocus()}
    >
      {split && (
        <div className="pane-header" title="Drag to move this pane" onPointerDown={onDragStart}>
          {tab.kind === 'file' ? <IconLogs size={12} /> : <span className={`dot ${s.state}`} />}
          <span className="pane-title">{tab.title}</span>
          {s.state === 'ready' && s.logFile && (
            <button className="rec" title={`Logging to ${s.logFile} — click to show in Finder`} onClick={() => s.logFile && window.shell.revealLog(s.logFile)}>
              REC
            </button>
          )}
          {broadcast && (
            <button
              className={`pane-btn broadcast-pane-btn ${broadcast.included ? 'on' : ''}`}
              title={broadcast.included ? 'Gets typing from the other panes: click to leave it out' : 'Left out of broadcast: click to include it'}
              aria-label="Broadcast to this pane"
              aria-pressed={broadcast.included}
              onClick={onToggleBroadcast}
            >
              <IconBroadcast size={13} />
            </button>
          )}
          <button className="pane-btn" title="Split this pane…" aria-label="Split pane" onClick={(e) => onSplit(e.currentTarget)}>
            <IconSplit size={13} />
          </button>
          <button
            className={`pane-btn ${zoomed ? 'on' : ''}`}
            title={zoomed ? 'Show all panes (⇧⌘↵)' : 'Zoom this pane (⇧⌘↵)'}
            aria-label={zoomed ? 'Show all panes' : 'Zoom pane'}
            aria-pressed={zoomed}
            onClick={onZoom}
          >
            <IconMaximize size={12} />
          </button>
          <button className="pane-btn" title="Move to its own tab" aria-label="Move to new tab" onClick={onMoveToTab}>
            ⇱
          </button>
          <button className="pane-btn" title="Close pane (⌘W)" aria-label="Close pane" onClick={onClose}>
            ✕
          </button>
        </div>
      )}
      <div className="pane-body">
        {/* The pane's padding shares the terminal background so the edges don't show a band. */}
        <div className="term-pane" ref={el} style={{ background: BACKGROUND }} />
        {findOpen && (
          <div className="find-bar" role="search">
            <input
              ref={findInput}
              autoFocus
              value={query}
              placeholder="Find"
              aria-label="Find in terminal"
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (e.shiftKey) findPrevious()
                  else findNext()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  closeFind()
                }
              }}
            />
            <span className="find-count">{count}</span>
            <button
              className={`find-btn ${caseSensitive ? 'on' : ''}`}
              title="Match case"
              aria-label="Match case"
              aria-pressed={caseSensitive}
              onClick={() => setCaseSensitive((c) => !c)}
            >
              Aa
            </button>
            <button className="find-btn" title="Previous (⇧↵)" aria-label="Previous match" onClick={findPrevious}>
              ↑
            </button>
            <button className="find-btn" title="Next (↵)" aria-label="Next match" onClick={() => findNext()}>
              ↓
            </button>
            <button className="find-btn" title="Close (Esc)" aria-label="Close find" onClick={closeFind}>
              ✕
            </button>
          </div>
        )}
      </div>
      {feeding && (
        <div className="paste-progress" role="status">
          Pasting line {feeding.sent} of {feeding.total}
          <button className="btn small" onClick={() => (stopFeed.current = true)}>
            Stop
          </button>
        </div>
      )}
      {pending !== null && (
        <Modal
          title={
            broadcast?.included && broadcast.panes > 1
              ? `Paste ${pendingLines.length} lines into ${broadcast.panes} panes?`
              : `Paste ${pendingLines.length} lines into ${tab.title}?`
          }
          onClose={cancelPaste}
          wide
        >
          <PasteConfirm lines={pendingLines} onCancel={cancelPaste} onPaste={paste} />
        </Modal>
      )}
    </div>
  )
}

/** Preview rows rendered at most; a paste beyond that is still sent in full. */
const PREVIEW_MAX = 5000

function PasteConfirm({ lines, onCancel, onPaste }: { lines: string[]; onCancel: () => void; onPaste: (lineByLine: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(ref, 'y')
  const actions = useRef<HTMLDivElement>(null)
  const shown = lines.slice(0, PREVIEW_MAX)
  // ← / → step through the buttons, so ⌘V, arrows and Enter pastes without the mouse.
  const stepButtons = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const buttons = [...(actions.current?.querySelectorAll('button') ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = at < 0 ? 0 : Math.max(0, Math.min(buttons.length - 1, at + (e.key === 'ArrowRight' ? 1 : -1)))
    buttons[next]?.focus()
    e.preventDefault()
  }
  return (
    <div className="form" onKeyDown={stepButtons}>
      <p className="muted">Each line runs as a command on the device. Scroll to check every line before pasting.</p>
      <div
        ref={ref}
        className={`paste-preview scroll-fade scroll-fade-y${fadeClass(edges)}`}
        style={{ ['--gutter' as string]: `${String(lines.length).length}ch` }}
        tabIndex={0}
        aria-label={`${lines.length} lines to paste`}
      >
        {shown.map((l, i) => (
          <div key={i} className="paste-line" data-n={i + 1}>
            {l || ' '}
          </div>
        ))}
        {lines.length > shown.length && <div className="paste-more">… {lines.length - shown.length} more lines not shown</div>}
      </div>
      <div className="actions paste-actions" ref={actions}>
        <button className="btn" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="btn" onClick={() => onPaste(true)} title={`Send one line every ${LINE_DELAY_MS} ms, for slow consoles`}>
          Paste line by line
        </button>
        <button className="btn primary" onClick={() => onPaste(false)}>
          Paste
        </button>
      </div>
    </div>
  )
}
