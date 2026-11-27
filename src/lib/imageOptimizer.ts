export interface OptimizedJpegResult {
  file: File;
  blob: Blob;
  previewUrl: string;
  originalName: string;
  originalSizeBytes: number;
  compressedSizeBytes: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  qualityPercent: number;
  format: 'JPG';
}

const MAX_DIMENSION = 1920;
const TARGET_MAX_BYTES = 900 * 1024; // 900 KB target ceiling
const HARD_MAX_BYTES = 980 * 1000; // Strictly < 1 MB (both 1,000,000 and 1,048,576 bytes)

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode JPEG image.'));
        }
      },
      'image/jpeg',
      quality
    );
  });
}

function loadImageElement(file: File): Promise<{ img: HTMLImageElement; objectUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, objectUrl });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Unable to decode "${file.name}".`));
    };
    img.src = objectUrl;
  });
}

/**
 * Progressive multi-step high-quality downscaler to preserve sharpness and fine detail
 * when reducing large images down to target dimensions.
 */
function renderResizedCanvas(
  source: HTMLImageElement,
  targetW: number,
  targetH: number
): HTMLCanvasElement {
  let currW = source.naturalWidth;
  let currH = source.naturalHeight;

  let workingCanvas = document.createElement('canvas');
  workingCanvas.width = currW;
  workingCanvas.height = currH;
  const initCtx = workingCanvas.getContext('2d');
  if (!initCtx) throw new Error('Canvas 2D context unavailable.');

  // Fill crisp white background so any alpha channel converts cleanly to JPEG
  initCtx.fillStyle = '#FFFFFF';
  initCtx.fillRect(0, 0, currW, currH);
  initCtx.imageSmoothingEnabled = true;
  initCtx.imageSmoothingQuality = 'high';
  initCtx.drawImage(source, 0, 0, currW, currH);

  while (currW * 0.5 > targetW && currH * 0.5 > targetH) {
    const nextW = Math.max(targetW, Math.round(currW * 0.5));
    const nextH = Math.max(targetH, Math.round(currH * 0.5));
    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(workingCanvas, 0, 0, nextW, nextH);
    workingCanvas = stepCanvas;
    currW = nextW;
    currH = nextH;
  }

  if (currW === targetW && currH === targetH) {
    return workingCanvas;
  }

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = targetW;
  finalCanvas.height = targetH;
  const finalCtx = finalCanvas.getContext('2d');
  if (!finalCtx) throw new Error('Canvas 2D context unavailable.');
  finalCtx.fillStyle = '#FFFFFF';
  finalCtx.fillRect(0, 0, targetW, targetH);
  finalCtx.imageSmoothingEnabled = true;
  finalCtx.imageSmoothingQuality = 'high';
  finalCtx.drawImage(workingCanvas, 0, 0, targetW, targetH);
  return finalCanvas;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

/**
 * Automatically resizes (max 1920px) and adaptively compresses any image into
 * a high-clarity JPEG targeting 300 KB - 900 KB and strictly < 1 MB.
 */
export async function optimizeImageForUpload(file: File): Promise<OptimizedJpegResult> {
  const { img, objectUrl } = await loadImageElement(file);

  try {
    const origW = img.naturalWidth;
    const origH = img.naturalHeight;
    if (!origW || !origH) {
      throw new Error(`Invalid image dimensions for "${file.name}".`);
    }

    const dimensionSteps = [MAX_DIMENSION, 1600, 1440, 1280];
    let bestBlob: Blob | null = null;
    let bestQuality = 0.92;
    let bestW = origW;
    let bestH = origH;

    for (let dIdx = 0; dIdx < dimensionSteps.length; dIdx++) {
      const cap = dimensionSteps[dIdx];
      const scale = Math.min(1, cap / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));
      const canvas = renderResizedCanvas(img, targetW, targetH);

      // Start at 92% quality, then 90%
      const startQualities = dIdx === 0 ? [0.92, 0.9] : [0.88];
      let matched = false;

      for (const q of startQualities) {
        const candidate = await canvasToJpegBlob(canvas, q);
        bestBlob = candidate;
        bestQuality = q;
        bestW = targetW;
        bestH = targetH;
        if (candidate.size <= TARGET_MAX_BYTES) {
          matched = true;
          break;
        }
      }

      if (matched) break;

      // Binary search between 0.64 and 0.89 for highest quality inside target <= 900 KB
      let low = 0.64;
      let high = 0.89;
      let validInRange: { blob: Blob; quality: number } | null = null;

      for (let iter = 0; iter < 6; iter++) {
        const mid = Number(((low + high) / 2).toFixed(3));
        const candidate = await canvasToJpegBlob(canvas, mid);
        if (candidate.size <= TARGET_MAX_BYTES) {
          validInRange = { blob: candidate, quality: mid };
          low = mid + 0.01;
        } else {
          high = mid - 0.01;
        }
      }

      if (validInRange) {
        bestBlob = validInRange.blob;
        bestQuality = validInRange.quality;
        bestW = targetW;
        bestH = targetH;
        break;
      }

      // Check minimum quality on this dimension against hard 1 MB limit
      const floorCandidate = await canvasToJpegBlob(canvas, 0.64);
      if (floorCandidate.size <= HARD_MAX_BYTES) {
        bestBlob = floorCandidate;
        bestQuality = 0.64;
        bestW = targetW;
        bestH = targetH;
        break;
      }
    }

    if (!bestBlob) {
      throw new Error(`Could not compress "${file.name}" below 1 MB.`);
    }

    if (bestBlob.size > HARD_MAX_BYTES) {
      throw new Error(`"${file.name}" could not be compressed under 1 MB.`);
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'campaign-image';
    const jpgName = `${baseName}.jpg`;
    const optimizedFile = new File([bestBlob], jpgName, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    const previewUrl = URL.createObjectURL(bestBlob);

    return {
      file: optimizedFile,
      blob: bestBlob,
      previewUrl,
      originalName: file.name,
      originalSizeBytes: file.size,
      compressedSizeBytes: bestBlob.size,
      originalWidth: origW,
      originalHeight: origH,
      width: bestW,
      height: bestH,
      qualityPercent: Math.round(bestQuality * 100),
      format: 'JPG',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
