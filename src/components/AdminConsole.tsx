import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { type User } from 'firebase/auth';
import { type DocumentData, type QueryDocumentSnapshot } from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref as storageRef,
  uploadBytes,
} from 'firebase/storage';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ADMIN_EMAIL,
  isVerifiedAdminUser,
  signInAdminWithGoogle,
  signOutAdmin,
  storage,
} from '../lib/firebase';
import {
  deleteCampaignFrameMetadata,
  deleteGalleryImageMetadata,
  fetchCampaignFramesList,
  fetchGalleryImagesPage,
  GALLERY_PAGE_SIZE,
  saveCampaignConfig,
  saveCampaignFrameMetadata,
  saveGalleryImageMetadata,
  type CampaignConfig,
  type GalleryImageRecord,
} from '../lib/campaignStore';
import {
  formatBytes,
  optimizeImageForUpload,
  type OptimizedJpegResult,
} from '../lib/imageOptimizer';

interface FrameItem {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  sizeBytes: number;
  isBuiltIn: boolean;
  storagePath?: string;
  source: 'builtin' | 'firebase' | 'server';
}

interface SlideItem {
  id: string;
  name: string;
  url: string;
  sizeBytes: number;
  storagePath?: string;
  width?: number;
  height?: number;
  source: 'firebase' | 'server';
}

interface AdminConsoleProps {
  user: User | null;
  authReady: boolean;
  supporterCount: number;
  config: CampaignConfig;
  onRefreshStats: () => Promise<void>;
  onResetStats: () => Promise<void>;
  onConfigUpdated: (next: CampaignConfig) => void;
  onSlidesUpdated: () => void;
  onBackToStudio: () => void;
}

const BUILTIN_FRAME: FrameItem = {
  id: 'default-campaign-frame',
  name: 'Official JUI Punjab Frame',
  url: '/assets/aistudio/CAMPAIGN_d5bd1897.png',
  width: 4000,
  height: 4000,
  sizeBytes: 8079348,
  isBuiltIn: true,
  source: 'builtin',
};

function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve({ width: img.naturalWidth || 1000, height: img.naturalHeight || 1000 });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve({ width: 1000, height: 1000 });
    };
    img.src = objectUrl;
  });
}

