import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

interface AuthedRequest extends Request {
  adminUser?: DecodedIdToken;
}

interface FrameSummary {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  sizeBytes: number;
  isBuiltIn: boolean;
  createdAt: string;
}

const PORT = Number(process.env.PORT || 3000);
const MAX_FRAME_BYTES = 15 * 1024 * 1024; // 15MB
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'muhammadsufiyanmalik08@gmail.com')
  .trim()
  .toLowerCase();

const ROOT_DIR = process.cwd();
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');
const FRAMES_DIR = path.resolve(PUBLIC_DIR, 'frames');
const SLIDES_DIR = path.resolve(PUBLIC_DIR, 'slides');
const BUILTIN_FRAME_PATH = path.resolve(PUBLIC_DIR, 'assets', 'aistudio', 'CAMPAIGN_d5bd1897.png');
const BUILTIN_FRAME_URL = '/assets/aistudio/CAMPAIGN_d5bd1897.png';

fs.mkdirSync(FRAMES_DIR, { recursive: true });
fs.mkdirSync(SLIDES_DIR, { recursive: true });

function loadFirebaseConfig(): FirebaseAppletConfig {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '';
  const configPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
    if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
      return parsed;
    }
  }
  if (envProjectId) {
    return {
      projectId: envProjectId,
      firestoreDatabaseId:
        process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || undefined,
    };
  }
  throw new Error(
    'Firebase project ID is missing. Set FIREBASE_PROJECT_ID or provide firebase-applet-config.json.'
  );
}

const firebaseConfig = loadFirebaseConfig();
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function detectSliderImageExt(buffer: Buffer): '.jpg' | '.png' | '.webp' | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return '.jpg';
  }
  if (buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    return '.png';
  }
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return '.webp';
  }
  return null;
}

interface SlideSummary {
  id: string;
  name: string;
  url: string;
  sizeBytes: number;
  createdAt: string;
}

function listCustomSlides(): SlideSummary[] {
  if (!fs.existsSync(SLIDES_DIR)) return [];
  const entries = fs.readdirSync(SLIDES_DIR, { withFileTypes: true });
  const slides: SlideSummary[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(jpe?g|png|webp)$/i.test(entry.name)) continue;
    const fullPath = path.resolve(SLIDES_DIR, entry.name);
    if (!fullPath.startsWith(SLIDES_DIR + path.sep)) continue;
    const stat = fs.statSync(fullPath);
    slides.push({
      id: entry.name,
      name: entry.name.replace(/\.(jpe?g|png|webp)$/i, ''),
      url: `/slides/${encodeURIComponent(entry.name)}`,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
    });
  }
  slides.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return slides;
}

