// Generated English presentation helpers; stored ticket values stay unchanged.
const englishLabels = Object.freeze({"شبکه و اینترنت":"Network & internet","سخت‌افزار و چاپگر":"Hardware & printers","نرم‌افزار و ایمیل":"Software & email","حساب کاربری و دسترسی":"Accounts & access","دوربین و امنیت":"Cameras & security","سایر":"Other","عادی":"Normal","مهم":"High","فوری":"Urgent","ثبت شده":"New","در حال بررسی":"In progress","پاسخ داده شد":"Answered","بسته شده":"Closed"});
function englishLabel(value) {
    return Object.hasOwn(englishLabels, value) ? englishLabels[value] : String(value ?? '');
}
function englishLegacy(value) {
    return String(value ?? '').replace(/[۰-۹]/g, c => String(c.charCodeAt(0)-0x06f0)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0)-0x0660));
}
function englishDate(ticket) {
    const date = ticket.createdAt && new Date(ticket.createdAt);
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-GB') : englishLegacy(ticket.date);
}
function englishTime(message) {
    const date = message.createdAt && new Date(message.createdAt);
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString('en-GB', {hour:'2-digit', minute:'2-digit'}) : englishLegacy(message.time);
}
function localizedFetch(input, init) {
    if(typeof input === 'string' && input.startsWith('/api/')) {
        const url = new URL(input, location.origin);
        url.searchParams.set('lang', 'en');
        return fetch(url.href, init);
    }
    return fetch(input, init);
}
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeStorageGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
}
function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (_) {}
}
function safeStorageRemove(key) {
    try { localStorage.removeItem(key); } catch (_) {}
}

function getPreferredTheme() {
    return safeStorageGet('helpdesk_theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
    if (theme === 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
    } else {
        document.documentElement.removeAttribute('data-theme');
    }
    safeStorageSet('helpdesk_theme', theme);
    updateThemeToggleIcons(theme);
}

function toggleTheme() {
    const next = getPreferredTheme() === 'light' ? 'dark' : 'light';
    applyTheme(next);
}

function updateThemeToggleIcons(theme) {
    document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
        const sun = btn.querySelector('[data-icon-sun]');
        const moon = btn.querySelector('[data-icon-moon]');
        if (sun && moon) {
            if (theme === 'light') {
                sun.classList.add('hidden');
                moon.classList.remove('hidden');
                btn.title = 'Switch to dark mode';
                btn.setAttribute('aria-label', 'Switch to dark mode');
            } else {
                sun.classList.remove('hidden');
                moon.classList.add('hidden');
                btn.title = 'Switch to light mode';
                btn.setAttribute('aria-label', 'Switch to light mode');
            }
        }
    });
}

applyTheme(getPreferredTheme());
window.addEventListener('DOMContentLoaded', () => {
    updateThemeToggleIcons(getPreferredTheme());
    initGlobalNetworkStatus();
});

async function checkRadioStatus() {
    const dot = document.getElementById('radio-dot');
    const text = document.getElementById('radio-status-text');
    if (!dot || !text) return;

    try {
        const res = await localizedFetch('/api/network-status?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('Network check failed');
        const data = await res.json();

        if (data.internet === null) {
            dot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400';
            text.className = 'text-[11px] text-t-muted';
            text.textContent = 'Internet status: check disabled';
            return;
        }
        if (data.internet) {
            dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500';
            text.className = 'text-[11px] text-emerald-500 font-medium';
            text.textContent = 'Internet: connected';
            return;
        }
    } catch (_) {}

    dot.className = 'w-1.5 h-1.5 rounded-full bg-rose-500';
    text.className = 'text-[11px] text-rose-500 font-semibold';
    text.textContent = 'Internet: disconnected';
}

function initGlobalNetworkStatus() {
    const footerContainer = document.querySelector('footer > div') || document.querySelector('footer');
    if (footerContainer && !document.getElementById('radio-status-btn')) {
        const btn = document.createElement('button');
        btn.id = 'radio-status-btn';
        btn.type = 'button';
        btn.onclick = checkRadioStatus;
        btn.title = 'Click to check again';
        btn.className = 'surface-elevated inline-flex items-center gap-2 px-2.5 py-1 rounded-lg cursor-pointer hover:opacity-90 transition-opacity';
        btn.innerHTML = `
            <span id="radio-dot" class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
            <span id="radio-status-text" class="text-[11px] text-t-secondary">Internet status: checking...</span>
        `;
        footerContainer.appendChild(btn);
    }
    checkRadioStatus();
    setInterval(() => {
        if (!document.hidden) checkRadioStatus();
    }, 10000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkRadioStatus();
    });
}

(function () {
    const pathname = window.location.pathname;
    if (pathname.endsWith('login.html')) return;

    const isAdminPage = pathname.endsWith('admin.html');
    let initialized = false;

    function applyUserUI(user) {
        if (initialized || !user) return;
        initialized = true;
        window.currentUser = user;
        safeStorageSet('ad_session', JSON.stringify(user));

        const renderUI = () => {

            if (user.isAdmin && !isAdminPage) {
                const headerActions = document.getElementById('header-actions');
                if (headerActions && !document.getElementById('btn-admin-portal')) {
                    const adminBtn = document.createElement('a');
                    adminBtn.id = 'btn-admin-portal';
                    adminBtn.href = 'admin.html';
                    adminBtn.className = 'btn-secondary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 text-blue-500';
                    adminBtn.innerHTML = `
                        <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
                        </svg>
                        <span>IT support portal</span>
                    `;
                    headerActions.prepend(adminBtn);
                }
            }

            const unitInput = document.getElementById('t-unit');
            if (unitInput && user.department && user.department.trim() !== '' && !unitInput.value) {
                unitInput.value = user.department;
            }

            const footerContainer = document.querySelector('footer > div') || document.querySelector('footer');
            if (footerContainer && !document.getElementById('ad-user-badge')) {
                const deptLabel = user.department ? ` • ${escapeHtml(user.department)}` : '';
                const userBadge = document.createElement('div');
                userBadge.id = 'ad-user-badge';
                userBadge.className = 'surface-elevated flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-[11px]';
                userBadge.innerHTML = `
                    <svg class="w-3.5 h-3.5 text-t-muted shrink-0" fill="none" stroke="currentColor" stroke-width="1.9" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path>
                    </svg>
                    <span class="text-t-primary font-medium">${escapeHtml(user.fullName)}<span class="text-t-muted font-normal">${deptLabel}</span></span>
                    <span class="h-3 w-px bg-zinc-500/30"></span>
                    <button type="button" onclick="logoutAD()" class="text-rose-500 hover:text-rose-400 font-medium cursor-pointer transition-colors">Sign out</button>
                `;
                footerContainer.prepend(userBadge);
            }
        };

        if (document.readyState === 'loading') {
            window.addEventListener('DOMContentLoaded', renderUI);
        } else {
            renderUI();
        }
    }

    localizedFetch('/api/me', { cache: 'no-store' })
        .then(async res => {
            if (!res.ok) throw new Error('Unauthorized');
            const data = await res.json();
            if (!data.ok || !data.user) throw new Error('Unauthorized');

            if (isAdminPage && !data.user.isAdmin) {
                window.location.href = 'index.html';
                return;
            }
            applyUserUI(data.user);
        })
        .catch(() => {
            safeStorageRemove('ad_session');
            window.location.href = 'login.html';
        });
})();

async function logoutAD() {
    try {
        await localizedFetch('/api/logout', { method: 'POST' });
    } catch (_) {}
    safeStorageRemove('ad_session');
    window.location.href = 'login.html';
}
