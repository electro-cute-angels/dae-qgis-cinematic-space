const canvasEl = document.getElementById('canvas');
const canvasInnerEl = document.getElementById('canvas-inner');
const pointerLayerEl = document.getElementById('pointer-layer');
const toolbarHideBtn = document.getElementById('toolbar-hide');
const controlDrawerEl = document.getElementById('control-drawer');
const controlToggleBtn = document.getElementById('control-toggle');
const uploadForm = document.getElementById('upload-form');
const mediaInput = document.getElementById('media');
const selectedInfoEl = document.getElementById('selected-info');
const selectionDetailsEl = document.getElementById('selection-details');
const deleteSelectedBtn = document.getElementById('delete-selected');
const menuTemplate = document.getElementById('context-menu-template');
const zoomInBtn = document.getElementById('zoom-in');
const zoomOutBtn = document.getElementById('zoom-out');
const zoomResetBtn = document.getElementById('zoom-reset');
const zoomLevelEl = document.getElementById('zoom-level');

const socket = io({ transports: ['websocket'] });

const SCALE_STEP = 0.12;
const MIN_SCALE = 0.4;
const MAX_SCALE = 3;

const state = {
  items: {},
  selectedId: null,
  canvasScale: 1,
  remotePointers: {},
  pointerColor: '#38bdf8'
};

let dragSession = null;
let resizeSession = null;
let activeMenu = null;
let toastEl = null;
let uploadBusy = false;
let pointerEmitScheduled = false;
let pendingPointerPayload = null;
let toolbarVisible = !document.body.classList.contains('toolbar-hidden');

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function setCanvasScale(nextScale) {
  const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
  state.canvasScale = clamped;
  canvasInnerEl.style.transform = `scale(${clamped})`;
  updateZoomLabel();
  refreshPointerPositions();
}

function updateZoomLabel() {
  zoomLevelEl.textContent = `${Math.round(state.canvasScale * 100)}%`;
}

function refreshPointerPositions() {
  Object.entries(state.remotePointers).forEach(([id, pointer]) => {
    positionPointerElement(id, pointer);
  });
}

function positionPointerElement(id, pointer) {
  const element = pointerLayerEl.querySelector(`[data-pointer-id="${id}"]`);
  if (!element) return;
  const scale = state.canvasScale;
  element.style.transform = `translate(${pointer.x * scale}px, ${pointer.y * scale}px)`;
}

function ensurePointerElement(id, pointer) {
  let element = pointerLayerEl.querySelector(`[data-pointer-id="${id}"]`);
  if (!element) {
    element = document.createElement('div');
    element.className = 'remote-pointer';
    element.dataset.pointerId = id;

    const dot = document.createElement('div');
    dot.className = 'pointer-dot';
    element.appendChild(dot);

    pointerLayerEl.appendChild(element);
  }

  element.style.setProperty('--pointer-color', pointer.color);
  positionPointerElement(id, pointer);
}

function removePointerElement(id) {
  const element = pointerLayerEl.querySelector(`[data-pointer-id="${id}"]`);
  if (element) {
    element.remove();
  }
}

function schedulePointerEmit(payload) {
  pendingPointerPayload = payload;
  if (pointerEmitScheduled) return;
  pointerEmitScheduled = true;
  requestAnimationFrame(() => {
    pointerEmitScheduled = false;
    if (pendingPointerPayload) {
      socket.emit('pointer-move', pendingPointerPayload);
      pendingPointerPayload = null;
    }
  });
}

function handlePointerMove(event) {
  const coords = getCanvasCoordinates(event);
  schedulePointerEmit({ x: coords.x, y: coords.y, visible: true });
}

function handlePointerLeave() {
  schedulePointerEmit({ visible: false });
}

function handleCanvasWheel(event) {
  event.preventDefault();
  const direction = event.deltaY < 0 ? 1 : -1;
  setCanvasScale(state.canvasScale + direction * SCALE_STEP);
}

function getCanvasCoordinates(event) {
  const rect = canvasEl.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / state.canvasScale,
    y: (event.clientY - rect.top) / state.canvasScale
  };
}

function showToast(message) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => {
    toastEl.classList.remove('show');
  }, 2200);
}

function selectItem(id) {
  state.selectedId = id;
  updateSelectionInfo();
  [...canvasInnerEl.querySelectorAll('.media-item')].forEach(el => {
    el.classList.toggle('selected', el.dataset.id === id);
  });
}

