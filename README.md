# Torrent Downloader

A cloud-based torrent downloading server built with Node.js. Paste a magnet link or upload a `.torrent` file, and the server downloads it for you.

## Features

- **Magnet link & .torrent file support** — accepts both input methods
- **Metadata preview** — fetches file names and sizes before downloading
- **Validation** — rejects torrents over 1.5GB or with 20+ files
- **Session management** — tracks multiple concurrent downloads (up to 10)
- **Verified progress tracking** — monotonic progress that never jumps backwards
- **Stall recovery** — three-tier system: soft restart for mid-download stalls, endgame assist for final pieces, swarm health diagnostics for dead torrents
- **WebTorrent crash patches** — automatically patches 6 null-piece crash bugs in WebTorrent on install

## Tech Stack

- **Runtime:** Node.js
- **Framework:** Express.js
- **Torrent Engine:** WebTorrent
- **Protocols:** HTTP, BitTorrent (TCP/uTP), DHT (UDP)

## Setup

```bash
git clone https://github.com/subhajit210/torrent-client-.git
cd torrent-client-
npm install
npm run dev
```

Server starts on `http://localhost:3000`.

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/torrent` | Submit a magnet link → get metadata + session ID |
| `POST` | `/api/torrent/upload` | Upload a `.torrent` file → get metadata + session ID |
| `POST` | `/api/torrent/start/:id` | Start downloading a session |
| `GET` | `/api/torrent/status/:id` | Get download progress (for frontend/polling) |
| `GET` | `/api/torrent/session/:id` | Debug: raw session object |

## Project Structure

```
├── server.js              # Express server entry point
├── routes/
│   └── torrent.js         # API routes + download engine
├── lib/
│   ├── sessionManager.js  # In-memory session tracking (Map)
│   ├── validateTorrent.js # Size/file-count validation
│   └── cleanup.js         # Torrent engine + temp file cleanup
├── scripts/
│   └── patch-webtorrent.js # Patches WebTorrent null-piece crashes
├── tmp/                   # Downloaded files (gitignored)
└── public/                # Frontend (coming soon)
```

## Status

🚧 **Under active development.** Core backend is functional — working on WebSocket live progress, file serving, and frontend UI.
