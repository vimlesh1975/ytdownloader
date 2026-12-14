const urlInput = document.getElementById('url-input');
const inspectForm = document.getElementById('inspect-form');
const inspectBtn = document.getElementById('inspect-btn');
const pasteBtn = document.getElementById('paste-btn');
const inspectError = document.getElementById('inspect-error');
const previewSection = document.getElementById('preview-section');
const jobsList = document.getElementById('jobs-list');
const jobsCount = document.getElementById('jobs-count');
const clearBtn = document.getElementById('clear-btn');
const downloadsPathEl = document.getElementById('downloads-path');
const ytdlpStatusEl = document.getElementById('ytdlp-status');
const ffmpegStatusEl = document.getElementById('ffmpeg-status');

const state = {
  jobs: [],
  filter: 'all',
  inspected: null,
  audioOnly: false,
  quality: 'best',
  container: 'mp4',
  selectedEntryIds: new Set(),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function showError(msg) {
  if (!msg) {
    inspectError.classList.add('hidden');
    inspectError.textContent = '';
    return;
  }
  inspectError.textContent = msg;
  inspectError.classList.remove('hidden');
}

async function checkHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    downloadsPathEl.textContent = `Save location: ${data.downloadsDir}`;

    if (data.ytdlpVersion) {
      ytdlpStatusEl.textContent = `yt-dlp: ${data.ytdlpVersion}`;
      ytdlpStatusEl.className = 'pill pill-ok';
    } else {
      ytdlpStatusEl.textContent = 'yt-dlp: missing';
      ytdlpStatusEl.className = 'pill pill-err';
    }

    if (data.ffmpegVersion) {
      ffmpegStatusEl.textContent = 'ffmpeg: ready';
      ffmpegStatusEl.className = 'pill pill-ok';
    } else {
      ffmpegStatusEl.textContent = 'ffmpeg: missing';
      ffmpegStatusEl.className = 'pill pill-err';
    }
  } catch {
    ytdlpStatusEl.textContent = 'server: offline';
    ytdlpStatusEl.className = 'pill pill-err';
  }
}

function getQualityOptions(heights = []) {
  const options = [{ value: 'best', label: 'Best Available' }];
  for (const h of heights) {
    const tag = h >= 2160 ? ' (4K)' : h === 1440 ? ' (2K)' : h === 1080 ? ' (Full HD)' : h === 720 ? ' (HD)' : '';
    options.push({ value: `${h}p`, label: `${h}p${tag}` });
  }
  return options;
}

function renderFormatControls() {
  const heights = state.inspected?.heights || [2160, 1440, 1080, 720, 480, 360];
  const qualityOpts = getQualityOptions(heights);
  const containers = state.audioOnly ? ['mp3', 'm4a', 'opus', 'wav', 'flac'] : ['mp4', 'webm', 'mkv'];

  if (!containers.includes(state.container)) {
    state.container = containers[0];
  }

  return `
    <div class="options-grid">
      <div class="field">
        <label>Type</label>
        <div class="segmented">
          <button type="button" class="${!state.audioOnly ? 'active' : ''}" data-mode="video">Video</button>
          <button type="button" class="${state.audioOnly ? 'active' : ''}" data-mode="audio">Audio Only</button>
        </div>
      </div>

      ${
        state.audioOnly
          ? ''
          : `<div class="field">
              <label for="quality-select">Quality</label>
              <select id="quality-select" class="select">
                ${qualityOpts
                  .map(
                    (o) =>
                      `<option value="${o.value}" ${state.quality === o.value ? 'selected' : ''}>${escapeHtml(
                        o.label
                      )}</option>`
                  )
                  .join('')}
              </select>
            </div>`
      }

      <div class="field">
        <label for="container-select">Format</label>
        <select id="container-select" class="select">
          ${containers
            .map(
              (c) =>
                `<option value="${c}" ${state.container === c ? 'selected' : ''}>${c.toUpperCase()}</option>`
            )
            .join('')}
        </select>
      </div>

      <button type="button" id="start-download-btn" class="btn btn-primary">
        ${
          state.inspected?.isPlaylist
            ? `Download Selected (${state.selectedEntryIds.size})`
            : 'Download Now'
        }
      </button>
    </div>
  `;
}

