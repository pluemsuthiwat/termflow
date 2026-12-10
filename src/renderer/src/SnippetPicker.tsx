import { useEffect, useMemo, useRef, useState } from 'react'
import type { Snippet } from '../../shared/types'
import { errorText } from './dialogs'
import { IconPlus } from './icons'
import { fadeClass, useScrollEdges } from './scrollEdges'

interface Props {
  /** Button the picker hangs from. */
  anchor: DOMRect
  /** Where the snippet goes, e.g. "core-sw-01" or "3 panes (broadcast)". */
  target: string
  onSend: (s: Snippet) => void
  onClose: () => void
}

type Editing = { id?: string; name: string; text: string } | null

/** The user's own saved commands: search, send to the focused pane, add, edit, delete. */
export default function SnippetPicker(p: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const edges = useScrollEdges(listRef, 'y')
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [query, setQuery] = useState('')
  // Highlighted row: none until the pointer is on one or an arrow key picks one.
  const [active, setActive] = useState(-1)
  const [editing, setEditing] = useState<Editing>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    window.shell.listSnippets().then(setSnippets)
  }, [])

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? snippets.filter((s) => s.name.toLowerCase().includes(q) || s.text.toLowerCase().includes(q)) : snippets
  }, [snippets, query])

  // A new search starts with nothing highlighted.
  useEffect(() => setActive(-1), [query])
  useEffect(() => setActive((a) => Math.min(a, items.length - 1)), [items])
  useEffect(() => {
    listRef.current?.querySelector('.picker-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  useEffect(() => {
    const close = (e: Event) => {
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return
      p.onClose()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [p.onClose])

  const save = async (): Promise<void> => {
    if (!editing) return
    try {
      setSnippets(await window.shell.saveSnippet(editing))
      setEditing(null)
      setError('')
      searchRef.current?.focus()
    } catch (err) {
      setError(errorText(err))
    }
  }

  const remove = async (id: string): Promise<void> => {
    setSnippets(await window.shell.deleteSnippet(id))
    setConfirmDelete(null)
    // The row and its buttons are gone: keep keys (Esc, arrows) in the picker.
    searchRef.current?.focus()
  }

  const send = (i: number): void => {
    const s = items[i]
    if (s) p.onSend(s)
  }
  /** Enter: the highlighted row; with none, the first match of a search. */
  const sendFromKeyboard = (): void => {
    if (active >= 0) send(active)
    else if (query.trim()) send(0)
  }

  return (
    <div
      ref={ref}
      className="picker snippet-picker"
      role="dialog"
      aria-label="Snippets"
      style={{ top: p.anchor.bottom + 6, right: Math.max(8, window.innerWidth - p.anchor.right) }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          // Step back one level: a delete question, then the edit form, then the picker.
          if (confirmDelete) setConfirmDelete(null)
          else if (editing) setEditing(null)
          else p.onClose()
        } else if (!editing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          e.preventDefault()
          if (items.length)
            setActive((a) =>
              a < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : (a + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            )
        } else if (!editing && !confirmDelete && e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault()
          sendFromKeyboard()
        }
      }}
    >
      <div className="picker-head">
        <b>Snippets</b>
        <span className="muted">to {p.target}</span>
      </div>
      {editing ? (
        <form
          className="snippet-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <input
            autoFocus
            className="picker-search"
            value={editing.name}
            placeholder="Name (optional)"
            aria-label="Snippet name"
            spellCheck={false}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
          <textarea
            className="login-commands"
            value={editing.text}
            rows={4}
            placeholder="One command per line"
            aria-label="Snippet commands"
            spellCheck={false}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            onKeyDown={(e) => {
              // ⌘↵ saves; plain Enter starts a new line.
              if (e.key === 'Enter' && e.metaKey) {
                e.preventDefault()
                void save()
              }
            }}
          />
          {error && <p className="error">{error}</p>}
          <div className="picker-foot">
            <button type="button" className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button type="submit" className="btn primary">
              Save
            </button>
          </div>
        </form>
      ) : (
        <>
          <input
            ref={searchRef}
            autoFocus
            className="picker-search"
            value={query}
            placeholder="Search snippets"
            aria-label="Search snippets"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div
            ref={listRef}
            className={`picker-list scroll-fade scroll-fade-y${fadeClass(edges)}`}
            role="listbox"
            aria-label="Snippets"
            onMouseLeave={() => !confirmDelete && setActive(-1)}
          >
            {items.map((s, i) => {
              const lines = s.text.split('\n')
              return (
                <div key={s.id} className={`snippet-row ${i === active ? 'active' : ''}`} onMouseMove={() => setActive(i)}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    className={`picker-item ${i === active ? 'active' : ''}`}
                    title={s.text}
                    onClick={() => send(i)}
                  >
                    <span className="picker-text">
                      <span className="picker-label">{s.name}</span>
                      <span className="picker-sub snippet-preview">
                        {lines[0]}
                        {lines.length > 1 && ` (+${lines.length - 1} more)`}
                      </span>
                    </span>
                  </button>
                  {confirmDelete === s.id ? (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => {
                          setConfirmDelete(null)
                          searchRef.current?.focus()
                        }}
                      >
                        Cancel
                      </button>
                      <button type="button" className="btn small danger" onClick={() => void remove(s.id)}>
                        Delete
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="pane-btn" title="Edit" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                        ✎
                      </button>
                      <button
                        type="button"
                        className="pane-btn"
                        title="Delete"
                        aria-label={`Delete ${s.name}`}
                        onClick={() => {
                          setConfirmDelete(s.id)
                          // Keep keys in the picker (Esc cancels) once this button is replaced.
                          searchRef.current?.focus()
                        }}
                      >
                        ✕
                      </button>
                    </>
                  )}
                </div>
              )
            })}
            {!items.length && (
              <p className="picker-empty muted">
                {snippets.length ? 'No matching snippets.' : 'No snippets yet. Save commands you type often, then send them with one click.'}
              </p>
            )}
          </div>
          <div className="picker-foot">
            <button type="button" className="btn primary with-icon" onClick={() => setEditing({ name: '', text: query.trim() })}>
              <IconPlus size={14} /> New snippet
            </button>
          </div>
        </>
      )}
    </div>
  )
}
