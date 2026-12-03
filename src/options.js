const fields = ['locales', 'storageKey']

chrome.storage.sync.get({ locales: '', storageKey: '' }).then((saved) => {
  for (const f of fields) document.getElementById(f).value = saved[f]
})

document.getElementById('save').addEventListener('click', async () => {
  const values = Object.fromEntries(fields.map((f) => [f, document.getElementById(f).value.trim()]))
  await chrome.storage.sync.set(values)
  const status = document.getElementById('status')
  status.textContent = 'Saved'
  setTimeout(() => (status.textContent = ''), 1500)
})