function updateSelectionInfo() {
  const selected = state.items[state.selectedId];
  if (!selected) {
    if (selectionDetailsEl) {
      selectionDetailsEl.innerHTML = '<p>No media selected</p>';
    }
    if (deleteSelectedBtn) {
      deleteSelectedBtn.disabled = true;
    }
    return;
  }
  if (selectionDetailsEl) {
    selectionDetailsEl.innerHTML = `
      <p><strong>${selected.name}</strong></p>
      <p>${selected.type.toUpperCase()} — ${Math.round(selected.width)}×${Math.round(selected.height)} px</p>
      <p>Position: (${Math.round(selected.x)}, ${Math.round(selected.y)})</p>
    `;
  }
  if (deleteSelectedBtn) {
    deleteSelectedBtn.disabled = false;
  }
}

function createMediaElement(item) {
  const container = document.createElement('div');
  container.className = 'media-item';
  container.dataset.id = item.id;
  container.style.zIndex = item.zIndex ?? 0;

  const mediaEl = document.createElement(item.type === 'video' ? 'video' : 'img');
  mediaEl.src = item.src;
  if (item.type === 'video') {
    mediaEl.autoplay = true;
    mediaEl.loop = true;
    mediaEl.muted = item.muted ?? true;
    mediaEl.playsInline = true;
  }

  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'resize-handle';
  container.append(mediaEl, resizeHandle);

  container.addEventListener('pointerdown', event => {
    if (event.target === resizeHandle) return;
    event.preventDefault();
    beginDrag(event, container, item.id);
  });

  resizeHandle.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    beginResize(event, container, item.id);
  });

  container.addEventListener('dblclick', event => {
    event.preventDefault();
    if (item.type === 'video') {
      const toggled = !(state.items[item.id].muted ?? true);
      applyPatch(item.id, { muted: toggled });
      showToast(toggled ? 'Muted video' : 'Unmuted video');
    }
  });

  container.addEventListener('contextmenu', event => {
    event.preventDefault();
    openContextMenu(event.clientX, event.clientY, item.id);
  });

  return container;
}

function renderItem(item) {
  let element = canvasInnerEl.querySelector(`[data-id="${item.id}"]`);
  if (!element) {
    element = createMediaElement(item);
    canvasInnerEl.appendChild(element);
  }
  const mediaEl = element.querySelector('video, img');
  if (mediaEl && mediaEl.src !== window.location.origin + item.src && !mediaEl.src.endsWith(item.src)) {
    mediaEl.src = item.src;
  }
  if (item.type === 'video' && mediaEl instanceof HTMLVideoElement) {
    mediaEl.muted = item.muted ?? true;
    mediaEl.loop = true;
  }

  element.style.width = `${item.width}px`;
  element.style.height = `${item.height}px`;
  element.style.transform = `translate(${item.x}px, ${item.y}px)`;
  element.style.zIndex = item.zIndex ?? 0;
  element.classList.toggle('selected', state.selectedId === item.id);
}

function removeItem(id) {
  const element = canvasInnerEl.querySelector(`[data-id="${id}"]`);
  if (element) {
    element.remove();
  }
  if (state.selectedId === id) {
    state.selectedId = null;
    updateSelectionInfo();
  }
}

function applyPatch(id, patch, silent = false) {
  const current = state.items[id];
  if (!current) return;
  state.items[id] = { ...current, ...patch };
  renderItem(state.items[id]);
  if (!silent) {
    socket.emit('item-update', { id, patch });
  }
  updateSelectionInfo();
}

function bringToFront(id) {
  socket.emit('bring-to-front', id);
}

function bringForward(id) {
  socket.emit('bring-forward', id);
}

function sendBackward(id) {
  socket.emit('send-backward', id);
}

function sendToBack(id) {
  socket.emit('send-to-back', id);
}

function removeItemRemote(id) {
  socket.emit('item-remove', id);
}

function syncControlToggleState(open) {
  if (!controlToggleBtn) return;
  controlToggleBtn.classList.toggle('active', open);
  controlToggleBtn.setAttribute('aria-expanded', String(open));
}

function setToolbarVisibility(visible, { announce = false } = {}) {
  if (visible === toolbarVisible) return;
  toolbarVisible = visible;
  document.body.classList.toggle('toolbar-hidden', !visible);

  if (!visible && controlDrawerEl) {
    controlDrawerEl.hidden = true;
    syncControlToggleState(false);
  }

  if (announce) {
    showToast(visible ? 'Toolbar restored' : 'Toolbar hidden — press H to toggle');
  }
}

function beginDrag(event, element, id) {
  selectItem(id);
  element.setPointerCapture(event.pointerId);
  const item = state.items[id];
  const start = getCanvasCoordinates(event);
  dragSession = {
    id,
    startX: start.x,
    startY: start.y,
    originX: item.x,
    originY: item.y,
    pointerId: event.pointerId
  };

  element.addEventListener('pointermove', handleDragMove);
  element.addEventListener('pointerup', endDrag);
  element.addEventListener('pointercancel', endDrag);
}

