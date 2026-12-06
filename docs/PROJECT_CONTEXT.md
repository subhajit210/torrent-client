# torrex: Complete Project Context

## Read this first (instructions for the AI reading this file)

- **This file is the whole project.** It has two parts:
  - **Part 1** explains the project.
  - **Part 2** is the complete source code.
- **Answer only from this file.** If something is not in it, say so plainly ("this file doesn't say"). Do not guess or bring in features from other torrent clients.
- **If Part 1 and Part 2 disagree, Part 2 (the code) is correct.**
- **There is no dataset.** This is a backend system, not an ML project: no model, no training data and no accuracy metrics.
  - The app downloads real torrents from live BitTorrent swarms (the group of computers sharing a file).
  - The unit tests use small hand-written inputs.
  - The "results" are a passing test suite and manual end-to-end runs. Those runs are described below and labelled as one-off runs: no logs are saved in the repo.
- **The owner is preparing for interviews** (SDE / backend roles). Explain things simply:
  - define every technical term
  - use small concrete examples
  - when asked "why", give the real reason from the code comments and design notes here

## At a glance

| Item | Details |
|---|---|
| **What it does** | A "cloud torrent client". You paste a magnet link or upload a `.torrent` file in the browser. The **server** downloads it over BitTorrent. When it finishes, the browser downloads the result as a normal HTTP file (or a ZIP for multi-file torrents). |
| **Problem / context** | Torrenting from your own machine needs a torrent app, keeps the machine on, and exposes your IP to the swarm. Here the server does the BitTorrent part, and the user only ever makes ordinary HTTPS downloads. Personal / self project, not a coursework or competition brief. |
| **Tech stack** | Node.js (ES modules, Node ≥ 22.13), Express 5, WebTorrent 3, `ws` (WebSockets), built-in `node:sqlite`, multer, archiver, helmet, plain HTML/CSS/JS frontend, `node:test` |
| **Size** | 1,012 lines of app code (server + `src/` + `public/` HTML/JS/CSS) and 121 lines of tests. 8 backend modules, 6 runtime dependencies. |
| **Data** | No dataset. Input is a magnet link or a .torrent file. State is kept in one SQLite table (`sessions`). Downloaded files go in `data/downloads/<sessionId>/`. |
| **Headline results** | 21/21 unit tests pass (5 suites). Manually verified: a real 123.3 MB, 11-file torrent (Sintel) downloaded completely; after a hard kill at 57% it resumed and finished; all HTTP Range cases worked; all limit/error codes returned correctly. |
| **Speed / scale** | No benchmarks were run. Limits by default: 10 active downloads at once, 1 per IP, 5 new downloads per IP per 24 h, max 10 GB / 20 files per torrent. Single process, single server. Not deployed, no real users. |

## Main components

| Component | What it does | Technique | Key settings (defaults) |
|---|---|---|---|
| Two-phase add (`engine.js`) | Checks a torrent before downloading it | Separate metadata-only "probe" WebTorrent client, then the main download client | metadata timeout 30 s; probe has web seeds off |
| Validation (`guards.js`) | Rejects bad input and torrents over the limits | Regex for magnets, size/file-count checks | magnet must be `urn:btih`/`urn:btmh` + ≥32 chars; ≤10 GB; ≤20 files |
| Duplicate detection (`engine.js`) | Stops the same torrent being downloaded twice | Compares the info-hash with running sessions | → HTTP 409 |
| Concurrency caps (`engine.js`) | Limits active downloads | Counts running sessions plus "pending" slots, reserved synchronously | 10 total, 1 per IP → 503 / 429 |
| Rate limiter (`guards.js`) | Limits how many downloads one IP can start over time | Sliding-window log (a list of timestamps per IP) | 5 per 24 h → 429 |
| Stall watchdog (`engine.js`) | Revives or fails stuck downloads | Every 5 s, compares payload bytes with the best value seen; re-adds the torrent on a stall | 60 s with no progress; max 3 restarts |
| Crash recovery (`engine.js` + `db.js`) | Resumes downloads after a crash or restart | SQLite rows store status and the raw .torrent bytes; re-added on boot | WAL journal mode |
| Progress feed (`server.js`) | Live progress in the browser | WebSocket per session, pushes a snapshot | every 1000 ms |
| File delivery (`stream.js`) | Sends the finished result | HTTP Range parsing (206/416); on-the-fly ZIP | ZIP in `store` mode (no compression) |
| Garbage collector (`gc.js`) | Frees disk space | Periodic sweep of expired sessions and orphan folders | every 5 min; keep 30 min, or 5 min after served |
| TMDB lookup (`tmdb.js`) | Shows poster, rating and plot | Regex name parser + TMDB search API + in-memory cache | cache 1 h; request timeout 5 s |
| REST API (`routes.js`) | HTTP endpoints | Express router, multer for uploads | upload ≤ 2 MB; JSON body ≤ 10 kb |

## File map

| File | Job |
|---|---|
| `server.js` | Entry point: Express app, security headers, WebSocket progress feed, recovery and GC on start-up, graceful shutdown |
| `src/config.js` | Every setting, read once from environment variables with defaults |
| `src/routes.js` | REST API: add, status, cancel, download file, TMDB metadata |
| `src/guards.js` | Pure helpers: magnet validation, size/file-count checks, `RateLimiter` class |
| `src/engine.js` | Core: the two WebTorrent clients, session lifecycle, limits, stall watchdog, progress snapshot, crash recovery, shutdown |
| `src/db.js` | SQLite `sessions` table and its 4 queries |
| `src/stream.js` | `Range` header parser, single-file streaming, on-the-fly ZIP streaming |
| `src/gc.js` | Disk garbage collector |
| `src/tmdb.js` | Torrent-name parser and cached TMDB lookup |
| `public/index.html` | The single page: submit form, info card, progress card, done card |
| `public/app.js` | Frontend logic: submit, WebSocket progress, cancel, resume after reload, TMDB info |
| `public/style.css` | Dark theme styles |
| `public/favicon.svg` | Tab icon (not included in Part 2: it is an image) |
| `test/guards.test.js` | Tests for magnet validation, limits and the rate limiter (7 tests) |
| `test/stream.test.js` | Tests for the Range parser (7 tests) |
| `test/tmdb.test.js` | Tests for the torrent-name parser (7 tests) |
| `package.json` | Name, scripts (`start`, `dev`, `test`), 6 dependencies, Node version |
| `.env.example` | Every environment variable with its default |
| `Dockerfile` / `.dockerignore` | Container build (written but **never built or tested**) |
| `.gitignore` | Keeps `node_modules`, `data`, `.env` and some old notes out of git |
| `README.md` | Public overview (its content is covered in Part 1) |

---

# PART 1: FULL EXPLANATION

## 1. In simple English

**What it is.** A website backed by a Node.js server. You give it a torrent; the server downloads it; you then download the finished file from the server like any normal download.

**Key terms (defined once, used throughout):**
- **Torrent / BitTorrent:** a way to share files where many computers ("peers") each send you different pieces of the file at the same time.
- **Swarm:** all the peers sharing one torrent. **Seeder:** a peer that has the whole file.
- **Piece:** the file is split into fixed-size pieces (e.g. 256 KB). Each piece has a SHA-1 hash (a fingerprint), so a bad or fake piece is detected and thrown away.
- **Metadata / .torrent file:** the description of the torrent: file names, sizes and the piece hashes.
- **Info-hash:** a 40-character hex fingerprint of the metadata. It is the torrent's unique ID.
- **Magnet link:** a link that contains only the info-hash (e.g. `magnet:?xt=urn:btih:08ada5a7...`). The client must first ask peers for the metadata.
- **Tracker:** a server that tells you which peers are in a swarm. **DHT (Distributed Hash Table):** the same thing done without a central server; peers store "who has what" among themselves.
- **Web seed:** a plain HTTP server that also serves the torrent's file, used as an extra source.
- **WebTorrent:** the open-source JavaScript library that speaks the BitTorrent protocol. This project uses it as the engine and writes everything around it.

**Everyday analogy.** A parcel collection service. You hand over an order slip (the magnet link). The service first checks with suppliers what the parcel is and how big it is, and refuses it if it is too big or already being collected (two-phase add). It then collects the parcel from many suppliers piece by piece (BitTorrent). If suppliers go quiet, it phones around for new ones (stall watchdog). It keeps a logbook, so after a power cut it carries on from what is already on the shelf (crash recovery). It sends you a tracking update every second (WebSocket). When you pick it up, you can collect it in parts (Range requests) or as one box (ZIP). Uncollected parcels are thrown away after a while (garbage collector).

**Where the data comes from.** The only input is what the user submits: a magnet link or a .torrent file. The file contents come from the public BitTorrent network. Movie posters and plots come from the TMDB (The Movie Database) API, if an API key is configured.

**How well it works.** See section 9:
- 21/21 unit tests pass.
- In one-off manual runs, a real 123.3 MB, 11-file torrent downloaded completely and its ZIP held the same files as on disk.
- A hard kill at 57% resumed and finished.
- Every error code behaved as designed.
- There are no performance benchmarks.

