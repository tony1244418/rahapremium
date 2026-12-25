import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdminAuth, getFirebaseAdminDb } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

const DEFAULT_DEVICE_LIMITS: Record<string, number> = {
  FEDHA: 1,
  CHUMA: 1,
  DHAHABU: 1,
  ALMASI: 2,
  MALKIA: 4,
};

interface ActiveSession {
  deviceId: string;
  lastSeenAt: string;
  deviceLabel: string;
}

function normalizePhoneNumber(raw: string): string {
  const cleaned = (raw || '').trim().replace(/\s+/g, '');
  if (cleaned.startsWith('0')) {
    return `+255${cleaned.substring(1)}`;
  }
  return cleaned;
}

function isValidTanzanianPhone(phone: string): boolean {
  return /^(\+255|0)(6|7)\d{8}$/.test(phone);
}

function isSubActive(sub: any): boolean {
  return !!sub && sub.isActive === true && !!sub.endDate && new Date(sub.endDate) > new Date();
}

async function resolveDeviceLimit(userData: any): Promise<number> {
  const db = getFirebaseAdminDb();
  let limit = 1;

  const readConfig = async (id: string): Promise<Record<string, any>> => {
    try {
      const snap = await db.collection('admin_settings').doc(id).get();
      if (!snap.exists) return {};
      const raw = snap.data()?.data;
      return typeof raw === 'string' ? JSON.parse(raw) : raw || {};
    } catch {
      return {};
    }
  };

  const [generalConfig, liveTvConfig] = await Promise.all([
    readConfig('packages'),
    readConfig('packages_livetv'),
  ]);

  if (isSubActive(userData?.subscription)) {
    const pkg = userData.subscription?.packageType;
    const configured = generalConfig?.[pkg]?.maxDevices;
    limit = Math.max(limit, typeof configured === 'number' && configured > 0 ? configured : (DEFAULT_DEVICE_LIMITS[pkg] ?? 1));
  }
  if (isSubActive(userData?.live_tv_subscription)) {
    const pkg = userData.live_tv_subscription?.packageType;
    const configured = liveTvConfig?.[pkg]?.maxDevices;
    limit = Math.max(limit, typeof configured === 'number' && configured > 0 ? configured : (DEFAULT_DEVICE_LIMITS[pkg] ?? 1));
  }
  return Math.min(10, Math.max(1, limit));
}

async function isRegistrationEnabled(): Promise<boolean> {
  try {
    const snap = await getFirebaseAdminDb().collection('admin_settings').doc('toggleControls').get();
    if (!snap.exists) return true;
    const raw = snap.data()?.data;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed.registrations === 'boolean') {
      return parsed.registrations;
    }
    return true;
  } catch {
    return true;
  }
}

