# torrex: CV Pointers

## Main entry (use these 3)

**torrex | Cloud BitTorrent Client** [Jul'26 - Dec'26]
*Developed a server-side torrent client that downloads in the cloud and serves files over plain HTTP, surviving crashes and dead peer swarms*

- Built a **two-phase ingestion pipeline** with a metadata-only **WebTorrent probe**, rejecting oversized or duplicate torrents before any download
- Engineered **crash recovery** by persisting sessions and **.torrent bytes in SQLite**, resuming interrupted downloads from verified pieces on disk
- Designed a **stall watchdog** tracking payload bytes over **60 s** windows, re-announcing for fresh peers while keeping already verified pieces

## Spare bullets (swap one in to match the role)

- Implemented **HTTP Range parsing** and **on-the-fly ZIP streaming**, enabling resumable downloads and video seeking without temporary archives
- Resolved **2 race conditions in WebTorrent 3** found on live swarms by isolating web seeds in the probe and guarding post-destroy callbacks
- Pushed live progress, speed and ETA over **WebSockets** every second, decoupling downloads from the browser so they continue after the tab closes
- Protected the API with a per-IP **sliding-window rate limiter**, concurrency caps and a **TTL disk garbage collector**, covered by **21 unit tests**

**Which to pick**

- **Backend or systems role:** keep the main 3.
- **Role that values debugging:** swap the watchdog bullet for the "2 race conditions" one. It is the strongest story for an interview.

## Why the bullets are written this way

- **Each bullet** goes: action verb → **component in bold** → the technique behind it → why it matters.
- **The 3 bullets tell a story:** what gets in (ingestion), staying alive (recovery), and recovering from bad peers (watchdog).
- **Bold marks** the component name or the one key number, not every technical word.
- **Each bullet is about 135–145 characters**, so it fits on one line.

## Where each number comes from

| Number | Source in the repo | How to explain it |
|---|---|---|
| **60 s** | `src/config.js`: `STALL_TIMEOUT_SECONDS` (default 60), `MAX_STALL_RESTARTS` (default 3) | If no new file data arrives for 60 s, the torrent is re-added to get fresh peers. Verified pieces are kept. After 3 retries it fails cleanly. |
| **2 race conditions** | README "Engineering notes"; fixes in `src/engine.js` | (1) Web-seed connections open before `metadata` fires, so destroying a rejected torrent crashed the process. Fix: the probe client runs with web seeds off. (2) A peer-timeout timer fired after destroy and read a null `client`. Fix: a guard on `Torrent.prototype._debug`. |
| **every second** | `server.js`: `setInterval(push, 1000)` | Each WebSocket gets a snapshot once a second. Closing the tab stops the feed, not the download. |
| **21 unit tests** | `npm test`: 21 tests in 5 suites, all passing | They cover Range parsing, the rate limiter, magnet validation, size and file-count limits, and the torrent-name parser. |

## Libraries vs. your own code

- **The libraries do this:**
  - WebTorrent: the BitTorrent protocol, DHT and trackers, piece hashing, and re-verifying pieces on disk.
  - archiver: the ZIP format.
  - Express, ws and multer: HTTP routing, WebSocket framing and file uploads.
  - helmet: security headers.
  - `node:sqlite`: the database engine.
- **You wrote this:**
  - the two-phase pipeline and duplicate detection
  - the session lifecycle and crash recovery
  - the stall watchdog
  - Range parsing
  - the sliding-window rate limiter and concurrency caps
  - the garbage collector
  - the WebSocket feed
  - the torrent-name parser
  - the WebTorrent race fixes

## Do not claim

- **TMDB posters:** never tested live, because TMDB is blocked on your network. Test it before you mention it.
- **Docker:** the Dockerfile has never been built.
- **Deployment, real users, scale, "production":** none of these are true.
- **Skills not to list because of this project:** PostgreSQL and Prisma (removed), React or TypeScript (the frontend is plain JS), Redis.

## Skills section

- **Languages:** JavaScript (Node.js), SQL, HTML, CSS
- **Libraries & Frameworks:** Express, WebTorrent, ws, multer, archiver, helmet
- **Databases:** SQLite
- **Concepts:** REST APIs, WebSockets, HTTP Range requests, BitTorrent, rate limiting, crash recovery, race-condition debugging, unit testing
- **Tools:** Git, npm, node:test

## Likely interview questions

1. **Why two WebTorrent clients?**
   WebTorrent opens web-seed connections before `metadata` fires, so destroying a rejected torrent at that point crashed the process. The probe client has web seeds off, which makes rejecting a torrent safe. The probe passes the full .torrent bytes to the download client, so metadata is never fetched twice.

2. **How do two parallel requests not both slip past the per-IP limit?**
   The limit check and the "pending" slot reservation run synchronously, before the first `await`. Node runs on a single thread, so no other request can run in between. The slot is released in a `finally` block.

3. **Why does the watchdog use `torrent.downloaded` instead of `torrent.received`?**
   A dead web seed keeps sending 5–9 byte protocol messages, and `received` counts those, so the watchdog never fired. `downloaded` counts only real file data. It is compared with the best value seen so far, so re-verifying pieces after a restart doesn't count as progress.

4. **How does the ZIP avoid using disk space?**
   archiver streams the ZIP straight into the HTTP response, file by file. It uses STORE mode (no compression), because video files are already compressed. No temporary file is written.

5. **What happens if the server crashes mid-download?**
   Each session row in SQLite has status `downloading` plus the .torrent bytes. On boot, those sessions are re-added to WebTorrent, which hash-checks the pieces on disk and fetches only what is missing. Tested by force-killing the server at 57%: it resumed from there and finished.
