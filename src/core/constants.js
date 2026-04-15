(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.__constants) return;
	ALC.__constants = true;

	// ── Platform Detection ────────────────────────────────────────
	function detectPlatform() {
		const host = window.location.hostname;
		if (host === 'claude.ai' || host.endsWith('.claude.ai')) return 'claude';
		if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) return 'chatgpt';
		if (host === 'grok.com' || host.endsWith('.grok.com')) return 'grok';
		if (host === 'gemini.google.com') return 'gemini';
		if (host === 'perplexity.ai' || host === 'www.perplexity.ai') return 'perplexity';
		return null;
	}

	ALC.PLATFORM = detectPlatform();

	// ── Per-Platform Config ───────────────────────────────────────
	ALC.PLATFORMS = Object.freeze({
		claude: {
			name: 'Claude',
			emoji: '🟠',
			accentHex: '#D97706',
			accentRgb: '217,119,6',
			accentHexDark: '#F59E0B',
			contextLimit: 200_000,
			bridgeScript: 'src/injected/bridge-claude.js',
			bridgeScriptId: 'alc-bridge-claude',
		},
		chatgpt: {
			name: 'ChatGPT',
			emoji: '🟢',
			accentHex: '#10A37F',
			accentRgb: '16,163,127',
			accentHexDark: '#19C37D',
			contextLimit: 128_000,       // GPT-4o default; updated live if detected
			bridgeScript: 'src/injected/bridge-chatgpt.js',
			bridgeScriptId: 'alc-bridge-chatgpt',
		},
		grok: {
			name: 'Grok',
			emoji: '🔵',
			accentHex: '#1D9BF0',
			accentRgb: '29,155,240',
			accentHexDark: '#1D9BF0',
			contextLimit: 131_072,
			bridgeScript: 'src/injected/bridge-grok.js',
			bridgeScriptId: 'alc-bridge-grok',
		},
		gemini: {
			name: 'Gemini',
			emoji: '💎',
			accentHex: '#4285F4',
			accentRgb: '66,133,244',
			accentHexDark: '#5C9EF8',
			contextLimit: 1_000_000,
			bridgeScript: 'src/injected/bridge-gemini.js',
			bridgeScriptId: 'alc-bridge-gemini',
		},
		perplexity: {
			name: 'Perplexity',
			emoji: '🔮',
			accentHex: '#20B2AA',
			accentRgb: '32,178,170',
			accentHexDark: '#2DD4BF',
			contextLimit: 128_000,
			bridgeScript: 'src/injected/bridge-perplexity.js',
			bridgeScriptId: 'alc-bridge-perplexity',
		},
	});

	// ── Shared Constants ──────────────────────────────────────────
	ALC.CONST = Object.freeze({
		CACHE_WINDOW_MS:    5  * 60 * 1000,        // Claude: 5-minute cache window
		GPT_SESSION_MS:     3  * 60 * 60 * 1000,   // ChatGPT: 3-hour session window
		GROK_SESSION_MS:    24 * 60 * 60 * 1000,   // Grok: 24-hour session window
		GEMINI_SESSION_MS:  60 * 60 * 1000,         // Gemini: 1-hour session (free tier)
	});

	ALC.COLORS = Object.freeze({
		RED:   '#ef4444',
		AMBER: '#f59e0b',
		GREEN: '#22c55e',
		WHITE: '#f9fafb',
		DIM:   '#6b7280',
	});
})();