async function generateUniqueUsername(preferred: string): Promise<string> {
  const db = getFirebaseAdminDb();
  let base = (preferred || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32);
  if (!base) base = 'user';

  let candidate = base;
  for (let i = 1; i <= 50; i++) {
    const snap = await db
      .collection('rahapremium_users')
      .where('username', '==', candidate)
      .limit(1)
      .get();
    if (snap.empty) return candidate;
    candidate = `${base}${i}`;
  }
  return `${base}${crypto.randomBytes(3).toString('hex')}`;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === 'string' ? body.action : 'authenticate';
    const db = getFirebaseAdminDb();

    // 1. Check whether phone number already has an account (no PII leaked)
    if (action === 'check-phone') {
      const phone = normalizePhoneNumber(body?.phoneNumber || '');
      if (!isValidTanzanianPhone(phone)) {
        return NextResponse.json({ success: false, error: 'INVALID_PHONE' }, { status: 400 });
      }
      const snap = await db
        .collection('rahapremium_users')
        .where('phone_number', '==', phone)
        .limit(1)
        .get();
      return NextResponse.json({ success: true, exists: !snap.empty });
    }

    // 2. Check whether username is already taken
    if (action === 'check-username') {
      const username = String(body?.username || '').trim().toLowerCase();
      if (!username) {
        return NextResponse.json({ success: true, exists: false });
      }
      const snap = await db
        .collection('rahapremium_users')
        .where('username', '==', username)
        .limit(1)
        .get();
      return NextResponse.json({ success: true, exists: !snap.empty });
    }

    // 3. Restore an existing device session and refresh Firebase Custom Token
    if (action === 'restore-session') {
      const userId = String(body?.userId || '').trim();
      const phone = normalizePhoneNumber(body?.phoneNumber || '');
      const deviceId = String(body?.deviceId || '').trim();
      const deviceLabel = String(body?.deviceLabel || 'Browser').slice(0, 120);

      if (!userId || !phone) {
        return NextResponse.json({ success: false, error: 'MISSING_SESSION' }, { status: 400 });
      }

      const docRef = db.collection('rahapremium_users').doc(userId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return NextResponse.json({ success: false, error: 'USER_NOT_FOUND' }, { status: 404 });
      }

      const userData = { id: snap.id, ...snap.data() } as any;
      if (normalizePhoneNumber(userData.phone_number || '') !== phone) {
        return NextResponse.json({ success: false, error: 'SESSION_MISMATCH' }, { status: 403 });
      }
      if (userData.is_blocked) {
        return NextResponse.json({ success: false, error: 'ACCOUNT_BLOCKED' }, { status: 403 });
      }

      const nowIso = new Date().toISOString();
      let sessions: ActiveSession[] = Array.isArray(userData.active_sessions)
        ? [...userData.active_sessions]
        : [];

      if (deviceId) {
        const limit = await resolveDeviceLimit(userData);
        sessions = sessions.filter((s) => s.deviceId !== deviceId);
        while (sessions.length >= limit) {
          sessions.sort((a, b) => new Date(a.lastSeenAt).getTime() - new Date(b.lastSeenAt).getTime());
          sessions.shift();
        }
        sessions.push({ deviceId, lastSeenAt: nowIso, deviceLabel });
        await docRef.update({
          active_sessions: sessions,
          current_device_id: deviceId,
          updated_at: nowIso,
        });
        userData.active_sessions = sessions;
        userData.current_device_id = deviceId;
      }

      const customToken = await getFirebaseAdminAuth().createCustomToken(userId, { role: 'user' });
      return NextResponse.json({ success: true, user: userData, customToken });
    }

    // 4. Sign in existing user OR register new user by phone number
    if (action === 'authenticate') {
      const phone = normalizePhoneNumber(body?.phoneNumber || '');
      if (!isValidTanzanianPhone(phone)) {
        return NextResponse.json({ success: false, error: 'INVALID_PHONE' }, { status: 400 });
      }

      const displayName = String(body?.displayName || '').trim().slice(0, 100);
      const requestedUsername = String(body?.username || '').trim();
      const deviceId = String(body?.deviceId || crypto.randomUUID()).slice(0, 128);
      const deviceLabel = String(body?.deviceLabel || 'Browser').slice(0, 120);
      const nowIso = new Date().toISOString();

      const existingSnap = await db
        .collection('rahapremium_users')
        .where('phone_number', '==', phone)
        .limit(1)
        .get();

      if (existingSnap.empty) {
        if (!displayName) {
          return NextResponse.json(
            { success: false, error: 'NEW_USER_NEEDS_INFO' },
            { status: 400 }
          );
        }

        const registrationsOpen = await isRegistrationEnabled();
        if (!registrationsOpen) {
          return NextResponse.json(
            { success: false, error: 'REGISTRATION_DISABLED' },
            { status: 403 }
          );
        }

        const username = await generateUniqueUsername(requestedUsername || displayName);
        const userId = `user_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;

        const newUserDoc = {
          id: userId,
          phone_number: phone,
          display_name: displayName,
          username,
          profile_photo_url: null,
          is_blocked: false,
          is_adult: true,
          role: 'user',
          subscription: null,
          subscription_history: [],
          payment_history: [],
          content_accesses: [],
          live_tv_subscription: null,
          live_tv_subscription_history: [],
          current_device_id: deviceId,
          active_sessions: [{ deviceId, lastSeenAt: nowIso, deviceLabel }],
          created_at: nowIso,
          last_login_at: nowIso,
          updated_at: nowIso,
        };

        await db.collection('rahapremium_users').doc(userId).set(newUserDoc);
        const customToken = await getFirebaseAdminAuth().createCustomToken(userId, { role: 'user' });

        return NextResponse.json({
          success: true,
          isNewUser: true,
          user: newUserDoc,
          customToken,
        });
      }

      // Existing user login
      const doc = existingSnap.docs[0];
      const userData = { id: doc.id, ...doc.data() } as any;

      if (userData.is_blocked) {
        return NextResponse.json(
          { success: false, error: 'ACCOUNT_BLOCKED' },
          { status: 403 }
        );
      }

      const limit = await resolveDeviceLimit(userData);
      let sessions: ActiveSession[] = Array.isArray(userData.active_sessions)
        ? [...userData.active_sessions]
        : [];
      sessions = sessions.filter((s) => s.deviceId !== deviceId);
      while (sessions.length >= limit) {
        sessions.sort((a, b) => new Date(a.lastSeenAt).getTime() - new Date(b.lastSeenAt).getTime());
        sessions.shift();
      }
      sessions.push({ deviceId, lastSeenAt: nowIso, deviceLabel });

      await doc.ref.update({
        last_login_at: nowIso,
        updated_at: nowIso,
        current_device_id: deviceId,
        active_sessions: sessions,
      });

      const updatedUser = {
        ...userData,
        last_login_at: nowIso,
        updated_at: nowIso,
        current_device_id: deviceId,
        active_sessions: sessions,
      };

      const customToken = await getFirebaseAdminAuth().createCustomToken(doc.id, { role: 'user' });
      return NextResponse.json({
        success: true,
        isNewUser: false,
        user: updatedUser,
        customToken,
      });
    }

    return NextResponse.json({ success: false, error: 'INVALID_ACTION' }, { status: 400 });
  } catch (error: any) {
    console.error('[api/auth/phone] error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Authentication failed' },
      { status: 500 }
    );
  }
}
