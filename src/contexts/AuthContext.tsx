'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { supabase, firebaseAuth, signInFirebaseWithCustomToken, signOutFirebaseAuth } from '@/lib/supabase';
import { usePlatformControls } from './PlatformControlContext';
import { User, AdminUser, AuthContextType } from '@/types';
import { DEVICE_KICKED_EVENT } from '@/components/DeviceConflictModal';
import { getUserDeviceLimit } from '@/lib/subscriptions';

// ─── Device session key ───────────────────────────────────────────────────────
const DEVICE_SESSION_KEY = 'raha_device_session_id';

/** Generate (or reuse) a stable per-browser device ID */
const getOrCreateDeviceId = (): string => {
  if (typeof window === 'undefined') return '';
  let id = localStorage.getItem(DEVICE_SESSION_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_SESSION_KEY, id);
  }
  return id;
};

/** Get a human-readable label for this device */
const getDeviceLabel = (): string => {
  if (typeof window === 'undefined') return 'Unknown';
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android Device';
  if (/iPhone|iPad/i.test(ua)) return 'iOS Device';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Mac/i.test(ua)) return 'Mac';
  return 'Browser';
};

// Device limits are resolved from the admin-configured package settings via
// `getUserDeviceLimit` (see '@/lib/subscriptions'), considering both the
// general and Live TV subscriptions.

interface ActiveSession {
  deviceId: string;
  lastSeenAt: string;
  deviceLabel: string;
}

