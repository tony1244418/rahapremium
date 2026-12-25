// Cloudflare Worker: R2 Multipart Upload & Download Proxy for RahaPremium
// Bindings:
//   - MOVIES_BUCKET (R2Bucket): rahapremium-movies
//   - PUBLIC_BASE_URL (string): https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev
//   - UPLOAD_SECRET (secret_text): server-side secret for upload auth & HMAC ticket verification

const ALLOWED_PREFIXES = ['movies/', 'thumbnails/', 'uploads/'];
const MAX_SINGLE_PART_BYTES = 100 * 1024 * 1024; // 100 MB

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Upload-Token, X-Upload-Ticket, Range',
    'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Type, Accept-Ranges, Content-Range, Content-Disposition',
    'Access-Control-Max-Age': '86400',
    ...extra,
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
  });
}

function encodeObjectKeyPath(key) {
  return key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function validateObjectKey(key) {
  if (!key || typeof key !== 'string') return 'Missing object key';
  if (key.length > 512) return 'Object key too long';
  if (key.startsWith('/') || key.includes('..') || key.includes('\\')) return 'Invalid object key';
  if (!ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return `Object key must start with one of: ${ALLOWED_PREFIXES.join(', ')}`;
  }
  return null;
}

function base64UrlToUint8Array(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifyStaticToken(provided, expected) {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

async function verifySignedTicket(ticket, expectedSecret, requestedKey) {
  if (!ticket || !expectedSecret || !requestedKey) return false;
  const parts = ticket.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  try {
    const encoder = new TextEncoder();
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      encoder.encode(expectedSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = base64UrlToUint8Array(sigB64);
    const validSig = await crypto.subtle.verify('HMAC', hmacKey, sigBytes, encoder.encode(payloadB64));
    if (!validSig) return false;

    const payloadBytes = base64UrlToUint8Array(payloadB64);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (!payload || typeof payload.exp !== 'number' || typeof payload.key !== 'string') {
      return false;
    }
    if (Date.now() > payload.exp) return false;
    return payload.key === requestedKey;
  } catch {
    return false;
  }
}

async function authorizeUpload(request, env, requestedKey, allowTicket = true) {
  const token = request.headers.get('X-Upload-Token');
  if (token && (await verifyStaticToken(token, env.UPLOAD_SECRET))) {
    return true;
  }
  if (allowTicket) {
    const ticket = request.headers.get('X-Upload-Ticket');
    if (ticket && (await verifySignedTicket(ticket, env.UPLOAD_SECRET, requestedKey))) {
      return true;
    }
  }
  return false;
}

function buildPublicUrls(env, requestUrl, key) {
  const encodedPath = encodeObjectKeyPath(key);
  const publicBase = (env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  const workerOrigin = new URL(requestUrl).origin;
  return {
    publicUrl: publicBase ? `${publicBase}/${encodedPath}` : `${workerOrigin}/download/${encodedPath}`,
    downloadUrl: `${workerOrigin}/download/${encodedPath}`,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    try {
      // Health check
      if (request.method === 'GET' && pathname === '/health') {
        return jsonResponse({
          ok: true,
          bucket: 'rahapremium-movies',
          publicBaseUrl: env.PUBLIC_BASE_URL,
        });
      }

      // Public direct download endpoint (sets Content-Disposition: attachment)
      if ((request.method === 'GET' || request.method === 'HEAD') && pathname.startsWith('/download/')) {
        const rawKey = pathname.slice('/download/'.length);
        const key = rawKey.split('/').map((s) => decodeURIComponent(s)).join('/');
        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);

        const object = request.method === 'HEAD'
          ? await env.MOVIES_BUCKET.head(key)
          : await env.MOVIES_BUCKET.get(key, { range: request.headers });

        if (!object) {
          return jsonResponse({ error: 'Object not found' }, 404);
        }

        const headers = new Headers(corsHeaders());
        object.writeHttpMetadata(headers);
        headers.set('ETag', object.httpEtag);
        headers.set('Accept-Ranges', 'bytes');
        const filename = (searchParams.get('filename') || key.split('/').pop() || 'movie.mp4')
          .replace(/["\r\n]/g, '');
        headers.set('Content-Disposition', `attachment; filename="${filename}"`);

        if (request.method === 'HEAD') {
          headers.set('Content-Length', String(object.size));
          return new Response(null, { status: 200, headers });
        }

        const rangeHeader = request.headers.get('Range');
        if (rangeHeader && object.range && 'offset' in object.range && 'length' in object.range) {
          const offset = object.range.offset ?? 0;
          const length = object.range.length ?? (object.size - offset);
          const end = offset + length - 1;
          headers.set('Content-Range', `bytes ${offset}-${end}/${object.size}`);
          headers.set('Content-Length', String(length));
          return new Response(object.body, { status: 206, headers });
        }

        headers.set('Content-Length', String(object.size));
        return new Response(object.body, { status: 200, headers });
      }

      // 1. Start multipart upload
      if (request.method === 'POST' && pathname === '/multipart/create') {
        const body = await request.json();
        const key = body?.key;
        const contentType = body?.contentType || 'video/mp4';

        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);

        if (!(await authorizeUpload(request, env, key, true))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }

        const multipartUpload = await env.MOVIES_BUCKET.createMultipartUpload(key, {
          httpMetadata: {
            contentType,
            cacheControl: 'public, max-age=31536000, immutable',
          },
        });

        console.log(JSON.stringify({ event: 'multipart_create', key, uploadId: multipartUpload.uploadId }));
        return jsonResponse({
          uploadId: multipartUpload.uploadId,
          key: multipartUpload.key,
        });
      }

      // 2. Upload single multipart chunk (streamed straight to R2)
      if (request.method === 'PUT' && pathname === '/multipart/part') {
        const key = searchParams.get('key');
        const uploadId = searchParams.get('uploadId');
        const partNumber = Number(searchParams.get('partNumber'));

        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);
        if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
          return jsonResponse({ error: 'Invalid uploadId or partNumber' }, 400);
        }

        if (!(await authorizeUpload(request, env, key, true))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }

        const contentLengthHeader = request.headers.get('Content-Length');
        const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (!Number.isFinite(contentLength) || contentLength <= 0) {
          return jsonResponse({ error: 'Valid Content-Length header is required' }, 411);
        }
        if (contentLength > MAX_SINGLE_PART_BYTES) {
          return jsonResponse({ error: 'Part exceeds 100 MB limit' }, 413);
        }
        if (!request.body) {
          return jsonResponse({ error: 'Missing request body' }, 400);
        }

        const multipartUpload = env.MOVIES_BUCKET.resumeMultipartUpload(key, uploadId);
        const uploadedPart = await multipartUpload.uploadPart(partNumber, request.body);

        return jsonResponse({
          partNumber: uploadedPart.partNumber,
          etag: uploadedPart.etag,
        });
      }

      // 3. Complete multipart upload
      if (request.method === 'POST' && pathname === '/multipart/complete') {
        const body = await request.json();
        const key = body?.key;
        const uploadId = body?.uploadId;
        const parts = body?.parts;

        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);
        if (!uploadId || !Array.isArray(parts) || parts.length === 0) {
          return jsonResponse({ error: 'Missing uploadId or parts' }, 400);
        }

        if (!(await authorizeUpload(request, env, key, true))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }

        const sortedParts = parts
          .map((p) => ({ partNumber: Number(p.partNumber), etag: String(p.etag) }))
          .sort((a, b) => a.partNumber - b.partNumber);

        const multipartUpload = env.MOVIES_BUCKET.resumeMultipartUpload(key, uploadId);
        const object = await multipartUpload.complete(sortedParts);
        const urls = buildPublicUrls(env, request.url, key);

        console.log(JSON.stringify({ event: 'multipart_complete', key, size: object.size, parts: sortedParts.length }));
        return jsonResponse({
          key: object.key,
          size: object.size,
          etag: object.etag,
          ...urls,
        });
      }

      // 4. Abort multipart upload
      if (request.method === 'DELETE' && pathname === '/multipart/abort') {
        const key = searchParams.get('key');
        const uploadId = searchParams.get('uploadId');

        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);
        if (!uploadId) return jsonResponse({ error: 'Missing uploadId' }, 400);

        if (!(await authorizeUpload(request, env, key, true))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }

        const multipartUpload = env.MOVIES_BUCKET.resumeMultipartUpload(key, uploadId);
        await multipartUpload.abort();
        console.log(JSON.stringify({ event: 'multipart_abort', key, uploadId }));
        return jsonResponse({ aborted: true, key, uploadId });
      }

      // 5. Direct single-request upload for small files (posters/thumbnails <= 25 MB)
      if (request.method === 'PUT' && pathname === '/object') {
        const key = searchParams.get('key');
        const keyErr = validateObjectKey(key);
        if (keyErr) return jsonResponse({ error: keyErr }, 400);

        if (!(await authorizeUpload(request, env, key, true))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }

        const contentLengthHeader = request.headers.get('Content-Length');
        const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (!Number.isFinite(contentLength) || contentLength <= 0) {
          return jsonResponse({ error: 'Valid Content-Length header is required' }, 411);
        }
        if (contentLength > MAX_SINGLE_PART_BYTES) {
          return jsonResponse({ error: 'Use /multipart endpoints for files over 100 MB' }, 413);
        }
        if (!request.body) {
          return jsonResponse({ error: 'Missing request body' }, 400);
        }

        const contentType = request.headers.get('Content-Type') || 'application/octet-stream';
        const object = await env.MOVIES_BUCKET.put(key, request.body, {
          httpMetadata: {
            contentType,
            cacheControl: 'public, max-age=31536000, immutable',
          },
        });
        const urls = buildPublicUrls(env, request.url, key);

        console.log(JSON.stringify({ event: 'object_put', key, size: object.size }));
        return jsonResponse({
          key: object.key,
          size: object.size,
          etag: object.etag,
          ...urls,
        });
      }

      // 6. List objects (static admin token only)
      if (request.method === 'GET' && pathname === '/list') {
        if (!(await authorizeUpload(request, env, null, false))) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        const prefix = searchParams.get('prefix') || undefined;
        const listed = await env.MOVIES_BUCKET.list({ prefix, limit: 500 });
        return jsonResponse({
          objects: listed.objects.map((o) => ({
            key: o.key,
            size: o.size,
            uploaded: o.uploaded,
            ...buildPublicUrls(env, request.url, o.key),
          })),
          truncated: listed.truncated,
        });
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'worker_error', path: pathname, method: request.method, error: message }));
      return jsonResponse({ error: message }, 500);
    }
  },
};
