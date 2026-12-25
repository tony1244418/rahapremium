import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdminAuth, getFirebaseAdminDb } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

const PRIMARY_ADMIN_UID = 'admin_env_primary';

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf-8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf-8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export async function POST(request: NextRequest) {
  try {
    const expectedUsername = (process.env.ADMIN_USERNAME || '').trim();
    const expectedPassword = process.env.ADMIN_PASSWORD || '';

    if (!expectedUsername || !expectedPassword) {
      return NextResponse.json(
        {
          success: false,
          error: 'Admin credentials are not configured on the server (set ADMIN_USERNAME and ADMIN_PASSWORD).',
        },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawIdentifier = String(body?.username ?? body?.email ?? '').trim();
    const rawPassword = String(body?.password ?? '');

    if (!rawIdentifier || !rawPassword) {
      return NextResponse.json(
        { success: false, error: 'INVALID_CREDENTIALS' },
        { status: 400 }
      );
    }

    const emailDomain = (process.env.NEXT_PUBLIC_EMAIL_DOMAIN || 'rahapremium.com').trim().toLowerCase();
    const expectedEmail = `${expectedUsername.toLowerCase()}@${emailDomain}`;
    const envAdminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();

    const providedLower = rawIdentifier.toLowerCase();
    const usernameMatches =
      constantTimeEquals(providedLower, expectedUsername.toLowerCase()) ||
      constantTimeEquals(providedLower, expectedEmail) ||
      (envAdminEmail.length > 0 && constantTimeEquals(providedLower, envAdminEmail));

    const passwordMatches = constantTimeEquals(rawPassword, expectedPassword);

    if (!usernameMatches || !passwordMatches) {
      return NextResponse.json(
        { success: false, error: 'INVALID_CREDENTIALS' },
        { status: 401 }
      );
    }

    const db = getFirebaseAdminDb();
    const adminAuth = getFirebaseAdminAuth();
    const nowIso = new Date().toISOString();
    const adminEmail = envAdminEmail || expectedEmail;

    // Ensure matching Firebase Auth user exists with email & admin custom claims
    try {
      await adminAuth.getUser(PRIMARY_ADMIN_UID);
      await adminAuth.updateUser(PRIMARY_ADMIN_UID, {
        email: adminEmail,
        displayName: expectedUsername,
      });
    } catch {
      await adminAuth.createUser({
        uid: PRIMARY_ADMIN_UID,
        email: adminEmail,
        displayName: expectedUsername,
        emailVerified: true,
      }).catch(async () => {
        // Fallback if email is already attached to another auth UID
        await adminAuth.createUser({
          uid: PRIMARY_ADMIN_UID,
          displayName: expectedUsername,
        }).catch(() => {});
      });
    }
    await adminAuth.setCustomUserClaims(PRIMARY_ADMIN_UID, {
      admin: true,
      role: 'admin',
    });

    // Ensure active admin document exists in Firestore admins/{uid}
    const adminDocRef = db.collection('admins').doc(PRIMARY_ADMIN_UID);
    const existingSnap = await adminDocRef.get();
    const existingData = existingSnap.exists ? (existingSnap.data() as any) : null;

    const adminRecord = {
      id: PRIMARY_ADMIN_UID,
      uid: PRIMARY_ADMIN_UID,
      email: adminEmail,
      display_name: expectedUsername,
      role: 'admin',
      permissions: [
        'manage_content',
        'manage_users',
        'view_analytics',
        'manage_subscriptions',
        'moderate_content',
      ],
      is_active: true,
      created_at: existingData?.created_at || nowIso,
      last_login_at: nowIso,
    };

    await adminDocRef.set(adminRecord, { merge: true });

    // Mint a real signed Firebase Custom Token with admin claims
    const customToken = await adminAuth.createCustomToken(PRIMARY_ADMIN_UID, {
      admin: true,
      role: 'admin',
    });

    return NextResponse.json({
      success: true,
      admin: adminRecord,
      customToken,
    });
  } catch (error: any) {
    console.error('[api/admin/login] error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Admin login failed' },
      { status: 500 }
    );
  }
}
