const express = require('express');
const { Client } = require('ldapts');
const multer = require('multer');
const ExcelJS = require('exceljs');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');
const { monitorEventLoopDelay } = require('perf_hooks');

const eventLoopMonitor = monitorEventLoopDelay({ resolution: 20 });
eventLoopMonitor.enable();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Tehran';

const PUBLIC_DIR = path.join(__dirname, 'public');
const ENGLISH_PAGES_DIR = path.join(__dirname, 'locales', 'en');
const ENGLISH_MESSAGES = require('./locales/api.en.json');
const ENGLISH_UI = require('./locales/ui.en.json');
function englishText(text) {
    return Object.hasOwn(ENGLISH_UI, text) ? ENGLISH_UI[text] : text;
}
function englishDate(date, fallback = '') {
    const parsed = date ? new Date(date) : null;
    return parsed && !Number.isNaN(parsed.getTime())
        ? parsed.toLocaleDateString('en-GB', { timeZone: APP_TIMEZONE })
        : String(fallback).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x06f0));
}

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || path.join(DATA_DIR, 'uploads'));
const LOGS_DIR = path.resolve(process.env.LOGS_DIR || path.join(DATA_DIR, 'logs'));
const TICKETS_FILE = path.join(DATA_DIR, 'tickets.json');
const SECRET_FILE = path.join(DATA_DIR, '.session-secret');
const REVOKED_FILE = path.join(DATA_DIR, '.revoked-sessions.json');
const AUDIT_LOG_FILE = path.join(LOGS_DIR, 'audit.log');
const MAX_AUDIT_LOG_BYTES = 5 * 1024 * 1024; // 5MB

for (const dir of [DATA_DIR, UPLOADS_DIR, LOGS_DIR]) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

// ==========================================
// Active Directory configuration (no organization-specific defaults)
// ==========================================
const envAdmins = (process.env.AD_ADMIN_USERS || '')
    .split(',')
    .map(u => u.trim().toLowerCase())
    .filter(Boolean);

const AD_CONFIG = {
    url: (process.env.AD_URL || '').trim(),
    domain: (process.env.AD_DOMAIN || '').trim(),
    netbios: (process.env.AD_NETBIOS || '').trim(),
    baseDN: (process.env.AD_BASE_DN || '').trim(),
    itGroupCN: (process.env.AD_IT_GROUP_CN || '').trim(),
    itGroupDN: (process.env.AD_IT_GROUP_DN || '').trim(),
    adminUsers: envAdmins
};

function buildLdapTlsOptions() {
    if (!AD_CONFIG.url.toLowerCase().startsWith('ldaps://')) return undefined;
    const opts = {
        rejectUnauthorized: true
    };
    if (process.env.AD_TLS_CA_FILE) {
        opts.ca = fs.readFileSync(process.env.AD_TLS_CA_FILE);
    }
    return opts;
}

const VALID_PRIORITIES = new Set(['عادی', 'مهم', 'فوری']);
const VALID_STATUSES = new Set(['ثبت شده', 'در حال بررسی', 'پاسخ داده شد', 'بسته شده']);
const VALID_CATEGORIES = new Set([
    'شبکه و اینترنت',
    'سخت‌افزار و چاپگر',
    'نرم‌افزار و ایمیل',
    'حساب کاربری و دسترسی',
    'دوربین و امنیت',
    'سایر'
]);

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
    '.pdf', '.txt', '.log', '.csv',
    '.xlsx', '.xls', '.docx', '.doc', '.pptx', '.ppt',
    '.zip', '.rar', '.7z', '.json', '.xml'
]);

const TICKET_ID_REGEX = /^IT-\d{4,10}$/;
const SESSION_COOKIE_NAME = 'helpdesk_session';
const SESSION_TTL_HOURS = Math.max(1, Math.min(168, Number(process.env.SESSION_TTL_HOURS) || 8));
const SESSION_TTL_MS = SESSION_TTL_HOURS * 60 * 60 * 1000;
const MAX_REVOKED_ENTRIES = 5000;

const LIMITS = {
    username: 128,
    password: 256,
    unit: 120,
    subject: 200,
    description: 5000,
    message: 3000,
    assignee: 120,
    fileSize: 10 * 1024 * 1024, // 10MB
    filename: 180
};

// ==========================================
// Audit Logging (Async Buffered, Non-blocking)
// ==========================================
let auditBuffer = [];
let auditFlushing = false;
const MAX_AUDIT_BUFFER = 2000;

function sanitizeLogValue(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').slice(0, 300);
}

