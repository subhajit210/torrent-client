// ─── Torrex TUI Frontend ─────────────────────────────────────────

const API = '/api/torrent'

let currentSession = null
let ws = null
let skipNextPush = false // flag to avoid double-push on popstate

const VIEWS = ['home', 'preview', 'download', 'done']
const INFO_VIEWS = ['preview', 'download', 'done'] // views where torrent-info is visible

const $ = (sel) => document.querySelector(sel)

const magnetInput = $('#magnet-input')
const clearBtn = $('#clear-btn')
const fileInput = $('#file-input')
const uploadBox = $('#upload-box')
const statusMsg = $('#status-msg')
const startBtn = $('#start-btn')
const saveBtn = $('#save-btn')
const newBtn = $('#new-btn')
const cancelBtn = $('#cancel-btn')
const torrentInfo = $('#torrent-info')
const selectAll = $('#select-all')

// ─── Helpers ─────────────────────────────────────────────────────

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(i >= 2 ? 2 : 0)) + ' ' + sizes[i]
}

function showView(name) {
  for (const view of VIEWS) {
    const el = document.getElementById(`view-${view}`)
    if (el) el.classList.toggle('hidden', view !== name)
  }

  // Show torrent-info card for preview, download, and done views
  const showInfo = INFO_VIEWS.includes(name) && currentSession
  torrentInfo.classList.toggle('hidden', !showInfo)

  // Push browser history (so back button works)
  if (!skipNextPush) {
    if (!history.state || history.state.view !== name) {
      history.pushState({ view: name, session: currentSession }, '', '')
    } else {
      history.replaceState({ view: name, session: currentSession }, '', '')
    }
  }
  skipNextPush = false
}

function showError(msg) {
  statusMsg.textContent = msg
  statusMsg.classList.remove('hidden')
}

function hideError() {
  statusMsg.classList.add('hidden')
  statusMsg.textContent = ''
}

function setInputEnabled(enabled) {
  magnetInput.disabled = !enabled
}

let loadingStepsTimers = []

function runLoadingSteps(container) {
  container.innerHTML = `
    <div class="fetch-steps">
      <div class="fetch-step step-0"><span class="f-icon"></span> Parsing input...</div>
      <div class="fetch-step step-1"><span class="f-icon"></span> Booting torrent engine...</div>
      <div class="fetch-step step-2"><span class="f-icon"></span> Connecting to DHT swarm...</div>
      <div class="fetch-step step-3"><span class="f-icon"></span> Downloading metadata (.torrent)...</div>
    </div>
  `

  const steps = container.querySelectorAll('.fetch-step')
  
  function setStep(idx, state) {
    if (!steps[idx]) return
    const el = steps[idx]
    const icon = el.querySelector('.f-icon')
    el.className = `fetch-step fetch-step--${state}`
    
    if (state === 'done') {
      icon.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
    } else if (state === 'active') {
      icon.innerHTML = '<svg class="f-spinner" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg>'
    } else {
      icon.innerHTML = '<span class="f-dot"></span>'
    }
  }

  // Initialize
  setStep(0, 'pending'); setStep(1, 'pending'); setStep(2, 'pending'); setStep(3, 'pending');

  loadingStepsTimers.forEach(clearTimeout)
  loadingStepsTimers = []

  // Sequence
  setStep(0, 'active')
  
  loadingStepsTimers.push(setTimeout(() => {
    setStep(0, 'done')
    setStep(1, 'active')
  }, 300))

  loadingStepsTimers.push(setTimeout(() => {
    setStep(1, 'done')
    setStep(2, 'active')
  }, 1000))

  loadingStepsTimers.push(setTimeout(() => {
    setStep(2, 'done')
    setStep(3, 'active')
  }, 2500))
}

function stopLoadingSteps() {
  loadingStepsTimers.forEach(clearTimeout)
  loadingStepsTimers = []
}