function renderPreview() {
  const info = state.inspected;
  if (!info) {
    previewSection.classList.add('hidden');
    previewSection.innerHTML = '';
    return;
  }

  previewSection.classList.remove('hidden');

  if (!info.isPlaylist) {
    const dur = formatDuration(info.duration);
    previewSection.innerHTML = `
      <div class="preview-single">
        <div class="thumb-wrap">
          ${info.thumbnail ? `<img src="${escapeHtml(info.thumbnail)}" alt="Thumbnail" />` : ''}
          ${dur ? `<span class="duration-badge">${dur}</span>` : ''}
        </div>
        <div class="preview-meta">
          <h3>${escapeHtml(info.title)}</h3>
          <p class="preview-uploader">${escapeHtml(info.uploader || 'YouTube Video')}</p>
          ${renderFormatControls()}
        </div>
      </div>
    `;
  } else {
    previewSection.innerHTML = `
      <div class="playlist-header">
        <div>
          <h3>${escapeHtml(info.title)}</h3>
          <p class="preview-uploader">${info.entries.length} videos ${
      info.uploader ? `• ${escapeHtml(info.uploader)}` : ''
    }</p>
        </div>
        <div class="playlist-actions">
          <button type="button" id="select-all-btn" class="btn btn-secondary btn-sm">Select All</button>
          <button type="button" id="deselect-all-btn" class="btn btn-secondary btn-sm">Deselect All</button>
        </div>
      </div>
      <div class="playlist-entries">
        ${info.entries
          .map((entry) => {
            const checked = state.selectedEntryIds.has(entry.id) ? 'checked' : '';
            const dur = formatDuration(entry.duration);
            return `
              <label class="entry-row">
                <input type="checkbox" class="entry-checkbox" data-entry-id="${escapeHtml(entry.id)}" ${checked} />
                ${
                  entry.thumbnail
                    ? `<img class="entry-thumb" src="${escapeHtml(entry.thumbnail)}" alt="" loading="lazy" />`
                    : `<div class="entry-thumb"></div>`
                }
                <div class="entry-info">
                  <div class="entry-title">${entry.index}. ${escapeHtml(entry.title)}</div>
                  <div class="entry-sub">${escapeHtml(entry.uploader || '')}${dur ? ` • ${dur}` : ''}</div>
                </div>
              </label>
            `;
          })
          .join('')}
      </div>
      ${renderFormatControls()}
    `;
  }

  bindPreviewEvents();
}

function bindPreviewEvents() {
  previewSection.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.audioOnly = btn.dataset.mode === 'audio';
      state.container = state.audioOnly ? 'mp3' : 'mp4';
      renderPreview();
    });
  });

  const qualitySelect = document.getElementById('quality-select');
  if (qualitySelect) {
    qualitySelect.addEventListener('change', (e) => {
      state.quality = e.target.value;
    });
  }

  const containerSelect = document.getElementById('container-select');
  if (containerSelect) {
    containerSelect.addEventListener('change', (e) => {
      state.container = e.target.value;
    });
  }

  document.getElementById('select-all-btn')?.addEventListener('click', () => {
    for (const entry of state.inspected.entries) {
      state.selectedEntryIds.add(entry.id);
    }
    renderPreview();
  });

  document.getElementById('deselect-all-btn')?.addEventListener('click', () => {
    state.selectedEntryIds.clear();
    renderPreview();
  });

  previewSection.querySelectorAll('.entry-checkbox').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const id = e.target.dataset.entryId;
      if (e.target.checked) state.selectedEntryIds.add(id);
      else state.selectedEntryIds.delete(id);

      const dlBtn = document.getElementById('start-download-btn');
      if (dlBtn) dlBtn.textContent = `Download Selected (${state.selectedEntryIds.size})`;
    });
  });

  document.getElementById('start-download-btn')?.addEventListener('click', startDownload);
}