function getClientIp(req) {
    return sanitizeLogValue(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
}

async function flushAuditBuffer() {
    if (auditFlushing || auditBuffer.length === 0) return;
    auditFlushing = true;
    const chunk = auditBuffer.join('');
    auditBuffer = [];
    try {
        try {
            const st = await fsp.stat(AUDIT_LOG_FILE);
            if (st.size > MAX_AUDIT_LOG_BYTES) {
                const rotated = `${AUDIT_LOG_FILE}.1`;
                try { await fsp.unlink(rotated); } catch (_) {}
                await fsp.rename(AUDIT_LOG_FILE, rotated);
            }
        } catch (_) {}
        await fsp.appendFile(AUDIT_LOG_FILE, chunk, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
        console.error('Failed to write audit log:', err.message);
    } finally {
        auditFlushing = false;
        if (auditBuffer.length > 0) setImmediate(flushAuditBuffer);
    }
}

function flushAuditBufferSync() {
    if (auditBuffer.length === 0) return;
    try {
        fs.appendFileSync(AUDIT_LOG_FILE, auditBuffer.join(''), { encoding: 'utf8', mode: 0o600 });
        auditBuffer = [];
    } catch (_) {}
}

function auditLog(event, meta = {}) {
    if (auditBuffer.length >= MAX_AUDIT_BUFFER) return; // backpressure: drop excess logs rather than OOM
    const cleanMeta = {};
    for (const [k, v] of Object.entries(meta)) {
        cleanMeta[k] = typeof v === 'boolean' || typeof v === 'number' ? v : sanitizeLogValue(v);
    }
    auditBuffer.push(JSON.stringify({
        ts: new Date().toISOString(),
        event: sanitizeLogValue(event),
        ...cleanMeta
    }) + '\n');
    setImmediate(flushAuditBuffer);
}

// ==========================================
// Session Signing, Verification & Revocation
// ==========================================
function getSessionSecret() {
    if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 32) {
        return process.env.SESSION_SECRET.trim();
    }
    try {
        if (fs.existsSync(SECRET_FILE)) {
            const saved = fs.readFileSync(SECRET_FILE, 'utf8').trim();
            if (saved.length >= 32) return saved;
        }
        const generated = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(SECRET_FILE, generated, { encoding: 'utf8', mode: 0o600 });
        return generated;
    } catch (_) {
        return crypto.randomBytes(32).toString('hex');
    }
}

const SESSION_SECRET = getSessionSecret();
const revokedSessions = new Map(); // jti -> exp timestamp

function loadRevokedSessions() {
    if (!fs.existsSync(REVOKED_FILE)) return;
    try {
        const parsed = JSON.parse(fs.readFileSync(REVOKED_FILE, 'utf8') || '{}');
        const now = Date.now();
        for (const [jti, exp] of Object.entries(parsed)) {
            if (typeof exp === 'number' && exp > now) {
                revokedSessions.set(jti, exp);
            }
        }
    } catch (_) {}
}

function persistRevokedSessions() {
    const now = Date.now();
    for (const [jti, exp] of revokedSessions.entries()) {
        if (exp <= now) revokedSessions.delete(jti);
    }
    if (revokedSessions.size > MAX_REVOKED_ENTRIES) {
        const overflow = revokedSessions.size - MAX_REVOKED_ENTRIES;
        let removed = 0;
        for (const key of revokedSessions.keys()) {
            revokedSessions.delete(key);
            if (++removed >= overflow) break;
        }
    }
    try {
        const tmpFile = `${REVOKED_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(Object.fromEntries(revokedSessions)), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpFile, REVOKED_FILE);
    } catch (_) {}
}

loadRevokedSessions();

function signPayload(payloadB64) {
    return crypto
        .createHmac('sha256', SESSION_SECRET)
        .update(payloadB64)
        .digest('base64url');
}

function createSessionToken(user) {
    const payload = {
        jti: crypto.randomBytes(16).toString('hex'),
        user: {
            username: String(user.username || '').toLowerCase(),
            fullName: String(user.fullName || user.username || ''),
            department: String(user.department || ''),
            isAdmin: Boolean(user.isAdmin)
        },
        iat: Date.now(),
        exp: Date.now() + SESSION_TTL_MS
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = signPayload(payloadB64);
    return `${payloadB64}.${sig}`;
}

function verifySessionPayload(token) {
    if (!token || typeof token !== 'string') return null;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0 || token.indexOf('.', dotIdx + 1) !== -1) return null;

    const payloadB64 = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    const expectedSig = signPayload(payloadB64);

    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return null;
    }

    try {
        const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
        if (!parsed || !parsed.user || typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) {
            return null;
        }
        if (Date.now() > parsed.exp) return null;
        if (typeof parsed.user.username !== 'string' || !parsed.user.username) return null;
        if (typeof parsed.user.isAdmin !== 'boolean') return null;
        if (parsed.jti && revokedSessions.has(parsed.jti)) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

function verifySessionToken(token) {
    const parsed = verifySessionPayload(token);
    return parsed ? parsed.user : null;
}

function revokeSessionToken(token) {
    const parsed = verifySessionPayload(token);
    if (!parsed || !parsed.jti) return false;
    revokedSessions.set(parsed.jti, parsed.exp);
    persistRevokedSessions();
    return true;
}

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        try {
            cookies[k] = decodeURIComponent(v);
        } catch (_) {
            cookies[k] = v;
        }
    }
    return cookies;
}

function getRawSessionCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME] || null;
}

function getAuthenticatedUser(req) {
    return verifySessionToken(getRawSessionCookie(req));
}

function shouldUseSecureCookie(req) {
    if (process.env.COOKIE_SECURE === 'true') return true;
    if (process.env.COOKIE_SECURE === 'false') return false;
    return Boolean(req.secure);
}

// ==========================================
// Rate Limiting (In-memory, bounded)
// ==========================================
function createRateLimiter({ windowMs, maxRequests, maxKeys = 5000 }) {
    const buckets = new Map();

    function cleanup(now) {
        if (buckets.size <= maxKeys) return;
        for (const [k, hits] of buckets.entries()) {
            const fresh = hits.filter(ts => now - ts < windowMs);
            if (fresh.length === 0) buckets.delete(k);
            else buckets.set(k, fresh);
        }
    }

    return function check(key) {
        const now = Date.now();
        cleanup(now);
        const existing = buckets.get(key) || [];
        const fresh = existing.filter(ts => now - ts < windowMs);
        if (fresh.length >= maxRequests) {
            buckets.set(key, fresh);
            const oldest = fresh[0];
            const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
            return { allowed: false, retryAfterSec };
        }
        fresh.push(now);
        buckets.set(key, fresh);
        return { allowed: true, retryAfterSec: 0 };
    };
}

const loginIpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, maxRequests: Number(process.env.LOGIN_IP_RATE_LIMIT_MAX) || 15 });
const loginUserLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, maxRequests: Number(process.env.LOGIN_USER_RATE_LIMIT_MAX) || 10 });
const apiLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: Number(process.env.API_RATE_LIMIT_MAX) || 240 });
const networkStatusLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: Number(process.env.NETWORK_RATE_LIMIT_MAX) || 30 });

// ==========================================
// Security Middleware & Guards
// ==========================================
function securityHeadersMiddleware(_req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader(
        'Content-Security-Policy',
        [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self'",
            "connect-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "frame-ancestors 'none'",
            "form-action 'self'"
        ].join('; ')
    );
    next();
}

const ALLOWED_ORIGINS = new Set(
    (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map(o => o.trim().toLowerCase())
        .filter(Boolean)
);

function requireSameOrigin(req, res, next) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

    const secFetchSite = req.get('sec-fetch-site');
    if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
        auditLog('CSRF_BLOCKED', { ip: getClientIp(req), method: req.method, path: req.path, reason: 'sec-fetch-site' });
        return res.status(403).json({ ok: false, message: 'درخواست نامعتبر (Cross-Site).' });
    }

    const reqHost = (req.get('host') || '').toLowerCase();
    const originHeader = req.get('origin');
    const refererHeader = req.get('referer');

    const source = originHeader || refererHeader;
    if (source) {
        try {
            const parsed = new URL(source);
            const normalizedOrigin = parsed.origin.toLowerCase();
            if (ALLOWED_ORIGINS.size > 0 && ALLOWED_ORIGINS.has(normalizedOrigin)) {
                return next();
            }
            if (parsed.host.toLowerCase() !== reqHost) {
                auditLog('CSRF_BLOCKED', { ip: getClientIp(req), method: req.method, path: req.path, source: normalizedOrigin });
                return res.status(403).json({ ok: false, message: 'مبدا درخواست مجاز نیست.' });
            }
        } catch (_) {
            auditLog('CSRF_BLOCKED', { ip: getClientIp(req), method: req.method, path: req.path, reason: 'invalid-origin' });
            return res.status(403).json({ ok: false, message: 'مبدا درخواست نامعتبر است.' });
        }
    }
    next();
}

function requireAuth(req, res, next) {
    const user = getAuthenticatedUser(req);
    if (!user) {
        return res.status(401).json({ ok: false, message: 'نشست کاربری معتبر نیست. لطفاً دوباره وارد شوید.' });
    }
    req.user = user;
    next();
}

function requireAdmin(req, res, next) {
    if (!req.user || !req.user.isAdmin) {
        auditLog('ACCESS_DENIED', {
            ip: getClientIp(req),
            username: req.user && req.user.username,
            method: req.method,
            path: req.path
        });
        return res.status(403).json({ ok: false, message: 'شما مجوز دسترسی به این عملیات را ندارید.' });
    }
    next();
}

function validateTicketIdParam(req, res, next) {
    if (!TICKET_ID_REGEX.test(req.params.id || '')) {
        return res.status(400).json({ ok: false, message: 'کد تیکت معتبر نیست.' });
    }
    next();
}

// ==========================================
// Validation & Sanitization Helpers
// ==========================================
function escapeLdapFilter(value) {
    return String(value).replace(/[\\*()\0]/g, ch => {
        const hex = ch.charCodeAt(0).toString(16).padStart(2, '0');
        return `\\${hex}`;
    });
}

function sanitizeExcelCell(value) {
    const str = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(str)) {
        return `'${str}`;
    }
    return str;
}

function normalizeTextInput(val, maxLen) {
    if (typeof val !== 'string') return '';
    return val.replace(/\0/g, '').trim().slice(0, maxLen);
}

function normalizeUsernameInput(raw) {
    if (typeof raw !== 'string') return null;
    if (raw.includes('\0') || /[\r\n]/.test(raw)) return null;
    let clean = raw.trim();
    if (!clean || clean.length > LIMITS.username) return null;

    if (clean.includes('@')) {
        const parts = clean.split('@');
        if (parts.length !== 2) return null;
        clean = parts[0].trim();
    } else if (clean.includes('\\')) {
        const parts = clean.split('\\');
        if (parts.length !== 2) return null;
        clean = parts[1].trim();
    }

    if (!clean || clean.length > LIMITS.username) return null;
    if (!/^[a-zA-Z0-9._-]+$/.test(clean)) return null;
    return clean;
}

function formatPersianDate(date = new Date()) {
    return date.toLocaleDateString('fa-IR', { timeZone: APP_TIMEZONE });
}

function formatPersianTime(date = new Date()) {
    return date.toLocaleTimeString('fa-IR', { timeZone: APP_TIMEZONE, hour: '2-digit', minute: '2-digit' });
}

// ==========================================
// Storage (In-Memory Indexed Cache + Coalesced Async Group-Commit + NTFS Retry)
// ==========================================
const MAX_PENDING_WRITES = Math.max(50, Number(process.env.MAX_PENDING_WRITES) || 1000);
const MAX_CONCURRENT_UPLOADS = Math.max(5, Number(process.env.MAX_CONCURRENT_UPLOADS) || 30);
const MAX_CONCURRENT_EXPORTS = Math.max(1, Number(process.env.MAX_CONCURRENT_EXPORTS) || 2);

let activeUploads = 0;
let activeExports = 0;

let memoryTickets = null;
let ticketIndex = new Map();
let adminViewMap = new Map();
let adminViewsCache = [];
let adminViewsDirty = false;
let ownerViewMaps = new Map(); // username -> { ids: string[], map: Map<id, view>, list: [], dirty: boolean }
let lastFileSig = '';
let writeQueue = Promise.resolve();
let pendingWriteCount = 0;

let stateGeneration = 0;
let flushedGeneration = 0;
let flushInFlight = null;

function sanitizeTicketForClient(ticket, { includeInternal = false } = {}) {
    if (!ticket) return ticket;
    const msgs = Array.isArray(ticket.messages)
        ? (includeInternal ? ticket.messages : ticket.messages.filter(m => !m.internal))
        : [];
    const hasAttachment = Boolean(ticket.attachment && ticket.attachment.storedName);
    const safeAttachment = hasAttachment
        ? {
            originalName: ticket.attachment.originalName || ticket.fileName || 'attachment',
            size: ticket.attachment.size || 0,
            mimeType: ticket.attachment.mimeType || 'application/octet-stream'
        }
        : null;

    return {
        ...ticket,
        version: typeof ticket.version === 'number' ? ticket.version : 1,
        hasAttachment,
        attachment: safeAttachment,
        messages: msgs
    };
}

function getOrCreateOwnerBucket(owner) {
    let bucket = ownerViewMaps.get(owner);
    if (!bucket) {
        bucket = { ids: [], map: new Map(), list: [], dirty: false };
        ownerViewMaps.set(owner, bucket);
    }
    return bucket;
}

function rebuildIndexes(tickets) {
    const byId = new Map();
    const byAdminId = new Map();
    const byOwner = new Map();
    const adminViews = new Array(tickets.length);

    for (let i = 0; i < tickets.length; i++) {
        const t = tickets[i];
        byId.set(t.id, t);
        const aView = sanitizeTicketForClient(t, { includeInternal: true });
        byAdminId.set(t.id, aView);
        adminViews[i] = aView;

        const owner = t.senderUsername;
        if (owner) {
            let bucket = byOwner.get(owner);
            if (!bucket) {
                bucket = { ids: [], map: new Map(), list: [], dirty: false };
                byOwner.set(owner, bucket);
            }
            const oView = sanitizeTicketForClient(t, { includeInternal: false });
            bucket.ids.push(t.id);
            bucket.map.set(t.id, oView);
            bucket.list.push(oView);
        }
    }

    ticketIndex = byId;
    adminViewMap = byAdminId;
    adminViewsCache = adminViews;
    adminViewsDirty = false;
    ownerViewMaps = byOwner;
}

function upsertTicketInIndexes(ticket, { isNew = false } = {}) {
    if (!ticket) return;
    ticketIndex.set(ticket.id, ticket);
    adminViewMap.set(ticket.id, sanitizeTicketForClient(ticket, { includeInternal: true }));
    adminViewsDirty = true;

    const owner = ticket.senderUsername;
    if (owner) {
        const bucket = getOrCreateOwnerBucket(owner);
        const oView = sanitizeTicketForClient(ticket, { includeInternal: false });
        if (isNew && !bucket.map.has(ticket.id)) {
            bucket.ids.unshift(ticket.id);
        } else if (!bucket.map.has(ticket.id)) {
            bucket.ids.push(ticket.id);
        }
        bucket.map.set(ticket.id, oView);
        bucket.dirty = true;
    }
}

function removeTicketFromIndexes(ticket) {
    if (!ticket) return;
    ticketIndex.delete(ticket.id);
    adminViewMap.delete(ticket.id);
    adminViewsDirty = true;

    const owner = ticket.senderUsername;
    if (owner) {
        const bucket = ownerViewMaps.get(owner);
        if (bucket) {
            bucket.map.delete(ticket.id);
            bucket.ids = bucket.ids.filter(id => id !== ticket.id);
            bucket.dirty = true;
        }
    }
}

function getAdminViews() {
    if (adminViewsDirty) {
        const list = memoryTickets || [];
        const views = new Array(list.length);
        for (let i = 0; i < list.length; i++) {
            views[i] = adminViewMap.get(list[i].id) || sanitizeTicketForClient(list[i], { includeInternal: true });
        }
        adminViewsCache = views;
        adminViewsDirty = false;
    }
    return adminViewsCache;
}

function getOwnerViews(username) {
    const bucket = ownerViewMaps.get(username);
    if (!bucket) return [];
    if (bucket.dirty) {
        const views = [];
        for (let i = 0; i < bucket.ids.length; i++) {
            const v = bucket.map.get(bucket.ids[i]);
            if (v) views.push(v);
        }
        bucket.list = views;
        bucket.dirty = false;
    }
    return bucket.list;
}

function getFileSignature() {
    try {
        const st = fs.statSync(TICKETS_FILE);
        return `${st.size}:${st.mtimeMs}`;
    } catch (err) {
        if (err && err.code === 'ENOENT') return 'MISSING';
        throw err;
    }
}

function readTicketsFromDisk() {
    if (!fs.existsSync(TICKETS_FILE)) {
        fs.writeFileSync(TICKETS_FILE, '[]', 'utf8');
        lastFileSig = getFileSignature();
        memoryTickets = [];
        rebuildIndexes(memoryTickets);
        return memoryTickets;
    }
    const raw = fs.readFileSync(TICKETS_FILE, 'utf8').trim();
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
        throw new Error('tickets.json root must be an array');
    }
    lastFileSig = getFileSignature();
    memoryTickets = parsed;
    rebuildIndexes(memoryTickets);
    return memoryTickets;
}

