/**
 * FIREBASE ADMIN SDK ADAPTER — Server-side (Supabase-compatible API)
 *
 * Uses `firebase-admin/firestore` and `firebase-admin/auth` on the server so
 * Next.js API routes execute with trusted server credentials while client-side
 * Firestore Security Rules (`firestore.rules`) stay strictly locked down.
 */
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, cert, applicationDefault, App } from 'firebase-admin/app';
import { getFirestore, Firestore, Query, CollectionReference, DocumentData } from 'firebase-admin/firestore';
import { getAuth, Auth } from 'firebase-admin/auth';

function resolveServiceAccount(): Record<string, any> | null {
  // 1. Raw or base64-encoded JSON in env var (recommended for Hostinger / Vercel production)
  const envJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (envJson) {
    try {
      const decoded = envJson.startsWith('{')
        ? envJson
        : Buffer.from(envJson, 'base64').toString('utf-8');
      return JSON.parse(decoded);
    } catch (err) {
      console.error('[firebase-admin] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', err);
    }
  }

  // 2. Explicit file path via env var
  const explicitPath = (
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    ''
  ).trim();
  if (explicitPath) {
    const resolved = path.isAbsolute(explicitPath)
      ? explicitPath
      : path.resolve(process.cwd(), explicitPath);
    if (fs.existsSync(resolved)) {
      return JSON.parse(fs.readFileSync(resolved, 'utf-8'));
    }
  }

  // 3. Local workspace auto-discovery (`serviceAccountKey.json` or `*firebase-adminsdk*.json`)
  try {
    const cwd = process.cwd();
    const defaultKey = path.join(cwd, 'serviceAccountKey.json');
    if (fs.existsSync(defaultKey)) {
      return JSON.parse(fs.readFileSync(defaultKey, 'utf-8'));
    }
    const entries = fs.readdirSync(cwd);
    const adminKeyFile = entries.find(
      (name) => name.endsWith('.json') && name.includes('firebase-adminsdk')
    );
    if (adminKeyFile) {
      return JSON.parse(fs.readFileSync(path.join(cwd, adminKeyFile), 'utf-8'));
    }
  } catch {
    // Ignore fs errors in restricted environments
  }

  return null;
}

let cachedAdminApp: App | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps().find((a) => a.name === 'rahapremium-admin');
  if (existing) {
    cachedAdminApp = existing;
    return existing;
  }

  const sa = resolveServiceAccount();
  const projectId =
    sa?.project_id ||
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;

  if (sa) {
    cachedAdminApp = initializeApp(
      {
        credential: cert(sa),
        projectId,
      },
      'rahapremium-admin'
    );
  } else {
    cachedAdminApp = initializeApp(
      {
        credential: applicationDefault(),
        projectId,
      },
      'rahapremium-admin'
    );
  }
  return cachedAdminApp;
}

export function getFirebaseAdminDb(): Firestore {
  return getFirestore(getFirebaseAdminApp());
}

export function getFirebaseAdminAuth(): Auth {
  return getAuth(getFirebaseAdminApp());
}

function sanitizeForFirestore<T>(data: T): T {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof data === 'object' && !(data instanceof Date)) {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (value !== undefined) {
        clean[key] = sanitizeForFirestore(value);
      }
    }
    return clean as T;
  }
  return data;
}

type OrderOpt = { ascending?: boolean };
type AdminWhereOp = '==' | '!=' | 'in' | 'array-contains' | '>' | '>=' | '<' | '<=';
type WhereClause = { field: string; op: AdminWhereOp; value: unknown };

class AdminFirestoreQueryBuilder {
  private _collection: string;
  private _wheres: WhereClause[] = [];
  private _orders: { field: string; dir: 'asc' | 'desc' }[] = [];
  private _limit: number | null = null;
  private _rangeFrom: number | null = null;
  private _rangeTo: number | null = null;
  private _updateData: Record<string, unknown> | null = null;
  private _insertData: unknown[] | null = null;
  private _upsertData: unknown[] | null = null;
  private _isDelete = false;

  constructor(collectionName: string) {
    this._collection = collectionName;
  }

  select(_fields?: string) { return this; }
  eq(field: string, value: unknown) { this._wheres.push({ field, op: '==', value }); return this; }
  neq(field: string, value: unknown) { this._wheres.push({ field, op: '!=', value }); return this; }
  in(field: string, values: unknown[]) { this._wheres.push({ field, op: 'in', value: values }); return this; }
  contains(field: string, value: unknown) { this._wheres.push({ field, op: 'array-contains', value }); return this; }
  gt(field: string, value: unknown) { this._wheres.push({ field, op: '>', value }); return this; }
  gte(field: string, value: unknown) { this._wheres.push({ field, op: '>=', value }); return this; }
  lt(field: string, value: unknown) { this._wheres.push({ field, op: '<', value }); return this; }
  lte(field: string, value: unknown) { this._wheres.push({ field, op: '<=', value }); return this; }
  order(field: string, opts?: OrderOpt) {
    this._orders.push({ field, dir: opts?.ascending === false ? 'desc' : 'asc' });
    return this;
  }
  limit(n: number) { this._limit = n; return this; }
  range(from: number, to: number) { this._rangeFrom = from; this._rangeTo = to; return this; }

