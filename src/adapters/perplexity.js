(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__perplexityAdapter) return;
	ALC.__perplexityAdapter = true;

	function countText(text) {
		if (!text) return 0;
		const tok = globalThis.GPTTokenizer_o200k_base;
		if (tok?.countTokens) { try { return tok.countTokens(text); } catch { /**/ } }
		return Math.ceil(text.replace(/\s+/g, ' ').length / 4);
	}

	// ── DOM scanner ───────────────────────────────────────────────
	// Perplexity shows user queries + AI answers in a thread-like layout
	const USER_SELECTORS = [
		'.query',
		'.user-query-text',
		'[data-message-author-role="user"]',
		'.search-query',
		'.question-text',
		// Perplexity 2025 DOM:
		'[id^="search-input"]',
		'[class*="UserMessage"]',
	];
	const ASST_SELECTORS = [
		'.prose',
		'.answer-text',
		'.ai-response',
		'[data-message-author-role="assistant"]',
		'[class*="Answer"] .prose',
		'.response-content',
		'[class*="AIMessage"]',
	];

	let scanTimer = null;
	function scheduleScan() { clearTimeout(scanTimer); scanTimer = setTimeout(domScan, 600); }

	function domScan() {
		let totalText = '';
		let queryCount = 0;

		for (const sel of USER_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => { const t = (el.innerText || el.textContent || '').trim(); if (t.length > 1) { totalText += t + '\n\n'; queryCount++; } });
			if (queryCount > 0) break;
		}
		for (const sel of ASST_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => { const t = (el.innerText || el.textContent || '').trim(); if (t.length > 1) totalText += t + '\n\n'; });
			if (totalText.length > 0) break;
		}

		// Wide fallback: grab all text in main area
		if (!totalText) {
			const main = document.querySelector('main, [role="main"], .thread-container, .search-results');
			if (main) totalText = (main.innerText || '').trim();
		}

		if (!totalText || totalText.length < 5) return;
		const tokens = countText(totalText);
		sessionMsgCount = Math.max(sessionMsgCount, queryCount);

		widget.setTokens({
			totalTokens:  tokens,
			messageCount: sessionMsgCount,
			modelName:    modelName ? formatModelName(modelName) : null,
			contextLimit: getContextLimit(modelName),
		});
		updateSessionUsage();
	}

	// ── State ─────────────────────────────────────────────────────
	let modelName        = null;
	let sessionMsgCount  = 0;
	let sessionRemaining = null;
	const SESSION_MS     = 24 * 60 * 60 * 1000;
	let sessionStart     = Date.now();

	const APPROX_LIMITS = { 'sonar-pro':5, 'sonar-reasoning':5, 'sonar':500, default:5 };

	// ── Widget ────────────────────────────────────────────────────
	const widget = new ALC.ui.LimitWidget({
		platform:  'perplexity',
		onRefresh: () => { domScan(); },
	});
	widget.mount();

	function updateSessionUsage() {
		const limit   = APPROX_LIMITS[modelName] || APPROX_LIMITS.default;
		const used    = sessionRemaining !== null ? limit - sessionRemaining : sessionMsgCount;
		const pct     = Math.min(100, (used / limit) * 100);
		const resets_at = sessionStart + SESSION_MS;
		if (Date.now() >= resets_at) { sessionStart = Date.now(); sessionMsgCount = 0; }
		widget.setUsage({
			session: { utilization: pct, resets_at, window_start_ms: sessionStart, label: `Daily Pro (${used}/${limit})` },
		});
	}

	// ── Bridge events ─────────────────────────────────────────────
	ALC.bridge.on('alc:generation_start', () => { sessionMsgCount++; updateSessionUsage(); setTimeout(domScan, 2500); });
	ALC.bridge.on('alc:model', ({ model }) => { if (!model) return; modelName = model; widget.setTokens({ modelName: formatModelName(model) }); updateSessionUsage(); });
	ALC.bridge.on('alc:usage_tokens', ({ prompt_tokens, completion_tokens, total_tokens }) => {
		const t = typeof total_tokens === 'number' ? total_tokens : (typeof prompt_tokens === 'number' ? prompt_tokens + (completion_tokens||0) : null);
		if (t !== null) widget.setTokens({ totalTokens: t });
	});
	ALC.bridge.on('alc:session_info', ({ remaining }) => { if (typeof remaining === 'number') { sessionRemaining = remaining; updateSessionUsage(); } });
	ALC.bridge.on('alc:rate_limited', ({ message }) => {
		widget.setRateLimit(true, message || 'Daily Pro search limit reached. Resets tomorrow.');
		setTimeout(() => { widget.setRateLimit(false); sessionMsgCount = 0; sessionRemaining = null; sessionStart = Date.now(); updateSessionUsage(); }, SESSION_MS);
	});

	// ── DOM scan for limit + remaining count ─────────────────────
	function checkDomForLimits() {
		const text = document.body?.innerText || '';
		const rem = text.match(/(\d+)\s*(?:pro\s*)?searches?\s*(?:remaining|left)/i);
		if (rem) { sessionRemaining = parseInt(rem[1]); updateSessionUsage(); }
		if (/you've reached|limit reached|upgrade for/i.test(text)) widget.setRateLimit(true, 'Perplexity Pro limit reached.');
	}

	const domObserver = new MutationObserver(() => { scheduleScan(); checkDomForLimits(); });
	domObserver.observe(document.body, { childList: true, subtree: true });

	const stopUrl = ALC.observeUrlChanges(() => { widget.clearConversation(); scheduleScan(); });
	window.addEventListener('beforeunload', () => { stopUrl(); domObserver.disconnect(); });

	updateSessionUsage();
	setTimeout(domScan, 1500);
	checkDomForLimits();

	function formatModelName(raw) {
		const map = { 'sonar-pro':'Sonar Pro', 'sonar-reasoning':'Sonar Reasoning', 'sonar':'Sonar', 'sonar-turbo':'Sonar Turbo' };
		return map[raw] || raw;
	}
	function getContextLimit(model) {
		const map = { 'sonar-pro':200000, 'sonar-reasoning':128000, 'sonar':128000 };
		return map[model] || ALC.PLATFORMS.perplexity.contextLimit;
	}

	setInterval(() => widget.tick(), 1000);
})();
