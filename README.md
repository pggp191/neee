# neee

A minimalist full-stack notes board used to demonstrate a working Cloud Agent
development environment.

- **client/** — Vite + React single-page app (dev server on port `5173`)
- **server/** — Express REST API with an in-memory store (port `3001`)

The repo is an npm workspace, so a single `npm install` at the root installs
both packages.

## Prerequisites

- Node.js >= 20 (developed against Node 22)
- npm >= 10

## Getting started

```bash
npm install        # installs client + server workspaces
npm run dev:api    # start the API on http://localhost:3001
npm run dev:web    # start the web app on http://localhost:5173
```

Open http://localhost:5173. The Vite dev server proxies `/api/*` requests to the
Express server, so you only need to browse to the web port.

## Useful commands

| Command | Description |
| --- | --- |
| `npm install` | Install all workspace dependencies |
| `npm run dev:api` | Run the Express API with file watching |
| `npm run dev:web` | Run the Vite dev server |
| `npm test` | Run the server test suite (`node --test`) |
| `npm run build` | Build the client for production |

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/notes` | List notes |
| `POST` | `/api/notes` | Create a note (`{ text, color }`) |
| `DELETE` | `/api/notes/:id` | Delete a note |

## Cloud Agent environment

`.cursor/environment.json` installs dependencies with `npm install` and runs the
API and web dev servers as two persistent terminals (`api` and `web`), exposing
ports `5173` and `3001`.
