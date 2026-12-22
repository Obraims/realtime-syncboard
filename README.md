# SyncBoard — Real-Time Collaborative Kanban

A full-stack real-time collaborative Kanban board built with **Node.js**, **Express**, **WebSockets (`ws`)**, **Server-Sent Events (SSE)**, and **HTTP Polling fallback**.

## Features
- **Live Collaboration:** Create, drag-and-drop, and delete tasks across columns with instant sync across all connected clients.
- **Live Presence & Notifications:** See active collaborators with transport badges and receive toast notifications + live activity feed updates.
- **Connection Management:** Server-side WebSocket heartbeat (`ping`/`pong` every 15s), SSE keep-alive, and exponential backoff reconnection.
- **Automatic Fallback:** Gracefully degrades from `WebSocket` → `Server-Sent Events (SSE)` → `HTTP Polling`, and lets you test each transport live from the top-right selector.

## Quick Start
```bash
npm install
npm start
```
Open `http://localhost:3000` in two browser tabs to see real-time sync in action.

## Running Tests
```bash
npm test
```

## Documentation
See [REALTIME_DOCS.md](./REALTIME_DOCS.md) for the full event protocol, heartbeat, and fallback architecture.