function ensureTicketsLoaded() {
    if (memoryTickets !== null && (flushInFlight || flushedGeneration < stateGeneration)) {
        return memoryTickets;
    }
    const sig = getFileSignature();
    if (memoryTickets === null || sig !== lastFileSig) {
        return readTicketsFromDisk();
    }
    return memoryTickets;
}

async function renameWithRetry(src, dest, maxAttempts = 4) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            await fsp.rename(src, dest);
            return;
        } catch (err) {
            if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && attempt < maxAttempts) {
                await new Promise(r => setTimeout(r, 15 * Math.pow(2, attempt - 1)));
                continue;
            }
            throw err;
        }
    }
}

async function persistSnapshotAsync(snapshotJson) {
    const tmpFile = `${TICKETS_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    let fh = null;
    try {
        fh = await fsp.open(tmpFile, 'w', 0o600);
        await fh.writeFile(snapshotJson, 'utf8');
        await fh.sync();
        await fh.close();
        fh = null;
        await renameWithRetry(tmpFile, TICKETS_FILE);
        lastFileSig = getFileSignature();
    } catch (err) {
        if (fh) {
            try { await fh.close(); } catch (_) {}
        }
        try { await fsp.unlink(tmpFile); } catch (_) {}
        throw err;
    }
}

// Group-commit coalescer: batches concurrent mutations into minimal atomic fsync+rename disk commits
function requestDiskFlush() {
    if (flushInFlight) return flushInFlight;
    flushInFlight = (async () => {
        try {
            // Brief yield so simultaneous mutations in the same turn coalesce into a single commit
            await new Promise(r => setImmediate(r));
            while (flushedGeneration < stateGeneration) {
                const targetGen = stateGeneration;
                const snapshot = JSON.stringify(memoryTickets || []);
                await persistSnapshotAsync(snapshot);
                flushedGeneration = targetGen;
                if (flushedGeneration < stateGeneration) {
                    await new Promise(r => setImmediate(r));
                }
            }
        } catch (err) {
            // Invalidate cache so subsequent operations reload consistent disk state
            memoryTickets = null;
            flushedGeneration = stateGeneration;
            throw err;
        }
    })().finally(() => {
        flushInFlight = null;
    });
    return flushInFlight;
}

function flushTicketsSync() {
    if (!memoryTickets || flushedGeneration >= stateGeneration) return;
    try {
        const tmpFile = `${TICKETS_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(memoryTickets), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpFile, TICKETS_FILE);
        flushedGeneration = stateGeneration;
        lastFileSig = getFileSignature();
    } catch (_) {}
}