  update(data: Record<string, unknown>) { this._updateData = data; return this; }
  insert(data: unknown | unknown[]) { this._insertData = Array.isArray(data) ? data : [data]; return this; }
  upsert(data: unknown | unknown[], _opts?: unknown) { this._upsertData = Array.isArray(data) ? data : [data]; return this; }
  delete() { this._isDelete = true; return this; }

  private buildQuery(db: Firestore): Query<DocumentData> | CollectionReference<DocumentData> {
    let q: Query<DocumentData> | CollectionReference<DocumentData> = db.collection(this._collection);
    for (const w of this._wheres) {
      q = q.where(w.field, w.op, w.value);
    }
    for (const o of this._orders) {
      q = q.orderBy(o.field, o.dir);
    }
    if (this._limit !== null) {
      q = q.limit(this._limit);
    } else if (this._rangeTo !== null) {
      q = q.limit(this._rangeTo + 1);
    }
    return q;
  }

  private async executeRead() {
    try {
      const db = getFirebaseAdminDb();

      // Direct doc lookup optimization when filtering solely by id
      const idWhere = this._wheres.find((w) => w.field === 'id' && w.op === '==');
      if (idWhere && typeof idWhere.value === 'string' && this._wheres.length === 1) {
        const snap = await db.collection(this._collection).doc(idWhere.value).get();
        if (snap.exists) {
          return { data: [{ id: snap.id, ...snap.data() }], error: null };
        }
      }

      const snapshot = await this.buildQuery(db).get();
      let rows = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

      if (this._rangeFrom !== null && this._rangeTo !== null) {
        rows = rows.slice(this._rangeFrom, this._rangeTo + 1);
      }
      return { data: rows, error: null };
    } catch (e: any) {
      if (e?.message && (e.message.includes('requires an index') || e.message.includes('FAILED_PRECONDITION') || e.code === 9)) {
        try {
          const db = getFirebaseAdminDb();
          const snapshot = await db.collection(this._collection).get();
          let rows: any[] = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

          for (const w of this._wheres) {
            rows = rows.filter((r) => {
              const val = r[w.field];
              if (w.op === '==') return val === w.value;
              if (w.op === '!=') return val !== w.value;
              if (w.op === 'in') return Array.isArray(w.value) && w.value.includes(val);
              if (w.op === 'array-contains') return Array.isArray(val) && val.includes(w.value);
              if (w.op === '>') return val > (w.value as any);
              if (w.op === '>=') return val >= (w.value as any);
              if (w.op === '<') return val < (w.value as any);
              if (w.op === '<=') return val <= (w.value as any);
              return true;
            });
          }

          for (const o of this._orders) {
            rows.sort((a, b) => {
              const valA = a[o.field];
              const valB = b[o.field];
              if (valA === valB) return 0;
              if (valA === undefined || valA === null) return 1;
              if (valB === undefined || valB === null) return -1;
              const dateA = new Date(valA).getTime();
              const dateB = new Date(valB).getTime();
              const cmp = !isNaN(dateA) && !isNaN(dateB) ? dateA - dateB : valA > valB ? 1 : -1;
              return o.dir === 'desc' ? -cmp : cmp;
            });
          }

          if (this._limit !== null) {
            rows = rows.slice(0, this._limit);
          } else if (this._rangeFrom !== null && this._rangeTo !== null) {
            rows = rows.slice(this._rangeFrom, this._rangeTo + 1);
          }

          return { data: rows, error: null };
        } catch (fallbackErr: any) {
          console.error(`[Firebase Admin adapter] fallback error on "${this._collection}":`, fallbackErr.message);
          return { data: null, error: { message: fallbackErr.message } };
        }
      }
      console.error(`[Firebase Admin adapter] read error on "${this._collection}":`, e.message);
      return { data: null, error: { message: e.message } };
    }
  }

