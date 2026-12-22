const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { server } = require('../server');

let baseUrl;
let wsUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      wsUrl = `ws://127.0.0.1:${port}/ws?name=TestUser`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('GET /health returns ok status', async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
});

test('REST API creates and moves a task', async () => {
  const createRes = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Test Task', columnId: 'todo' }),
  });
  assert.equal(createRes.status, 201);
  const { task } = await createRes.json();
  assert.equal(task.title, 'Test Task');

  const moveRes = await fetch(`${baseUrl}/api/tasks/${task.id}/move`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ columnId: 'done' }),
  });
  assert.equal(moveRes.status, 200);
  const moved = await moveRes.json();
  assert.equal(moved.task.columnId, 'done');
});

test('WebSocket connects, receives board:init, and broadcasts task:create', async () => {
  const ws = new WebSocket(wsUrl);

  const initMsg = await new Promise((resolve, reject) => {
    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString());
      if (parsed.event === 'board:init') resolve(parsed);
    });
    ws.on('error', reject);
  });

  assert.ok(Array.isArray(initMsg.payload.columns));
  assert.ok(Array.isArray(initMsg.payload.tasks));

  const createdPromise = new Promise((resolve) => {
    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString());
      if (parsed.event === 'task:created') resolve(parsed);
    });
  });

  ws.send(JSON.stringify({
    event: 'task:create',
    payload: { title: 'WS Created Task', columnId: 'todo' },
  }));

  const created = await createdPromise;
  assert.equal(created.payload.task.title, 'WS Created Task');
  ws.close();
});
