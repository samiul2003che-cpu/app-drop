const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB) || 2048; // 2 GB default
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const COOKIE_NAME = 'appdrop_session';

const ROOT_DIR = __dirname;
const DATA_ROOT = process.env.DATA_ROOT ? path.resolve(process.env.DATA_ROOT) : ROOT_DIR;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(DATA_ROOT, 'data');
const UPLOADS_DIR = path.join(DATA_ROOT, 'uploads');
const ICONS_DIR = path.join(UPLOADS_DIR, 'icons');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');

for (const dir of [DATA_DIR, UPLOADS_DIR, ICONS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// ---------- Persistence Helpers ----------

function defaultStore() {
  return {
    app: {
      name: 'Paperplane',
      tagline: 'Official downloads and updates straight from the developer.',
      description:
        'Download the latest version of this app directly. Every release includes version history, release notes, and a SHA-256 checksum so you can verify your download.',
      publisher: 'App Publisher',
      website: '',
      supportEmail: '',
      iconUrl: '/default-icon.jpg',
      updatedAt: new Date().toISOString(),
    },
    releases: [],
    admin: {
      passwordHash: null,
    },
  };
}

function readJsonAtomic(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to read ${filePath}:`, err.message);
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

let store = readJsonAtomic(STORE_PATH, null);
if (!store) {
  store = defaultStore();
  writeJsonAtomic(STORE_PATH, store);
}

if (process.env.ADMIN_PASSWORD && !store.admin.passwordHash) {
  store.admin.passwordHash = hashPassword(process.env.ADMIN_PASSWORD);
  writeJsonAtomic(STORE_PATH, store);
}

function saveStore() {
  writeJsonAtomic(STORE_PATH, store);
}

let sessions = readJsonAtomic(SESSIONS_PATH, {});

function saveSessions() {
  const now = Date.now();
  for (const [token, info] of Object.entries(sessions)) {
    if (!info || info.expiresAt <= now) {
      delete sessions[token];
    }
  }
  writeJsonAtomic(SESSIONS_PATH, sessions);
}

// ---------- Auth Helpers ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(val);
  }
  return result;
}

function createSession(res) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions[token] = { expiresAt: Date.now() + SESSION_TTL_MS };
  saveSessions();
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000
    )}`
  );
  return token;
}

function clearSession(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (token && sessions[token]) {
    delete sessions[token];
    saveSessions();
  }
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

function isAuthenticated(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) return false;
  const info = sessions[token];
  if (!info) return false;
  if (info.expiresAt <= Date.now()) {
    delete sessions[token];
    saveSessions();
    return false;
  }
  return true;
}

function requireAuth(req, res, next) {
  if (!isAuthenticated(req)) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  next();
}

// Gentle in-memory login rate limiter
const loginAttempts = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60_000;
  }
  entry.count += 1;
  loginAttempts.set(ip, entry);
  return entry.count <= 12;
}

// ---------- File Helpers ----------

function sanitizeDisplayFileName(name) {
  const base = path.basename(String(name || 'app-release'));
  const cleaned = base.replace(/[\r\n"\\/<>:*?|]/g, '_').trim();
  return cleaned || 'app-release';
}

function detectPlatform(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.apk') || lower.endsWith('.aab')) return 'Android';
  if (lower.endsWith('.ipa')) return 'iOS';
  if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.endsWith('.msix')) return 'Windows';
  if (lower.endsWith('.dmg') || lower.endsWith('.pkg')) return 'macOS';
  if (lower.endsWith('.appimage') || lower.endsWith('.deb') || lower.endsWith('.rpm')) return 'Linux';
  if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'Archive';
  return 'Universal';
}

function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function publicRelease(rel) {
  return {
    id: rel.id,
    version: rel.version,
    platform: rel.platform,
    channel: rel.channel || 'Stable',
    notes: rel.notes || '',
    fileName: rel.fileName,
    size: rel.size,
    sha256: rel.sha256,
    downloads: rel.downloads || 0,
    isLatest: Boolean(rel.isLatest),
    createdAt: rel.createdAt,
  };
}

function sortedReleases() {
  return [...store.releases].sort((a, b) => {
    if (a.isLatest && !b.isLatest) return -1;
    if (!a.isLatest && b.isLatest) return 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn('Could not delete file:', filePath, err.message);
  }
}

function isValidUrl(value) {
  if (!value) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------- Middleware ----------

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

// Multer storage for app releases
const releaseStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const safeOrig = sanitizeDisplayFileName(file.originalname);
    const ext = path.extname(safeOrig).replace(/[^a-zA-Z0-9._-]/g, '');
    cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
  },
});