function inspectTransparentPng(buffer: Buffer): {
  valid: boolean;
  width: number;
  height: number;
  hasAlpha: boolean;
  reason?: string;
} {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    return { valid: false, width: 0, height: 0, hasAlpha: false, reason: 'File is not a valid PNG image.' };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let hasTRNS = false;
  let hasIHDR = false;
  let hasIEND = false;

  while (offset + 12 <= buffer.length) {
    const chunkLen = buffer.readUInt32BE(offset);
    const chunkType = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;

    if (dataEnd + 4 > buffer.length) {
      return { valid: false, width: 0, height: 0, hasAlpha: false, reason: 'Corrupted PNG chunk structure.' };
    }

    if (chunkType === 'IHDR') {
      if (chunkLen !== 13) {
        return { valid: false, width: 0, height: 0, hasAlpha: false, reason: 'Invalid PNG IHDR header.' };
      }
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      colorType = buffer[dataStart + 9];
      hasIHDR = true;
    } else if (chunkType === 'tRNS') {
      hasTRNS = true;
    } else if (chunkType === 'IEND') {
      hasIEND = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!hasIHDR || !hasIEND) {
    return { valid: false, width: 0, height: 0, hasAlpha: false, reason: 'Incomplete PNG file.' };
  }

  if (width < 200 || height < 200 || width > 8000 || height > 8000) {
    return {
      valid: false,
      width,
      height,
      hasAlpha: false,
      reason: 'PNG dimensions must be between 200x200 and 8000x8000 pixels.',
    };
  }

  const hasAlpha = colorType === 6 || colorType === 4 || hasTRNS;
  if (!hasAlpha) {
    return {
      valid: false,
      width,
      height,
      hasAlpha: false,
      reason: 'PNG must include alpha transparency (RGBA) so supporter photos show through the cutout.',
    };
  }

  return { valid: true, width, height, hasAlpha };
}

function readPngDimensionsQuick(filePath: string): { width: number; height: number } {
  try {
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(24);
    fs.readSync(fd, head, 0, 24, 0);
    fs.closeSync(fd);
    if (head.subarray(0, 8).equals(PNG_MAGIC)) {
      return {
        width: head.readUInt32BE(16),
        height: head.readUInt32BE(20),
      };
    }
  } catch {
    // Fallback below
  }
  return { width: 0, height: 0 };
}

function listAvailableFrames(): FrameSummary[] {
  const frames: FrameSummary[] = [];

  if (fs.existsSync(BUILTIN_FRAME_PATH)) {
    const stat = fs.statSync(BUILTIN_FRAME_PATH);
    const dims = readPngDimensionsQuick(BUILTIN_FRAME_PATH);
    frames.push({
      id: 'default-campaign-frame',
      name: 'Official JUI Punjab Sargodha Frame',
      url: BUILTIN_FRAME_URL,
      width: dims.width,
      height: dims.height,
      sizeBytes: stat.size,
      isBuiltIn: true,
      createdAt: stat.mtime.toISOString(),
    });
  }

  if (fs.existsSync(FRAMES_DIR)) {
    const entries = fs.readdirSync(FRAMES_DIR, { withFileTypes: true });
    const uploaded: FrameSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.png')) continue;
      const fullPath = path.resolve(FRAMES_DIR, entry.name);
      if (!fullPath.startsWith(FRAMES_DIR + path.sep)) continue;
      const stat = fs.statSync(fullPath);
      const dims = readPngDimensionsQuick(fullPath);
      uploaded.push({
        id: entry.name,
        name: entry.name.replace(/\.png$/i, ''),
        url: `/frames/${encodeURIComponent(entry.name)}`,
        width: dims.width,
        height: dims.height,
        sizeBytes: stat.size,
        isBuiltIn: false,
        createdAt: stat.mtime.toISOString(),
      });
    }
    uploaded.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    frames.push(...uploaded);
  }

  return frames;
}