**What it is NOT:**
- not deployed, and has no real users
- not tested at scale
- not a full torrent client: no seeding back to the swarm by design, no file selection, no user accounts
- not an ML project
- the Docker image has never been built
- the TMDB success path has never been tested live (TMDB is blocked on the owner's network)

## 2. Problem context and requirements

There is **no official problem statement**. This is a self project, written Jul '26 – Dec '26.
- **First version:** a larger app with Postgres/Prisma and more features.
- **Rewrite (Dec 2026):** "slim" version, from 3,326 lines and 16 dependencies down to 1,012 lines and 6 dependencies, so the owner can understand and defend all of it.

The requirements the code actually meets:
1. Accept a magnet link or a .torrent upload from a browser.
2. Download on the server, and keep going if the browser tab is closed.
3. Show live progress (percent, speed, peers, ETA).
4. Deliver the result as a normal HTTP download: resumable for one file, a ZIP for several.
5. Survive a server crash or restart without losing progress.
6. Protect the server from abuse: size/file limits, concurrency limits, rate limits.
7. Clean up disk space automatically.
8. Show a movie or TV poster and plot when the name can be matched (optional).

## 3. Tech stack and why

| Piece | Why it was chosen |
|---|---|
| **Node.js (ES modules)** | WebTorrent is a JavaScript library; Node's event loop suits many open network connections. `--env-file` and `--watch` remove the need for `dotenv` and `nodemon`. |
| **Express 5** | Small, well-known HTTP framework. Express 5 forwards errors from `async` handlers automatically. |
| **WebTorrent 3** | Mature JS implementation of BitTorrent (trackers, DHT, web seeds, piece hashing). Writing BitTorrent from scratch was out of scope. |
| **`ws`** | Minimal WebSocket library. Used in `noServer` mode, so it shares the HTTP port and the server decides which upgrades to accept. |
| **`node:sqlite`** | SQLite built into Node ≥ 22.13: no database server and no native dependency. One file is enough for one server. Replaced Postgres + Prisma from the first version. |
| **multer** | Handles `multipart/form-data` uploads (the .torrent file). Memory storage, because .torrent files are tiny. |
| **archiver** | Builds ZIP files as a stream, so a ZIP can be sent while it is being created. |
| **helmet** | Sets standard security headers, including a Content-Security-Policy (CSP: a rule list of where the page may load scripts and images from). |
| **Plain HTML/CSS/JS** | One small page; a framework would add build steps and code with no benefit. |
| **`node:test`** | Node's built-in test runner: no test dependency. |

## 4. Architecture

```
                    POST /api/torrents (magnet JSON or .torrent upload)
 Browser ─────────────────────────────────────────────▶ routes.js
   ▲  ▲                                                   │ 1. isMagnet / upload filter   (guards.js)
   │  │                                                   │ 2. rate limiter check         (guards.js)
   │  │                                                   ▼
   │  │                                              engine.createSession
   │  │                                                   │ 3. concurrency caps + reserve pending slot
   │  │                                                   │ 4. PHASE 1: probe client fetches metadata only
   │  │                                                   │ 5. duplicate info-hash? validate size/files
   │  │                                                   │ 6. save row in SQLite (db.js)
   │  │                                                   │ 7. PHASE 2: main client downloads ──▶ BitTorrent peers
   │  │                                                   │                                       (trackers, DHT, web seeds)
   │  │                                                   ▼
   │  │                                        watch(): stall watchdog (every 5 s)
   │  │                                          ├─ no payload for 60 s → destroy + re-add (≤3 times) → else fail
   │  │                                          ├─ 'done'  → status done (SQLite), files stay on disk
   │  │                                          └─ 'error' → status error, files deleted
   │  │
   │  └──── ws://host/ws/:id  ← server.js pushes snapshot() every 1 s until status ≠ downloading
   │
   └─────── GET /api/torrents/:id/file ← stream.js: 1 file → Range-aware stream; many → on-the-fly ZIP

 Background:  gc.js every 5 min → delete expired sessions + orphan folders
 On boot:     recover() → reload SQLite rows → re-add the 'downloading' ones
 On SIGINT/SIGTERM: close sockets, destroy clients; rows stay 'downloading' so the next boot resumes them
```

## 5. Data

**Input formats**
- Magnet link, sent as JSON `{ "magnet": "magnet:?xt=urn:btih:..." }`. It must match `^magnet:\?xt=urn:bt(ih|mh):[a-z0-9]{32,}` (case-insensitive). `btih` is BitTorrent v1 and `btmh` is v2.
- .torrent file, sent as multipart form field `torrent`. The extension must be `.torrent` and the size at most 2 MB.

**No dataset or generated data.** The tests use small hand-written inputs (e.g. a 1000-byte "file" size for Range tests, six real-looking torrent names for the name parser).

**Storage**
- SQLite database at `<DATA_DIR>/torrex.db` (default `data/torrex.db`), WAL mode. WAL ("write-ahead logging") writes changes to a log first, so a crash mid-write can't corrupt the database.
- One table:

| Column | Type | Meaning |
|---|---|---|
| `id` | TEXT PK | Random UUID for the session |
| `info_hash` | TEXT | Torrent's unique ID |
| `source` | BLOB | The full .torrent bytes (metadata + trackers + web seeds), so recovery never needs the DHT |
| `ip` | TEXT | Client IP that started it (used for per-IP limits) |
| `name`, `size` | TEXT, INTEGER | Torrent name and total bytes |
| `files` | TEXT | JSON list `[{ name, path, size }]` |
| `status` | TEXT | `downloading`, `done` or `error` |
| `error` | TEXT | Error message, if failed |
| `created_at`, `updated_at` | INTEGER | Unix milliseconds |

- **Files on disk:**
  - `<DATA_DIR>/downloads/<sessionId>/...` holds the downloaded files.
  - `<DATA_DIR>/probe/` is the probe client's scratch folder; it is deleted with `destroyStore: true`.
- **In memory:**
  - the `sessions` Map (live state, including the WebTorrent object)
  - the `pending` Set (requests still fetching metadata)
  - rate-limiter timestamps
  - the TMDB cache

## 6. Interfaces

**REST API** (`src/routes.js`, all under `/api`)

| Method | Path | Does | Success | Errors |
|---|---|---|---|---|
| `POST` | `/api/torrents` | Start a download (JSON magnet or multipart `torrent`) | `201` + snapshot | `400` bad input / invalid torrent, `409` duplicate, `413` too big / too many files, `429` rate limit or already have one running, `503` server full, `504` no peers sent metadata in 30 s, `500` unexpected |
| `GET` | `/api/torrents/:id` | Current snapshot | `200` | `404` unknown/expired |
| `DELETE` | `/api/torrents/:id` | Cancel and delete files and record | `204` | `404` |
| `GET` | `/api/torrents/:id/file` | Download result: one file (Range-enabled) or a ZIP | `200` / `206` | `404`, `409` not finished, `410` files expired, `416` bad range |
| `GET` | `/api/metadata?name=` | TMDB lookup (name cut to 300 chars) | `200` `{found, title, year, overview?, rating?, poster?}` | `400` missing name |
| `GET` | `/health` | `{status:'ok', sessions:<count>}` | `200` | |

A **snapshot** (what the API and WebSocket return) looks like:
`{ id, name, size, fileCount, status, error, downloaded, progress (0..1), speed (bytes/s), peers, eta (seconds or null) }`.

**WebSocket:** `ws://host/ws/<sessionId>`. Unknown IDs are rejected by destroying the socket. It sends a snapshot straight away and then every 1000 ms, and closes after sending a final state that is not `downloading`.

**UI (`public/`).** One page with four states:
1. **Home:** magnet box, plus a .torrent picker / drop zone.
2. **Info card:** name, size, file count, then the TMDB poster/rating/plot if found.
3. **Progress:** bar, percent, speed, peers, ETA, Cancel button, and the note "You can close this tab".
4. **Done:** "Save file" link to `/api/torrents/:id/file`, and "New download".

The session ID is saved in `localStorage`, so reopening the page picks the running download back up.

**Commands:** `npm start`, `npm run dev`, `npm test` (see section 13).

## 7. Every component in detail

### 7.1 Input checks (`guards.js`, `routes.js`)
- **Problem:** garbage input should fail fast and cheaply.
- **How:**
  1. multer accepts one file field `torrent`, ≤ 2 MB, only if the name ends in `.torrent`. Any other file is silently dropped.
  2. Without a file, the body's `magnet` must pass `isMagnet()` (regex above), otherwise `400`.
  3. `express.json({ limit: '10kb' })` caps JSON bodies.
- `validateTorrent(meta, limits)` runs **after** metadata is known: `size > maxSizeBytes` → "too large"; `files.length > maxFiles` → "too many files" (→ HTTP 413).
- **Why pure functions:** no I/O, so they are easy to unit-test (`test/guards.test.js`).

### 7.2 Rate limiter: sliding-window log (`guards.js`)
- **Problem:** stop one IP starting unlimited downloads over time.
- **How:**
  - A `Map` of IP → array of request timestamps.
  - `check(ip)` first drops timestamps older than `now − windowMs`. If fewer than `limit` remain, the request is allowed. If not, it returns `retryAfterMs = oldest + windowMs − now`.
  - `hit(ip)` appends `now`.
  - Keys with no recent timestamps are deleted, so the Map doesn't grow forever.
- **Usage detail:** `routes.js` calls `check` before starting and `hit` **only after `createSession` succeeds**, so failed or rejected adds don't use up quota.
- **Defaults:** 5 per 24 h. The `429` message says "Try again in N min".
- **Why a sliding log rather than a fixed window:** a fixed window ("5 per calendar day") allows 5 at 23:59 and 5 more at 00:01. A sliding log counts the last 24 h exactly.
- **Cost:** memory and time are O(limit) per IP, which is tiny for limit = 5.
- **Testability:** the clock is injectable (`now` parameter), so tests control time.
- **Limitation:** in memory only, so it resets on restart and isn't shared between servers.

### 7.3 Concurrency caps and the pending slot (`engine.js`)
- **Problem:** limit simultaneous downloads (10 total, 1 per IP) without races.
- **How:**
  - `activeCount(ip?)` counts sessions with status `downloading`, plus entries in the `pending` Set (requests still fetching metadata).
  - `createSession` checks both limits (`503` "Server is busy", `429` "You already have a download running") and then adds a `{ip}` slot to `pending`. Both happen **synchronously, before the first `await`**. The slot is removed in `finally`.
- **Why it's race-free:** Node runs JavaScript on one thread. Between two `await`s no other request's code can run, so two parallel requests can't both see "0 active" and both pass.

### 7.4 Two-phase add (`engine.js`: `fetchMetadata`, `createSession`)
- **Problem:** you only learn a magnet's size and file list after asking peers for metadata, but limits must be enforced before downloading.
- **How:**
  1. **Phase 1:**
     - `probe.add(source)` on a separate WebTorrent client (`maxConns: 50`, `webSeeds: false`), using the 5 extra public UDP trackers.
     - On the `metadata` event it records the info-hash, the full `torrentFile` bytes, the name, the total size and the file list, then destroys the probe torrent and deletes its scratch files.
     - If metadata doesn't arrive within 30 s → `504`. A WebTorrent "duplicate" error (the same torrent already being probed) → `409`. Any other error → `400 Invalid torrent`.
  2. If a running session has the same info-hash → `409`.
  3. `validateTorrent` → `413` if over the limits.
  4. **Phase 2:**
     - Create the session (UUID, status `downloading`) and insert it into SQLite.
     - Call `client.add(torrentFileBytes)` on the main client (`maxConns: 100`), saving to `data/downloads/<id>/`.
- **Why two clients (the key interview fact):**
  - WebTorrent opens web-seed connections **before** it emits `metadata`, and their handshake is asynchronous.
  - Destroying a rejected torrent inside the `metadata` handler crashed the whole process (`this._torrent.pieces` was null).
  - The probe runs with web seeds off, so rejecting is always safe there. The main client keeps web seeds for speed.
- **Why pass the .torrent bytes on:** metadata is never fetched twice, and the same bytes saved in SQLite make recovery independent of the DHT.

### 7.5 Stall watchdog (`engine.js`: `watch`)
- **Problem:** a torrent can stop receiving data forever (dead swarm, bad peers).
- **How:**
  - Every 5 s it reads `torrent.downloaded`, the bytes of real file data (in a try/catch; returns 0 if WebTorrent briefly has a null piece while re-verifying).
  - If that's more than `session.downloaded` (the best value ever seen), it records the new best, resets the stall clock and resets `restarts` to 0.
  - If there is no progress for `stallTimeoutMs` (60 s), it stops the timer:
    - if `restarts ≥ maxRestarts` (3), it calls `fail()` with "Download stalled: no peers are sending data."
    - otherwise it increments `restarts`, calls `torrent.destroy()`, then `start(session)` again (if still downloading).
  - Re-adding re-announces to trackers and the DHT for fresh peers. Pieces already on disk are hash-checked and kept.
- **Why payload and not `torrent.received`:** `received` also counts protocol messages. A dead web seed keeps sending 5–9 byte messages forever, so `received` kept rising and the watchdog never fired.
- **Why compare with the best value:** after a restart, WebTorrent re-verifies existing pieces and `downloaded` climbs again. That isn't new progress and must not reset the stall clock.
- **Other events:**
  - `done` → status `done`, torrent destroyed (closes peers and file handles; files stay).
  - `error` → `fail()`: status `error`, torrent stopped, folder deleted.
- **Worst case before failing:** about 4 × 60 s of silence (the first stall plus 3 restarts), checked at 5 s granularity.

### 7.6 Progress snapshot (`engine.js`: `snapshot`)
- Builds the progress object (section 6):
  - `downloaded` is the full size when done, live payload while downloading, otherwise 0.
  - It is then taken as `max(previous, current)`, so **progress never goes backwards** in the UI.
  - `progress = downloaded / size`
  - `eta = round(remaining / speed)` if speed > 0, else `null`
  - `speed` and `peers` come from WebTorrent (`downloadSpeed`, `numPeers`).

### 7.7 Crash recovery (`engine.js`: `recover`; `db.js`)
- **Problem:** a crash or redeploy must not lose downloads.
- **How:**
  - Every create and status change is written to SQLite immediately (`insert`, `setStatus`).
  - On boot, `recover()` reads every row:
    - a `done` row whose folder is gone → row deleted
    - other rows → loaded into the `sessions` Map
    - `downloading` rows → `start(session)` re-adds the stored .torrent bytes
  - WebTorrent hash-checks what is already on disk and downloads only what's missing. It logs "resumed N interrupted download(s)".
- **Graceful shutdown (SIGINT/SIGTERM):** closes WebSockets (code 1001), stops the HTTP server and destroys both clients. Status is not changed, so rows stay `downloading` and the next boot resumes them.
- **Tested:** a hard kill at 57% resumed and completed. Graceful shutdown itself was not tested.

### 7.8 File delivery (`stream.js`, `routes.js`)
- **Problem:** large files must stream efficiently, resume after a broken connection, and allow video seeking. Multi-file torrents need to be one download.
- **The Range header:**
  - The client asks for part of a file, e.g. `Range: bytes=500-999`.
  - The server replies `206 Partial Content` with `Content-Range: bytes 500-999/1000`.
- **`parseRange(header, size)`:**
  - Regex `^bytes=(\d*)-(\d*)$`.
  - **Suffix** `bytes=-200` → the last 200 bytes; if larger than the file, start at 0.
  - **Open-ended** `bytes=500-` → 500 to the end.
  - **Closed** `bytes=0-99`; an end past the file is clamped to `size−1`.
  - Start ≥ size or start > end → `{unsatisfiable}` → `416` with `Content-Range: bytes */size`.
  - No header, malformed or multi-range (`bytes=0-10,20-30`) → `null` → the whole file with `200`. That's allowed by the HTTP spec (RFC 9110) and keeps the code simple.
- **`sendFile`:**
  - sets `Content-Disposition` (attachment), `Accept-Ranges: bytes` and `Content-Length`
  - pipes `fs.createReadStream(path, {start, end})`, so memory use stays flat whatever the file size
- **`sendZip`:**
  - `new ZipArchive({ store: true })` piped straight into the response, adding each file
  - `store` means no compression: video is already compressed, so deflating would waste CPU
  - no temporary ZIP on disk
  - no Range support for the ZIP: its size isn't known in advance
- **Route checks:** `409` if not finished, `410` if the folder was cleaned up. On response `finish` it sets `session.servedAt`, so the GC can free the files sooner.

### 7.9 Garbage collector (`gc.js`)
- **Problem:** downloads fill the disk.
- **How:** `sweep()` runs every 5 min (timer `unref()`'d, so it never keeps the process alive).
  - For each non-downloading session, it is expired if:
    - **served:** more than 5 min since `servedAt`; or
    - **never served:** more than 30 min since `updatedAt`.
  - Expired sessions → `removeSession()`, which deletes the row, the Map entry and the folder.
  - Then any folder in `downloads/` with no matching session is an **orphan** and is deleted.
- Errors are logged, never thrown.
- **Cost:** O(sessions + folders) per sweep.

### 7.10 TMDB lookup (`tmdb.js`)
- **Problem:** show a poster, title, year, rating and plot for movie/TV torrents.
- **`parseTorrentName`:**
  1. Strip a `[Group]` or `www.site.com` prefix and a video/`.torrent` extension.
  2. Cut at the first episode tag (`S05E14`, `S05`, `Season 2`, `Episode N`, `3x07`).
  3. Then cut at the first quality tag (a year, `720p/1080p/2160p/4k`, `BluRay`, `WEBRip`, `x264/x265`, `HEVC`, `HDR`, etc.).
  4. Turn `._-[]()` into spaces and squeeze the whitespace.
  5. The year is the first `19xx`/`20xx` word in the original name.
  - Example: `Dune.Part.Two.2024.1080p.WEBRip.x265` → `{title:'Dune Part Two', year:'2024'}`.
- **`lookup`:**
  - Without a key or a title → `{found:false}`.
  - Otherwise, check a Map cache (key `title|year`, valid 1 h).
  - Then call TMDB `search/multi` (5 s timeout via `AbortSignal.timeout`) and take the first result.
  - Poster URL base: `https://image.tmdb.org/t/p/w300`. Rating is rounded to 1 decimal.
  - Hits **and** misses are cached; network errors are **not** cached.
- **Status:** the parser is unit-tested (7 tests). The live TMDB call has never succeeded during testing, because TMDB is blocked on the owner's ISP DNS. Without TMDB the UI just shows the torrent name.

### 7.11 Upstream race guard (`engine.js` top)
- **Problem:** in WebTorrent 3, a peer's request-timeout timer can fire after its torrent was destroyed. The handler logs through `this.client._debug...`, but `destroy()` already set `client` to null. The `TypeError` crashed the process.
- **Fix:** wrap `Torrent.prototype._debug` so it does nothing when `this.client` is null. It only skips a debug log line, so behaviour is unchanged.
- **Why patch at runtime:** the previous version edited files inside `node_modules` with a post-install script, which is fragile. A one-line runtime wrap is visible in the app's own code.

### 7.12 WebSocket progress feed (`server.js`)
- Uses `WebSocketServer({ noServer: true })`. On HTTP `upgrade`, the path must match `/ws/<id>` and the session must exist, otherwise the socket is destroyed.
- `push()` sends `snapshot()` as JSON straight away and then every 1000 ms. After sending a non-`downloading` state, it closes the socket.
- Closing the socket only clears the timer: **the download continues on the server.**
- **Why push rather than polling:** one connection, no repeated HTTP request overhead, and the server decides when it's done.

### 7.13 Security headers and server setup (`server.js`)
- helmet with a CSP that allows images from `image.tmdb.org`. `upgradeInsecureRequests` is turned off so plain-HTTP self-hosting works.
- `trust proxy` comes from `TRUST_PROXY`: when behind Nginx or a hosting proxy, `req.ip` is then the real client IP. Rate limits depend on this.
- An error middleware turns errors thrown by middleware (bad JSON, oversized upload) into JSON `{error}` responses.

### 7.14 Frontend (`public/app.js`)
- **Submit:** `fetch POST /api/torrents` with JSON or `FormData`; errors are shown in a red alert.
- **`follow(session)`:** save the ID in `localStorage`, render the info card, open the WebSocket (`wss` on HTTPS) and update the bar, speed, peers and ETA on each message.
- **States:**
  - `done` → show the Save link
  - `error` → reset and show the message
- **Cancel:** `DELETE` the session, then reset.
- **On page load:** if a saved ID exists, `GET` it; if it's still known, carry on following it.
- **Formatting helpers:** bytes (B → TB, base 1024) and ETA (`45s`, `3m 20s`, `1h 5m`).

## 8. Tunable settings (environment variables, `src/config.js`)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DATA_DIR` | `data` | Where `torrex.db` and `downloads/` live |
| `TRUST_PROXY` | false | Trust `X-Forwarded-For` (behind a proxy) |
| `TMDB_API_KEY` | (none) | Enables posters/plots |
| `MAX_TORRENT_SIZE_GB` | 10 | Max total torrent size |
| `MAX_FILE_COUNT` | 20 | Max files in one torrent |
| `MAX_CONCURRENT_SESSIONS` | 10 | Max active downloads overall |
| `MAX_CONCURRENT_PER_IP` | 1 | Max active downloads per IP |
| `RATE_LIMIT_PER_IP` | 5 | New downloads per IP per window |
| `RATE_LIMIT_WINDOW_HOURS` | 24 | Rate-limit window |
| `METADATA_TIMEOUT_SECONDS` | 30 | Give up fetching metadata after this |
| `STALL_TIMEOUT_SECONDS` | 60 | No-payload time before a restart |
| `MAX_STALL_RESTARTS` | 3 | Restarts before failing |
| `FILE_RETENTION_MINUTES` | 30 | Keep finished/failed sessions this long if never downloaded |
| `GC_INTERVAL_MINUTES` | 5 | How often the GC runs |

Fixed in code, not configurable:
- 5-minute grace after a file is served
- 5 s watchdog tick and 1 s WebSocket push
- 2 MB upload limit and 10 kb JSON limit
- `maxConns` 100 (main client) / 50 (probe)
- TMDB cache 1 h and timeout 5 s
- the 5 extra trackers

Note: integer settings are read with `parseInt(...) || fallback`, so a value of `0` falls back to the default.

## 9. Results and evaluation

**No ML metrics, no benchmarks, no baseline comparison.** The evidence is:

**a) Unit tests.** Run with `npm test` (= `node --test`). Real output from the latest run:
```
ℹ tests 21
ℹ suites 5
ℹ pass 21
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```
The 5 suites are `isMagnet` (2), `validateTorrent` (3), `RateLimiter` (2), `parseRange` (7) and `parseTorrentName` (7).

**b) Manual end-to-end runs.** Done by hand during the rewrite (Dec 2026); no logs are saved in the repo:
- **Real swarm:** the Sintel torrent (Blender open movie, 123.3 MB, 11 files) downloaded to 100%. The streamed ZIP held exactly the downloaded files.
- **Crash recovery:** the server was force-killed at 57% and restarted. It logged a resume and finished the download.
- **Range:** closed, open-ended and suffix ranges, a 416 for out-of-range, and `curl -C -` (resume) all behaved correctly.
- **Limits:** 413 (too big / too many files), 429 (one running per IP), 429 (rate limit), 409 (duplicate) and 400 (bad input) all returned as designed.
- **Watchdog:** a stalled torrent restarted, then failed cleanly after the restart limit.
- **Other checks:** cancel returned 204; the GC removed an expired session and an orphan folder; the UI resumed following a download after a page reload, with no console errors; the server stayed up after cancel, completion and 75 s idle.

