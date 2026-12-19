const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

test('public defaults deny unconfigured AD login and disable outbound probes', () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'public-config-'));
    const env = { ...process.env, DATA_DIR: data, UPLOADS_DIR: path.join(data, 'uploads'), LOGS_DIR: path.join(data, 'logs') };
    for (const key of Object.keys(env)) if (key.startsWith('AD_') || key === 'ENABLE_INTERNET_PROBE' || key === 'SESSION_SECRET') delete env[key];
    try {
        const child = spawnSync(process.execPath, ['-e', `
            const assert = require('node:assert/strict');
            const http = require('node:http');
            const { app } = require('./server.js');
            const server = http.createServer(app);
            server.listen(0, '127.0.0.1', async () => {
                try {
                    const base = 'http://127.0.0.1:' + server.address().port;
                    const login = await fetch(base + '/api/login', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ username: 'testuser', password: 'synthetic-only' })
                    });
                    assert.equal(login.status, 503);
                    const network = await fetch(base + '/api/network-status');
                    assert.equal((await network.json()).internet, null);
                } catch (e) { console.error(e); process.exitCode = 1; }
                finally { server.close(); }
            });
        `], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 10000 });
        assert.equal(child.status, 0, child.stderr || String(child.error || 'child failed'));
    } finally { fs.rmSync(data, { recursive: true, force: true }); }
});
