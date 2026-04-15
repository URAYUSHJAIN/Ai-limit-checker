(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__chatgptAdapter) return;
	ALC.__chatgptAdapter = true;

	// ── Inline token counter (no tokenizer dependency) ────────────
	function countText(text) {
		if (!text) return 0;
		const tok = globalThis.GPTTokenizer_o200k_base;
		if (tok?.countTokens) { try { return tok.countTokens(text); } catch { /**/ } }
		return Math.ceil(text.replace(/\s+/g, ' ').length / 4); // rough fallback
	}

	// ── DOM-based conversation scanner ────────────────────────────
	// ChatGPT renders messages as articles with data-message-author-role attributes.
	// We read all visible text in the conversation and count tokens.
	const SELECTORS = [
		// Primary (2024-2025 ChatGPT DOM)
		'[data-message-author-role]',
		// Fallback 1
		'article[data-testid^="conversation-turn"]',
		// Fallback 2
		'main .group',
	];

	let scanTimer = null;
	function scheduleScan() {
		clearTimeout(scanTimer);
		scanTimer = setTimeout(domScan, 600);
	}

	function domScan() {
		let totalText = '';
		let userTurns = 0;

		// Try each selector until we get results
		for (const sel of SELECTORS) {
			const els = document.querySelectorAll(sel);
			if (!els.length) continue;
			els.forEach(el => {
				const role = el.getAttribute('data-message-author-role') || '';
				const text = (el.innerText || el.textContent || '').trim();
				if (!text || text.length < 2) return;
				totalText += text + '\n\n';
				if (role === 'user' || el.querySelector('[data-message-author-role="user"]')) {
					userTurns++;
				}
			});
			if (totalText.length > 0) break;
		}

		if (!totalText) return;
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
	let conversationId  = null;
	let modelName       = null;
	const SESSION_MS    = ALC.CONST.GPT_SESSION_MS;
	let sessionStart    = Date.now();
	let sessionMsgCount = 0;

	const APPROX_LIMITS = {
		'gpt-4o':       40,
		'gpt-4o-mini':  9999,
		'o1':           20,
		'o1-mini':      50,
		'o3-mini':      50,
		'o3':           20,
		default:        40,
	};

	// ── Widget ────────────────────────────────────────────────────
	const widget = new ALC.ui.LimitWidget({
		platform:  'chatgpt',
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

	// ── Bridge events (bonus accuracy when bridge works) ──────────
	ALC.bridge.on('alc:generation_start', ({ model } = {}) => {
		if (model) modelName = model;
		sessionMsgCount++;
		updateSessionUsage();
		// Trigger a DOM scan after 2 seconds when response likely completed
		setTimeout(domScan, 2000);
	});

	ALC.bridge.on('alc:model', ({ model }) => {
		if (!model) return;
		modelName = model;
		widget.setTokens({ modelName: formatModelName(model), contextLimit: getContextLimit(model) });
		updateSessionUsage();
	});

	ALC.bridge.on('alc:usage_tokens', ({ prompt_tokens, completion_tokens, total_tokens }) => {
		// If we get real token data from API, use it (overrides DOM estimate)
		const t = typeof total_tokens === 'number' ? total_tokens
		        : typeof prompt_tokens === 'number' ? prompt_tokens + (completion_tokens || 0)
		        : null;
		if (t !== null) {
			widget.setTokens({
				totalTokens:  t,
				contextLimit: getContextLimit(modelName),
				modelName:    modelName ? formatModelName(modelName) : null,
			});
		}
	});

	ALC.bridge.on('alc:rate_limited', ({ message }) => {
		widget.setRateLimit(true, message || 'ChatGPT rate limit reached. Try again later.');
		setTimeout(() => {
			widget.setRateLimit(false);
			sessionMsgCount = 0;
			sessionStart    = Date.now();
			updateSessionUsage();
		}, SESSION_MS);
	});

	// ── URL change ────────────────────────────────────────────────
	function handleUrlChange() {
		const m = window.location.pathname.match(/^\/c\/([^/?]+)/);
		const newId = m ? m[1] : null;
		if (newId !== conversationId) {
			conversationId  = newId;
			if (!conversationId) widget.clearConversation();
		}
		scheduleScan();
	}

	// ── DOM observer ──────────────────────────────────────────────
	const domObserver = new MutationObserver(() => scheduleScan());
	domObserver.observe(document.body, { childList: true, subtree: true });

	const stopObservingUrl = ALC.observeUrlChanges(handleUrlChange);
	window.addEventListener('beforeunload', () => {
		stopObservingUrl();
		domObserver.disconnect();
	});

	handleUrlChange();
	updateSessionUsage();
	// Initial scan after page settles
	setTimeout(domScan, 1500);

	// ── Helpers ───────────────────────────────────────────────────
	function formatModelName(raw) {
		const map = { 'gpt-4o':'GPT-4o', 'gpt-4o-mini':'GPT-4o mini', 'gpt-4-turbo':'GPT-4 Turbo', 'gpt-4':'GPT-4', 'gpt-3.5-turbo':'GPT-3.5', 'o1':'o1', 'o1-mini':'o1-mini', 'o3-mini':'o3-mini', 'o3':'o3' };
		return map[raw] || raw;
	}
	function getContextLimit(model) {
		const map = { 'gpt-4o':128000, 'gpt-4o-mini':128000, 'gpt-4-turbo':128000, 'gpt-4':8192, 'gpt-3.5-turbo':16385, 'o1':200000, 'o1-mini':128000, 'o3-mini':200000, 'o3':200000 };
		return map[model] || ALC.PLATFORMS.chatgpt.contextLimit;
	}

	setInterval(() => widget.tick(), 1000);
})();