**c) Not verified:**
- the Docker build
- graceful SIGINT/SIGTERM shutdown
- a successful TMDB lookup
- any load or performance test

**Refactor numbers (from git):**
- **Before:** at commit `43c0d20`, the app had 3,326 lines of `.js/.html/.css` and 16 runtime + 1 dev dependencies.
- **After:** the current app code is 1,012 lines (server.js + src + public, tests excluded) with 6 runtime dependencies.

## 10. Design decisions and trade-offs

| Decision | Chosen | Alternative | Trade-off |
|---|---|---|---|
| Metadata check | Separate probe client | Check inside the main client | Safe rejection (no web-seed crash) and clean limits; costs a second client and briefly double connections |
| Persistence | SQLite (built in) | Postgres + Prisma (first version) | No DB server, no ORM, simple deploy; single-server only |
| What to persist | Raw .torrent bytes | Only the magnet | Recovery doesn't depend on the DHT; a few KB per row |
| Stall signal | Payload bytes vs the best seen | `torrent.received` | Ignores protocol chatter and re-verification; needs a try/catch for WebTorrent's transient null piece |
| Stall fix | Destroy + re-add | Wait, or fail at once | Fresh peer discovery while keeping pieces; bounded at 3 tries |
| Rate limiting | Sliding-window log in memory | Fixed window, token bucket, Redis | Exact and simple; resets on restart, not shared |
| Concurrency | Reject (503/429) | Queue | Simple and predictable; the user must retry |
| Progress | WebSocket push 1 s | HTTP polling | One connection, server-driven end; needs upgrade handling |
| Multi-file delivery | Streaming ZIP, store mode | Pre-built ZIP, or deflate | No temp disk or extra CPU; no Range/resume for ZIPs and no known Content-Length |
| Range support | Single range only | Multi-range (`multipart/byteranges`) | Much simpler; multi-range falls back to the full file, as allowed by RFC 9110 |
| Upstream bug | Runtime prototype guard | Patch `node_modules` / fork | Visible, survives reinstall; depends on a private method name |
| Cleanup | Time-based GC + orphan sweep | Delete immediately after download | User can re-download for a while; disk is used meanwhile |