  private async executeWrite() {
    try {
      const db = getFirebaseAdminDb();

      if (this._insertData) {
        const results = [];
        for (const item of this._insertData) {
          const d = sanitizeForFirestore(item as Record<string, unknown>);
          if (d.id) {
            const docRef = db.collection(this._collection).doc(String(d.id));
            await docRef.set(d, { merge: false });
            results.push({ id: d.id, ...d });
          } else {
            const docRef = await db.collection(this._collection).add(d);
            results.push({ id: docRef.id, ...d });
          }
        }
        return { data: results.length === 1 ? results[0] : results, error: null };
      }

      if (this._upsertData) {
        const results = [];
        for (const item of this._upsertData) {
          const d = sanitizeForFirestore(item as Record<string, unknown>);
          if (d.id) {
            const docRef = db.collection(this._collection).doc(String(d.id));
            await docRef.set(d, { merge: true });
            results.push({ id: d.id, ...d });
          } else {
            const docRef = await db.collection(this._collection).add(d);
            results.push({ id: docRef.id, ...d });
          }
        }
        return { data: results.length === 1 ? results[0] : results, error: null };
      }

      if (this._updateData) {
        const cleanUpdate = sanitizeForFirestore(this._updateData);
        const idWhere = this._wheres.find((w) => w.field === 'id' && w.op === '==');
        if (idWhere && typeof idWhere.value === 'string' && this._wheres.length === 1) {
          const docRef = db.collection(this._collection).doc(idWhere.value);
          await docRef.update(cleanUpdate);
          const snap = await docRef.get();
          return { data: snap.exists ? { id: snap.id, ...snap.data() } : null, error: null };
        }
        const snapshot = await this.buildQuery(db).get();
        await Promise.all(snapshot.docs.map((d) => d.ref.update(cleanUpdate)));
        const updated = snapshot.docs.map((d) => ({ id: d.id, ...d.data(), ...cleanUpdate }));
        return { data: updated.length === 1 ? updated[0] : updated, error: null };
      }

      if (this._isDelete) {
        const idWhere = this._wheres.find((w) => w.field === 'id' && w.op === '==');
        if (idWhere && typeof idWhere.value === 'string' && this._wheres.length === 1) {
          await db.collection(this._collection).doc(idWhere.value).delete();
          return { data: null, error: null };
        }
        const snapshot = await this.buildQuery(db).get();
        await Promise.all(snapshot.docs.map((d) => d.ref.delete()));
        return { data: null, error: null };
      }

      return { data: null, error: null };
    } catch (e: any) {
      console.error(`[Firebase Admin adapter] write error on "${this._collection}":`, e.message);
      return { data: null, error: { message: e.message } };
    }
  }

  then(
    resolve: (value: { data: unknown; error: unknown }) => void,
    reject: (reason?: unknown) => void
  ) {
    const isWrite = this._insertData || this._upsertData || this._updateData || this._isDelete;
    const p = isWrite ? this.executeWrite() : this.executeRead();
    return p.then(resolve, reject);
  }

  async single() {
    const { data, error } = await this.executeRead();
    if (error) return { data: null, error };
    const rows = data as unknown[];
    if (!rows || rows.length === 0) {
      return { data: null, error: { message: 'No rows found', code: 'PGRST116' } };
    }
    return { data: rows[0], error: null };
  }

  async maybeSingle() {
    const { data, error } = await this.executeRead();
    if (error) return { data: null, error };
    const rows = data as unknown[];
    return { data: rows?.[0] ?? null, error: null };
  }
}

const adminAuthFacade = {
  getUser: async (token?: string) => {
    if (!token) return { data: { user: null }, error: { message: 'Missing token' } };

    // 1. Verify real Firebase ID token
    try {
      const decoded = await getFirebaseAdminAuth().verifyIdToken(token);
      return {
        data: {
          user: {
            id: decoded.uid,
            email: decoded.email || null,
            user_metadata: { display_name: decoded.name || '' },
          },
        },
        error: null,
      };
    } catch {
      // Fall through to check legacy admin_token_<id>
    }

    // 2. Support legacy `admin_token_<adminId>` session format verified against active `admins` doc
    if (token.startsWith('admin_token_')) {
      const adminId = token.slice('admin_token_'.length).trim();
      if (adminId) {
        try {
          const snap = await getFirebaseAdminDb().collection('admins').doc(adminId).get();
          if (snap.exists) {
            const adminData = snap.data() as any;
            if (adminData?.is_active !== false && adminData?.email) {
              return {
                data: {
                  user: {
                    id: snap.id,
                    email: adminData.email,
                    user_metadata: { display_name: adminData.display_name || '' },
                  },
                },
                error: null,
              };
            }
          }
        } catch {
          // Ignore and return unauthorized below
        }
      }
    }

    return { data: { user: null }, error: { message: 'Invalid token' } };
  },
};

export const supabaseServer = {
  from: (collectionName: string) => new AdminFirestoreQueryBuilder(collectionName),
  auth: adminAuthFacade,
};