function handleDragMove(event) {
  if (!dragSession || event.pointerId !== dragSession.pointerId) return;
  const pos = getCanvasCoordinates(event);
  const deltaX = pos.x - dragSession.startX;
  const deltaY = pos.y - dragSession.startY;
  const nextX = dragSession.originX + deltaX;
  const nextY = dragSession.originY + deltaY;
  applyPatch(dragSession.id, { x: nextX, y: nextY });
}

function endDrag(event) {
  if (!dragSession || event.pointerId !== dragSession.pointerId) return;
  const element = event.currentTarget;
  element.releasePointerCapture(event.pointerId);
  element.removeEventListener('pointermove', handleDragMove);
  element.removeEventListener('pointerup', endDrag);
  element.removeEventListener('pointercancel', endDrag);
  dragSession = null;
}

function beginResize(event, element, id) {
  selectItem(id);
  element.setPointerCapture(event.pointerId);
  const item = state.items[id];
  const start = getCanvasCoordinates(event);
  resizeSession = {
    id,
    startX: start.x,
    startY: start.y,
    originWidth: item.width,
    originHeight: item.height,
    pointerId: event.pointerId
  };

  element.addEventListener('pointermove', handleResizeMove);
  element.addEventListener('pointerup', endResize);
  element.addEventListener('pointercancel', endResize);
}

function handleResizeMove(event) {
  if (!resizeSession || event.pointerId !== resizeSession.pointerId) return;
  const pos = getCanvasCoordinates(event);
  const deltaX = pos.x - resizeSession.startX;
  const deltaY = pos.y - resizeSession.startY;
  const nextWidth = Math.max(64, resizeSession.originWidth + deltaX);
  const nextHeight = Math.max(64, resizeSession.originHeight + deltaY);
  applyPatch(resizeSession.id, { width: nextWidth, height: nextHeight });
}

function endResize(event) {
  if (!resizeSession || event.pointerId !== resizeSession.pointerId) return;
  const element = event.currentTarget;
  element.releasePointerCapture(event.pointerId);
  element.removeEventListener('pointermove', handleResizeMove);
  element.removeEventListener('pointerup', endResize);
  element.removeEventListener('pointercancel', endResize);
  resizeSession = null;
}

function openContextMenu(x, y, id) {
  closeContextMenu();
  selectItem(id);
  const menu = menuTemplate.content.firstElementChild.cloneNode(true);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.addEventListener('contextmenu', event => event.preventDefault());

  document.body.appendChild(menu);
  const item = state.items[id];
  const toggleBtn = menu.querySelector('[data-action="toggle-mute"]');
  const divider = menu.querySelector('.menu-divider');
  if (!item || item.type !== 'video') {
    if (toggleBtn) {
      toggleBtn.disabled = true;
      toggleBtn.style.display = 'none';
    }
    if (divider) {
      divider.style.display = 'none';
    }
  } else if (toggleBtn) {
    const muted = item.muted ?? true;
    toggleBtn.textContent = muted ? 'Enable sound' : 'Mute video';
  }

  const rect = menu.getBoundingClientRect();
  const overflowX = rect.right - window.innerWidth;
  const overflowY = rect.bottom - window.innerHeight;
  if (overflowX > 0) {
    menu.style.left = `${Math.max(8, x - overflowX)}px`;
  }
  if (overflowY > 0) {
    menu.style.top = `${Math.max(8, y - overflowY)}px`;
  }

  menu.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const action = button.dataset.action;
    if (!action) return;

    if (action === 'front') {
      bringToFront(id);
    }
    if (action === 'forward') {
      bringForward(id);
    }
    if (action === 'backward') {
      sendBackward(id);
    }
    if (action === 'back') {
      sendToBack(id);
    }
    if (action === 'remove') {
      removeItemRemote(id);
    }
    if (action === 'toggle-mute' && item?.type === 'video') {
      const muted = !(state.items[id].muted ?? true);
      applyPatch(id, { muted });
      showToast(muted ? 'Muted video' : 'Sound on');
    }

    closeContextMenu();
  });

  activeMenu = menu;
}

function closeContextMenu() {
  if (activeMenu) {
    activeMenu.remove();
    activeMenu = null;
  }
}

uploadForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (uploadBusy) return;
  const file = mediaInput.files?.[0];
  if (!file) {
    showToast('Select a video or image first.');
    return;
  }

  uploadBusy = true;
  uploadForm.classList.add('busy');

  try {
    const formData = new FormData();
    formData.append('media', file);
    const response = await fetch('/api/upload', {
      method: 'POST',
      body: formData
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || 'Upload failed');
    }
    mediaInput.value = '';
    showToast('Upload complete');
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Upload failed');
  } finally {
    uploadBusy = false;
    uploadForm.classList.remove('busy');
  }
});