## 11. Limitations and out of scope

- **No authentication.**
  - Anyone who knows a session ID (a random UUID) can see, download or cancel that session.
  - Per-IP limits are the only abuse control, and they are weak behind NAT (many users share one IP) or for users who switch IPs.
- **Single process, single server:**
  - in-memory `sessions`, rate limiter and TMDB cache
  - SQLite on local disk
  - can't scale horizontally as is
- **No disk-space check:**
  - 10 downloads × 10 GB could need 100 GB
  - the GC only frees finished sessions
- **No seeding.** Finished torrents are destroyed, so the server doesn't upload back to the swarm after completion.
- **No file selection** inside a torrent. It is all or nothing.
- **ZIP downloads can't be resumed** (no Range on ZIP).
- **No queueing:** over the limit means 503/429.
- **Legal and safety:** the server downloads whatever users submit. There is no content filtering beyond size/file limits.
- **Unverified pieces:** Docker image, graceful shutdown, live TMDB, performance under load.
- **Not done:** deployment, real users and monitoring.

## 12. Testing

`node --test` finds the files in `test/`. 21 tests, 5 suites, all pure functions (no network or disk):

| File | Suite (tests) | What it checks |
|---|---|---|
| `test/guards.test.js` | `isMagnet` (2) | Accepts v1 (`btih`) and v2 (`btmh`) magnets with spaces around them; rejects `''`, an http URL, a short hash, `null`, `42` |
| | `validateTorrent` (3) | Passes at exactly the limit; rejects size 1001 > 1000; rejects 3 files > 2 |
| | `RateLimiter` (2) | Limit 2 per 1000 ms with a fake clock: third blocked, `retryAfterMs` = 900, another IP unaffected, allowed again at t=1001; expired keys are removed from the Map |
| `test/stream.test.js` | `parseRange` (7) | No header → null; `0-99`; `500-`; suffix `-200` and an oversized `-5000`; end clamped (`900-5000` → 900–999); unsatisfiable (`1000-`, `50-10`); malformed/multi-range (`bytes=-`, `items=0-10`, `0-10,20-30`, `garbage`) → null |
| `test/tmdb.test.js` | `parseTorrentName` (7) | Dune Part Two 2024; The Matrix 1999; Breaking Bad S05E14; `[SubsPlease] Frieren - Season 2`; `www.example.org - Big Buck Bunny (2008).mkv`; plain `Sintel`; empty/null input |

**Not covered by automated tests:** `engine.js` (needs real peers), routes, the WebSocket, the DB, the GC and the frontend. These were checked manually (section 9b).

## 13. How to run

Needs Node.js **22.13 or newer** (for `node:sqlite`).

```bash
npm install
cp .env.example .env      # optional; add TMDB_API_KEY for posters
npm start                 # → "torrex listening on http://localhost:3000"
```
Open `http://localhost:3000` and paste a magnet link. For example, Sintel (a legal open movie):
`magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel`

Expected server log lines:
- `[xxxxxx] started "Sintel" (123.3 MB)`
- `[xxxxxx] complete`
- if stalled: `[xxxxxx] stalled, restarting (1/3)`
- after a crash and restart: `[engine] resumed 1 interrupted download(s)`

```bash
npm run dev               # same, restarts on file changes
npm test                  # → tests 21, pass 21, fail 0
```

API by curl:
```bash
curl -X POST localhost:3000/api/torrents -H "Content-Type: application/json" -d '{"magnet":"magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel"}'
curl localhost:3000/api/torrents/<id>
curl -C - -o out.zip localhost:3000/api/torrents/<id>/file
curl -X DELETE localhost:3000/api/torrents/<id>
```

Docker (written but **never built or tested**):
```bash
docker build -t torrex .
docker run -p 3000:3000 -v torrex-data:/data --env-file .env torrex
```

## 14. Interview material

### Verified facts you can quote
- 1,012 lines of app code, 6 runtime dependencies. Rewritten from 3,326 lines and 16 dependencies.
- 21 unit tests in 5 suites, all passing (`npm test`).
- Stall watchdog: checks every 5 s, restarts after 60 s with no payload, fails after 3 restarts.
- Metadata timeout 30 s. Progress push every 1 s.
- Default limits: 10 GB, 20 files, 10 concurrent, 1 per IP, 5 adds per IP per 24 h.
- GC every 5 min; keep 30 min, or 5 min after served.
- 2 WebTorrent 3 race conditions found on live swarms and worked around (web-seed crash on reject; `_debug` after destroy).
- Manually: a 123.3 MB / 11-file torrent downloaded fully; a hard kill at 57% resumed and finished. These were one-off runs.

### Honest-claim rules (do NOT claim)
- **Usage and scale:**
  - not "production", "deployed", "real users" or "scalable"
  - not "real-time" in the strict sense: it is a 1 s push
  - no throughput or latency numbers: none were measured
- **Implementation:**
  - not "implemented BitTorrent": WebTorrent does the protocol, DHT and piece hashing
  - not "Dockerised/containerised": never built
  - not "PostgreSQL/Prisma" or "job queue": removed in the rewrite
- **Unverified:** not "TMDB integration works" without first testing it live.

### Who did what
- **The libraries:**
  - WebTorrent: protocol, trackers/DHT, piece hashing and re-verification
  - archiver: the ZIP format
  - Express, ws and multer: HTTP, WebSocket framing and uploads
  - helmet: headers
  - `node:sqlite`: the DB engine
- **Owner's own code:**
  - the two-phase pipeline, duplicate check and concurrency reservation
  - session lifecycle, recovery and the watchdog
  - Range parsing and streaming
  - the rate limiter
  - the GC
  - the WebSocket feed
  - the name parser
  - the race guards
  - the frontend

### Likely interview questions (with short model answers)
1. **Walk me through what happens when I paste a magnet link.**
   - Input check, then rate-limit check, then the concurrency caps with a pending slot reserved.
   - The probe client fetches metadata (30 s timeout), then the duplicate check and size/file limits.
   - Save to SQLite, then the main client downloads.
   - The watchdog runs every 5 s, and a WebSocket pushes progress every second.
   - When it's done, `GET /file` streams the file or a ZIP.
