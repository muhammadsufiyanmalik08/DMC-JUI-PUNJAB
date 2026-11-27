import { useEffect, useState } from 'react';

const DEFAULT_SLIDES = [
  '/assets/aistudio/WhatsApp_Image_2026-11-27_at_3.00.11_AM_68e53fc3.jpeg',
  '/assets/aistudio/WhatsApp_Image_2026-11-27_at_3.00.12_AM_470ffc7c.jpeg',
  '/assets/aistudio/WhatsApp_Image_2026-11-27_at_3.00.12_AM__1__112c8360.jpeg',
  '/assets/aistudio/WhatsApp_Image_2026-11-27_at_3.00.12_AM__2__60c1325e.jpeg',
  '/assets/aistudio/WhatsApp_Image_2026-11-27_at_3.00.12_AM__3__01cd478e.jpeg',
];

const SLIDE_INTERVAL_MS = 8500;

interface BackgroundSlideshowProps {
  refreshKey?: number;
  configSlideUrls?: string[];
}

export function BackgroundSlideshow({
  refreshKey = 0,
  configSlideUrls = [],
}: BackgroundSlideshowProps) {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );
  const [serverSlides, setServerSlides] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loadedSet, setLoadedSet] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    fetch('/api/slides')
      .then((res) => {
        const ct = res.headers.get('content-type') || '';
        if (!res.ok || !ct.includes('application/json')) return null;
        return res.json();
      })
      .then((data: { slides?: Array<{ url: string }> } | null) => {
        if (cancelled || !data || !Array.isArray(data.slides)) return;
        setServerSlides(data.slides.map((s) => s.url).filter(Boolean));
      })
      .catch(() => {
        // Fallback silently on static hosts like Netlify
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  useEffect(() => {
    const mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mqMotion.addEventListener('change', onMotionChange);
    return () => mqMotion.removeEventListener('change', onMotionChange);
  }, []);

  const slides =
    configSlideUrls.length > 0
      ? configSlideUrls
      : serverSlides.length > 0
        ? serverSlides
        : DEFAULT_SLIDES;

  // Preload slides
  useEffect(() => {
    let cancelled = false;
    slides.forEach((src) => {
      const img = new Image();
      img.onload = () => {
        if (!cancelled) {
          setLoadedSet((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
        }
      };
      img.src = src;
    });
    return () => {
      cancelled = true;
    };
  }, [slides]);

  // Cycle slides respecting reduced-motion preference
  useEffect(() => {
    if (prefersReducedMotion || slides.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, SLIDE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [prefersReducedMotion, slides.length]);

  const safeIndex = activeIndex % slides.length;

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0 overflow-hidden bg-[#FAF9F6]"
    >
      <div className="relative w-full h-full opacity-[0.18]">
        {slides.map((src, idx) => {
          const isActive = idx === safeIndex;
          const isReady = Boolean(loadedSet[src]);
          return (
            <img
              key={src}
              src={src}
              alt=""
              loading={idx === 0 ? 'eager' : 'lazy'}
              decoding="async"
              referrerPolicy="no-referrer"
              className={`absolute inset-0 w-full h-full object-cover will-change-transform ${
                prefersReducedMotion
                  ? ''
                  : 'transition-[opacity,transform] duration-[1800ms] ease-out'
              } ${
                isActive && isReady
                  ? prefersReducedMotion
                    ? 'opacity-100 scale-100'
                    : 'opacity-100 scale-105'
                  : 'opacity-0 scale-100'
              }`}
            />
          );
        })}
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-[#FAF9F6]/55 via-transparent to-[#FAF9F6]/80" />
    </div>
  );
}
