const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..');
const LABEL = (process.argv.find(a => a.startsWith('--label=')) || '--label=baseline').split('=')[1];
const QUICK_MODE = process.argv.includes('--quick');
const MAX_SAFE_RSS_MB = 1536; // automatic stop safeguard

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `helpdesk-load-${LABEL}-`));
const UPLOADS_DIR = path.join(TEMP_DIR, 'uploads');
const LOGS_DIR = path.join(TEMP_DIR, 'logs');
const TICKETS_FILE = path.join(TEMP_DIR, 'tickets.json');
const SESSION_SECRET = 'isolated-load-test-secret-minimum-32-chars-ok';

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

// Seed 200 synthetic tickets (realistic corporate backlog)
function seedTickets(count = 200) {
    const categories = ['شبکه و اینترنت', 'سخت‌افزار و چاپگر', 'نرم‌افزار و ایمیل', 'حساب کاربری و دسترسی', 'دوربین و امنیت', 'سایر'];
    const priorities = ['عادی', 'مهم', 'فوری'];
    const statuses = ['ثبت شده', 'در حال بررسی', 'پاسخ داده شد', 'بسته شده'];
    const tickets = [];
    for (let i = 0; i < count; i++) {
        const id = `IT-${10000 + i}`;
        tickets.push({
            id,
            senderUsername: `user${i % 50}`,
            senderName: `Synthetic User ${i % 50}`,
            unit: `Dept-${i % 8}`,
            category: categories[i % categories.length],
            subject: `Synthetic load test ticket #${i} - printer/network issue`,
            priority: priorities[i % priorities.length],
            description: `Detailed synthetic description for ticket ${i}. `.repeat(4),
            fileName: '',
            attachment: null,
            assignedTo: null,
            status: statuses[i % statuses.length],
            version: 1,
            date: '۱۴۰۵/۹/۲۸',
            createdAt: new Date(Date.now() - i * 60000).toISOString(),
            updatedAt: new Date(Date.now() - i * 30000).toISOString(),
            messages: [
                { sender: 'user', text: `Initial synthetic message ${i}`, time: '۱۰:۰۰' }
            ]
        });
    }
    fs.writeFileSync(TICKETS_FILE, JSON.stringify(tickets, null, 2), 'utf8');
    return tickets[0].id;
}

function makeSessionCookie(user) {
    const payload = {
        jti: crypto.randomBytes(16).toString('hex'),
        user,
        iat: Date.now(),
        exp: Date.now() + 2 * 60 * 60 * 1000
    };
    const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
    return `helpdesk_session=${encodeURIComponent(`${b64}.${sig}`)}`;
}

function percentile(sorted, p) {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function summarize(latencies, totalReq, errors, statusCounts, durationMs) {
    const sorted = latencies.slice().sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    return {
        requests: totalReq,
        errors,
        errorRatePct: totalReq ? Number(((errors / totalReq) * 100).toFixed(2)) : 0,
        rps: Number((totalReq / (durationMs / 1000)).toFixed(1)),
        durationMs: Math.round(durationMs),
        avgMs: sorted.length ? Number((sum / sorted.length).toFixed(2)) : 0,
        p95Ms: Number(percentile(sorted, 95).toFixed(2)),
        p99Ms: Number(percentile(sorted, 99).toFixed(2)),
        maxMs: sorted.length ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
        statusCounts
    };
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 600, maxFreeSockets: 100 });

function requestRaw(port, { method = 'GET', path: reqPath, headers = {}, body = null, timeoutMs = 10000 }) {
    return new Promise(resolve => {
        const start = performance.now();
        let done = false;
        const finish = (status, rawBody, err = null) => {
            if (done) return;
            done = true;
            resolve({ status, latency: performance.now() - start, body: rawBody, err });
        };

        const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent, timeout: timeoutMs }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => finish(res.statusCode, Buffer.concat(chunks)));
        });
        req.on('timeout', () => {
            req.destroy();
            finish(0, Buffer.alloc(0), 'TIMEOUT');
        });
        req.on('error', err => finish(0, Buffer.alloc(0), err.code || 'ERROR'));
        if (body) req.write(body);
        req.end();
    });
}

