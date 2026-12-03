# i18n Inspector

Browser extension (Chrome / Edge, Manifest V3). On any [vue-i18n](https://vue-i18n.intlify.dev/) app it shows which translation key a label comes from and the value of that key in every language. Made for translators and developers who need to find the key behind a label without searching the locale files.

## Install

1. Download `i18n-inspector-vX.Y.Z.zip` from the [latest release](../../releases/latest) and unzip it.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder (from a clone: the `src/` folder).
4. Pin the extension. Click its icon (or press `Alt+Shift+K`) on an app tab to toggle the inspector.

## Use

| Control              | What it does |
| -------------------- | ------------ |
| **Inspect**          | Hover a label to see its key and every translation. The card says where the text came from (label text, aria-label, title, placeholder) and whether the key is **confirmed** (vue-i18n rendered it with this text) or only a **text match**. Tooltips, menus and toasts that appear while you hover are listed under "Appeared while hovering". Text without a key says so. `Alt+click` pins the card so you can copy keys; `Esc` releases it. |
| **Outline**          | Outlines every label: purple = one key, amber = several keys share the text, rose dotted = no key (hard-coded or data). A legend with counts appears under the toolbar. |
| **Show keys**        | Replaces labels with their keys on screen. Only the display changes, and turning it off restores the text. |
| **Search**           | Finds keys by key or text. Keys visible on screen come first. Click a result (or use `↓` and `Enter` in the search box) to pin its translations and outline every place it is used in blue. |
| **Language chips**   | `DE 410/411` = keys with a German text out of all keys. Click a chip to list the missing ones. |
| Grip, —, ✕           | Drag the grip (or focus it and use the arrow keys) to move the toolbar; the position is kept per site. — collapses the toolbar, ✕ turns the inspector off. |

## Options

Right-click the icon → **Options**. Both fields are optional.

- **Languages to show**: for example `en, de, it`. Empty = the languages the app has loaded, plus any `*SUPPORTED_LOCALES` value found in a Pinia store.
- **Language setting key**: the `localStorage` key where the app keeps the user's language (for example a VueUse `useLocalStorage` ref). When set, languages that load on demand get loaded by switching this key briefly. Without it, only already-loaded languages are shown.

## How it works

- Injected on demand into the page's main world (`activeTab` + `scripting`, no host permissions, nothing runs until you click).
- Finds every Vue app (`[data-v-app]`) and its vue-i18n instance (composition and legacy mode).
- Hooks the post-translation handler to record `rendered text → key`, including interpolated values. Static values are indexed as well; `{param}` placeholders and `a | b` plural forms become patterns.
- Cycles the app through every loaded locale once at start, so cached computed labels re-render and get recorded, then restores the original locale. Expect one short flicker.
- Turning it off removes the hook, the outlines and the UI, and restores replaced text.

## Limits

- Text that is not produced by vue-i18n (backend data, user input) is not matched.
- The same text from several keys shows all candidates; the page cannot tell which one rendered it.
- Production builds that strip `__vue_app__` from the mount element are not supported.

## Demo

```sh
python -m http.server 5599
```

Open `http://localhost:5599/demo/`. The **Toggle inspector** button loads `src/inspector.js` without the extension.

## Release

Bump `version` in `src/manifest.json`, commit, then push a matching tag (`git tag v0.2.0 && git push origin v0.2.0`). The Release workflow zips `src/` and attaches it to a GitHub release.

## License

[MIT](LICENSE)
