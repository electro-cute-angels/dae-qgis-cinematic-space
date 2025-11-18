const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');
const multer = require('multer');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATE_FILE = path.join(UPLOAD_DIR, 'canvas-state.json');
const LEGACY_STATE_FILE = path.join(__dirname, '..', 'data', 'canvas-state.json');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const safeName = file.originalname.replace(/[^a-z0-9.\-]/gi, '_');
    cb(null, `${uniqueSuffix}-${safeName}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 1024 * 1024 * 200 // 200MB limit to keep uploads reasonable
  }
});

// In-memory state shared across sessions. Render dynos reset state on restart.
const canvasState = {
  items: {}
};

let persistTimer = null;

function migrateLegacyStateFile() {
  if (fs.existsSync(STATE_FILE)) return;
  if (!fs.existsSync(LEGACY_STATE_FILE)) return;
  try {
    fs.copyFileSync(LEGACY_STATE_FILE, STATE_FILE);
    console.log('Migrated legacy canvas state to uploads/canvas-state.json');
  } catch (error) {
    console.error('Failed to migrate legacy state file:', error);
  }
}

function loadCanvasState() {
  migrateLegacyStateFile();
  if (!fs.existsSync(STATE_FILE)) return;
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.items) {
      canvasState.items = parsed.items;
    }
  } catch (error) {
    console.error('Failed to load canvas state:', error);
  }
}

function schedulePersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const payload = JSON.stringify(canvasState, null, 2);
    fs.promises.writeFile(STATE_FILE, payload).catch(error => {
      console.error('Failed to persist canvas state:', error);
    });
  }, 250);
}

loadCanvasState();

const POINTER_COLORS = ['#ffffff', '#d4d4d4', '#a3a3a3', '#737373', '#404040'];
const pointerAssignments = new Map();

function pickPointerColor(socketId) {
  const color = POINTER_COLORS[Math.floor(Math.random() * POINTER_COLORS.length)];
  pointerAssignments.set(socketId, color);
  return color;
}

function getOrderedItems() {
  return Object.values(canvasState.items).sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
}

function commitZOrder(ordered, { emit = true } = {}) {
  const patches = [];
  ordered.forEach((item, idx) => {
    const nextZ = idx + 1;
    if ((item.zIndex ?? 0) !== nextZ) {
      item.zIndex = nextZ;
      patches.push({ id: item.id, patch: { zIndex: nextZ } });
    }
  });

  if (!patches.length) {
    return false;
  }

  if (emit) {
    patches.forEach(({ id, patch }) => {
      io.emit('item-updated', { id, patch });
    });
  }

  schedulePersist();
  return true;
}

function adjustZOrder(targetId, mode) {
  const ordered = getOrderedItems();
  if (ordered.length < 2) return;

  const index = ordered.findIndex(item => item.id === targetId);
  if (index === -1) return;

  const [target] = ordered.splice(index, 1);

  let nextIndex = index;
  switch (mode) {
    case 'front':
      nextIndex = ordered.length;
      break;
    case 'back':
      nextIndex = 0;
      break;
    case 'forward':
      nextIndex = Math.min(index + 1, ordered.length);
      break;
    case 'backward':
      nextIndex = Math.max(index - 1, 0);
      break;
    default:
      nextIndex = index;
      break;
  }

  ordered.splice(nextIndex, 0, target);
  commitZOrder(ordered);
}

function normalizeZOrder() {
  commitZOrder(getOrderedItems(), { emit: false });
}

normalizeZOrder();

// Serve front-end assets and user uploads.
app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.json());

app.get('/healthz', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/strips', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'strips.html'));
});

app.get('/api/state', (_req, res) => {
  res.json(canvasState);
});

app.post('/api/upload', upload.single('media'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const isVideo = req.file.mimetype.startsWith('video/');
  const isImage = req.file.mimetype.startsWith('image/');

  if (!isVideo && !isImage) {
    fs.unlink(req.file.path, () => {
      res.status(400).json({ error: 'Only video and image files are supported' });
    });
    return;
  }

  const id = `item-${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const item = {
    id,
    type: isVideo ? 'video' : 'image',
    src: `/uploads/${req.file.filename}`,
    name: req.file.originalname,
    x: 100,
    y: 100,
    width: 320,
    height: 180,
    muted: true,
    zIndex: Object.keys(canvasState.items).length + 1
  };

  canvasState.items[id] = item;
  io.emit('item-added', item);
  schedulePersist();

  res.status(201).json({ item });
});

io.on('connection', socket => {
  const pointerColor = pickPointerColor(socket.id);
  socket.emit('pointer-self', { color: pointerColor });

  socket.emit('state-init', canvasState);

  socket.on('item-update', payload => {
    const { id, patch } = payload || {};
    const existing = canvasState.items[id];
    if (!existing) return;

    const updated = { ...existing, ...patch };
    canvasState.items[id] = updated;
    io.emit('item-updated', { id, patch });
    schedulePersist();
  });

  socket.on('item-remove', id => {
    if (!canvasState.items[id]) return;
    delete canvasState.items[id];
    io.emit('item-removed', id);
    schedulePersist();
  });

  socket.on('bring-to-front', id => adjustZOrder(id, 'front'));
  socket.on('bring-forward', id => adjustZOrder(id, 'forward'));
  socket.on('send-backward', id => adjustZOrder(id, 'backward'));
  socket.on('send-to-back', id => adjustZOrder(id, 'back'));

  socket.on('pointer-move', payload => {
    if (!payload || typeof payload !== 'object') return;
    const { x, y, visible = true } = payload;
    const message = {
      id: socket.id,
      visible: Boolean(visible),
      color: pointerColor
    };

    if (message.visible) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      message.x = Number(x);
      message.y = Number(y);
    }

    io.emit('pointer-update', message);
  });

  socket.on('disconnect', () => {
    io.emit('pointer-remove', socket.id);
    pointerAssignments.delete(socket.id);
  });
});

const DEFAULT_PORT = process.env.PORT || 3000;

function start(port = DEFAULT_PORT) {
  return server.listen(port, () => {
    console.log(`Server listening on port ${port}`);
  });
}

if (require.main === module) {
  start();
}

module.exports = {
  app,
  server,
  io,
  canvasState,
  start
};
