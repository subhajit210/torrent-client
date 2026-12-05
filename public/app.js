// torrex frontend: submit -> live progress over WebSocket -> download
const $ = (id) => document.getElementById(id)
const SESSION_KEY = 'torrex:session'
let socket = null

// ─── Formatting ───────────────────────────────────────────────
function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`
}

function formatEta(seconds) {
  if (seconds == null) return '—'
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

// ─── View switching ───────────────────────────────────────────
function show(view) {
  for (const id of ['view-home', 'view-progress', 'view-done']) $(id).hidden = id !== view
  $('info').hidden = view === 'view-home'
}

function showError(message) {
  $('error').textContent = message
  $('error').hidden = !message
}

function setBusy(busy) {
  $('loading').hidden = !busy
  for (const el of document.querySelectorAll('#view-home input, #view-home button')) el.disabled = busy
}

function reset() {
  socket?.close()
  localStorage.removeItem(SESSION_KEY)
  $('magnet').value = ''
  $('poster').hidden = true
  setBusy(false)
  show('view-home')
}

// ─── Torrent info card (name first, then enriched from TMDB) ──
async function renderInfo(session) {
  $('title').textContent = session.name
  $('meta').textContent = `${formatBytes(session.size)} · ${session.fileCount} file${session.fileCount > 1 ? 's' : ''}`
  $('overview').textContent = ''

  const res = await fetch(`/api/metadata?name=${encodeURIComponent(session.name)}`)
  const tmdb = res.ok ? await res.json() : {}
  if (!tmdb.found) return
  $('title').textContent = tmdb.year ? `${tmdb.title} (${tmdb.year})` : tmdb.title
  if (tmdb.rating) $('meta').textContent += ` · ★ ${tmdb.rating}`
  $('overview').textContent = tmdb.overview
  if (tmdb.poster) {
    $('poster').src = tmdb.poster
    $('poster').hidden = false
  }
}

// ─── Progress ─────────────────────────────────────────────────
function render(state) {
  if (state.status === 'done') {
    $('save').href = `/api/torrents/${state.id}/file`
    return show('view-done')
  }
  if (state.status === 'error') {
    reset()
    return showError(state.error || 'Download failed.')
  }
  const percent = (state.progress * 100).toFixed(1)
  $('bar-fill').style.width = `${percent}%`
  $('percent').textContent = `${percent}%`
  $('speed').textContent = `${formatBytes(state.speed)}/s`
  $('peers').textContent = state.peers
  $('eta').textContent = formatEta(state.eta)
}

function follow(session) {
  localStorage.setItem(SESSION_KEY, session.id)
  showError('')
  setBusy(false)
  renderInfo(session)
  show('view-progress')
  render(session)
  if (session.status !== 'downloading') return

  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  socket = new WebSocket(`${scheme}://${location.host}/ws/${session.id}`)
  socket.onmessage = (event) => render(JSON.parse(event.data))
}

// ─── Submitting ───────────────────────────────────────────────
async function submit(body) {
  showError('')
  setBusy(true)
  try {
    const res = await fetch('/api/torrents', {
      method: 'POST',
      ...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error)
    follow(data)
  } catch (err) {
    setBusy(false)
    showError(err.message || 'Something went wrong.')
  }
}

function uploadFile(file) {
  if (!file?.name.toLowerCase().endsWith('.torrent')) return showError('Please choose a .torrent file.')
  const form = new FormData()
  form.append('torrent', file)
  submit(form)
}

$('magnet-form').addEventListener('submit', (e) => {
  e.preventDefault()
  submit({ magnet: $('magnet').value.trim() })
})
$('file').addEventListener('change', (e) => uploadFile(e.target.files[0]))
$('drop').addEventListener('dragover', (e) => e.preventDefault())
$('drop').addEventListener('drop', (e) => {
  e.preventDefault()
  uploadFile(e.dataTransfer.files[0])
})

$('cancel').addEventListener('click', async () => {
  const id = localStorage.getItem(SESSION_KEY)
  if (id) await fetch(`/api/torrents/${id}`, { method: 'DELETE' })
  reset()
})
$('new').addEventListener('click', reset)

// ─── Resume: reopening the page picks the running download back up ──
;(async () => {
  const id = localStorage.getItem(SESSION_KEY)
  if (!id) return show('view-home')
  const res = await fetch(`/api/torrents/${id}`)
  if (res.ok) follow(await res.json())
  else reset()
})()
