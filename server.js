const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- In-memory application state ---
const state = {
  columns: [
    { id: 'todo', title: 'To Do' },
    { id: 'in-progress', title: 'In Progress' },
    { id: 'review', title: 'Review' },
    { id: 'done', title: 'Done' },
  ],
  tasks: [
    {
      id: 't-1',
      title: 'Design WebSocket event protocol',
      description: 'Define JSON schemas for task:create, task:move, and presence:update.',
      columnId: 'done',
      priority: 'high',
      assignee: 'Alex',
      updatedAt: Date.now() - 3600000,
    },
    {
      id: 't-2',
      title: 'Implement SSE & HTTP polling fallback',
      description: 'Ensure automatic degradation when WebSocket handshake fails.',
      columnId: 'in-progress',
      priority: 'high',
      assignee: 'Sam',
      updatedAt: Date.now() - 1800000,
    },
    {
      id: 't-3',
      title: 'Add live toast notifications',
      description: 'Notify collaborators when cards are created, moved, or deleted.',
      columnId: 'todo',
      priority: 'medium',
      assignee: 'Jordan',
      updatedAt: Date.now() - 600000,
    },
  ],
  activity: [],
};

// Connected clients
const wsClients = new Map(); // ws -> { id, name, color, isAlive }
const sseClients = new Map(); // id -> { res, name, color }

function recordActivity(message, actor = 'System') {
  const entry = {
    id: crypto.randomUUID(),
    message,
    actor,
    timestamp: Date.now(),
  };
  state.activity.unshift(entry);
  if (state.activity.length > 50) state.activity.pop();
  return entry;
}

function getPresenceList() {
  const users = [];
  for (const client of wsClients.values()) {
    users.push({ id: client.id, name: client.name, color: client.color, transport: 'ws' });
  }
  for (const [id, client] of sseClients.entries()) {
    users.push({ id, name: client.name, color: client.color, transport: 'sse' });
  }
  return users;
}

function broadcast(event, payload, excludeWs = null) {
  const message = JSON.stringify({ event, payload, timestamp: Date.now() });

  // 1. Broadcast to WebSocket clients
  for (const [ws] of wsClients.entries()) {
    if (ws !== excludeWs && ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }

  // 2. Broadcast to SSE clients
  const sseFrame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [id, client] of sseClients.entries()) {
    try {
      client.res.write(sseFrame);
    } catch {
      sseClients.delete(id);
    }
  }
}

function broadcastPresence() {
  broadcast('presence:update', { users: getPresenceList() });
}

// --- REST API (also serves as HTTP polling & mutation fallback) ---
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    wsClients: wsClients.size,
    sseClients: sseClients.size,
    uptime: process.uptime(),
  });
});

app.get('/api/board', (_req, res) => {
  res.json({
    columns: state.columns,
    tasks: state.tasks,
    activity: state.activity,
    users: getPresenceList(),
  });
});

app.post('/api/tasks', (req, res) => {
  const { title, description = '', columnId = 'todo', priority = 'medium', assignee = 'Unassigned', actor = 'REST User' } = req.body || {};
  if (!title || typeof title !== 'string') {
    return res.status(400).json({ error: 'Task title is required' });
  }
  const task = {
    id: `t-${crypto.randomUUID().slice(0, 8)}`,
    title: title.trim(),
    description: String(description).trim(),
    columnId,
    priority,
    assignee,
    updatedAt: Date.now(),
  };
  state.tasks.push(task);
  const activity = recordActivity(`created "${task.title}"`, actor);
  broadcast('task:created', { task, activity });
  res.status(201).json({ task, activity });
});

app.patch('/api/tasks/:id/move', (req, res) => {
  const { id } = req.params;
  const { columnId, actor = 'REST User' } = req.body || {};
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (!state.columns.some((c) => c.id === columnId)) {
    return res.status(400).json({ error: 'Invalid columnId' });
  }
  const prevCol = state.columns.find((c) => c.id === task.columnId)?.title || task.columnId;
  const nextCol = state.columns.find((c) => c.id === columnId)?.title || columnId;
  task.columnId = columnId;
  task.updatedAt = Date.now();
  const activity = recordActivity(`moved "${task.title}" from ${prevCol} to ${nextCol}`, actor);
  broadcast('task:moved', { task, activity });
  res.json({ task, activity });
});

