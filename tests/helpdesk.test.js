const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helpdesk-test-'));

process.env.DATA_DIR = TEMP_DATA_DIR;
process.env.UPLOADS_DIR = path.join(TEMP_DATA_DIR, 'uploads');
process.env.LOGS_DIR = path.join(TEMP_DATA_DIR, 'logs');
process.env.SESSION_SECRET = 'test-secret-key-at-least-32-characters-long-12345';
process.env.AD_DOMAIN = 'example.test';
process.env.AD_NETBIOS = 'EXAMPLE';
process.env.AD_BASE_DN = 'dc=example,dc=test';
process.env.AD_URL = 'ldap://127.0.0.1:1'; // ensure unreachable during isolated tests
process.env.PORT = '0';

const srv = require('../server.js');
const {
    app,
    createSessionToken,
    verifySessionToken,
    revokeSessionToken,
    escapeLdapFilter,
    sanitizeExcelCell,
    normalizeUsernameInput,
    normalizeOriginalFilename,
    isAllowedUploadExtension,
    sanitizeTicketForClient
} = srv;

let server;
let baseUrl;

function cookieHeader(user) {
    const token = createSessionToken(user);
    return `helpdesk_session=${encodeURIComponent(token)}`;
}

before(async () => {
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
});

describe('Unit: Security & Validation Helpers', () => {
    it('escapes LDAP filter special characters (RFC 4515)', () => {
        assert.equal(escapeLdapFilter('alice*)(uid=*))(\0\\'), 'alice\\2a\\29\\28uid=\\2a\\29\\29\\28\\00\\5c');
    });

    it('neutralizes Excel formula injection prefixes', () => {
        assert.equal(sanitizeExcelCell('=CMD|"/C calc"!A0'), '\'=CMD|"/C calc"!A0');
        assert.equal(sanitizeExcelCell('+1+1'), '\'+1+1');
        assert.equal(sanitizeExcelCell('-2+3'), '\'-2+3');
        assert.equal(sanitizeExcelCell('@SUM(A1)'), '\'@SUM(A1)');
        assert.equal(sanitizeExcelCell('normal text'), 'normal text');
    });

    it('validates and normalizes AD usernames strictly', () => {
        assert.equal(normalizeUsernameInput('testadmin1'), 'testadmin1');
        assert.equal(normalizeUsernameInput('testadmin1@example.test'), 'testadmin1');
        assert.equal(normalizeUsernameInput('EXAMPLE\\testadmin2'), 'testadmin2');
        assert.equal(normalizeUsernameInput('a\\b\\c'), null);
        assert.equal(normalizeUsernameInput('a@b@c'), null);
        assert.equal(normalizeUsernameInput('bad user!'), null);
        assert.equal(normalizeUsernameInput('admin\0'), null);
        assert.equal(normalizeUsernameInput('a'.repeat(200)), null);
    });

    it('enforces upload extension allowlist and filename sanitization', () => {
        assert.equal(isAllowedUploadExtension('screenshot.png'), true);
        assert.equal(isAllowedUploadExtension('report.PDF'), true);
        assert.equal(isAllowedUploadExtension('evil.html'), false);
        assert.equal(isAllowedUploadExtension('xss.svg'), false);
        assert.equal(isAllowedUploadExtension('malware.exe'), false);
        assert.equal(isAllowedUploadExtension('shell.ps1'), false);
        assert.equal(isAllowedUploadExtension('noext'), false);
        assert.equal(normalizeOriginalFilename('../../etc/passwd'), 'passwd');
        assert.equal(normalizeOriginalFilename('bad\r\nname.txt'), 'bad__name.txt');
    });

    it('creates, verifies, rejects tampered, and revokes session tokens', () => {
        const token = createSessionToken({ username: 'ali', fullName: 'Ali', department: 'HR', isAdmin: false });
        const user = verifySessionToken(token);
        assert.equal(user.username, 'ali');
        assert.equal(user.isAdmin, false);

        // Tampered signature rejected
        assert.equal(verifySessionToken(token + 'x'), null);
        // Revoked token rejected
        assert.equal(revokeSessionToken(token), true);
        assert.equal(verifySessionToken(token), null);
    });

    it('strips storedName and internal notes from client ticket payloads', () => {
        const raw = {
            id: 'IT-1234',
            attachment: { originalName: 'a.png', storedName: 'secret-disk-name.png', size: 12, mimeType: 'image/png' },
            messages: [
                { sender: 'user', text: 'hi' },
                { sender: 'support', internal: true, text: 'secret note' }
            ]
        };
        const userView = sanitizeTicketForClient(raw, { includeInternal: false });
        assert.equal(userView.hasAttachment, true);
        assert.equal(userView.attachment.storedName, undefined);
        assert.equal(userView.messages.length, 1);

        const adminView = sanitizeTicketForClient(raw, { includeInternal: true });
        assert.equal(adminView.attachment.storedName, undefined);
        assert.equal(adminView.messages.length, 2);
    });
});