async function mutateTickets(mutatorFn) {
    if (pendingWriteCount >= MAX_PENDING_WRITES) {
        const err = new Error('QUEUE_OVERLOADED');
        err.statusCode = 503;
        return Promise.reject(err);
    }
    pendingWriteCount++;
    const run = writeQueue.then(async () => {
        const tickets = ensureTicketsLoaded();
        const result = await mutatorFn(tickets);
        if (result && result.skipWrite) {
            return { result, flushPromise: null };
        }
        if (result && result._indexUpsert) {
            upsertTicketInIndexes(result._indexUpsert, { isNew: Boolean(result._indexIsNew) });
            delete result._indexUpsert;
            delete result._indexIsNew;
        } else if (result && result._indexRemove) {
            removeTicketFromIndexes(result._indexRemove);
            delete result._indexRemove;
        } else {
            rebuildIndexes(tickets);
        }
        stateGeneration++;
        const flushPromise = requestDiskFlush();
        return { result, flushPromise };
    });
    writeQueue = run.then(() => {}, () => {});

    try {
        const { result, flushPromise } = await run;
        if (flushPromise) {
            await flushPromise;
        }
        return result;
    } finally {
        pendingWriteCount--;
    }
}

function generateUniqueTicketId(existingTickets) {
    const hasId = id => (ticketIndex.size > 0 ? ticketIndex.has(id) : existingTickets.some(t => t.id === id));
    for (let attempts = 0; attempts < 9000; attempts++) {
        const num = crypto.randomInt(1000, 10000);
        const candidate = `IT-${num}`;
        if (!hasId(candidate)) return candidate;
    }
    for (let attempts = 0; attempts < 9000; attempts++) {
        const num = crypto.randomInt(100000, 99999999);
        const candidate = `IT-${num}`;
        if (!hasId(candidate)) return candidate;
    }
    return `IT-${Date.now()}`;
}

// ==========================================
// Idempotency Store (Prevents Duplicate Ticket Submissions on Retries / Double Clicks)
// ==========================================
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_KEYS = 5000;
const idempotencyCache = new Map(); // `${username}:${key}` -> { promise, ticket, expiresAt }

function pruneIdempotencyCache() {
    if (idempotencyCache.size <= MAX_IDEMPOTENCY_KEYS) return;
    const now = Date.now();
    for (const [k, entry] of idempotencyCache.entries()) {
        if (entry.expiresAt <= now) idempotencyCache.delete(k);
    }
}

function extractExpectedVersion(req) {
    const bodyVer = req.body && req.body.expectedVersion;
    if (typeof bodyVer === 'number' && Number.isInteger(bodyVer) && bodyVer >= 1) return bodyVer;
    const ifMatch = req.get('if-match');
    if (ifMatch) {
        const cleaned = ifMatch.replace(/"/g, '').trim();
        const num = Number(cleaned);
        if (Number.isInteger(num) && num >= 1) return num;
    }
    return null;
}

// ==========================================
// File Uploads & Safe Downloads
// ==========================================
function isAllowedUploadExtension(filename) {
    const ext = path.extname(String(filename || '')).toLowerCase();
    return Boolean(ext && ALLOWED_UPLOAD_EXTENSIONS.has(ext));
}

function normalizeOriginalFilename(name) {
    if (!name) return '';
    let base = String(name);
    try {
        if (/[\u0080-\u00ff]/.test(base)) {
            const decoded = Buffer.from(base, 'latin1').toString('utf8');
            if (!decoded.includes('\ufffd')) base = decoded;
        }
    } catch (_) {}
    base = path.basename(base).replace(/[\r\n\0\x01-\x1f\x7f"\\/:*?<>|]/g, '_').trim();
    return base.slice(0, LIMITS.filename);
}

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
        const safeName = normalizeOriginalFilename(file.originalname || '');
        const ext = path.extname(safeName).toLowerCase();
        if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
            return cb(new Error('INVALID_FILE_TYPE'));
        }
        const uniqueName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
        cb(null, uniqueName);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: LIMITS.fileSize, files: 1 },
    fileFilter: (_req, file, cb) => {
        const safeName = normalizeOriginalFilename(file.originalname || '');
        if (!isAllowedUploadExtension(safeName)) {
            return cb(new Error('INVALID_FILE_TYPE'));
        }
        cb(null, true);
    }
});

function handleSingleUpload(req, res, next) {
    if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
        res.setHeader('Retry-After', '2');
        return res.status(503).json({ ok: false, message: 'سرور مشغول پردازش فایل‌های دیگر است. لحظاتی بعد تلاش کنید.' });
    }
    const isMultipart = (req.get('content-type') || '').toLowerCase().includes('multipart/form-data');
    if (isMultipart) activeUploads++;
    let released = false;
    const release = () => {
        if (isMultipart && !released) {
            released = true;
            activeUploads = Math.max(0, activeUploads - 1);
        }
    };
    res.once('finish', release);
    res.once('close', release);

    upload.single('attachment')(req, res, err => {
        if (!err) return next();
        release();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ ok: false, message: 'حجم فایل پیوست نباید بیشتر از ۱۰ مگابایت باشد.' });
        }
        if (err.message === 'INVALID_FILE_TYPE') {
            return res.status(400).json({
                ok: false,
                message: 'نوع فایل پیوست مجاز نیست. فرمت‌های مجاز: تصویر، PDF، آفیس، متن، لاگ و فایل فشرده.'
            });
        }
        return res.status(400).json({ ok: false, message: 'خطا در دریافت فایل پیوست.' });
    });
}

function deleteAttachmentFile(ticket) {
    if (!ticket || !ticket.attachment || !ticket.attachment.storedName) return;
    const baseUploads = path.resolve(UPLOADS_DIR);
    const resolved = path.resolve(baseUploads, path.basename(ticket.attachment.storedName));
    if (!resolved.startsWith(baseUploads + path.sep)) return;
    try {
        if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
    } catch (_) {}
}

function canAccessTicket(user, ticket) {
    if (!user || !ticket) return false;
    if (user.isAdmin) return true;
    return Boolean(ticket.senderUsername && ticket.senderUsername === user.username);
}

// ==========================================
// Cached Network Connectivity Check
// ==========================================
let networkCache = { ts: 0, internet: false };
let networkCheckInFlight = null;

function checkTcpConnectivity(host, port, timeoutMs = 2500) {
    return new Promise(resolve => {
        const socket = net.createConnection({ host, port });
        let settled = false;
        const finish = ok => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.on('connect', () => finish(true));
        socket.on('timeout', () => finish(false));
        socket.on('error', () => finish(false));
    });
}

async function getCachedInternetStatus() {
    const now = Date.now();
    if (networkCache.ts > 0 && now - networkCache.ts < 10000) {
        return networkCache.internet;
    }
    if (!networkCheckInFlight) {
        networkCheckInFlight = Promise.all([
            checkTcpConnectivity('1.1.1.1', 443, 2500),
            checkTcpConnectivity('8.8.8.8', 53, 2500)
        ])
            .then(results => {
                const internet = results.some(Boolean);
                networkCache = { ts: Date.now(), internet };
                return internet;
            })
            .finally(() => {
                networkCheckInFlight = null;
            });
    }
    return networkCheckInFlight;
}

// ==========================================
// Express Middleware Pipeline
// ==========================================
app.use(securityHeadersMiddleware);
// Translate only known API error messages, never ticket/user content.
app.use('/api', (req, res, next) => {
    if (req.query.lang === 'en') {
        res.setHeader('Content-Language', 'en');
        const sendJson = res.json.bind(res);
        res.json = body => {
            if (body && body.ok === false && typeof body.message === 'string' &&
                Object.hasOwn(ENGLISH_MESSAGES, body.message)) {
                return sendJson({ ...body, message: ENGLISH_MESSAGES[body.message] });
            }
            return sendJson(body);
        };
    }
    next();
});
app.use(express.json({ limit: '512kb' }));

// Health check endpoint (lightweight, exposes zero secrets)
app.get('/api/health', (_req, res) => {
    const mem = process.memoryUsage();
    const lagMs = Number((eventLoopMonitor.mean / 1e6).toFixed(2));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        rssMB: Number((mem.rss / 1048576).toFixed(1)),
        heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(1)),
        ticketCount: memoryTickets ? memoryTickets.length : 0,
        pendingWriteCount,
        flushActive: Boolean(flushInFlight),
        activeUploads,
        activeExports,
        eventLoopLagMs: Number.isFinite(lagMs) ? lagMs : 0
    });
});

app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const rate = apiLimiter(getClientIp(req));
    if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ ok: false, message: 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.' });
    }
    next();
});

app.use('/api', requireSameOrigin);

// محافظت سمت سرور از صفحات HTML
app.get('/admin.html', (req, res, next) => {
    const user = getAuthenticatedUser(req);
    if (!user) return res.redirect('/login.html');
    if (!user.isAdmin) return res.redirect('/index.html');
    next();
});

