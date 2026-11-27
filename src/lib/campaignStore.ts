import {
  collection,
  deleteDoc,
  disableNetwork,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  QUOTA_COOLDOWN_KEY,
} from './firebase';

export const BASELINE_SUPPORTERS = 0;
export const STATS_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const CONFIG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const QUOTA_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
export const GALLERY_PAGE_SIZE = 20;
const FIRESTORE_TIMEOUT_MS = 4500;

const STATS_CACHE_KEY = 'dmc_supporters_cache_v3';
const CONFIG_CACHE_KEY = 'dmc_campaign_config_cache_v2';
const BROADCAST_CHANNEL_NAME = 'dmc_jui_punjab_sync';

export interface CampaignConfig {
  eyebrow: string;
  campaignTitle: string;
  eventMeta: string;
  activeFrameUrl: string;
  slideUrls: string[];
}

export interface GalleryImageRecord {
  id: string;
  name: string;
  url: string;
  storagePath: string;
  width: number;
  height: number;
  sizeBytes: number;
  createdAtMs: number;
}

export interface CampaignFrameRecord {
  id: string;
  name: string;
  url: string;
  storagePath: string;
  width: number;
  height: number;
  sizeBytes: number;
  createdAtMs: number;
}

export interface PaginatedResult<T> {
  items: T[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export const DEFAULT_CAMPAIGN_CONFIG: CampaignConfig = {
  eyebrow: 'Official Profile Campaign Studio',
  campaignTitle: 'Jurrat-o-Istaqamat Ka Nishan\nMaulana Fazl ur Rehman',
  eventMeta: '',
  activeFrameUrl: '/assets/aistudio/CAMPAIGN_d5bd1897.png',
  slideUrls: [],
};

interface CachedPayload<T> {
  value: T;
  cachedAt: number;
}

type SyncMessage =
  | { type: 'STATS_UPDATED'; count: number }
  | { type: 'CONFIG_UPDATED'; config: CampaignConfig };

let channel: BroadcastChannel | null = null;
let networkDisabledForCooldown = false;

function getSyncChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!channel) {
    channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
  }
  return channel;
}

export function subscribeCrossTabSync(
  onMessage: (message: SyncMessage) => void
): () => void {
  const ch = getSyncChannel();
  if (!ch) return () => {};
  const handler = (event: MessageEvent<SyncMessage>) => {
    if (event.data && (event.data.type === 'STATS_UPDATED' || event.data.type === 'CONFIG_UPDATED')) {
      onMessage(event.data);
    }
  };
  ch.addEventListener('message', handler);
  return () => ch.removeEventListener('message', handler);
}

function broadcastSync(message: SyncMessage): void {
  try {
    getSyncChannel()?.postMessage(message);
  } catch {
    // Ignore broadcast failures
  }
}

