chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return
  const target = { tabId: tab.id }
  try {
    const config = await chrome.storage.sync.get({ locales: '', storageKey: '' })
    await chrome.scripting.executeScript({
      target,
      world: 'MAIN',
      func: (cfg) => {
        window.__i18nInspectorConfig = cfg
      },
      args: [config]
    })
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['inspector.js'] })
  } catch (error) {
    console.warn('[i18n Inspector] cannot run on this tab:', error)
  }
})
