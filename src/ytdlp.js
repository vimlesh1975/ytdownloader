import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

export function getYtDlpPath() {
  const isWin = process.platform === 'win32';
  const localBin = path.join(rootDir, 'bin', isWin ? 'yt-dlp.exe' : 'yt-dlp');
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return 'yt-dlp';
}

export function getFfmpegPath() {
  const isWin = process.platform === 'win32';
  const localBin = path.join(rootDir, 'bin', isWin ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return 'ffmpeg';
}

export async function checkDependencies() {
  const ytdlpPath = getYtDlpPath();
  const ffmpegPath = getFfmpegPath();
  let ytdlpVersion = null;
  let ffmpegVersion = null;

  try {
    const { stdout } = await execFileAsync(ytdlpPath, ['--version'], {
      timeout: 10000,
      windowsHide: true,
    });
    ytdlpVersion = stdout.trim();
  } catch {
    ytdlpVersion = null;
  }

  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-version'], {
      timeout: 10000,
      windowsHide: true,
    });
    ffmpegVersion = stdout.split('\n')[0]?.trim() || 'installed';
  } catch {
    ffmpegVersion = null;
  }

  return { ytdlpPath, ytdlpVersion, ffmpegPath, ffmpegVersion };
}

export function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function inspectUrl(url) {
  if (!isValidHttpUrl(url)) {
    throw new Error('Please enter a valid http(s) URL.');
  }

  const ytdlpPath = getYtDlpPath();
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--flat-playlist',
    '--skip-download',
    url,
  ];

  const { stdout, stderr } = await execFileAsync(ytdlpPath, args, {
    maxBuffer: 25 * 1024 * 1024,
    timeout: 45000,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });

  if (!stdout.trim()) {
    throw new Error(stderr?.trim() || 'Could not retrieve video metadata.');
  }

  const raw = JSON.parse(stdout);
  const isPlaylist = raw._type === 'playlist' || Array.isArray(raw.entries);

  if (isPlaylist) {
    const entries = (raw.entries || [])
      .filter(Boolean)
      .map((entry, idx) => ({
        index: idx + 1,
        id: entry.id || `item-${idx + 1}`,
        title: entry.title || `Video ${idx + 1}`,
        url: entry.url || entry.webpage_url || (entry.id ? `https://www.youtube.com/watch?v=${entry.id}` : url),
        duration: entry.duration || null,
        uploader: entry.uploader || entry.channel || raw.uploader || null,
        thumbnail:
          entry.thumbnails?.[entry.thumbnails.length - 1]?.url ||
          entry.thumbnail ||
          (entry.id ? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg` : null),
      }));

    return {
      isPlaylist: true,
      id: raw.id || null,
      title: raw.title || 'Playlist',
      uploader: raw.uploader || raw.channel || null,
      webpageUrl: raw.webpage_url || url,
      thumbnail: entries[0]?.thumbnail || null,
      entryCount: entries.length,
      entries,
      heights: [2160, 1440, 1080, 720, 480, 360],
    };
  }

  const heights = Array.from(
    new Set(
      (raw.formats || [])
        .filter((f) => f.vcodec && f.vcodec !== 'none' && typeof f.height === 'number')
        .map((f) => f.height)
    )
  ).sort((a, b) => b - a);

  const audioFormats = (raw.formats || [])
    .filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
    .sort((a, b) => (b.abr || 0) - (a.abr || 0))
    .slice(0, 6)
    .map((f) => ({
      formatId: f.format_id,
      ext: f.ext,
      abr: f.abr ? Math.round(f.abr) : null,
      filesize: f.filesize || f.filesize_approx || null,
    }));

  return {
    isPlaylist: false,
    id: raw.id || null,
    title: raw.title || 'Untitled Video',
    uploader: raw.uploader || raw.channel || null,
    duration: raw.duration || null,
    webpageUrl: raw.webpage_url || url,
    thumbnail:
      raw.thumbnail ||
      raw.thumbnails?.[raw.thumbnails.length - 1]?.url ||
      null,
    heights: heights.length > 0 ? heights : [1080, 720, 480, 360],
    audioFormats,
  };
}

export function buildYtDlpArgs(job, outputDir) {
  const ffmpegPath = getFfmpegPath();
  const args = [
    '--newline',
    '--progress',
    '--no-warnings',
    '--no-playlist',
    '--progress-template',
    'download:PROGRESS|%(progress.status)s|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_str)s',
    '--print',
    'after_move:FINAL_PATH|%(filepath)s',
    '-o',
    path.join(outputDir, '%(title).180B [%(id)s].%(ext)s'),
  ];

  if (ffmpegPath !== 'ffmpeg') {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }

  const container = (job.container || 'mp4').toLowerCase();

  if (job.audioOnly) {
    const audioFormat = ['mp3', 'm4a', 'opus', 'wav', 'flac'].includes(container)
      ? container
      : 'mp3';
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', audioFormat, '--audio-quality', '0');
  } else {
    const quality = job.quality || 'best';
    let formatSelector = 'bv*+ba/b';
    if (quality !== 'best') {
      const height = parseInt(String(quality).replace(/[^0-9]/g, ''), 10);
      if (height > 0) {
        if (container === 'mp4') {
          formatSelector = `bv*[height<=${height}][ext=mp4]+ba[ext=m4a]/bv*[height<=${height}]+ba/b[height<=${height}]/b`;
        } else {
          formatSelector = `bv*[height<=${height}]+ba/b[height<=${height}]/b`;
        }
      }
    } else if (container === 'mp4') {
      formatSelector = 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b';
    }

    const mergeFormat = ['mp4', 'webm', 'mkv'].includes(container) ? container : 'mp4';
    args.push('-f', formatSelector, '--merge-output-format', mergeFormat);
  }

  args.push(job.url);
  return args;
}

export function spawnYtDlpDownload(job, outputDir, handlers) {
  const ytdlpPath = getYtDlpPath();
  const args = buildYtDlpArgs(job, outputDir);
  const child = spawn(ytdlpPath, args, {
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
  });

  let stdoutBuffer = '';
  let stderrBuffer = '';

  const parseLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('PROGRESS|')) {
      const [, status, percentStr, speedStr, etaStr, sizeStr] = trimmed.split('|');
      const percent = parseFloat((percentStr || '0').replace('%', '').trim());
      handlers.onProgress?.({
        status: status || 'downloading',
        percent: Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0,
        speed: speedStr && speedStr !== 'NA' ? speedStr.trim() : null,
        eta: etaStr && etaStr !== 'NA' ? etaStr.trim() : null,
        totalSize: sizeStr && sizeStr !== 'NA' ? sizeStr.trim() : null,
      });
      return;
    }

    if (trimmed.startsWith('FINAL_PATH|')) {
      const filePath = trimmed.slice('FINAL_PATH|'.length).trim();
      if (filePath) {
        handlers.onFinalPath?.(filePath);
      }
      return;
    }

    if (trimmed.includes('[Merger]') || trimmed.includes('[ExtractAudio]')) {
      handlers.onPostProcess?.(trimmed);
    }
  };

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';
    lines.forEach(parseLine);
  });

  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    stderrBuffer += text;
    if (stderrBuffer.length > 4000) {
      stderrBuffer = stderrBuffer.slice(-4000);
    }
  });

  child.on('close', (code) => {
    if (stdoutBuffer.trim()) {
      parseLine(stdoutBuffer);
    }
    handlers.onClose?.(code, stderrBuffer.trim());
  });

  child.on('error', (err) => {
    handlers.onError?.(err);
  });

  return child;
}

