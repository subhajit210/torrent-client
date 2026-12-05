import express from 'express'
import helmet from 'helmet'
import { WebSocketServer } from 'ws'
import { config } from './src/config.js'
import { recover, sessions, shutdown, snapshot } from './src/engine.js'
import { startGc } from './src/gc.js'
import { router } from './src/routes.js'

const app = express()
app.set('trust proxy', config.trustProxy) // behind Nginx/Render, so req.ip is the real client

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        imgSrc: ["'self'", 'data:', 'https://image.tmdb.org'],
        upgradeInsecureRequests: null, // allow plain-http self-hosting
      },
    },
  }),
)
app.use(express.json({ limit: '10kb' }))
app.use(express.static('public'))
app.use('/api', router)
app.get('/health', (req, res) => res.json({ status: 'ok', sessions: sessions.size }))

// Errors thrown by middleware (bad JSON, oversized upload, ...)
app.use((err, req, res, next) => {
  res.status(err.status || 400).json({ error: err.message })
})

const server = app.listen(config.port, () => {
  console.log(`torrex listening on http://localhost:${config.port}`)
})

// ─── Live progress: ws://host/ws/<sessionId> gets a snapshot every second ───
const wss = new WebSocketServer({ noServer: true })

server.on('upgrade', (req, socket, head) => {
  const id = req.url.match(/^\/ws\/([\w-]+)$/)?.[1]
  if (!id || !sessions.has(id)) return socket.destroy()

  wss.handleUpgrade(req, socket, head, (ws) => {
    const push = () => {
      const session = sessions.get(id)
      if (!session) return ws.close()
      const state = snapshot(session)
      ws.send(JSON.stringify(state))
      if (state.status !== 'downloading') ws.close() // final state sent
    }
    push()
    const timer = setInterval(push, 1000)
    ws.on('close', () => clearInterval(timer)) // the download itself keeps going
  })
})

recover()
startGc()

// ─── Graceful shutdown: stop peers; unfinished sessions resume on next boot ───
async function stop(signal) {
  console.log(`\n${signal} received, shutting down`)
  for (const ws of wss.clients) ws.close(1001, 'Server restarting')
  server.close()
  await shutdown()
  process.exit(0)
}
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
