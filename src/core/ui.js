(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.ui) return;

	// ── Format helpers ────────────────────────────────────────────
	function fmtSeconds(totalSeconds) {
		const m = Math.floor(totalSeconds / 60);
		const s = totalSeconds % 60;
		return `${m}:${String(s).padStart(2, '0')}`;
	}

	function fmtCountdown(tsMs) {
		const diff = tsMs - Date.now();
		if (diff <= 0) return '0s';
		const totalSec = Math.floor(diff / 1000);
		if (totalSec < 60) return `${totalSec}s`;
		const totalMin = Math.round(totalSec / 60);
		if (totalMin < 60) return `${totalMin}m`;
		const h = Math.floor(totalMin / 60);
		const m = totalMin % 60;
		if (h < 24) return `${h}h ${m}m`;
		const d = Math.floor(h / 24);
		return `${d}d ${h % 24}h`;
	}

	function fmtTokens(n) {
		if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 1_000)     return `${(n / 1_000).toFixed(1)}k`;
		return String(n);
	}

	function fmtPct(n) {
		return `${Math.round(n * 10) / 10}%`;
	}

	// ── SVG icons ─────────────────────────────────────────────────
	const ICON_REFRESH = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/></svg>`;
	const ICON_CLOSE   = `✕`;
	const ICON_LOCK    = `🔒`;
	const ICON_CHEVRON_UP = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevron-up-icon lucide-chevron-up"><path d="m18 15-6-6-6 6"/></svg>`;
	const ICON_CHEVRON_DOWN = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevron-down-icon lucide-chevron-down"><path d="m6 9 6 6 6-6"/></svg>`;

	// ── Widget ────────────────────────────────────────────────────
	class LimitWidget {
		constructor({ platform, onRefresh } = {}) {
			this.platform   = platform || ALC.PLATFORM;
			this.onRefresh  = onRefresh || null;
			this.cfg        = ALC.PLATFORMS[this.platform] || {};
			this._panelOpen = false;

			// State
			this.totalTokens    = null;
			this.contextLimit   = this.cfg.contextLimit || 200_000;
			this.modelName      = null;
			this.cachedUntil    = null;    // ms
			this.pendingCache   = false;
			this.rateLimited    = false;
			this.rateLimitMsg   = null;
			this.session        = null;    // { utilization 0-100, resets_at (ms) }
			this.weekly         = null;
			this.messageCount   = null;
			this.sessionMsgCount = null;

			this._el         = null;
			this._pill       = null;
			this._panel      = null;
			this._refreshing = false;

			this._$  = {};   // cached DOM refs inside panel
		}

		// ── Bootstrap ─────────────────────────────────────────────
		mount() {
			if (this._el && document.contains(this._el)) return;

			const el = document.createElement('div');
			el.className = 'alc-widget';
			el.setAttribute('data-alc-platform', this.platform);

			// Apply CSS vars
			el.style.setProperty('--alc-accent',     this.cfg.accentHex);
			el.style.setProperty('--alc-accent-rgb', this.cfg.accentRgb || '99,102,241');

			this._el    = el;
			this._pill  = this._buildPill();
			this._panel = this._buildPanel();

			el.appendChild(this._panel);
			el.appendChild(this._pill);

			// ⚠️  Mount to <html>, NOT <body>.
			// ChatGPT (and Gemini) set CSS transforms or will-change on <body>,
			// which creates a new containing block for position:fixed children —
			// trapping them inside the body layout and making them invisible.
			// <html> never has transforms, so position:fixed resolves to the viewport.
			document.documentElement.appendChild(el);

			this._render();
		}

		// ── Pill ──────────────────────────────────────────────────
		_buildPill() {
			const pill = document.createElement('div');
			pill.className = 'alc-pill';
			pill.setAttribute('role', 'button');
			pill.setAttribute('tabindex', '0');
			pill.setAttribute('aria-expanded', 'false');
			pill.setAttribute('aria-label', 'Toggle usage details');
			pill.innerHTML = `
				<span class="alc-dot"></span>
				<span class="alc-pill-label">${this.cfg.name || this.platform}</span>
				<span class="alc-pill-tokens" data-ref="pillTokens"></span>
				<span class="alc-pill-bar-wrap" data-ref="pillBarWrap"></span>
				<span class="alc-pill-chevron alc-muted" data-ref="pillChevron" aria-hidden="true">${ICON_CHEVRON_DOWN}</span>
			`;
			pill.addEventListener('click', () => this._togglePanel());
			pill.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					this._togglePanel();
				}
			});
			this._cacheRef(pill, 'pillTokens');
			this._cacheRef(pill, 'pillBarWrap');
			this._cacheRef(pill, 'pillChevron');
			return pill;
		}

		// ── Panel ─────────────────────────────────────────────────
		_buildPanel() {
			const panel = document.createElement('div');
			panel.className = 'alc-panel alc-hidden';
			panel.innerHTML = `
				<div class="alc-panel-header">
					<div class="alc-panel-title">
						<span>${this.cfg.emoji || '🤖'}</span>
						<span>${this.cfg.name || this.platform}</span>
						<span class="alc-model-tag alc-hidden" data-ref="modelTag"></span>
					</div>
					<span class="alc-panel-close" data-action="close">${ICON_CLOSE}</span>
				</div>
				<div class="alc-panel-body">

					<!-- Rate limit alert -->
					<div class="alc-limit-alert alc-hidden" data-ref="limitAlert">
						<span>${ICON_LOCK}</span>
						<span data-ref="limitMsg">Rate limited</span>
					</div>

					<!-- Token count -->
					<div class="alc-row" data-ref="tokenRow">
						<div class="alc-row-header">
							<span class="alc-row-label">Context</span>
							<span class="alc-row-value alc-bold" data-ref="tokenVal">—</span>
						</div>
						<div class="alc-bar">
							<div class="alc-bar__fill" data-ref="tokenFill" style="width:0%"></div>
						</div>
						<span class="alc-row-sub" data-ref="tokenSub"></span>
					</div>

					<!-- Cache timer (Claude-specific, hidden for others) -->
					<div class="alc-row alc-hidden" data-ref="cacheRow">
						<div class="alc-row-header">
							<span class="alc-row-label">Cache</span>
							<span class="alc-cache-badge" data-ref="cacheBadge"></span>
						</div>
					</div>

					<div class="alc-divider"></div>

					<!-- Session usage -->
					<div class="alc-row" data-ref="sessionRow">
						<div class="alc-row-header">
							<span class="alc-row-label" data-ref="sessionLabel">Session</span>
							<span class="alc-row-value" data-ref="sessionVal">—</span>
						</div>
						<div class="alc-bar">
							<div class="alc-bar__fill" data-ref="sessionFill" style="width:0%"></div>
							<div class="alc-bar__marker alc-hidden" data-ref="sessionMarker"></div>
						</div>
						<span class="alc-row-sub" data-ref="sessionSub"></span>
					</div>

					<!-- Weekly usage (Claude / shown when available) -->
					<div class="alc-row alc-hidden" data-ref="weeklyRow">
						<div class="alc-row-header">
							<span class="alc-row-label">Weekly</span>
							<span class="alc-row-value" data-ref="weeklyVal">—</span>
						</div>
						<div class="alc-bar">
							<div class="alc-bar__fill" data-ref="weeklyFill" style="width:0%"></div>
							<div class="alc-bar__marker alc-hidden" data-ref="weeklyMarker"></div>
						</div>
						<span class="alc-row-sub" data-ref="weeklySub"></span>
					</div>

					<!-- Refresh button -->
					<div class="alc-refresh" data-action="refresh">
						<span style="display:inline-flex">${ICON_REFRESH}</span>
						<span>Refresh</span>
					</div>
				</div>
			`;

			// Cache all data-ref elements
			panel.querySelectorAll('[data-ref]').forEach(el => {
				this._$[el.dataset.ref] = el;
			});

			panel.querySelector('[data-action="close"]').addEventListener('click', (e) => {
				e.stopPropagation();
				this._closePanel();
			});

			panel.querySelector('[data-action="refresh"]').addEventListener('click', async (e) => {
				e.stopPropagation();
				if (this._refreshing || !this.onRefresh) return;
				this._refreshing = true;
				const btn = panel.querySelector('[data-action="refresh"]');
				btn?.classList.add('alc-spinning');
				try { await this.onRefresh(); } finally {
					this._refreshing = false;
					btn?.classList.remove('alc-spinning');
				}
			});

			return panel;
		}

		_cacheRef(root, refName) {
			const el = root.querySelector(`[data-ref="${refName}"]`);
			if (el) this._$[refName] = el;
		}

		// ── Panel toggle ──────────────────────────────────────────
		_togglePanel() {
			this._panelOpen ? this._closePanel() : this._openPanel();
		}

		_openPanel() {
			this._panelOpen = true;
			this._panel.classList.remove('alc-hidden');
			if (this._pill) this._pill.setAttribute('aria-expanded', 'true');
			if (this._$.pillChevron) this._$.pillChevron.innerHTML = ICON_CHEVRON_UP;
		}

		_closePanel() {
			this._panelOpen = false;
			this._panel.classList.add('alc-hidden');
			if (this._pill) this._pill.setAttribute('aria-expanded', 'false');
			if (this._$.pillChevron) this._$.pillChevron.innerHTML = ICON_CHEVRON_DOWN;
		}

		// ── Public state setters ──────────────────────────────────
		setTokens({ totalTokens, contextLimit, cachedUntil, pendingCache, messageCount, modelName } = {}) {
			if (typeof totalTokens   === 'number') this.totalTokens   = totalTokens;
			if (typeof contextLimit  === 'number') this.contextLimit  = contextLimit;
			if (typeof cachedUntil   === 'number') this.cachedUntil   = cachedUntil;
			if (typeof pendingCache  === 'boolean') this.pendingCache  = pendingCache;
			if (typeof messageCount  === 'number') this.messageCount  = messageCount;
			if (typeof modelName     === 'string') this.modelName     = modelName;
			this._render();
		}

		setUsage({ session, weekly } = {}) {
			this.session     = session || null;
			this.weekly      = weekly  || null;
			this._render();
		}

		setRateLimit(limited, msg = null) {
			this.rateLimited = !!limited;
			this.rateLimitMsg = msg;
			this._render();
		}

		clearConversation() {
			this.totalTokens  = null;
			this.cachedUntil  = null;
			this.pendingCache = false;
			this.messageCount = null;
			this._render();
		}

		// ── Render ────────────────────────────────────────────────
		_render() {
			if (!this._el) return;
			this._renderPill();
			this._renderPanel();
		}

		_renderPill() {
			const $ = this._$;
			const pct = this.totalTokens !== null
				? Math.min(100, (this.totalTokens / this.contextLimit) * 100)
				: null;

			if ($.pillTokens) {
				$.pillTokens.textContent = this.totalTokens !== null
					? `~${fmtTokens(this.totalTokens)}`
					: '';
			}

			if ($.pillBarWrap) {
				$.pillBarWrap.innerHTML = '';
				if (pct !== null) {
					const bar = document.createElement('div');
					bar.className = 'alc-bar alc-bar--mini';
					bar.innerHTML = `<div class="alc-bar__fill ${pct >= 90 ? 'alc-critical' : pct >= 70 ? 'alc-warn' : ''}" style="width:${pct}%"></div>`;
					$.pillBarWrap.appendChild(bar);
				}
			}
		}

		_renderPanel() {
			const $ = this._$;
			if (!Object.keys($).length) return;

			// Model tag
			if ($.modelTag) {
				if (this.modelName) {
					$.modelTag.textContent = this.modelName;
					$.modelTag.classList.remove('alc-hidden');
				} else {
					$.modelTag.classList.add('alc-hidden');
				}
			}

			// Rate limit alert
			if ($.limitAlert) {
				$.limitAlert.classList.toggle('alc-hidden', !this.rateLimited);
				if ($.limitMsg && this.rateLimitMsg) $.limitMsg.textContent = this.rateLimitMsg;
			}

			// ── Context / tokens ──────────────────────────────────
			const pct = this.totalTokens !== null
				? Math.min(100, (this.totalTokens / this.contextLimit) * 100)
				: null;

			if ($.tokenVal) {
				$.tokenVal.textContent = this.totalTokens !== null
					? `~${fmtTokens(this.totalTokens)}`
					: '—';
			}
			if ($.tokenFill) {
				$.tokenFill.style.width   = pct !== null ? `${pct}%` : '0%';
				$.tokenFill.className = `alc-bar__fill${pct >= 90 ? ' alc-critical' : pct >= 70 ? ' alc-warn' : ''}`;
			}
			if ($.tokenSub) {
				const limit = this.contextLimit;
				$.tokenSub.textContent = pct !== null
					? `${fmtTokens(this.totalTokens)} / ${fmtTokens(limit)} token context window`
					: 'Send a message to see token usage';
			}

			// ── Cache (Claude only) ───────────────────────────────
			const showCache = this.platform === 'claude' && (this.cachedUntil || this.pendingCache);
			if ($.cacheRow) $.cacheRow.classList.toggle('alc-hidden', !showCache);
			if (showCache && $.cacheBadge) {
				if (this.pendingCache) {
					$.cacheBadge.textContent = 'caching…';
				} else if (this.cachedUntil > Date.now()) {
					const secs = Math.max(0, Math.ceil((this.cachedUntil - Date.now()) / 1000));
					$.cacheBadge.textContent = `cached for ${fmtSeconds(secs)}`;
				} else {
					if ($.cacheRow) $.cacheRow.classList.add('alc-hidden');
				}
			}

			// ── Session usage ─────────────────────────────────────
			const s = this.session;
			if (s && typeof s.utilization === 'number') {
				const w = Math.min(100, s.utilization);
				if ($.sessionLabel) $.sessionLabel.textContent = s.label || 'Session';
				if ($.sessionVal)   $.sessionVal.textContent   = fmtPct(s.utilization);
				if ($.sessionFill)  {
					$.sessionFill.style.width = `${w}%`;
					$.sessionFill.className = `alc-bar__fill${w >= 90 ? ' alc-critical' : w >= 70 ? ' alc-warn' : ''}`;
				}
				const sub = s.resets_at
					? `resets in ${fmtCountdown(s.resets_at)}`
					: s.extra || '';
				if ($.sessionSub) $.sessionSub.textContent = sub;

				// Time marker
				if ($.sessionMarker && s.window_start_ms && s.resets_at) {
					const total   = s.resets_at - s.window_start_ms;
					const elapsed = Math.max(0, Math.min(total, Date.now() - s.window_start_ms));
					$.sessionMarker.style.left = `${(elapsed / total) * 100}%`;
					$.sessionMarker.classList.remove('alc-hidden');
				}
			} else {
				if ($.sessionVal)  $.sessionVal.textContent  = '—';
				if ($.sessionFill) $.sessionFill.style.width = '0%';
				if ($.sessionSub)  $.sessionSub.textContent  = 'No usage data yet';
				if ($.sessionMarker) $.sessionMarker.classList.add('alc-hidden');
			}

			// ── Weekly usage (Claude only) ────────────────────────
			const w = this.weekly;
			const showWeekly = !!w;
			if ($.weeklyRow) $.weeklyRow.classList.toggle('alc-hidden', !showWeekly);
			if (showWeekly && w && typeof w.utilization === 'number') {
				const wp = Math.min(100, w.utilization);
				if ($.weeklyVal)  $.weeklyVal.textContent  = fmtPct(w.utilization);
				if ($.weeklyFill) {
					$.weeklyFill.style.width = `${wp}%`;
					$.weeklyFill.className = `alc-bar__fill${wp >= 90 ? ' alc-critical' : wp >= 70 ? ' alc-warn' : ''}`;
				}
				const sub = w.resets_at ? `resets in ${fmtCountdown(w.resets_at)}` : '';
				if ($.weeklySub) $.weeklySub.textContent = sub;

				if ($.weeklyMarker && w.window_start_ms && w.resets_at) {
					const total   = w.resets_at - w.window_start_ms;
					const elapsed = Math.max(0, Math.min(total, Date.now() - w.window_start_ms));
					$.weeklyMarker.style.left = `${(elapsed / total) * 100}%`;
					$.weeklyMarker.classList.remove('alc-hidden');
				}
			}
		}

		// ── Tick (called every second from adapter) ────────────────
		tick() {
			if (!this._el) return;
			// Auto-recover if a SPA navigated away and removed our node
			if (!document.contains(this._el)) {
				this._el = null;
				this._$ = {};
				this.mount();
				return;
			}
			// Re-render live countdowns
			const $ = this._$;
			if ($.cacheBadge && this.cachedUntil && this.cachedUntil > Date.now()) {
				const secs = Math.max(0, Math.ceil((this.cachedUntil - Date.now()) / 1000));
				$.cacheBadge.textContent = `cached for ${fmtSeconds(secs)}`;
			}

			if (this.session?.resets_at && $.sessionSub?.textContent.includes('resets in')) {
				$.sessionSub.textContent = `resets in ${fmtCountdown(this.session.resets_at)}`;
			}
			if (this.weekly?.resets_at && $.weeklySub?.textContent.includes('resets in')) {
				$.weeklySub.textContent = `resets in ${fmtCountdown(this.weekly.resets_at)}`;
			}
		}
	}

	ALC.ui = { LimitWidget, fmtTokens, fmtCountdown, fmtSeconds };
})();
