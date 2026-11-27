import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Download,
  Eye,
  ImagePlus,
  Maximize2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_CAMPAIGN_CONFIG,
  type CampaignConfig,
} from '../lib/campaignStore';
import {
  detectFrameCutout,
  type CutoutDetectionResult,
} from '../lib/cutoutDetector';

const PREVIEW_SIZE = 1000;
const EXPORT_SIZE = 2000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15MB
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 10;
const ACCEPTED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ACCEPTED_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value.toFixed(3))));
}

interface PhotoTransform {
  /** Offset from cutout center in 1000x1000 canvas units */
  offsetX: number;
  offsetY: number;
  /** Multiplier on top of cover-fit base scale (1 = cover fit) */
  zoom: number;
}

interface ProfileStudioProps {
  config: CampaignConfig;
  onImageDownloaded: () => void;
}

function getBaseCoverScale(
  photo: HTMLImageElement,
  cutout: CutoutDetectionResult,
  canvasSize: number
): number {
  const cutoutW = cutout.box.width * canvasSize;
  const cutoutH = cutout.box.height * canvasSize;
  return Math.max(cutoutW / photo.naturalWidth, cutoutH / photo.naturalHeight);
}

function composeCampaignCanvas(
  targetCanvas: HTMLCanvasElement,
  size: number,
  frameImg: HTMLImageElement | null,
  cutout: CutoutDetectionResult | null,
  userImg: HTMLImageElement | null,
  transform: PhotoTransform
): void {
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  targetCanvas.width = size;
  targetCanvas.height = size;
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const activeCutout: CutoutDetectionResult = cutout ?? {
    box: { x: 0.14, y: 0.14, width: 0.72, height: 0.72 },
    hasInteriorMask: false,
    clipMaskCanvas: null,
  };

  const cutoutCenterX = (activeCutout.box.x + activeCutout.box.width / 2) * size;
  const cutoutCenterY = (activeCutout.box.y + activeCutout.box.height / 2) * size;
  const scaleRatio = size / PREVIEW_SIZE;

  if (userImg) {
    const baseScale = getBaseCoverScale(userImg, activeCutout, size);
    const drawScale = baseScale * transform.zoom;
    const drawW = userImg.naturalWidth * drawScale;
    const drawH = userImg.naturalHeight * drawScale;
    const drawX = cutoutCenterX + transform.offsetX * scaleRatio - drawW / 2;
    const drawY = cutoutCenterY + transform.offsetY * scaleRatio - drawH / 2;

    if (activeCutout.hasInteriorMask && activeCutout.clipMaskCanvas) {
      const photoLayer = document.createElement('canvas');
      photoLayer.width = size;
      photoLayer.height = size;
      const pCtx = photoLayer.getContext('2d');
      if (pCtx) {
        pCtx.imageSmoothingEnabled = true;
        pCtx.imageSmoothingQuality = 'high';
        pCtx.drawImage(userImg, drawX, drawY, drawW, drawH);
        pCtx.globalCompositeOperation = 'destination-in';
        pCtx.drawImage(activeCutout.clipMaskCanvas, 0, 0, size, size);
        ctx.drawImage(photoLayer, 0, 0, size, size);
      } else {
        ctx.drawImage(userImg, drawX, drawY, drawW, drawH);
      }
    } else {
      ctx.drawImage(userImg, drawX, drawY, drawW, drawH);
    }
  } else {
    // Subtle neutral backdrop inside the cutout slot before photo import
    const cx = activeCutout.box.x * size;
    const cy = activeCutout.box.y * size;
    const cw = activeCutout.box.width * size;
    const ch = activeCutout.box.height * size;
    ctx.save();
    ctx.fillStyle = '#F2F3EE';
    ctx.fillRect(cx, cy, cw, ch);
    ctx.restore();
  }

  if (frameImg) {
    ctx.drawImage(frameImg, 0, 0, size, size);
  }
}

async function canvasToPngBlobSafe(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    let settled = false;

    const fallbackToDataUrl = () => {
      if (settled) return;
      settled = true;
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const parts = dataUrl.split(',');
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/png';
        const binary = atob(parts[1]);
        const array = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          array[i] = binary.charCodeAt(i);
        }
        resolve(new Blob([array], { type: mime }));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to export PNG image.'));
      }
    };

    const timeout = window.setTimeout(fallbackToDataUrl, 2500);

    try {
      canvas.toBlob(
        (blob) => {
          window.clearTimeout(timeout);
          if (settled) return;
          if (blob) {
            settled = true;
            resolve(blob);
          } else {
            fallbackToDataUrl();
          }
        },
        'image/png',
        1.0
      );
    } catch {
      window.clearTimeout(timeout);
      fallbackToDataUrl();
    }
  });
}

