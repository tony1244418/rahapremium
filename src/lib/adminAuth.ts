import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';

function getAdminSupabase() {
  return supabaseServer;
}

/**
 * Extracts the Bearer token from an Authorization header.
 */
function extractToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim();
}

/**
 * Verifies that the incoming request comes from an authenticated, active administrator.
 *
 * Returns `null` if verification succeeds (caller can proceed).
 * Returns a `NextResponse` with status 401 if the request is unauthorized.
 *
 * Usage in an API route:
 *
 *   const authError = await verifyAdminRequest(request);
 *   if (authError) return authError;
 *
 */
export async function verifyAdminRequest(request: NextRequest): Promise<NextResponse | null> {
  const token = extractToken(request);

  if (!token) {
    return NextResponse.json(
      { error: 'Unauthorized: missing token' },
      { status: 401 }
    );
  }

  const adminSupabase = getAdminSupabase();

  // Validate the token with Firebase Admin Auth
  const { data: { user }, error: authError } = await adminSupabase.auth.getUser(token);

  if (authError || !user || (!user.id && !user.email)) {
    return NextResponse.json(
      { error: 'Unauthorized: invalid session' },
      { status: 401 }
    );
  }

  // Confirm the authenticated user is an active admin (lookup by UID first, then email)
  let admin: any = null;
  if (user.id) {
    const byId = await adminSupabase
      .from('admins')
      .select('id, is_active')
      .eq('id', user.id)
      .maybeSingle();
    if (!byId.error && byId.data) {
      admin = byId.data;
    }
  }
  if (!admin && user.email) {
    const byEmail = await adminSupabase
      .from('admins')
      .select('id, is_active')
      .eq('email', user.email)
      .maybeSingle();
    if (!byEmail.error && byEmail.data) {
      admin = byEmail.data;
    }
  }

  if (!admin || admin.is_active === false) {
    return NextResponse.json(
      { error: 'Unauthorized: not an active administrator' },
      { status: 401 }
    );
  }

  return null; // ✅ Authorized
}
