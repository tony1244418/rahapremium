#!/usr/bin/env node
/**
 * Upload local movie files or thumbnails directly to Cloudflare R2
 * via the rahapremium-r2-uploader Worker (multipart streaming with retries).
 *
 * Usage:
 *   node scripts/upload-to-r2.mjs <localFilePath> <r2ObjectKey> [contentType]
 *
 * Example:
 *   node scripts/upload-to-r2.mjs "C:\path\movie.mp4" "movies/zilizotafsiriwa/movie.mp4" "video/mp4"
 *
 * Environment variables (auto-loaded from .env.local if present):
 *   R2_UPLOAD_WORKER_URL
 *   R2_UPLOAD_SECRET
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();

const WORKER_URL = (process.env.R2_UPLOAD_WORKER_URL || '').replace(/\/+$/, '');
const UPLOAD_SECRET = process.env.R2_UPLOAD_SECRET || '';
const PART_SIZE = 20 * 1024 * 1024; // 20 MiB per part (well under 100 MB Worker limit)
const CONCURRENCY = 4;
const MAX_RETRIES = 4;

function guessContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  return map[ext] || 'application/octet-stream';
}

function readChunk(fd, offset, length) {
  const buf = Buffer.allocUnsafe(length);
  let bytesReadTotal = 0;
  while (bytesReadTotal < length) {
    const n = fs.readSync(fd, buf, bytesReadTotal, length - bytesReadTotal, offset + bytesReadTotal);
    if (n === 0) break;
    bytesReadTotal += n;
  }
  return bytesReadTotal === length ? buf : buf.subarray(0, bytesReadTotal);
}

async function fetchWithRetry(url, options, label) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, options);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} (${label}): ${text}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        const waitMs = 1000 * attempt * attempt;
        console.warn(`  [retry ${attempt}/${MAX_RETRIES}] ${label}: ${err.message} (waiting ${waitMs}ms)`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr;
}

export async function uploadFileToR2(filePath, objectKey, explicitContentType) {
  if (!WORKER_URL || !UPLOAD_SECRET) {
    throw new Error('Missing R2_UPLOAD_WORKER_URL or R2_UPLOAD_SECRET (check .env.local)');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = fs.statSync(filePath);
  const totalSize = stat.size;
  const contentType = explicitContentType || guessContentType(filePath);
  const startTime = Date.now();

  console.log(`\n==> Uploading ${path.basename(filePath)} (${(totalSize / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`    Key: ${objectKey} | Content-Type: ${contentType}`);

  // Small files <= 20 MiB: single-shot PUT
  if (totalSize <= PART_SIZE) {
    const body = fs.readFileSync(filePath);
    const qs = new URLSearchParams({ key: objectKey });
    const res = await fetchWithRetry(
      `${WORKER_URL}/object?${qs}`,
      {
        method: 'PUT',
        headers: {
          'X-Upload-Token': UPLOAD_SECRET,
          'Content-Type': contentType,
          'Content-Length': String(body.length),
        },
        body,
      },
      'put-object'
    );
    console.log(`    Done in ${((Date.now() - startTime) / 1000).toFixed(1)}s -> ${res.publicUrl}`);
    return res;
  }

  // Large files: multipart upload
  const createRes = await fetchWithRetry(
    `${WORKER_URL}/multipart/create`,
    {
      method: 'POST',
      headers: {
        'X-Upload-Token': UPLOAD_SECRET,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ key: objectKey, contentType }),
    },
    'multipart-create'
  );

  const { uploadId } = createRes;
  const totalParts = Math.ceil(totalSize / PART_SIZE);
  console.log(`    Multipart upload started: ${totalParts} parts (${CONCURRENCY}x parallel)`);

  const fd = fs.openSync(filePath, 'r');
  const uploadedParts = new Array(totalParts);
  let nextPartIndex = 0;
  let completedBytes = 0;
  let lastLoggedPct = -1;

  try {
    const workers = Array.from({ length: Math.min(CONCURRENCY, totalParts) }, async () => {
      while (true) {
        const idx = nextPartIndex++;
        if (idx >= totalParts) break;
        const partNumber = idx + 1;
        const offset = idx * PART_SIZE;
        const length = Math.min(PART_SIZE, totalSize - offset);
        const chunk = readChunk(fd, offset, length);

        const qs = new URLSearchParams({
          key: objectKey,
          uploadId,
          partNumber: String(partNumber),
        });

        const partRes = await fetchWithRetry(
          `${WORKER_URL}/multipart/part?${qs}`,
          {
            method: 'PUT',
            headers: {
              'X-Upload-Token': UPLOAD_SECRET,
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(chunk.length),
            },
            body: chunk,
          },
          `part-${partNumber}/${totalParts}`
        );

        uploadedParts[idx] = { partNumber: partRes.partNumber, etag: partRes.etag };
        completedBytes += chunk.length;
        const pct = Math.floor((completedBytes / totalSize) * 100);
        if (pct >= lastLoggedPct + 5 || pct === 100) {
          lastLoggedPct = pct;
          const elapsed = Math.max(0.1, (Date.now() - startTime) / 1000);
          const mbps = (completedBytes / 1024 / 1024) / elapsed;
          console.log(`    [${pct}%] ${(completedBytes / 1024 / 1024).toFixed(1)} / ${(totalSize / 1024 / 1024).toFixed(1)} MB (${mbps.toFixed(1)} MB/s)`);
        }
      }
    });

    await Promise.all(workers);
    fs.closeSync(fd);

    const completeRes = await fetchWithRetry(
      `${WORKER_URL}/multipart/complete`,
      {
        method: 'POST',
        headers: {
          'X-Upload-Token': UPLOAD_SECRET,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key: objectKey, uploadId, parts: uploadedParts }),
      },
      'multipart-complete'
    );

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`    Completed in ${elapsed}s -> ${completeRes.publicUrl}`);
    return completeRes;
  } catch (err) {
    try { fs.closeSync(fd); } catch {}
    console.error(`    Upload failed, aborting multipart upload ${uploadId}...`);
    try {
      const qs = new URLSearchParams({ key: objectKey, uploadId });
      await fetch(`${WORKER_URL}/multipart/abort?${qs}`, {
        method: 'DELETE',
        headers: { 'X-Upload-Token': UPLOAD_SECRET },
      });
    } catch {}
    throw err;
  }
}

// CLI execution
const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  const [, , filePath, objectKey, contentType] = process.argv;
  if (!filePath || !objectKey) {
    console.error('Usage: node scripts/upload-to-r2.mjs <localFilePath> <r2ObjectKey> [contentType]');
    process.exit(1);
  }
  uploadFileToR2(filePath, objectKey, contentType)
    .then((res) => {
      console.log('\nRESULT_JSON=' + JSON.stringify(res));
    })
    .catch((err) => {
      console.error('ERROR:', err);
      process.exit(1);
    });
}
