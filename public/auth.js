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
                btn.title = 'تغییر به حالت تیره';
                btn.setAttribute('aria-label', 'تغییر به حالت تیره');
            } else {
                sun.classList.remove('hidden');
                moon.classList.add('hidden');
                btn.title = 'تغییر به حالت روشن';
                btn.setAttribute('aria-label', 'تغییر به حالت روشن');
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
        const res = await fetch('/api/network-status?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('Network check failed');
        const data = await res.json();

        if (data.internet === null) {
            dot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400';
            text.className = 'text-[11px] text-t-muted';
            text.textContent = 'وضعیت اینترنت: بررسی غیرفعال';
            return;
        }
        if (data.internet) {
            dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500';
            text.className = 'text-[11px] text-emerald-500 font-medium';
            text.textContent = 'اینترنت: متصل';
            return;
        }
    } catch (_) {}

    dot.className = 'w-1.5 h-1.5 rounded-full bg-rose-500';
    text.className = 'text-[11px] text-rose-500 font-semibold';
    text.textContent = 'اینترنت: قطع';
}

function initGlobalNetworkStatus() {
    const footerContainer = document.querySelector('footer > div') || document.querySelector('footer');
    if (footerContainer && !document.getElementById('radio-status-btn')) {
        const btn = document.createElement('button');
        btn.id = 'radio-status-btn';
        btn.type = 'button';
        btn.onclick = checkRadioStatus;
        btn.title = 'برای بررسی مجدد کلیک کنید';
        btn.className = 'surface-elevated inline-flex items-center gap-2 px-2.5 py-1 rounded-lg cursor-pointer hover:opacity-90 transition-opacity';
        btn.innerHTML = `
            <span id="radio-dot" class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
            <span id="radio-status-text" class="text-[11px] text-t-secondary">وضعیت اینترنت: در حال بررسی...</span>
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
            // ۱. دکمه ورود به پنل ادمین (فقط برای ادمین‌ها)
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
                        <span>پنل کارشناسان</span>
                    `;
                    headerActions.prepend(adminBtn);
                }
            }

            // ۲. پر کردن پیش‌فرض واحد از AD
            const unitInput = document.getElementById('t-unit');
            if (unitInput && user.department && user.department.trim() !== '' && !unitInput.value) {
                unitInput.value = user.department;
            }

            // ۳. نمایش اطلاعات کاربر و دکمه خروج در فوتر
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
                    <button type="button" onclick="logoutAD()" class="text-rose-500 hover:text-rose-400 font-medium cursor-pointer transition-colors">خروج</button>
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

    fetch('/api/me', { cache: 'no-store' })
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
        await fetch('/api/logout', { method: 'POST' });
    } catch (_) {}
    safeStorageRemove('ad_session');
    window.location.href = 'login.html';
}