app.get(['/index.html', '/faq.html'], (req, res, next) => {
    const user = getAuthenticatedUser(req);
    if (!user) return res.redirect('/login.html');
    next();
});

// English pages are outside the public directory and served only through
// explicit guarded routes. Both languages use the exact same API and sessions.
app.get(['/en', '/en/'], (req, res) => {
    const user = getAuthenticatedUser(req);
    return res.redirect(!user ? '/en/login.html' : user.isAdmin ? '/en/admin.html' : '/en/index.html');
});
for (const page of ['login.html', 'index.html', 'faq.html', 'admin.html']) {
    app.get('/en/' + page, (req, res) => {
        if (page !== 'login.html') {
            const user = getAuthenticatedUser(req);
            if (!user) return res.redirect('/en/login.html');
            if (page === 'admin.html' && !user.isAdmin) return res.redirect('/en/index.html');
        }
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Language', 'en');
        return res.sendFile(path.join(ENGLISH_PAGES_DIR, page));
    });
}

// فقط فایل‌های پوشه public به صورت استاتیک سرو می‌شوند
app.use(express.static(PUBLIC_DIR, { dotfiles: 'ignore' }));

app.get('/', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (user) {
        return res.redirect(user.isAdmin ? '/admin.html' : '/index.html');
    }
    res.redirect('/login.html');
});

// ==========================================
// مسیرهای احراز هویت
// ==========================================
function createLdapClient() {
    const opts = {
        url: AD_CONFIG.url,
        timeout: 5000,
        connectTimeout: 5000
    };
    const tlsOptions = buildLdapTlsOptions();
    if (tlsOptions) opts.tlsOptions = tlsOptions;
    return new Client(opts);
}

app.post('/api/login', async (req, res) => {
    const clientIp = getClientIp(req);
    const ipRate = loginIpLimiter(clientIp);
    if (!ipRate.allowed) {
        auditLog('LOGIN_RATE_LIMITED', { ip: clientIp, scope: 'ip' });
        res.setHeader('Retry-After', String(ipRate.retryAfterSec));
        return res.status(429).json({ ok: false, message: 'تعداد تلاش‌های ورود بیش از حد مجاز است. چند دقیقه دیگر تلاش کنید.' });
    }

    const { username, password } = req.body || {};
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
        return res.status(400).json({ ok: false, message: 'نام کاربری و رمز عبور الزامی است.' });
    }
    if (password.length > LIMITS.password || password.includes('\0')) {
        return res.status(400).json({ ok: false, message: 'رمز عبور نامعتبر است.' });
    }

    const cleanUser = normalizeUsernameInput(username);
    if (!cleanUser) {
        return res.status(400).json({ ok: false, message: 'نام کاربری معتبر نیست.' });
    }

    const userRate = loginUserLimiter(cleanUser.toLowerCase());
    if (!userRate.allowed) {
        auditLog('LOGIN_RATE_LIMITED', { ip: clientIp, username: cleanUser.toLowerCase(), scope: 'user' });
        res.setHeader('Retry-After', String(userRate.retryAfterSec));
        return res.status(429).json({ ok: false, message: 'تلاش‌های ورود برای این حساب موقتاً محدود شده است. چند دقیقه دیگر تلاش کنید.' });
    }

    if (!AD_CONFIG.url || !AD_CONFIG.domain || !AD_CONFIG.baseDN) {
        return res.status(503).json({ ok: false, message: 'پیکربندی اتصال به دامین تکمیل نشده است.' });
    }
    let ldapURL;
    try { ldapURL = new URL(AD_CONFIG.url); } catch (_) {
        return res.status(503).json({ ok: false, message: 'پیکربندی اتصال به دامین معتبر نیست.' });
    }
    // Never send domain credentials over plaintext LDAP except isolated loopback tests.
    if (ldapURL.protocol !== 'ldaps:' &&
        !(ldapURL.protocol === 'ldap:' && ['localhost', '127.0.0.1', '[::1]'].includes(ldapURL.hostname))) {
        return res.status(503).json({ ok: false, message: 'اتصال رمزنگاری‌شده به دامین لازم است.' });
    }
    const bindFormats = [`${cleanUser}@${AD_CONFIG.domain}`];
    if (AD_CONFIG.netbios) bindFormats.push(`${AD_CONFIG.netbios}\\${cleanUser}`);

    let authenticatedClient = null;
    let lastError = null;

    for (const bindUser of bindFormats) {
        let client;
        try {
            client = createLdapClient();
            await client.bind(bindUser, password);
            authenticatedClient = client;
            break;
        } catch (err) {
            lastError = err;
            try { if (client) await client.unbind(); } catch (_) {}
            if (err.code === 'ETIMEDOUT' || err.code === 'ECONNREFUSED' || err.code === 'EHOSTUNREACH') {
                break;
            }
        }
    }

    if (!authenticatedClient) {
        const errCode = (lastError && lastError.code) ? String(lastError.code) : '';
        const errMsg = (lastError && lastError.message) ? String(lastError.message) : '';
        console.error('❌ AD Login Failed:', errCode || errMsg);
        auditLog('LOGIN_FAILED', { ip: clientIp, username: cleanUser.toLowerCase(), code: errCode || 'INVALID_CREDENTIALS' });

        if (errCode === 'ETIMEDOUT' || errCode === 'ECONNREFUSED' || errCode === 'EHOSTUNREACH') {
            return res.status(503).json({
                ok: false,
                message: 'ارتباط با سرور دامین برقرار نشد. لطفاً اتصال شبکه یا VPN را بررسی کنید.'
            });
        }

        if (errMsg.toLowerCase().includes('strong') || errMsg.toLowerCase().includes('confidentiality')) {
            return res.status(500).json({
                ok: false,
                message: 'پیکربندی امنیتی سرور دامین نیاز به بررسی توسط واحد IT دارد.'
            });
        }

        return res.status(401).json({
            ok: false,
            message: 'نام کاربری یا رمز عبور اشتباه است.'
        });
    }

    let userPayload;
    try {
        const safeFilterUser = escapeLdapFilter(cleanUser);
        const { searchEntries } = await authenticatedClient.search(AD_CONFIG.baseDN, {
            scope: 'sub',
            filter: `(sAMAccountName=${safeFilterUser})`,
            attributes: ['displayName', 'cn', 'department', 'memberOf', 'mail']
        });

        const userObj = (searchEntries && searchEntries[0]) || {};
        const fullName = String(userObj.displayName || userObj.cn || cleanUser);
        const department = String(userObj.department || '');

        const groups = Array.isArray(userObj.memberOf)
            ? userObj.memberOf
            : (userObj.memberOf ? [userObj.memberOf] : []);

        const isInItGroup = groups.some(g =>
            AD_CONFIG.itGroupDN
                ? String(g).toLowerCase() === AD_CONFIG.itGroupDN.toLowerCase()
                : Boolean(AD_CONFIG.itGroupCN) && String(g).toLowerCase().startsWith(`cn=${AD_CONFIG.itGroupCN.toLowerCase()},`)
        );
        const isListedAdmin = AD_CONFIG.adminUsers.includes(cleanUser.toLowerCase());

        userPayload = {
            username: cleanUser.toLowerCase(),
            fullName,
            department,
            isAdmin: isInItGroup || isListedAdmin
        };
    } catch (searchErr) {
        console.error('⚠️ Profile lookup failed after bind:', searchErr.message);
        userPayload = {
            username: cleanUser.toLowerCase(),
            fullName: cleanUser,
            department: '',
            isAdmin: AD_CONFIG.adminUsers.includes(cleanUser.toLowerCase())
        };
    } finally {
        try { await authenticatedClient.unbind(); } catch (_) {}
    }

    const token = createSessionToken(userPayload);
    res.cookie(SESSION_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: shouldUseSecureCookie(req),
        path: '/',
        maxAge: SESSION_TTL_MS
    });

    auditLog('LOGIN_SUCCESS', { ip: clientIp, username: userPayload.username, isAdmin: userPayload.isAdmin });
    console.log(`✅ ورود موفق: ${sanitizeLogValue(userPayload.fullName)} (${userPayload.username})`);
    return res.json({ ok: true, user: userPayload });
});

app.post('/api/logout', (req, res) => {
    const rawToken = getRawSessionCookie(req);
    const user = verifySessionToken(rawToken);
    if (rawToken) revokeSessionToken(rawToken);
    if (user) auditLog('LOGOUT', { ip: getClientIp(req), username: user.username });
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
    res.json({ ok: true, user: req.user });
});