describe('Static & Frontend Integrity', () => {
    it('all HTML and JS files parse cleanly with balanced script tags and offline assets', () => {
        for (const rel of ['server.js', 'public/auth.js', 'public/sw.js', 'public/js/pwa.js', 'public/js/ambient-fx.js', 'public/js/faq-data.js']) {
            const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            new vm.Script(src, { filename: rel });
        }
        for (const file of ['login.html', 'index.html', 'admin.html', 'faq.html']) {
            const html = fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
            const opens = (html.match(/<script\b/gi) || []).length;
            const closes = (html.match(/<\/script>/gi) || []).length;
            assert.equal(opens, closes, `${file}: mismatched script tags`);
            assert.ok(!html.includes('cdn.tailwindcss.com'), `${file}: unexpected Tailwind CDN`);
            assert.ok(!html.includes('cdn.jsdelivr.net'), `${file}: unexpected jsDelivr CDN`);
            for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/gi)) {
                new vm.Script(m[1], { filename: `public/${file}` });
            }
        }
    });
});

describe('English locale integrity', () => {
    it('regenerates English assets deterministically and keeps enum values', () => {
        require('node:child_process').execFileSync(process.execPath, ['scripts/build-english.js', '--check'], { cwd: ROOT });
        const form = fs.readFileSync(path.join(ROOT, 'locales/en/index.html'), 'utf8');
        assert.ok(form.includes('<html lang="en" dir="ltr">'));
        assert.ok(form.includes('<option value="فوری">Urgent</option>'));
        assert.ok(form.includes('<option value="بسته شده">Closed</option>'));
        assert.ok(form.includes("status: 'بسته شده'"));
        const enFaq = {window:{}};
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/en/faq-data.js'), 'utf8'), enFaq);
        const faFaq = {window:{}};
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/js/faq-data.js'), 'utf8'), faFaq);
        assert.equal(enFaq.window.FAQ_DATA.length, faFaq.window.FAQ_DATA.length);
        for (let i=0; i<faFaq.window.FAQ_DATA.length; i++) {
            assert.equal(enFaq.window.FAQ_DATA[i].category, faFaq.window.FAQ_DATA[i].category);
            assert.match(enFaq.window.FAQ_DATA[i].question, /[A-Za-z]/);
        }
        // Every currently defined Persian API message is covered by the map.
        const api = require('../locales/api.en.json');
        const serverCode = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
        for (const match of serverCode.matchAll(/message:\s*'([^']*[\u0600-\u06ff][^']*)'/g)) {
            assert.equal(typeof api[match[1]], 'string', match[1]);
        }
    });
});