async function requireVerifiedAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing administrator authorization token.' });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Empty authorization token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').trim().toLowerCase();
    if (!decoded.email_verified || email !== ADMIN_EMAIL) {
      res.status(403).json({ error: 'Access restricted to the verified campaign administrator.' });
      return;
    }
    req.adminUser = decoded;
    next();
  } catch (err) {
    console.error('Admin token verification failed:', err instanceof Error ? err.message : err);
    res.status(401).json({ error: 'Invalid or expired administrator session.' });
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FRAME_BYTES },
});

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '22mb' }));

  app.use('/frames', express.static(FRAMES_DIR, { maxAge: '7d' }));
  app.use('/slides', express.static(SLIDES_DIR, { maxAge: '7d' }));
  app.use('/assets', express.static(path.resolve(PUBLIC_DIR, 'assets'), { maxAge: '7d' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/slides', (_req, res) => {
    try {
      res.json({ slides: listCustomSlides() });
    } catch (err) {
      console.error('Error listing slides:', err);
      res.status(500).json({ error: 'Unable to list slider images.' });
    }
  });

  app.post(
    '/api/admin/slide',
    requireVerifiedAdmin,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      upload.array('slides', 10)(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Invalid slider upload.' });
          return;
        }
        next();
      });
    },
    (req: AuthedRequest, res: Response) => {
      try {
        const files = (req.files as Express.Multer.File[] | undefined) || [];
        if (files.length === 0) {
          res.status(400).json({ error: 'No image files provided.' });
          return;
        }

        const saved: SlideSummary[] = [];
        for (const file of files) {
          if (file.buffer.length > 1024 * 1024) {
            res.status(400).json({
              error: `Image "${file.originalname}" exceeds the 1 MB limit. Please optimize before uploading.`,
            });
            return;
          }

          const ext = detectSliderImageExt(file.buffer);
          if (ext !== '.jpg') {
            res.status(400).json({
              error: `Unsupported format for "${file.originalname}". Only optimized JPG/JPEG images are allowed.`,
            });
            return;
          }

          const stem =
            path
              .basename(file.originalname, path.extname(file.originalname))
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 36) || 'slide';

          const safeName = `${stem}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.jpg`;
          const resolved = path.resolve(SLIDES_DIR, safeName);
          if (!resolved.startsWith(SLIDES_DIR + path.sep)) {
            res.status(400).json({ error: 'Invalid slide path.' });
            return;
          }

          fs.writeFileSync(resolved, file.buffer);
          const stat = fs.statSync(resolved);
          saved.push({
            id: safeName,
            name: safeName.replace(/\.jpg$/i, ''),
            url: `/slides/${encodeURIComponent(safeName)}`,
            sizeBytes: stat.size,
            createdAt: stat.mtime.toISOString(),
          });
        }

        res.status(201).json({ slides: listCustomSlides(), uploaded: saved });
      } catch (err) {
        console.error('Error uploading slider images:', err);
        res.status(500).json({ error: 'Failed to save slider images.' });
      }
    }
  );

  app.delete('/api/admin/slide/:filename', requireVerifiedAdmin, (req: AuthedRequest, res: Response) => {
    const rawName = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_.\-]+\.(jpe?g|png|webp)$/i.test(rawName)) {
      res.status(400).json({ error: 'Invalid slide filename.' });
      return;
    }

    const resolvedPath = path.resolve(SLIDES_DIR, rawName);
    if (!resolvedPath.startsWith(SLIDES_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid slide path.' });
      return;
    }

    if (!fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Slide not found.' });
      return;
    }

    fs.unlinkSync(resolvedPath);
    res.json({ deleted: true });
  });

  app.get('/api/admin/frames', requireVerifiedAdmin, (_req: AuthedRequest, res: Response) => {
    try {
      const frames = listAvailableFrames();
      res.json({ frames });
    } catch (err) {
      console.error('Error listing frames:', err);
      res.status(500).json({ error: 'Unable to list campaign frames.' });
    }
  });

  app.post(
    '/api/admin/frame',
    requireVerifiedAdmin,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('multipart/form-data')) {
        upload.single('frame')(req, res, (err) => {
          if (err) {
            res.status(400).json({ error: err.message || 'Invalid multipart upload.' });
            return;
          }
          next();
        });
      } else {
        next();
      }
    },
    (req: AuthedRequest, res: Response) => {
      try {
        let buffer: Buffer | null = null;
        let originalLabel = 'campaign-frame';

        if (req.file && req.file.buffer) {
          buffer = req.file.buffer;
          originalLabel = req.file.originalname || originalLabel;
        } else if (req.body && typeof req.body.dataUrl === 'string') {
          const match = req.body.dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
          if (!match) {
            res.status(400).json({ error: 'Expected a base64 PNG data URL.' });
            return;
          }
          buffer = Buffer.from(match[1], 'base64');
          if (typeof req.body.filename === 'string' && req.body.filename.trim()) {
            originalLabel = req.body.filename.trim();
          }
        }

        if (!buffer || buffer.length === 0) {
          res.status(400).json({ error: 'No PNG frame file was provided.' });
          return;
        }

        if (buffer.length > MAX_FRAME_BYTES) {
          res.status(400).json({ error: 'Frame PNG exceeds 15MB maximum file size.' });
          return;
        }

        const inspection = inspectTransparentPng(buffer);
        if (!inspection.valid) {
          res.status(400).json({ error: inspection.reason || 'Invalid transparent PNG.' });
          return;
        }

        const sanitizedStem = path
          .basename(originalLabel, path.extname(originalLabel))
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'campaign-frame';

        const safeFileName = `${sanitizedStem}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.png`;
        const resolvedPath = path.resolve(FRAMES_DIR, safeFileName);

        if (!resolvedPath.startsWith(FRAMES_DIR + path.sep)) {
          res.status(400).json({ error: 'Invalid target frame path.' });
          return;
        }

        fs.writeFileSync(resolvedPath, buffer);
        const stat = fs.statSync(resolvedPath);

        const frame: FrameSummary = {
          id: safeFileName,
          name: safeFileName.replace(/\.png$/i, ''),
          url: `/frames/${encodeURIComponent(safeFileName)}`,
          width: inspection.width,
          height: inspection.height,
          sizeBytes: stat.size,
          isBuiltIn: false,
          createdAt: stat.mtime.toISOString(),
        };

        res.status(201).json({ frame });
      } catch (err) {
        console.error('Error uploading frame:', err);
        res.status(500).json({ error: 'Failed to save campaign frame.' });
      }
    }
  );

  app.delete('/api/admin/frame/:filename', requireVerifiedAdmin, (req: AuthedRequest, res: Response) => {
    const rawName = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_.\-]+\.png$/.test(rawName)) {
      res.status(400).json({ error: 'Invalid frame filename.' });
      return;
    }

    const resolvedPath = path.resolve(FRAMES_DIR, rawName);
    if (!resolvedPath.startsWith(FRAMES_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid frame path.' });
      return;
    }

    if (!fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Frame not found.' });
      return;
    }

    fs.unlinkSync(resolvedPath);
    res.json({ deleted: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DMC JUI Punjab Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
