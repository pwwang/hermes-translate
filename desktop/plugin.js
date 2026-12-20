/**
 * translate — right-click a text selection inside a message and translate it
 * through `llm.oneshot`. The popup (language picker + result) is the whole
 * surface: no composer middleware, no insertion, no chip.
 *
 * The mechanics below (jsx()/jsxs() only, window-capture interception,
 * globalThis listener swap, statusbar-mounted fixed overlays) are lifted from
 * quote-comment, which learned them the hard way — see that file for the why.
 */

import { CHAT_OVERLAY_AREA, PALETTE_AREA, STATUSBAR_AREAS, atom, host, useChatOverlay, useValue, Button, Codicon } from '@hermes/plugin-sdk'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useRef, useState } from 'react'

// -- state ---------------------------------------------------------------

/** Translation popup. `status`: idle | loading | done | error. */
const popupAtom = atom({ open: false, text: '', status: 'idle', result: '', error: '' })

/** Target language, mirrored into ctx.storage. Read once in register() so the
 *  popup can translate immediately on open. */
let targetLanguage = ''

// ctx is only reachable inside register(); kept for component handlers
// (os.writeClipboard, storage). Re-assigned on every reload.
let ctxRef = null

// Only the latest translation may write into the popup.
let seq = 0


// -- theme helpers -------------------------------------------------------

const SURFACE = {
  position: 'fixed',
  // The portal shell's status-bar CSS sets `height: 100%` on every direct
  // child of a portal status-bar chip. Every surface lives inside that chip,
  // so without an inline override a fixed surface resolves 100% against the
  // viewport and stretches to full window height.
  height: 'auto',
  zIndex: 'var(--z-over-modal)',
  background: 'var(--ui-bg-elevated)',
  border: '1px solid var(--ui-stroke-secondary)',
  borderRadius: 6,
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
  color: 'var(--ui-text-primary)',
  fontSize: 13,
  fontFamily: 'inherit'
}

/** Compact form control — the native select / text input / inline button. */
const CONTROL = {
  padding: '3px 6px',
  border: '1px solid var(--ui-stroke-secondary)',
  borderRadius: 4,
  background: 'var(--ui-bg-tertiary)',
  color: 'var(--ui-text-primary)',
  fontSize: 12,
  fontFamily: 'inherit'
}

/** Bordered scroll box shared by the source preview and the result area. */
const BOX = {
  padding: 8,
  marginBottom: 10,
  border: '1px solid var(--ui-stroke-secondary)',
  borderRadius: 4,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere'
}

const HINT = { color: 'var(--ui-text-tertiary)' }

// -- translation ---------------------------------------------------------

const CUSTOM = '__custom__'

const LANGUAGES = [
  'English', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Japanese',
  'Korean', 'Spanish', 'French', 'German', 'Portuguese', 'Russian', 'Arabic',
  'Hindi'
]

function closePopup() {
  // Invalidate any in-flight request: nothing may land in a dismissed popup.
  seq += 1
  popupAtom.set({ open: false, text: '', status: 'idle', result: '', error: '' })
}

function openPopup(text) {
  popupAtom.set({ open: true, text, status: 'idle', result: '', error: '' })

  // "Remember and translate directly next time": a stored language skips the
  // picker and starts the translation on open.
  if (targetLanguage) {
    void runTranslation()
  }
}

async function runTranslation() {
  const lang = targetLanguage
  const current = popupAtom.get()

  if (!current.open || !lang || !current.text) {
    return
  }

  const mine = (seq += 1)

  popupAtom.set({ ...current, status: 'loading', result: '', error: '' })

  try {
    const sessionId = host.state.focusedSessionId.get()
    const res = await host.request('llm.oneshot', {
      instructions: `Translate the user-provided text into ${lang}. Output only the translation, no quotes, no explanations. Keep paragraph breaks.`,
      input: current.text,
      // Omitted entirely (not just undefined) when there is no focused session.
      ...(sessionId ? { session_id: sessionId } : {}),
      max_tokens: 1500,
      temperature: 0.2
    })

    if (mine !== seq) {
      return
    }

    popupAtom.set({ ...popupAtom.get(), status: 'done', result: res?.text ?? '' })
  } catch (err) {
    if (mine !== seq) {
      return
    }

    popupAtom.set({ ...popupAtom.get(), status: 'error', error: err?.message || String(err) })
  }
}

/** Persist + re-run. The ONLY path that changes the target language. */
function applyLanguage(lang) {
  const trimmed = lang.trim()

  if (!trimmed) {
    return
  }

  targetLanguage = trimmed
  ctxRef.storage.set('target_language', trimmed)
  void runTranslation()
}

// -- floating surfaces (single component tree under the statusbar) --------

function PluginRoot() {
  const popup = useValue(popupAtom)

  return jsxs(Fragment, {
    children: [
      popup.open && jsx(TranslatePopup, { key: 'popup', popup })
    ]
  })
}

