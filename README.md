# torrex

A cloud torrent client. Paste a magnet link or upload a `.torrent` file. The **server** downloads it over BitTorrent, and your browser gets a normal HTTP download when it is done. Close the tab whenever you like: the download keeps going on the server.

**Stack:** Node.js · Express 5 · WebTorrent · WebSockets (`ws`) · SQLite (`node:sqlite`) · vanilla JS

## Features

- **Magnet links and `.torrent` uploads, added in two phases.** A *probe* client resolves only the metadata, which is checked against size and file-count limits and for duplicate info-hashes. Only accepted torrents go to the *download* client, as full `.torrent` bytes, so metadata is never fetched twice.
- **Live progress over WebSockets:** progress, speed, peers and ETA, pushed every second.
- **Streaming downloads.** Single files support HTTP `Range` requests, so downloads can resume and video can seek. Multi-file torrents are **zipped on the fly** as they stream, so no temporary archive is written.
- **Crash recovery.** Every session is saved in SQLite, including its `.torrent` bytes. After a crash or restart, unfinished downloads resume automatically without asking the DHT for metadata again, and pieces already on disk are re-verified instead of downloaded again.
- **Stall watchdog.** If no *payload* arrives for 60 s, the torrent is re-added to get a fresh peer list, keeping verified pieces. After 3 failed retries the session fails cleanly.
- **Abuse protection:** a sliding-window rate limit per IP, per-IP and global limits on concurrent downloads, and size and file-count limits.
- **Disk garbage collector.** Finished files are deleted after a retention window (sooner once downloaded), and orphaned folders are cleaned up.
- **TMDB integration.** Torrent names like `Dune.Part.Two.2024.1080p.WEBRip` are parsed and looked up on TMDB to show a poster, rating and plot. Results are cached in memory.

## Architecture

```
 Browser ──POST /api/torrents──▶ routes.js ──▶ engine.js ──▶ WebTorrent ◀──▶ BitTorrent peers
    ▲                               │              │  ▲
    │◀──── ws /ws/:id (1 s) ────────┤              │  └─ stall watchdog (re-add on stall)
    │◀──── GET /file (Range/ZIP) ───┘ stream.js    ▼
                                                 db.js (SQLite) ── resume on boot
                                          gc.js ─┘ deletes expired files
```

| File | Responsibility |
|---|---|
| `server.js` | Express app, WebSocket progress feed, startup recovery, graceful shutdown |
| `src/engine.js` | Session lifecycle: add, validate, watch, stall restart, finish, fail, remove, recover |
| `src/routes.js` | REST API |
| `src/stream.js` | `Range` parsing, file streaming, on-the-fly ZIP |
| `src/guards.js` | Input validation and the sliding-window rate limiter |
| `src/db.js` | SQLite session table |
| `src/gc.js` | Disk garbage collector |
| `src/tmdb.js` | Torrent-name parser and cached TMDB lookup |
| `src/config.js` | All settings, read from the environment |

## Engineering notes

Problems found while testing against real swarms, and how they were handled:

- **Web seed race on rejection.** WebTorrent opens web-seed connections *before* it emits `metadata`, and their handshake is async. Destroying a rejected torrent inside the `metadata` handler crashed the process (`this._torrent.pieces` was null). Fix: the probe client runs with web seeds disabled, so rejecting a torrent is always safe there.
- **Timer after destroy.** A peer's request-timeout timer can fire after its torrent was destroyed. The handler logs through `torrent.client`, which is already null. Fix: a one-line guard on `Torrent.prototype._debug` in `engine.js`.
- **Bad stall signal.** A dead web seed keeps exchanging 5–9 byte protocol messages, and WebTorrent counts those in `torrent.received`. So the watchdog measures payload (`torrent.downloaded`) against the best value ever seen. Re-verifying existing pieces after a restart is therefore not counted as progress.

## Running

Requires Node.js 22.13+ (for the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env     # optional: add TMDB_API_KEY for posters
npm start                # http://localhost:3000
npm test                 # unit tests (node:test)
```

Or with Docker:

```bash
docker build -t torrex .
docker run -p 3000:3000 -v torrex-data:/data --env-file .env torrex
```

## API

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/torrents` | Start a download. JSON `{ "magnet": "magnet:?..." }`, or multipart with a `torrent` file field. Returns the session snapshot. |
| `GET` | `/api/torrents/:id` | Current status: `downloading`, `done` or `error`, plus progress, speed, peers and ETA |
| `DELETE` | `/api/torrents/:id` | Cancel and delete files |
| `GET` | `/api/torrents/:id/file` | Download the result (Range-enabled file, or streamed ZIP) |
| `GET` | `/api/metadata?name=` | TMDB lookup for a torrent name |
| `WS` | `/ws/:id` | Progress snapshot every second until the session finishes |

Errors use the HTTP status that fits: `400` invalid input, `409` duplicate torrent, `413` over the limits, `429` rate limited, `503` server full, `504` no peers found.
