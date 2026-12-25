'use client';

import React, { useRef, useState } from 'react';
import { CloudUpload, Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { adminFetch } from '@/lib/api-client';

interface R2VideoUploadInputProps {
  category: 'sw' | 'en';
  onUploadComplete: (result: { videoUrl: string; downloadUrl: string; key: string }) => void;
}

const PART_SIZE = 20 * 1024 * 1024; // 20 MiB per chunk
const CONCURRENCY = 3;
const MAX_RETRIES = 3;

export const R2VideoUploadInput: React.FC<R2VideoUploadInputProps> = ({
  category,
  onUploadComplete,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<{
    aborted: boolean;
    controller: AbortController | null;
    workerUrl?: string;
    key?: string;
    uploadId?: string;
    ticket?: string;
  }>({ aborted: false, controller: null });

  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [successName, setSuccessName] = useState<string | null>(null);

  const handleCancel = async () => {
    abortRef.current.aborted = true;
    abortRef.current.controller?.abort();

    const { workerUrl, key, uploadId, ticket } = abortRef.current;
    if (workerUrl && key && uploadId && ticket) {
      try {
        const qs = new URLSearchParams({ key, uploadId });
        await fetch(`${workerUrl}/multipart/abort?${qs}`, {
          method: 'DELETE',
          headers: { 'X-Upload-Ticket': ticket },
        });
      } catch {
        // Best-effort abort cleanup
      }
    }

    setIsUploading(false);
    setProgress(0);
    setStatusText('');
    setError('Upload cancelled.');
  };

  const fetchJsonWithRetry = async (
    url: string,
    init: RequestInit,
    label: string
  ): Promise<any> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      if (abortRef.current.aborted) {
        throw new Error('Upload cancelled');
      }
      try {
        const res = await fetch(url, init);
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`${label} failed (HTTP ${res.status}): ${text}`);
        }
        return await res.json();
      } catch (err) {
        lastError = err;
        if (abortRef.current.aborted) throw err;
        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, 1000 * attempt * attempt));
        }
      }
    }
    throw lastError;
  };

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'avi') {
      setError('AVI files do not play in web browsers. Please convert to MP4 (H.264/AAC) before uploading.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setError(null);
    setSuccessName(null);
    setIsUploading(true);
    setProgress(0);
    setStatusText('Requesting secure R2 upload session...');

    const controller = new AbortController();
    abortRef.current = { aborted: false, controller };

    try {
      const contentType = file.type || 'video/mp4';

      // 1. Request short-lived HMAC-signed upload ticket from Next.js server
      const signRes = await adminFetch('/api/admin/r2-upload', {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          contentType,
          category,
        }),
        signal: controller.signal,
      });

      const signJson = await signRes.json();
      if (!signRes.ok || !signJson?.success) {
        throw new Error(signJson?.error || 'Failed to authorize R2 upload');
      }

      const { workerUrl, key, ticket } = signJson as {
        workerUrl: string;
        key: string;
        ticket: string;
      };
      abortRef.current.workerUrl = workerUrl;
      abortRef.current.key = key;
      abortRef.current.ticket = ticket;

      const totalMB = (file.size / 1024 / 1024).toFixed(1);
      const startTime = Date.now();

      // 2a. Small file (<= 20 MB): single PUT
      if (file.size <= PART_SIZE) {
        setStatusText(`Uploading ${file.name} (${totalMB} MB) to Cloudflare R2...`);
        const qs = new URLSearchParams({ key });
        const result = await fetchJsonWithRetry(
          `${workerUrl}/object?${qs}`,
          {
            method: 'PUT',
            headers: {
              'X-Upload-Ticket': ticket,
              'Content-Type': contentType,
            },
            body: file,
            signal: controller.signal,
          },
          'Single upload'
        );

        setProgress(100);
        setSuccessName(file.name);
        setStatusText(`Uploaded ${totalMB} MB to R2`);
        onUploadComplete({
          videoUrl: result.publicUrl,
          downloadUrl: result.downloadUrl || result.publicUrl,
          key: result.key,
        });
        return;
      }

      // 2b. Large file (> 20 MB): multipart parallel chunk upload
      setStatusText(`Starting multipart upload (${totalMB} MB)...`);
      const createRes = await fetchJsonWithRetry(
        `${workerUrl}/multipart/create`,
        {
          method: 'POST',
          headers: {
            'X-Upload-Ticket': ticket,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ key, contentType }),
          signal: controller.signal,
        },
        'Create multipart upload'
      );

      const uploadId: string = createRes.uploadId;
      abortRef.current.uploadId = uploadId;

      const totalParts = Math.ceil(file.size / PART_SIZE);
      const uploadedParts: { partNumber: number; etag: string }[] = new Array(totalParts);
      let nextIdx = 0;
      let uploadedBytes = 0;

      const workers = Array.from({ length: Math.min(CONCURRENCY, totalParts) }, async () => {
        while (true) {
          if (abortRef.current.aborted) return;
          const idx = nextIdx++;
          if (idx >= totalParts) break;

          const partNumber = idx + 1;
          const start = idx * PART_SIZE;
          const end = Math.min(start + PART_SIZE, file.size);
          const chunk = file.slice(start, end);

          const qs = new URLSearchParams({
            key,
            uploadId,
            partNumber: String(partNumber),
          });

          const partRes = await fetchJsonWithRetry(
            `${workerUrl}/multipart/part?${qs}`,
            {
              method: 'PUT',
              headers: {
                'X-Upload-Ticket': ticket,
                'Content-Type': 'application/octet-stream',
              },
              body: chunk,
              signal: controller.signal,
            },
            `Upload part ${partNumber}/${totalParts}`
          );

          uploadedParts[idx] = {
            partNumber: partRes.partNumber,
            etag: partRes.etag,
          };

          uploadedBytes += chunk.size;
          const pct = Math.min(99, Math.round((uploadedBytes / file.size) * 100));
          const elapsedSec = Math.max(0.5, (Date.now() - startTime) / 1000);
          const speedMBs = uploadedBytes / 1024 / 1024 / elapsedSec;
          setProgress(pct);
          setStatusText(
            `Uploading part ${Math.min(totalParts, Math.ceil(uploadedBytes / PART_SIZE))}/${totalParts} — ${(
              uploadedBytes /
              1024 /
              1024
            ).toFixed(1)} / ${totalMB} MB (${speedMBs.toFixed(1)} MB/s)`
          );
        }
      });

      await Promise.all(workers);

      if (abortRef.current.aborted) return;

      setStatusText('Finalizing movie in Cloudflare R2...');
      const completeRes = await fetchJsonWithRetry(
        `${workerUrl}/multipart/complete`,
        {
          method: 'POST',
          headers: {
            'X-Upload-Ticket': ticket,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ key, uploadId, parts: uploadedParts }),
          signal: controller.signal,
        },
        'Complete multipart upload'
      );

      setProgress(100);
      setSuccessName(file.name);
      setStatusText(`Uploaded ${totalMB} MB to Cloudflare R2`);
      onUploadComplete({
        videoUrl: completeRes.publicUrl,
        downloadUrl: completeRes.downloadUrl || completeRes.publicUrl,
        key: completeRes.key,
      });
    } catch (err) {
      if (!abortRef.current.aborted) {
        const msg = err instanceof Error ? err.message : 'Upload failed';
        setError(msg);
        setStatusText('');
      }
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <div className="p-3.5 rounded-xl bg-dark-800/80 border border-primary-500/30 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-white flex items-center gap-2">
            <CloudUpload size={16} className="text-primary-400" />
            <span>Upload Video Directly to Cloudflare R2</span>
          </p>
          <p className="text-xs text-dark-400">
            Folder:{' '}
            <code className="bg-dark-900 px-1.5 py-0.5 rounded text-primary-300">
              {category === 'en' ? 'movies/english/' : 'movies/zilizotafsiriwa/'}
            </code>{' '}
            (MP4 / WebM recommended)
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isUploading ? (
            <button
              type="button"
              onClick={handleCancel}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600/20 text-red-300 border border-red-500/40 hover:bg-red-600/30 text-xs font-semibold transition-colors"
            >
              <X size={14} />
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-primary-600 hover:bg-primary-500 text-white text-xs font-semibold transition-colors shadow-md shadow-primary-600/20"
            >
              <CloudUpload size={15} />
              Choose Video File
            </button>
          )}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov"
        onChange={handleFileSelected}
        className="hidden"
      />

      {isUploading && (
        <div className="space-y-1.5">
          <div className="w-full h-2.5 bg-dark-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-primary-500 to-blue-400 transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-dark-300">
            <span className="flex items-center gap-1.5 truncate">
              <Loader2 size={13} className="animate-spin text-primary-400 shrink-0" />
              <span className="truncate">{statusText}</span>
            </span>
            <span className="font-semibold text-primary-300 shrink-0 ml-2">{progress}%</span>
          </div>
        </div>
      )}

      {successName && !isUploading && (
        <div className="flex items-center gap-2 text-xs text-green-400 bg-green-500/10 border border-green-500/30 rounded-lg px-3 py-2">
          <CheckCircle2 size={14} className="shrink-0" />
          <span className="truncate">
            Uploaded <strong>{successName}</strong> — Video URL &amp; Download URL filled automatically.
          </span>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
};
