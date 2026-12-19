(function () {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }

    const canvas = document.createElement('canvas');
    canvas.id = 'ambient-fx-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.position = 'fixed';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '1';

    document.body.prepend(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // بافر آف‌اسکرین برای کش کردن هزارتوی ثابت فیبر نوری (جلوگیری از رسم مجدد در هر فریم)
    const mazeBuffer = document.createElement('canvas');
    const mazeCtx = mazeBuffer.getContext('2d');
    let cachedLightTheme = null;

    let width = 0;
    let height = 0;
    let lastFrameTime = 0;
    const FRAME_INTERVAL_MS = 26; // ~38fps: نرم برای چشم و بسیار سبک برای سیستم‌های اداری

    const pointer = {
        x: -9999,
        y: -9999,
        smoothX: -9999,
        smoothY: -9999,
        active: false,
        lastSpawnX: -9999,
        lastSpawnY: -9999
    };

    const IT_TOKENS = ['</>', '{ }', '>_', '01', '10', '::', 'IP', 'SSH'];
    const PULSE_COLORS = [
        { head: '#E0F2FE', glow: '56, 189, 248' },
        { head: '#DBEAFE', glow: '96, 165, 250' },
        { head: '#D1FAE5', glow: '52, 211, 153' },
        { head: '#E0E7FF', glow: '129, 140, 248' }
    ];

    // پیش‌ساخت اسپرایت هاله نور برای حذف createRadialGradient در هر فریم
    const glowSprites = PULSE_COLORS.map(c => {
        const s = document.createElement('canvas');
        s.width = 24;
        s.height = 24;
        const gCtx = s.getContext('2d');
        const grad = gCtx.createRadialGradient(12, 12, 0, 12, 12, 12);
        grad.addColorStop(0, `rgba(${c.glow}, 0.72)`);
        grad.addColorStop(1, `rgba(${c.glow}, 0)`);
        gCtx.fillStyle = grad;
        gCtx.fillRect(0, 0, 24, 24);
        return s;
    });

    const auraSprite = document.createElement('canvas');
    auraSprite.width = 240;
    auraSprite.height = 240;
    (() => {
        const aCtx = auraSprite.getContext('2d');
        const g = aCtx.createRadialGradient(120, 120, 0, 120, 120, 120);
        g.addColorStop(0, 'rgba(56, 189, 248, 0.18)');
        g.addColorStop(0.5, 'rgba(59, 130, 246, 0.06)');
        g.addColorStop(1, 'rgba(56, 189, 248, 0)');
        aCtx.fillStyle = g;
        aCtx.fillRect(0, 0, 240, 240);
    })();

    const cables = [];
    const pulses = [];
    const junctions = [];
    const particles = [];
    const trailDots = [];
    const MAX_TRAIL = 24;

    function isLightTheme() {
        return document.documentElement.getAttribute('data-theme') === 'light';
    }

    function renderMazeToBuffer() {
        if (!mazeCtx || width === 0 || height === 0) return;
        const light = isLightTheme();
        cachedLightTheme = light;

        mazeBuffer.width = width;
        mazeBuffer.height = height;
        mazeCtx.clearRect(0, 0, width, height);

        mazeCtx.lineCap = 'round';
        mazeCtx.lineJoin = 'round';
        mazeCtx.strokeStyle = light ? 'rgba(37, 99, 235, 0.13)' : 'rgba(56, 189, 248, 0.16)';
        mazeCtx.lineWidth = 1.2;

        for (let i = 0; i < cables.length; i++) {
            const pts = cables[i].points;
            mazeCtx.beginPath();
            mazeCtx.moveTo(pts[0].x, pts[0].y);
            for (let j = 1; j < pts.length; j++) {
                mazeCtx.lineTo(pts[j].x, pts[j].y);
            }
            mazeCtx.stroke();
        }

        mazeCtx.fillStyle = light ? 'rgba(37, 99, 235, 0.24)' : 'rgba(96, 165, 250, 0.30)';
        for (let i = 0; i < junctions.length; i++) {
            const j = junctions[i];
            mazeCtx.beginPath();
            mazeCtx.arc(j.x, j.y, 2.1, 0, Math.PI * 2);
            mazeCtx.fill();
        }
    }

    function buildFiberMaze() {
        cables.length = 0;
        pulses.length = 0;
        junctions.length = 0;

        const gridStep = width < 640 ? 48 : 58;
        const cols = Math.ceil(width / gridStep) + 1;
        const rows = Math.ceil(height / gridStep) + 1;
        const area = width * height;
        const cableCount = width < 640
            ? 14
            : Math.max(22, Math.min(38, Math.round(area / 56000)));

        const dirs = [
            [1, 0], [-1, 0], [0, 1], [0, -1],
            [1, 1], [1, -1], [-1, 1], [-1, -1]
        ];

        for (let c = 0; c < cableCount; c++) {
            const points = [];
            let gx, gy, dirIdx;

            const edgeMode = c % 5;
            if (edgeMode === 0) {
                gx = 0;
                gy = Math.floor(Math.random() * rows);
                dirIdx = 0;
            } else if (edgeMode === 1) {
                gx = cols - 1;
                gy = Math.floor(Math.random() * rows);
                dirIdx = 1;
            } else if (edgeMode === 2) {
                gx = Math.floor(Math.random() * cols);
                gy = 0;
                dirIdx = 2;
            } else {
                gx = Math.floor(((c * 0.61803398875) % 1) * cols);
                gy = Math.floor(Math.random() * rows);
                dirIdx = Math.floor(Math.random() * 4);
            }

            points.push({ x: gx * gridStep, y: gy * gridStep });
            const segments = 4 + Math.floor(Math.random() * 5);

            for (let s = 0; s < segments; s++) {
                const len = 1 + Math.floor(Math.random() * 3);
                const [dx, dy] = dirs[dirIdx];
                gx = Math.max(-1, Math.min(cols + 1, gx + dx * len));
                gy = Math.max(-1, Math.min(rows + 1, gy + dy * len));
                const pt = { x: gx * gridStep, y: gy * gridStep };

                const prev = points[points.length - 1];
                if (pt.x !== prev.x || pt.y !== prev.y) {
                    points.push(pt);
                    if (Math.random() < 0.5) {
                        junctions.push(pt);
                    }
                }

                if (dirIdx < 4) {
                    dirIdx = Math.random() < 0.55 ? 4 + Math.floor(Math.random() * 4) : Math.floor(Math.random() * 4);
                } else {
                    dirIdx = Math.floor(Math.random() * 4);
                }
            }

            if (points.length < 2) continue;

            const segLengths = [];
            let totalLen = 0;
            for (let i = 0; i < points.length - 1; i++) {
                const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
                segLengths.push(d);
                totalLen += d;
            }
            if (totalLen < 60) continue;

            const cableObj = { points, segLengths, totalLen };
            cables.push(cableObj);

            const colorIdx = Math.floor(Math.random() * PULSE_COLORS.length);
            pulses.push({
                cable: cableObj,
                dist: Math.random() * totalLen,
                speed: 1.8 + Math.random() * 2.2,
                tailLen: 46 + Math.random() * 36,
                reverse: Math.random() < 0.35,
                colorIdx
            });
        }

        renderMazeToBuffer();
    }

    function getPointOnCable(cable, dist) {
        let remaining = Math.max(0, Math.min(cable.totalLen, dist));
        for (let i = 0; i < cable.segLengths.length; i++) {
            const len = cable.segLengths[i];
            if (remaining <= len || i === cable.segLengths.length - 1) {
                const t = len === 0 ? 0 : remaining / len;
                const a = cable.points[i];
                const b = cable.points[i + 1];
                return {
                    x: a.x + (b.x - a.x) * t,
                    y: a.y + (b.y - a.y) * t
                };
            }
            remaining -= len;
        }
        return cable.points[0];
    }

    function initParticles() {
        const area = width * height;
        const targetCount = width < 640
            ? 10
            : Math.max(16, Math.min(28, Math.round(area / 75000)));
        particles.length = 0;
        for (let i = 0; i < targetCount; i++) {
            particles.push({
                x: Math.random() * width,
                y: Math.random() * height,
                vx: (Math.random() - 0.5) * 0.4,
                vy: -0.2 - Math.random() * 0.28,
                size: 11 + Math.random() * 2,
                alpha: 0.16 + Math.random() * 0.12,
                label: IT_TOKENS[Math.floor(Math.random() * IT_TOKENS.length)]
            });
        }
    }

    function resize() {
        width = window.innerWidth;
        height = window.innerHeight;
        // استفاده از dpr=1 برای پس‌زمینه تا روی سیستم‌های ضعیف کاملاً روان باشد
        canvas.width = width;
        canvas.height = height;
        buildFiberMaze();
        initParticles();
    }

    function spawnTrailDot(x, y, burst = false) {
        const count = burst ? 6 : 1;
        for (let i = 0; i < count; i++) {
            if (trailDots.length >= MAX_TRAIL) {
                trailDots.shift();
            }
            const isToken = burst ? (i % 2 === 0) : (Math.random() < 0.72);
            trailDots.push({
                x: x + (Math.random() - 0.5) * (burst ? 18 : 10),
                y: y + (Math.random() - 0.5) * (burst ? 18 : 10),
                vx: (Math.random() - 0.5) * (burst ? 1.8 : 0.7),
                vy: (Math.random() - 0.5) * (burst ? 1.8 : 0.7) - 0.3,
                radius: burst ? (2 + Math.random() * 1.5) : (1.5 + Math.random() * 1.2),
                fontSize: burst ? 10 : 9,
                life: 1,
                isToken,
                label: IT_TOKENS[Math.floor(Math.random() * IT_TOKENS.length)]
            });
        }
    }

    const isCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

    window.addEventListener('pointermove', e => {
        if (isCoarsePointer || e.pointerType === 'touch') return;
        pointer.x = e.clientX;
        pointer.y = e.clientY;
        if (!pointer.active) {
            pointer.smoothX = e.clientX;
            pointer.smoothY = e.clientY;
            pointer.active = true;
        }
        const dx = e.clientX - pointer.lastSpawnX;
        const dy = e.clientY - pointer.lastSpawnY;
        if (dx * dx + dy * dy > 110) {
            spawnTrailDot(e.clientX, e.clientY, false);
            pointer.lastSpawnX = e.clientX;
            pointer.lastSpawnY = e.clientY;
        }
    }, { passive: true });

    window.addEventListener('pointerdown', e => {
        spawnTrailDot(e.clientX, e.clientY, true);
    }, { passive: true });

    window.addEventListener('pointerleave', () => {
        pointer.active = false;
    });

    window.addEventListener('resize', resize, { passive: true });

    function drawFiberPulses(light) {
        const steps = 4;
        for (let i = 0; i < pulses.length; i++) {
            const p = pulses[i];
            const color = PULSE_COLORS[p.colorIdx];
            p.dist += p.reverse ? -p.speed : p.speed;
            if (p.dist > p.cable.totalLen + p.tailLen) {
                p.dist = -10;
            } else if (p.dist < -p.tailLen) {
                p.dist = p.cable.totalLen + 10;
            }

            const dirSign = p.reverse ? 1 : -1;
            for (let s = 0; s < steps; s++) {
                const d1 = p.dist + dirSign * (p.tailLen * (s / steps));
                const d2 = p.dist + dirSign * (p.tailLen * ((s + 1) / steps));
                if (d1 < 0 || d1 > p.cable.totalLen || d2 < 0 || d2 > p.cable.totalLen) continue;

                const pt1 = getPointOnCable(p.cable, d1);
                const pt2 = getPointOnCable(p.cable, d2);
                const fade = 1 - s / steps;

                ctx.beginPath();
                ctx.moveTo(pt1.x, pt1.y);
                ctx.lineTo(pt2.x, pt2.y);
                ctx.strokeStyle = `rgba(${color.glow}, ${(fade * (light ? 0.6 : 0.8)).toFixed(2)})`;
                ctx.lineWidth = 1.4 + fade * 1.6;
                ctx.stroke();
            }

            if (p.dist >= 0 && p.dist <= p.cable.totalLen) {
                const headPos = getPointOnCable(p.cable, p.dist);
                ctx.drawImage(glowSprites[p.colorIdx], headPos.x - 12, headPos.y - 12);
                ctx.beginPath();
                ctx.arc(headPos.x, headPos.y, 2.2, 0, Math.PI * 2);
                ctx.fillStyle = light ? `rgb(${color.glow})` : color.head;
                ctx.fill();
            }
        }
    }

    function tick(now) {
        requestAnimationFrame(tick);
        if (document.hidden || (now - lastFrameTime < FRAME_INTERVAL_MS)) {
            return;
        }
        lastFrameTime = now;

        const light = isLightTheme();
        if (cachedLightTheme !== light) {
            renderMazeToBuffer();
        }

        ctx.clearRect(0, 0, width, height);

        if (pointer.active) {
            pointer.smoothX += (pointer.x - pointer.smoothX) * 0.22;
            pointer.smoothY += (pointer.y - pointer.smoothY) * 0.22;
        }

        // ۱. رسم هزارتوی کش‌شده با یک drawImage سریع
        ctx.drawImage(mazeBuffer, 0, 0);

        // ۲. اتصال سریع گره‌های نزدیک نشانگر موس
        if (pointer.active) {
            ctx.strokeStyle = light ? 'rgba(37, 99, 235, 0.16)' : 'rgba(56, 189, 248, 0.22)';
            ctx.lineWidth = 0.9;
            for (let i = 0; i < junctions.length; i++) {
                const j = junctions[i];
                const d2 = (j.x - pointer.smoothX) ** 2 + (j.y - pointer.smoothY) ** 2;
                if (d2 < 20000) {
                    ctx.beginPath();
                    ctx.moveTo(j.x, j.y);
                    ctx.lineTo(pointer.smoothX, pointer.smoothY);
                    ctx.stroke();
                }
            }
        }

        // ۳. پالس‌های نور عبوری از کابل‌ها
        drawFiberPulses(light);

        // ۴. پارتیکل‌های متنی IT
        ctx.font = '600 11.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < particles.length; i++) {
            const pt = particles[i];
            pt.x += pt.vx;
            pt.y += pt.vy;
            if (pt.y < -20) {
                pt.y = height + 20;
                pt.x = Math.random() * width;
            }
            if (pt.x < -20) pt.x = width + 20;
            if (pt.x > width + 20) pt.x = -20;

            ctx.fillStyle = light
                ? `rgba(37, 99, 235, ${pt.alpha})`
                : `rgba(125, 211, 252, ${pt.alpha})`;
            ctx.fillText(pt.label, pt.x, pt.y);
        }

        // ۵. هاله و دنباله مینیاتوری موس
        if (pointer.active) {
            ctx.drawImage(auraSprite, pointer.smoothX - 120, pointer.smoothY - 120);
        }

        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        for (let i = trailDots.length - 1; i >= 0; i--) {
            const d = trailDots[i];
            d.x += d.vx;
            d.y += d.vy;
            d.life -= 0.032;
            if (d.life <= 0) {
                trailDots.splice(i, 1);
                continue;
            }
            const alpha = (d.life * (light ? 0.7 : 0.85)).toFixed(2);
            if (d.isToken) {
                ctx.fillStyle = light ? `rgba(37, 99, 235, ${alpha})` : `rgba(125, 211, 252, ${alpha})`;
                ctx.fillText(d.label, d.x, d.y);
            } else {
                ctx.beginPath();
                ctx.arc(d.x, d.y, d.radius * d.life, 0, Math.PI * 2);
                ctx.fillStyle = light ? `rgba(37, 99, 235, ${alpha})` : `rgba(56, 189, 248, ${alpha})`;
                ctx.fill();
            }
        }
    }

    resize();
    requestAnimationFrame(tick);
})();
