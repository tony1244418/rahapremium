'use client';

import React, { useState, useRef } from 'react';
import { Upload, Loader2, Image as ImageIcon, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { adminFetch } from '@/lib/api-client';

interface ImageUploadInputProps {
  value: string;
  onChange: (url: string) => void;
  placeholder?: string;
  className?: string;
  showPreview?: boolean;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB

export const ImageUploadInput: React.FC<ImageUploadInputProps> = ({
  value,
  onChange,
  placeholder = 'https://...',
  className = '',
  showPreview = true,
}) => {
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploadToR2 = async (file: File): Promise<{ url: string } | { unauthorized: true }> => {
    const contentType = file.type || 'image/jpeg';
    const signRes = await adminFetch('/api/admin/r2-upload', {
      method: 'POST',
      body: JSON.stringify({
        filename: file.name,
        contentType,
        category: 'thumbnails',
      }),
    });

    if (signRes.status === 401 || signRes.status === 403) {
      return { unauthorized: true };
    }

    const signJson = await signRes.json().catch(() => ({}));
    if (!signRes.ok || !signJson?.success) {
      throw new Error(signJson?.error || 'Failed to authorize Cloudflare R2 image upload');
    }

    const { workerUrl, key, ticket } = signJson as {
      workerUrl: string;
      key: string;
      ticket: string;
    };

    const qs = new URLSearchParams({ key });
    const putRes = await fetch(`${workerUrl}/object?${qs}`, {
      method: 'PUT',
      headers: {
        'X-Upload-Ticket': ticket,
        'Content-Type': contentType,
      },
      body: file,
    });

    if (!putRes.ok) {
      const txt = await putRes.text().catch(() => '');
      throw new Error(`R2 upload failed (HTTP ${putRes.status}): ${txt}`);
    }

    const result = await putRes.json();
    if (!result?.publicUrl) {
      throw new Error('R2 did not return a public image URL');
    }

    return { url: result.publicUrl };
  };

  const uploadFallbackImgbb = async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append('image', file);
    const response = await fetch('https://api.imgbb.com/1/upload?key=a02885adfe42eeadbd4b388596a1849a', {
      method: 'POST',
      body: formData,
    });
    const data = await response.json();
    if (!data?.success || !data?.data?.url) {
      throw new Error(data?.error?.message || 'Image upload failed');
    }
    return data.data.url;
  };

  const processFile = async (file: File) => {
    setError(null);
    setUploadStatus(null);

    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file (JPG, PNG, WebP, or GIF).');
      return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
      setError('Image is too large. Maximum size is 15 MB.');
      return;
    }

    setIsUploading(true);
    try {
      const r2Result = await uploadToR2(file);
      if ('url' in r2Result) {
        onChange(r2Result.url);
        setUploadStatus(`Uploaded "${file.name}" to Cloudflare R2`);
        return;
      }

      // Non-admin context (e.g. regular user profile avatar)
      const fallbackUrl = await uploadFallbackImgbb(file);
      onChange(fallbackUrl);
      setUploadStatus(`Uploaded "${file.name}"`);
    } catch (err) {
      console.error('Error uploading thumbnail image:', err);
      setError(err instanceof Error ? err.message : 'Failed to upload image. Please try again.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (isUploading) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const isVideoPreview =
    value &&
    (value.includes('.m3u8') || value.includes('.mp4') || value.includes('.webm'));

  return (
    <div className="space-y-2.5 w-full">
      {/* Drag & Drop / Click Upload Box */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isUploading) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-3.5 transition-all duration-200 ${
          isDragging
            ? 'border-primary-400 bg-primary-500/15'
            : 'border-dark-600 bg-dark-800/60 hover:border-primary-500/50'
        }`}
      >
        <div className="flex flex-col sm:flex-row items-center gap-3">
          {/* Preview Box */}
          {showPreview && (
            <div className="relative w-28 h-20 rounded-lg overflow-hidden bg-dark-900 border border-dark-700 flex-shrink-0 flex items-center justify-center">
              {value ? (
                <>
                  {isVideoPreview ? (
                    <video
                      src={value}
                      className="w-full h-full object-cover"
                      muted
                      loop
                      playsInline
                      autoPlay
                    />
                  ) : (
                    <img
                      src={value}
                      alt="Thumbnail preview"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onChange('');
                      setUploadStatus(null);
                      setError(null);
                    }}
                    className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/75 hover:bg-red-600 text-white flex items-center justify-center transition-colors"
                    title="Clear thumbnail"
                  >
                    <X size={12} />
                  </button>
                </>
              ) : (
                <ImageIcon size={24} className="text-dark-500" />
              )}
            </div>
          )}

          {/* Upload Prompt & Button */}
          <div className="flex-1 text-center sm:text-left min-w-0">
            <p className="text-sm font-semibold text-dark-100">
              {isUploading ? 'Uploading thumbnail image...' : 'Upload Thumbnail Image'}
            </p>
            <p className="text-xs text-dark-400 mt-0.5">
              Click the button or drag &amp; drop JPG, PNG, or WebP (max 15 MB)
            </p>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="flex items-center justify-center gap-2 px-4 py-2.5 bg-primary-600 hover:bg-primary-500 disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-all duration-200 shrink-0 shadow-md shadow-primary-600/20"
            title="Choose image from device"
          >
            {isUploading ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>Uploading...</span>
              </>
            ) : (
              <>
                <Upload size={16} />
                <span>{value ? 'Change Image' : 'Upload Image'}</span>
              </>
            )}
          </button>

          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/*"
            className="hidden"
          />
        </div>
      </div>

      {/* Status / Error Feedback */}
      {uploadStatus && (
        <div className="flex items-center gap-2 text-xs text-green-400">
          <CheckCircle2 size={14} className="shrink-0" />
          <span className="truncate">{uploadStatus}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 text-xs text-red-400">
          <AlertCircle size={14} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Direct URL Input (auto-filled after upload or paste manually) */}
      <input
        type="url"
        value={value}
        onChange={(e) => {
          setError(null);
          onChange(e.target.value);
        }}
        placeholder={placeholder}
        className={`w-full ${className}`}
        disabled={isUploading}
      />
    </div>
  );
};