// Helper to safely convert timestamps to dates
const toDate = (dateStr: string | null | undefined): Date => {
  if (!dateStr) return new Date();
  return new Date(dateStr);
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { toggles: platformToggles, loading: platformControlsLoading } = usePlatformControls();
  const isInitializedRef = React.useRef(false);
  // Tracks the last Supabase auth user id we processed, so token refreshes
  // (which fire on tab focus) don't trigger a full reload of the app/admin panel.
  const lastAuthIdRef = React.useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let intervalId: NodeJS.Timeout;

    const checkLocalSession = async () => {
      const storedUid = localStorage.getItem('supabase_uid');
      const storedPhone = localStorage.getItem('supabase_phone');

      if (storedUid && storedPhone) {
        try {
          const deviceId = getOrCreateDeviceId();
          const deviceLabel = getDeviceLabel();

          // Wait for Firebase Auth persistence before checking currentUser
          await firebaseAuth.authStateReady();

          let userData: any = null;

          // If Firebase Auth session is missing or mismatched, restore via server Admin SDK
          if (!firebaseAuth.currentUser || firebaseAuth.currentUser.uid !== storedUid) {
            const res = await fetch('/api/auth/phone', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'restore-session',
                userId: storedUid,
                phoneNumber: storedPhone,
                deviceId,
                deviceLabel,
              }),
            });
            const json = await res.json();
            if (!res.ok || !json?.success || !json?.customToken) {
              localStorage.removeItem('supabase_uid');
              localStorage.removeItem('supabase_phone');
              return false;
            }
            await signInFirebaseWithCustomToken(json.customToken);
            userData = json.user;
          } else {
            const { data, error } = await supabase.from('rahapremium_users').select('*').eq('id', storedUid).single();
            if (!error && data) {
              userData = data;
              // Add/update this device in active_sessions
              const limit = await getUserDeviceLimit(userData);
              let sessions: ActiveSession[] = Array.isArray((userData as any).active_sessions) ? (userData as any).active_sessions : [];
              sessions = sessions.filter(s => s.deviceId !== deviceId);
              while (sessions.length >= limit) {
                sessions.sort((a, b) => new Date(a.lastSeenAt).getTime() - new Date(b.lastSeenAt).getTime());
                sessions.shift();
              }
              sessions.push({ deviceId, lastSeenAt: new Date().toISOString(), deviceLabel });
              await supabase.from('rahapremium_users').update({ active_sessions: sessions, current_device_id: deviceId }).eq('id', storedUid);
            }
          }

          if (userData) {
            const loadedUser: User = {
              ...(userData as any),
              uid: (userData as any).id,
              phoneNumber: (userData as any).phone_number,
              displayName: (userData as any).display_name,
              username: (userData as any).username || (userData as any).display_name || '',
              profilePhotoURL: (userData as any).profile_photo_url,
              isBlocked: (userData as any).is_blocked,
              isAdult: true,
              createdAt: toDate((userData as any).created_at),
              lastLoginAt: toDate((userData as any).last_login_at),
              subscription: (userData as any).subscription,
              subscriptionHistory: (userData as any).subscription_history || [],
              paymentHistory: (userData as any).payment_history || [],
              contentAccesses: (userData as any).content_accesses || [],
              liveTvSubscription: (userData as any).live_tv_subscription || null,
              liveTvSubscriptionHistory: (userData as any).live_tv_subscription_history || [],
            };

            setUser(loadedUser);
            setAdminUser(null);
            setLoading(false);
            return true;
          }
        } catch (error: any) {
          console.error('Error restoring user session:', error);
          if (typeof window !== 'undefined') {
            localStorage.setItem('raha_debug_error', `Error restoring session: ${error.message || error.toString()}\nStack: ${error.stack || ''}`);
          }
        }
      }
      return false;
    };

    const { data: { subscription: authSubscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      // Token refreshes fire when the tab regains focus. They don't change who
      // is logged in, so skip them — otherwise the whole app (and admin panel)
      // flips to the loading state and visibly reloads on every tab switch.
      if (event === 'TOKEN_REFRESHED') {
        return;
      }
      // If the auth identity hasn't changed since we last processed it (e.g. a
      // duplicate SIGNED_IN on focus), don't reload either.
      const newAuthId = session?.user?.id ?? null;
      if (isInitializedRef.current && event !== 'SIGNED_OUT' && newAuthId === lastAuthIdRef.current) {
        return;
      }
      lastAuthIdRef.current = newAuthId;

      setLoading(true);
      
      try {
        if (session?.user) {
          await firebaseAuth.authStateReady();
          // Require an active matching Firebase Auth user so Firestore admin rules succeed
          if (firebaseAuth.currentUser && firebaseAuth.currentUser.uid === session.user.id) {
            let adminData: any = null;
            const byId = await supabase.from('admins').select('*').eq('id', session.user.id).maybeSingle();
            if (!byId.error && byId.data) {
              adminData = byId.data;
            } else if (session.user.email) {
              const byEmail = await supabase.from('admins').select('*').eq('email', session.user.email).maybeSingle();
              if (!byEmail.error && byEmail.data) {
                adminData = byEmail.data;
              }
            }

            if (adminData && adminData.is_active !== false) {
              const admin: AdminUser = {
                uid: adminData.id,
                email: adminData.email,
                displayName: adminData.display_name || session.user.user_metadata?.display_name || '',
                role: adminData.role || 'admin',
                permissions: adminData.permissions || ['manage_content', 'manage_users', 'view_analytics', 'manage_subscriptions'],
                createdAt: toDate(adminData.created_at),
                lastLoginAt: toDate(adminData.last_login_at),
                isActive: adminData.is_active
              };
              setAdminUser(admin);
              setUser(null);
            } else {
              await checkLocalSession();
            }
          } else {
            // Stale localStorage admin session without Firebase Auth — clear it
            localStorage.removeItem('supabase_auth_session');
            const sessionRestored = await checkLocalSession();
            if (!sessionRestored) {
              setUser(null);
              setAdminUser(null);
            }
          }
        } else {
          const sessionRestored = await checkLocalSession();
          if (!sessionRestored) {
            setUser(null);
            setAdminUser(null);
          }
        }
      } catch (error: any) {
        console.error('Error in auth state change:', error);
        if (typeof window !== 'undefined') {
          localStorage.setItem('raha_debug_error', `Auth state change error: ${error.message || error.toString()}`);
        }
      } finally {
        setLoading(false);
        isInitializedRef.current = true;
      }
    });

    // Setup periodic polling for user updates + device session check (every 2s)
    intervalId = setInterval(async () => {
      const storedUid = localStorage.getItem('supabase_uid');
      if (!storedUid) return;

      // DO NOT run the kick-out check if the initial session check hasn't finished.
      // We check this by seeing if the user state is set yet. If we are still loading,
      // it means checkLocalSession hasn't added us to the DB yet!
      // But wait, user is state, which is stale in this closure. 
      // We can just rely on fetching the user. BUT if they just logged in, they might not be in active_sessions yet.
      // Instead, let's look at `supabase_uid`. 
      
      const { data } = await supabase
        .from('rahapremium_users')
        .select('*')
        .eq('id', storedUid)
        .single();

      if (data) {
        // ── Device session check ────────────────────────────────────────────
        const localDeviceId = localStorage.getItem(DEVICE_SESSION_KEY);
        if (localDeviceId && isInitializedRef.current) {
          const sessions: ActiveSession[] = Array.isArray((data as any).active_sessions) ? (data as any).active_sessions : [];
          const stillActive = sessions.some(s => s.deviceId === localDeviceId);
          if (sessions.length > 0 && !stillActive) {
            // This device was removed from active_sessions → kick out
            localStorage.removeItem('supabase_uid');
            localStorage.removeItem('supabase_phone');
            setUser(null);
            setAdminUser(null);
            window.dispatchEvent(new CustomEvent(DEVICE_KICKED_EVENT));
            return;
          }
          // Throttle lastSeenAt updates to once every 5 minutes (300000ms) to reduce DB writes and race conditions
          const lastUpdateKey = `last_seen_update_${localDeviceId}`;
          const lastUpdate = localStorage.getItem(lastUpdateKey);
          const now = Date.now();
          if (!lastUpdate || now - parseInt(lastUpdate) > 300000) {
            // Fetch absolute latest to prevent race condition overwriting new logins
            const { data: latestData } = await supabase.from('rahapremium_users').select('active_sessions').eq('id', storedUid).single();
            const latestSessions: ActiveSession[] = Array.isArray((latestData as any)?.active_sessions) ? (latestData as any).active_sessions : [];
            
            const updatedSessions = latestSessions.map(s =>
              s.deviceId === localDeviceId ? { ...s, lastSeenAt: new Date().toISOString() } : s
            );
            if (JSON.stringify(updatedSessions) !== JSON.stringify(latestSessions)) {
              await supabase.from('rahapremium_users').update({ active_sessions: updatedSessions }).eq('id', storedUid);
              localStorage.setItem(lastUpdateKey, now.toString());
            }
          }
        }
        // ───────────────────────────────────────────────────────────────────

        const updatedUser: User = {
          ...(data as any),
          uid: (data as any).id,
          phoneNumber: (data as any).phone_number,
          displayName: (data as any).display_name,
          profilePhotoURL: (data as any).profile_photo_url,
          isBlocked: (data as any).is_blocked,
          isAdult: true, // Auto-verified for adult content
          createdAt: toDate((data as any).created_at),
          lastLoginAt: toDate((data as any).last_login_at),
          subscription: (data as any).subscription,
          subscriptionHistory: (data as any).subscription_history || [],
          paymentHistory: (data as any).payment_history || [],
          contentAccesses: (data as any).content_accesses || [],
          liveTvSubscription: (data as any).live_tv_subscription || null,
          liveTvSubscriptionHistory: (data as any).live_tv_subscription_history || [],
        };

        // Check subscription expiry (client-side UI reflection; authoritative writes happen server-side)
        if (updatedUser.subscription && updatedUser.subscription.isActive) {
          const now = new Date();
          const endDate = new Date(updatedUser.subscription.endDate);
          if (endDate <= now) {
            updatedUser.subscription.isActive = false;
          }
        }

        setUser(updatedUser);
      }
    }, 2000);

    return () => {
      authSubscription.unsubscribe();
      clearInterval(intervalId);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const checkPhoneExists = async (phoneNumber: string): Promise<boolean> => {
    const res = await fetch('/api/auth/phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check-phone', phoneNumber }),
    });
    const json = await res.json();
    if (!res.ok || !json?.success) {
      throw new Error(json?.error || 'FAILED_CHECK_PHONE');
    }
    return Boolean(json.exists);
  };

  const checkUsernameExists = async (username: string): Promise<boolean> => {
    const res = await fetch('/api/auth/phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check-username', username }),
    });
    const json = await res.json();
    return Boolean(json?.exists);
  };

  const signInWithPhone = async (phoneNumber: string, username?: string, displayName?: string) => {
    try {
      const deviceId = getOrCreateDeviceId();
      const deviceLabel = getDeviceLabel();

      const res = await fetch('/api/auth/phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'authenticate',
          phoneNumber,
          username,
          displayName,
          deviceId,
          deviceLabel,
        }),
      });
      const json = await res.json();

      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'AUTH_FAILED');
      }

      // Sign into real Firebase Authentication so Firestore rules recognize request.auth.uid
      if (json.customToken) {
        await signInFirebaseWithCustomToken(json.customToken);
      }

      const userData = json.user as any;
      localStorage.setItem('supabase_uid', userData.id);
      localStorage.setItem('supabase_phone', userData.phone_number || phoneNumber);

      const authedUser: User = {
        ...userData,
        uid: userData.id,
        phoneNumber: userData.phone_number || phoneNumber,
        displayName: userData.display_name || displayName || '',
        username: userData.username || username || '',
        profilePhotoURL: userData.profile_photo_url ?? null,
        isBlocked: Boolean(userData.is_blocked),
        isAdult: true,
        createdAt: toDate(userData.created_at),
        lastLoginAt: toDate(userData.last_login_at),
        subscription: userData.subscription || null,
        subscriptionHistory: userData.subscription_history || [],
        paymentHistory: userData.payment_history || [],
        contentAccesses: userData.content_accesses || [],
        liveTvSubscription: userData.live_tv_subscription || null,
        liveTvSubscriptionHistory: userData.live_tv_subscription_history || [],
      };

      setUser(authedUser);
      setAdminUser(null);
      return { isNewUser: Boolean(json.isNewUser), user: authedUser };
    } catch (error: any) {
      console.error('Sign in error:', error);
      throw error;
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      
      if (error) throw error;
      
      const supabaseUser = data.user;

      if (!supabaseUser) throw new Error('ADMIN_NOT_FOUND');

      // Check if admin exists in admins table (lookup by UID first, then email)
      let adminRecord: any = null;
      if (supabaseUser.id) {
        const byId = await supabase.from('admins').select('*').eq('id', supabaseUser.id).maybeSingle();
        if (!byId.error && byId.data) adminRecord = byId.data;
      }
      if (!adminRecord && supabaseUser.email) {
        const byEmail = await supabase.from('admins').select('*').eq('email', supabaseUser.email).maybeSingle();
        if (!byEmail.error && byEmail.data) adminRecord = byEmail.data;
      }

      if (!adminRecord) {
        throw new Error('ADMIN_NOT_FOUND');
      }

      if (adminRecord.is_active === false) {
        throw new Error('ADMIN_DEACTIVATED');
      }

      await supabase.from('admins').update({ last_login_at: new Date().toISOString() }).eq('id', adminRecord.id);

      const admin: AdminUser = {
        uid: (adminRecord as any).id,
        email: (adminRecord as any).email,
        displayName: (adminRecord as any).display_name || '',
        role: (adminRecord as any).role || 'admin',
        permissions: (adminRecord as any).permissions || ['manage_content', 'manage_users', 'view_analytics', 'manage_subscriptions'],
        createdAt: toDate((adminRecord as any).created_at),
        lastLoginAt: new Date(),
        isActive: (adminRecord as any).is_active
      };
      setAdminUser(admin);
      setUser(null);
    } catch (error: any) {
      console.error('Admin sign in error:', error);
      if (error.message.includes('Invalid login credentials')) {
        throw new Error('ADMIN_NOT_FOUND');
      } else if (error.message.includes('Email not confirmed')) {
        throw new Error('ADMIN_DEACTIVATED');
      }
      throw error;
    }
  };

  const signOut = async () => {
    try {
      const storedUid = localStorage.getItem('supabase_uid');
      const localDeviceId = localStorage.getItem(DEVICE_SESSION_KEY);
      if (storedUid && localDeviceId) {
        // Remove only this device from active_sessions
        const { data } = await supabase.from('rahapremium_users').select('active_sessions').eq('id', storedUid).single();
        if (data) {
          const sessions: ActiveSession[] = Array.isArray((data as any).active_sessions) ? (data as any).active_sessions : [];
          const updated = sessions.filter(s => s.deviceId !== localDeviceId);
          await supabase.from('rahapremium_users').update({ active_sessions: updated, current_device_id: null }).eq('id', storedUid);
        }
      }
      localStorage.removeItem('supabase_uid');
      localStorage.removeItem('supabase_phone');
      setUser(null);
      setAdminUser(null);
      await signOutFirebaseAuth().catch(() => {});
      await supabase.auth.signOut();
    } catch (error) {
      console.error('Sign out error:', error);
      throw error;
    }
  };

  /**
   * Called when user taps "Endelea Hapa" (Continue Here) in the conflict modal.
   * Generates a fresh device ID for this browser and writes it to the DB,
   * which will cause the other device's polling loop to detect a mismatch
   * and log itself out automatically within ~15 seconds.
   */
  const claimDeviceSession = async (userId: string) => {
    try {
      const newDeviceId = crypto.randomUUID();
      localStorage.setItem(DEVICE_SESSION_KEY, newDeviceId);
      await supabase
        .from('rahapremium_users')
        .update({ current_device_id: newDeviceId })
        .eq('id', userId);
    } catch (error) {
      console.error('claimDeviceSession error:', error);
    }
  };

  const refreshUserData = async () => {
    try {
      if (user) {
        const { data } = await supabase.from('rahapremium_users').select('*').eq('id', user.uid).single();
        if (data) {
          const updatedUser: User = {
            ...(data as any),
            uid: (data as any).id,
            phoneNumber: (data as any).phone_number,
            displayName: (data as any).display_name,
            username: (data as any).username || '',
            profilePhotoURL: (data as any).profile_photo_url,
            isBlocked: (data as any).is_blocked,
            isAdult: true, // Auto-verified for adult content
            createdAt: toDate((data as any).created_at),
            lastLoginAt: toDate((data as any).last_login_at),
            subscription: (data as any).subscription,
            subscriptionHistory: (data as any).subscription_history || [],
            paymentHistory: (data as any).payment_history || [],
            contentAccesses: (data as any).content_accesses || [],
            liveTvSubscription: (data as any).live_tv_subscription || null,
            liveTvSubscriptionHistory: (data as any).live_tv_subscription_history || [],
          };
          setUser(updatedUser);
        }
      }
    } catch (error) {
      console.error('Error refreshing user data:', error);
    }
  };

  const updateUserProfile = async (data: Partial<User>) => {
    if (!user) throw new Error('No user logged in');

    try {
      const updatePayload: any = { updated_at: new Date().toISOString() };
      if (data.displayName !== undefined) updatePayload.display_name = data.displayName;
      if (data.username !== undefined) updatePayload.username = data.username;
      if (data.profilePhotoURL !== undefined) updatePayload.profile_photo_url = data.profilePhotoURL;
      
      const { error } = await supabase.from('rahapremium_users').update(updatePayload).eq('id', user.uid);
      if (error) throw error;
      setUser({ ...user, ...data });
    } catch (error) {
      console.error('Update profile error:', error);
      throw error;
    }
  };

  const value: AuthContextType = {
    user,
    adminUser,
    loading,
    signInWithPhone,
    signInWithEmail,
    signOut,
    updateUserProfile,
    checkPhoneExists,
    checkUsernameExists,
    refreshUserData,
    claimDeviceSession,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
