// Verify the keyboard shortcuts behave as the settings page claims, and that
// they stay out of the way while the reader is typing.
//
// The page advertises: Alt+E explains, Esc closes, 1-5 switch grade. All three
// exist. The risk is the inverse — a global document listener that also fires
// inside the composer, stealing a keystroke from ordinary typing.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- the advertised shortcuts exist ------------------------------------
check('Alt+E explains the code at the reading position',
  SOURCE.includes("event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'e' || event.key === 'E')"),
  'Alt+E handled')
check('Esc closes the panel or menu',
  SOURCE.includes("if (event.key === 'Escape')"), 'Esc handled')
check('digits 1-5 switch grade',
  SOURCE.includes('/^[1-5]$/.test(event.key)'), 'digits handled')

// --- the rebindable command is registered with the platform ------------
check('a rebindable command is registered',
  SOURCE.includes("id: 'code-explainer.recall'"), 'registered')
check('the command ships default bindings for each platform',
  ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows']
    .every((key) => SOURCE.includes(key)),
  'per-platform defaults')
check('the command has search aliases',
  SOURCE.includes("aliases: ['explain again'"), 'aliases present')

// --- the settings page tells the reader about them ---------------------
check('the settings page shows the recall binding',
  SOURCE.includes('copy.recallKeys'), 'shown')
check('the settings page documents the in-panel keys',
  SOURCE.includes('copy.shortcutHint'), 'documented')

// --- typing safety: the bug class this guards --------------------------
// Extract the keydown handler and check which branches consult `typing`.
const handlerStart = SOURCE.indexOf('const onKey = (event) => {')
const handlerEnd = SOURCE.indexOf("document.addEventListener('keydown', onKey)", handlerStart)
if (handlerStart < 0 || handlerEnd < 0) throw new Error('keydown handler not found')
const handler = SOURCE.slice(handlerStart, handlerEnd)

check('the handler detects focused text inputs',
  handler.includes("tag === 'INPUT'") && handler.includes("tag === 'TEXTAREA'")
  && handler.includes('isContentEditable'),
  'typing detection present')

// Grade shortcuts must not fire mid-sentence.
check('grade shortcuts are suppressed while typing',
  /if \(!typing && panelRef\.current !== null && \/\^\[1-5\]\$\/\.test/.test(handler),
  'guarded by typing')

// Esc while typing should blur, not close the panel out from under the reader.
// The blur must sit inside the typing branch and before the close; the check
// is on order, not on the exact indent depth, so a refactor that re-nests the
// handler cannot silently disable it.
{
  const typingAt = handler.indexOf('if (typing)')
  const blurAt = handler.indexOf('target.blur()')
  const closeAt = handler.indexOf('commit(null)')
  check('Esc blurs the field instead of closing while typing',
    typingAt >= 0 && blurAt > typingAt && closeAt > blurAt,
    typingAt < 0 ? 'no typing branch' : blurAt < 0 ? 'no blur' : closeAt < blurAt ? 'close before blur' : 'blur before close')
}

// Alt+E must not hijack typing either: a user composing text and pressing
// Alt+E (or the OS using it) should not spawn a panel.
check('Alt+E is suppressed while typing',
  /typing[^\n]*\n[^\n]*altKey|altKey[\s\S]{0,120}typing|!typing[\s\S]{0,80}altKey/.test(handler),
  /typing[^\n]*\n[^\n]*altKey|altKey[\s\S]{0,140}typing/.test(handler) ? 'guarded' : 'NOT guarded')

// --- the context menu must not hijack prose ----------------------------
// A document-level contextmenu listener is the easiest way to break right-click
// everywhere. It may only prevent the default when the target really is a code
// block, and never on this plugin's own nodes.
const ctxStart = SOURCE.indexOf('const onContextMenu = (')
const ctxEnd = SOURCE.indexOf('const dismiss = (event)', ctxStart)
if (ctxStart < 0 || ctxEnd < 0) throw new Error('context handler not found')
const contextHandler = SOURCE.slice(ctxStart, ctxEnd)

check('the context menu ignores its own nodes',
  contextHandler.includes('if (isOwnNode(event.target)) return'), 'own nodes skipped')
check('the context menu gives up on anything that is not a code block',
  contextHandler.includes("if (target === null || target.kind !== 'block') return"),
  'non-code targets are left alone')
check('the default menu is only suppressed after the target is known to be code',
  contextHandler.indexOf('preventDefault') > contextHandler.indexOf("kind !== 'block'"),
  'preventDefault comes after the guard')
check('the context menu is disabled when the setting is off',
  contextHandler.includes('if (!codeMenuRef.current) return'), 'honours the toggle')

// --- the recall command must reach every platform ----------------------
const platformKeys = ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows', 'web:linux']
for (const key of platformKeys) {
  check(`the recall command has a binding for ${key}`,
    SOURCE.includes(`'${key}':`), 'present')
}

// --- the advertised key must match the registered default --------------
check('the settings page advertises the same key the command binds',
  SOURCE.includes("recallKeys: 'Ctrl/⌘ + Shift + E'")
  && /code: 'KeyE', modifiers: \['primary', 'shift'\]/.test(SOURCE),
  'label matches binding')

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
