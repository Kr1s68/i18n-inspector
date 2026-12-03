;(() => {
  if (window.__i18nInspector) {
    window.__i18nInspector.destroy()
    return
  }

  const ATTRS = ['placeholder', 'title', 'aria-label']
  const MAX_TEXT = 400
  const APPEARED_MS = 4000

  const state = {
    composers: [],
    locales: [],
    flat: new Map(),
    exact: new Map(),
    patterns: [],
    runtime: new Map(),
    inspect: true,
    outline: false,
    keys: false,
    pinned: null,
    hoverEl: null,
    replaced: new Map(),
    restoreHandlers: [],
    observer: null,
    muted: false,
    rescanTimer: 0,
    appeared: [],
    targetKey: null
  }

  const norm = (s) => (s ?? '').replace(/[​-‏⁠﻿]/g, '').replace(/\s+/g, ' ').trim()

  const isRef = (v) => v && typeof v === 'object' && v.__v_isRef
  const getLocale = (c) => (isRef(c.locale) ? c.locale.value : c.locale)
  const setLocale = (c, l) => (isRef(c.locale) ? (c.locale.value = l) : (c.locale = l))
  const getFallback = (c) => {
    const f = isRef(c.fallbackLocale) ? c.fallbackLocale.value : c.fallbackLocale
    return typeof f === 'string' ? f : Array.isArray(f) ? f[0] : undefined
  }
  const localesOf = (c) => (isRef(c?.availableLocales) ? c.availableLocales.value : c?.availableLocales)
  const isI18n = (c) => c && typeof c.getLocaleMessage === 'function' && Array.isArray(localesOf(c))

  function vueApps() {
    return [...document.querySelectorAll('[data-v-app]')].map((el) => el.__vue_app__).filter(Boolean)
  }

  function findComposers() {
    const found = new Set()
    for (const app of vueApps()) {
      const provides = app._context?.provides ?? {}
      for (const k of Reflect.ownKeys(provides)) {
        const v = provides[k]
        if (!v || typeof v !== 'object') continue
        if (isI18n(v)) found.add(v)
        else if (isI18n(v.global)) found.add(v.global)
      }
      const legacy = app.config?.globalProperties?.$i18n
      if (found.size === 0 && isI18n(legacy)) found.add(legacy)
    }
    return [...found]
  }

  const config = window.__i18nInspectorConfig ?? {}
  const splitList = (raw) => (typeof raw === 'string' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [])

  function declaredLocales() {
    const configured = splitList(config.locales)
    if (configured.length) return configured
    for (const app of vueApps()) {
      const stores = app.config?.globalProperties?.$pinia?._s
      if (!stores) continue
      for (const store of stores.values()) {
        for (const value of Object.values(store)) {
          if (!value || typeof value !== 'object') continue
          for (const [k, v] of Object.entries(value)) if (/SUPPORTED_LOCALES$/i.test(k) && splitList(v).length) return splitList(v)
        }
      }
    }
    return []
  }

  const storageSwitch = {
    get key() {
      return typeof config.storageKey === 'string' && config.storageKey.trim() ? config.storageKey.trim() : null
    },
    set(value) {
      if (value == null) localStorage.removeItem(this.key)
      else localStorage.setItem(this.key, value)
      window.dispatchEvent(new StorageEvent('storage', { key: this.key, newValue: value, storageArea: localStorage }))
    }
  }

  const loaded = () => new Set(state.composers.flatMap(localesOf))
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  function findLocales() {
    const fallback = state.composers.map(getFallback).filter(Boolean)
    return [...new Set([...fallback, ...declaredLocales(), ...loaded()])]
  }

  async function loadAllLocales() {
    const canSwitch = storageSwitch.key !== null
    const original = canSwitch ? localStorage.getItem(storageSwitch.key) : null
    const originalLocale = state.composers.map(getLocale)
    let touchedStorage = false
    for (const locale of state.locales) {
      if (!loaded().has(locale) && canSwitch) {
        touchedStorage = true
        storageSwitch.set(locale)
        for (let i = 0; i < 40 && !loaded().has(locale); i++) await sleep(50)
      } else if (loaded().has(locale)) {
        state.composers.forEach((c) => setLocale(c, locale))
      }
      await sleep(60)
    }
    if (touchedStorage) storageSwitch.set(original)
    await sleep(60)
    state.composers.forEach((c, i) => setLocale(c, originalLocale[i]))
  }

  function stringify(v) {
    if (typeof v === 'string') return v
    if (v && typeof v === 'object') return v.loc?.source ?? v.source ?? v.b?.s ?? '[compiled]'
    if (typeof v === 'function') return v.source ?? '[compiled]'
    return String(v ?? '')
  }

  function flatten(obj, prefix, out) {
    for (const [k, v] of Object.entries(obj ?? {})) {
      const key = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === 'object' && !Array.isArray(v) && !('type' in v && 'body' in v)) flatten(v, key, out)
      else out.set(key, stringify(v))
    }
    return out
  }

  function addTo(map, text, key) {
    const t = norm(text)
    if (!t) return
    if (!map.has(t)) map.set(t, new Set())
    map.get(t).add(key)
  }

  function buildIndex() {
    state.flat.clear()
    state.exact.clear()
    state.patterns = []
    const seenPattern = new Set()
    for (const locale of state.locales) {
      const merged = new Map()
      for (const c of state.composers) flatten(c.getLocaleMessage(locale), '', merged)
      state.flat.set(locale, merged)
      for (const [key, value] of merged) {
        for (const variant of value.split(/\s\|\s/)) {
          if (!variant.trim()) continue
          if (/\{[^}]+\}/.test(variant)) {
            const id = `${key}\u0000${variant}`
            if (seenPattern.has(id)) continue
            seenPattern.add(id)
            const src = norm(variant)
              .split(/\{[^}]+\}/)
              .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
              .join('(.+?)')
            state.patterns.push({ re: new RegExp(`^${src}$`), key })
          } else {
            addTo(state.exact, variant, key)
          }
        }
      }
    }
  }

  function hookComposers() {
    for (const c of state.composers) {
      const composition = typeof c.setPostTranslationHandler === 'function'
      const prev = (composition ? c.getPostTranslationHandler?.() : c.postTranslation) ?? null
      const handler = (str, key) => {
        const out = prev ? prev(str, key) : str
        if (typeof out === 'string' && out && typeof key === 'string') addTo(state.runtime, out, key)
        return out
      }
      if (composition) c.setPostTranslationHandler(handler)
      else c.postTranslation = handler
      state.restoreHandlers.push(() => (composition ? c.setPostTranslationHandler(prev) : (c.postTranslation = prev)))
    }
  }

  function lookup(raw) {
    const t = norm(raw)
    if (!t || t.length > MAX_TEXT) return []
    const keys = new Set([...(state.runtime.get(t) ?? []), ...(state.exact.get(t) ?? [])])
    if (keys.size === 0) for (const p of state.patterns) if (p.re.test(t)) keys.add(p.key)
    return [...keys]
  }

  const ownText = (el) =>
    [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.nodeValue)
      .join(' ')

  function matchElement(start) {
    let el = start
    for (let depth = 0; el && el !== document.body && depth < 5; depth++, el = el.parentElement) {
      if (el === host) return null
      const texts = [ownText(el)]
      for (const a of ATTRS) if (el.hasAttribute?.(a)) texts.push(el.getAttribute(a))
      if (el.textContent && el.textContent.length <= MAX_TEXT) texts.push(el.textContent)
      for (const text of texts) {
        const keys = lookup(state.replaced.size ? originalTextOf(el) ?? text : text)
        if (keys.length) return { el, keys, text: norm(text) }
      }
    }
    return null
  }

  function originalTextOf(el) {
    const parts = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && state.replaced.has(n))
    return parts.length ? parts.map((n) => state.replaced.get(n).original).join(' ') : null
  }

  function walkTextNodes(cb) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement
        if (!p || p.closest('script,style,noscript') || p === host || host.contains(p)) return NodeFilter.FILTER_REJECT
        return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
      }
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) cb(n)
  }

  function mute(fn) {
    state.muted = true
    try {
      fn()
    } finally {
      state.observer?.takeRecords()
      state.muted = false
    }
  }

  function scan() {
    mute(() => {
      document.querySelectorAll('[data-i18n-inspector]').forEach((el) => el.removeAttribute('data-i18n-inspector'))
      for (const [node, entry] of state.replaced) {
        if (!node.isConnected || node.nodeValue !== entry.shown) state.replaced.delete(node)
      }
      markTargets()
      if (!state.outline && !state.keys) return
      walkTextNodes((node) => {
        const current = state.replaced.get(node)
        const keys = lookup(current ? current.original : node.nodeValue)
        if (!keys.length) return
        if (state.outline) node.parentElement.setAttribute('data-i18n-inspector', keys.length > 1 ? 'many' : 'one')
        if (state.keys && !current) {
          const shown = keys.length > 1 ? `${keys[0]} (+${keys.length - 1})` : keys[0]
          state.replaced.set(node, { original: node.nodeValue, shown })
          node.nodeValue = shown
        }
      })
      if (state.outline) {
        for (const a of ATTRS) {
          document.querySelectorAll(`[${a}]`).forEach((el) => {
            if (!host.contains(el) && lookup(el.getAttribute(a)).length) el.setAttribute('data-i18n-inspector', 'one')
          })
        }
      }
    })
  }

  function clearTargets() {
    document.querySelectorAll('[data-i18n-target]').forEach((el) => el.removeAttribute('data-i18n-target'))
  }

  function markTargets() {
    clearTargets()
    if (!state.targetKey) return []
    const targets = new Set()
    walkTextNodes((n) => {
      const cur = state.replaced.get(n)
      if (lookup(cur ? cur.original : n.nodeValue).includes(state.targetKey)) targets.add(n.parentElement)
    })
    for (const a of ATTRS) {
      document.querySelectorAll(`[${a}]`).forEach((el) => {
        if (!host.contains(el) && lookup(el.getAttribute(a)).includes(state.targetKey)) targets.add(el)
      })
    }
    targets.forEach((el) => el.setAttribute('data-i18n-target', ''))
    const count = root.querySelector('.count')
    if (count) count.textContent = targets.size ? `${targets.size} outlined in blue on this screen` : 'Not on this screen'
    return [...targets]
  }

  function restoreText() {
    mute(() => {
      for (const [node, entry] of state.replaced) if (node.isConnected && node.nodeValue === entry.shown) node.nodeValue = entry.original
      state.replaced.clear()
    })
  }

  function scheduleScan() {
    if (state.muted) return
    clearTimeout(state.rescanTimer)
    state.rescanTimer = setTimeout(scan, 150)
  }

  const pageStyle = document.createElement('style')
  pageStyle.textContent = `
    [data-i18n-inspector] { outline: 1px dashed #7c3aed !important; outline-offset: 1px !important; }
    [data-i18n-inspector="many"] { outline-color: #d97706 !important; }
    [data-i18n-target] { outline: 2px solid #2563eb !important; outline-offset: 2px !important; background-color: rgba(37, 99, 235, 0.14) !important; }
  `

  const host = document.createElement('div')
  host.id = 'i18n-inspector-root'
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: ui-sans-serif, system-ui, "Segoe UI", sans-serif; }
      .theme { --bg:#ffffff; --fg:#1f2937; --muted:#6b7280; --line:#e5e7eb; --accent:#7c3aed; --accent-bg:#f3e8ff; --warn:#b45309; --chip:#f3f4f6; }
      @media (prefers-color-scheme: dark) { .theme { --bg:#1f2430; --fg:#e5e7eb; --muted:#9ca3af; --line:#374151; --accent:#a78bfa; --accent-bg:#2e2547; --warn:#fbbf24; --chip:#2b3140; } }
      .box { position:fixed; border:2px solid var(--accent); border-radius:3px; background:color-mix(in srgb, var(--accent) 8%, transparent); display:none; }
      .card, .bar, .results { pointer-events:auto; position:fixed; background:var(--bg); color:var(--fg); border:1px solid var(--line); border-radius:8px; box-shadow:0 8px 24px rgba(0,0,0,.18); font-size:12px; }
      .card { width:380px; max-height:60vh; overflow:auto; padding:10px 12px; display:none; }
      .card:not(.pinned) { pointer-events:none; }
      .card.pinned { border-color:var(--accent); padding-top:30px; }
      .entry + .entry { border-top:1px solid var(--line); margin-top:8px; padding-top:8px; }
      .key { display:flex; gap:6px; align-items:center; font-family:ui-monospace, Consolas, monospace; font-size:12px; font-weight:600; word-break:break-all; }
      .key span { flex:1; }
      button { font:inherit; color:inherit; background:var(--chip); border:1px solid var(--line); border-radius:5px; padding:2px 7px; cursor:pointer; }
      button:hover { border-color:var(--accent); }
      button.on { background:var(--accent-bg); border-color:var(--accent); color:var(--accent); }
      table { width:100%; border-collapse:collapse; margin-top:6px; }
      td { padding:3px 4px; vertical-align:top; border-top:1px solid var(--line); }
      td.l { width:34px; color:var(--muted); font-weight:600; text-transform:uppercase; }
      tr.cur td.l { color:var(--accent); }
      .empty { color:var(--warn); font-style:italic; }
      .note { color:var(--muted); margin-top:6px; }
      .section { margin:10px 0 4px; padding-top:8px; border-top:2px solid var(--line); color:var(--accent); font-weight:600; }
      .nokey { color:var(--warn); margin-bottom:6px; }
      .bar { left:12px; bottom:12px; display:flex; gap:6px; align-items:center; padding:6px 8px; flex-wrap:wrap; max-width:calc(100vw - 24px); }
      .bar strong { margin-right:4px; }
      .bar input { font:inherit; color:inherit; background:var(--chip); border:1px solid var(--line); border-radius:5px; padding:3px 6px; width:200px; }
      .stats { color:var(--muted); }
      .results { left:12px; bottom:56px; width:520px; max-width:calc(100vw - 24px); max-height:50vh; overflow:auto; display:none; }
      .row { padding:6px 10px; cursor:pointer; border-top:1px solid var(--line); }
      .row:first-child { border-top:none; }
      .row:hover { background:var(--accent-bg); }
      .row.sel { background:rgba(37,99,235,.16); box-shadow:inset 3px 0 0 #2563eb; }
      .row .k { font-family:ui-monospace, Consolas, monospace; font-weight:600; }
      .row .v { color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    </style>
    <div class="theme">
      <div class="box"></div>
      <div class="card"></div>
      <div class="results"></div>
      <div class="bar">
        <strong>i18n</strong>
        <button data-t="inspect" title="Hover a label to see its key. Alt+click pins the card.">Inspect</button>
        <button data-t="outline" title="Outline every translated label (amber = value used by several keys)">Outline</button>
        <button data-t="keys" title="Replace labels with their keys on screen (display only)">Show keys</button>
        <input type="search" placeholder="Search key or text…" />
        <span class="stats"></span>
        <button data-t="close" title="Turn off (Alt+Shift+K)">✕</button>
      </div>
    </div>
  `
  const $ = (s) => root.querySelector(s)
  const box = $('.box')
  const card = $('.card')
  const results = $('.results')
  const search = $('input')

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const currentLocale = () => (state.composers[0] ? getLocale(state.composers[0]) : undefined)

  function renderEntry(key) {
    const rows = state.locales
      .map((l) => {
        const v = state.flat.get(l)?.get(key)
        const cell = v === undefined ? '<span class="empty">missing</span>' : v === '' ? `<span class="empty">empty → falls back to ${esc(getFallback(state.composers[0]) ?? state.locales[0])}</span>` : esc(v)
        return `<tr class="${l === currentLocale() ? 'cur' : ''}"><td class="l">${esc(l)}</td><td>${cell}</td></tr>`
      })
      .join('')
    return `<div class="entry"><div class="key"><span>${esc(key)}</span><button data-copy="${esc(key)}">Copy</button></div><table>${rows}</table></div>`
  }

  function recordAppeared(records) {
    const now = Date.now()
    const nodes = new Set()
    for (const r of records) {
      if (r.type === 'characterData') nodes.add(r.target)
      for (const n of r.addedNodes) {
        if (n.nodeType === Node.TEXT_NODE) nodes.add(n)
        else if (n.nodeType === Node.ELEMENT_NODE && n !== host) {
          const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT)
          for (let t = w.nextNode(); t; t = w.nextNode()) nodes.add(t)
        }
      }
    }
    for (const n of nodes) {
      const el = n.parentElement
      if (!el || host.contains(el) || el.closest('script,style')) continue
      const cur = state.replaced.get(n)
      const keys = lookup(cur ? cur.original : n.nodeValue)
      if (!keys.length) continue
      state.appeared = state.appeared.filter((a) => a.el !== el)
      state.appeared.push({ el, keys, at: now })
    }
    state.appeared = state.appeared.filter((a) => a.el.isConnected && now - a.at < APPEARED_MS).slice(-12)
  }

  function appearedAround(hitEl) {
    const now = Date.now()
    return state.appeared.filter((a) => a.el.isConnected && now - a.at < APPEARED_MS && a.el.getClientRects().length && !(hitEl && (hitEl.contains(a.el) || a.el.contains(hitEl))))
  }

  function showCard(keys, x, y, pinned, extras = [], note = '') {
    const head = keys.length > 1 ? `<div class="note" style="margin:0 0 6px">${keys.length} keys produce this text</div>` : ''
    const shownKeys = new Set(keys)
    const extraKeys = [...new Set(extras.flatMap((a) => a.keys))].filter((k) => !shownKeys.has(k))
    const extra = extraKeys.length ? `<div class="section">Appeared on screen (tooltip, menu, toast…)</div>${extraKeys.map(renderEntry).join('')}` : ''
    const missing = note ? `<div class="nokey"><strong>No translation key.</strong> “${esc(note)}” does not come from vue-i18n: it is hard-coded or data.</div>` : ''
    const foot = pinned ? '<div class="note">Pinned · Esc or click ✕ to release</div>' : '<div class="note">Alt+click to pin</div>'
    card.innerHTML = missing + head + keys.map(renderEntry).join('') + extra + foot + (pinned ? '<button data-unpin style="position:absolute;top:6px;right:6px">✕</button>' : '')
    card.classList.toggle('pinned', pinned)
    card.style.display = 'block'
    const w = card.offsetWidth
    const h = card.offsetHeight
    card.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`
    card.style.top = `${Math.max(8, y + 18 + h > innerHeight ? y - h - 12 : y + 18)}px`
  }

  function showBox(el) {
    const r = el.getBoundingClientRect()
    Object.assign(box.style, { display: 'block', left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` })
  }

  function hideHover() {
    box.style.display = 'none'
    if (!state.pinned) card.style.display = 'none'
  }

  function unpin() {
    state.pinned = null
    state.targetKey = null
    mute(clearTargets)
    results.querySelectorAll('.row.sel').forEach((r) => r.classList.remove('sel'))
    card.style.display = 'none'
    box.style.display = 'none'
  }

  function evaluate(target) {
    if (!(target instanceof Element) || target === host) return null
    const hit = matchElement(target)
    const extras = appearedAround(hit?.el ?? target)
    const own = hit ? '' : norm(originalTextOf(target) ?? ownText(target))
    const note = own && own.length <= 200 ? own : ''
    if (!hit && !extras.length && !note) return null
    return { hit, extras, note }
  }

  function present(r, x, y, pinned) {
    if (r.hit) showBox(r.hit.el)
    else box.style.display = 'none'
    showCard(r.hit?.keys ?? [], x, y, pinned, r.extras, r.note)
  }

  let raf = 0
  let lastMove = null
  function refreshHover() {
    if (!state.inspect || state.pinned || !lastMove) return
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      const r = evaluate(lastMove.target)
      if (!r) return hideHover()
      present(r, lastMove.x, lastMove.y, false)
    })
  }

  function onMove(e) {
    lastMove = { target: e.target, x: e.clientX, y: e.clientY }
    refreshHover()
  }

  function onClick(e) {
    if (!state.inspect || !e.altKey || host.contains(e.target)) return
    const r = evaluate(e.target)
    if (!r) return
    e.preventDefault()
    e.stopImmediatePropagation()
    state.pinned = r
    present(r, e.clientX, e.clientY, true)
  }

  function onMutations(records) {
    if (state.muted) return
    recordAppeared(records)
    scheduleScan()
    refreshHover()
  }

  function onKey(e) {
    if (e.key === 'Escape' && state.pinned) {
      e.stopImmediatePropagation()
      unpin()
    }
  }

  function renderStats() {
    const base = state.flat.get(state.locales[0])
    const total = base?.size ?? 0
    $('.stats').textContent = state.locales
      .slice(1)
      .map((l) => {
        const m = state.flat.get(l)
        const done = base ? [...base.keys()].filter((k) => m?.get(k)).length : 0
        return `${l} ${done}/${total}`
      })
      .join(' · ')
    $('.stats').title = 'Keys with a non-empty value, compared with the first locale'
  }

  function renderResults() {
    const q = search.value.trim().toLowerCase()
    if (!q) {
      results.style.display = 'none'
      return
    }
    const hits = []
    const keys = new Set(state.locales.flatMap((l) => [...(state.flat.get(l)?.keys() ?? [])]))
    for (const key of keys) {
      const values = state.locales.map((l) => state.flat.get(l)?.get(key) ?? '')
      if (key.toLowerCase().includes(q) || values.some((v) => v.toLowerCase().includes(q))) hits.push({ key, value: values.find(Boolean) ?? '' })
      if (hits.length >= 60) break
    }
    results.innerHTML = hits.length
      ? hits.map((h) => `<div class="row" data-key="${esc(h.key)}"><div class="k">${esc(h.key)}</div><div class="v">${esc(h.value)}</div></div>`).join('')
      : '<div class="row">No match</div>'
    results.style.display = 'block'
    results.style.bottom = `${innerHeight - $('.bar').getBoundingClientRect().top + 8}px`
  }

  function selectKey(key, row) {
    results.querySelectorAll('.row.sel').forEach((r) => r.classList.remove('sel'))
    row.classList.add('sel')
    state.targetKey = key
    state.pinned = { keys: [key] }
    box.style.display = 'none'
    showCard([key], 0, 0, true)
    card.insertAdjacentHTML('beforeend', '<div class="note count"></div>')
    let targets = []
    mute(() => (targets = markTargets()))
    const bar = $('.bar').getBoundingClientRect()
    const list = results.getBoundingClientRect()
    const besideList = list.right + 8 + card.offsetWidth <= innerWidth - 8
    if (!besideList) results.style.display = 'none'
    card.style.left = `${besideList ? list.right + 8 : 12}px`
    card.style.top = `${Math.max(8, bar.top - 8 - card.offsetHeight)}px`
    if (targets[0]) targets[0].scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function setToggle(name, on) {
    state[name] = on
    root.querySelector(`[data-t="${name}"]`).classList.toggle('on', on)
    if (name === 'inspect' && !on) unpin()
    if (name === 'keys' && !on) restoreText()
    scan()
  }

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button, .row')
    if (!t) return
    if (t.dataset.copy) {
      await navigator.clipboard.writeText(t.dataset.copy).catch(() => {})
      t.textContent = 'Copied'
      setTimeout(() => (t.textContent = 'Copy'), 1000)
    } else if (t.hasAttribute('data-unpin')) unpin()
    else if (t.dataset.t === 'close') destroy()
    else if (t.dataset.t) setToggle(t.dataset.t, !state[t.dataset.t])
    else if (t.dataset.key) selectKey(t.dataset.key, t)
  })
  search.addEventListener('input', renderResults)
  search.addEventListener('keydown', (e) => e.stopPropagation())

  function destroy() {
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('scroll', hideHover, true)
    state.observer?.disconnect()
    restoreText()
    document.querySelectorAll('[data-i18n-inspector]').forEach((el) => el.removeAttribute('data-i18n-inspector'))
    clearTargets()
    state.restoreHandlers.forEach((fn) => fn())
    host.remove()
    pageStyle.remove()
    delete window.__i18nInspector
  }

  async function init() {
    state.composers = findComposers()
    if (!state.composers.length) {
      alert('i18n Inspector: no vue-i18n instance found on this page.')
      return
    }
    window.__i18nInspector = { destroy, state }
    document.documentElement.append(pageStyle, host)
    $('.stats').textContent = 'loading languages…'
    state.locales = findLocales()
    hookComposers()
    await loadAllLocales()
    state.locales = state.locales.filter((l) => loaded().has(l))
    buildIndex()
    renderStats()
    setToggle('inspect', true)
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', hideHover, true)
    state.observer = new MutationObserver(onMutations)
    state.observer.observe(document.body, { subtree: true, childList: true, characterData: true })
  }

  init()
})()