app.delete('/api/tasks/:id', (req, res) => {
  const { id } = req.params;
  const actor = req.query.actor || 'REST User';
  const index = state.tasks.findIndex((t) => t.id === id);
  if (index === -1) return res.status(404).json({ error: 'Task not found' });
  const [removed] = state.tasks.splice(index, 1);
  const activity = recordActivity(`deleted "${removed.title}"`, actor);
  broadcast('task:deleted', { taskId: id, activity });
  res.json({ deleted: id, activity });
});

// --- Server-Sent Events (SSE) endpoint ---
app.get('/api/events', (req, res) => {
  const id = crypto.randomUUID();
  const name = req.query.name || `Guest-${id.slice(0, 4)}`;
  const color = req.query.color || '#3b82f6';

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  sseClients.set(id, { res, name, color });

  // Send initial state
  res.write(`event: board:init\ndata: ${JSON.stringify({
    columns: state.columns,
    tasks: state.tasks,
    activity: state.activity,
    users: getPresenceList(),
  })}\n\n`);

  broadcastPresence();

  const keepAlive = setInterval(() => {
    res.write(': keep-alive\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(id);
    broadcastPresence();
  });
});

// --- HTTP + WebSocket Server ---
const server = http.createServer(app);
let wss = null;

if (!process.env.VERCEL) {
  wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const id = crypto.randomUUID();
  const name = url.searchParams.get('name') || `User-${id.slice(0, 4)}`;
  const color = url.searchParams.get('color') || '#10b981';

  wsClients.set(ws, { id, name, color, isAlive: true });

  // Send initial board state
  ws.send(JSON.stringify({
    event: 'board:init',
    payload: {
      columns: state.columns,
      tasks: state.tasks,
      activity: state.activity,
      users: getPresenceList(),
    },
    timestamp: Date.now(),
  }));

  broadcastPresence();

  ws.on('pong', () => {
    const client = wsClients.get(ws);
    if (client) client.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      ws.send(JSON.stringify({ event: 'error', payload: { message: 'Invalid JSON' } }));
      return;
    }

    const client = wsClients.get(ws);
    const actor = client ? client.name : 'Unknown';
    const { event, payload = {} } = msg;

    switch (event) {
      case 'ping':
        ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
        break;

      case 'task:create': {
        if (!payload.title) return;
        const task = {
          id: `t-${crypto.randomUUID().slice(0, 8)}`,
          title: String(payload.title).trim(),
          description: String(payload.description || '').trim(),
          columnId: payload.columnId || 'todo',
          priority: payload.priority || 'medium',
          assignee: payload.assignee || actor,
          updatedAt: Date.now(),
        };
        state.tasks.push(task);
        const activity = recordActivity(`created "${task.title}"`, actor);
        broadcast('task:created', { task, activity });
        break;
      }

      case 'task:move': {
        const task = state.tasks.find((t) => t.id === payload.taskId);
        if (!task || !state.columns.some((c) => c.id === payload.columnId)) return;
        const prevCol = state.columns.find((c) => c.id === task.columnId)?.title || task.columnId;
        const nextCol = state.columns.find((c) => c.id === payload.columnId)?.title || payload.columnId;
        task.columnId = payload.columnId;
        task.updatedAt = Date.now();
        const activity = recordActivity(`moved "${task.title}" from ${prevCol} to ${nextCol}`, actor);
        broadcast('task:moved', { task, activity });
        break;
      }

      case 'task:delete': {
        const index = state.tasks.findIndex((t) => t.id === payload.taskId);
        if (index === -1) return;
        const [removed] = state.tasks.splice(index, 1);
        const activity = recordActivity(`deleted "${removed.title}"`, actor);
        broadcast('task:deleted', { taskId: payload.taskId, activity });
        break;
      }

      default:
        ws.send(JSON.stringify({ event: 'error', payload: { message: `Unknown event: ${event}` } }));
    }
  });

  ws.on('close', () => {
    wsClients.delete(ws);
    broadcastPresence();
  });
});

// Heartbeat interval to detect & terminate dead WebSocket connections
const heartbeatInterval = setInterval(() => {
  for (const [ws, client] of wsClients.entries()) {
    if (!client.isAlive) {
      wsClients.delete(ws);
      ws.terminate();
      broadcastPresence();
      continue;
    }
    client.isAlive = false;
    ws.ping();
  }
}, 15000);

  wss.on('close', () => clearInterval(heartbeatInterval));
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`SyncBoard server running on http://localhost:${PORT}`);
  });
}

app.server = server;
app.state = state;

module.exports = app;