// ==========================================
// بررسی واقعی اتصال اینترنت سرور (با کش ۱۰ ثانیه‌ای)
// ==========================================
app.get('/api/network-status', async (req, res) => {
    const rate = networkStatusLimiter(getClientIp(req));
    if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ ok: false, message: 'تعداد درخواست بیش از حد مجاز است.' });
    }
    if (process.env.ENABLE_INTERNET_PROBE !== 'true') return res.json({ ok: true, internet: null });
    const internet = await getCachedInternetStatus();
    res.json({ ok: true, internet });
});

// ==========================================
// مسیرهای مدیریت تیکت‌ها (امن و بدون تداخل هم‌زمان)
// ==========================================
app.get('/api/tickets', requireAuth, (req, res) => {
    try {
        ensureTicketsLoaded();
        if (req.user.isAdmin && req.query.scope === 'all') {
            return res.json(getAdminViews());
        }
        return res.json(getOwnerViews(req.user.username));
    } catch (err) {
        console.error('خطا در خواندن tickets.json:', err.message);
        return res.status(500).json({ ok: false, message: 'خطا در خواندن اطلاعات تیکت‌ها.' });
    }
});

app.get('/api/tickets/export', requireAuth, requireAdmin, async (req, res) => {
    if (activeExports >= MAX_CONCURRENT_EXPORTS) {
        res.setHeader('Retry-After', '3');
        return res.status(503).json({ ok: false, message: 'گزارش اکسل دیگری در حال تولید است. چند ثانیه بعد تلاش کنید.' });
    }
    activeExports++;
    try {
        const tickets = ensureTicketsLoaded();
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Internal IT Helpdesk';
        workbook.created = new Date();

        const english = req.query.lang === 'en';
        const label = value => english ? englishText(value) : value;
        const sheet = workbook.addWorksheet(english ? 'Ticket report' : 'گزارش تیکت‌ها', {
            views: [{ rightToLeft: !english, state: 'frozen', ySplit: 3 }]
        });

        sheet.columns = [
            { key: 'id', width: 14 },
            { key: 'date', width: 14 },
            { key: 'sender', width: 22 },
            { key: 'unit', width: 18 },
            { key: 'category', width: 22 },
            { key: 'priority', width: 13 },
            { key: 'status', width: 16 },
            { key: 'assignee', width: 20 },
            { key: 'subject', width: 42 }
        ];

        sheet.mergeCells('A1:I1');
        const titleCell = sheet.getCell('A1');
        titleCell.value = english
            ? `IT Helpdesk ticket report — Export date: ${englishDate(new Date())}`
            : `گزارش تیکت‌های سامانه پشتیبانی IT سازمان — تاریخ خروجی: ${formatPersianDate()}`;
        titleCell.font = { name: 'Tahoma', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
        titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
        titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
        sheet.getRow(1).height = 32;

        sheet.mergeCells('A2:I2');
        const openCount = tickets.filter(t => t.status === 'ثبت شده' || t.status === 'در حال بررسی').length;
        const closedCount = tickets.filter(t => t.status === 'بسته شده').length;
        const summaryCell = sheet.getCell('A2');
        summaryCell.value = english
            ? `Total: ${tickets.length}   |   New / In progress: ${openCount}   |   Closed: ${closedCount}`
            : `تعداد کل: ${tickets.length}   |   باز / در حال بررسی: ${openCount}   |   بسته شده: ${closedCount}`;
        summaryCell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: 'FF1E293B' } };
        summaryCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
        summaryCell.alignment = { vertical: 'middle', horizontal: 'center' };
        sheet.getRow(2).height = 24;

        const headers = english
            ? ['Ticket ID','Created','Requester','Department','Category','Priority','Status','Assigned to','Subject']
            : ['کد تیکت', 'تاریخ ثبت', 'ارسال‌کننده', 'واحد', 'دسته‌بندی', 'اولویت', 'وضعیت', 'کارشناس مسئول', 'موضوع تیکت'];
        const headerRow = sheet.getRow(3);
        headerRow.values = headers;
        headerRow.height = 28;
        headerRow.eachCell(cell => {
            cell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center' };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FF334155' } },
                bottom: { style: 'medium', color: { argb: 'FF2563EB' } },
                left: { style: 'thin', color: { argb: 'FF334155' } },
                right: { style: 'thin', color: { argb: 'FF334155' } }
            };
        });

        sheet.autoFilter = 'A3:I3';

        const priorityStyleMap = {
            'فوری': { bg: 'FFFEE2E2', fg: 'FFB91C1C' },
            'مهم': { bg: 'FFFEF3C7', fg: 'FFB45309' },
            'عادی': { bg: 'FFDBEAFE', fg: 'FF1D4ED8' }
        };
        const statusStyleMap = {
            'پاسخ داده شد': { bg: 'FFD1FAE5', fg: 'FF047857' },
            'در حال بررسی': { bg: 'FFFEF3C7', fg: 'FFB45309' },
            'ثبت شده': { bg: 'FFDBEAFE', fg: 'FF1D4ED8' },
            'بسته شده': { bg: 'FFF1F5F9', fg: 'FF475569' }
        };

        tickets.forEach((t, idx) => {
            const row = sheet.addRow([
                sanitizeExcelCell(t.id || ''),
                sanitizeExcelCell(english ? englishDate(t.createdAt, t.date) : t.date || ''),
                sanitizeExcelCell(t.senderName || t.senderUsername || ''),
                sanitizeExcelCell(t.unit || ''),
                sanitizeExcelCell(label(t.category || 'سایر')),
                sanitizeExcelCell(label(t.priority || 'عادی')),
                sanitizeExcelCell(label(t.status || 'ثبت شده')),
                sanitizeExcelCell((t.assignedTo && t.assignedTo.fullName) ? t.assignedTo.fullName : english ? 'Unassigned' : 'تعیین نشده'),
                sanitizeExcelCell(t.subject || '')
            ]);

            const rowBg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
            row.height = 24;

            row.eachCell((cell, colNum) => {
                cell.font = { name: 'Tahoma', size: 10, color: { argb: 'FF0F172A' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
                cell.alignment = {
                    vertical: 'middle',
                    horizontal: colNum === 9 ? (english ? 'left' : 'right') : 'center',
                    wrapText: colNum === 9
                };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
                };
            });

            const pStyle = priorityStyleMap[t.priority];
            if (pStyle) {
                const pCell = row.getCell(6);
                pCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pStyle.bg } };
                pCell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: pStyle.fg } };
            }

            const sStyle = statusStyleMap[t.status];
            if (sStyle) {
                const sCell = row.getCell(7);
                sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sStyle.bg } };
                sCell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: sStyle.fg } };
            }
        });

        const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
        auditLog('TICKETS_EXPORTED', { ip: getClientIp(req), username: req.user.username, count: tickets.length });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="helpdesk-tickets.xlsx"');
        res.setHeader('Content-Length', buffer.length);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.send(buffer);
    } catch (err) {
        console.error('خطا در تولید فایل اکسل:', err);
        return res.status(500).json({ ok: false, message: 'خطا در تولید گزارش اکسل.' });
    } finally {
        activeExports = Math.max(0, activeExports - 1);
    }
});

