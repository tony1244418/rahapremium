import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { supabaseServer } from '@/lib/supabase-server';

const TICKET_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours for large multi-GB movie uploads

function getR2Config() {
  const workerUrl = (process.env.R2_UPLOAD_WORKER_URL || '').trim().replace(/\/+$/, '');
  const uploadSecret = (process.env.R2_UPLOAD_SECRET || '').trim();
  const publicBaseUrl = (
    process.env.R2_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_R2_PUBLIC_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');

  return { workerUrl, uploadSecret, publicBaseUrl };
}

function slugifyFilename(filename: string): { base: string; ext: string } {
  const trimmed = (filename || 'movie.mp4').trim();
  const lastDot = trimmed.lastIndexOf('.');
  const rawBase = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
  const rawExt = lastDot > 0 ? trimmed.slice(lastDot).toLowerCase() : '.mp4';

  const safeExt = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '.mp4';
  const safeBase =
    rawBase
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'movie';

  return { base: safeBase, ext: safeExt };
}

function signUploadTicket(secret: string, key: string): string {
  const payload = {
    key,
    exp: Date.now() + TICKET_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

async function authorizeAdmin(request: NextRequest): Promise<NextResponse | null> {
  // Primary check using existing verifyAdminRequest
  const standardErr = await verifyAdminRequest(request);
  if (!standardErr) return null;

  // Fallback for Firestore adapter bearer tokens (`admin_token_<adminId>`)
  // across stateless server instances where in-memory auth session is empty.
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer admin_token_')) {
    return standardErr;
  }

  const adminId = authHeader.slice('Bearer admin_token_'.length).trim();
  if (!adminId) return standardErr;

  try {
    const { data: admin, error } = await supabaseServer
      .from('admins')
      .select('id, is_active')
      .eq('id', adminId)
      .single();

    if (!error && admin && (admin as any).is_active !== false) {
      return null;
    }
  } catch {
    // Fall through to standard 401
  }

  return standardErr;
}

export async function GET(request: NextRequest) {
  const authError = await authorizeAdmin(request);
  if (authError) return authError;

  const { workerUrl, uploadSecret, publicBaseUrl } = getR2Config();
  return NextResponse.json({
    success: true,
    configured: Boolean(workerUrl && uploadSecret),
    publicBaseUrl: publicBaseUrl || null,
  });
}

export async function POST(request: NextRequest) {
  const authError = await authorizeAdmin(request);
  if (authError) return authError;

  const { workerUrl, uploadSecret, publicBaseUrl } = getR2Config();
  if (!workerUrl || !uploadSecret) {
    return NextResponse.json(
      {
        success: false,
        error:
          'Cloudflare R2 upload is not configured on the server. Set R2_UPLOAD_WORKER_URL and R2_UPLOAD_SECRET in environment variables.',
      },
      { status: 503 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const filename = typeof body?.filename === 'string' ? body.filename : 'movie.mp4';
    const contentType =
      typeof body?.contentType === 'string' && body.contentType.trim()
        ? body.contentType.trim()
        : 'video/mp4';
    const category = typeof body?.category === 'string' ? body.category.toLowerCase() : 'sw';

    let folder = 'movies/zilizotafsiriwa';
    if (category === 'en' || category === 'english') {
      folder = 'movies/english';
    } else if (category === 'thumbnails' || category === 'thumbnail') {
      folder = 'thumbnails';
    }

    const { base, ext } = slugifyFilename(filename);
    const uniqueSuffix = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const key = `${folder}/${base}-${uniqueSuffix}${ext}`;
    const ticket = signUploadTicket(uploadSecret, key);

    const encodedPath = key
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const downloadUrl = `${workerUrl}/download/${encodedPath}`;
    const publicUrl = publicBaseUrl ? `${publicBaseUrl}/${encodedPath}` : downloadUrl;

    return NextResponse.json({
      success: true,
      workerUrl,
      key,
      contentType,
      ticket,
      publicUrl,
      downloadUrl,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to prepare R2 upload',
      },
      { status: 500 }
    );
  }
}