export function AdminConsole({
  user,
  authReady,
  supporterCount,
  config,
  onRefreshStats,
  onResetStats,
  onConfigUpdated,
  onSlidesUpdated,
  onBackToStudio,
}: AdminConsoleProps) {
  const isVerifiedAdmin = isVerifiedAdminUser(user);

  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [frames, setFrames] = useState<FrameItem[]>([BUILTIN_FRAME]);
  const [framesLoading, setFramesLoading] = useState(false);
  const [framesError, setFramesError] = useState<string | null>(null);

  // Paginated gallery/slider images (20 per page)
  const [galleryPageItems, setGalleryPageItems] = useState<SlideItem[]>([]);
  const [galleryPageIndex, setGalleryPageIndex] = useState(0);
  const [galleryHasMore, setGalleryHasMore] = useState(false);
  const [cursorHistory, setCursorHistory] = useState<
    Array<QueryDocumentSnapshot<DocumentData> | null>
  >([null]);
  const [slidesLoading, setSlidesLoading] = useState(false);

  const [optimizingSlides, setOptimizingSlides] = useState(false);
  const [pendingOptimizedSlides, setPendingOptimizedSlides] = useState<OptimizedJpegResult[]>([]);
  const [uploadingSlides, setUploadingSlides] = useState(false);
  const [slideNotice, setSlideNotice] = useState<string | null>(null);
  const [slideError, setSlideError] = useState<string | null>(null);

  const [eyebrow, setEyebrow] = useState(config.eyebrow);
  const [campaignTitle, setCampaignTitle] = useState(config.campaignTitle);
  const [eventMeta, setEventMeta] = useState(config.eventMeta);
  const [activeFrameUrl, setActiveFrameUrl] = useState(config.activeFrameUrl);

  const [savingConfig, setSavingConfig] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  const [uploadingFrame, setUploadingFrame] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [refreshingStats, setRefreshingStats] = useState(false);
  const [resettingStats, setResettingStats] = useState(false);

  const frameInputRef = useRef<HTMLInputElement | null>(null);
  const slideInputRef = useRef<HTMLInputElement | null>(null);
  const pendingRef = useRef<OptimizedJpegResult[]>([]);
  pendingRef.current = pendingOptimizedSlides;

  useEffect(() => {
    setEyebrow(config.eyebrow);
    setCampaignTitle(config.campaignTitle);
    setEventMeta(config.eventMeta);
    setActiveFrameUrl(config.activeFrameUrl);
  }, [config]);

  useEffect(() => {
    return () => {
      pendingRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const fetchAdminFrames = useCallback(async () => {
    if (!user || !isVerifiedAdmin) return;
    setFramesLoading(true);
    setFramesError(null);
    try {
      const merged: FrameItem[] = [BUILTIN_FRAME];

      // 1. Load Firestore-tracked frames (Firebase Storage)
      try {
        const fbFrames = await fetchCampaignFramesList();
        for (const f of fbFrames) {
          merged.push({
            id: f.id,
            name: f.name,
            url: f.url,
            width: f.width,
            height: f.height,
            sizeBytes: f.sizeBytes,
            isBuiltIn: false,
            storagePath: f.storagePath,
            source: 'firebase',
          });
        }
      } catch {
        // Ignore if collection empty/unreadable
      }

      // 2. Optionally load Express server frames if running locally/in AI Studio
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/admin/frames', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = (await res.json()) as {
            frames?: Array<{
              id: string;
              name: string;
              url: string;
              width: number;
              height: number;
              sizeBytes: number;
              isBuiltIn: boolean;
            }>;
          };
          for (const f of data.frames || []) {
            if (!f.isBuiltIn && !merged.some((m) => m.url === f.url)) {
              merged.push({
                ...f,
                source: 'server',
              });
            }
          }
        }
      } catch {
        // Expected on static Netlify hosting
      }

      setFrames(merged);
    } catch (err) {
      setFramesError(err instanceof Error ? err.message : 'Unable to load frames.');
    } finally {
      setFramesLoading(false);
    }
  }, [user, isVerifiedAdmin]);

  const loadGalleryPage = useCallback(
    async (
      pageIdx: number,
      cursor: QueryDocumentSnapshot<DocumentData> | null
    ) => {
      setSlidesLoading(true);
      try {
        let fbItems: GalleryImageRecord[] = [];
        let nextLastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
        let hasMore = false;

        try {
          const result = await fetchGalleryImagesPage(cursor);
          fbItems = result.items;
          nextLastDoc = result.lastDoc;
          hasMore = result.hasMore;
        } catch {
          // Ignore if collection empty
        }

        const mapped: SlideItem[] = fbItems.map((item) => ({
          id: item.id,
          name: item.name,
          url: item.url,
          sizeBytes: item.sizeBytes,
          storagePath: item.storagePath,
          width: item.width,
          height: item.height,
          source: 'firebase',
        }));

        // On page 0, also check local Express /api/slides if present
        if (pageIdx === 0) {
          try {
            const res = await fetch('/api/slides');
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const data = (await res.json()) as {
                slides?: Array<{ id: string; name: string; url: string; sizeBytes: number }>;
              };
              for (const s of data.slides || []) {
                if (!mapped.some((m) => m.url === s.url)) {
                  mapped.push({ ...s, source: 'server' });
                }
              }
            }
          } catch {
            // Expected on static Netlify hosting
          }
        }

        setGalleryPageItems(mapped.slice(0, GALLERY_PAGE_SIZE));
        setGalleryHasMore(hasMore);
        setGalleryPageIndex(pageIdx);
        if (nextLastDoc) {
          setCursorHistory((prev) => {
            const next = prev.slice(0, pageIdx + 1);
            next[pageIdx + 1] = nextLastDoc;
            return next;
          });
        }
      } finally {
        setSlidesLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (authReady && isVerifiedAdmin) {
      void fetchAdminFrames();
      void loadGalleryPage(0, null);
    }
  }, [authReady, isVerifiedAdmin, fetchAdminFrames, loadGalleryPage]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInAdminWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google sign-in failed. Please try again.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    await signOutAdmin();
  };

  const handleSaveBranding = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !isVerifiedAdmin) return;

    setSavingConfig(true);
    setConfigNotice(null);
    setConfigError(null);

    try {
      const saved = await saveCampaignConfig(
        {
          eyebrow,
          campaignTitle,
          eventMeta,
          activeFrameUrl,
          slideUrls: config.slideUrls || [],
        },
        user.uid
      );
      onConfigUpdated(saved);
      setConfigNotice('Live campaign branding updated.');
    } catch (err) {
      setConfigError(
        err instanceof Error ? err.message : 'Unable to save campaign branding.'
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const handleActivateFrame = async (url: string) => {
    if (!user || !isVerifiedAdmin) return;
    setSavingConfig(true);
    setConfigNotice(null);
    setConfigError(null);

    try {
      const saved = await saveCampaignConfig(
        {
          eyebrow,
          campaignTitle,
          eventMeta,
          activeFrameUrl: url,
          slideUrls: config.slideUrls || [],
        },
        user.uid
      );
      setActiveFrameUrl(saved.activeFrameUrl);
      onConfigUpdated(saved);
      setConfigNotice('Active campaign frame updated.');
    } catch (err) {
      setConfigError(
        err instanceof Error ? err.message : 'Unable to activate selected frame.'
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const handleUploadFrame = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user || !isVerifiedAdmin) return;

    setUploadError(null);
    setUploadNotice(null);

    if (!file.name.toLowerCase().endsWith('.png') && file.type !== 'image/png') {
      setUploadError('Campaign frames must be transparent PNG files.');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setUploadError('Frame PNG exceeds the 15MB maximum limit.');
      return;
    }

    setUploadingFrame(true);
    try {
      const dims = await readImageDimensions(file);
      const cleanStem =
        file.name
          .replace(/\.png$/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'campaign-frame';
      const frameId = `${cleanStem}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      let uploadedViaStorage = false;
      try {
        const objectPath = `frames/${frameId}.png`;
        const fileRef = storageRef(storage, objectPath);
        await uploadBytes(fileRef, file, {
          contentType: 'image/png',
          cacheControl: 'public, max-age=604800',
        });
        const downloadUrl = await getDownloadURL(fileRef);
        await saveCampaignFrameMetadata(
          frameId,
          {
            name: cleanStem,
            url: downloadUrl,
            storagePath: objectPath,
            width: dims.width,
            height: dims.height,
            sizeBytes: file.size,
          },
          user.uid
        );
        uploadedViaStorage = true;
        setUploadNotice(`Uploaded "${cleanStem}" (${dims.width}×${dims.height}) to Firebase Storage.`);
      } catch {
        // Fallback to local Express API when running outside Firebase Storage rules
        const token = await user.getIdToken();
        const formData = new FormData();
        formData.append('frame', file);

        const res = await fetch('/api/admin/frame', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          throw new Error(
            'Firebase Storage upload was rejected. Ensure storage.rules are deployed to your Firebase project.'
          );
        }
        const data = (await res.json()) as { frame?: FrameItem; error?: string };
        if (!res.ok || !data.frame) {
          throw new Error(data.error || 'Frame upload failed.');
        }
        setUploadNotice(`Uploaded "${data.frame.name}" (${data.frame.width}×${data.frame.height}).`);
      }

      if (uploadedViaStorage || true) {
        await fetchAdminFrames();
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to upload frame.');
    } finally {
      setUploadingFrame(false);
    }
  };

  const handleDeleteFrame = async (frame: FrameItem) => {
    if (!user || !isVerifiedAdmin || frame.isBuiltIn) return;
    setUploadError(null);
    setUploadNotice(null);

    try {
      if (frame.source === 'firebase') {
        if (frame.storagePath) {
          await deleteObject(storageRef(storage, frame.storagePath)).catch(() => {});
        }
        await deleteCampaignFrameMetadata(frame.id);
      } else {
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/frame/${encodeURIComponent(frame.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const data = (await res.json()) as { error?: string };
          if (!res.ok) {
            throw new Error(data.error || 'Unable to delete frame.');
          }
        }
      }

      if (activeFrameUrl === frame.url) {
        await handleActivateFrame(BUILTIN_FRAME.url);
      }
      await fetchAdminFrames();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to delete frame.');
    }
  };

  // Step 1: Automatically optimize selected website images to <1 MB JPG before upload
  const handleSelectSlides = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    setSlideError(null);
    setSlideNotice(null);
    setOptimizingSlides(true);

    try {
      const results: OptimizedJpegResult[] = [];
      for (const file of fileList.slice(0, 20)) {
        const optimized = await optimizeImageForUpload(file);
        results.push(optimized);
      }
      setPendingOptimizedSlides((prev) => [...prev, ...results]);
    } catch (err) {
      setSlideError(
        err instanceof Error ? err.message : 'Unable to optimize one or more selected images.'
      );
    } finally {
      setOptimizingSlides(false);
    }
  };

  const handleRemovePendingSlide = (idx: number) => {
    setPendingOptimizedSlides((prev) => {
      const target = prev[idx];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  };

  // Step 2: Upload pre-optimized JPGs to Firebase Storage and store URLs + metadata in Firestore
  const handleConfirmUploadSlides = async () => {
    if (pendingOptimizedSlides.length === 0 || !user || !isVerifiedAdmin) return;
    setSlideError(null);
    setSlideNotice(null);
    setUploadingSlides(true);

    try {
      const uploadedUrls: string[] = [];
      let usedFirebaseStorage = true;

      try {
        for (const item of pendingOptimizedSlides) {
          const cleanStem =
            item.file.name
              .replace(/\.jpg$/i, '')
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 36) || 'gallery-image';
          const imageId = `${cleanStem}-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 7)}`;
          const objectPath = `gallery/${imageId}.jpg`;
          const fileRef = storageRef(storage, objectPath);

          await uploadBytes(fileRef, item.blob, {
            contentType: 'image/jpeg',
            cacheControl: 'public, max-age=604800',
          });
          const downloadUrl = await getDownloadURL(fileRef);

          await saveGalleryImageMetadata(
            imageId,
            {
              name: `${cleanStem}.jpg`,
              url: downloadUrl,
              storagePath: objectPath,
              width: item.width,
              height: item.height,
              sizeBytes: item.compressedSizeBytes,
            },
            user.uid
          );

          uploadedUrls.push(downloadUrl);
        }

        const mergedUrls = [...uploadedUrls, ...(config.slideUrls || [])].slice(0, 20);
        const saved = await saveCampaignConfig(
          {
            eyebrow,
            campaignTitle,
            eventMeta,
            activeFrameUrl,
            slideUrls: mergedUrls,
          },
          user.uid
        );
        onConfigUpdated(saved);
      } catch {
        // Fallback to verified Express JPG endpoint when running locally without Firebase Storage rules
        usedFirebaseStorage = false;
        const token = await user.getIdToken();
        const formData = new FormData();
        for (const item of pendingOptimizedSlides) {
          formData.append('slides', item.file);
        }

        const res = await fetch('/api/admin/slide', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          throw new Error(
            'Firebase Storage upload was rejected. Please deploy storage.rules to your Firebase project.'
          );
        }
        const data = (await res.json()) as {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Gallery upload failed.');
        }
      }

      pendingOptimizedSlides.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      const uploadedCount = pendingOptimizedSlides.length;
      setPendingOptimizedSlides([]);
      setSlideNotice(
        usedFirebaseStorage
          ? `Uploaded ${uploadedCount} optimized JPG image(s) to Firebase Storage.`
          : `Uploaded ${uploadedCount} optimized JPG image(s) to local campaign storage.`
      );
      await loadGalleryPage(0, null);
      onSlidesUpdated();
    } catch (err) {
      setSlideError(err instanceof Error ? err.message : 'Unable to upload gallery images.');
    } finally {
      setUploadingSlides(false);
    }
  };

  const handleDeleteSlide = async (slide: SlideItem) => {
    if (!user || !isVerifiedAdmin) return;
    setSlideError(null);
    setSlideNotice(null);

    try {
      if (slide.source === 'firebase') {
        if (slide.storagePath) {
          await deleteObject(storageRef(storage, slide.storagePath)).catch(() => {});
        }
        await deleteGalleryImageMetadata(slide.id);

        if ((config.slideUrls || []).includes(slide.url)) {
          const nextUrls = (config.slideUrls || []).filter((u) => u !== slide.url);
          const saved = await saveCampaignConfig(
            {
              eyebrow,
              campaignTitle,
              eventMeta,
              activeFrameUrl,
              slideUrls: nextUrls,
            },
            user.uid
          );
          onConfigUpdated(saved);
        }
      } else {
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/slide/${encodeURIComponent(slide.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const data = (await res.json()) as { error?: string };
          if (!res.ok) {
            throw new Error(data.error || 'Unable to remove gallery image.');
          }
        }
      }

      await loadGalleryPage(galleryPageIndex, cursorHistory[galleryPageIndex] ?? null);
      onSlidesUpdated();
    } catch (err) {
      setSlideError(err instanceof Error ? err.message : 'Unable to remove gallery image.');
    }
  };

  if (!authReady) {
    return (
      <section className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-[#E4E7E2] rounded-xl p-8 text-center">
          <p className="text-sm text-[#141D18]/70">Verifying administrator session...</p>
        </div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="relative z-10 max-w-lg mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-[#E4E7E2] rounded-xl p-6 sm:p-8 space-y-5 text-center">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#B08D57]">
              Restricted Access
            </p>
            <h1 className="font-display text-2xl font-bold text-[#141D18]">
              Campaign Admin Console
            </h1>
            <p className="text-sm text-[#141D18]/70">
              Sign in with the verified administrator Google account to manage transparent campaign frames and live branding.
            </p>
          </div>

          {authError && (
            <p role="alert" className="text-xs sm:text-sm font-medium text-red-700">
              {authError}
            </p>
          )}

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={signingIn}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>
            </button>

            <button
              type="button"
              onClick={onBackToStudio}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-[#E4E7E2] text-sm font-medium text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Return to Profile Studio</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!isVerifiedAdmin) {
    return (
      <section className="relative z-10 max-w-lg mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-[#E4E7E2] rounded-xl p-6 sm:p-8 space-y-5 text-center">
          <ShieldAlert className="w-8 h-8 text-red-700 mx-auto" />
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#B08D57]">
              Access Denied
            </p>
            <h1 className="font-display text-2xl font-bold text-[#141D18]">
              Unauthorized Account
            </h1>
            <p className="text-sm text-[#141D18]/75">
              Signed in as <span className="font-medium text-[#141D18]">{user.email}</span>. Administrator access is restricted to{' '}
              <span className="font-medium text-[#141D18]">{ADMIN_EMAIL}</span>.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackToStudio}
              className="flex-1 px-4 py-2.5 rounded-lg border border-[#E4E7E2] text-sm font-medium text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
            >
              Profile Studio
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#064E3B] text-white text-sm font-semibold hover:bg-[#053D2E] transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      {/* Admin Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E4E7E2] pb-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#B08D57]">
            Verified Administrator
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#141D18]">
            DMC JUI Punjab — Admin Console
          </h1>
          <p className="text-xs sm:text-sm text-[#141D18]/65 mt-0.5">{user.email}</p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onBackToStudio}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] text-xs sm:text-sm font-medium text-[#141D18] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Profile Studio</span>
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] text-xs sm:text-sm font-medium text-[#141D18] transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* KPI Cards (Existing Visitor Counter + Campaign Frames; no separate gallery counter) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E4E7E2] rounded-xl p-5 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#B08D57]">
              Total Supporters
            </p>
            <p className="font-mono-tabular text-3xl font-bold text-[#064E3B] mt-1">
              {supporterCount.toLocaleString('en-US')}
            </p>
            <p className="text-xs text-[#141D18]/60 mt-1">
              Starts at 0 · +1 per image download
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                setRefreshingStats(true);
                try {
                  await onRefreshStats();
                } finally {
                  setRefreshingStats(false);
                }
              }}
              disabled={refreshingStats}
              aria-label="Refresh supporter count"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E4E7E2] text-xs font-medium text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingStats ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setResettingStats(true);
                try {
                  await onResetStats();
                } finally {
                  setResettingStats(false);
                }
              }}
              disabled={resettingStats}
              aria-label="Reset supporter count to 0"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E4E7E2] text-xs font-medium text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{resettingStats ? 'Resetting...' : 'Reset 0'}</span>
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#E4E7E2] rounded-xl p-5 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#B08D57]">
              Available Campaign Frames
            </p>
            <p className="font-mono-tabular text-3xl font-bold text-[#141D18] mt-1">
              {framesLoading ? '—' : frames.length}
            </p>
            <p className="text-xs text-[#141D18]/60 mt-1">
              Validated transparent PNG overlays
            </p>
          </div>
          <button
            type="button"
            onClick={() => frameInputRef.current?.click()}
            disabled={uploadingFrame}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{uploadingFrame ? 'Uploading...' : 'Upload PNG'}</span>
          </button>
        </div>
      </div>

      {/* Main Admin Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Campaign Branding Form */}
        <form
          onSubmit={handleSaveBranding}
          className="lg:col-span-5 bg-white border border-[#E4E7E2] rounded-xl p-5 sm:p-6 space-y-4 self-start"
        >
          <div>
            <h2 className="font-display text-lg font-bold text-[#141D18]">
              Live Campaign Branding
            </h2>
            <p className="text-xs text-[#141D18]/65 mt-0.5">
              Stored in Firestore campaign_config/active.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="eyebrow-input" className="block text-xs font-semibold text-[#141D18]">
              Gold Eyebrow Label
            </label>
            <input
              id="eyebrow-input"
              type="text"
              maxLength={100}
              required
              value={eyebrow}
              onChange={(e) => setEyebrow(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] text-sm text-[#141D18] focus:outline-none focus:border-[#064E3B]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="title-input" className="block text-xs font-semibold text-[#141D18]">
              Campaign Headline
            </label>
            <textarea
              id="title-input"
              rows={2}
              maxLength={120}
              required
              value={campaignTitle}
              onChange={(e) => setCampaignTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] text-sm text-[#141D18] focus:outline-none focus:border-[#064E3B] resize-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="meta-input" className="block text-xs font-semibold text-[#141D18]">
              Optional Subtitle
            </label>
            <input
              id="meta-input"
              type="text"
              maxLength={120}
              value={eventMeta}
              onChange={(e) => setEventMeta(e.target.value)}
              placeholder="Leave empty for no subtitle or date"
              className="w-full px-3 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] text-sm text-[#141D18] focus:outline-none focus:border-[#064E3B]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="frame-url-input" className="block text-xs font-semibold text-[#141D18]">
              Active Frame Path
            </label>
            <input
              id="frame-url-input"
              type="text"
              maxLength={500}
              required
              value={activeFrameUrl}
              onChange={(e) => setActiveFrameUrl(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] font-mono text-xs text-[#141D18] focus:outline-none focus:border-[#064E3B]"
            />
          </div>

          {configError && (
            <p role="alert" className="text-xs font-medium text-red-700 break-words">
              {configError}
            </p>
          )}
          {configNotice && (
            <p className="text-xs font-medium text-[#064E3B]">{configNotice}</p>
          )}

          <button
            type="submit"
            disabled={savingConfig}
            className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            <span>{savingConfig ? 'Saving...' : 'Save Campaign Branding'}</span>
          </button>
        </form>

        {/* Frame Library & Upload */}
        <div className="lg:col-span-7 bg-white border border-[#E4E7E2] rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#141D18]">
                Campaign Frame Library
              </h2>
              <p className="text-xs text-[#141D18]/65 mt-0.5">
                Upload transparent RGBA PNGs (up to 15MB) and activate any frame for visitors.
              </p>
            </div>
            <input
              ref={frameInputRef}
              type="file"
              accept=".png,image/png"
              onChange={handleUploadFrame}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => frameInputRef.current?.click()}
              disabled={uploadingFrame}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] hover:bg-[#F0EFEA] text-xs font-semibold text-[#141D18] transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploadingFrame ? 'Uploading PNG...' : 'Upload Frame PNG'}</span>
            </button>
          </div>

          {uploadError && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {uploadError}
            </p>
          )}
          {uploadNotice && (
            <p className="text-xs font-medium text-[#064E3B]">{uploadNotice}</p>
          )}
          {framesError && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {framesError}
            </p>
          )}

          <div className="space-y-3">
            {framesLoading ? (
              <p className="text-sm text-[#141D18]/65 py-6 text-center">
                Loading campaign frames...
              </p>
            ) : frames.length === 0 ? (
              <p className="text-sm text-[#141D18]/65 py-6 text-center">
                No campaign frames found.
              </p>
            ) : (
              frames.map((frame) => {
                const isActive = activeFrameUrl === frame.url;
                return (
                  <div
                    key={frame.id}
                    className={`flex items-center gap-4 p-3 rounded-lg border transition-colors ${
                      isActive
                        ? 'border-[#064E3B] bg-[#064E3B]/[0.03]'
                        : 'border-[#E4E7E2] bg-[#FAF9F6]/60'
                    }`}
                  >
                    <div className="w-16 h-16 rounded-md border border-[#E4E7E2] bg-white overflow-hidden shrink-0">
                      <img
                        src={frame.url}
                        alt={frame.name}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="font-display text-sm font-semibold text-[#141D18] truncate">
                        {frame.name}
                      </p>
                      <p className="text-xs text-[#141D18]/65 mt-0.5 font-mono-tabular">
                        {frame.width}×{frame.height} px ·{' '}
                        {(frame.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isActive ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#064E3B] text-white text-xs font-semibold">
                          <Check className="w-3.5 h-3.5" />
                          <span>Active</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleActivateFrame(frame.url)}
                          disabled={savingConfig}
                          className="px-3 py-1.5 rounded-md border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] text-xs font-semibold text-[#141D18] transition-colors cursor-pointer"
                        >
                          Activate
                        </button>
                      )}

                      {!frame.isBuiltIn && (
                        <button
                          type="button"
                          onClick={() => handleDeleteFrame(frame)}
                          aria-label={`Delete ${frame.name}`}
                          className="p-2 rounded-md border border-[#E4E7E2] bg-white hover:bg-red-50 text-[#141D18]/70 hover:text-red-700 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Firebase Storage Gallery & Background Slider Images (20/page paginated, lazy-loaded, JPG < 1 MB) */}
      <div className="bg-white border border-[#E4E7E2] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-[#141D18]">
              Website Slider &amp; Gallery Images (Auto-Optimized JPG)
            </h2>
            <p className="text-xs text-[#141D18]/65 mt-0.5">
              Images are automatically resized (max 1920px) and adaptively compressed to JPG (target 300 KB–900 KB, strictly under 1 MB), stored in Firebase Storage with metadata in Firestore (20 per page).
            </p>
          </div>
          <input
            ref={slideInputRef}
            type="file"
            multiple
            accept="image/*"
            onChange={handleSelectSlides}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => slideInputRef.current?.click()}
            disabled={optimizingSlides || uploadingSlides}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] hover:bg-[#F0EFEA] disabled:opacity-60 text-[#141D18] text-xs font-semibold transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{optimizingSlides ? 'Optimizing JPG...' : 'Select & Optimize Images'}</span>
          </button>
        </div>

        {/* Pending Optimized Pre-Upload Queue (displays compressed file size before upload) */}
        {pendingOptimizedSlides.length > 0 && (
          <div className="border border-[#064E3B]/25 bg-[#FAF9F6] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#064E3B]">
                Ready for Upload ({pendingOptimizedSlides.length} optimized JPG file{pendingOptimizedSlides.length > 1 ? 's' : ''})
              </p>
              <button
                type="button"
                onClick={handleConfirmUploadSlides}
                disabled={uploadingSlides}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {uploadingSlides ? 'Uploading to Storage...' : 'Upload to Firebase Storage'}
                </span>
              </button>
            </div>

            <div className="space-y-2">
              {pendingOptimizedSlides.map((item, idx) => (
                <div
                  key={`${item.file.name}-${idx}`}
                  className="flex items-center gap-3 bg-white border border-[#E4E7E2] rounded-lg p-2.5"
                >
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    loading="lazy"
                    decoding="async"
                    className="w-16 h-11 rounded object-cover border border-[#E4E7E2] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-[#141D18] truncate">
                      {item.file.name}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-[#141D18]/75 mt-0.5">
                      {formatBytes(item.originalSizeBytes)} →{' '}
                      <span className="font-bold text-[#064E3B]">
                        {formatBytes(item.compressedSizeBytes)}
                      </span>{' '}
                      · {item.width}×{item.height} · {item.format} {item.qualityPercent}%
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemovePendingSlide(idx)}
                    aria-label={`Remove ${item.file.name} from queue`}
                    className="p-1.5 rounded-md text-[#141D18]/60 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {slideError && (
          <p role="alert" className="text-xs font-medium text-red-700">
            {slideError}
          </p>
        )}
        {slideNotice && (
          <p className="text-xs font-medium text-[#064E3B]">{slideNotice}</p>
        )}

        {slidesLoading ? (
          <p className="text-sm text-[#141D18]/65 py-4 text-center">
            Loading gallery images...
          </p>
        ) : galleryPageItems.length === 0 ? (
          <p className="text-xs sm:text-sm text-[#141D18]/65 py-4 border border-dashed border-[#E4E7E2] rounded-lg text-center">
            Default 5 campaign gathering JPGs are currently active in the background slideshow.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {galleryPageItems.map((slide) => (
                <div
                  key={`${slide.source}-${slide.id}`}
                  className="relative group rounded-lg border border-[#E4E7E2] bg-[#FAF9F6] overflow-hidden aspect-video"
                >
                  <img
                    src={slide.url}
                    alt={slide.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => handleDeleteSlide(slide)}
                    aria-label={`Remove ${slide.name}`}
                    className="absolute top-1.5 right-1.5 p-1.5 rounded-md bg-white/90 border border-[#E4E7E2] text-[#141D18] hover:text-red-700 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* 20-per-page Cursor Pagination Controls */}
            {(galleryPageIndex > 0 || galleryHasMore) && (
              <div className="flex items-center justify-between pt-2 border-t border-[#E4E7E2]">
                <span className="text-xs font-mono-tabular text-[#141D18]/70">
                  Page {galleryPageIndex + 1} · Up to {GALLERY_PAGE_SIZE} images/page
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={galleryPageIndex === 0 || slidesLoading}
                    onClick={() => {
                      const prevIdx = Math.max(0, galleryPageIndex - 1);
                      void loadGalleryPage(prevIdx, cursorHistory[prevIdx] ?? null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#E4E7E2] text-xs font-medium text-[#141D18] hover:bg-[#FAF9F6] disabled:opacity-45 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    disabled={!galleryHasMore || slidesLoading}
                    onClick={() => {
                      const nextIdx = galleryPageIndex + 1;
                      void loadGalleryPage(nextIdx, cursorHistory[nextIdx] ?? null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#E4E7E2] text-xs font-medium text-[#141D18] hover:bg-[#FAF9F6] disabled:opacity-45 cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
