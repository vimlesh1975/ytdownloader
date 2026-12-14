import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const binDir = path.join(rootDir, 'bin');

const isWin = process.platform === 'win32';
const binaryName = isWin ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp';
const targetName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
const targetPath = path.join(binDir, targetName);
const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${binaryName}`;

async function main() {
  fs.mkdirSync(binDir, { recursive: true });

  if (fs.existsSync(targetPath)) {
    console.log(`yt-dlp already exists at ${targetPath}`);
    return;
  }

  console.log(`Downloading ${binaryName} from ${downloadUrl}...`);
  const response = await fetch(downloadUrl, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download yt-dlp: ${response.status} ${response.statusText}`);
  }

  const fileStream = fs.createWriteStream(targetPath);
  await pipeline(Readable.fromWeb(response.body), fileStream);

  if (!isWin) {
    fs.chmodSync(targetPath, 0o755);
  }

  console.log(`Saved yt-dlp to ${targetPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

