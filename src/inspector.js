;(() => {
  if (window.__i18nInspector) {
    window.__i18nInspector.destroy()
    return
  }

  const ATTRS = ['aria-label', 'title', 'placeholder']
  const MAX_TEXT = 400
  const APPEARED_MS = 4000
  const RESULT_LIMIT = 80
  const POSITION_KEY = 'i18n-inspector:position'
  const LETTER = /\p{L}/u
  const ZERO_WIDTH = /[​-‏⁠﻿]/g

  const state = {
    composers: [],
    locales: [],
    flat: new Map(),
    exact: new Map(),
    patterns: [],
    runtime: new Map(),
    ready: false,
    inspect: true,
    outline: false,
    keys: false,
    collapsed: false,
    pinned: null,
    replaced: new Map(),
    restoreHandlers: [],
    observer: null,
    muted: false,
    rescanTimer: 0,
    appeared: [],
    targetKey: null,
    list: null,
    activeRow: -1,
    counts: { one: 0, many: 0, none: 0 }
  }

  const norm = (s) => (s ?? '').replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim()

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
    const rendered = state.runtime.get(t) ?? new Set()
    const keys = new Set([...rendered, ...(state.exact.get(t) ?? [])])
    if (keys.size === 0) for (const p of state.patterns) if (p.re.test(t)) keys.add(p.key)
    return [...keys].sort((a, b) => Number(rendered.has(b)) - Number(rendered.has(a)))
  }

  const isRendered = (text, key) => state.runtime.get(norm(text))?.has(key) ?? false

  const ownText = (el) =>
    [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.nodeValue)
      .join(' ')

  function originalTextOf(el) {
    const parts = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && state.replaced.has(n))
    return parts.length ? parts.map((n) => state.replaced.get(n).original).join(' ') : null
  }

  function matchElement(start) {
    let el = start
    for (let depth = 0; el && el !== document.body && depth < 5; depth++, el = el.parentElement) {
      if (el === host) return null
      const candidates = [{ source: 'text', text: originalTextOf(el) ?? ownText(el) }]
      for (const a of ATTRS) if (el.hasAttribute?.(a)) candidates.push({ source: a, text: el.getAttribute(a) })
      if (!state.replaced.size && el.textContent && el.textContent.length <= MAX_TEXT) candidates.push({ source: 'text', text: el.textContent })
      for (const c of candidates) {
        const keys = lookup(c.text)
        if (keys.length) return { el, keys, text: norm(c.text), source: c.source }
      }
    }
    return null
  }

  function walkTextNodes(cb) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement
        if (!p || p.closest('script,style,noscript,textarea') || p === host || host.contains(p)) return NodeFilter.FILTER_REJECT
        return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
      }
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) cb(n)
  }

  const textOf = (n) => state.replaced.get(n)?.original ?? n.nodeValue

  function keysOnScreen() {
    const keys = new Set()
    walkTextNodes((n) => lookup(textOf(n)).forEach((k) => keys.add(k)))
    for (const a of ATTRS) document.querySelectorAll(`[${a}]`).forEach((el) => !host.contains(el) && lookup(el.getAttribute(a)).forEach((k) => keys.add(k)))
    return keys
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

  function clearMarks(attr) {
    document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr))
  }

  function markTargets() {
    clearMarks('data-i18n-target')
    if (!state.targetKey) return []
    const targets = new Set()
    walkTextNodes((n) => lookup(textOf(n)).includes(state.targetKey) && targets.add(n.parentElement))
    for (const a of ATTRS) {
      document.querySelectorAll(`[${a}]`).forEach((el) => {
        if (!host.contains(el) && lookup(el.getAttribute(a)).includes(state.targetKey)) targets.add(el)
      })
    }
    targets.forEach((el) => el.setAttribute('data-i18n-target', ''))
    const count = root.querySelector('[data-count]')
    if (count) count.textContent = targets.size ? `${targets.size} ${targets.size === 1 ? 'place' : 'places'} outlined in blue on this screen.` : 'Not visible on this screen right now.'
    return [...targets]
  }

  function scan() {
    mute(() => {
      clearMarks('data-i18n-inspector')
      for (const [node, entry] of state.replaced) if (!node.isConnected || node.nodeValue !== entry.shown) state.replaced.delete(node)
      markTargets()
      const counts = { one: 0, many: 0, none: 0 }
      if (state.outline || state.keys) {
        walkTextNodes((node) => {
          const current = state.replaced.get(node)
          const text = current ? current.original : node.nodeValue
          const keys = lookup(text)
          const parent = node.parentElement
          if (!keys.length) {
            const t = norm(text)
            if (state.outline && !current && LETTER.test(t) && t.length <= 200 && !parent.hasAttribute('data-i18n-inspector')) {
              parent.setAttribute('data-i18n-inspector', 'none')
              counts.none++
            }
            return
          }
          if (state.outline) {
            const kind = keys.length > 1 ? 'many' : 'one'
            if (parent.getAttribute('data-i18n-inspector') !== kind) counts[kind]++
            parent.setAttribute('data-i18n-inspector', kind)
          }
          if (state.keys && !current) {
            const shown = keys.length > 1 ? `${keys[0]} (+${keys.length - 1})` : keys[0]
            state.replaced.set(node, { original: node.nodeValue, shown })
            node.nodeValue = shown
          }
        })
        if (state.outline) {
          for (const a of ATTRS) {
            document.querySelectorAll(`[${a}]`).forEach((el) => {
              if (host.contains(el) || el.hasAttribute('data-i18n-inspector')) return
              const keys = lookup(el.getAttribute(a))
              if (!keys.length) return
              const kind = keys.length > 1 ? 'many' : 'one'
              el.setAttribute('data-i18n-inspector', kind)
              counts[kind]++
            })
          }
        }
      }
      state.counts = counts
      renderLegend()
    })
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
    [data-i18n-inspector="one"] { outline: 2px dashed #8b5cf6 !important; outline-offset: 1px !important; }
    [data-i18n-inspector="many"] { outline: 2px dashed #f59e0b !important; outline-offset: 1px !important; }
    [data-i18n-inspector="none"] { outline: 2px dotted #f43f5e !important; outline-offset: 1px !important; }
    [data-i18n-target] { outline: 2px solid #2563eb !important; outline-offset: 2px !important; background-color: rgba(37, 99, 235, 0.16) !important; }
  `

  const icon = (d, size = 16) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const ICONS = {
    grip: icon('<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>'),
    search: icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 14),
    close: icon('<path d="M18 6 6 18M6 6l12 12"/>'),
    minimize: icon('<path d="M5 12h14"/>'),
    expand: icon('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
    copy: icon('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>', 14),
    back: icon('<path d="m15 18-6-6 6-6"/>', 14)
  }

  const host = document.createElement('div')
  host.id = 'i18n-inspector-root'
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .ui {
        --bg:#ffffff; --raised:#f5f6f8; --line:#e2e5ea; --fg:#1b1e24; --muted:#59606d;
        --accent:#6d28d9; --accent-bg:#efe8fd; --blue:#1d4ed8; --blue-bg:#e4ecfd; --amber:#a35a00; --rose:#be123c; --rose-bg:#fdecef;
        --scroll:#c3c8d0; --shadow:0 10px 30px rgba(15, 18, 25, .16), 0 2px 6px rgba(15, 18, 25, .08);
        font: 12.5px/1.45 ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif; color: var(--fg);
      }
      @media (prefers-color-scheme: dark) {
        .ui {
          --bg:#16181d; --raised:#1f2229; --line:#30343e; --fg:#e8eaef; --muted:#a2a9b6;
          --accent:#b79bff; --accent-bg:#2c2545; --blue:#7fb0ff; --blue-bg:#1c2a45; --amber:#f5b94a; --rose:#ff8fa3; --rose-bg:#3a1f27;
          --scroll:#454b57; --shadow:0 12px 32px rgba(0, 0, 0, .5), 0 2px 6px rgba(0, 0, 0, .35);
        }
      }
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      ::selection { background: var(--accent-bg); color: var(--fg); }
      button { font: inherit; color: inherit; cursor: pointer; }
      button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
      code { font: 12px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; }
      .scroll { overflow: auto; scrollbar-width: thin; scrollbar-color: var(--scroll) transparent; scrollbar-gutter: stable; }
      .scroll::-webkit-scrollbar { width: 10px; }
      .scroll::-webkit-scrollbar-thumb { background: var(--scroll); border-radius: 10px; border: 3px solid var(--bg); }
      .scroll::-webkit-scrollbar-track { background: transparent; }
      .panel { pointer-events: auto; position: fixed; background: var(--bg); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow); }

      .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 6px 6px 6px 4px; width: max-content; max-width: calc(100vw - 16px); }
      .grip { display: grid; place-items: center; width: 22px; height: 28px; border: 0; background: none; color: var(--muted); cursor: grab; border-radius: 6px; touch-action: none; }
      .grip:active { cursor: grabbing; }
      .brand { font-weight: 600; font-size: 13px; padding-right: 4px; white-space: nowrap; }
      .group { display: flex; gap: 4px; }
      .toggle { height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--line); background: var(--raised); white-space: nowrap; }
      .toggle:hover { border-color: var(--muted); }
      .toggle[aria-pressed="true"] { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); font-weight: 600; }
      .search { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 4px 0 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--raised); color: var(--muted); flex: 1 1 180px; min-width: 160px; max-width: 280px; }
      .search:focus-within { border-color: var(--accent); }
      .search input { flex: 1; min-width: 0; border: 0; background: none; color: var(--fg); font: inherit; outline: none; }
      .search input::placeholder { color: var(--muted); }
      .iconbtn { display: grid; place-items: center; width: 28px; height: 28px; border: 1px solid transparent; border-radius: 6px; background: none; color: var(--muted); flex: none; }
      .iconbtn:hover { color: var(--fg); background: var(--raised); border-color: var(--line); }
      .search .iconbtn { width: 22px; height: 22px; }
      .coverage { display: flex; gap: 4px; }
      .chip { height: 28px; padding: 0 8px; border: 1px solid var(--line); border-radius: 6px; background: none; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .chip strong { color: var(--fg); font-weight: 600; margin-right: 4px; }
      .chip.gap strong { color: var(--amber); }
      .chip:hover, .chip[aria-pressed="true"] { border-color: var(--accent); color: var(--fg); }
      .status { color: var(--muted); padding: 0 4px; white-space: nowrap; }
      .status.error { color: var(--rose); }
      .end { display: flex; gap: 2px; margin-left: auto; }
      .bar.collapsed .group, .bar.collapsed .search, .bar.collapsed .coverage, .bar.collapsed .status { display: none; }
      .legend { display: flex; flex-wrap: wrap; gap: 4px 12px; width: 100%; padding: 2px 6px 0 30px; color: var(--muted); font-size: 11.5px; }
      .legend[hidden], .bar.collapsed .legend { display: none; }
      .swatch { display: inline-block; width: 14px; height: 10px; margin-right: 5px; vertical-align: -1px; border-radius: 2px; }
      .swatch.one { border: 2px dashed #8b5cf6; } .swatch.many { border: 2px dashed #f59e0b; } .swatch.none { border: 2px dotted #f43f5e; }

      .box { position: fixed; display: none; border: 2px solid var(--accent); border-radius: 4px; pointer-events: none; }
      .card { width: 380px; max-width: calc(100vw - 16px); display: none; flex-direction: column; max-height: min(70vh, 560px); }
      .card:not(.pinned) { pointer-events: none; }
      .card.pinned { border-color: var(--accent); }
      .card-head { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; border-bottom: 1px solid var(--line); }
      .card-head .title { font-weight: 600; flex: 1; }
      .card-head .back { display: inline-flex; align-items: center; gap: 2px; height: 26px; padding: 0 8px 0 4px; border: 1px solid var(--line); border-radius: 6px; background: var(--raised); }
      .card-body { padding: 10px 12px; }
      .card-foot { padding: 8px 12px; border-top: 1px solid var(--line); color: var(--muted); font-size: 11.5px; }
      .card-foot:empty { display: none; }
      .context { margin: 0 0 8px; color: var(--muted); }
      .context q { color: var(--fg); }
      .entry + .entry { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
      .entry-head { display: flex; align-items: center; gap: 8px; }
      .entry-head code { flex: 1; font-weight: 600; overflow-wrap: anywhere; }
      .tag { flex: none; font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
      .tag.rendered { color: var(--accent); border-color: var(--accent); }
      .copy { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--raised); flex: none; }
      .copy:hover { border-color: var(--accent); }
      .values { display: grid; grid-template-columns: 28px 1fr; gap: 0 8px; margin: 6px 0 0; }
      .values dt, .values dd { margin: 0; padding: 4px 0; border-top: 1px solid var(--line); }
      .values dt { color: var(--muted); font-weight: 600; font-size: 11px; letter-spacing: .02em; padding-top: 5px; }
      .values dt.cur { color: var(--accent); }
      .values dd { overflow-wrap: anywhere; }
      .empty { color: var(--amber); }
      .nokey { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--rose-bg); color: var(--fg); }
      .nokey strong { color: var(--rose); }
      .section-title { margin: 14px 0 8px; padding-top: 10px; border-top: 2px solid var(--line); font-size: 12px; font-weight: 600; }
      .plain { margin: 0 0 8px; }
      .plain .tag { margin-left: 6px; color: var(--rose); border-color: var(--rose); }
      .note { margin: 8px 0 0; color: var(--muted); }
      .located { margin: 10px 0 0; padding: 6px 10px; border-radius: 8px; background: var(--blue-bg); color: var(--blue); }

      .results { width: 560px; max-width: calc(100vw - 16px); display: none; flex-direction: column; max-height: min(55vh, 460px); }
      .results-head { display: flex; justify-content: space-between; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 11.5px; }
      .results-head strong { color: var(--fg); font-weight: 600; }
      .result { display: block; width: 100%; text-align: left; padding: 7px 12px; border: 0; border-top: 1px solid var(--line); background: none; }
      .result:first-child { border-top: 0; }
      .result:hover, .result.active { background: var(--raised); }
      .result.selected { background: var(--blue-bg); }
      .result .line { display: flex; align-items: center; gap: 8px; }
      .result code { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .result .tag.here { color: var(--blue); border-color: var(--blue); }
      .result .value { display: block; margin-top: 1px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .results .none { padding: 14px 12px; color: var(--muted); }
    </style>
    <div class="ui">
      <div class="box"></div>
      <div class="panel results" role="listbox" aria-label="Matching keys">
        <div class="results-head"><span data-results-title></span><span>Click a key to locate it · Esc closes</span></div>
        <div class="list scroll"></div>
      </div>
      <div class="panel card" role="dialog" aria-label="Translation details">
        <div class="card-head" hidden></div>
        <div class="card-body scroll"></div>
        <div class="card-foot"></div>
      </div>
      <div class="panel bar" role="toolbar" aria-label="i18n Inspector">
        <button class="grip" data-grip title="Drag to move the toolbar" aria-label="Move toolbar">${ICONS.grip}</button>
        <span class="brand">i18n Inspector</span>
        <div class="group">
          <button class="toggle" data-t="inspect" aria-pressed="true" title="Hover any label to see its key and every translation. Alt+click pins the card.">Inspect</button>
          <button class="toggle" data-t="outline" aria-pressed="false" title="Outline every label on the page by match type">Outline</button>
          <button class="toggle" data-t="keys" aria-pressed="false" title="Show keys instead of translated text. Only the display changes.">Show keys</button>
        </div>
        <label class="search">${ICONS.search}<input type="text" placeholder="Search keys or text" aria-label="Search keys or text" autocomplete="off" spellcheck="false" /><button class="iconbtn" data-clear hidden aria-label="Clear search" title="Clear search">${ICONS.close}</button></label>
        <span class="status">Loading languages…</span>
        <div class="coverage" hidden></div>
        <div class="end">
          <button class="iconbtn" data-collapse aria-label="Collapse toolbar" title="Collapse toolbar">${ICONS.minimize}</button>
          <button class="iconbtn" data-close aria-label="Turn off the inspector" title="Turn off (Alt+Shift+K)">${ICONS.close}</button>
        </div>
        <div class="legend" hidden></div>
      </div>
    </div>
  `
  const $ = (s) => root.querySelector(s)
  const bar = $('.bar')
  const box = $('.box')
  const card = $('.card')
  const cardHead = $('.card-head')
  const cardBody = $('.card-body')
  const cardFoot = $('.card-foot')
  const results = $('.results')
  const list = $('.list')
  const search = $('.search input')
  const status = $('.status')
  const coverage = $('.coverage')
  const legend = $('.legend')

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const currentLocale = () => (state.composers[0] ? getLocale(state.composers[0]) : undefined)
  const fallbackLocale = () => getFallback(state.composers[0]) ?? state.locales[0]
  const names = (() => {
    try {
      return new Intl.DisplayNames(['en'], { type: 'language' })
    } catch {
      return null
    }
  })()
  const localeName = (l) => names?.of(l) ?? l
  const SOURCE_LABEL = { text: 'Label text', 'aria-label': 'Screen-reader label (aria-label)', title: 'Tooltip attribute (title)', placeholder: 'Placeholder' }

  function renderEntry(key, { pinned, text }) {
    const rendered = text !== undefined && isRendered(text, key)
    const tag = text === undefined ? '' : rendered ? '<span class="tag rendered" title="vue-i18n rendered this key with this exact text on this page">confirmed</span>' : '<span class="tag" title="Only the text matches. Another key, or a hard-coded string, may have produced it.">text match</span>'
    const rows = state.locales
      .map((l) => {
        const v = state.flat.get(l)?.get(key)
        const cell = v === undefined ? '<span class="empty">missing</span>' : v === '' ? `<span class="empty">empty, shows ${esc(fallbackLocale().toUpperCase())}</span>` : esc(v)
        const cur = l === currentLocale() ? ' cur' : ''
        return `<dt class="${cur}" title="${esc(localeName(l))}${cur ? ' (current)' : ''}">${esc(l.toUpperCase())}</dt><dd>${cell}</dd>`
      })
      .join('')
    const copy = pinned ? `<button class="copy" data-copy="${esc(key)}" title="Copy key">${ICONS.copy}<span>Copy</span></button>` : ''
    return `<section class="entry"><div class="entry-head"><code>${esc(key).replace(/\./g, '.<wbr>')}</code>${tag}${copy}</div><dl class="values">${rows}</dl></section>`
  }

  function renderCard(view, pinned) {
    const parts = []
    if (view.note) parts.push(`<p class="nokey"><strong>No translation key.</strong> <q>${esc(view.note)}</q> is not produced by vue-i18n. It is hard-coded in the app or comes from data.</p>`)
    if (view.hit) {
      parts.push(`<p class="context">${esc(SOURCE_LABEL[view.hit.source] ?? 'Text')}: <q>${esc(view.hit.text)}</q></p>`)
      if (view.hit.keys.length > 1) parts.push(`<p class="context">${view.hit.keys.length} keys have this text.</p>`)
      parts.push(view.hit.keys.map((k) => renderEntry(k, { pinned, text: view.hit.text })).join(''))
    }
    if (view.key) parts.push(renderEntry(view.key, { pinned }), '<p class="located" data-count></p>')
    const shown = new Set(view.hit?.keys ?? [])
    const extras = (view.extras ?? []).filter((a) => !a.keys.length || a.keys.some((k) => !shown.has(k)))
    if (extras.length) {
      parts.push('<h3 class="section-title">Appeared while hovering</h3>')
      for (const a of extras) {
        if (!a.keys.length) parts.push(`<p class="plain"><q>${esc(a.text)}</q><span class="tag">no key</span></p>`)
        else parts.push(a.keys.filter((k) => !shown.has(k)).map((k) => (shown.add(k), renderEntry(k, { pinned, text: a.text }))).join(''))
      }
    }
    cardBody.innerHTML = parts.join('')
    cardHead.hidden = !pinned
    cardHead.innerHTML = pinned
      ? `${view.fromList && results.style.display === 'none' ? `<button class="back" data-back>${ICONS.back}<span>Results</span></button>` : ''}<span class="title">${view.key ? 'Search result' : 'Pinned'}</span><button class="iconbtn" data-unpin aria-label="Close" title="Close (Esc)">${ICONS.close}</button>`
      : ''
    cardFoot.textContent = pinned ? '' : view.hit || view.extras?.length ? 'Alt+click to pin this card and copy keys.' : ''
    card.classList.toggle('pinned', pinned)
    card.style.display = 'flex'
  }

  function placeNear(x, y) {
    card.style.bottom = ''
    card.style.maxHeight = ''
    const w = card.offsetWidth
    const h = card.offsetHeight
    card.style.left = `${Math.max(8, Math.min(x + 16, innerWidth - w - 8))}px`
    card.style.top = `${y + 20 + h > innerHeight - 8 ? Math.max(8, y - h - 12) : y + 20}px`
  }

  function anchorToBar(panel, left) {
    const r = bar.getBoundingClientRect()
    const w = panel.offsetWidth
    panel.style.left = `${Math.max(8, Math.min(left ?? r.left, innerWidth - w - 8))}px`
    if (r.top > innerHeight / 2) {
      panel.style.top = ''
      panel.style.bottom = `${innerHeight - r.top + 8}px`
      panel.style.maxHeight = `${Math.min(r.top - 16, panel === card ? 560 : 460)}px`
    } else {
      panel.style.bottom = ''
      panel.style.top = `${r.bottom + 8}px`
      panel.style.maxHeight = `${Math.min(innerHeight - r.bottom - 16, panel === card ? 560 : 460)}px`
    }
  }

  function showBox(el) {
    const r = el.getBoundingClientRect()
    Object.assign(box.style, { display: 'block', left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` })
  }

  function hideHover() {
    box.style.display = 'none'
    if (!state.pinned) card.style.display = 'none'
  }

  function unpin() {
    state.pinned = null
    state.targetKey = null
    mute(() => clearMarks('data-i18n-target'))
    list.querySelectorAll('.selected').forEach((r) => r.classList.remove('selected'))
    card.style.display = 'none'
    card.style.bottom = ''
    box.style.display = 'none'
  }

  function recordAppeared(records) {
    const now = Date.now()
    const nodes = new Set()
    const floating = new Set()
    for (const r of records) {
      if (r.type === 'characterData') nodes.add(r.target)
      for (const n of r.addedNodes) {
        if (n.nodeType === Node.TEXT_NODE) nodes.add(n)
        else if (n.nodeType === Node.ELEMENT_NODE && n !== host) {
          const pos = getComputedStyle(n).position
          if (pos === 'fixed' || pos === 'absolute' || /tooltip|menu|dialog|alert|status/.test(n.getAttribute('role') ?? '')) floating.add(n)
          const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT)
          for (let t = w.nextNode(); t; t = w.nextNode()) nodes.add(t)
        }
      }
    }
    for (const n of nodes) {
      const el = n.parentElement
      if (!el || host.contains(el) || el.closest('script,style')) continue
      const text = norm(textOf(n))
      const keys = lookup(text)
      const isFloating = [...floating].some((f) => f.contains(el))
      if (!keys.length && !(isFloating && LETTER.test(text) && text.length <= 200)) continue
      state.appeared = state.appeared.filter((a) => a.el !== el)
      state.appeared.push({ el, keys, text, at: now })
    }
    state.appeared = state.appeared.filter((a) => a.el.isConnected && now - a.at < APPEARED_MS).slice(-12)
  }

  function appearedAround(anchor) {
    const now = Date.now()
    return state.appeared.filter((a) => a.el.isConnected && now - a.at < APPEARED_MS && a.el.getClientRects().length && !(anchor && (anchor.contains(a.el) || a.el.contains(anchor))))
  }

  function evaluate(target) {
    if (!(target instanceof Element) || target === host) return null
    const hit = matchElement(target)
    const extras = appearedAround(hit?.el ?? target)
    const own = hit ? '' : norm(originalTextOf(target) ?? ownText(target))
    const note = own && LETTER.test(own) && own.length <= 200 ? own : ''
    if (!hit && !extras.length && !note) return null
    return { hit, extras, note, el: hit?.el ?? target }
  }

  let raf = 0
  let lastMove = null
  function refreshHover() {
    if (!state.ready || !state.inspect || state.pinned || !lastMove) return
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      if (state.pinned) return
      const view = evaluate(lastMove.target)
      if (!view) return hideHover()
      if (view.hit) showBox(view.hit.el)
      else box.style.display = 'none'
      renderCard(view, false)
      placeNear(lastMove.x, lastMove.y)
    })
  }

  function onMove(e) {
    if (e.target === host) {
      lastMove = null
      if (!state.pinned) hideHover()
      return
    }
    lastMove = { target: e.target, x: e.clientX, y: e.clientY }
    refreshHover()
  }

  function onClick(e) {
    if (!state.ready || !state.inspect || !e.altKey || e.target === host) return
    const view = evaluate(e.target)
    if (!view) return
    e.preventDefault()
    e.stopImmediatePropagation()
    cancelAnimationFrame(raf)
    state.pinned = view
    if (view.hit) showBox(view.hit.el)
    renderCard(view, true)
    placeNear(e.clientX, e.clientY)
  }

  function onMutations(records) {
    if (state.muted) return
    recordAppeared(records)
    scheduleScan()
    refreshHover()
  }

  function onKey(e) {
    if (e.key !== 'Escape' || e.composedPath().includes(search)) return
    if (state.pinned) {
      e.stopImmediatePropagation()
      unpin()
    } else if (results.style.display !== 'none') {
      e.stopImmediatePropagation()
      closeResults()
    }
  }

  function renderCoverage() {
    const base = state.flat.get(fallbackLocale())
    const total = base?.size ?? 0
    coverage.innerHTML = state.locales
      .filter((l) => l !== fallbackLocale())
      .map((l) => {
        const m = state.flat.get(l)
        const done = base ? [...base.keys()].filter((k) => m?.get(k)).length : 0
        const gap = done < total
        return `<button class="chip${gap ? ' gap' : ''}" data-locale="${esc(l)}" aria-pressed="false" title="${done} of ${total} keys have a ${esc(localeName(l))} text.${gap ? ' Click to list the missing ones.' : ''}"><strong>${esc(l.toUpperCase())}</strong>${done}/${total}</button>`
      })
      .join('')
    coverage.hidden = !coverage.innerHTML
  }

  function renderLegend() {
    legend.hidden = !state.outline
    if (!state.outline) return
    const { one, many, none } = state.counts
    legend.innerHTML = `<span><i class="swatch one"></i>One key (${one})</span><span><i class="swatch many"></i>Several keys share the text (${many})</span><span><i class="swatch none"></i>No key: hard-coded or data (${none})</span>`
  }

  function allKeys() {
    return [...new Set(state.locales.flatMap((l) => [...(state.flat.get(l)?.keys() ?? [])]))].sort()
  }

  function openList(mode) {
    state.list = mode
    const onScreen = keysOnScreen()
    let rows = []
    let title = ''
    if (mode.type === 'search') {
      const q = mode.query.toLowerCase()
      rows = allKeys().filter((key) => key.toLowerCase().includes(q) || state.locales.some((l) => (state.flat.get(l)?.get(key) ?? '').toLowerCase().includes(q)))
      title = `<strong>${rows.length}</strong> ${rows.length === 1 ? 'key matches' : 'keys match'} “${esc(mode.query)}”`
    } else {
      rows = allKeys().filter((key) => !state.flat.get(mode.locale)?.get(key))
      title = `<strong>${rows.length}</strong> ${rows.length === 1 ? 'key has' : 'keys have'} no ${esc(localeName(mode.locale))} text`
    }
    rows.sort((a, b) => Number(onScreen.has(b)) - Number(onScreen.has(a)))
    const total = rows.length
    rows = rows.slice(0, RESULT_LIMIT)
    if (total > RESULT_LIMIT) title += `, showing the first ${RESULT_LIMIT}`
    $('[data-results-title]').innerHTML = title
    list.innerHTML = rows.length
      ? rows
          .map((key) => {
            const value = state.flat.get(currentLocale())?.get(key) || state.flat.get(fallbackLocale())?.get(key) || ''
            const here = onScreen.has(key) ? '<span class="tag here">on screen</span>' : ''
            return `<button class="result${key === state.targetKey ? ' selected' : ''}" role="option" data-key="${esc(key)}"><span class="line"><code>${esc(key)}</code>${here}</span><span class="value">${esc(value) || '&nbsp;'}</span></button>`
          })
          .join('')
      : `<div class="none">${mode.type === 'search' ? 'No key or text matches. Try part of a key, such as “toolbar”, or a word you see on screen.' : 'Every key has a text in this language.'}</div>`
    state.activeRow = -1
    results.style.display = 'flex'
    anchorToBar(results)
    coverage.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(mode.type === 'missing' && c.dataset.locale === mode.locale)))
  }

  function closeResults() {
    results.style.display = 'none'
    state.list = null
    coverage.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'))
  }

  function moveActive(delta) {
    const rows = [...list.querySelectorAll('.result')]
    if (!rows.length) return
    state.activeRow = (state.activeRow + delta + rows.length) % rows.length
    rows.forEach((r, i) => r.classList.toggle('active', i === state.activeRow))
    rows[state.activeRow].scrollIntoView({ block: 'nearest' })
  }

  function selectKey(key) {
    list.querySelectorAll('.result').forEach((r) => r.classList.toggle('selected', r.dataset.key === key))
    state.targetKey = key
    box.style.display = 'none'
    const fits = results.getBoundingClientRect().right + 8 + Math.min(380, innerWidth - 16) <= innerWidth - 8
    if (!fits) results.style.display = 'none'
    state.pinned = { key, fromList: true }
    renderCard(state.pinned, true)
    anchorToBar(card, fits ? results.getBoundingClientRect().right + 8 : undefined)
    let targets = []
    mute(() => (targets = markTargets()))
    if (targets[0]) targets[0].scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function keepBarEdge(change) {
    const before = bar.getBoundingClientRect()
    change()
    const after = bar.getBoundingClientRect()
    if (before.top > innerHeight / 2) bar.style.top = `${before.bottom - after.height}px`
    clampBar()
  }

  function setToggle(name, on) {
    state[name] = on
    root.querySelector(`[data-t="${name}"]`).setAttribute('aria-pressed', String(on))
    if (name === 'inspect' && !on) unpin()
    if (name === 'keys' && !on) restoreText()
    keepBarEdge(scan)
  }

  function setCollapsed(on) {
    keepBarEdge(() => applyCollapsed(on))
  }

  function applyCollapsed(on) {
    state.collapsed = on
    bar.classList.toggle('collapsed', on)
    const btn = $('[data-collapse]')
    btn.innerHTML = on ? ICONS.expand : ICONS.minimize
    btn.setAttribute('aria-label', on ? 'Expand toolbar' : 'Collapse toolbar')
    btn.title = on ? 'Expand toolbar' : 'Collapse toolbar'
    if (on) closeResults()
    clampBar()
  }

  function savePosition() {
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify({ left: parseFloat(bar.style.left), top: parseFloat(bar.style.top) }))
    } catch {}
  }

  function clampBar() {
    const r = bar.getBoundingClientRect()
    bar.style.left = `${Math.max(8, Math.min(r.left, innerWidth - r.width - 8))}px`
    bar.style.top = `${Math.max(8, Math.min(r.top, innerHeight - r.height - 8))}px`
  }

  function placeBar() {
    let saved = null
    try {
      saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null')
    } catch {}
    const r = bar.getBoundingClientRect()
    bar.style.left = `${saved?.left ?? (innerWidth - r.width) / 2}px`
    bar.style.top = `${saved?.top ?? innerHeight - r.height - 56}px`
    clampBar()
  }

  let drag = null
  $('[data-grip]').addEventListener('pointerdown', (e) => {
    const r = bar.getBoundingClientRect()
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }
    e.currentTarget.setPointerCapture(e.pointerId)
  })
  $('[data-grip]').addEventListener('pointermove', (e) => {
    if (!drag) return
    bar.style.left = `${e.clientX - drag.dx}px`
    bar.style.top = `${e.clientY - drag.dy}px`
    clampBar()
    if (results.style.display !== 'none') anchorToBar(results)
  })
  $('[data-grip]').addEventListener('pointerup', () => {
    if (!drag) return
    drag = null
    savePosition()
  })
  $('[data-grip]').addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
    if (!d) return
    e.preventDefault()
    bar.style.left = `${parseFloat(bar.style.left) + d[0]}px`
    bar.style.top = `${parseFloat(bar.style.top) + d[1]}px`
    clampBar()
    savePosition()
  })

  function onResize() {
    clampBar()
    if (results.style.display !== 'none') anchorToBar(results)
  }

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button')
    if (!t) return
    if (t.dataset.copy) {
      await navigator.clipboard.writeText(t.dataset.copy).catch(() => {})
      t.querySelector('span').textContent = 'Copied'
      setTimeout(() => t.isConnected && (t.querySelector('span').textContent = 'Copy'), 1200)
    } else if (t.hasAttribute('data-unpin')) unpin()
    else if (t.hasAttribute('data-back')) {
      unpin()
      if (state.list) openList(state.list)
    } else if (t.hasAttribute('data-close')) destroy()
    else if (t.hasAttribute('data-collapse')) setCollapsed(!state.collapsed)
    else if (t.hasAttribute('data-clear')) {
      search.value = ''
      t.hidden = true
      closeResults()
      search.focus()
    } else if (t.dataset.t) setToggle(t.dataset.t, !state[t.dataset.t])
    else if (t.dataset.locale) {
      if (state.list?.type === 'missing' && state.list.locale === t.dataset.locale) closeResults()
      else {
        search.value = ''
        $('[data-clear]').hidden = true
        openList({ type: 'missing', locale: t.dataset.locale })
      }
    } else if (t.dataset.key) selectKey(t.dataset.key)
  })

  search.addEventListener('input', () => {
    const q = search.value.trim()
    $('[data-clear]').hidden = !search.value
    if (q) openList({ type: 'search', query: q })
    else closeResults()
  })
  search.addEventListener('focus', () => {
    if (search.value.trim() && results.style.display === 'none') openList({ type: 'search', query: search.value.trim() })
  })
  search.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.style.display === 'none' && state.list) openList(state.list)
      moveActive(e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Enter') {
      const rows = [...list.querySelectorAll('.result')]
      const row = rows[Math.max(0, state.activeRow)]
      if (row) selectKey(row.dataset.key)
    } else if (e.key === 'Escape') {
      if (state.pinned) unpin()
      else if (results.style.display !== 'none') closeResults()
      else if (search.value) {
        search.value = ''
        $('[data-clear]').hidden = true
      } else search.blur()
    }
  })
  search.addEventListener('keyup', (e) => e.stopPropagation())

  function destroy() {
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('scroll', hideHover, true)
    window.removeEventListener('resize', onResize)
    state.observer?.disconnect()
    restoreText()
    clearMarks('data-i18n-inspector')
    clearMarks('data-i18n-target')
    state.restoreHandlers.forEach((fn) => fn())
    host.remove()
    pageStyle.remove()
    delete window.__i18nInspector
  }

  function fail(message) {
    status.textContent = message
    status.classList.add('error')
    bar.querySelectorAll('.group button, .search input').forEach((el) => (el.disabled = true))
    $('.search').hidden = true
    $('.group').hidden = true
    $('[data-collapse]').hidden = true
  }

  async function init() {
    window.__i18nInspector = { destroy, state }
    document.documentElement.append(pageStyle, host)
    placeBar()
    window.addEventListener('resize', onResize)
    state.composers = findComposers()
    if (!state.composers.length) {
      fail('No vue-i18n app found on this page.')
      return
    }
    state.locales = findLocales()
    hookComposers()
    await loadAllLocales()
    state.locales = state.locales.filter((l) => loaded().has(l))
    buildIndex()
    status.hidden = true
    renderCoverage()
    placeBar()
    state.ready = true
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