const uploadRelease = multer({
  storage: releaseStorage,
  limits: {
    fileSize: MAX_UPLOAD_MB * 1024 * 1024,
  },
});

// Multer storage for app icon
const ALLOWED_ICON_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.svg']);
const iconStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, ICONS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_ICON_EXTS.has(ext) ? ext : '.png';
    cb(null, `icon-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`);
  },
});

const uploadIcon = multer({
  storage: iconStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_ICON_EXTS.has(ext)) {
      return cb(new Error('Icon must be a PNG, JPG, WebP, GIF, ICO, or SVG image.'));
    }
    cb(null, true);
  },
});

// ---------- Public Routes ----------

app.get('/api/app', (req, res) => {
  const list = sortedReleases().map(publicRelease);
  const latest = list.find((r) => r.isLatest) || list[0] || null;
  const totalDownloads = list.reduce((sum, r) => sum + (r.downloads || 0), 0);
  res.json({
    app: store.app,
    latest,
    releases: list,
    totalDownloads,
    hasReleases: list.length > 0,
    maxUploadMb: MAX_UPLOAD_MB,
  });
});

app.get('/icons/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(ICONS_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('Not found');
  }
  if (safeName.toLowerCase().endsWith('.svg')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(filePath);
});

function streamReleaseDownload(req, res, release) {
  if (!release) {
    return res.status(404).json({ error: 'No release available to download.' });
  }
  const safeStored = path.basename(release.storedName);
  const filePath = path.join(UPLOADS_DIR, safeStored);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Release file is missing on server.' });
  }

  // Only increment counter when starting from byte 0 (avoid double-counting range requests)
  const range = req.headers.range;
  if (!range || /^bytes=0-/.test(range)) {
    release.downloads = (release.downloads || 0) + 1;
    saveStore();
  }

  const downloadName = sanitizeDisplayFileName(release.fileName);
  res.download(filePath, downloadName, (err) => {
    if (err && !res.headersSent) {
      console.error('Download error:', err.message);
      res.status(500).json({ error: 'Failed to download file.' });
    }
  });
}

app.get('/api/download/latest', (req, res) => {
  const list = sortedReleases();
  const latest = list.find((r) => r.isLatest) || list[0];
  streamReleaseDownload(req, res, latest);
});

app.get('/api/download/:id', (req, res) => {
  const release = store.releases.find((r) => r.id === req.params.id);
  streamReleaseDownload(req, res, release);
});

// ---------- Auth Routes ----------

app.get('/api/auth/status', (req, res) => {
  res.json({
    configured: Boolean(store.admin.passwordHash),
    authenticated: isAuthenticated(req),
  });
});

app.post('/api/auth/setup', (req, res) => {
  if (store.admin.passwordHash) {
    return res.status(403).json({ error: 'Admin password is already configured.' });
  }
  const password = String(req.body?.password || '');
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  store.admin.passwordHash = hashPassword(password);
  saveStore();
  createSession(res);
  res.json({ ok: true, authenticated: true });
});

app.post('/api/auth/login', (req, res) => {
  if (!checkRateLimit(req.ip)) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a minute.' });
  }
  if (!store.admin.passwordHash) {
    return res.status(400).json({ error: 'Admin account is not set up yet.' });
  }
  const password = String(req.body?.password || '');
  if (!verifyPassword(password, store.admin.passwordHash)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }
  createSession(res);
  res.json({ ok: true, authenticated: true });
});

app.post('/api/auth/logout', (req, res) => {
  clearSession(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (!verifyPassword(currentPassword, store.admin.passwordHash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  store.admin.passwordHash = hashPassword(newPassword);
  saveStore();
  res.json({ ok: true });
});

// ---------- Admin Routes ----------

app.post('/api/admin/releases', requireAuth, (req, res) => {
  uploadRelease.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `File exceeds the maximum upload size of ${MAX_UPLOAD_MB} MB.`,
        });
      }
      return res.status(400).json({ error: uploadErr.message || 'Upload failed.' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Please choose an app file to upload.' });
    }

    const version = String(req.body?.version || '').trim().replace(/^v/i, '');
    if (!version || version.length > 40) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: 'Please enter a valid version number (e.g. 1.0.0).' });
    }

    const originalName = sanitizeDisplayFileName(req.file.originalname);
    const platform = String(req.body?.platform || '').trim() || detectPlatform(originalName);
    const channelRaw = String(req.body?.channel || 'Stable').trim();
    const channel = channelRaw === 'Beta' ? 'Beta' : 'Stable';
    const notes = String(req.body?.notes || '').trim().slice(0, 10000);
    const setLatest =
      store.releases.length === 0 ||
      req.body?.setLatest === 'true' ||
      req.body?.setLatest === true ||
      req.body?.setLatest === 'on';

    try {
      const sha256 = await computeSha256(req.file.path);

      if (setLatest) {
        for (const r of store.releases) {
          r.isLatest = false;
        }
      }

      const newRelease = {
        id: crypto.randomUUID(),
        version,
        platform: platform.slice(0, 40),
        channel,
        notes,
        fileName: originalName,
        storedName: req.file.filename,
        size: req.file.size,
        sha256,
        downloads: 0,
        isLatest: setLatest,
        createdAt: new Date().toISOString(),
      };

      store.releases.push(newRelease);
      store.app.updatedAt = newRelease.createdAt;
      saveStore();

      res.status(201).json({ release: publicRelease(newRelease) });
    } catch (err) {
      safeUnlink(req.file.path);
      console.error('Failed to process upload:', err);
      res.status(500).json({ error: 'Could not process uploaded file.' });
    }
  });
});