function showInfoSkeleton() {
  $('#tmdb-poster').classList.add('hidden')
  $('#tmdb-poster-fallback').classList.add('hidden')
  $('#tmdb-poster-fallback').innerHTML = ''
  $('#tmdb-poster-fallback').classList.add('skeleton-box')
  $('#tmdb-poster-fallback').classList.remove('hidden')

  $('#info-title').innerHTML = '<div class="skeleton-box skeleton-title"></div>'
  $('#info-meta').innerHTML = '<div class="skeleton-box skeleton-meta"></div>'
  $('#info-overview').innerHTML = '<div class="skeleton-box skeleton-text"></div><div class="skeleton-box skeleton-text"></div><div class="skeleton-box skeleton-text"></div>'
  $('#info-size').innerHTML = '<div class="skeleton-box skeleton-size"></div>'

  $('#info-overview').classList.remove('hidden')

  runLoadingSteps($('#preview-files'))
}

async function resetToHome(isPopState = false) {
  if (currentSession && typeof currentSession === 'object' && currentSession.status !== 'done') {
    try {
      await fetch(`${API}/cancel/${currentSession.id}`, { method: 'POST' })
    } catch(err) {}
  }
  localStorage.removeItem('torrex_session')
  localStorage.removeItem('torrex_last_magnet')

  hideError()
  setInputEnabled(true)
  magnetInput.value = ''
  if (clearBtn) clearBtn.classList.add('hidden')
  currentSession = null
  if (ws) {
    ws.close()
    ws = null
  }
  showView('home')
}

function setProgress(percent) {
  $('#d-progress-fill').style.width = `${percent}%`
  $('#d-progress-bar').setAttribute('aria-valuenow', percent)
  $('#d-percent').textContent = `${percent}%`
}

// ─── Shared Torrent Info Card ────────────────────────────────────

function renderInfoCard(data) {
  const tmdb = data.tmdb || { found: false }
  const files = data.files || []
  const totalSize = data.totalSize || files.reduce((sum, f) => sum + f.size, 0)
  const displayTitle = tmdb.found ? tmdb.title : data.name

  // Title
  $('#info-title').textContent = displayTitle

  // Meta (year, rating, type)
  const metaEl = $('#info-meta')
  metaEl.innerHTML = ''
  if (tmdb.found) {
    if (tmdb.year) {
      const year = document.createElement('span')
      year.textContent = tmdb.year
      metaEl.appendChild(year)
    }
    if (tmdb.rating != null) {
      const rating = document.createElement('span')
      rating.className = 'rating'
      rating.textContent = `★ ${tmdb.rating}`
      metaEl.appendChild(rating)
    }
    if (tmdb.mediaType) {
      const type = document.createElement('span')
      type.textContent = tmdb.mediaType === 'tv' ? 'TV' : 'Movie'
      metaEl.appendChild(type)
    }
  }

  // Overview
  const overviewEl = $('#info-overview')
  if (tmdb.found && tmdb.overview) {
    overviewEl.textContent = tmdb.overview
    overviewEl.classList.remove('hidden')
  } else {
    overviewEl.textContent = ''
    overviewEl.classList.add('hidden')
  }

  // Size
  $('#info-size').textContent = `${formatBytes(totalSize)} · ${files.length} file${files.length === 1 ? '' : 's'}`

  // Poster
  const poster = $('#tmdb-poster')
  const fallback = $('#tmdb-poster-fallback')
  if (tmdb.found && tmdb.poster) {
    poster.src = tmdb.poster
    poster.alt = displayTitle
    poster.classList.remove('hidden')
    fallback.classList.add('hidden')
  } else {
    poster.classList.add('hidden')
    fallback.classList.remove('skeleton-box')
    fallback.textContent = 'n/a'
    fallback.classList.remove('hidden')
  }

  currentSession = {
    id: data.sessionId || data.id,
    name: data.name,
    totalSize,
    files,
    displayTitle,
    tmdb
  }
  localStorage.setItem('torrex_session', JSON.stringify(currentSession))

  // Limits come from the server so the button can be disabled before the
  // request rather than after a 400.
  if (data.maxSelectedSize) limits.size = data.maxSelectedSize
  if (data.maxSelectedFiles) limits.files = data.maxSelectedFiles

  renderFileTree(files)
  startBtn.textContent = 'Start Download'
}

// ─── File tree + selection ───────────────────────────────────────

const selection = new Set()
const limits = { size: Infinity, files: Infinity }

