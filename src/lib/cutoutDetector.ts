export interface CutoutDetectionResult {
  /** Normalized bounding box [0..1] of the photo cutout inside the frame */
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Whether an enclosed interior cutout (vs edge-connected transparency) was found */
  hasInteriorMask: boolean;
  /** Optional dilated clip mask canvas matching analysis grid for clean edge tucking */
  clipMaskCanvas: HTMLCanvasElement | null;
}

const ANALYSIS_SIZE = 240;
const ALPHA_THRESHOLD = 32;

/**
 * Automatically detects the primary transparent cutout inside a campaign PNG frame.
 * Flood-fills from outer edges first so circular frames with transparent outer corners
 * still locate the enclosed inner photo cutout accurately.
 */
export function detectFrameCutout(frameImage: HTMLImageElement): CutoutDetectionResult {
  const w = ANALYSIS_SIZE;
  const h = ANALYSIS_SIZE;
  const total = w * h;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (!ctx) {
    return {
      box: { x: 0.14, y: 0.14, width: 0.72, height: 0.72 },
      hasInteriorMask: false,
      clipMaskCanvas: null,
    };
  }

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(frameImage, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const isTransparent = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] < ALPHA_THRESHOLD) {
      isTransparent[i] = 1;
    }
  }

  // 1. Flood-fill exterior transparent pixels connected to image borders
  const isExterior = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueue = (idx: number) => {
    if (isTransparent[idx] && !isExterior[idx]) {
      isExterior[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueue(x);
    enqueue((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    enqueue(y * w);
    enqueue(y * w + (w - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;

    if (x > 0) enqueue(idx - 1);
    if (x < w - 1) enqueue(idx + 1);
    if (y > 0) enqueue(idx - w);
    if (y < h - 1) enqueue(idx + w);
  }

  // 2. Find largest interior transparent connected component
  const visited = new Uint8Array(total);
  let bestIndices: number[] = [];
  let bestBounds = { minX: w, minY: h, maxX: 0, maxY: 0 };

  for (let i = 0; i < total; i++) {
    if (!isTransparent[i] || isExterior[i] || visited[i]) continue;

    const component: number[] = [];
    let compHead = 0;
    visited[i] = 1;
    component.push(i);

    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;

    while (compHead < component.length) {
      const curr = component[compHead++];
      const x = curr % w;
      const y = (curr - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const neighbors = [
        x > 0 ? curr - 1 : -1,
        x < w - 1 ? curr + 1 : -1,
        y > 0 ? curr - w : -1,
        y < h - 1 ? curr + w : -1,
      ];

      for (const n of neighbors) {
        if (n >= 0 && isTransparent[n] && !isExterior[n] && !visited[n]) {
          visited[n] = 1;
          component.push(n);
        }
      }
    }

    if (component.length > bestIndices.length) {
      bestIndices = component;
      bestBounds = { minX, minY, maxX, maxY };
    }
  }

  // Require interior component to cover at least 1% of the canvas
  if (bestIndices.length >= total * 0.01) {
    // Build dilated mask (radius 4px on 240x240 grid ~ 1.6%) so photo tucks cleanly under border
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = w;
    maskCanvas.height = h;
    const maskCtx = maskCanvas.getContext('2d');

    if (maskCtx) {
      const maskImg = maskCtx.createImageData(w, h);
      const maskPixels = maskImg.data;
      const dilation = 4;

      for (const idx of bestIndices) {
        const cx = idx % w;
        const cy = (idx - cx) / w;
        const y0 = Math.max(0, cy - dilation);
        const y1 = Math.min(h - 1, cy + dilation);
        const x0 = Math.max(0, cx - dilation);
        const x1 = Math.min(w - 1, cx + dilation);
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const p = (yy * w + xx) * 4;
            maskPixels[p] = 255;
            maskPixels[p + 1] = 255;
            maskPixels[p + 2] = 255;
            maskPixels[p + 3] = 255;
          }
        }
      }

      maskCtx.putImageData(maskImg, 0, 0);
    }

    return {
      box: {
        x: bestBounds.minX / w,
        y: bestBounds.minY / h,
        width: (bestBounds.maxX - bestBounds.minX + 1) / w,
        height: (bestBounds.maxY - bestBounds.minY + 1) / h,
      },
      hasInteriorMask: true,
      clipMaskCanvas: maskCanvas,
    };
  }

  // Fallback: bounding box of any transparent pixels
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < total; i++) {
    if (isTransparent[i]) {
      const x = i % w;
      const y = (i - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX > minX && maxY > minY) {
    return {
      box: {
        x: minX / w,
        y: minY / h,
        width: (maxX - minX + 1) / w,
        height: (maxY - minY + 1) / h,
      },
      hasInteriorMask: false,
      clipMaskCanvas: null,
    };
  }

  return {
    box: { x: 0.14, y: 0.14, width: 0.72, height: 0.72 },
    hasInteriorMask: false,
    clipMaskCanvas: null,
  };
}
