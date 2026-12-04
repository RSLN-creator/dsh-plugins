// Verify the cache actually survives a full storage quota.
//
// The reported bug: the cache held three entries forever and no new answer
// ever persisted. Root cause: the size budget counted only the answer text,
// while every entry also retains its full source — real storage ran two to
// three times the budget, the serialized write hit the quota, writeCache
// failed, and the new entry was silently dropped. The fix: budget the full
// serialized entry, raise the default bound, and on a failed write shed the
// oldest entries and retry so an established cache cannot block new answers.

import { readFile } from 'node:fs/promises'

const SOURCE = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const results = []
function check(label, condition, detail) {
  results.push({ label, ok: condition === true, detail })
}

// --- 1. the budget counts the whole entry, not the answer text ----------
{
  const body = SOURCE.slice(SOURCE.indexOf('function entryChars(entry)'), SOURCE.indexOf('/** Store one settled explanation'))
  check('entry size is the serialized entry length',
    body.includes('JSON.stringify(entry).length'), 'full entry counted')
  check('the default bound was raised above the old 320k',
    SOURCE.includes('CACHE_DEFAULT_CHARS = 1_600_000'), '1.6M default')
  check('cacheStats reports the same full-entry accounting',
    SOURCE.slice(SOURCE.indexOf('function cacheStats'), SOURCE.indexOf('function cacheStats') + 500).includes('entryChars(map[name])'),
    'stats use entryChars')
}

// --- 2. eviction never eats the entry it is inserting --------------------
{
  const body = SOURCE.slice(SOURCE.indexOf('function evictToFit'), SOURCE.indexOf('function evictToFit') + 900)
  check('the freshly written key is protected from its own eviction',
    body.includes('victim.name === keepKey') || body.includes('keepKey'), 'keepKey guard')
  check('one entry always survives even when over budget',
    /ordered\.length - index > 1/.test(body), 'floor of one entry')
}

// --- 3. a refused write retries after shedding old entries ---------------
{
  const putBody = SOURCE.slice(SOURCE.indexOf('function cachePut'), SOURCE.indexOf('function evictToFit'))
  check('a failed write is retried after eviction',
    putBody.includes('for (;;)') && putBody.includes('writeCache(map)'), 'retry loop')
  check('the retry target halves each round, down to the last entry',
    putBody.includes('divisor *= 2') && putBody.includes('Math.floor(maxChars / divisor)'),
    'doubling divisor')
  check('the retry stops at one entry or a hard divisor cap',
    putBody.includes('length <= 1') && putBody.includes('divisor >= 64'), 'bounded')
  check('success restores the writable flag',
    putBody.includes('cacheWritable = true'), 'flag restored')
}

// --- 4. behavioural: an over-quota legacy cache still accepts a new answer
// Run the SHIPPED cachePut/evictToFit bodies (extracted verbatim) against a
// fake storage whose quota only fits one small new entry on top of a legacy
// cache — the exact condition that used to eat every new answer.
{
  const putStart = SOURCE.indexOf('/** Store one settled explanation')
  const putEnd = SOURCE.indexOf('/** Forget every cached explanation. */')
  if (putStart < 0 || putEnd < 0) throw new Error('cachePut block not found')
  const putBlock = SOURCE.slice(putStart, putEnd).replace(/^    /gm, '')
  check('the shipped cachePut is extractable verbatim',
    putBlock.includes('function cachePut(key, value, meta)') && putBlock.includes('function evictToFit('),
    'both functions present')

  const store = new Map()
  const oldEntries = {}
  for (let i = 0; i < 3; i += 1) {
    oldEntries[`old${i}`] = {
      text: 'x'.repeat(900), at: 1000 + i, lang: 'zh', kind: 'code', level: 3,
      language: 'js', chars: 900, excerpt: 'x', lines: 1, code: 'y'.repeat(900),
    }
  }
  const CACHE_KEY = 'dsh-code-explainer:cache:v1'
  const legacy = JSON.stringify(oldEntries)
  // Quota leaves room for only ~300 more bytes, less than the new entry costs,
  // so the first write fails and the retry path must shed legacy entries.
  const quota = legacy.length + 300
  store.set(CACHE_KEY, legacy)

  let api = null
  try {
    const entryCharsStart = SOURCE.indexOf('function entryChars(entry)')
    const entryCharsEnd = SOURCE.indexOf('/** Store one settled explanation')
    const entryCharsSrc = SOURCE.slice(entryCharsStart, entryCharsEnd).replace(/^    /gm, '')
    const factory = new Function('readPrefs', 'readCache', 'writeCache', 'MAX_CACHED_CODE',
      'CACHE_DEFAULT_ENTRIES', 'CACHE_DEFAULT_CHARS', 'warnOnce', `
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      ${entryCharsSrc}
      ${putBlock}
      return { cachePut, evictToFit };
    `)
    api = factory(
      () => ({ cacheEntries: 60, cacheChars: 4000 }),
      () => {
        try {
          const raw = store.get(CACHE_KEY)
          const parsed = raw === undefined ? null : JSON.parse(raw)
          return parsed !== null && typeof parsed === 'object' ? parsed : {}
        } catch {
          return {}
        }
      },
      (map) => {
        try {
          const serialized = JSON.stringify(map)
          const previous = store.has(CACHE_KEY) ? store.get(CACHE_KEY).length : 0
          // The whole store is this one key, so total usage is the map itself.
          if (serialized.length > quota && previous === 0) return false
          if (store.has(CACHE_KEY) && serialized.length > quota && serialized.length > store.get(CACHE_KEY).length) return false
          store.set(CACHE_KEY, serialized)
          return true
        } catch {
          return false
        }
      },
      32_000, 60, 1_600_000, () => {},
    )
  } catch {
    api = null
  }
  check('the shipped cachePut runs against a fake store', api !== null && typeof api.cachePut === 'function',
    api === null ? 'extraction failed' : 'ok')
  if (api !== null) {
    const ok = api.cachePut('new1', 'n'.repeat(150), { lang: 'zh', kind: 'code', level: 3, language: 'js', code: 'c'.repeat(150) })
    const map = JSON.parse(store.get(CACHE_KEY) || '{}')
    check('a new answer lands despite a legacy cache at quota', ok === true && map.new1 !== undefined,
      ok === true ? 'written after retry' : 'refused')
    check('legacy entries were shed to make room, not kept forever',
      map.new1 !== undefined && Object.keys(map).length < 4,
      `${Object.keys(map).length} entries remain: ${Object.keys(map).join(',')}`)
  }
}

// --- report -------------------------------------------------------------
const failed = results.filter((entry) => entry.ok === false)
for (const entry of results) {
  console.log(`${entry.ok ? 'PASS' : 'FAIL'}  ${entry.label}${entry.detail === undefined || entry.detail === '' ? '' : `  [${entry.detail}]`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