function buildMultipart(fields, file) {
    const boundary = `----HelpdeskLoad${crypto.randomBytes(6).toString('hex')}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
    }
    if (file) {
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
            'utf8'
        ));
        parts.push(file.data);
        parts.push(Buffer.from('\r\n', 'utf8'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
    return {
        body: Buffer.concat(parts),
        contentType: `multipart/form-data; boundary=${boundary}`
    };
}

function getProcessMetrics(pid) {
    try {
        const out = require('node:child_process').execSync(
            `powershell -NoProfile -Command "$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){ Write-Output ($p.WorkingSet64.ToString() + ',' + $p.CPU.ToString()) }"`,
            { encoding: 'utf8', timeout: 4000 }
        ).trim();
        if (!out) return null;
        const [ws, cpu] = out.split(',').map(Number);
        return { rssMB: Number((ws / 1048576).toFixed(1)), cpuSec: Number((cpu || 0).toFixed(2)) };
    } catch (_) {
        return null;
    }
}

async function waitForServer(port) {
    for (let i = 0; i < 40; i++) {
        const r = await requestRaw(port, { path: '/login.html', timeoutMs: 1000 });
        if (r.status === 200) return;
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error('Isolated server failed to start');
}

function startIsolatedServer(port, extraEnv = {}) {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: '127.0.0.1',
            DATA_DIR: TEMP_DIR,
            UPLOADS_DIR,
            LOGS_DIR,
            SESSION_SECRET,
            AD_DOMAIN: 'example.test',
            AD_NETBIOS: 'EXAMPLE',
            AD_BASE_DN: 'dc=example,dc=test',
            AD_URL: 'ldap://127.0.0.1:1', // isolated test only
            COOKIE_SECURE: 'false',
            ...extraEnv
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stderr.on('data', () => {});
    child.stdout.on('data', () => {});
    return child;
}

async function runLoadStage({ port, vus, durationMs, scenarioFn, label }) {
    const latencies = [];
    const statusCounts = {};
    let errors = 0;
    let totalReq = 0;
    const endAt = Date.now() + durationMs;
    const t0 = performance.now();

    let aborted = false;
    const workers = Array.from({ length: vus }, async (_, vuIdx) => {
        let iter = 0;
        while (Date.now() < endAt && !aborted) {
            const res = await scenarioFn(vuIdx, iter++);
            totalReq++;
            latencies.push(res.latency);
            const code = res.status || res.err || 'ERR';
            statusCounts[code] = (statusCounts[code] || 0) + 1;
            if (res.err || (res.expected ? !res.expected.includes(res.status) : res.status >= 500 || res.status === 0)) {
                errors++;
            }
        }
    });

    await Promise.all(workers);
    const stats = summarize(latencies, totalReq, errors, statusCounts, performance.now() - t0);
    return { label, vus, ...stats };
}

async function main() {
    const port = 3400 + Math.floor(Math.random() * 400);
    const targetTicketId = seedTickets(200);
    const child = startIsolatedServer(port, {
        // High limits during capacity benchmarking (rate-limiter tested separately!)
        API_RATE_LIMIT_MAX: '500000',
        LOGIN_IP_RATE_LIMIT_MAX: '500000',
        LOGIN_USER_RATE_LIMIT_MAX: '500000',
        NETWORK_RATE_LIMIT_MAX: '500000'
    });

    const userCookies = Array.from({ length: 50 }, (_, i) =>
        makeSessionCookie({ username: `user${i}`, fullName: `Synthetic User ${i}`, department: `Dept-${i % 8}`, isAdmin: false })
    );
    const adminCookies = Array.from({ length: 5 }, (_, i) =>
        makeSessionCookie({ username: `admin${i}`, fullName: `IT Admin ${i}`, department: 'IT', isAdmin: true })
    );

    const results = { label: LABEL, timestamp: new Date().toISOString(), stages: [], scenarios: {}, processMetrics: {} };

    try {
        await waitForServer(port);
        results.processMetrics.before = getProcessMetrics(child.pid);

        // 1. Mixed Realistic Load Ramp: 10, 25, 50, 100, 250, 500 VUs
        const vuLevels = [10, 25, 50, 100, 250, 500];
        const stageMs = QUICK_MODE ? 1800 : 2500;

        for (const vus of vuLevels) {
            const stage = await runLoadStage({
                port,
                vus,
                durationMs: stageMs,
                label: `mixed-${vus}vu`,
                scenarioFn: async (vuIdx, iter) => {
                    const roll = (vuIdx + iter) % 20;
                    const uCookie = userCookies[vuIdx % userCookies.length];
                    const aCookie = adminCookies[vuIdx % adminCookies.length];

                    if (roll < 12) {
                        // 60% dashboard reads (user portal + admin queue)
                        const isAdminRead = roll < 4;
                        return requestRaw(port, {
                            path: isAdminRead ? '/api/tickets?scope=all' : '/api/tickets',
                            headers: { Cookie: isAdminRead ? aCookie : uCookie },
                            timeoutMs: 8000
                        });
                    } else if (roll < 16) {
                        // 20% ticket submissions (JSON)
                        const body = JSON.stringify({
                            unit: `Dept-${vuIdx % 8}`,
                            category: 'شبکه و اینترنت',
                            priority: roll === 15 ? 'فوری' : 'عادی',
                            subject: `Load ticket vu${vuIdx}-${iter}`,
                            description: 'Synthetic concurrent ticket payload'
                        });
                        return requestRaw(port, {
                            method: 'POST',
                            path: '/api/tickets',
                            headers: { Cookie: uCookie, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
                            body,
                            timeoutMs: 10000
                        });
                    } else if (roll < 18) {
                        // 10% admin updating same ticket (contention test)
                        const body = JSON.stringify({ status: iter % 2 === 0 ? 'در حال بررسی' : 'پاسخ داده شد' });
                        return requestRaw(port, {
                            method: 'PATCH',
                            path: `/api/tickets/${targetTicketId}/status`,
                            headers: { Cookie: aCookie, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
                            body,
                            timeoutMs: 10000
                        });
                    } else {
                        // 10% network-status check (shared cached check)
                        return requestRaw(port, { path: '/api/network-status', timeoutMs: 5000 });
                    }
                }
            });

            const pm = getProcessMetrics(child.pid);
            stage.rssMB = pm ? pm.rssMB : null;
            stage.cpuSec = pm ? pm.cpuSec : null;
            results.stages.push(stage);
            console.log(`[${LABEL}] ${stage.label}: rps=${stage.rps} avg=${stage.avgMs}ms p95=${stage.p95Ms}ms p99=${stage.p99Ms}ms err=${stage.errorRatePct}% rss=${stage.rssMB}MB statuses=${JSON.stringify(stage.statusCounts)}`);

            if (pm && pm.rssMB > MAX_SAFE_RSS_MB) {
                console.warn(`AUTO-STOP: RSS ${pm.rssMB}MB exceeded ${MAX_SAFE_RSS_MB}MB`);
                break;
            }
        }

        // 2. Concurrent File Uploads (25 parallel 128KB uploads)
        const uploadPayload = buildMultipart(
            { unit: 'IT', category: 'شبکه و اینترنت', priority: 'مهم', subject: 'Upload stress', description: 'Attachment concurrency test' },
            { name: 'diag.txt', type: 'text/plain', data: Buffer.alloc(131072, 'A') }
        );
        const upT0 = performance.now();
        const upLatencies = [];
        const upStatuses = {};
        let upErr = 0;
        await Promise.all(Array.from({ length: 25 }, async (_, i) => {
            const r = await requestRaw(port, {
                method: 'POST',
                path: '/api/tickets',
                headers: {
                    Cookie: userCookies[i % userCookies.length],
                    'Content-Type': uploadPayload.contentType,
                    'Content-Length': uploadPayload.body.length
                },
                body: uploadPayload.body,
                timeoutMs: 15000
            });
            upLatencies.push(r.latency);
            upStatuses[r.status || r.err] = (upStatuses[r.status || r.err] || 0) + 1;
            if (r.status !== 201) upErr++;
        }));
        results.scenarios.concurrentUploads = summarize(upLatencies, 25, upErr, upStatuses, performance.now() - upT0);

        // 3. Duplicate Submission / Idempotency Test (5 identical requests with same Idempotency-Key)
        const idemKey = `idem-${crypto.randomBytes(8).toString('hex')}`;
        const dupBody = JSON.stringify({
            unit: 'Finance',
            category: 'نرم‌افزار و ایمیل',
            priority: 'مهم',
            subject: 'Duplicate click test',
            description: 'Testing repeated clicks / network retries'
        });
        const dupIds = [];
        await Promise.all(Array.from({ length: 5 }, async () => {
            const r = await requestRaw(port, {
                method: 'POST',
                path: '/api/tickets',
                headers: {
                    Cookie: userCookies[0],
                    'Content-Type': 'application/json',
                    'Idempotency-Key': idemKey,
                    'Content-Length': Buffer.byteLength(dupBody)
                },
                body: dupBody,
                timeoutMs: 10000
            });
            if (r.status === 200 || r.status === 201) {
                try {
                    const j = JSON.parse(r.body.toString('utf8'));
                    if (j.ticket && j.ticket.id) dupIds.push(j.ticket.id);
                } catch (_) {}
            }
        }));
        const uniqueDupIds = new Set(dupIds).size;
        results.scenarios.idempotency = { totalCreatedOrReturned: dupIds.length, uniqueTicketIds: uniqueDupIds, deduplicated: uniqueDupIds === 1 };

        // 4. Simultaneous Admin Updates & Assignment on Same Ticket (30 parallel writes)
        const assignLat = [];
        const assignStatuses = {};
        let assignErr = 0;
        const aT0 = performance.now();
        await Promise.all(Array.from({ length: 30 }, async (_, i) => {
            const body = JSON.stringify({ username: `admin${i % 5}`, fullName: `IT Admin ${i % 5}` });
            const r = await requestRaw(port, {
                method: 'PATCH',
                path: `/api/tickets/${targetTicketId}/assign`,
                headers: { Cookie: adminCookies[i % 5], 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
                body,
                timeoutMs: 10000
            });
            assignLat.push(r.latency);
            assignStatuses[r.status || r.err] = (assignStatuses[r.status || r.err] || 0) + 1;
            if (r.status !== 200) assignErr++;
        }));
        results.scenarios.concurrentAssign = summarize(assignLat, 30, assignErr, assignStatuses, performance.now() - aT0);

        // 5. Spike Burst (150 instant parallel dashboard requests)
        const spT0 = performance.now();
        const spLat = [];
        const spStatuses = {};
        let spErr = 0;
        await Promise.all(Array.from({ length: 150 }, async (_, i) => {
            const r = await requestRaw(port, {
                path: '/api/tickets?scope=all',
                headers: { Cookie: adminCookies[i % 5] },
                timeoutMs: 10000
            });
            spLat.push(r.latency);
            spStatuses[r.status || r.err] = (spStatuses[r.status || r.err] || 0) + 1;
            if (r.status !== 200) spErr++;
        }));
        results.scenarios.spikeBurst150 = summarize(spLat, 150, spErr, spStatuses, performance.now() - spT0);

        // 6. Simultaneous Login Flood (40 parallel auth attempts against unreachable DC)
        const lgT0 = performance.now();
        const lgLat = [];
        const lgStatuses = {};
        let lgErr = 0;
        await Promise.all(Array.from({ length: 40 }, async (_, i) => {
            const body = JSON.stringify({ username: `loaduser${i}`, password: 'wrongpassword' });
            const r = await requestRaw(port, {
                method: 'POST',
                path: '/api/login',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
                body,
                timeoutMs: 8000
            });
            lgLat.push(r.latency);
            lgStatuses[r.status || r.err] = (lgStatuses[r.status || r.err] || 0) + 1;
            if (r.status === 0 || r.err) lgErr++;
        }));
        results.scenarios.simultaneousLogin40 = summarize(lgLat, 40, lgErr, lgStatuses, performance.now() - lgT0);

        // 7. Recovery Check (how fast server responds after overload)
        const recStart = performance.now();
        const recRes = await requestRaw(port, { path: '/api/tickets', headers: { Cookie: userCookies[0] }, timeoutMs: 5000 });
        results.scenarios.recovery = { status: recRes.status, latencyMs: Number((performance.now() - recStart).toFixed(2)) };

        // 8. Integrity Check on tickets.json after heavy concurrent writes
        const diskTickets = JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8'));
        const idSet = new Set(diskTickets.map(t => t.id));
        results.scenarios.dataIntegrity = {
            totalTicketsOnDisk: diskTickets.length,
            uniqueIdsOnDisk: idSet.size,
            corrupted: false,
            duplicateIdsDetected: diskTickets.length - idSet.size
        };

        // 9. Sustained Endurance Check (5s at 50 VUs)
        results.scenarios.endurance50vu = await runLoadStage({
            port,
            vus: 50,
            durationMs: QUICK_MODE ? 3000 : 6000,
            label: 'endurance-50vu',
            scenarioFn: async (vuIdx, iter) => {
                if (iter % 10 === 0) {
                    const body = JSON.stringify({ text: `Endurance ping ${vuIdx}-${iter}` });
                    return requestRaw(port, {
                        method: 'POST',
                        path: `/api/tickets/${targetTicketId}/messages`,
                        headers: { Cookie: adminCookies[vuIdx % 5], 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
                        body,
                        timeoutMs: 8000
                    });
                }
                return requestRaw(port, { path: '/api/tickets', headers: { Cookie: userCookies[vuIdx % userCookies.length] }, timeoutMs: 8000 });
            }
        });

        results.processMetrics.after = getProcessMetrics(child.pid);

        // Check /api/health if available
        const hRes = await requestRaw(port, { path: '/api/health', timeoutMs: 2000 });
        results.scenarios.healthEndpoint = { status: hRes.status, body: hRes.status === 200 ? JSON.parse(hRes.body.toString('utf8')) : null };

        // Check XLSX export under load (3 parallel exports)
        const exT0 = performance.now();
        const exRes = await Promise.all([1, 2, 3].map(() =>
            requestRaw(port, { path: '/api/tickets/export', headers: { Cookie: adminCookies[0] }, timeoutMs: 15000 })
        ));
        results.scenarios.concurrentExports = {
            statuses: exRes.map(r => r.status),
            maxMs: Number(Math.max(...exRes.map(r => r.latency)).toFixed(2)),
            totalMs: Number((performance.now() - exT0).toFixed(2))
        };

        const outFile = path.join(ROOT, 'tests', `load-results-${LABEL}.json`);
        fs.writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
        console.log(`\nSaved results -> ${outFile}`);
        console.log(JSON.stringify(results.scenarios, null, 2));
        console.log('Process metrics:', JSON.stringify(results.processMetrics));
    } finally {
        child.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 300));
        try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
    }
}

main().catch(err => {
    console.error('Load test failed:', err);
    process.exit(1);
});