2. **Why two WebTorrent clients?**
   - WebTorrent opens web-seed connections before `metadata` fires, so destroying a rejected torrent there crashed the process.
   - The probe has web seeds off, so rejection is safe.
   - It passes the .torrent bytes to the main client, so metadata is never fetched twice.
3. **How do you stop two simultaneous requests from both passing the "1 per IP" limit?**
   - The check and the pending-slot reservation happen synchronously before the first `await`.
   - Node runs JS on one thread, so nothing can run in between. The slot is freed in `finally`.
4. **How does crash recovery work?**
   - Each session row has its status and the raw .torrent bytes.
   - On boot, `downloading` rows are re-added. WebTorrent hash-checks the pieces on disk and fetches only the missing ones.
   - Tested by killing the server at 57%.
5. **Why does the watchdog use `downloaded` and not `received`?**
   - `received` counts protocol messages too. A dead web seed sent 5–9 byte messages forever, so the stall was never detected.
   - `downloaded` is real file data, compared with the best value seen so re-verification after a restart isn't counted.
6. **What does the watchdog do on a stall, and why?**
   - It destroys and re-adds the torrent, which re-announces to trackers and the DHT for fresh peers while keeping verified pieces.
   - It gives up after 3 restarts, so a dead torrent doesn't hold a slot forever.
7. **Explain HTTP Range requests and your parser.**
   - The client asks for bytes `start-end`; the server replies 206 with `Content-Range`.
   - Handles closed, open-ended and suffix ranges; clamps the end; 416 when the start is past the end.
   - Multi-range or malformed headers get the whole file (allowed by RFC 9110). This enables resume and video seeking.
8. **How do you send a multi-file torrent without filling the disk?**
   - archiver streams the ZIP straight into the response, file by file.
   - Store mode, because video is already compressed. No temp file.
   - Trade-off: no Range and no known length for ZIPs.
9. **Sliding-window log vs fixed window vs token bucket?**
   - A fixed window allows bursts at the boundary (5 at 23:59, 5 at 00:01).
   - The sliding log counts exactly the last 24 h, and costs O(limit) per IP, which is fine for limit = 5.
   - A token bucket smooths rate but is less exact for "N per day".
   - Quota is only used on successful adds.
10. **What breaks if you run two instances behind a load balancer?**
    - `sessions`, the rate limiter and the TMDB cache are in memory, and SQLite and the downloads are on local disk.
    - You'd need sticky sessions or shared state (Postgres/Redis, shared storage), and one owner per download.
11. **Why SQLite instead of Postgres?**
    - One server, one small table, a few writes per download.
    - `node:sqlite` is built in: no server and no ORM. WAL makes writes crash-safe.
    - Postgres would only matter with multiple servers.
12. **What were the hardest bugs?**
    - The two WebTorrent 3 races (the web-seed crash on reject, and the timer firing after destroy and reading a null `client`), plus the bad stall signal.
    - All were found by testing against live swarms, not in unit tests.
13. **How is disk usage controlled?**
    - Size and file limits up front, concurrency caps, a failed download's folder deleted at once.
    - A GC every 5 min removes finished sessions after 30 min (5 min after served) plus orphan folders.
    - There is no free-space check: a known limitation.
14. **What would you add next?**
    - Authentication or per-user tokens, a disk-space check, a queue instead of rejecting, Range for ZIPs (via precomputed sizes in store mode)
    - Redis for shared rate limits, integration tests for `engine.js` with a local seeder, and a tested Docker deploy.
15. **How is security handled?**
    - helmet headers with a CSP, upload size and type limits, a JSON body limit, input regex, per-IP limits, and `trust proxy` for the real IP.
    - Weakness: no auth, so the session UUID acts as the access key.

## 15. Dependencies (`package.json`)

```json
"dependencies": {
  "archiver": "^8.0.0",
  "express": "^5.2.1",
  "helmet": "^8.3.0",
  "multer": "^2.2.0",
  "webtorrent": "^3.0.16",
  "ws": "^8.21.1"
}
```
- **Dev dependencies:** none. Tests use the built-in `node:test`; SQLite is the built-in `node:sqlite`.
- **Node engine:** `>=22.13`. The installed WebTorrent is 3.0.21 (per the lock file).

### Docs vs. code mismatches found while writing this file
- The README's API table doesn't list `GET /health`, and its error list omits `404`, `410` (files expired) and `409` (not finished) on the file route. The code has all of them.
- The README doesn't say that rate-limit quota is only used on **successful** adds; the code does this (`limiter.hit` after `createSession`).
- `PROJECT_ROADMAP.md` and `futurescope.md` (gitignored local notes, not in the repo) describe the **old** design: Postgres + Prisma, a job queue for over-limit requests, a 60 s GC loop, and a `node_modules` patch script. None of these exist in the current code. Over-limit requests are rejected (503/429), the GC runs every 5 min, and the WebTorrent fix is a runtime guard.
- The README presents Docker as a way to run the app, but the image has never been built or tested.

---

# PART 2: COMPLETE SOURCE CODE

Files are in data-flow order: package manifest → entry point → config → API → validation → engine → database → delivery → cleanup → TMDB → frontend → tests → small config files.

## `package.json`

```json
{
  "name": "torrex",
  "version": "2.0.0",
  "description": "Cloud torrent client: the server downloads, the browser streams the result.",
  "type": "module",
  "main": "server.js",
  "engines": {
    "node": ">=22.13"
  },
  "scripts": {
    "start": "node --env-file-if-exists=.env server.js",
    "dev": "node --watch --env-file-if-exists=.env server.js",
    "test": "node --test"
  },
  "license": "ISC",
  "dependencies": {
    "archiver": "^8.0.0",
    "express": "^5.2.1",
    "helmet": "^8.3.0",
    "multer": "^2.2.0",
    "webtorrent": "^3.0.16",
    "ws": "^8.21.1"
  }
}
```

## `server.js`

```javascript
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
```

## `src/config.js`

```javascript
import path from 'node:path'

const int = (name, fallback) => Number.parseInt(process.env[name] ?? '', 10) || fallback

// Every tunable lives here, so the rest of the code never reads process.env.
export const config = {
  port: int('PORT', 3000),
  dataDir: path.resolve(process.env.DATA_DIR || 'data'),
  trustProxy: process.env.TRUST_PROXY === 'true',

  // Abuse limits
  maxSizeBytes: Number(process.env.MAX_TORRENT_SIZE_GB || 10) * 1024 ** 3,
  maxFiles: int('MAX_FILE_COUNT', 20),
  maxActive: int('MAX_CONCURRENT_SESSIONS', 10),
  maxActivePerIp: int('MAX_CONCURRENT_PER_IP', 1),
  rateLimit: int('RATE_LIMIT_PER_IP', 5),
  rateWindowMs: int('RATE_LIMIT_WINDOW_HOURS', 24) * 60 * 60 * 1000,

  // Torrent engine
  metadataTimeoutMs: int('METADATA_TIMEOUT_SECONDS', 30) * 1000,
  stallTimeoutMs: int('STALL_TIMEOUT_SECONDS', 60) * 1000,
  maxRestarts: int('MAX_STALL_RESTARTS', 3),

  // Disk cleanup
  retentionMs: int('FILE_RETENTION_MINUTES', 30) * 60 * 1000,
  servedGraceMs: 5 * 60 * 1000,
  gcIntervalMs: int('GC_INTERVAL_MINUTES', 5) * 60 * 1000,

  tmdbKey: process.env.TMDB_API_KEY?.trim() || null,
}
```

## `src/routes.js`

```javascript
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import multer from 'multer'
import { config } from './config.js'
import { createSession, removeSession, sessionDir, sessions, snapshot } from './engine.js'
import { RateLimiter, isMagnet } from './guards.js'
import { sendFile, sendZip } from './stream.js'
import { lookup } from './tmdb.js'

export const router = express.Router()
const limiter = new RateLimiter(config.rateLimit, config.rateWindowMs)

const upload = multer({
  storage: multer.memoryStorage(), // .torrent files are tiny; keep them in memory
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, path.extname(file.originalname).toLowerCase() === '.torrent'),
})

function findSession(req, res) {
  const session = sessions.get(req.params.id)
  if (!session) res.status(404).json({ error: 'Session not found or expired.' })
  return session
}

// Start a download from a magnet link (JSON) or an uploaded .torrent file (multipart)
router.post('/torrents', upload.single('torrent'), async (req, res) => {
  const source = req.file ? req.file.buffer : req.body?.magnet?.trim()
  if (!req.file && !isMagnet(source)) {
    return res.status(400).json({ error: 'Send a valid magnet link or a .torrent file.' })
  }

  const quota = limiter.check(req.ip)
  if (!quota.allowed) {
    const minutes = Math.ceil(quota.retryAfterMs / 60000)
    return res.status(429).json({ error: `Download limit reached. Try again in ${minutes} min.` })
  }

  try {
    const session = await createSession(source, req.ip)
    limiter.hit(req.ip)
    res.status(201).json(snapshot(session))
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.get('/torrents/:id', (req, res) => {
  const session = findSession(req, res)
  if (session) res.json(snapshot(session))
})

router.delete('/torrents/:id', (req, res) => {
  if (findSession(req, res)) {
    removeSession(req.params.id)
    res.status(204).end()
  }
})

// Single file: streamed with Range support. Several files: zipped on the fly.
router.get('/torrents/:id/file', (req, res) => {
  const session = findSession(req, res)
  if (!session) return
  if (session.status !== 'done') return res.status(409).json({ error: 'Download is not finished yet.' })

  const dir = sessionDir(session.id)
  if (!fs.existsSync(dir)) return res.status(410).json({ error: 'Files have expired.' })

  res.on('finish', () => (session.servedAt = Date.now())) // GC then frees it sooner
  if (session.files.length === 1) {
    const [file] = session.files
    sendFile(req, res, path.join(dir, file.path), file.name)
  } else {
    sendZip(res, dir, session.files, session.name)
  }
})

// Poster, rating and plot for the torrent's title, from TMDB
router.get('/metadata', async (req, res) => {
  const name = String(req.query.name || '').slice(0, 300)
  if (!name) return res.status(400).json({ error: 'Missing "name" query parameter.' })
  res.json(await lookup(name))
})
```