/** Groups the flat file list into a folder tree. Leaves carry their index. */
function buildTree(files) {
  const root = { children: new Map(), indexes: [], size: 0 }

  for (const file of files) {
    const parts = (file.path || file.name).split(/[/\\]/)
    let node = root
    node.indexes.push(file.index)
    node.size += file.size

    for (const part of parts.slice(0, -1)) {
      if (!node.children.has(part)) {
        node.children.set(part, { children: new Map(), indexes: [], size: 0 })
      }
      node = node.children.get(part)
      node.indexes.push(file.index)
      node.size += file.size
    }

    node.children.set(parts[parts.length - 1], { index: file.index, size: file.size })
  }

  return root
}

function renderFileTree(files) {
  const container = $('#preview-files')
  container.innerHTML = ''
  selection.clear()
  for (const file of files) selection.add(file.index)

  // A label wrapping the checkbox makes the whole row clickable for free.
  const row = (name, node, depth) => {
    const isFolder = !!node.children
    const el = document.createElement('label')
    el.className = `file-tree__row file-tree__row--${isFolder ? 'folder' : 'file'}`
    el.dataset.depth = Math.min(depth, 4)

    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = true
    box.dataset.indexes = (isFolder ? node.indexes : [node.index]).join(',')
    box.addEventListener('change', toggle)

    const label = document.createElement('span')
    label.className = 'file-tree__name'
    label.textContent = name

    const size = document.createElement('span')
    size.className = 'file-tree__size'
    size.textContent = formatBytes(node.size)

    el.append(box, label, size)
    container.appendChild(el)
    return el
  }

  const walk = (node, depth) => {
    for (const [name, child] of node.children) {
      row(name, child, depth)
      if (child.children) walk(child, depth + 1)
    }
  }

  walk(buildTree(files), 0)
  selectAll.checked = true
  selectAll.indeterminate = false
  updateSelection()
}

function boxIndexes(box) {
  return box.dataset.indexes.split(',').map(Number)
}

function toggle(event) {
  for (const index of boxIndexes(event.target)) {
    if (event.target.checked) selection.add(index)
    else selection.delete(index)
  }
  syncBoxes()
  updateSelection()
}

/** Redraws every box from the selection set, so folders show mixed state. */
function syncBoxes() {
  for (const box of document.querySelectorAll('#preview-files input')) {
    const indexes = boxIndexes(box)
    const on = indexes.filter(i => selection.has(i)).length
    box.checked = on === indexes.length
    box.indeterminate = on > 0 && on < indexes.length
  }

  const total = currentSession?.files?.length || 0
  selectAll.checked = selection.size === total
  selectAll.indeterminate = selection.size > 0 && selection.size < total
}

function updateSelection() {
  const chosen = (currentSession?.files || []).filter(f => selection.has(f.index))
  const bytes = chosen.reduce((sum, f) => sum + f.size, 0)
  const over = bytes > limits.size || chosen.length > limits.files

  let text = 'nothing selected'
  if (chosen.length) {
    text = `${chosen.length} of ${currentSession.files.length} · ${formatBytes(bytes)}`
    if (over) text += ` — max ${formatBytes(limits.size)} / ${limits.files} files`
  }

  const summary = $('#select-summary')
  summary.textContent = text
  summary.classList.toggle('select-summary--over', over)
  startBtn.disabled = !chosen.length || over
}

selectAll.addEventListener('change', () => {
  selection.clear()
  if (selectAll.checked) {
    for (const file of currentSession?.files || []) selection.add(file.index)
  }
  syncBoxes()
  updateSelection()
})

// ─── Submit magnet / upload ────────────────────────────────────────

async function submitMagnet() {
  const magnetLink = magnetInput.value.trim()
  if (!magnetLink) return

  if (!magnetLink.startsWith('magnet:?')) {
    showError('Invalid magnet link. Must start with magnet:?')
    return
  }
  
  localStorage.setItem('torrex_last_magnet', magnetLink)

  hideError()
  setInputEnabled(false)
  currentSession = true // Temp truthy value to show info card
  showView('preview')
  showInfoSkeleton()

  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnetLink })
    })

    const data = await res.json()
    stopLoadingSteps()

    if (!res.ok) {
      showView('home')
      setInputEnabled(true)
      showError(data.error || 'Something went wrong')
      return
    }

    renderInfoCard(data)
    showView('preview')
  } catch (err) {
    currentSession = null
    showView('home')
    setInputEnabled(true)
    showError('Network error. Is the server running?')
  }
}

