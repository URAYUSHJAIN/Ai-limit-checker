(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__grokAdapter) return;
	ALC.__grokAdapter = true;

	function countText(text) {
		if (!text) return 0;
		const tok = globalThis.GPTTokenizer_o200k_base;
		if (tok?.countTokens) { try { return tok.countTokens(text); } catch { /**/ } }
		return Math.ceil(text.replace(/\s+/g, ' ').length / 4);
	}

	// ── DOM scanner ───────────────────────────────────────────────
	// Grok's DOM — tries multiple selector patterns for resilience
	const USER_SELECTORS = [
		'.message-row[class*="human"] .message-content',
		'.message-row[class*="user"] .message-content',
		'[data-testid="human-turn"]',
		'[data-message-author-role="user"]',
		'.human-message',
		'.user-message-text',
	];
	const ASST_SELECTORS = [
		'.message-row[class*="bot"] .message-content',
		'.message-row[class*="assistant"] .message-content',
		'[data-testid="assistant-turn"]',
		'[data-message-author-role="assistant"]',
		'.assistant-message',
		'.bot-message-text',
	];

	let scanTimer = null;
	function scheduleScan() { clearTimeout(scanTimer); scanTimer = setTimeout(domScan, 600); }

	function domScan() {
		let totalText = '';
		let userTurns = 0;

		for (const sel of USER_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => { const t = (el.innerText || el.textContent || '').trim(); if (t.length > 1) { totalText += t + '\n\n'; userTurns++; } });
			if (userTurns > 0) break;
		}
		for (const sel of ASST_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => { const t = (el.innerText || el.textContent || '').trim(); if (t.length > 1) totalText += t + '\n\n'; });
			if (totalText.length > 0) break;
		}

		// Wide fallback
		if (!totalText) {
			const main = document.querySelector('main, [role="main"], .conversation, .chat-container');
			if (main) totalText = (main.innerText || '').trim();
		}

		if (!totalText || totalText.length < 5) return;
		const tokens = countText(totalText);
		sessionMsgCount = Math.max(sessionMsgCount, userTurns);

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
	const SESSION_MS     = ALC.CONST.GROK_SESSION_MS;
	let sessionStart     = Date.now();

	const GROK_LIMITS = { 'grok-3':10, 'grok-3-mini':25, 'grok-2':20, default:10 };

	// ── Widget ────────────────────────────────────────────────────
	const widget = new ALC.ui.LimitWidget({
		platform:  'grok',
		onRefresh: () => { domScan(); },
	});
	widget.mount();

	function updateSessionUsage() {
		const limit     = GROK_LIMITS[modelName] || GROK_LIMITS.default;
		const used      = sessionRemaining !== null ? limit - sessionRemaining : sessionMsgCount;
		const pct       = Math.min(100, (used / limit) * 100);
		const resets_at = sessionStart + SESSION_MS;
		if (Date.now() >= resets_at) { sessionStart = Date.now(); sessionMsgCount = 0; }
		widget.setUsage({
			session: { utilization: pct, resets_at, window_start_ms: sessionStart, label: `Daily (${used}/${limit} msgs)` },
		});
	}

	// ── Bridge events ─────────────────────────────────────────────
	ALC.bridge.on('alc:generation_start', () => {
		sessionMsgCount++;
		updateSessionUsage();
		setTimeout(domScan, 2000);
	});
	ALC.bridge.on('alc:model', ({ model }) => {
		if (!model) return;
		modelName = model;
		widget.setTokens({ modelName: formatModelName(model) });
		updateSessionUsage();
	});
	ALC.bridge.on('alc:usage_tokens', ({ total_tokens, prompt_tokens }) => {
		const t = typeof total_tokens === 'number' ? total_tokens : (typeof prompt_tokens === 'number' ? prompt_tokens : null);
		if (t !== null) widget.setTokens({ totalTokens: t, contextLimit: getContextLimit(modelName) });
	});
	ALC.bridge.on('alc:session_info', ({ remaining }) => {
		if (typeof remaining === 'number') { sessionRemaining = remaining; updateSessionUsage(); }
	});
	ALC.bridge.on('alc:rate_limited', ({ message }) => {
		widget.setRateLimit(true, message || 'Grok daily limit reached.');
		setTimeout(() => { widget.setRateLimit(false); sessionMsgCount = 0; sessionRemaining = null; sessionStart = Date.now(); updateSessionUsage(); }, SESSION_MS);
	});

	// ── DOM scan for limit text ───────────────────────────────────
	function checkDomForLimits() {
		const text = document.body?.innerText || '';
		const rem = text.match(/(\d+)\s+messages?\s+remaining/i);
		if (rem) { sessionRemaining = parseInt(rem[1]); updateSessionUsage(); }
		if (/come back in|rate limit/i.test(text)) widget.setRateLimit(true, 'Grok rate limit reached.');
	}

	const domObserver = new MutationObserver(() => { scheduleScan(); checkDomForLimits(); });
	domObserver.observe(document.body, { childList: true, subtree: true });

	const stopUrl = ALC.observeUrlChanges(() => { widget.clearConversation(); scheduleScan(); });
	window.addEventListener('beforeunload', () => { stopUrl(); domObserver.disconnect(); });

	updateSessionUsage();
	setTimeout(domScan, 1500);
	checkDomForLimits();

	function formatModelName(raw) {
		const map = { 'grok-3':'Grok 3', 'grok-3-mini':'Grok 3 Mini', 'grok-2':'Grok 2', 'grok-1':'Grok 1' };
		return map[raw] || raw;
	}
	function getContextLimit(model) {
		const map = { 'grok-3':131072, 'grok-3-mini':131072, 'grok-2':131072 };
		return map[model] || ALC.PLATFORMS.grok.contextLimit;
	}

	setInterval(() => widget.tick(), 1000);
})();
