(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__claudeAdapter) return;
	ALC.__claudeAdapter = true;

	// ── Helpers ───────────────────────────────────────────────────
	function getConversationId() {
		const m = window.location.pathname.match(/\/chat\/([^/?]+)/);
		return m ? m[1] : null;
	}

	function getOrgIdFromCookie() {
		try {
			return document.cookie.split('; ')
				.find(r => r.startsWith('lastActiveOrg='))
				?.split('=')[1] || null;
		} catch { return null; }
	}

	function parseUsageEndpoint(raw) {
		if (!raw || typeof raw !== 'object') return null;
		const normalize = (w, hours) => {
			if (!w || typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization)) return null;
			const util     = Math.max(0, Math.min(100, w.utilization));
			const resets_at = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : null;
			return { utilization: util, resets_at, window_start_ms: resets_at ? resets_at - hours * 3_600_000 : null };
		};
		const fiveHour  = normalize(raw.five_hour,  5);
		const sevenDay  = normalize(raw.seven_day,  24 * 7);
		if (!fiveHour && !sevenDay) return null;
		return { session: fiveHour, weekly: sevenDay };
	}

	function parseUsageSSE(raw) {
		if (!raw?.windows || typeof raw.windows !== 'object') return null;
		const normalize = (w, hours) => {
			if (!w || typeof w?.utilization !== 'number' || !Number.isFinite(w.utilization)) return null;
			const util     = Math.max(0, Math.min(100, w.utilization * 100));
			const resets_at = typeof w.resets_at === 'number' && Number.isFinite(w.resets_at)
				? w.resets_at * 1000 : null;
			return { utilization: util, resets_at, window_start_ms: resets_at ? resets_at - hours * 3_600_000 : null };
		};
		const fiveHour = normalize(raw.windows['5h'],  5);
		const sevenDay = normalize(raw.windows['7d'],  24 * 7);
		if (!fiveHour && !sevenDay) return null;
		return { session: fiveHour, weekly: sevenDay };
	}

	// ── State ─────────────────────────────────────────────────────
	let conversationId  = null;
	let orgId           = null;
	let usageState      = null;
	let lastUsageSseMs  = 0;
	let lastUsageAnyMs  = 0;
	let fetchInFlight   = false;
	const rolloverHandled = { session: null, weekly: null };

	// ── Widget ────────────────────────────────────────────────────
	const widget = new ALC.ui.LimitWidget({
		platform:  'claude',
		onRefresh: async () => { await refreshUsage(); },
	});
	widget.mount();

	const bridgeReady = ALC.injectBridgeOnce();

	// ── Usage refresh ─────────────────────────────────────────────
	async function refreshUsage() {
		await bridgeReady;
		const oid = orgId || getOrgIdFromCookie();
		if (!oid) return;
		orgId = oid;
		if (fetchInFlight) return;
		fetchInFlight = true;
		try {
			const raw    = await ALC.bridge.requestUsage({ orgId: oid });
			const parsed = parseUsageEndpoint(raw);
			if (parsed) applyUsage(parsed, 'fetch');
		} catch { /* ignore */ } finally {
			fetchInFlight = false;
		}
	}

	function applyUsage(parsed, source) {
		if (!parsed) return;
		usageState   = parsed;
		lastUsageAnyMs = Date.now();
		if (source === 'sse') lastUsageSseMs = Date.now();
		widget.setUsage({ session: parsed.session, weekly: parsed.weekly });
	}

	// ── Conversation refresh ──────────────────────────────────────
	async function refreshConversation() {
		await bridgeReady;
		if (!conversationId) { widget.clearConversation(); return; }
		const oid = orgId || getOrgIdFromCookie();
		if (!oid) return;
		orgId = oid;
		try {
			await ALC.bridge.requestConversation({ orgId: oid, conversationId });
		} catch { /* ignore */ }
	}

	// ── Bridge events ─────────────────────────────────────────────
	ALC.bridge.on('alc:generation_start', () => {
		if (conversationId) widget.setTokens({ pendingCache: true });
	});

	ALC.bridge.on('alc:conversation', async ({ orgId: oid, conversationId: cid, data }) => {
		if (!cid || cid !== conversationId) return;
		if (oid) orgId = oid;
		if (!data) return;
		const metrics = await ALC.tokens.computeClaudeMetrics(data);
		widget.setTokens({
			totalTokens:  metrics.totalTokens,
			cachedUntil:  metrics.cachedUntil,
			pendingCache: false,
			messageCount: metrics.messageCount,
		});
	});

	ALC.bridge.on('alc:message_limit', (raw) => {
		const parsed = parseUsageSSE(raw);
		if (parsed) applyUsage(parsed, 'sse');
	});

	// ── URL change ────────────────────────────────────────────────
	async function handleUrlChange() {
		conversationId = getConversationId();
		if (orgId === null) orgId = getOrgIdFromCookie();

		if (!conversationId) {
			widget.clearConversation();
		} else {
			await refreshConversation();
		}
		if (!usageState) await refreshUsage();
	}

	const stopObserving = ALC.observeUrlChanges(handleUrlChange);
	window.addEventListener('beforeunload', stopObserving);
	handleUrlChange();

	// ── Tick (1 Hz) ───────────────────────────────────────────────
	setInterval(() => {
		widget.tick();

		const now = Date.now();
		const ONE_HOUR = 3_600_000;

		// Auto-refresh when a window resets
		const s = usageState?.session;
		const w = usageState?.weekly;
		if (s?.resets_at && now >= s.resets_at && rolloverHandled.session !== s.resets_at) {
			rolloverHandled.session = s.resets_at;
			refreshUsage();
		}
		if (w?.resets_at && now >= w.resets_at && rolloverHandled.weekly !== w.resets_at) {
			rolloverHandled.weekly = w.resets_at;
			refreshUsage();
		}

		// Hourly safety refresh if SSE is stale
		if (!document.hidden && (now - lastUsageSseMs) > ONE_HOUR && (now - lastUsageAnyMs) > ONE_HOUR) {
			refreshUsage();
		}
	}, 1000);
})();
