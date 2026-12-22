# Real-Time Feature Documentation — SyncBoard

## 1. Architecture Overview
SyncBoard uses a **three-tier real-time transport strategy** on a single Node.js + Express HTTP server:
1. **Primary:** Native WebSockets (`ws` at `/ws`) for full-duplex, low-latency bidirectional communication.
2. **Secondary Fallback:** Server-Sent Events (`GET /api/events`) for unidirectional server-to-client streaming, paired with REST endpoints for client-to-server mutations.
3. **Tertiary Fallback:** HTTP Polling (`GET /api/board` every 3 seconds) when both WebSockets and SSE are unavailable or blocked by a proxy.

## 2. Event Protocol
All WebSocket messages use JSON envelopes:
```json
{
  "event": "task:created",
  "payload": { ... },
  "timestamp": 1734840000000
}
```

### Server → Client Events
| Event | Payload | Description |
| :--- | :--- | :--- |
| `board:init` | `{ columns, tasks, activity, users }` | Sent immediately on connection to hydrate client state. |
| `task:created` | `{ task, activity }` | Broadcast when any collaborator creates a task. |
| `task:moved` | `{ task, activity }` | Broadcast when a task is dragged to another column. |
| `task:deleted` | `{ taskId, activity }` | Broadcast when a task is removed. |
| `presence:update` | `{ users }` | Broadcast whenever a WebSocket or SSE client connects/disconnects. |
| `pong` | `{ ts }` | Response to client `ping`. |

### Client → Server Events (WebSocket)
| Event | Payload | Description |
| :--- | :--- | :--- |
| `task:create` | `{ title, description, columnId, priority, assignee }` | Creates a new task and broadcasts `task:created`. |
| `task:move` | `{ taskId, columnId }` | Moves a task and broadcasts `task:moved`. |
| `task:delete` | `{ taskId }` | Deletes a task and broadcasts `task:deleted`. |
| `ping` | `{}` | Application-level keep-alive ping. |

## 3. Connection Management & Heartbeat
- **Server-side Heartbeat:** Every 15 seconds, the server sends a WebSocket `ping` frame to all connected clients. If a client fails to respond with `pong` before the next cycle, the server terminates the stale socket and broadcasts an updated `presence:update`.
- **SSE Keep-Alive:** The `/api/events` endpoint sends `: keep-alive\n\n` comments every 15 seconds to prevent idle proxy timeouts.
- **Exponential Backoff:** When a forced transport (`ws` or `sse`) disconnects, the client schedules reconnection with exponential backoff: `min(1000 * 2^attempts, 15000)` ms.

## 4. Fallback Mechanisms
In `auto` mode (`Auto (WS → SSE → Poll)`):
1. The client attempts to connect via WebSocket (`/ws`).
2. If WebSocket closes or fails to handshake, the client automatically degrades to **SSE** (`/api/events`).
3. If SSE encounters an error, the client automatically degrades to **HTTP Polling** (`GET /api/board` every 3s).
4. Client mutations (`task:create`, `task:move`, `task:delete`) automatically route over REST (`POST /api/tasks`, `PATCH /api/tasks/:id/move`, `DELETE /api/tasks/:id`) whenever WebSocket is not `OPEN`.
