(function () {
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        });
    }

    function isStandalone() {
        return (
            window.navigator.standalone === true ||
            (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
        );
    }

    function isIosDevice() {
        const ua = window.navigator.userAgent || '';
        const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
        return /iPhone|iPad|iPod/i.test(ua) || isIpadOs;
    }

    function safeRead(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function safeWrite(key, val) {
        try { localStorage.setItem(key, val); } catch (_) {}
    }

    function wasRecentlyDismissed(key, days = 7) {
        const ts = Number(safeRead(key) || '0');
        return ts > 0 && (Date.now() - ts) < days * 24 * 60 * 60 * 1000;
    }

    function showIosInstallModal() {
        if (document.getElementById('pwa-ios-modal')) return;

        const overlay = document.createElement('div');
        overlay.id = 'pwa-ios-modal';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'نصب وب‌اپلیکیشن روی آیفون');
        overlay.className = 'fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50';
        overlay.innerHTML = `
            <div class="surface-card w-full max-w-sm rounded-2xl p-5 anim-rise text-right">
                <div class="flex items-center justify-between gap-3 mb-3">
                    <div class="flex items-center gap-2.5">
                        <img src="/images/logo-192.png" alt="لوگو" class="w-9 h-9 rounded-xl object-contain shrink-0" />
                        <div>
                            <h3 class="text-sm font-bold text-t-primary">نصب وب‌اپلیکیشن روی آیفون</h3>
                            <p class="text-[11px] text-t-secondary">دسترسی سریع مثل اپلیکیشن از صفحه اصلی</p>
                        </div>
                    </div>
                    <button type="button" id="pwa-ios-close-x" class="text-t-muted hover:text-t-primary p-1 cursor-pointer" aria-label="بستن">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path>
                        </svg>
                    </button>
                </div>

                <div class="surface-elevated rounded-xl p-3.5 space-y-2.5 text-xs text-t-secondary mb-4 leading-relaxed">
                    <div class="flex items-center gap-2">
                        <span class="w-5 h-5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">۱</span>
                        <span>در مرورگر Safari دکمه اشتراک‌گذاری</span>
                        <span class="inline-flex items-center justify-center px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 shrink-0" title="Share">
                            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4"></path>
                            </svg>
                        </span>
                        <span>را بزنید.</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <span class="w-5 h-5 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">۲</span>
                        <span>گزینه <strong class="text-t-primary">Add to Home Screen</strong> را انتخاب و تایید کنید.</span>
                    </div>
                </div>

                <button type="button" id="pwa-ios-dismiss" class="btn-primary w-full py-2.5 rounded-xl text-xs font-bold cursor-pointer">
                    متوجه شدم
                </button>
            </div>
        `;

        document.body.appendChild(overlay);

        const onKeyDown = e => {
            if (e.key === 'Escape') close();
        };

        const close = () => {
            safeWrite('pwa_ios_dismissed', String(Date.now()));
            document.removeEventListener('keydown', onKeyDown);
            overlay.remove();
        };

        document.addEventListener('keydown', onKeyDown);
        document.getElementById('pwa-ios-dismiss').addEventListener('click', close);
        document.getElementById('pwa-ios-close-x').addEventListener('click', close);
        overlay.addEventListener('click', e => {
            if (e.target === overlay) close();
        });
    }

    let deferredPrompt = null;

    function showNativeInstallBanner() {
        if (document.getElementById('pwa-install-banner')) return;

        const banner = document.createElement('div');
        banner.id = 'pwa-install-banner';
        banner.className = 'fixed bottom-16 right-4 left-4 sm:right-auto sm:left-5 z-40 surface-card rounded-xl p-3.5 sm:max-w-sm anim-rise flex items-center justify-between gap-3';
        banner.innerHTML = `
            <div class="flex items-center gap-2.5 min-w-0">
                <img src="/images/logo-192.png" alt="لوگو" class="w-8 h-8 rounded-lg object-contain shrink-0" />
                <div class="min-w-0">
                    <p class="text-xs font-bold text-t-primary truncate">نصب وب‌اپلیکیشن پشتیبانی</p>
                    <p class="text-[11px] text-t-secondary truncate">دسترسی مستقیم روی دسکتاپ یا موبایل</p>
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" id="pwa-install-btn" class="btn-primary px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer">نصب</button>
                <button type="button" id="pwa-install-close" class="btn-secondary px-2 py-1.5 rounded-lg text-[11px] cursor-pointer">بستن</button>
            </div>
        `;

        document.body.appendChild(banner);

        document.getElementById('pwa-install-btn').addEventListener('click', async () => {
            if (!deferredPrompt) return;
            deferredPrompt.prompt();
            try {
                await deferredPrompt.userChoice;
            } catch (_) {}
            deferredPrompt = null;
            banner.remove();
        });

        document.getElementById('pwa-install-close').addEventListener('click', () => {
            safeWrite('pwa_native_dismissed', String(Date.now()));
            banner.remove();
        });
    }

    window.addEventListener('beforeinstallprompt', e => {
        e.preventDefault();
        deferredPrompt = e;
        if (!isStandalone() && !wasRecentlyDismissed('pwa_native_dismissed', 7)) {
            showNativeInstallBanner();
        }
    });

    window.addEventListener('DOMContentLoaded', () => {
        if (!isStandalone() && isIosDevice() && !wasRecentlyDismissed('pwa_ios_dismissed', 7)) {
            setTimeout(showIosInstallModal, 700);
        }
    });
})();