async function startDownload() {
  const info = state.inspected;
  if (!info) return;

  let items = [];
  if (!info.isPlaylist) {
    items = [
      {
        url: info.webpageUrl,
        title: info.title,
        thumbnail: info.thumbnail,
        quality: state.quality,
        container: state.container,
        audioOnly: state.audioOnly,
      },
    ];
  } else {
    items = info.entries
      .filter((e) => state.selectedEntryIds.has(e.id))
      .map((e) => ({
        url: e.url,
        title: e.title,
        thumbnail: e.thumbnail,
        quality: state.quality,
        container: state.container,
        audioOnly: state.audioOnly,
      }));
  }

  if (items.length === 0) {
    showError('Select at least one video to download.');
    return;
  }

  showError('');
  const btn = document.getElementById('start-download-btn');
  if (btn) btn.disabled = true;

  try {
    const res = await fetch('/api/downloads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to queue download');

    if (!info.isPlaylist) {
      state.inspected = null;
      state.selectedEntryIds.clear();
      urlInput.value = '';
      urlInput.rows = 1;
    } else {
      info.entries = info.entries.filter((e) => !state.selectedEntryIds.has(e.id));
      state.selectedEntryIds.clear();
      if (info.entries.length === 0) {
        state.inspected = null;
        urlInput.value = '';
        urlInput.rows = 1;
      }
    }
    renderPreview();
  } catch (err) {
    showError(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function formatJobStats(job) {
  const pct = Math.round(job.percent || 0);
  const statsParts = [];
  if (job.status === 'downloading') {
    statsParts.push(`${pct}%`);
    if (job.totalSize) statsParts.push(job.totalSize);
    if (job.speed) statsParts.push(job.speed);
    if (job.eta) statsParts.push(`ETA ${job.eta}`);
  } else if (job.status === 'processing') {
    statsParts.push('Merging / converting with ffmpeg...');
  } else if (job.status === 'completed') {
    statsParts.push(job.fileName || 'Saved to downloads folder');
  } else if (job.status === 'queued') {
    statsParts.push('Waiting in queue...');
  }
  return statsParts.join(' • ');
}

function renderJobs() {
  const filtered = state.jobs.filter((job) => {
    if (state.filter === 'active') {
      return ['queued', 'downloading', 'processing'].includes(job.status);
    }
    if (state.filter === 'completed') {
      return job.status === 'completed';
    }
    return true;
  });

  jobsCount.textContent = String(state.jobs.length);

  if (filtered.length === 0) {
    jobsList.innerHTML = `<div class="empty-state">No downloads in this view.</div>`;
    return;
  }

  jobsList.innerHTML = filtered
    .map((job) => {
      const pct = Math.round(job.percent || 0);
      const formatLabel = job.audioOnly
        ? `${job.container.toUpperCase()} Audio`
        : `${job.quality === 'best' ? 'Best' : job.quality} ${job.container.toUpperCase()}`;

      const statsText = formatJobStats(job);

      const actions = [];
      if (['queued', 'downloading'].includes(job.status)) {
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" data-action="cancel" data-id="${job.id}">Cancel</button>`);
      }
      if (job.status === 'completed') {
        actions.push(`<a class="btn btn-secondary btn-sm" href="/api/downloads/${job.id}/file" download>Save</a>`);
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" data-action="reveal" data-id="${job.id}">Folder</button>`);
      }
      if (['failed', 'cancelled'].includes(job.status)) {
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" data-action="retry" data-id="${job.id}">Retry</button>`);
      }
      actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-action="delete" data-id="${job.id}">Remove</button>`);

      return `
        <div class="job-item" data-job-id="${job.id}" data-status="${job.status}">
          ${
            job.thumbnail
              ? `<img class="job-thumb" src="${escapeHtml(job.thumbnail)}" alt="" />`
              : `<div class="job-thumb"></div>`
          }
          <div class="job-body">
            <div class="job-top">
              <div class="job-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</div>
              <div class="job-badges">
                <span class="badge">${escapeHtml(formatLabel)}</span>
                <span class="status-tag status-${job.status}">${escapeHtml(job.status)}</span>
              </div>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${job.status}" style="width: ${pct}%"></div>
            </div>
            <div class="job-bottom">
              <div>
                ${statsText ? `<div class="job-stats">${escapeHtml(statsText)}</div>` : ''}
                ${job.error ? `<div class="job-error">${escapeHtml(job.error)}</div>` : ''}
              </div>
              <div class="job-actions">${actions.join('')}</div>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

function upsertJob(job) {
  const idx = state.jobs.findIndex((j) => j.id === job.id);
  const prevStatus = idx >= 0 ? state.jobs[idx].status : null;
  if (idx >= 0) {
    state.jobs[idx] = job;
  } else {
    state.jobs.unshift(job);
  }

  // Update progress bar and stats in-place when status hasn't changed so CSS transitions animate smoothly
  if (prevStatus === job.status) {
    const el = jobsList.querySelector(`[data-job-id="${job.id}"]`);
    if (el) {
      const fill = el.querySelector('.progress-fill');
      const stats = el.querySelector('.job-stats');
      if (fill) fill.style.width = `${Math.round(job.percent || 0)}%`;
      if (stats) stats.textContent = formatJobStats(job);
      return;
    }
  }

  renderJobs();
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('init', (e) => {
    const payload = JSON.parse(e.data);
    state.jobs = payload.jobs || [];
    renderJobs();
  });
  es.addEventListener('job:added', (e) => upsertJob(JSON.parse(e.data)));
  es.addEventListener('job:updated', (e) => upsertJob(JSON.parse(e.data)));
  es.addEventListener('job:removed', (e) => {
    const { id } = JSON.parse(e.data);
    state.jobs = state.jobs.filter((j) => j.id !== id);
    renderJobs();
  });
  es.addEventListener('jobs:cleared', (e) => {
    const { ids } = JSON.parse(e.data);
    const set = new Set(ids);
    state.jobs = state.jobs.filter((j) => !set.has(j.id));
    renderJobs();
  });
}

inspectForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;

  showError('');
  inspectBtn.disabled = true;
  inspectBtn.querySelector('.btn-text').textContent = 'Inspecting...';

  try {
    const res = await fetch('/api/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to inspect URL');

    state.inspected = data.info;
    state.selectedEntryIds.clear();
    if (data.info.isPlaylist) {
      for (const entry of data.info.entries) {
        state.selectedEntryIds.add(entry.id);
      }
    }
    if (data.info.errors?.length) {
      const msg = data.info.errors.map((err) => `${err.url}: ${err.error}`).join(' | ');
      showError(`Some URLs failed to inspect: ${msg}`);
    }
    renderPreview();
  } catch (err) {
    showError(err.message);
  } finally {
    inspectBtn.disabled = false;
    inspectBtn.querySelector('.btn-text').textContent = 'Inspect';
  }
});

urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !urlInput.value.includes('\n')) {
    e.preventDefault();
    inspectForm.requestSubmit();
  }
});

urlInput.addEventListener('input', () => {
  const lines = urlInput.value.split('\n').length;
  urlInput.rows = Math.min(6, Math.max(1, lines));
});

pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      urlInput.value = text.trim();
      urlInput.dispatchEvent(new Event('input'));
    }
  } catch {
    showError('Clipboard access denied. Paste directly into the box.');
  }
});

document.querySelectorAll('.filter-tabs .tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.filter-tabs .tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.filter = tab.dataset.filter;
    renderJobs();
  });
});

clearBtn.addEventListener('click', async () => {
  await fetch('/api/downloads', { method: 'DELETE' });
});

jobsList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;

  if (action === 'cancel') {
    await fetch(`/api/downloads/${id}/cancel`, { method: 'POST' });
  } else if (action === 'retry') {
    await fetch(`/api/downloads/${id}/retry`, { method: 'POST' });
  } else if (action === 'delete') {
    await fetch(`/api/downloads/${id}`, { method: 'DELETE' });
  } else if (action === 'reveal') {
    await fetch(`/api/downloads/${id}/reveal`, { method: 'POST' });
  }
});

checkHealth();
connectEvents();