app.post('/api/tickets', requireAuth, handleSingleUpload, async (req, res) => {
    const cleanUnit = normalizeTextInput(req.body && req.body.unit, LIMITS.unit);
    const cleanSubject = normalizeTextInput(req.body && req.body.subject, LIMITS.subject);
    const cleanDesc = normalizeTextInput(req.body && req.body.description, LIMITS.description);
    const priority = req.body && req.body.priority;
    const category = req.body && req.body.category;

    if (!cleanUnit || !cleanSubject || !cleanDesc) {
        if (req.file) {
            try { fs.unlinkSync(req.file.path); } catch (_) {}
        }
        return res.status(400).json({ ok: false, message: 'واحد، موضوع و توضیحات تیکت الزامی است.' });
    }

    // Idempotency deduplication (handles repeated clicks and network retries)
    const rawIdemKey = (req.get('idempotency-key') || '').trim();
    const idemScopedKey = (rawIdemKey && rawIdemKey.length <= 128 && /^[a-zA-Z0-9._:-]+$/.test(rawIdemKey))
        ? `${req.user.username}:${rawIdemKey}`
        : null;

    if (idemScopedKey) {
        pruneIdempotencyCache();
        const existing = idempotencyCache.get(idemScopedKey);
        if (existing && existing.expiresAt > Date.now()) {
            if (req.file) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            const ticket = existing.ticket || await existing.promise;
            return res.status(200).json({ ok: true, ticket, deduplicated: true });
        }
    }

    const cleanPriority = VALID_PRIORITIES.has(priority) ? priority : 'عادی';
    const cleanCategory = VALID_CATEGORIES.has(category) ? category : 'سایر';
    const now = new Date();
    const nowIso = now.toISOString();
    const nowTime = formatPersianTime(now);
    const nowDate = formatPersianDate(now);

    let attachment = null;
    let fileName = '';
    if (req.file) {
        const originalName = normalizeOriginalFilename(req.file.originalname);
        fileName = originalName;
        attachment = {
            originalName,
            storedName: req.file.filename,
            size: req.file.size,
            mimeType: req.file.mimetype
        };
    }

    const createPromise = mutateTickets(tickets => {
        const newTicket = {
            id: generateUniqueTicketId(tickets),
            senderUsername: req.user.username,
            senderName: req.user.fullName || req.user.username,
            unit: cleanUnit,
            category: cleanCategory,
            subject: cleanSubject,
            priority: cleanPriority,
            description: cleanDesc,
            fileName,
            attachment,
            assignedTo: null,
            status: 'ثبت شده',
            version: 1,
            date: nowDate,
            createdAt: nowIso,
            updatedAt: nowIso,
            messages: [{ sender: 'user', text: cleanDesc, time: nowTime, createdAt: nowIso }]
        };
        tickets.unshift(newTicket);
        const safe = sanitizeTicketForClient(newTicket, { includeInternal: true });
        safe._indexUpsert = newTicket;
        safe._indexIsNew = true;
        return safe;
    });

    if (idemScopedKey) {
        idempotencyCache.set(idemScopedKey, {
            promise: createPromise,
            ticket: null,
            expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
        });
    }

    try {
        const safeTicket = await createPromise;
        if (idemScopedKey) {
            idempotencyCache.set(idemScopedKey, {
                promise: null,
                ticket: safeTicket,
                expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
            });
        }

        auditLog('TICKET_CREATED', {
            ip: getClientIp(req),
            username: req.user.username,
            ticketId: safeTicket.id,
            priority: safeTicket.priority,
            category: safeTicket.category,
            hasAttachment: Boolean(attachment)
        });

        return res.status(201).json({ ok: true, ticket: safeTicket });
    } catch (err) {
        if (idemScopedKey) idempotencyCache.delete(idemScopedKey);
        if (req.file) {
            try { fs.unlinkSync(req.file.path); } catch (_) {}
        }
        if (err && err.statusCode === 503) {
            res.setHeader('Retry-After', '2');
            return res.status(503).json({ ok: false, message: 'سرور موقتاً شلوغ است. چند ثانیه دیگر دوباره تلاش کنید.' });
        }
        console.error('خطا در ذخیره تیکت جدید:', err);
        return res.status(500).json({ ok: false, message: 'خطا در ذخیره‌سازی تیکت.' });
    }
});

app.post('/api/tickets/:id/messages', requireAuth, validateTicketIdParam, async (req, res) => {
    const ticketId = req.params.id;
    const text = normalizeTextInput(req.body && req.body.text, LIMITS.message);
    const isInternal = Boolean(req.body && req.body.internal && req.user.isAdmin);
    if (!text) {
        return res.status(400).json({ ok: false, message: 'متن پیام نمی‌تواند خالی باشد.' });
    }

    try {
        const outcome = await mutateTickets(tickets => {
            const ticket = ticketIndex.get(ticketId) || tickets.find(t => t.id === ticketId);
            if (!ticket) return { status: 404, message: 'تیکت یافت نشد.', skipWrite: true };
            if (!canAccessTicket(req.user, ticket)) {
                return { status: 403, message: 'دسترسی به این تیکت مجاز نیست.', skipWrite: true };
            }
            if (!req.user.isAdmin && ticket.status === 'بسته شده') {
                return { status: 400, message: 'این تیکت بسته شده است و امکان ارسال پیام جدید وجود ندارد.', skipWrite: true };
            }

            const now = new Date();
            const nowIso = now.toISOString();
            const nowTime = formatPersianTime(now);
            if (!Array.isArray(ticket.messages)) ticket.messages = [];

            if (req.user.isAdmin) {
                ticket.messages.push({
                    sender: 'support',
                    agentName: req.user.fullName || 'کارشناس پشتیبانی',
                    internal: isInternal,
                    text,
                    time: nowTime,
                    createdAt: nowIso
                });
                if (!isInternal) {
                    ticket.status = 'پاسخ داده شد';
                }
            } else {
                ticket.messages.push({
                    sender: 'user',
                    text,
                    time: nowTime,
                    createdAt: nowIso
                });
                if (ticket.status === 'پاسخ داده شد') {
                    ticket.status = 'در حال بررسی';
                }
            }
            ticket.version = (typeof ticket.version === 'number' ? ticket.version : 1) + 1;
            ticket.updatedAt = nowIso;

            return {
                status: 200,
                ticket: sanitizeTicketForClient(ticket, { includeInternal: req.user.isAdmin }),
                _indexUpsert: ticket
            };
        });

        if (outcome.status !== 200) {
            if (outcome.status === 403) {
                auditLog('ACCESS_DENIED', { ip: getClientIp(req), username: req.user.username, ticketId, action: 'message' });
            }
            return res.status(outcome.status).json({ ok: false, message: outcome.message });
        }
        auditLog('TICKET_MESSAGE', { ip: getClientIp(req), username: req.user.username, ticketId, internal: isInternal });
        return res.json({ ok: true, ticket: outcome.ticket });
    } catch (err) {
        if (err && err.statusCode === 503) {
            res.setHeader('Retry-After', '2');
            return res.status(503).json({ ok: false, message: 'سرور موقتاً شلوغ است. لحظاتی بعد تلاش کنید.' });
        }
        console.error('خطا در ثبت پیام تیکت:', err);
        return res.status(500).json({ ok: false, message: 'خطا در ثبت پیام.' });
    }
});

app.patch('/api/tickets/:id/assign', requireAuth, requireAdmin, validateTicketIdParam, async (req, res) => {
    const ticketId = req.params.id;
    const assigneeName = normalizeTextInput(req.body && req.body.fullName, LIMITS.assignee);
    const assigneeUser = normalizeTextInput(req.body && req.body.username, LIMITS.assignee);
    const expectedVersion = extractExpectedVersion(req);

    try {
        const outcome = await mutateTickets(tickets => {
            const ticket = ticketIndex.get(ticketId) || tickets.find(t => t.id === ticketId);
            if (!ticket) return { status: 404, message: 'تیکت یافت نشد.', skipWrite: true };

            const currentVersion = typeof ticket.version === 'number' ? ticket.version : 1;
            if (expectedVersion !== null && currentVersion !== expectedVersion) {
                return {
                    status: 409,
                    message: 'این تیکت توسط کارشناس دیگری به‌روزرسانی شده است. لطفاً صفحه را تازه‌سازی کنید.',
                    ticket: sanitizeTicketForClient(ticket, { includeInternal: true }),
                    skipWrite: true
                };
            }

            ticket.assignedTo = assigneeName
                ? { username: assigneeUser || assigneeName, fullName: assigneeName }
                : null;
            ticket.version = currentVersion + 1;
            ticket.updatedAt = new Date().toISOString();
            return { status: 200, ticket: sanitizeTicketForClient(ticket, { includeInternal: true }), _indexUpsert: ticket };
        });

        if (outcome.status !== 200) {
            return res.status(outcome.status).json({
                ok: false,
                message: outcome.message,
                ...(outcome.ticket ? { currentTicket: outcome.ticket } : {})
            });
        }
        auditLog('TICKET_ASSIGNED', { ip: getClientIp(req), username: req.user.username, ticketId, assignedTo: assigneeName || 'unassigned' });
        return res.json({ ok: true, ticket: outcome.ticket });
    } catch (err) {
        if (err && err.statusCode === 503) {
            res.setHeader('Retry-After', '2');
            return res.status(503).json({ ok: false, message: 'سرور موقتاً شلوغ است. لحظاتی بعد تلاش کنید.' });
        }
        console.error('خطا در اختصاص تیکت:', err);
        return res.status(500).json({ ok: false, message: 'خطا در اختصاص تیکت.' });
    }
});