## `src/guards.js`

```javascript
// Pure input checks and rate limiting. No I/O, so they are easy to unit test.

const MAGNET_RE = /^magnet:\?xt=urn:bt(ih|mh):[a-z0-9]{32,}/i

export function isMagnet(value) {
  return typeof value === 'string' && MAGNET_RE.test(value.trim())
}

export function validateTorrent({ size, files }, { maxSizeBytes, maxFiles }) {
  if (size > maxSizeBytes) {
    return { ok: false, reason: `Torrent is too large (limit ${(maxSizeBytes / 1024 ** 3).toFixed(0)} GB).` }
  }
  if (files.length > maxFiles) {
    return { ok: false, reason: `Torrent has too many files (limit ${maxFiles}).` }
  }
  return { ok: true }
}

// Sliding-window log: remembers when each key last made a request and allows
// at most `limit` of them within any `windowMs` span.
export class RateLimiter {
  constructor(limit, windowMs, now = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
    this.hits = new Map()
  }

  #recent(key) {
    const cutoff = this.now() - this.windowMs
    const recent = (this.hits.get(key) || []).filter((t) => t > cutoff)
    if (recent.length) this.hits.set(key, recent)
    else this.hits.delete(key)
    return recent
  }

  check(key) {
    const recent = this.#recent(key)
    if (recent.length < this.limit) return { allowed: true, remaining: this.limit - recent.length }
    return { allowed: false, remaining: 0, retryAfterMs: recent[0] + this.windowMs - this.now() }
  }

  hit(key) {
    this.hits.set(key, [...this.#recent(key), this.now()])
  }
}
```

## `src/engine.js`

```javascript
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import Torrent from 'webtorrent/lib/torrent.js'
import { config } from './config.js'
import { store } from './db.js'
import { validateTorrent } from './guards.js'

const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
]

// WebTorrent 3 race: a peer's request-timeout timer can fire after its torrent
// was destroyed; the handler logs through `this.client`, which destroy() nulled,
// and the TypeError kills the process. Skip the log line once detached.
const debug = Torrent.prototype._debug
Torrent.prototype._debug = function (...args) {
  if (this.client) debug.apply(this, args)
}

// Two clients: `probe` only fetches metadata (no web seeds, nothing kept), so a
// rejected torrent can be dropped safely; `client` downloads validated torrents.
const client = new WebTorrent({ maxConns: 100 })
const probe = new WebTorrent({ maxConns: 50, webSeeds: false })
for (const c of [client, probe]) c.on('error', (err) => console.error('[engine]', err.message))

export const downloadsRoot = path.join(config.dataDir, 'downloads')
const probeRoot = path.join(config.dataDir, 'probe')
export const sessions = new Map() // id -> session (live state, mirrored to SQLite)
const pending = new Set() // requests still waiting for metadata; counted against limits

export const sessionDir = (id) => path.join(downloadsRoot, id)
const tag = (s) => `[${s.id.slice(0, 6)}]`

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function activeCount(ip) {
  let n = [...pending].filter((p) => !ip || p.ip === ip).length
  for (const s of sessions.values()) {
    if (s.status === 'downloading' && (!ip || s.ip === ip)) n++
  }
  return n
}

/**
 * Phase 1: resolve a magnet link or .torrent into metadata via the probe client.
 * Returns the full .torrent bytes, so the download (and any later crash
 * recovery) never has to ask the DHT for metadata again.
 */
function fetchMetadata(source) {
  return new Promise((resolve, reject) => {
    const torrent = probe.add(source, { path: probeRoot, announce: TRACKERS })
    const done = (err, meta) => {
      clearTimeout(timer)
      if (!torrent.destroyed) torrent.destroy({ destroyStore: true })
      err ? reject(err) : resolve(meta)
    }
    const timer = setTimeout(
      () => done(new HttpError(504, 'Could not fetch torrent metadata: no peers responded.')),
      config.metadataTimeoutMs,
    )
    torrent.once('error', (err) => done(err))
    torrent.once('metadata', () =>
      done(null, {
        infoHash: torrent.infoHash,
        torrentFile: Buffer.from(torrent.torrentFile),
        name: torrent.name,
        size: torrent.length,
        files: torrent.files.map((f) => ({ name: f.name, path: f.path, size: f.length })),
      }),
    )
  })
}

/** Validates, persists and starts a new download. Throws HttpError on rejection. */
export async function createSession(source, ip) {
  // Checks and the pending reservation run synchronously, so two parallel
  // requests can never both squeeze past a limit.
  if (activeCount() >= config.maxActive) throw new HttpError(503, 'Server is busy. Try again in a few minutes.')
  if (activeCount(ip) >= config.maxActivePerIp) throw new HttpError(429, 'You already have a download running.')

  const slot = { ip }
  pending.add(slot)
  try {
    let meta
    try {
      meta = await fetchMetadata(source)
    } catch (err) {
      if (/duplicate/i.test(err.message)) throw new HttpError(409, 'This torrent is already being fetched.')
      throw err.status ? err : new HttpError(400, `Invalid torrent: ${err.message}`)
    }

    const running = [...sessions.values()].some((s) => s.infoHash === meta.infoHash && s.status === 'downloading')
    if (running) throw new HttpError(409, 'This torrent is already being downloaded.')

    const check = validateTorrent(meta, config)
    if (!check.ok) throw new HttpError(413, check.reason)

    // Phase 2: hand the validated torrent to the download client
    const now = Date.now()
    const { torrentFile, ...info } = meta
    const session = { id: crypto.randomUUID(), ip, source: torrentFile, ...info, status: 'downloading', error: null, createdAt: now, updatedAt: now }
    sessions.set(session.id, session)
    store.insert(session)
    start(session)
    console.log(`${tag(session)} started "${session.name}" (${(session.size / 1024 ** 2).toFixed(1)} MB)`)
    return session
  } finally {
    pending.delete(slot)
  }
}

/** (Re)adds a session's torrent. Pieces already on disk are hash-checked and kept. */
function start(session) {
  const torrent = client.add(session.source, { path: sessionDir(session.id), announce: TRACKERS })
  watch(session, torrent)
}

/** Bytes of real payload on disk (verified pieces + received blocks). */
function payloadBytes(torrent) {
  try {
    return torrent.downloaded
  } catch {
    return 0 // WebTorrent can briefly hold a null piece while re-verifying
  }
}

/**
 * Wires a torrent to its session: completion, errors, and a stall watchdog.
 * If no payload arrives for `stallTimeoutMs`, the torrent is removed and re-added,
 * which re-announces to trackers/DHT for fresh peers while keeping verified
 * pieces on disk. After `maxRestarts` fruitless restarts the session fails.
 * (Payload, not `torrent.received`: that also counts protocol chatter, which a
 * dead web seed keeps producing forever.)
 */
function watch(session, torrent) {
  session.torrent = torrent
  session.restarts ??= 0
  let lastProgressAt = Date.now()

  const watchdog = setInterval(() => {
    // Compare with the best value ever seen, so re-verifying pieces already on
    // disk after a restart does not count as new progress.
    const payload = payloadBytes(torrent)
    if (payload > (session.downloaded || 0)) {
      session.downloaded = payload
      lastProgressAt = Date.now()
      session.restarts = 0
      return
    }
    if (Date.now() - lastProgressAt < config.stallTimeoutMs) return

    clearInterval(watchdog)
    if (session.restarts >= config.maxRestarts) {
      return fail(session, 'Download stalled: no peers are sending data.')
    }
    session.restarts++
    console.log(`${tag(session)} stalled, restarting (${session.restarts}/${config.maxRestarts})`)
    torrent.destroy(() => {
      if (session.status === 'downloading') start(session)
    })
  }, 5000)

  torrent.once('done', () => {
    clearInterval(watchdog)
    setStatus(session, 'done')
    torrent.destroy() // close peers and file handles; files stay on disk
    console.log(`${tag(session)} complete`)
  })

  torrent.once('error', (err) => {
    clearInterval(watchdog)
    fail(session, err.message)
  })

  session.stopWatching = () => clearInterval(watchdog)
}

function setStatus(session, status, error = null) {
  Object.assign(session, { status, error, updatedAt: Date.now() })
  store.setStatus(session.id, status, error)
}

function fail(session, message) {
  console.error(`${tag(session)} failed: ${message}`)
  setStatus(session, 'error', message)
  stopTorrent(session)
  fs.rmSync(sessionDir(session.id), { recursive: true, force: true })
}

function stopTorrent(session) {
  session.stopWatching?.()
  if (session.torrent && !session.torrent.destroyed) session.torrent.destroy()
  session.torrent = null
}

/** Stops a session and deletes its files and record. Used by cancel and the GC. */
export function removeSession(id) {
  const session = sessions.get(id)
  if (!session) return false
  session.status = 'removed'
  stopTorrent(session)
  sessions.delete(id)
  store.remove(id)
  fs.rmSync(sessionDir(id), { recursive: true, force: true })
  return true
}

/** Live progress for the API and WebSocket feed. */
export function snapshot(session) {
  const t = session.torrent
  const live = session.status === 'downloading' && t && !t.destroyed
  const downloaded = session.status === 'done' ? session.size : live ? payloadBytes(t) : 0
  // Never report progress going backwards (re-checks after a restart can dip)
  session.downloaded = Math.max(session.downloaded || 0, downloaded)

  const speed = live ? t.downloadSpeed : 0
  const remaining = session.size - session.downloaded
  return {
    id: session.id,
    name: session.name,
    size: session.size,
    fileCount: session.files.length,
    status: session.status,
    error: session.error,
    downloaded: session.downloaded,
    progress: session.size ? session.downloaded / session.size : 0,
    speed,
    peers: live ? t.numPeers : 0,
    eta: speed > 0 ? Math.round(remaining / speed) : null,
  }
}

/** On boot: reload every saved session and resume the ones that were mid-download. */
export function recover() {
  fs.mkdirSync(downloadsRoot, { recursive: true })
  let resumed = 0
  for (const session of store.all()) {
    if (session.status === 'done' && !fs.existsSync(sessionDir(session.id))) {
      store.remove(session.id)
      continue
    }
    sessions.set(session.id, session)
    if (session.status === 'downloading') {
      start(session)
      resumed++
    }
  }
  if (resumed) console.log(`[engine] resumed ${resumed} interrupted download(s)`)
}

/** Closes all peers. Sessions stay "downloading" in SQLite so the next boot resumes them. */
export function shutdown() {
  return Promise.all([client, probe].map((c) => new Promise((resolve) => c.destroy(() => resolve()))))
}
```

