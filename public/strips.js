const stageEl = document.getElementById('strip-stage');
const template = document.getElementById('strip-template');

const socket = io({ transports: ['websocket'] });

const STRIP_COUNT = 4;
const state = {
  items: {}
};

function getVideoItems() {
  return Object.values(state.items).filter(item => item.type === 'video');
}

function createVideoElement(item) {
  const video = document.createElement('video');
  video.src = item.src;
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('aria-label', item.name);

  const ensurePlay = () => {
    const playResult = video.play();
    if (playResult && typeof playResult.then === 'function') {
      playResult.catch(() => {
        /* ignored: autoplay is best-effort */
      });
    }
  };

  video.addEventListener('loadeddata', ensurePlay, { once: true });
  ensurePlay();
  return video;
}

function setTrackDuration(track) {
  const width = track.scrollWidth;
  if (!width) return;
  const speed = 64; // pixels per second
  const duration = Math.max(width / speed, 25);
  track.style.setProperty('--duration', `${duration}s`);
}

function renderStrips() {
  const videos = getVideoItems();
  stageEl.innerHTML = '';

  if (videos.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'strip-empty';
    empty.textContent = 'Awaiting uploaded video clips';
    stageEl.append(empty);
    return;
  }

  const sliceCount = Math.min(STRIP_COUNT, Math.max(1, videos.length));

  const groups = Array.from({ length: sliceCount }, () => []);
  videos.forEach((item, index) => {
    groups[index % sliceCount].push(item);
  });

  groups.forEach((group, stripIndex) => {
    const fragment = template.content.firstElementChild.cloneNode(true);
    const track = fragment.querySelector('.strip-track');
    const direction = stripIndex % 2 === 0 ? 'forward' : 'reverse';
    track.dataset.direction = direction;

    const roster = group.length ? group : videos;
    for (let pass = 0; pass < 2; pass += 1) {
      roster.forEach(item => {
        const video = createVideoElement(item);
        track.append(video);
      });
    }

    stageEl.append(fragment);

    requestAnimationFrame(() => {
      setTrackDuration(track);
    });
  });
}

function applyPatch(id, patch) {
  const current = state.items[id];
  if (!current) return;
  state.items[id] = { ...current, ...patch };
  renderStrips();
}

socket.on('state-init', payload => {
  state.items = { ...(payload?.items || {}) };
  renderStrips();
});

socket.on('item-added', item => {
  state.items[item.id] = item;
  renderStrips();
});

socket.on('item-updated', ({ id, patch }) => {
  applyPatch(id, patch);
});

socket.on('item-removed', id => {
  delete state.items[id];
  renderStrips();
});

fetch('/api/state')
  .then(res => res.json())
  .then(data => {
    state.items = { ...(data?.items || {}) };
    renderStrips();
  })
  .catch(error => {
    console.error('Failed to load state for strips view', error);
  });

window.addEventListener('resize', () => {
  document.querySelectorAll('.strip-track').forEach(track => setTrackDuration(track));
});
