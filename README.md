# Collaborative Mosaic Studio

A lightweight Node.js web service that lets multiple users build a shared mosaic of uploaded videos and images in real time. Designed for easy deployment on [Render](https://render.com/).

## Features

- Drag-and-drop canvas with live position and size updates per tile
- Socket.IO-powered real-time collaboration across all connected clients
- Inline upload form supporting video (`video/*`) and image (`image/*`) assets
- Zoom controls plus shared cursor indicators to see collaborators' activity
- Layer controls to bring tiles forward/back or send to front/back, plus remove or mute videos
- Minimal chrome with a hideable toolbar and floating controls for uploads and zoom
- Alternate `/strips` view that stitches videos into endlessly scrolling strips
- Health check endpoint (`/healthz`) for Render readiness probes

> ⚠️ Both uploaded media and the live canvas state are stored under the `uploads/` directory (state lives in `uploads/canvas-state.json`). On Render free instances the disk resets on deploy or restart. For persistence, attach a [Persistent Disk](https://docs.render.com/persistent-disks) or plug in an external object store (e.g., S3) and adapt `src/server.js`.

## Getting Started Locally

### Prerequisites

- Node.js 18 or newer
- npm

### Installation

```bash
npm install
```

### Development

```bash
npm run dev
```

The app runs on `http://localhost:3000`. Nodemon will restart on server changes, and static assets reload in the browser.

### Production Mode

```bash
npm start
```

## Render Deployment Guide

1. **Create a new Web Service**
   - Repository: connect this project repo
   - Runtime: `Node`
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: pick according to expected traffic (the free tier works for testing)
2. **Environment Variables**
   - None required by default. Add `PORT` if you want to override Render’s provided port.
3. **Persistent Storage (Recommended)**
   - In Render dashboard, attach a Persistent Disk mounted at `/opt/render/project/src/uploads` so both media files and `uploads/canvas-state.json` survive deploys.
4. **Deployment**
   - Trigger deploy. Render will install dependencies and start the server using `npm start`.

## Project Structure

```
├── public
│   ├── app.js          # Front-end logic for canvas interactions
│   ├── index.html      # Minimal UI shell
│   └── styles.css      # Styling
├── src
│   └── server.js       # Express + Socket.IO backend
├── uploads             # Runtime upload directory (gitignored)
├── package.json
└── README.md
```

## API Overview

- `GET /api/state` — current in-memory canvas state
- `POST /api/upload` — upload a file (`multipart/form-data` with `media` field)
- WebSocket events
  - `state-init` (server → client): initial snapshot
   - `item-added`, `item-updated`, `item-removed` (bi-directional)
   - `bring-to-front`, `bring-forward`, `send-backward`, `send-to-back` (client → server)

## Future Improvements

- Persist state to a database or object store
- Authentication / per-user permissions
- Snapshot exports (images/video) of the current mosaic
- Support for text annotations or drawing tools

Enjoy building weird collaborative video collages!