## `src/db.js`

```javascript
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { config } from './config.js'

// One SQLite file holds every session, so a crash or restart loses nothing:
// on boot the engine reads this table and resumes unfinished downloads.
fs.mkdirSync(config.dataDir, { recursive: true })
const db = new DatabaseSync(path.join(config.dataDir, 'torrex.db'))

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    info_hash  TEXT    NOT NULL,
    source     BLOB    NOT NULL,  -- .torrent bytes (metadata + trackers + web seeds)
    ip         TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    files      TEXT    NOT NULL,  -- JSON: [{ name, path, size }]
    status     TEXT    NOT NULL,  -- downloading | done | error
    error      TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`)

const insertStmt = db.prepare(`
  INSERT INTO sessions (id, info_hash, source, ip, name, size, files, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
const statusStmt = db.prepare('UPDATE sessions SET status = ?, error = ?, updated_at = ? WHERE id = ?')
const removeStmt = db.prepare('DELETE FROM sessions WHERE id = ?')
const allStmt = db.prepare('SELECT * FROM sessions')

export const store = {
  insert(s) {
    insertStmt.run(s.id, s.infoHash, s.source, s.ip, s.name, s.size, JSON.stringify(s.files), s.status, s.createdAt, s.updatedAt)
  },

  setStatus(id, status, error = null) {
    statusStmt.run(status, error, Date.now(), id)
  },

  remove(id) {
    removeStmt.run(id)
  },

  all() {
    return allStmt.all().map((row) => ({
      id: row.id,
      infoHash: row.info_hash,
      source: Buffer.from(row.source),
      ip: row.ip,
      name: row.name,
      size: row.size,
      files: JSON.parse(row.files),
      status: row.status,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  },
}
```

## `src/stream.js`

```javascript
import fs from 'node:fs'
import path from 'node:path'
import { ZipArchive } from 'archiver'

/**
 * Parses a single-range `Range` header (RFC 9110).
 * Returns null to send the whole file, { start, end } for a partial
 * response, or { unsatisfiable: true } when the range is out of bounds.
 */
export function parseRange(header, size) {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null // malformed or multi-range: ignore

  let start, end
  if (match[1] === '') {
    // Suffix range "bytes=-500": the last 500 bytes
    start = Math.max(size - Number(match[2]), 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }

  if (start >= size || start > end) return { unsatisfiable: true }
  return { start, end }
}

/** Streams one file, honouring Range so downloads resume and media can seek. */
export function sendFile(req, res, filePath, fileName) {
  const size = fs.statSync(filePath).size
  const range = parseRange(req.headers.range, size)

  res.attachment(fileName)
  res.setHeader('Accept-Ranges', 'bytes')

  if (range?.unsatisfiable) {
    res.setHeader('Content-Range', `bytes */${size}`)
    return res.status(416).end()
  }

  const { start = 0, end = size - 1 } = range || {}
  if (range) {
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.setHeader('Content-Length', end - start + 1)

  fs.createReadStream(filePath, { start, end })
    .on('error', () => res.destroy())
    .pipe(res)
}

/**
 * Streams several files as one ZIP, built on the fly: bytes go to the client
 * as they are read, so no temporary archive is ever written to disk.
 */
export function sendZip(res, dir, files, zipName) {
  const archive = new ZipArchive({ store: true }) // media is already compressed; skip deflate CPU cost
  res.attachment(`${zipName}.zip`)
  archive.on('error', () => res.destroy())
  archive.pipe(res)
  for (const file of files) {
    archive.file(path.join(dir, file.path), { name: file.path })
  }
  archive.finalize()
}
```

## `src/gc.js`

```javascript
import fs from 'node:fs'
import path from 'node:path'
import { config } from './config.js'
import { downloadsRoot, removeSession, sessions } from './engine.js'

/**
 * Frees disk space. Finished or failed sessions are deleted after the
 * retention window (or a short grace period once the file has been served),
 * and any folder on disk with no session behind it is removed as an orphan.
 */
export function sweep(now = Date.now()) {
  let removed = 0

  for (const s of sessions.values()) {
    if (s.status === 'downloading') continue
    const expired = s.servedAt
      ? now - s.servedAt > config.servedGraceMs
      : now - s.updatedAt > config.retentionMs
    if (expired && removeSession(s.id)) removed++
  }

  for (const dir of fs.readdirSync(downloadsRoot)) {
    if (!sessions.has(dir)) {
      fs.rmSync(path.join(downloadsRoot, dir), { recursive: true, force: true })
      removed++
    }
  }

  if (removed) console.log(`[gc] removed ${removed} expired or orphaned item(s)`)
}

export function startGc() {
  setInterval(() => {
    try {
      sweep()
    } catch (err) {
      console.error('[gc]', err.message)
    }
  }, config.gcIntervalMs).unref()
}
```

## `src/tmdb.js`

```javascript
import { config } from './config.js'

const TMDB_SEARCH = 'https://api.themoviedb.org/3/search/multi'
const POSTER_BASE = 'https://image.tmdb.org/t/p/w300'
const CACHE_TTL_MS = 60 * 60 * 1000

const cache = new Map()

const QUALITY_TAGS = /[.\-\s_]*(19|20)\d{2}|\b(720p|1080p|2160p|4k|uhd|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|x264|x265|h\.?26[45]|hevc|aac|ac3|dts|remux|repack|proper|extended|unrated|hdrip|hdr)\b/i
const EPISODE_TAGS = /\b(s\d{1,2}e\d{1,2}|s\d{1,2}|season\s*\d+|episode\s*\d+|\d{1,2}x\d{1,2})\b/i

/** "Dune.Part.Two.2024.1080p.WEBRip.x265" -> { title: "Dune Part Two", year: "2024" } */
export function parseTorrentName(rawName) {
  if (!rawName || typeof rawName !== 'string') return { title: '', year: '' }

  let name = rawName
    .replace(/^(www\.[a-z0-9-]+\.[a-z]+|\[.*?\])\s*[-_]?\s*/i, '') // [Group] or www.site.com prefix
    .replace(/\.(mkv|mp4|avi|mov|torrent)$/i, '')

  for (const tags of [EPISODE_TAGS, QUALITY_TAGS]) {
    const match = name.match(tags)
    if (match) name = name.slice(0, match.index)
  }

  const title = name.replace(/[._\-[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
  const year = rawName.match(/\b(19|20)\d{2}\b/)?.[0] || ''
  return { title, year }
}

/** Looks a torrent name up on TMDB. Results (hits and misses) are cached for an hour. */
export async function lookup(rawName) {
  const { title, year } = parseTorrentName(rawName)
  const miss = { found: false, title: title || rawName, year }
  if (!title || !config.tmdbKey) return miss

  const key = `${title.toLowerCase()}|${year}`
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data

  let data = miss
  try {
    const url = new URL(TMDB_SEARCH)
    url.search = new URLSearchParams({ api_key: config.tmdbKey, query: title, include_adult: 'false', ...(year && { year }) })
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
    const hit = (await res.json()).results?.[0]
    if (hit) {
      data = {
        found: true,
        title: hit.title || hit.name || title,
        year: (hit.release_date || hit.first_air_date || '').slice(0, 4) || year,
        overview: hit.overview || '',
        rating: hit.vote_average ? Number(hit.vote_average.toFixed(1)) : null,
        poster: hit.poster_path ? POSTER_BASE + hit.poster_path : null,
      }
    }
  } catch (err) {
    console.error('[tmdb] lookup failed:', err.message)
    return miss // don't cache network errors
  }

  cache.set(key, { at: Date.now(), data })
  return data
}
```

## `public/index.html`

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>torrex</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <a class="logo" href="/"><span class="logo-dot"></span>torrex</a>
  </header>

  <main class="page">
    <p id="error" class="error" role="alert" hidden></p>

    <!-- 1. Submit -->
    <section id="view-home">
      <h1>Paste a magnet link</h1>
      <form id="magnet-form" class="search">
        <input id="magnet" type="text" placeholder="magnet:?xt=urn:btih:..." autocomplete="off" spellcheck="false" required />
        <button type="submit" aria-label="Start download">→</button>
      </form>
      <div class="divider"><span>or</span></div>
      <label class="upload" id="drop">
        <span>choose a .torrent file or drop it here</span>
        <input id="file" type="file" accept=".torrent" hidden />
      </label>
      <p id="loading" class="muted" hidden>Asking peers for the torrent's details…</p>
    </section>

    <!-- 2. Torrent info (TMDB poster, title, plot) -->
    <section id="info" class="card" hidden>
      <img id="poster" class="poster" alt="" hidden />
      <div>
        <h2 id="title"></h2>
        <p id="meta" class="muted"></p>
        <p id="overview" class="overview"></p>
      </div>
    </section>

    <!-- 3. Progress -->
    <section id="view-progress" class="card column" hidden>
      <div class="bar"><div id="bar-fill" class="bar-fill"></div></div>
      <div class="stats">
        <div><b id="percent">0%</b><span>progress</span></div>
        <div><b id="speed">0 KB/s</b><span>speed</span></div>
        <div><b id="peers">0</b><span>peers</span></div>
        <div><b id="eta">—</b><span>eta</span></div>
      </div>
      <p class="muted">You can close this tab. The download keeps going on the server.</p>
      <button id="cancel" class="btn btn-danger">Cancel</button>
    </section>

    <!-- 4. Done -->
    <section id="view-done" class="card column" hidden>
      <p>Your file is ready. The link stays live for a while.</p>
      <div class="row">
        <a id="save" class="btn btn-primary" href="#">Save file</a>
        <button id="new" class="btn">New download</button>
      </div>
    </section>
  </main>

  <script src="/app.js"></script>
</body>
</html>
```

## `public/app.js`

```javascript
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
```

## `public/style.css`

```css
:root {
  --bg: #08080b;
  --surface: #0f0f13;
  --surface-2: #16161c;
  --border: #212129;
  --accent: #7c5cff;
  --accent-wash: rgba(124, 92, 255, 0.12);
  --text: #f2f2f5;
  --muted: #9d9daa;
  --red: #f87171;
  --mono: ui-monospace, 'Cascadia Code', Consolas, monospace;
  --radius: 12px;
}

* { box-sizing: border-box; margin: 0; padding: 0; }
[hidden] { display: none !important; }

body {
  min-height: 100vh;
  background: radial-gradient(circle at 50% 20%, var(--accent-wash), transparent 45%) var(--bg);
  color: var(--text);
  font: 15px/1.55 system-ui, -apple-system, 'Segoe UI', sans-serif;
}

/* ─── Shell ─── */
.topbar { padding: 0.9rem 1.25rem; border-bottom: 1px solid var(--border); }
.logo { display: inline-flex; align-items: center; gap: 0.5rem; color: var(--text); font-weight: 600; text-decoration: none; }
.logo-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 4px var(--accent-wash); }
.page { max-width: 640px; margin: 0 auto; padding: 4rem 1.25rem; display: grid; gap: 1rem; }

