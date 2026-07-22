Torrent Downloader
==================

Introduction
------------
Torrent Downloader is a high-performance, cloud-based torrent client built on Node.js and WebTorrent. It operates completely in the background, allowing users to submit magnet links or .torrent files to a remote server which handles the heavy lifting of peer-to-peer downloading.

Unlike traditional desktop clients, it is designed for deployment on remote Linux servers and features robust crash recovery, automated metadata retrieval, and on-the-fly zip compression for multi-file downloads.


Features
--------
*   Universal Input: Accepts both raw magnet links and uploaded .torrent files.
*   Metadata Integration: Automatically parses torrent titles and queries The Movie Database (TMDB) to fetch posters, ratings, and plot summaries before downloading.
*   Background Execution: Downloads continue entirely independently of the web browser. The server can be safely restarted without losing progress.
*   Crash Recovery: Integrates with PostgreSQL to persist active session states. In the event of a fatal server crash, all active downloads automatically resume upon reboot.
*   Stall Recovery System: Implements a three-tier recovery system (Soft Restarts, Endgame Assists, and Swarm Diagnostics) to prevent downloads from hanging at 99%.
*   Garbage Collection: Built-in disk management automatically sweeps abandoned and completed files after configurable grace periods.
*   Abuse Protection: Rate limiting and strict file-size constraints prevent server exhaustion.


Prerequisites
-------------
Before compiling or running the server, ensure your environment meets the following requirements:
*   Node.js (v18 or higher)
*   PostgreSQL (Local instance or cloud provider)


Installation
------------
Clone the repository to your server:
$ git clone https://github.com/subhajit210/torrent-client.git
$ cd torrent-client

Install the required Node.js dependencies:
$ npm install

Copy the environment template and configure your secrets:
$ cp .env.example .env

Open the `.env` file in your preferred editor. You must provide a valid `DATABASE_URL` pointing to your PostgreSQL instance. If you wish to enable poster generation, you must also provide a `TMDB_API_KEY`.

Initialize the database schema:
$ npx prisma migrate dev


Running
-------
To run the server in a development environment with hot-reloading:
$ npm run dev

To run the server in a production environment:
$ npm start

The server binds to port 3000 by default. Access the web interface by navigating to `http://localhost:3000` in your browser.


API Reference
-------------
The backend exposes a REST API for programmatic control.

*   POST /api/torrent
    Submit a magnet link. Returns metadata and a unique session ID.

*   POST /api/torrent/upload
    Submit a multipart/form-data request containing a .torrent file. Returns metadata and a session ID.

*   POST /api/torrent/start/:id
    Instructs the server to begin downloading the specified session ID in the background.

*   POST /api/torrent/cancel/:id
    Halts the torrent engine for the specified session and purges partial files from the disk.

*   GET /api/torrent/status/:id
    Returns real-time progress metrics (speed, peers, completion percentage).

*   GET /api/torrent/download/:id
    Streams the completed file directly to the client. Multi-file torrents are zipped on-the-fly.


Support and Contributing
------------------------
Please report bugs, crashes, and feature requests via the GitHub Issues tracker. 

When reporting issues, please include your Node.js version, operating system, and the terminal logs demonstrating the failure.

License
-------
Torrent Downloader is distributed under the terms of the MIT License.