app.patch('/api/admin/releases/:id', requireAuth, (req, res) => {
  const release = store.releases.find((r) => r.id === req.params.id);
  if (!release) {
    return res.status(404).json({ error: 'Release not found.' });
  }

  if (typeof req.body?.version === 'string') {
    const cleanVer = req.body.version.trim().replace(/^v/i, '');
    if (!cleanVer || cleanVer.length > 40) {
      return res.status(400).json({ error: 'Invalid version number.' });
    }
    release.version = cleanVer;
  }

  if (typeof req.body?.platform === 'string') {
    const cleanPlat = req.body.platform.trim();
    if (cleanPlat) release.platform = cleanPlat.slice(0, 40);
  }

  if (typeof req.body?.channel === 'string') {
    release.channel = req.body.channel === 'Beta' ? 'Beta' : 'Stable';
  }

  if (typeof req.body?.notes === 'string') {
    release.notes = req.body.notes.trim().slice(0, 10000);
  }

  if (req.body?.isLatest === true) {
    for (const r of store.releases) {
      r.isLatest = r.id === release.id;
    }
  }

  store.app.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ release: publicRelease(release) });
});

app.delete('/api/admin/releases/:id', requireAuth, (req, res) => {
  const idx = store.releases.findIndex((r) => r.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Release not found.' });
  }
  const [removed] = store.releases.splice(idx, 1);
  safeUnlink(path.join(UPLOADS_DIR, path.basename(removed.storedName)));

  if (removed.isLatest && store.releases.length > 0) {
    const newest = [...store.releases].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )[0];
    newest.isLatest = true;
  }

  store.app.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ ok: true });
});

app.put('/api/admin/app', requireAuth, (req, res) => {
  const name = String(req.body?.name ?? store.app.name).trim();
  const tagline = String(req.body?.tagline ?? store.app.tagline).trim();
  const description = String(req.body?.description ?? store.app.description).trim();
  const publisher = String(req.body?.publisher ?? store.app.publisher).trim();
  const website = String(req.body?.website ?? store.app.website).trim();
  const supportEmail = String(req.body?.supportEmail ?? store.app.supportEmail).trim();

  if (!name || name.length > 80) {
    return res.status(400).json({ error: 'App name is required (max 80 characters).' });
  }
  if (!isValidUrl(website)) {
    return res.status(400).json({ error: 'Website URL must start with http:// or https://.' });
  }

  store.app = {
    ...store.app,
    name,
    tagline: tagline.slice(0, 180),
    description: description.slice(0, 3000),
    publisher: publisher.slice(0, 80),
    website: website.slice(0, 300),
    supportEmail: supportEmail.slice(0, 160),
    updatedAt: new Date().toISOString(),
  };
  saveStore();
  res.json({ app: store.app });
});

app.post('/api/admin/app/icon', requireAuth, (req, res) => {
  uploadIcon.single('icon')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Icon upload failed.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please select an icon image.' });
    }
    // Remove previous custom icon if stored in /icons/
    if (store.app.iconUrl && store.app.iconUrl.startsWith('/icons/')) {
      const oldName = path.basename(store.app.iconUrl);
      safeUnlink(path.join(ICONS_DIR, oldName));
    }
    store.app.iconUrl = `/icons/${req.file.filename}`;
    store.app.updatedAt = new Date().toISOString();
    saveStore();
    res.json({ iconUrl: store.app.iconUrl, app: store.app });
  });
});

// ---------- SPA Fallback ----------

app.get(/.*/, (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found.' });
  }
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`AppDrop server running at http://localhost:${PORT}`);
});