h1 { font-size: 1.6rem; font-weight: 600; text-align: center; margin-bottom: 1.25rem; }
h2 { font-size: 1.15rem; font-weight: 600; }
.muted { color: var(--muted); font-size: 0.85rem; }
.error { padding: 0.75rem 1rem; border: 1px solid var(--red); border-radius: var(--radius); color: var(--red); }

/* ─── Submit ─── */
.search { display: flex; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.search:focus-within { border-color: var(--accent); }
.search input { flex: 1; min-width: 0; padding: 0.9rem 1rem; background: none; border: 0; outline: 0; color: var(--text); font: 0.9rem var(--mono); }
.search button { width: 3.25rem; border: 0; background: var(--accent); color: #fff; font-size: 1.2rem; cursor: pointer; }

.divider { display: flex; align-items: center; gap: 0.75rem; margin: 1rem 0; color: var(--muted); font-size: 0.8rem; }
.divider::before, .divider::after { content: ''; flex: 1; height: 1px; background: var(--border); }

.upload { display: block; padding: 1.25rem; text-align: center; color: var(--muted); border: 1px dashed var(--border); border-radius: var(--radius); cursor: pointer; }
.upload:hover { border-color: var(--accent); color: var(--text); }
#loading { margin-top: 1rem; text-align: center; }

/* ─── Cards ─── */
.card { display: flex; gap: 1.25rem; padding: 1.25rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); }
.column { flex-direction: column; }
.poster { width: 110px; border-radius: 8px; align-self: flex-start; }
.overview { margin-top: 0.6rem; color: var(--muted); font-size: 0.9rem; }

/* ─── Progress ─── */
.bar { height: 8px; background: var(--surface-2); border-radius: 99px; overflow: hidden; }
.bar-fill { width: 0; height: 100%; background: var(--accent); transition: width 0.5s ease; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; }
.stats div { display: flex; flex-direction: column; }
.stats b { font: 600 1rem var(--mono); }
.stats span { color: var(--muted); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; }

/* ─── Buttons ─── */
.row { display: flex; gap: 0.75rem; }
.btn { padding: 0.6rem 1.1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font: inherit; text-decoration: none; cursor: pointer; align-self: flex-start; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn-danger { color: var(--red); }

@media (max-width: 520px) {
  .stats { grid-template-columns: repeat(2, 1fr); }
  .poster { width: 80px; }
}
```

## `test/guards.test.js`

```javascript
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RateLimiter, isMagnet, validateTorrent } from '../src/guards.js'

describe('isMagnet', () => {
  it('accepts v1 and v2 magnet links', () => {
    assert.ok(isMagnet('magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel'))
    assert.ok(isMagnet('  magnet:?xt=urn:btmh:1220caf1e1c30e81cb361b9ee167c4aa64228a7fa4fa9f6105232b28ad099f3a302e  '))
  })

  it('rejects anything else', () => {
    for (const bad of ['', 'http://example.com', 'magnet:?xt=urn:btih:short', null, 42]) {
      assert.equal(isMagnet(bad), false)
    }
  })
})

describe('validateTorrent', () => {
  const limits = { maxSizeBytes: 1000, maxFiles: 2 }
  const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` }))

  it('passes a torrent within limits', () => {
    assert.deepEqual(validateTorrent({ size: 1000, files: files(2) }, limits), { ok: true })
  })

  it('rejects a torrent that is too large', () => {
    assert.match(validateTorrent({ size: 1001, files: files(1) }, limits).reason, /too large/)
  })

  it('rejects a torrent with too many files', () => {
    assert.match(validateTorrent({ size: 10, files: files(3) }, limits).reason, /too many files/)
  })
})

describe('RateLimiter', () => {
  it('allows `limit` hits per window, then blocks until the oldest expires', () => {
    let now = 0
    const limiter = new RateLimiter(2, 1000, () => now)

    limiter.hit('ip')
    now = 100
    limiter.hit('ip')
    assert.equal(limiter.check('ip').allowed, false)
    assert.equal(limiter.check('ip').retryAfterMs, 900)
    assert.equal(limiter.check('other-ip').allowed, true)

    now = 1001 // first hit has left the window
    assert.deepEqual(limiter.check('ip'), { allowed: true, remaining: 1 })
  })

  it('forgets keys whose hits have all expired', () => {
    let now = 0
    const limiter = new RateLimiter(1, 1000, () => now)
    limiter.hit('ip')
    now = 5000
    limiter.check('ip')
    assert.equal(limiter.hits.size, 0)
  })
})
```

## `test/stream.test.js`

```javascript
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRange } from '../src/stream.js'

describe('parseRange', () => {
  const size = 1000

  it('returns null when there is no header (send the whole file)', () => {
    assert.equal(parseRange(undefined, size), null)
  })

  it('parses a closed range', () => {
    assert.deepEqual(parseRange('bytes=0-99', size), { start: 0, end: 99 })
  })

  it('parses an open-ended range (resume from byte N)', () => {
    assert.deepEqual(parseRange('bytes=500-', size), { start: 500, end: 999 })
  })

  it('parses a suffix range (last N bytes)', () => {
    assert.deepEqual(parseRange('bytes=-200', size), { start: 800, end: 999 })
    assert.deepEqual(parseRange('bytes=-5000', size), { start: 0, end: 999 })
  })

  it('clamps an end past the file size', () => {
    assert.deepEqual(parseRange('bytes=900-5000', size), { start: 900, end: 999 })
  })

  it('flags ranges that start past the end as unsatisfiable', () => {
    assert.deepEqual(parseRange('bytes=1000-', size), { unsatisfiable: true })
    assert.deepEqual(parseRange('bytes=50-10', size), { unsatisfiable: true })
  })

  it('ignores malformed and multi-part ranges', () => {
    for (const header of ['bytes=-', 'items=0-10', 'bytes=0-10,20-30', 'garbage']) {
      assert.equal(parseRange(header, size), null)
    }
  })
})
```

## `test/tmdb.test.js`

```javascript
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseTorrentName } from '../src/tmdb.js'

describe('parseTorrentName', () => {
  const cases = [
    ['Dune.Part.Two.2024.1080p.WEBRip.x265', { title: 'Dune Part Two', year: '2024' }],
    ['The.Matrix.1999.REMASTERED.2160p.UHD.BluRay', { title: 'The Matrix', year: '1999' }],
    ['Breaking.Bad.S05E14.720p.HDTV.x264', { title: 'Breaking Bad', year: '' }],
    ['[SubsPlease] Frieren - Season 2 [1080p]', { title: 'Frieren', year: '' }],
    ['www.example.org - Big Buck Bunny (2008).mkv', { title: 'Big Buck Bunny', year: '2008' }],
    ['Sintel', { title: 'Sintel', year: '' }],
  ]

  for (const [input, expected] of cases) {
    it(`parses "${input}"`, () => assert.deepEqual(parseTorrentName(input), expected))
  }

  it('handles empty input', () => {
    assert.deepEqual(parseTorrentName(''), { title: '', year: '' })
    assert.deepEqual(parseTorrentName(null), { title: '', year: '' })
  })
})
```

## `.env.example`

```bash
# Copy to .env. Every value is optional; the defaults are shown.

PORT=3000
# Where the SQLite file and downloaded files live
DATA_DIR=data
# Set to true behind Nginx / Render / Railway so rate limits see the real client IP
TRUST_PROXY=false

# TMDB posters and plot summaries (free key: https://www.themoviedb.org/settings/api)
TMDB_API_KEY=

# Abuse limits
MAX_TORRENT_SIZE_GB=10
MAX_FILE_COUNT=20
MAX_CONCURRENT_SESSIONS=10
MAX_CONCURRENT_PER_IP=1
RATE_LIMIT_PER_IP=5
RATE_LIMIT_WINDOW_HOURS=24

# Engine
METADATA_TIMEOUT_SECONDS=30
STALL_TIMEOUT_SECONDS=60
MAX_STALL_RESTARTS=3

# Disk cleanup
FILE_RETENTION_MINUTES=30
GC_INTERVAL_MINUTES=5
```

## `Dockerfile`

```dockerfile
FROM node:24-slim
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY src ./src
COPY public ./public

ENV NODE_ENV=production DATA_DIR=/data
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
```

## `.dockerignore`

```text
node_modules
data
tmp
.env
.git
```

## `.gitignore`

```text
node_modules/
data/
tmp/
.env
instructions.md
PROJECT_ROADMAP.md
futurescope.md
```

## Left out of Part 2

- **`package-lock.json`** (3,667 lines): generated by npm.
- **`node_modules/`, `.git/`, `data/`:** installed dependencies, version history and runtime data (SQLite file, downloads).
- **`.env`:** may contain a real TMDB API key (a secret). `.env.example` shows every variable.
- **`public/favicon.svg`:** an image.
- **`README.md`:** fully covered in Part 1.
- **Local notes** (`PROJECT_ROADMAP.md`, `futurescope.md`, `torrent_CV_POINTERS.md`): gitignored or untracked. The first two are outdated (see the mismatch list in Part 1, §15), and the CV notes are covered in Part 1, §14.

---

Snapshot written on 2026-12-06. If the code changes, update Part 2.
