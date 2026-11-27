import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import {
  fetchCampaignConfig,
  fetchSupporterCount,
  getCachedCampaignConfig,
  getCachedSupporterCount,
  incrementSupporterCount,
  isConfigCacheFresh,
  isStatsCacheFresh,
  resetSupporterCountToZero,
  subscribeCrossTabSync,
  type CampaignConfig,
} from './lib/campaignStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BackgroundSlideshow } from './components/BackgroundSlideshow';
import { Header } from './components/Header';
import { ProfileStudio } from './components/ProfileStudio';
import { Footer } from './components/Footer';

const AdminConsole = lazy(() =>
  import('./components/AdminConsole').then((m) => ({ default: m.AdminConsole }))
);

function getRouteFromHash(): 'studio' | 'admin' {
  if (typeof window === 'undefined') return 'studio';
  return window.location.hash.toLowerCase().startsWith('#admin') ? 'admin' : 'studio';
}

export default function App() {
  const [view, setView] = useState<'studio' | 'admin'>(getRouteFromHash);
  const [supporterCount, setSupporterCount] = useState<number>(getCachedSupporterCount);
  const [config, setConfig] = useState<CampaignConfig>(getCachedCampaignConfig);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [slidesRefreshKey, setSlidesRefreshKey] = useState(0);

  const lastPollCheckRef = useRef<number>(0);

  // Hash routing (#admin vs studio)
  useEffect(() => {
    const onHashChange = () => {
      setView(getRouteFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Auth listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Initial TTL-aware load + cross-tab BroadcastChannel sync
  useEffect(() => {
    let mounted = true;

    void fetchSupporterCount(false).then((count) => {
      if (mounted) setSupporterCount(count);
    });
    void fetchCampaignConfig(false).then((cfg) => {
      if (mounted) setConfig(cfg);
    });

    const unsubscribeSync = subscribeCrossTabSync((msg) => {
      if (!mounted) return;
      if (msg.type === 'STATS_UPDATED') {
        setSupporterCount(msg.count);
      } else if (msg.type === 'CONFIG_UPDATED') {
        setConfig(msg.config);
      }
    });

    return () => {
      mounted = false;
      unsubscribeSync();
    };
  }, []);

  // Throttled visibility-aware polling (no live onSnapshot listeners)
  useEffect(() => {
    const checkAndRefreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastPollCheckRef.current < 60_000) return;
      lastPollCheckRef.current = now;

      if (!isStatsCacheFresh()) {
        void fetchSupporterCount(true).then(setSupporterCount);
      }
      if (!isConfigCacheFresh()) {
        void fetchCampaignConfig(true).then(setConfig);
      }
    };

    const interval = window.setInterval(checkAndRefreshIfStale, 60_000);
    document.addEventListener('visibilitychange', checkAndRefreshIfStale);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', checkAndRefreshIfStale);
    };
  }, []);

  const handleImageDownloaded = useCallback(() => {
    void incrementSupporterCount().then((nextCount) => {
      setSupporterCount(nextCount);
    });
  }, []);

  const handleRefreshStats = useCallback(async () => {
    const latest = await fetchSupporterCount(true);
    setSupporterCount(latest);
  }, []);

  const handleResetStats = useCallback(async () => {
    const resetVal = await resetSupporterCountToZero();
    setSupporterCount(resetVal);
  }, []);

  const navigateToStudio = useCallback(() => {
    if (window.location.hash) {
      window.history.pushState(null, '', window.location.pathname + window.location.search);
    }
    setView('studio');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const navigateToAdmin = useCallback(() => {
    window.location.hash = 'admin';
    setView('admin');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#141D18] relative">
        <BackgroundSlideshow
          refreshKey={slidesRefreshKey}
          configSlideUrls={config.slideUrls}
        />

        <Header
          supporterCount={supporterCount}
          currentView={view}
          onNavigateStudio={navigateToStudio}
        />

        <main className="flex-1">
          {view === 'admin' ? (
            <Suspense
              fallback={
                <section className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 py-12 text-center">
                  <p className="text-sm text-[#141D18]/70">Loading Admin Console...</p>
                </section>
              }
            >
              <AdminConsole
                user={authUser}
                authReady={authReady}
                supporterCount={supporterCount}
                config={config}
                onRefreshStats={handleRefreshStats}
                onResetStats={handleResetStats}
                onConfigUpdated={setConfig}
                onSlidesUpdated={() => setSlidesRefreshKey((k) => k + 1)}
                onBackToStudio={navigateToStudio}
              />
            </Suspense>
          ) : (
            <ProfileStudio
              config={config}
              onImageDownloaded={handleImageDownloaded}
            />
          )}
        </main>

        <Footer onNavigateAdmin={navigateToAdmin} />
      </div>
    </ErrorBoundary>
  );
}