app.patch('/api/tickets/:id/status', requireAuth, validateTicketIdParam, async (req, res) => {
    const ticketId = req.params.id;
    const newStatus = req.body && req.body.status;
    const expectedVersion = extractExpectedVersion(req);
    if (!VALID_STATUSES.has(newStatus)) {
        return res.status(400).json({ ok: false, message: 'وضعیت انتخاب‌شده معتبر نیست.' });
    }

    try {
        const outcome = await mutateTickets(tickets => {
            const ticket = ticketIndex.get(ticketId) || tickets.find(t => t.id === ticketId);
            if (!ticket) return { status: 404, message: 'تیکت یافت نشد.', skipWrite: true };
            if (!canAccessTicket(req.user, ticket)) {
                return { status: 403, message: 'دسترسی به این تیکت مجاز نیست.', skipWrite: true };
            }
            if (!req.user.isAdmin && newStatus !== 'بسته شده') {
                return { status: 403, message: 'کاربر فقط مجاز به بستن تیکت خود است.', skipWrite: true };
            }

            const currentVersion = typeof ticket.version === 'number' ? ticket.version : 1;
            if (expectedVersion !== null && currentVersion !== expectedVersion) {
                return {
                    status: 409,
                    message: 'وضعیت این تیکت هم‌زمان تغییر کرده است. لطفاً دوباره بررسی کنید.',
                    ticket: sanitizeTicketForClient(ticket, { includeInternal: req.user.isAdmin }),
                    skipWrite: true
                };
            }

            ticket.status = newStatus;
            ticket.version = currentVersion + 1;
            ticket.updatedAt = new Date().toISOString();
            return { status: 200, ticket: sanitizeTicketForClient(ticket, { includeInternal: req.user.isAdmin }), _indexUpsert: ticket };
        });

        if (outcome.status !== 200) {
            if (outcome.status === 403) {
                auditLog('ACCESS_DENIED', { ip: getClientIp(req), username: req.user.username, ticketId, action: 'status' });
            }
            return res.status(outcome.status).json({
                ok: false,
                message: outcome.message,
                ...(outcome.ticket ? { currentTicket: outcome.ticket } : {})
            });
        }
        auditLog('TICKET_STATUS_CHANGED', { ip: getClientIp(req), username: req.user.username, ticketId, status: newStatus });
        return res.json({ ok: true, ticket: outcome.ticket });
    } catch (err) {
        if (err && err.statusCode === 503) {
            res.setHeader('Retry-After', '2');
            return res.status(503).json({ ok: false, message: 'سرور موقتاً شلوغ است. لحظاتی بعد تلاش کنید.' });
        }
        console.error('خطا در تغییر وضعیت تیکت:', err);
        return res.status(500).json({ ok: false, message: 'خطا در تغییر وضعیت تیکت.' });
    }
});

app.delete('/api/tickets/:id', requireAuth, validateTicketIdParam, async (req, res) => {
    const ticketId = req.params.id;

    try {
        const outcome = await mutateTickets(tickets => {
            const idx = tickets.findIndex(t => t.id === ticketId);
            if (idx === -1) return { status: 404, message: 'تیکت یافت نشد.', skipWrite: true };
            if (!canAccessTicket(req.user, tickets[idx])) {
                return { status: 403, message: 'شما مجاز به حذف این تیکت نیستید.', skipWrite: true };
            }

            const [removed] = tickets.splice(idx, 1);
            deleteAttachmentFile(removed);
            return { status: 200, _indexRemove: removed };
        });

        if (outcome.status !== 200) {
            if (outcome.status === 403) {
                auditLog('ACCESS_DENIED', { ip: getClientIp(req), username: req.user.username, ticketId, action: 'delete' });
            }
            return res.status(outcome.status).json({ ok: false, message: outcome.message });
        }
        auditLog('TICKET_DELETED', { ip: getClientIp(req), username: req.user.username, ticketId });
        return res.json({ ok: true });
    } catch (err) {
        if (err && err.statusCode === 503) {
            res.setHeader('Retry-After', '2');
            return res.status(503).json({ ok: false, message: 'سرور موقتاً شلوغ است. لحظاتی بعد تلاش کنید.' });
        }
        console.error('خطا در حذف تیکت:', err);
        return res.status(500).json({ ok: false, message: 'خطا در حذف تیکت.' });
    }
});

app.get('/api/tickets/:id/attachment', requireAuth, validateTicketIdParam, (req, res) => {
    try {
        ensureTicketsLoaded();
    } catch (err) {
        console.error('خطا در خواندن tickets.json:', err.message);
        return res.status(500).json({ ok: false, message: 'خطا در خواندن اطلاعات تیکت‌ها.' });
    }

    const ticket = ticketIndex.get(req.params.id);
    if (!ticket) {
        return res.status(404).json({ ok: false, message: 'تیکت یافت نشد.' });
    }
    if (!canAccessTicket(req.user, ticket)) {
        auditLog('ACCESS_DENIED', { ip: getClientIp(req), username: req.user.username, ticketId: req.params.id, action: 'attachment' });
        return res.status(403).json({ ok: false, message: 'دسترسی به این فایل مجاز نیست.' });
    }
    if (!ticket.attachment || !ticket.attachment.storedName) {
        return res.status(404).json({ ok: false, message: 'فایل پیوستی برای این تیکت ثبت نشده است.' });
    }

    const baseUploads = path.resolve(UPLOADS_DIR);
    const filePath = path.resolve(baseUploads, path.basename(ticket.attachment.storedName));
    if (!filePath.startsWith(baseUploads + path.sep) || !fs.existsSync(filePath)) {
        return res.status(404).json({ ok: false, message: 'فایل پیوست روی سرور یافت نشد.' });
    }

    const downloadName = normalizeOriginalFilename(ticket.attachment.originalName || 'attachment') || 'attachment';
    auditLog('ATTACHMENT_DOWNLOADED', { ip: getClientIp(req), username: req.user.username, ticketId: ticket.id });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return res.download(filePath, downloadName);
});

// 404 برای مسیرهای ناموجود API
app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, message: 'مسیر درخواستی یافت نشد.' });
});

// مدیریت متمرکز خطاها (جلوگیری از افشای stack trace)
app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ ok: false, message: 'فرمت JSON درخواست نامعتبر است.' });
    }
    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ ok: false, message: 'حجم درخواست بیش از حد مجاز است.' });
    }
    console.error('Unhandled server error:', err && err.message ? err.message : err);
    return res.status(500).json({ ok: false, message: 'خطای داخلی سرور رخ داد.' });
});

let serverInstance = null;

function startServer() {
    if (AD_CONFIG.url.toLowerCase().startsWith('ldap://')) {
        console.warn('⚠️ SECURITY WARNING: AD_URL uses plaintext ldap:// (port 389). Migrate to ldaps:// in production.');
    }
    if (process.env.COOKIE_SECURE !== 'true') {
        console.warn('⚠️ SECURITY WARNING: Running without forced Secure cookies (HTTPS reverse proxy recommended for LAN production).');
    }

    serverInstance = app.listen(PORT, HOST, 2048, () => {
        console.log(`🚀 Activated : http://localhost:${PORT}/login.html`);
    });
    serverInstance.requestTimeout = 30000;
    serverInstance.headersTimeout = 35000;
    serverInstance.keepAliveTimeout = 65000;

    const shutdown = signal => {
        console.log(`\nReceived ${signal}, shutting down gracefully...`);
        eventLoopMonitor.disable();
        flushTicketsSync();
        persistRevokedSessions();
        flushAuditBufferSync();
        if (serverInstance) {
            serverInstance.close(() => {
                flushTicketsSync();
                flushAuditBufferSync();
                process.exit(0);
            });
            setTimeout(() => process.exit(1), 5000).unref();
        } else {
            process.exit(0);
        }
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('unhandledRejection', reason => {
        console.error('Unhandled Rejection:', reason);
    });
    process.on('uncaughtException', err => {
        console.error('Uncaught Exception:', err);
        shutdown('uncaughtException');
    });

    return serverInstance;
}

if (require.main === module) {
    startServer();
}

module.exports = {
    app,
    startServer,
    createSessionToken,
    verifySessionToken,
    revokeSessionToken,
    escapeLdapFilter,
    sanitizeExcelCell,
    normalizeUsernameInput,
    normalizeOriginalFilename,
    isAllowedUploadExtension,
    sanitizeTicketForClient,
    readTicketsFromDisk
};