describe('Integration: Security Headers, Auth, RBAC, CSRF, Uploads, Concurrency & XLSX', () => {
    const userCookie = cookieHeader({ username: 'ali', fullName: 'Ali Rezaei', department: 'Finance', isAdmin: false });
    const otherCookie = cookieHeader({ username: 'sara', fullName: 'Sara Ahmadi', department: 'HR', isAdmin: false });
    const admin1Cookie = cookieHeader({ username: 'testadmin1', fullName: 'Synthetic Admin One', department: 'IT', isAdmin: true });
    const admin2Cookie = cookieHeader({ username: 'testadmin2', fullName: 'Synthetic Admin Two', department: 'IT', isAdmin: true });

    it('sets hardened security headers and hides x-powered-by and sensitive files', async () => {
        const res = await fetch(`${baseUrl}/login.html`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('x-powered-by'), null);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-frame-options'), 'DENY');
        assert.equal(res.headers.get('referrer-policy'), 'same-origin');
        assert.ok(res.headers.get('content-security-policy').includes("default-src 'self'"));

        for (const p of ['/server.js', '/tickets.json', '/package.json', '/.session-secret', '/.revoked-sessions.json', '/logs/audit.log']) {
            const r = await fetch(`${baseUrl}${p}`);
            assert.equal(r.status, 404, `Sensitive path ${p} returned ${r.status}`);
        }
    });

    it('redirects unauthenticated pages and blocks unauthenticated APIs', async () => {
        for (const p of ['/admin.html', '/index.html', '/faq.html']) {
            const r = await fetch(`${baseUrl}${p}`, { redirect: 'manual' });
            assert.equal(r.status, 302);
            assert.equal(r.headers.get('location'), '/login.html');
        }
        for (const p of ['/api/me', '/api/tickets', '/api/tickets/export']) {
            const r = await fetch(`${baseUrl}${p}`);
            assert.equal(r.status, 401);
        }
    });

    it('guards English pages, shares sessions across languages and translates API errors', async () => {
        const login = await fetch(`${baseUrl}/en/login.html`);
        assert.equal(login.status, 200);
        assert.equal(login.headers.get('content-language'), 'en');
        assert.match(await login.text(), /Welcome to IT Helpdesk/);
        for (const p of ['/en', '/en/admin.html', '/en/index.html', '/en/faq.html']) {
            const response = await fetch(baseUrl + p, {redirect:'manual'});
            assert.equal(response.status, 302);
            assert.equal(response.headers.get('location'), '/en/login.html');
        }
        const blocked = await fetch(baseUrl + '/en/admin.html', {redirect:'manual', headers:{Cookie:userCookie}});
        assert.equal(blocked.status, 302);
        assert.equal(blocked.headers.get('location'), '/en/index.html');
        for (const p of ['/en/index.html','/en/faq.html','/index.html']) {
            const response = await fetch(baseUrl+p, {headers:{Cookie:userCookie}});
            assert.equal(response.status, 200);
        }
        const admin = await fetch(baseUrl+'/en/admin.html', {headers:{Cookie:admin1Cookie}});
        assert.equal(admin.status, 200);
        assert.equal(admin.headers.get('cache-control'), 'private, no-store');
        for (const p of ['/locales/en/admin.html','/locales/api.en.json']) {
            assert.equal((await fetch(baseUrl+p)).status, 404);
        }
        const noAuth = await fetch(baseUrl+'/api/tickets?lang=en');
        assert.equal(noAuth.status, 401);
        assert.equal((await noAuth.json()).message, 'Your session is invalid. Please sign in again.');
        const noAuthFa = await fetch(baseUrl+'/api/tickets');
        assert.match((await noAuthFa.json()).message, /نشست کاربری/);
        const unauthorisedExport = await fetch(baseUrl+'/api/tickets/export?lang=en',{headers:{Cookie:userCookie}});
        assert.equal(unauthorisedExport.status,403);
        const apiEn = await (await fetch(baseUrl+'/api/tickets?lang=en',{headers:{Cookie:userCookie}})).json();
        const apiFa = await (await fetch(baseUrl+'/api/tickets',{headers:{Cookie:userCookie}})).json();
        assert.deepEqual(apiEn, apiFa);
    });

    it('blocks cross-origin state-changing requests (CSRF defense)', async () => {
        const res = await fetch(`${baseUrl}/api/tickets`, {
            method: 'POST',
            headers: {
                Cookie: userCookie,
                Origin: 'https://evil.example.com',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ unit: 'IT', subject: 'x', description: 'y' })
        });
        assert.equal(res.status, 403);

        const secFetch = await fetch(`${baseUrl}/api/logout`, {
            method: 'POST',
            headers: { 'Sec-Fetch-Site': 'cross-site' }
        });
        assert.equal(secFetch.status, 403);
    });

    it('handles malformed JSON gracefully without leaking stack traces', async () => {
        const res = await fetch(`${baseUrl}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{broken-json'
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.ok, false);
    });

    it('does not leak internal AD URL on unreachable DC and rate-limits login', async () => {
        const r = await fetch(`${baseUrl}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'nobody', password: 'wrong' })
        });
        assert.equal(r.status, 503);
        const j = await r.json();
        assert.ok(!j.message.includes('127.0.0.1') && !j.message.includes('ldap://'), 'Leaked internal AD address');

        // Trigger per-user rate limit
        let limited = false;
        for (let i = 0; i < 12; i++) {
            const rr = await fetch(`${baseUrl}/api/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'ratetest', password: 'pw' })
            });
            if (rr.status === 429) {
                limited = true;
                break;
            }
        }
        assert.equal(limited, true, 'Expected 429 rate limit on login');
    });

    it('enforces upload extension allowlist, RBAC, IDOR, admin portal separation, internal note privacy, auto-status, and XLSX export', async () => {
        // Reject dangerous SVG/HTML upload
        const badForm = new FormData();
        badForm.append('unit', 'Finance');
        badForm.append('subject', 'Bad upload');
        badForm.append('description', 'test');
        badForm.append('attachment', new Blob(['<svg onload=alert(1)></svg>'], { type: 'image/svg+xml' }), 'xss.svg');
        const badRes = await fetch(`${baseUrl}/api/tickets`, { method: 'POST', headers: { Cookie: userCookie }, body: badForm });
        assert.equal(badRes.status, 400);

        // Valid upload with formula-injection subject for XLSX test
        const goodForm = new FormData();
        goodForm.append('unit', 'Finance');
        goodForm.append('category', 'دوربین و امنیت');
        goodForm.append('priority', 'فوری');
        goodForm.append('subject', '=CMD|"/C calc"!A0');
        goodForm.append('description', 'Camera offline');
        goodForm.append('attachment', new Blob(['safe-log'], { type: 'text/plain' }), 'diag.log');

        const cRes = await fetch(`${baseUrl}/api/tickets`, { method: 'POST', headers: { Cookie: userCookie }, body: goodForm });
        assert.equal(cRes.status, 201);
        const created = await cRes.json();
        const tid = created.ticket.id;
        assert.equal(created.ticket.hasAttachment, true);
        assert.equal(created.ticket.attachment.storedName, undefined);

        // Invalid ticket ID format returns 400
        assert.equal((await fetch(`${baseUrl}/api/tickets/../../etc/passwd/attachment`, { headers: { Cookie: admin1Cookie } })).status, 404);
        assert.equal((await fetch(`${baseUrl}/api/tickets/NOT-VALID/status`, {
            method: 'PATCH',
            headers: { Cookie: admin1Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'بسته شده' })
        })).status, 400);

        // IDOR checks for another user
        assert.equal((await fetch(`${baseUrl}/api/tickets/${tid}/attachment`, { headers: { Cookie: otherCookie } })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/tickets/${tid}`, { method: 'DELETE', headers: { Cookie: otherCookie } })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/tickets/${tid}/assign`, {
            method: 'PATCH',
            headers: { Cookie: userCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'ali', fullName: 'Ali' })
        })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/tickets/export`, { headers: { Cookie: userCookie } })).status, 403);

        // Admin portal separation: admin2 does NOT see Ali's ticket in personal scope, DOES see it in scope=all
        const admin2Own = await (await fetch(`${baseUrl}/api/tickets`, { headers: { Cookie: admin2Cookie } })).json();
        assert.equal(admin2Own.length, 0);
        const admin2All = await (await fetch(`${baseUrl}/api/tickets?scope=all`, { headers: { Cookie: admin2Cookie } })).json();
        assert.equal(admin2All.length, 1);

        // Assign to admin1, admin2 can still reply
        assert.equal((await fetch(`${baseUrl}/api/tickets/${tid}/assign`, {
            method: 'PATCH',
            headers: { Cookie: admin1Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'testadmin1', fullName: 'Synthetic Admin One' })
        })).status, 200);

        // Internal note hidden from regular user
        await fetch(`${baseUrl}/api/tickets/${tid}/messages`, {
            method: 'POST',
            headers: { Cookie: admin1Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'internal only', internal: true })
        });
        const aliTickets = await (await fetch(`${baseUrl}/api/tickets`, { headers: { Cookie: userCookie } })).json();
        assert.equal(aliTickets[0].messages.some(m => m.internal), false);

        // Non-internal reply sets 'پاسخ داده شد', user reply resets to 'در حال بررسی'
        const rep = await (await fetch(`${baseUrl}/api/tickets/${tid}/messages`, {
            method: 'POST',
            headers: { Cookie: admin2Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'checked' })
        })).json();
        assert.equal(rep.ticket.status, 'پاسخ داده شد');

        const uRep = await (await fetch(`${baseUrl}/api/tickets/${tid}/messages`, {
            method: 'POST',
            headers: { Cookie: userCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'still down' })
        })).json();
        assert.equal(uRep.ticket.status, 'در حال بررسی');

        // Attachment download security headers
        const dl = await fetch(`${baseUrl}/api/tickets/${tid}/attachment`, { headers: { Cookie: admin1Cookie } });
        assert.equal(dl.status, 200);
        assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
        assert.ok(dl.headers.get('content-security-policy').includes('sandbox'));
        assert.equal(await dl.text(), 'safe-log');

        // XLSX export produces valid workbook (PK header) even with unzipper override
        const xlsx = await fetch(`${baseUrl}/api/tickets/export`, { headers: { Cookie: admin1Cookie } });
        assert.equal(xlsx.status, 200);
        assert.equal(xlsx.headers.get('x-content-type-options'), 'nosniff');
        const buf = Buffer.from(await xlsx.arrayBuffer());
        assert.equal(buf.slice(0, 2).toString(), 'PK');

        // English export uses English headers and labels without changing storage.
        const enExport = await fetch(`${baseUrl}/api/tickets/export?lang=en`, {headers:{Cookie:admin1Cookie}});
        assert.equal(enExport.status, 200);
        const englishBook = new (require('exceljs').Workbook)();
        await englishBook.xlsx.load(Buffer.from(await enExport.arrayBuffer()));
        const enSheet = englishBook.getWorksheet('Ticket report');
        assert.ok(enSheet);
        assert.equal(enSheet.getCell('A3').value,'Ticket ID');
        assert.equal(enSheet.getCell('G3').value,'Status');
        assert.ok(['New','In progress','Answered','Closed'].includes(enSheet.getCell('G4').value));

        // Concurrent creations lose zero tickets
        const parallel = await Promise.all([1, 2, 3, 4, 5].map(n => {
            const fd = new FormData();
            fd.append('unit', 'HR');
            fd.append('subject', `Parallel ${n}`);
            fd.append('description', `Desc ${n}`);
            return fetch(`${baseUrl}/api/tickets`, { method: 'POST', headers: { Cookie: otherCookie }, body: fd }).then(r => r.status);
        }));
        assert.ok(parallel.every(s => s === 201));
        const allAfter = await (await fetch(`${baseUrl}/api/tickets?scope=all`, { headers: { Cookie: admin1Cookie } })).json();
        assert.equal(allAfter.length, 6);

        // Logout revokes token server-side
        const logoutToken = createSessionToken({ username: 'ali', fullName: 'Ali', department: 'Finance', isAdmin: false });
        const lCookie = `helpdesk_session=${encodeURIComponent(logoutToken)}`;
        assert.equal((await fetch(`${baseUrl}/api/me`, { headers: { Cookie: lCookie } })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/logout`, { method: 'POST', headers: { Cookie: lCookie } })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/me`, { headers: { Cookie: lCookie } })).status, 401);

        // Cleanup ticket & verify audit log exists
        assert.equal((await fetch(`${baseUrl}/api/tickets/${tid}`, { method: 'DELETE', headers: { Cookie: admin1Cookie } })).status, 200);
        assert.ok(fs.existsSync(path.join(TEMP_DATA_DIR, 'logs', 'audit.log')));
    });

    it('exposes /api/health without secrets and supports idempotency, optimistic concurrency (409), and export backpressure (503)', async () => {
        // 1. Health endpoint
        const hRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(hRes.status, 200);
        const health = await hRes.json();
        assert.equal(health.ok, true);
        for (const key of ['uptimeSec', 'rssMB', 'heapUsedMB', 'ticketCount', 'pendingWriteCount', 'flushActive', 'activeUploads', 'activeExports', 'eventLoopLagMs']) {
            assert.equal(typeof health[key], key === 'flushActive' ? 'boolean' : 'number', `Missing/invalid health.${key}`);
        }
        const healthRaw = JSON.stringify(health);
        assert.ok(!healthRaw.includes('SESSION_SECRET') && !healthRaw.includes('test-secret-key'), 'Health endpoint leaked secret');

        // 2. Idempotency-Key deduplication across 5 parallel POST /api/tickets
        const beforeList = await (await fetch(`${baseUrl}/api/tickets?scope=all`, { headers: { Cookie: admin1Cookie } })).json();
        const idemKey = `test-idem-${Date.now()}`;
        const idemResponses = await Promise.all(Array.from({ length: 5 }, () =>
            fetch(`${baseUrl}/api/tickets`, {
                method: 'POST',
                headers: {
                    Cookie: userCookie,
                    'Content-Type': 'application/json',
                    'Idempotency-Key': idemKey
                },
                body: JSON.stringify({ unit: 'Finance', category: 'شبکه و اینترنت', priority: 'مهم', subject: 'Idem Test', description: 'Retry test' })
            }).then(async r => ({ status: r.status, body: await r.json() }))
        ));
        assert.ok(idemResponses.every(r => r.status === 200 || r.status === 201));
        const createdIds = new Set(idemResponses.map(r => r.body.ticket.id));
        assert.equal(createdIds.size, 1, 'Expected exactly 1 unique ticket ID');
        assert.equal(idemResponses.filter(r => r.status === 201).length, 1);
        assert.equal(idemResponses.filter(r => r.body.deduplicated === true).length, 4);

        const afterIdemList = await (await fetch(`${baseUrl}/api/tickets?scope=all`, { headers: { Cookie: admin1Cookie } })).json();
        assert.equal(afterIdemList.length, beforeList.length + 1);

        const idemTid = [...createdIds][0];
        const v1 = idemResponses[0].body.ticket.version;
        assert.equal(v1, 1);

        // 3. Optimistic concurrency control (expectedVersion & If-Match)
        const assignOk = await fetch(`${baseUrl}/api/tickets/${idemTid}/assign`, {
            method: 'PATCH',
            headers: { Cookie: admin1Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'testadmin1', fullName: 'Synthetic Admin One', expectedVersion: v1 })
        });
        assert.equal(assignOk.status, 200);
        const assignedJson = await assignOk.json();
        assert.equal(assignedJson.ticket.version, 2);

        const assignConflict = await fetch(`${baseUrl}/api/tickets/${idemTid}/assign`, {
            method: 'PATCH',
            headers: { Cookie: admin2Cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'testadmin2', fullName: 'Synthetic Admin Two', expectedVersion: v1 })
        });
        assert.equal(assignConflict.status, 409);
        const acJson = await assignConflict.json();
        assert.equal(acJson.ok, false);
        assert.equal(acJson.currentTicket.version, 2);

        const statusConflict = await fetch(`${baseUrl}/api/tickets/${idemTid}/status`, {
            method: 'PATCH',
            headers: { Cookie: admin2Cookie, 'Content-Type': 'application/json', 'If-Match': '"1"' },
            body: JSON.stringify({ status: 'در حال بررسی' })
        });
        assert.equal(statusConflict.status, 409);
        const scJson = await statusConflict.json();
        assert.equal(scJson.currentTicket.version, 2);

        const statusOk = await fetch(`${baseUrl}/api/tickets/${idemTid}/status`, {
            method: 'PATCH',
            headers: { Cookie: admin2Cookie, 'Content-Type': 'application/json', 'If-Match': '2' },
            body: JSON.stringify({ status: 'در حال بررسی' })
        });
        assert.equal(statusOk.status, 200);
        assert.equal((await statusOk.json()).ticket.version, 3);

        // 4. Concurrent XLSX export backpressure (default MAX_CONCURRENT_EXPORTS=2)
        const exportResults = await Promise.all([1, 2, 3, 4].map(() =>
            fetch(`${baseUrl}/api/tickets/export`, { headers: { Cookie: admin1Cookie } })
        ));
        const exportStatuses = exportResults.map(r => r.status);
        assert.ok(exportStatuses.includes(200), `Expected 200 export responses, got ${exportStatuses}`);
        assert.ok(exportStatuses.includes(503), `Expected 503 backpressure on concurrent exports, got ${exportStatuses}`);
        for (const r of exportResults) {
            if (r.status === 503) assert.ok(r.headers.get('retry-after'));
            await r.arrayBuffer();
        }

        // Cleanup synthetic idempotency ticket
        assert.equal((await fetch(`${baseUrl}/api/tickets/${idemTid}`, { method: 'DELETE', headers: { Cookie: admin1Cookie } })).status, 200);
    });

    it('refuses to wipe tickets.json when corrupted on disk', async () => {
        const tFile = path.join(TEMP_DATA_DIR, 'tickets.json');
        const backup = fs.readFileSync(tFile, 'utf8');
        try {
            fs.writeFileSync(tFile, '{corrupted', 'utf8');
            const r = await fetch(`${baseUrl}/api/tickets`, { headers: { Cookie: userCookie } });
            assert.equal(r.status, 500);
            assert.equal(fs.readFileSync(tFile, 'utf8'), '{corrupted');
        } finally {
            fs.writeFileSync(tFile, backup, 'utf8');
        }
    });
});