socket.on('connect', () => {
  showToast('Connected to shared canvas');
});

socket.on('pointer-self', payload => {
  if (payload?.color) {
    state.pointerColor = payload.color;
  }
});

socket.on('disconnect', () => {
  showToast('Disconnected — attempting to reconnect');
});

socket.on('pointer-update', payload => {
  if (!payload || typeof payload !== 'object') return;
  const { id, x, y, visible = true, color } = payload;
  if (!id || id === socket.id) return;

  if (!visible) {
    delete state.remotePointers[id];
    removePointerElement(id);
    return;
  }

  const pointer = {
    x: typeof x === 'number' ? x : 0,
    y: typeof y === 'number' ? y : 0,
    color: color || '#fbbf24'
  };
  state.remotePointers[id] = pointer;
  ensurePointerElement(id, pointer);
});

socket.on('pointer-remove', id => {
  if (!id || id === socket.id) return;
  delete state.remotePointers[id];
  removePointerElement(id);
});

socket.on('state-init', incomingState => {
  state.items = { ...incomingState.items };
  renderAll();
});

socket.on('item-added', item => {
  state.items[item.id] = item;
  renderItem(item);
  showToast(`${item.name} joined the mosaic`);
});

socket.on('item-updated', ({ id, patch }) => {
  if (!state.items[id]) return;
  applyPatch(id, patch, true);
});

socket.on('item-removed', id => {
  delete state.items[id];
  removeItem(id);
  showToast('Item removed');
});

function renderAll() {
  canvasInnerEl.innerHTML = '';
  Object.values(state.items).forEach(item => {
    renderItem(item);
  });
  updateSelectionInfo();
}

window.addEventListener('click', () => closeContextMenu());
window.addEventListener('contextmenu', () => closeContextMenu());
window.addEventListener('resize', () => closeContextMenu());

document.addEventListener('pointerdown', () => closeContextMenu());

canvasInnerEl.addEventListener('click', event => {
  const target = event.target.closest('.media-item');
  if (!target) {
    state.selectedId = null;
    updateSelectionInfo();
    [...canvasInnerEl.querySelectorAll('.media-item')].forEach(el => el.classList.remove('selected'));
    return;
  }
  selectItem(target.dataset.id);
});

fetch('/api/state')
  .then(res => res.json())
  .then(data => {
    state.items = { ...data.items };
    renderAll();
  })
  .catch(error => {
    console.error('Failed to fetch initial state', error);
  });

if (deleteSelectedBtn) {
  deleteSelectedBtn.addEventListener('click', () => {
    if (!state.selectedId) return;
    removeItemRemote(state.selectedId);
  });
}

if (controlToggleBtn && controlDrawerEl) {
  controlToggleBtn.addEventListener('click', event => {
    event.stopPropagation();
    closeContextMenu();
    const willOpen = controlDrawerEl.hidden;
    controlDrawerEl.hidden = !willOpen;
    syncControlToggleState(willOpen);
  });
}

document.addEventListener('click', event => {
  if (!controlDrawerEl || controlDrawerEl.hidden) return;
  if (controlDrawerEl.contains(event.target)) return;
  if (controlToggleBtn && controlToggleBtn.contains(event.target)) return;
  controlDrawerEl.hidden = true;
  syncControlToggleState(false);
});

if (toolbarHideBtn) {
  toolbarHideBtn.addEventListener('click', () => {
    setToolbarVisibility(false, { announce: true });
  });
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  const tag = target?.tagName?.toLowerCase();
  if (target?.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select') {
    return;
  }
  if (event.key === 'Escape' && controlDrawerEl && !controlDrawerEl.hidden) {
    controlDrawerEl.hidden = true;
    syncControlToggleState(false);
    return;
  }
  if (event.key?.toLowerCase() === 'h') {
    event.preventDefault();
    setToolbarVisibility(!toolbarVisible, { announce: true });
  }
});

syncControlToggleState(controlDrawerEl ? !controlDrawerEl.hidden : false);

zoomInBtn.addEventListener('click', () => setCanvasScale(state.canvasScale + SCALE_STEP));
zoomOutBtn.addEventListener('click', () => setCanvasScale(state.canvasScale - SCALE_STEP));
zoomResetBtn.addEventListener('click', () => setCanvasScale(1));
canvasEl.addEventListener('wheel', handleCanvasWheel, { passive: false });
canvasEl.addEventListener('pointermove', handlePointerMove);
canvasEl.addEventListener('pointerleave', handlePointerLeave);

setCanvasScale(1);
