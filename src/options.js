const fields = ['locales', 'storageKey']
const status = document.getElementById('status')

chrome.storage.sync.get({ locales: '', storageKey: '' }).then((saved) => {
  for (const f of fields) document.getElementById(f).value = saved[f]
})

document.getElementById('save').addEventListener('click', async () => {
  const values = Object.fromEntries(fields.map((f) => [f, document.getElementById(f).value.trim()]))
  await chrome.storage.sync.set(values)
  status.textContent = 'Saved. Turn the inspector off and on to apply.'
  setTimeout(() => (status.textContent = ''), 3000)
})
