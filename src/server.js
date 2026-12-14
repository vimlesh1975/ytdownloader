import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDependencies, inspectUrl, isValidHttpUrl } from './ytdlp.js';
import { DownloadManager } from './downloadManager.js';

try {
  process.loadEnvFile();
} catch {
  // .env is optional
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const downloadsDir = process.env.DOWNLOADS_DIR
  ? path.resolve(process.env.DOWNLOADS_DIR)
  : path.join(rootDir, 'downloads');
const dataDir = path.join(rootDir, 'data');

const PORT = Number(process.env.PORT) || 26000;

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(publicDir));

const manager = new DownloadManager({ downloadsDir, dataDir });
const sseClients = new Set();

function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    res.write(data);
  }
}

manager.on('job:added', (job) => broadcast('job:added', job));
manager.on('job:updated', (job) => broadcast('job:updated', job));
manager.on('job:removed', (payload) => broadcast('job:removed', payload));
manager.on('jobs:cleared', (payload) => broadcast('jobs:cleared', payload));

app.get('/api/health', async (_req, res) => {
  const deps = await checkDependencies();
  res.json({
    ok: Boolean(deps.ytdlpVersion),
    ytdlpVersion: deps.ytdlpVersion,
    ffmpegVersion: deps.ffmpegVersion,
    downloadsDir,
  });
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: init\ndata: ${JSON.stringify({ jobs: manager.listJobs() })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.post('/api/inspect', async (req, res) => {
  try {
    const rawInput = String(req.body?.url || '').trim();
    if (!rawInput) {
      return res.status(400).json({ error: 'URL is required.' });
    }

    const lines = rawInput
      .split(/[\r\n\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (lines.length === 1) {
      const info = await inspectUrl(lines[0]);
      return res.json({ mode: info.isPlaylist ? 'playlist' : 'single', info });
    }

    const invalid = lines.filter((u) => !isValidHttpUrl(u));
    if (invalid.length > 0) {
      return res.status(400).json({ error: `Invalid URL(s): ${invalid[0]}` });
    }

    const results = await Promise.allSettled(lines.map((u) => inspectUrl(u)));
    const entries = [];
    const errors = [];

    results.forEach((result, idx) => {
      if (result.status === 'fulfilled') {
        const info = result.value;
        if (info.isPlaylist) {
          entries.push(...info.entries);
        } else {
          entries.push({
            index: entries.length + 1,
            id: info.id || `batch-${idx + 1}`,
            title: info.title,
            url: info.webpageUrl || lines[idx],
            duration: info.duration,
            uploader: info.uploader,
            thumbnail: info.thumbnail,
          });
        }
      } else {
        errors.push({ url: lines[idx], error: result.reason?.message || 'Failed to inspect' });
      }
    });

    if (entries.length === 0) {
      return res.status(400).json({ error: errors[0]?.error || 'No valid videos found.' });
    }

    return res.json({
      mode: 'batch',
      info: {
        isPlaylist: true,
        title: `Batch (${entries.length} videos)`,
        entryCount: entries.length,
        entries,
        heights: [2160, 1440, 1080, 720, 480, 360],
        errors,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to inspect URL.' });
  }
});

app.get('/api/jobs', (_req, res) => {
  res.json({ jobs: manager.listJobs() });
});

app.post('/api/downloads', (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (items.length === 0) {
    return res.status(400).json({ error: 'At least one download item is required.' });
  }

  const validItems = items.filter((item) => item && isValidHttpUrl(item.url));
  if (validItems.length === 0) {
    return res.status(400).json({ error: 'No valid URLs provided.' });
  }

  const created = manager.enqueue(validItems);
  res.status(201).json({ jobs: created });
});

app.post('/api/downloads/:id/cancel', (req, res) => {
  const job = manager.cancelJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  res.json({ job });
});

app.post('/api/downloads/:id/retry', (req, res) => {
  const job = manager.retryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  res.json({ job });
});

app.delete('/api/downloads/:id', (req, res) => {
  const removed = manager.deleteJob(req.params.id);
  if (!removed) return res.status(404).json({ error: 'Job not found.' });
  res.json({ ok: true });
});

app.delete('/api/downloads', (_req, res) => {
  const count = manager.clearFinished();
  res.json({ ok: true, cleared: count });
});

function resolveJobFilePath(job) {
  if (!job) return null;
  const resolvedRoot = path.resolve(downloadsDir);

  if (job.filePath) {
    const resolved = path.resolve(job.filePath);
    if (resolved.startsWith(resolvedRoot) && fs.existsSync(resolved)) {
      return resolved;
    }
  }

  // Fallback: match by [videoId] in downloadsDir (handles Unicode filename mismatches)
  const idMatch = job.filePath?.match(/\[([A-Za-z0-9_-]{6,})\]/) || job.url?.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (idMatch) {
    const token = `[${idMatch[1]}]`;
    const match = fs.readdirSync(resolvedRoot).find((name) => name.includes(token));
    if (match) {
      return path.join(resolvedRoot, match);
    }
  }

  return null;
}

app.get('/api/downloads/:id/file', (req, res) => {
  const job = manager.getJob(req.params.id);
  const resolved = resolveJobFilePath(job);
  if (!resolved) {
    return res.status(404).json({ error: 'Downloaded file no longer exists on disk.' });
  }

  return res.download(resolved, path.basename(resolved));
});

app.post('/api/downloads/:id/reveal', (req, res) => {
  const job = manager.getJob(req.params.id);
  const resolved = resolveJobFilePath(job);
  if (!resolved) {
    return res.status(404).json({ error: 'File does not exist on disk.' });
  }

  if (process.platform === 'win32') {
    // explorer.exe requires /select, unquoted and only the path quoted
    spawn('explorer.exe', [`/select,"${resolved}"`], {
      windowsVerbatimArguments: true,
      detached: true,
      stdio: 'ignore',
    }).unref();
  } else if (process.platform === 'darwin') {
    execFile('open', ['-R', resolved]);
  }

  return res.json({ ok: true });
});

const server = app.listen(PORT, () => {
  console.log(`YT Downloader running at http://localhost:${PORT}`);
  console.log(`Downloads folder: ${downloadsDir}`);
});

let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down...`);

  for (const res of sseClients) {
    try {
      res.end();
    } catch {
      // Ignore closed SSE connections
    }
  }
  sseClients.clear();

  manager.shutdown();
  server.close(() => {
    process.exit(0);
  });

  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('message', (msg) => {
  if (msg === 'shutdown') {
    gracefulShutdown('pm2:shutdown');
  }
});

