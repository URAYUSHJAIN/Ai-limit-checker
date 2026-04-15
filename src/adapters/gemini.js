(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__geminiAdapter) return;
	ALC.__geminiAdapter = true;

	function countText(text) {
		if (!text) return 0;
		const tok = globalThis.GPTTokenizer_o200k_base;
		if (tok?.countTokens) { try { return tok.countTokens(text); } catch { /**/ } }
		return Math.ceil(text.replace(/\s+/g, ' ').length / 4);
	}

	// ── DOM scanner ───────────────────────────────────────────────
	// Gemini's custom elements: <user-query>, <model-response>
	// The selectors below cover current Gemini DOM (as of 2024-2025).
	const USER_SELECTORS = [
		'.query-text',
		'user-query .user-query-text',
		'.user-query-content',
		'[data-message-author-role="user"]',
		'.human-turn p',
	];
	const ASST_SELECTORS = [
		'model-response .markdown',
		'.response-content .markdown',
		'.response-container .response-text',
		'[data-message-author-role="model"]',
		'.model-response-text p',
	];

	let scanTimer = null;
	function scheduleScan() {
		clearTimeout(scanTimer);
		scanTimer = setTimeout(domScan, 600);
	}

	function domScan() {
		let totalText = '';
		let userTurns = 0;
		let asstTurns = 0;

		// Collect user message text
		for (const sel of USER_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => {
				const t = (el.innerText || el.textContent || '').trim();
				if (t && t.length > 1) { totalText += t + '\n\n'; userTurns++; }
			});
			if (userTurns > 0) break;
		}

		// Collect assistant response text
		for (const sel of ASST_SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => {
				const t = (el.innerText || el.textContent || '').trim();
				if (t && t.length > 1) { totalText += t + '\n\n'; asstTurns++; }
			});
			if (asstTurns > 0) break;
		}

		// Wide fallback: just grab ALL text in main content area
		if (!totalText) {
			const mainContent = document.querySelector('main, [role="main"], .conversation-container, .chat-history');
			if (mainContent) {
				totalText = (mainContent.innerText || '').trim();
			}
		}

		if (!totalText || totalText.length < 5) return;
		const tokens = countText(totalText);
		const turns  = Math.max(userTurns, 1);

		sessionMsgCount = Math.max(sessionMsgCount, turns);

		widget.setTokens({
			totalTokens:  tokens,
			messageCount: turns,
			modelName:    modelName ? formatModelName(modelName) : null,
			contextLimit: getContextLimit(modelName),
		});
		updateSessionUsage();
	}

	// ── State ─────────────────────────────────────────────────────
	let modelName       = null;
	let totalTokens     = null;
	let sessionMsgCount = 0;
	const SESSION_MS    = ALC.CONST.GEMINI_SESSION_MS;
	let sessionStart    = Date.now();

	const APPROX_LIMITS = {
		'gemini-2.5-pro':   50,
		'gemini-2.0-flash': 100,
		'gemini-1.5-pro':   50,
		'gemini-1.5-flash': 100,
		default:            50,
	};

	// ── Widget ────────────────────────────────────────────────────
	const widget = new ALC.ui.LimitWidget({
		platform:  'gemini',
		onRefresh: () => { domScan(); },
	});
	widget.mount();

	// ── Session usage ─────────────────────────────────────────────
	function updateSessionUsage() {
		const limit     = APPROX_LIMITS[modelName] || APPROX_LIMITS.default;
		const pct       = Math.min(100, (sessionMsgCount / limit) * 100);
		const resets_at = sessionStart + SESSION_MS;
		if (Date.now() >= resets_at) { sessionStart = Date.now(); sessionMsgCount = 0; }
		widget.setUsage({
			session: {
				utilization:     pct,
				resets_at,
				window_start_ms: sessionStart,
				label:           `Session (${sessionMsgCount} msgs)`,
			},
		});
	}

	// ── Bridge events (bonus when bridge intercepts correctly) ────
	ALC.bridge.on('alc:generation_start', () => {
		sessionMsgCount++;
		updateSessionUsage();
		setTimeout(domScan, 3000); // scan after response likely complete
	});

	ALC.bridge.on('alc:gemini_meta', ({ promptTokens: pt, completionTokens: ct, totalTokens: tt, model }) => {
		if (model) { modelName = model; widget.setTokens({ modelName: formatModelName(model) }); }
		const exact = typeof tt === 'number' ? tt : (typeof pt === 'number' ? pt + (ct || 0) : null);
		if (exact !== null) {
			totalTokens = exact;
			widget.setTokens({ totalTokens: exact, contextLimit: getContextLimit(modelName), modelName: modelName ? formatModelName(modelName) : null });
		}
	});

	ALC.bridge.on('alc:rate_limited', ({ message }) => {
		widget.setRateLimit(true, message || 'Gemini limit reached. Try again later.');
		setTimeout(() => { widget.setRateLimit(false); sessionMsgCount = 0; sessionStart = Date.now(); updateSessionUsage(); }, SESSION_MS);
	});

	// ── DOM observer for Gemini's dynamic rendering ───────────────
	// Gemini uses heavy custom elements — observe aggressively
	const domObserver = new MutationObserver(() => scheduleScan());
	domObserver.observe(document.body, { childList: true, subtree: true });

	// Also check for rate limit text
	function checkForLimitText() {
		const body = document.body?.innerText?.toLowerCase() || '';
		if (body.includes("you've reached") || body.includes('quota exceeded') || body.includes('too many requests')) {
			widget.setRateLimit(true, 'Gemini usage limit reached.');
		}
	}

	const stopObservingUrl = ALC.observeUrlChanges(() => {
		widget.clearConversation();
		totalTokens = null;
		scheduleScan();
	});
	window.addEventListener('beforeunload', () => { stopObservingUrl(); domObserver.disconnect(); });

	updateSessionUsage();
	setTimeout(domScan, 1500);
	setTimeout(checkForLimitText, 2000);

	function formatModelName(raw) {
		const map = { 'gemini-2.5-pro':'Gemini 2.5 Pro', 'gemini-2.0-flash':'Gemini 2.0 Flash', 'gemini-1.5-pro':'Gemini 1.5 Pro', 'gemini-1.5-flash':'Gemini 1.5 Flash' };
		return map[raw] || raw;
	}
	function getContextLimit(model) {
		const map = { 'gemini-2.5-pro':1048576, 'gemini-2.0-flash':1048576, 'gemini-1.5-pro':2097152, 'gemini-1.5-flash':1048576 };
		return map[model] || ALC.PLATFORMS.gemini.contextLimit;
	}

	setInterval(() => widget.tick(), 1000);
})();
