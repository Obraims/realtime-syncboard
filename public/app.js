(() => {
  const userName = `User-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];
  const userColor = palette[Math.floor(Math.random() * palette.length)];

  let state = { columns: [], tasks: [], activity: [], users: [] };
  let mode = 'auto'; // 'auto' | 'ws' | 'sse' | 'poll'
  let activeTransport = null; // 'ws' | 'sse' | 'poll'
  let ws = null;
  let sse = null;
  let pollTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const transportSelect = document.getElementById('transportSelect');
  const presenceBar = document.getElementById('presenceBar');
  const kanbanBoard = document.getElementById('kanbanBoard');
  const activityList = document.getElementById('activityList');
  const connectionLog = document.getElementById('connectionLog');
  const toastContainer = document.getElementById('toastContainer');
  const newTaskForm = document.getElementById('newTaskForm');

  function logConnection(msg) {
    const li = document.createElement('li');
    li.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    connectionLog.prepend(li);
    if (connectionLog.children.length > 30) {
      connectionLog.removeChild(connectionLog.lastChild);
    }
  }

  function showToast(msg) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = msg;
    toastContainer.appendChild(div);
    setTimeout(() => div.remove(), 3500);
  }

  function setStatus(status, label) {
    statusDot.className = `dot ${status}`;
    statusText.textContent = label;
  }

  function cleanupConnections() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
    if (sse) {
      sse.close();
      sse = null;
    }
  }

  function handleEvent(event, payload) {
    switch (event) {
      case 'board:init':
        state = payload;
        renderAll();
        break;
      case 'task:created':
        if (!state.tasks.some((t) => t.id === payload.task.id)) {
          state.tasks.push(payload.task);
        }
        if (payload.activity) state.activity.unshift(payload.activity);
        renderBoard();
        renderActivity();
        showToast(`New task: ${payload.task.title}`);
        break;
      case 'task:moved': {
        const idx = state.tasks.findIndex((t) => t.id === payload.task.id);
        if (idx !== -1) state.tasks[idx] = payload.task;
        if (payload.activity) state.activity.unshift(payload.activity);
        renderBoard();
        renderActivity();
        showToast(`Moved "${payload.task.title}"`);
        break;
      }
      case 'task:deleted':
        state.tasks = state.tasks.filter((t) => t.id !== payload.taskId);
        if (payload.activity) state.activity.unshift(payload.activity);
        renderBoard();
        renderActivity();
        showToast('Task deleted');
        break;
      case 'presence:update':
        state.users = payload.users || [];
        renderPresence();
        break;
      default:
        break;
    }
  }

  // --- Transport 1: WebSocket ---
  function connectWebSocket() {
    cleanupConnections();
    activeTransport = 'ws';
    setStatus('fallback', 'Connecting WebSocket...');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?name=${encodeURIComponent(userName)}&color=${encodeURIComponent(userColor)}`;

    ws = new WebSocket(url);

    ws.onopen = () => {
      reconnectAttempts = 0;
      setStatus('connected', 'Live · WebSocket');
      logConnection('Connected via WebSocket');
    };

    ws.onmessage = (e) => {
      try {
        const { event, payload } = JSON.parse(e.data);
        handleEvent(event, payload);
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onerror = () => {
      logConnection('WebSocket error encountered');
    };

    ws.onclose = () => {
      setStatus('disconnected', 'Disconnected');
      logConnection('WebSocket closed');
      if (mode === 'auto') {
        logConnection('Falling back to Server-Sent Events (SSE)...');
        connectSSE();
      } else if (mode === 'ws') {
        scheduleReconnect(connectWebSocket);
      }
    };
  }

  // --- Transport 2: Server-Sent Events (SSE) ---
  function connectSSE() {
    cleanupConnections();
    activeTransport = 'sse';
    setStatus('fallback', 'Connecting SSE...');
    const url = `/api/events?name=${encodeURIComponent(userName)}&color=${encodeURIComponent(userColor)}`;
    sse = new EventSource(url);

    sse.onopen = () => {
      reconnectAttempts = 0;
      setStatus('fallback', 'Live · SSE Fallback');
      logConnection('Connected via Server-Sent Events (SSE)');
    };

    ['board:init', 'task:created', 'task:moved', 'task:deleted', 'presence:update'].forEach((evt) => {
      sse.addEventListener(evt, (e) => {
        try {
          handleEvent(evt, JSON.parse(e.data));
        } catch {
          // Ignore malformed frames
        }
      });
    });

    sse.onerror = () => {
      logConnection('SSE connection lost');
      sse.close();
      if (mode === 'auto') {
        logConnection('Falling back to HTTP Polling...');
        connectPolling();
      } else if (mode === 'sse') {
        scheduleReconnect(connectSSE);
      }
    };
  }

  // --- Transport 3: HTTP Polling Fallback ---
  function connectPolling() {
    cleanupConnections();
    activeTransport = 'poll';
    setStatus('fallback', 'Live · HTTP Polling');
    logConnection('Using HTTP Polling fallback (every 3s)');

    const fetchBoard = async () => {
      try {
        const res = await fetch('/api/board');
        if (!res.ok) throw new Error('HTTP error');
        const data = await res.json();
        state = data;
        renderAll();
      } catch {
        setStatus('disconnected', 'Offline');
        logConnection('HTTP Poll failed');
      }
    };

    fetchBoard();
    pollTimer = setInterval(fetchBoard, 3000);
  }

  function scheduleReconnect(fn) {
    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 15000);
    reconnectAttempts += 1;
    logConnection(`Reconnecting in ${Math.round(delay / 1000)}s...`);
    reconnectTimer = setTimeout(fn, delay);
  }

  function startConnection() {
    if (mode === 'ws' || mode === 'auto') connectWebSocket();
    else if (mode === 'sse') connectSSE();
    else connectPolling();
  }

  // --- Mutations (WebSocket if open, otherwise REST API) ---
  async function sendAction(wsEvent, wsPayload, restFn) {
    if (activeTransport === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event: wsEvent, payload: wsPayload }));
    } else {
      await restFn();
    }
  }

  newTaskForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const titleEl = document.getElementById('taskTitle');
    const descEl = document.getElementById('taskDesc');
    const prioEl = document.getElementById('taskPriority');

    const payload = {
      title: titleEl.value.trim(),
      description: descEl.value.trim(),
      priority: prioEl.value,
      columnId: 'todo',
      assignee: userName,
      actor: userName,
    };

    if (!payload.title) return;

    await sendAction('task:create', payload, () =>
      fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    );

    titleEl.value = '';
    descEl.value = '';
  });

  transportSelect.addEventListener('change', (e) => {
    mode = e.target.value;
    reconnectAttempts = 0;
    logConnection(`Switched transport mode to: ${mode}`);
    startConnection();
  });

  // --- Rendering ---
  function renderPresence() {
    presenceBar.innerHTML = '';
    (state.users || []).forEach((u) => {
      const div = document.createElement('div');
      div.className = 'avatar';
      div.style.background = u.color || '#3b82f6';
      div.title = `${u.name} (${u.transport.toUpperCase()})`;
      div.textContent = u.name.slice(0, 2).toUpperCase();
      presenceBar.appendChild(div);
    });
  }

  function renderActivity() {
    activityList.innerHTML = '';
    (state.activity || []).slice(0, 20).forEach((item) => {
      const li = document.createElement('li');
      li.innerHTML = `<strong>${escapeHtml(item.actor)}</strong> ${escapeHtml(item.message)}`;
      activityList.appendChild(li);
    });
  }

  function renderBoard() {
    kanbanBoard.innerHTML = '';
    (state.columns || []).forEach((col) => {
      const colTasks = (state.tasks || []).filter((t) => t.columnId === col.id);
      const colEl = document.createElement('div');
      colEl.className = 'column';
      colEl.dataset.columnId = col.id;

      colEl.innerHTML = `
        <div class="column-header">
          <span>${escapeHtml(col.title)}</span>
          <span class="count">${colTasks.length}</span>
        </div>
      `;

      colEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        colEl.classList.add('drag-over');
      });

      colEl.addEventListener('dragleave', () => {
        colEl.classList.remove('drag-over');
      });

      colEl.addEventListener('drop', async (e) => {
        e.preventDefault();
        colEl.classList.remove('drag-over');
        const taskId = e.dataTransfer.getData('text/plain');
        if (!taskId) return;
        await sendAction(
          'task:move',
          { taskId, columnId: col.id },
          () =>
            fetch(`/api/tasks/${encodeURIComponent(taskId)}/move`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ columnId: col.id, actor: userName }),
            })
        );
      });

      colTasks.forEach((task) => {
        const card = document.createElement('div');
        card.className = 'task-card';
        card.draggable = true;
        card.dataset.taskId = task.id;

        card.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('text/plain', task.id);
        });

        card.innerHTML = `
          <div class="task-top">
            <span class="task-title">${escapeHtml(task.title)}</span>
            <button class="delete-btn" title="Delete task">✕</button>
          </div>
          ${task.description ? `<p class="task-desc">${escapeHtml(task.description)}</p>` : ''}
          <div class="task-meta">
            <span class="priority ${escapeHtml(task.priority)}">${escapeHtml(task.priority)}</span>
            <span>${escapeHtml(task.assignee || 'Unassigned')}</span>
          </div>
        `;

        card.querySelector('.delete-btn').addEventListener('click', async () => {
          await sendAction(
            'task:delete',
            { taskId: task.id },
            () => fetch(`/api/tasks/${encodeURIComponent(task.id)}?actor=${encodeURIComponent(userName)}`, { method: 'DELETE' })
          );
        });

        colEl.appendChild(card);
      });

      kanbanBoard.appendChild(colEl);
    });
  }

  function renderAll() {
    renderBoard();
    renderActivity();
    renderPresence();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  startConnection();
})();