export function ProfileStudio({ config, onImageDownloaded }: ProfileStudioProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const [frameImg, setFrameImg] = useState<HTMLImageElement | null>(null);
  const [frameLoading, setFrameLoading] = useState(true);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [cutout, setCutout] = useState<CutoutDetectionResult | null>(null);

  const [userImg, setUserImg] = useState<HTMLImageElement | null>(null);
  const [transform, setTransform] = useState<PhotoTransform>({
    offsetX: 0,
    offsetY: 0,
    zoom: 1,
  });

  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);

  // Pointer / pinch gesture tracking
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const pinchStartRef = useRef<{
    distance: number;
    zoom: number;
  } | null>(null);

  // Load active campaign transparent PNG frame
  useEffect(() => {
    let cancelled = false;
    setFrameLoading(true);
    setFrameError(null);

    const loadFrame = (url: string, allowFallback: boolean) => {
      const img = new Image();
      if (/^https?:\/\//i.test(url) && !url.startsWith(window.location.origin)) {
        img.crossOrigin = 'anonymous';
      }

      img.onload = () => {
        if (cancelled) return;
        const detected = detectFrameCutout(img);
        setFrameImg(img);
        setCutout(detected);
        setFrameLoading(false);
      };

      img.onerror = () => {
        if (cancelled) return;
        if (allowFallback && url !== DEFAULT_CAMPAIGN_CONFIG.activeFrameUrl) {
          loadFrame(DEFAULT_CAMPAIGN_CONFIG.activeFrameUrl, false);
        } else {
          setFrameError('Unable to load campaign frame image.');
          setFrameLoading(false);
        }
      };

      img.src = url;
    };

    loadFrame(config.activeFrameUrl || DEFAULT_CAMPAIGN_CONFIG.activeFrameUrl, true);

    return () => {
      cancelled = true;
    };
  }, [config.activeFrameUrl]);

  // Cleanup object URL on unmount
  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      }
    };
  }, []);

  // Redraw 1000x1000 preview canvas whenever state updates
  useEffect(() => {
    if (!canvasRef.current) return;
    composeCampaignCanvas(
      canvasRef.current,
      PREVIEW_SIZE,
      frameImg,
      cutout,
      userImg,
      transform
    );
  }, [frameImg, cutout, userImg, transform]);

  // Non-passive wheel listener for smooth mouse-wheel zoom over the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (event: WheelEvent) => {
      if (!userImg) return;
      event.preventDefault();
      const scaleFactor = Math.exp(-event.deltaY * 0.0015);
      setTransform((prev) => ({
        ...prev,
        zoom: clampZoom(prev.zoom * scaleFactor),
      }));
    };

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
    };
  }, [userImg]);

  // Close Preview Modal on Escape
  useEffect(() => {
    if (!previewDataUrl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewDataUrl(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewDataUrl]);

  const handleImportFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      setUploadError(null);
      setExportNotice(null);

      const validType =
        ACCEPTED_MIME_TYPES.has(file.type.toLowerCase()) ||
        ACCEPTED_EXTENSIONS.test(file.name);

      if (!validType) {
        setUploadError('Please choose a PNG, JPG, or WebP image file.');
        return;
      }

      if (file.size > MAX_UPLOAD_BYTES) {
        setUploadError('Image exceeds the 15MB size limit. Please select a smaller photo.');
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const img = new Image();

      img.onload = () => {
        if (activeObjectUrlRef.current) {
          URL.revokeObjectURL(activeObjectUrlRef.current);
        }
        activeObjectUrlRef.current = objectUrl;
        setUserImg(img);
        setTransform({ offsetX: 0, offsetY: 0, zoom: 1 });
      };

      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        setUploadError('Could not decode this image. Please try another PNG, JPG, or WebP photo.');
      };

      img.src = objectUrl;
    },
    []
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    handleImportFile(file);
    e.target.value = '';
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    handleImportFile(file);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!userImg) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        offsetX: transform.offsetX,
        offsetY: transform.offsetY,
      };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = {
        distance: Math.max(dist, 1),
        zoom: transform.zoom,
      };
      dragStartRef.current = null;
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!userImg || !pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const ratio = dist / pinchStartRef.current.distance;
      const nextZoom = clampZoom(pinchStartRef.current.zoom * ratio);
      setTransform((prev) => ({
        ...prev,
        zoom: nextZoom,
      }));
      return;
    }

    if (pointersRef.current.size === 1 && dragStartRef.current && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const canvasScale = PREVIEW_SIZE / Math.max(rect.width, 1);
      const dx = (e.clientX - dragStartRef.current.clientX) * canvasScale;
      const dy = (e.clientY - dragStartRef.current.clientY) * canvasScale;
      setTransform((prev) => ({
        ...prev,
        offsetX: dragStartRef.current!.offsetX + dx,
        offsetY: dragStartRef.current!.offsetY + dy,
      }));
    }
  };

  const handlePointerEnd = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    pointersRef.current.delete(e.pointerId);

    if (pointersRef.current.size === 1) {
      const remaining = Array.from(pointersRef.current.values())[0];
      dragStartRef.current = {
        clientX: remaining.x,
        clientY: remaining.y,
        offsetX: transform.offsetX,
        offsetY: transform.offsetY,
      };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
      pinchStartRef.current = null;
    }
  };

  const handleCenterAndFit = () => {
    setTransform({ offsetX: 0, offsetY: 0, zoom: 1 });
  };

  const handleCanvasDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!userImg) return;
    const factor = e.shiftKey || e.altKey ? 0.8 : 1.25;
    setTransform((prev) => ({
      ...prev,
      zoom: clampZoom(prev.zoom * factor),
    }));
  };

  const handleCanvasKeyDown = (e: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (!userImg) return;
    const step = e.shiftKey ? 24 : 8;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, offsetX: prev.offsetX - step }));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, offsetX: prev.offsetX + step }));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, offsetY: prev.offsetY - step }));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, offsetY: prev.offsetY + step }));
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, zoom: clampZoom(prev.zoom * 1.1) }));
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      setTransform((prev) => ({ ...prev, zoom: clampZoom(prev.zoom * 0.9) }));
    } else if (e.key === '0') {
      e.preventDefault();
      handleCenterAndFit();
    }
  };

  const handleOpenPreview = () => {
    if (!frameImg || !userImg) return;
    const previewCanvas = document.createElement('canvas');
    composeCampaignCanvas(
      previewCanvas,
      PREVIEW_SIZE,
      frameImg,
      cutout,
      userImg,
      transform
    );
    setPreviewDataUrl(previewCanvas.toDataURL('image/png'));
  };

  const handleDownloadImage = async () => {
    if (!frameImg || !userImg || isExporting) return;
    setIsExporting(true);
    setExportNotice(null);

    try {
      const exportCanvas = document.createElement('canvas');
      composeCampaignCanvas(
        exportCanvas,
        EXPORT_SIZE,
        frameImg,
        cutout,
        userImg,
        transform
      );

      const blob = await canvasToPngBlobSafe(exportCanvas);
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = `dmc-jui-punjab-profile-${Date.now()}.png`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      window.setTimeout(() => {
        URL.revokeObjectURL(downloadUrl);
      }, 4000);

      onImageDownloaded();
      setExportNotice('High-resolution 2000×2000 PNG downloaded.');
    } catch (err) {
      setExportNotice(
        err instanceof Error ? err.message : 'Unable to export PNG. Please try again.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const cutoutOverlayStyle = cutout
    ? {
        left: `${cutout.box.x * 100}%`,
        top: `${cutout.box.y * 100}%`,
        width: `${cutout.box.width * 100}%`,
        height: `${cutout.box.height * 100}%`,
      }
    : {
        left: '14%',
        top: '18%',
        width: '34%',
        height: '38%',
      };

  return (
    <section className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 pt-8 sm:pt-12 pb-8">
      {/* Campaign Header */}
      <div className="text-center max-w-2xl mx-auto mb-7 sm:mb-9 space-y-2">
        <p className="text-xs sm:text-sm font-semibold tracking-wider uppercase text-[#B08D57]">
          {config.eyebrow}
        </p>
        <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-[#141D18] text-balance whitespace-pre-line leading-tight">
          {config.campaignTitle}
        </h1>
        {config.eventMeta ? (
          <p className="text-sm sm:text-base font-medium text-[#064E3B]">
            {config.eventMeta}
          </p>
        ) : null}
      </div>

      {/* Centered 1:1 Canvas Editor Card */}
      <div className="max-w-[580px] mx-auto bg-white border border-[#E4E7E2] rounded-xl p-4 sm:p-6 shadow-[0_1px_4px_rgba(20,29,24,0.04)]">
        <input
          ref={fileInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          onChange={handleFileInputChange}
          className="hidden"
          aria-label="Import supporter photo"
        />

        {/* Square Canvas Container */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative aspect-square w-full rounded-lg overflow-hidden border transition-colors ${
            isDragOver
              ? 'border-[#064E3B] ring-2 ring-[#064E3B]/25 bg-[#064E3B]/5'
              : 'border-[#E4E7E2] bg-[#FAF9F6]'
          }`}
        >
          <canvas
            ref={canvasRef}
            width={PREVIEW_SIZE}
            height={PREVIEW_SIZE}
            tabIndex={userImg ? 0 : -1}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onDoubleClick={handleCanvasDoubleClick}
            onKeyDown={handleCanvasKeyDown}
            onClick={() => {
              if (!userImg) {
                fileInputRef.current?.click();
              }
            }}
            className={`w-full h-full block touch-none select-none focus:outline-none ${
              userImg ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
            }`}
          />

          {/* Interactive Empty Cutout Prompt Overlay */}
          {!userImg && !frameLoading && !frameError && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              style={cutoutOverlayStyle}
              className="absolute flex flex-col items-center justify-center p-2 text-center rounded-xl border-2 border-dashed border-[#064E3B]/45 bg-white/75 hover:bg-white/90 hover:border-[#064E3B] transition-colors cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#064E3B]"
            >
              <Upload className="w-5 h-5 sm:w-6 sm:h-6 text-[#064E3B] mb-1.5 group-hover:scale-105 transition-transform" />
              <span className="font-display text-xs sm:text-sm font-semibold text-[#141D18] leading-tight">
                Add Photo
              </span>
              <span className="text-[10px] sm:text-xs text-[#141D18]/65 mt-0.5 leading-tight hidden sm:inline">
                Click or drop image
              </span>
            </button>
          )}

          {frameLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#FAF9F6]/80">
              <span className="text-sm font-medium text-[#141D18]/70">
                Loading campaign frame...
              </span>
            </div>
          )}

          {frameError && (
            <div className="absolute inset-0 flex items-center justify-center p-6 bg-[#FAF9F6] text-center">
              <p className="text-sm font-medium text-red-700">{frameError}</p>
            </div>
          )}
        </div>

        {/* Validation / Status Notice */}
        {uploadError && (
          <p role="alert" className="mt-3 text-xs sm:text-sm font-medium text-red-700">
            {uploadError}
          </p>
        )}
        {!uploadError && exportNotice && (
          <p className="mt-3 text-xs sm:text-sm font-medium text-[#064E3B]">
            {exportNotice}
          </p>
        )}

        {/* Editor Action Controls */}
        <div className="mt-4 pt-4 border-t border-[#E4E7E2] flex flex-col gap-3">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] text-xs sm:text-sm font-medium text-[#141D18] transition-colors whitespace-nowrap cursor-pointer"
            >
              {userImg ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Replace Photo</span>
                </>
              ) : (
                <>
                  <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                  <span>Import Photo</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCenterAndFit}
              disabled={!userImg}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] disabled:opacity-45 disabled:cursor-not-allowed text-xs sm:text-sm font-medium text-[#141D18] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
              <span>Center &amp; Fit</span>
            </button>

            <button
              type="button"
              onClick={handleOpenPreview}
              disabled={!userImg || !frameImg}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-[#E4E7E2] bg-white hover:bg-[#FAF9F6] disabled:opacity-45 disabled:cursor-not-allowed text-xs sm:text-sm font-medium text-[#141D18] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span>Preview Final</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleDownloadImage}
            disabled={!userImg || !frameImg || isExporting}
            className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] disabled:bg-[#064E3B]/45 disabled:cursor-not-allowed text-white text-sm font-semibold tracking-wide transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>{isExporting ? 'PREPARING PNG...' : 'DOWNLOAD IMAGE'}</span>
          </button>
        </div>
      </div>

      {/* Preview Final Modal */}
      {previewDataUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Final profile image preview"
          className="fixed inset-0 z-50 bg-[#141D18]/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewDataUrl(null)}
        >
          <div
            className="bg-white border border-[#E4E7E2] rounded-xl max-w-lg w-full p-4 sm:p-6 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#B08D57]">
                  Final Composition
                </p>
                <h2 className="font-display text-lg font-bold text-[#141D18]">
                  Profile Preview (1:1)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPreviewDataUrl(null)}
                aria-label="Close preview"
                className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-[#E4E7E2] text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="aspect-square w-full rounded-lg overflow-hidden border border-[#E4E7E2] bg-[#FAF9F6]">
              <img
                src={previewDataUrl}
                alt="Final campaign profile composition"
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPreviewDataUrl(null)}
                className="flex-1 px-4 py-2.5 rounded-lg border border-[#E4E7E2] text-sm font-medium text-[#141D18] hover:bg-[#FAF9F6] transition-colors cursor-pointer"
              >
                Continue Editing
              </button>
              <button
                type="button"
                onClick={handleDownloadImage}
                disabled={isExporting}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#064E3B] hover:bg-[#053D2E] text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>{isExporting ? 'PREPARING PNG...' : 'DOWNLOAD IMAGE'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