function closeAll() {
  closePopup()
}

function TranslatePopup({ popup }) {
  const source = popup.text
  // Seeded per mount: the popup unmounts on close, so reopening reflects the
  // stored language with no store wiring.
  const [sel, setSel] = useState(
    !targetLanguage ? '' : LANGUAGES.includes(targetLanguage) ? targetLanguage : CUSTOM
  )
  const [custom, setCustom] = useState(LANGUAGES.includes(targetLanguage) ? '' : targetLanguage)

  const preview = source.length > 140 ? `${source.slice(0, 140)}…` : source

  const body =
    popup.status === 'loading'
      ? jsx('span', { style: HINT, children: 'Translating…' })
      : popup.status === 'error'
        ? jsx('span', { style: { color: 'var(--ui-danger, #f87171)' }, children: popup.error })
        : popup.status === 'done'
          ? popup.result
          : jsx('span', { style: HINT, children: 'Pick a language to translate.' })

  return jsxs('div', {
    'data-tl': 'popup',
    style: {
      ...SURFACE,
      left: '50%',
      top: '45%',
      transform: 'translate(-50%, -50%)',
      width: 'min(440px, calc(100vw - 32px))',
      padding: 14
    },
    children: [
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 },
        children: [
          jsx('span', { style: { fontWeight: 600 }, children: 'Translate' }),
          jsx('select', {
            value: sel,
            onChange: event => {
              const value = event.target.value

              setSel(value)

              // 'Custom…' only reveals the input; that value is submitted
              // explicitly (Enter).
              if (value && value !== CUSTOM) {
                applyLanguage(value)
              }
            },
            style: { ...CONTROL, marginLeft: 'auto', maxWidth: 200 },
            children: [
              jsx('option', { value: '', children: 'Language…' }),
              ...LANGUAGES.map(lang => jsx('option', { key: lang, value: lang, children: lang })),
              jsx('option', { value: CUSTOM, children: 'Custom…' })
            ]
          })
        ]
      }),
      sel === CUSTOM &&
        jsx('input', {
          // Focus via callback ref (beats autoFocus, which loses the race
          // against the gesture's compat mousedown focus-steal).
          ref: el => {
            el?.focus()
          },
          type: 'text',
          value: custom,
          onChange: event => setCustom(event.target.value),
          placeholder: 'Target language — press Enter',
          onKeyDown: event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              applyLanguage(custom)
            }
          },
          style: { ...CONTROL, display: 'block', width: '100%', marginBottom: 10 }
        }),
      jsx('div', {
        title: source,
        style: {
          ...BOX,
          maxHeight: 72,
          overflow: 'auto',
          color: 'var(--ui-text-secondary)',
          fontSize: 12,
          lineHeight: 1.5
        },
        children: preview
      }),
      jsx('div', {
        style: {
          ...BOX,
          minHeight: 40,
          maxHeight: 260,
          overflow: 'auto',
          fontSize: 13,
          lineHeight: 1.5,
          userSelect: 'text'
        },
        children: body
      }),
      jsxs('div', {
        style: { display: 'flex', justifyContent: 'flex-end', gap: 8 },
        children: [
          jsx(Button, {
            type: 'button',
            variant: 'secondary',
            onClick: closePopup,
            children: [
              jsx(Codicon, { name: 'close', size: 13, style: { marginRight: 5, verticalAlign: '-2px' } }),
              'Close'
            ]
          }),
          jsx(Button, {
            type: 'button',
            variant: 'default',
            onClick: () => {
              const result = popupAtom.get().result

              if (result) {
                void ctxRef.os.writeClipboard(result)
              }
            },
            children: [
              jsx(Codicon, { name: 'copy', size: 13, style: { marginRight: 5, verticalAlign: '-2px' } }),
              'Copy'
            ]
          })
        ]
      })
    ]
  })
}

// -- contextmenu interception + dismissal listeners -----------------------

// Keys for the hot-reload listener swap: a re-evaluated plugin removes the
// previous incarnation's listener before adding its own, so listeners never
// stack and never point at dead closures.
const KEY_KEYDOWN = '__tl_keydown_handler'

function bindOnce(key, target, type, fn, capture) {
  const previous = globalThis[key]

  if (previous) {
    target.removeEventListener(type, previous, capture)
  }

  target.addEventListener(type, fn, capture)
  globalThis[key] = fn
}

function unbind(key, target, type, capture) {
  const fn = globalThis[key]

  if (fn) {
    target.removeEventListener(type, fn, capture)
    delete globalThis[key]
  }
}

// -- palette actions ------------------------------------------------------

function selectionText() {
  const sel = window.getSelection()

  return sel ? sel.toString().trim() : ''
}