async function submitUpload(file) {
  hideError()
  setInputEnabled(false)
  currentSession = true // Temp truthy value to show info card
  showView('preview')
  showInfoSkeleton()

  const formData = new FormData()
  formData.append('torrent', file)

  try {
    const res = await fetch(`${API}/upload`, {
      method: 'POST',
      body: formData
    })

    const data = await res.json()
    stopLoadingSteps()

    if (!res.ok) {
      showView('home')
      setInputEnabled(true)
      showError(data.error || 'Something went wrong')
      return
    }

    renderInfoCard(data)
    showView('preview')
  } catch (err) {
    currentSession = null
    showView('home')
    setInputEnabled(true)
    showError('Network error. Is the server running?')
  }
}

// ─── Download + WebSocket ──────────────────────────────────────────

async function startDownload() {
  if (!currentSession || !selection.size) return

  startBtn.disabled = true
  startBtn.textContent = 'Starting…'

  try {
    const res = await fetch(`${API}/start/${currentSession.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIndexes: [...selection] })
    })
    const data = await res.json()

    if (!res.ok) {
      startBtn.disabled = false
      startBtn.textContent = 'Start Download'
      showError(data.error || 'Failed to start download')
      return
    }

    hideError()
    setProgress(0)
    $('#d-speed').textContent = '0 KB/s'
    $('#d-peers').textContent = '0'
    $('#d-eta').textContent = '—'
    setDownloadState('queued', data.queuePosition)

    showView('download')
    connectWebSocket()
  } catch (err) {
    startBtn.disabled = false
    startBtn.textContent = 'Start Download'
    showError('Network error starting download')
  }
}

/** Queued and downloading share one view; the label and note tell them apart. */
function setDownloadState(status, queuePosition, note) {
  $('#d-label').textContent = status
  $('#d-note').textContent = status === 'queued'
    ? (queuePosition ? `Waiting for a free slot — number ${queuePosition} in line.` : 'Waiting for a free slot.')
    : (note || '')
}

function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${protocol}//${window.location.host}/ws/${currentSession.id}`

  let retryCount = 0
  const MAX_RETRIES = 5

  function connect() {
    ws = new WebSocket(wsUrl)

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      retryCount = 0 // Reset retry counter on successful message

      if (msg.error) {
        showError(msg.error)
        return
      }

      setProgress(msg.progress || 0)
      $('#d-speed').textContent = msg.speed || '0 KB/s'
      $('#d-peers').textContent = msg.peers || 0
      $('#d-eta').textContent = msg.eta || '—'
      setDownloadState(
        msg.status,
        msg.queuePosition,
        `${formatBytes(msg.verifiedBytes)} of ${formatBytes(msg.totalBytes)}`
      )

      if (msg.status === 'done') {
        if (currentSession) currentSession.status = 'done'
        saveBtn.href = `${API}/download/${currentSession.id}`
        showView('done')
      } else if (msg.status === 'error' || msg.status === 'expired') {
        showError(msg.errorMessage || 'The download was cancelled or failed.')
        resetToHome(true)
      }
    }

    ws.onerror = () => {
      // onerror is always followed by onclose, so we handle reconnection there
    }

    ws.onclose = () => {
      ws = null
      // Only attempt reconnect if we're still on the download view and session is active
      if (currentSession && currentSession.status !== 'done' && retryCount < MAX_RETRIES) {
        retryCount++
        const delay = Math.min(1000 * Math.pow(2, retryCount - 1), 10000) // 1s, 2s, 4s, 8s, 10s
        console.log(`[WS] Connection lost. Reconnecting in ${delay / 1000}s (attempt ${retryCount}/${MAX_RETRIES})...`)
        setTimeout(connect, delay)
      } else if (retryCount >= MAX_RETRIES) {
        showError('Connection lost. Please refresh the page.')
      }
    }
  }

  connect()
}

// ─── Browser Back Button (History API) ───────────────────────────

// Set initial state
history.replaceState({ view: 'home' }, '', '')

window.addEventListener('popstate', (event) => {
  const state = event.state

  if (!state || state.view === 'home') {
    // Going back to home — clean up everything
    skipNextPush = true
    resetToHome(true)
    return
  }
  
  if (state.session) {
    currentSession = state.session
    renderInfoCard(currentSession)
  }

  // If going back from download, close websocket (triggers server cleanup)
  if (state.view === 'preview' && ws) {
    ws.close()
    ws = null
  }

  // Show the target view without pushing a new history entry
  skipNextPush = true
  for (const view of VIEWS) {
    const el = document.getElementById(`view-${view}`)
    if (el) el.classList.toggle('hidden', view !== state.view)
  }
  const showInfo = INFO_VIEWS.includes(state.view) && currentSession
  torrentInfo.classList.toggle('hidden', !showInfo)
})

// ─── Events ──────────────────────────────────────────────────────

magnetInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitMagnet()
})

fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0]
  if (file) submitUpload(file)
  fileInput.value = ''
})

const goBtn = $('#go-btn')
if (goBtn) {
  goBtn.addEventListener('click', submitMagnet)
}

if (clearBtn) {
  clearBtn.addEventListener('click', () => {
    magnetInput.value = ''
    clearBtn.classList.add('hidden')
    magnetInput.focus()
  })
}

magnetInput.addEventListener('input', () => {
  if (magnetInput.value.length > 0) {
    clearBtn.classList.remove('hidden')
  } else {
    clearBtn.classList.add('hidden')
  }
})

startBtn.addEventListener('click', startDownload)
newBtn.addEventListener('click', resetToHome)
cancelBtn.addEventListener('click', resetToHome)

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') resetToHome()
  if (e.ctrlKey && e.key === 'c' && document.activeElement !== magnetInput) {
    e.preventDefault()
    resetToHome()
  }
})

// Drag-and-drop onto the upload box — the copy already promises this,
// this wires it up for real.
if (uploadBox) {
  ;['dragenter', 'dragover'].forEach((evt) => {
    uploadBox.addEventListener(evt, (e) => {
      e.preventDefault()
      e.stopPropagation()
      uploadBox.classList.add('upload-box--dragover')
    })
  })

  ;['dragleave', 'dragend'].forEach((evt) => {
    uploadBox.addEventListener(evt, (e) => {
      e.preventDefault()
      e.stopPropagation()
      uploadBox.classList.remove('upload-box--dragover')
    })
  })

  uploadBox.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    uploadBox.classList.remove('upload-box--dragover')
    const file = e.dataTransfer.files && e.dataTransfer.files[0]
    if (file) submitUpload(file)
  })
}

// ─── Auto-Resume on Page Load ────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search)
  if (params.get('error') === 'expired') {
    showError('Session expired. Please restart your download.')
    window.history.replaceState({}, document.title, '/')
  }
  
  const savedMagnet = localStorage.getItem('torrex_last_magnet')
  if (savedMagnet) {
    magnetInput.value = savedMagnet
    if (clearBtn) clearBtn.classList.remove('hidden')
  }

  const savedSession = localStorage.getItem('torrex_session')
  if (savedSession) {
    try {
      const parsed = JSON.parse(savedSession)
      if (parsed && parsed.id) {
        const res = await fetch(`${API}/status/${parsed.id}`)
        if (res.ok) {
          const data = await res.json()
          if (['queued', 'downloading', 'done'].includes(data.status)) {
            currentSession = parsed

            // Re-hydrate the full UI using the cached data
            renderInfoCard(parsed)

            torrentInfo.classList.remove('hidden')

            if (data.status === 'done') {
              saveBtn.href = `${API}/download/${currentSession.id}`
              showView('done')
            } else {
              setProgress(data.progress || 0)
              setDownloadState(data.status, data.queuePosition)
              showView('download')
              connectWebSocket()
            }
          } else {
             localStorage.removeItem('torrex_session')
          }
        } else {
          localStorage.removeItem('torrex_session')
        }
      }
    } catch (err) {
      localStorage.removeItem('torrex_session')
    }
  }
})