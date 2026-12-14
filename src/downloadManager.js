import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnYtDlpDownload } from './ytdlp.js';

const MAX_CONCURRENT = 2;

export class DownloadManager extends EventEmitter {
  constructor({ downloadsDir, dataDir }) {
    super();
    this.downloadsDir = downloadsDir;
    this.dataDir = dataDir;
    this.historyFile = path.join(dataDir, 'history.json');
    this.jobs = new Map();
    this.activeProcesses = new Map();
    this.saveTimer = null;

    fs.mkdirSync(this.downloadsDir, { recursive: true });
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.#loadHistory();
  }

  #loadHistory() {
    try {
      if (!fs.existsSync(this.historyFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.historyFile, 'utf8'));
      if (!Array.isArray(raw)) return;

      for (const job of raw) {
        if (['queued', 'downloading', 'processing'].includes(job.status)) {
          job.status = 'failed';
          job.error = 'Interrupted by server restart';
        }
        this.jobs.set(job.id, job);
      }
    } catch {
      // Ignore corrupt history file and start fresh
    }
  }

  #scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        const list = this.listJobs();
        fs.writeFileSync(this.historyFile, JSON.stringify(list, null, 2), 'utf8');
      } catch (err) {
        console.error('Failed to persist download history:', err);
      }
    }, 250);
  }

  #emitJob(eventName, job) {
    this.#scheduleSave();
    this.emit(eventName, job);
  }

  listJobs() {
    return Array.from(this.jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  enqueue(items) {
    const created = [];
    for (const item of items) {
      const id = crypto.randomUUID();
      const job = {
        id,
        url: item.url,
        title: item.title || item.url,
        thumbnail: item.thumbnail || null,
        quality: item.quality || 'best',
        container: item.container || (item.audioOnly ? 'mp3' : 'mp4'),
        audioOnly: Boolean(item.audioOnly),
        status: 'queued',
        percent: 0,
        speed: null,
        eta: null,
        totalSize: null,
        filePath: null,
        fileName: null,
        error: null,
        createdAt: Date.now(),
        completedAt: null,
      };
      this.jobs.set(id, job);
      created.push(job);
      this.#emitJob('job:added', job);
    }

    this.#pumpQueue();
    return created;
  }

  #pumpQueue() {
    if (this.activeProcesses.size >= MAX_CONCURRENT) return;

    const queued = Array.from(this.jobs.values())
      .filter((j) => j.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const job of queued) {
      if (this.activeProcesses.size >= MAX_CONCURRENT) break;
      this.#startJob(job);
    }
  }

  #startJob(job) {
    job.status = 'downloading';
    job.error = null;
    job.percent = 0;
    this.#emitJob('job:updated', job);

    const child = spawnYtDlpDownload(job, this.downloadsDir, {
      onProgress: (progress) => {
        if (job.status === 'cancelled') return;
        job.status = 'downloading';
        job.percent = progress.percent;
        job.speed = progress.speed;
        job.eta = progress.eta;
        if (progress.totalSize) job.totalSize = progress.totalSize;
        this.#emitJob('job:updated', job);
      },
      onPostProcess: () => {
        if (job.status === 'cancelled') return;
        job.status = 'processing';
        job.percent = 100;
        job.speed = null;
        job.eta = 'Merging...';
        this.#emitJob('job:updated', job);
      },
      onFinalPath: (filePath) => {
        job.filePath = filePath;
        job.fileName = path.basename(filePath);
      },
      onError: (err) => {
        this.activeProcesses.delete(job.id);
        if (job.status !== 'cancelled') {
          job.status = 'failed';
          job.error = err.message;
          this.#emitJob('job:updated', job);
        }
        this.#pumpQueue();
      },
      onClose: (code, stderrText) => {
        this.activeProcesses.delete(job.id);
        if (job.status === 'cancelled') {
          this.#emitJob('job:updated', job);
          this.#pumpQueue();
          return;
        }

        if (code === 0) {
          job.status = 'completed';
          job.percent = 100;
          job.speed = null;
          job.eta = null;
          job.completedAt = Date.now();
        } else {
          job.status = 'failed';
          job.error = stderrText || `yt-dlp exited with code ${code}`;
        }

        this.#emitJob('job:updated', job);
        this.#pumpQueue();
      },
    });

    this.activeProcesses.set(job.id, child);
  }

  cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;

    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.error = 'Cancelled by user';
      this.#emitJob('job:updated', job);
      return job;
    }

    const child = this.activeProcesses.get(id);
    if (child) {
      job.status = 'cancelled';
      job.error = 'Cancelled by user';
      child.kill('SIGTERM');
      this.#emitJob('job:updated', job);
      return job;
    }

    return job;
  }

  retryJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (!['failed', 'cancelled'].includes(job.status)) return job;

    job.status = 'queued';
    job.percent = 0;
    job.speed = null;
    job.eta = null;
    job.error = null;
    job.completedAt = null;
    this.#emitJob('job:updated', job);
    this.#pumpQueue();
    return job;
  }

  deleteJob(id) {
    const job = this.jobs.get(id);
    if (!job) return false;

    const child = this.activeProcesses.get(id);
    if (child) {
      job.status = 'cancelled';
      child.kill('SIGTERM');
      this.activeProcesses.delete(id);
    }

    this.jobs.delete(id);
    this.#scheduleSave();
    this.emit('job:removed', { id });
    return true;
  }

  clearFinished() {
    const removedIds = [];
    for (const [id, job] of this.jobs.entries()) {
      if (['completed', 'failed', 'cancelled'].includes(job.status)) {
        this.jobs.delete(id);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      this.#scheduleSave();
      this.emit('jobs:cleared', { ids: removedIds });
    }
    return removedIds.length;
  }

  shutdown() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }

    for (const [id, child] of this.activeProcesses.entries()) {
      const job = this.jobs.get(id);
      if (job && ['queued', 'downloading', 'processing'].includes(job.status)) {
        job.status = 'failed';
        job.error = 'Interrupted by server shutdown';
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited child processes
      }
    }
    this.activeProcesses.clear();

    try {
      fs.writeFileSync(this.historyFile, JSON.stringify(this.listJobs(), null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to flush download history on shutdown:', err);
    }
  }
}