/** Palette command: translate the current selection. */
function translateSelection() {
  const text = selectionText()

  if (!text) {
    host.notify({ kind: 'info', message: 'Translate: select some text first.' })

    return
  }

  openPopup(text)
}

/** Palette command: translate the clipboard text (explicit clipboard action). */
async function translateClipboard() {
  try {
    const text = (await navigator.clipboard.readText()).trim()

    if (!text) {
      host.notify({ kind: 'info', message: 'Translate: the clipboard is empty.' })

      return
    }

    openPopup(text)
  } catch {
    host.notify({ kind: 'error', message: 'Translate: could not read the clipboard.' })
  }
}

// -- selection toolbar (CHAT_OVERLAY_AREA) -------------------------------

/** The in-message selection the toolbar acts on. Read-only; null unless it is
 *  inside a message body (never the composer, a textarea, or plugin surfaces). */
function messageSelection() {
  const sel = window.getSelection()

  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return null
  }

  const text = sel.toString().trim()

  if (!text) {
    return null
  }

  const range = sel.getRangeAt(0)
  const node = range.commonAncestorContainer
  const el = node instanceof Element ? node : node.parentElement

  if (!el || el.closest('[data-qc], [data-tl], [contenteditable="true"], textarea')) {
    return null
  }

  if (!el.closest('[data-role="assistant"], [data-role="user"]')) {
    return null
  }

  const rect = range.getBoundingClientRect()

  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return null
  }

  return { text, rect }
}

/** A floating icon button below a selection in a message, hosted in the chat's
 *  overlay layer (CHAT_OVERLAY_AREA). Only the button opts into pointer events. */
function SelectionToolbar() {
  useChatOverlay(0)
  const rootRef = useRef(null)
  const [hit, setHit] = useState(null)

  useEffect(() => {
    const update = () => {
      const next = messageSelection()
      const root = rootRef.current

      if (!next || !root) {
        setHit(previous => (previous ? null : previous))

        return
      }

      const bounds = root.getBoundingClientRect()
      const left = Math.min(Math.max(4, next.rect.left - bounds.left), Math.max(4, bounds.width - 100))
      const top = Math.min(Math.max(4, next.rect.bottom - bounds.top + 6), Math.max(4, bounds.height - 36))

      setHit(previous =>
        previous && previous.text === next.text && previous.left === left && previous.top === top
          ? previous
          : { text: next.text, left, top }
      )
    }

    update()
    document.addEventListener('selectionchange', update)
    document.addEventListener('mouseup', update)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)

    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('mouseup', update)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [])

  return jsx('div', {
    ref: rootRef,
    'data-tl': 'selection-layer',
    style: { position: 'absolute', inset: 0, pointerEvents: 'none' },
    children: hit
      ? jsxs('button', {
          'data-tl': 'selection-toolbar',
          type: 'button',
          title: 'Translate',
          onMouseDown: event => event.preventDefault(),
          onClick: () => {
            openPopup(hit.text)
            setHit(null)
          },
          style: {
            position: 'absolute',
            left: hit.left,
            top: hit.top,
            pointerEvents: 'auto',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 28,
            padding: '0 9px',
            borderRadius: 8,
            border: '1px solid var(--ui-stroke-secondary)',
            background: 'var(--ui-bg-elevated)',
            color: 'var(--ui-text-primary)',
            fontFamily: 'inherit',
            fontSize: 12,
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.18)'
          },
          children: [jsx(Codicon, { name: 'globe', size: 14 }), 'Translate']
        })
      : null
  })
}

export default {
  id: 'translate',
  name: 'Translate',
  register(ctx) {
    ctxRef = ctx
    targetLanguage = ctx.storage.get('target_language', '')

    ctx.register({
      id: 'popup',
      area: STATUSBAR_AREAS.right,
      order: 140,
      render: () => jsx(PluginRoot, {})
    })

    ctx.register({
      id: 'selection-toolbar',
      area: CHAT_OVERLAY_AREA,
      render: () => jsx(SelectionToolbar, {})
    })

    ctx.registerMany([
      {
        id: 'translate-selection',
        area: PALETTE_AREA,
        data: {
          id: 'translate.selection',
          label: 'Translate selection',
          keywords: ['translate', 'selection'],
          run: () => translateSelection()
        }
      },
      {
        id: 'translate-clipboard',
        area: PALETTE_AREA,
        data: {
          id: 'translate.clipboard',
          label: 'Translate clipboard text',
          keywords: ['translate', 'clipboard'],
          run: () => void translateClipboard()
        }
      }
    ])

    const onKeyDown = event => {
      if (event.key === 'Escape') {
        closeAll()
      }
    }

    bindOnce(KEY_KEYDOWN, window, 'keydown', onKeyDown, true)

    ctx.onDispose(() => {
      closeAll()
      unbind(KEY_KEYDOWN, window, 'keydown', true)
    })
  }
}