export function isQuotaCooldownActive(): boolean {
  try {
    const raw = localStorage.getItem(QUOTA_COOLDOWN_KEY);
    const until = raw ? Number(raw) : 0;
    if (until > Date.now()) {
      if (!networkDisabledForCooldown) {
        networkDisabledForCooldown = true;
        void disableNetwork(db).catch(() => {});
      }
      return true;
    }
    if (raw) {
      localStorage.removeItem(QUOTA_COOLDOWN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return false;
}

function isQuotaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  return (
    code.includes('resource-exhausted') ||
    msg.includes('quota') ||
    msg.includes('resource-exhausted')
  );
}

function triggerQuotaCooldown(): void {
  try {
    localStorage.setItem(QUOTA_COOLDOWN_KEY, String(Date.now() + QUOTA_COOLDOWN_MS));
  } catch {
    // Ignore storage errors
  }
  if (!networkDisabledForCooldown) {
    networkDisabledForCooldown = true;
    void disableNetwork(db).catch(() => {});
  }
}

function withTimeout<T>(promise: Promise<T>, ms = FIRESTORE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Firestore operation timed out'));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function readCache<T>(key: string): CachedPayload<T> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as CachedPayload<T>;
  } catch {
    return null;
  }
}

function writeCache<T>(key: string, value: T): void {
  try {
    const payload: CachedPayload<T> = { value, cachedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

export function getCachedSupporterCount(): number {
  const cached = readCache<number>(STATS_CACHE_KEY);
  if (cached && typeof cached.value === 'number' && cached.value >= BASELINE_SUPPORTERS) {
    return cached.value;
  }
  return BASELINE_SUPPORTERS;
}

export function isStatsCacheFresh(): boolean {
  const cached = readCache<number>(STATS_CACHE_KEY);
  if (!cached) return false;
  return Date.now() - cached.cachedAt < STATS_TTL_MS;
}

export async function fetchSupporterCount(force = false): Promise<number> {
  const cached = readCache<number>(STATS_CACHE_KEY);
  const fallback =
    cached && typeof cached.value === 'number' && cached.value >= BASELINE_SUPPORTERS
      ? cached.value
      : BASELINE_SUPPORTERS;

  if (!force && cached && Date.now() - cached.cachedAt < STATS_TTL_MS) {
    return fallback;
  }

  if (isQuotaCooldownActive()) {
    return fallback;
  }

  try {
    const snap = await withTimeout(getDoc(doc(db, 'stats', 'supporters_v2')));
    if (snap.exists()) {
      const rawCount = snap.data()?.count;
      const normalized =
        typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= BASELINE_SUPPORTERS
          ? Math.floor(rawCount)
          : BASELINE_SUPPORTERS;
      writeCache(STATS_CACHE_KEY, normalized);
      return normalized;
    }
    writeCache(STATS_CACHE_KEY, BASELINE_SUPPORTERS);
    return BASELINE_SUPPORTERS;
  } catch (error) {
    if (isQuotaError(error)) {
      triggerQuotaCooldown();
    }
    return fallback;
  }
}

export async function incrementSupporterCount(): Promise<number> {
  const current = getCachedSupporterCount();
  const optimisticNext = current + 1;
  writeCache(STATS_CACHE_KEY, optimisticNext);
  broadcastSync({ type: 'STATS_UPDATED', count: optimisticNext });

  if (isQuotaCooldownActive()) {
    return optimisticNext;
  }

  const ref = doc(db, 'stats', 'supporters_v2');

  try {
    // Zero-read atomic increment
    await withTimeout(
      updateDoc(ref, {
        count: increment(1),
        updatedAt: serverTimestamp(),
      })
    );
    return optimisticNext;
  } catch (error) {
    if (isQuotaError(error)) {
      triggerQuotaCooldown();
      return optimisticNext;
    }

    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';

    if (code === 'not-found') {
      try {
        await withTimeout(
          setDoc(ref, {
            count: 1,
            updatedAt: serverTimestamp(),
          })
        );
        writeCache(STATS_CACHE_KEY, 1);
        broadcastSync({ type: 'STATS_UPDATED', count: 1 });
        return 1;
      } catch (seedErr) {
        if (isQuotaError(seedErr)) {
          triggerQuotaCooldown();
        }
        return optimisticNext;
      }
    }

    return optimisticNext;
  }
}

export async function resetSupporterCountToZero(): Promise<number> {
  const ref = doc(db, 'stats', 'supporters_v2');
  const path = 'stats/supporters_v2';
  try {
    await withTimeout(
      setDoc(ref, {
        count: 0,
        updatedAt: serverTimestamp(),
      }),
      6000
    );
    writeCache(STATS_CACHE_KEY, 0);
    broadcastSync({ type: 'STATS_UPDATED', count: 0 });
    return 0;
  } catch (error) {
    if (isQuotaError(error)) {
      triggerQuotaCooldown();
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function getCachedCampaignConfig(): CampaignConfig {
  const cached = readCache<CampaignConfig>(CONFIG_CACHE_KEY);
  if (cached && cached.value && cached.value.activeFrameUrl) {
    return {
      ...DEFAULT_CAMPAIGN_CONFIG,
      ...cached.value,
      slideUrls: Array.isArray(cached.value.slideUrls) ? cached.value.slideUrls : [],
    };
  }
  return DEFAULT_CAMPAIGN_CONFIG;
}

export function isConfigCacheFresh(): boolean {
  const cached = readCache<CampaignConfig>(CONFIG_CACHE_KEY);
  if (!cached) return false;
  return Date.now() - cached.cachedAt < CONFIG_TTL_MS;
}

export async function fetchCampaignConfig(force = false): Promise<CampaignConfig> {
  const cached = readCache<CampaignConfig>(CONFIG_CACHE_KEY);
  const fallback =
    cached && cached.value && cached.value.activeFrameUrl
      ? {
          ...DEFAULT_CAMPAIGN_CONFIG,
          ...cached.value,
          slideUrls: Array.isArray(cached.value.slideUrls) ? cached.value.slideUrls : [],
        }
      : DEFAULT_CAMPAIGN_CONFIG;

  if (!force && cached && Date.now() - cached.cachedAt < CONFIG_TTL_MS) {
    return fallback;
  }

  if (isQuotaCooldownActive()) {
    return fallback;
  }

  try {
    const snap = await withTimeout(getDoc(doc(db, 'campaign_config', 'active')));
    if (snap.exists()) {
      const data = snap.data();
      const next: CampaignConfig = {
        eyebrow:
          typeof data?.eyebrow === 'string' && data.eyebrow.trim()
            ? data.eyebrow.trim()
            : DEFAULT_CAMPAIGN_CONFIG.eyebrow,
        campaignTitle:
          typeof data?.campaignTitle === 'string' && data.campaignTitle.trim()
            ? data.campaignTitle.trim()
            : DEFAULT_CAMPAIGN_CONFIG.campaignTitle,
        eventMeta:
          typeof data?.eventMeta === 'string'
            ? data.eventMeta.trim()
            : DEFAULT_CAMPAIGN_CONFIG.eventMeta,
        activeFrameUrl:
          typeof data?.activeFrameUrl === 'string' && data.activeFrameUrl.trim()
            ? data.activeFrameUrl.trim()
            : DEFAULT_CAMPAIGN_CONFIG.activeFrameUrl,
        slideUrls: Array.isArray(data?.slideUrls)
          ? data.slideUrls.filter((u): u is string => typeof u === 'string' && u.length > 0).slice(0, 20)
          : [],
      };
      writeCache(CONFIG_CACHE_KEY, next);
      return next;
    }
    writeCache(CONFIG_CACHE_KEY, DEFAULT_CAMPAIGN_CONFIG);
    return DEFAULT_CAMPAIGN_CONFIG;
  } catch (error) {
    if (isQuotaError(error)) {
      triggerQuotaCooldown();
    }
    return fallback;
  }
}

export async function saveCampaignConfig(
  config: CampaignConfig,
  adminUid: string
): Promise<CampaignConfig> {
  const sanitized: CampaignConfig = {
    eyebrow: config.eyebrow.trim().slice(0, 100) || DEFAULT_CAMPAIGN_CONFIG.eyebrow,
    campaignTitle: config.campaignTitle.trim().slice(0, 120) || DEFAULT_CAMPAIGN_CONFIG.campaignTitle,
    eventMeta: config.eventMeta.trim().slice(0, 120),
    activeFrameUrl:
      config.activeFrameUrl.trim().slice(0, 500) || DEFAULT_CAMPAIGN_CONFIG.activeFrameUrl,
    slideUrls: (config.slideUrls || [])
      .map((u) => u.trim().slice(0, 500))
      .filter(Boolean)
      .slice(0, 20),
  };

  const path = 'campaign_config/active';
  try {
    await withTimeout(
      setDoc(doc(db, 'campaign_config', 'active'), {
        ...sanitized,
        updatedAt: serverTimestamp(),
        updatedByUid: adminUid,
      }),
      6000
    );
    writeCache(CONFIG_CACHE_KEY, sanitized);
    broadcastSync({ type: 'CONFIG_UPDATED', config: sanitized });
    return sanitized;
  } catch (error) {
    if (isQuotaError(error)) {
      triggerQuotaCooldown();
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// --- Gallery Image Metadata (Paginated 20 per page, URLs + metadata only, no gallery counter) ---

export async function fetchGalleryImagesPage(
  cursor?: QueryDocumentSnapshot<DocumentData> | null
): Promise<PaginatedResult<GalleryImageRecord>> {
  const path = 'gallery_images';
  try {
    const colRef = collection(db, path);
    const q = cursor
      ? query(colRef, orderBy('createdAt', 'desc'), startAfter(cursor), limit(GALLERY_PAGE_SIZE + 1))
      : query(colRef, orderBy('createdAt', 'desc'), limit(GALLERY_PAGE_SIZE + 1));

    const snap = await withTimeout(getDocs(q), 6000);
    const docs = snap.docs;
    const hasMore = docs.length > GALLERY_PAGE_SIZE;
    const pageDocs = hasMore ? docs.slice(0, GALLERY_PAGE_SIZE) : docs;

    const items: GalleryImageRecord[] = pageDocs.map((d) => {
      const data = d.data();
      const ts = data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now();
      return {
        id: d.id,
        name: String(data.name || d.id),
        url: String(data.url || ''),
        storagePath: String(data.storagePath || ''),
        width: Number(data.width || 0),
        height: Number(data.height || 0),
        sizeBytes: Number(data.sizeBytes || 0),
        createdAtMs: ts,
      };
    });

    return {
      items,
      lastDoc: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveGalleryImageMetadata(
  id: string,
  metadata: {
    name: string;
    url: string;
    storagePath: string;
    width: number;
    height: number;
    sizeBytes: number;
  },
  adminUid: string
): Promise<void> {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `gallery_images/${safeId}`;
  try {
    await withTimeout(
      setDoc(doc(db, 'gallery_images', safeId), {
        name: metadata.name.trim().slice(0, 120) || safeId,
        url: metadata.url.trim().slice(0, 500),
        storagePath: metadata.storagePath.trim().slice(0, 300),
        width: Math.min(1920, Math.max(1, Math.round(metadata.width))),
        height: Math.min(1920, Math.max(1, Math.round(metadata.height))),
        sizeBytes: Math.min(1048576, Math.max(1, Math.round(metadata.sizeBytes))),
        createdAt: serverTimestamp(),
        createdByUid: adminUid,
      }),
      6000
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteGalleryImageMetadata(id: string): Promise<void> {
  const path = `gallery_images/${id}`;
  try {
    await withTimeout(deleteDoc(doc(db, 'gallery_images', id)), 6000);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Campaign Frames Metadata (for Netlify + Firebase Storage support) ---

export async function fetchCampaignFramesList(): Promise<CampaignFrameRecord[]> {
  const path = 'campaign_frames';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(GALLERY_PAGE_SIZE));
    const snap = await withTimeout(getDocs(q), 6000);
    return snap.docs.map((d) => {
      const data = d.data();
      const ts = data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now();
      return {
        id: d.id,
        name: String(data.name || d.id),
        url: String(data.url || ''),
        storagePath: String(data.storagePath || ''),
        width: Number(data.width || 0),
        height: Number(data.height || 0),
        sizeBytes: Number(data.sizeBytes || 0),
        createdAtMs: ts,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCampaignFrameMetadata(
  id: string,
  metadata: {
    name: string;
    url: string;
    storagePath: string;
    width: number;
    height: number;
    sizeBytes: number;
  },
  adminUid: string
): Promise<void> {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `campaign_frames/${safeId}`;
  try {
    await withTimeout(
      setDoc(doc(db, 'campaign_frames', safeId), {
        name: metadata.name.trim().slice(0, 120) || safeId,
        url: metadata.url.trim().slice(0, 500),
        storagePath: metadata.storagePath.trim().slice(0, 300),
        width: Math.min(8000, Math.max(200, Math.round(metadata.width))),
        height: Math.min(8000, Math.max(200, Math.round(metadata.height))),
        sizeBytes: Math.min(15728640, Math.max(1, Math.round(metadata.sizeBytes))),
        createdAt: serverTimestamp(),
        createdByUid: adminUid,
      }),
      6000
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCampaignFrameMetadata(id: string): Promise<void> {
  const path = `campaign_frames/${id}`;
  try {
    await withTimeout(deleteDoc(doc(db, 'campaign_frames', id)), 6000);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
