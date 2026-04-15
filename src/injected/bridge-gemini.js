(() => {
	'use strict';

	if (window.__alcBridge?.gemini) return;
	window.__alcBridge = window.__alcBridge || {};
	window.__alcBridge.gemini = true;

	const ALC_MARKER = 'AILimitChecker';
	const originalFetch = window.fetch;

	const origPush    = history.pushState.bind(history);
	const origReplace = history.replaceState.bind(history);

	history.pushState = function (...args) {
		const r = origPush(...args);
		window.dispatchEvent(new CustomEvent('alc:urlchange'));
		return r;
	};
	history.replaceState = function (...args) {
		const r = origReplace(...args);
		window.dispatchEvent(new CustomEvent('alc:urlchange'));
		return r;
	};

	function post(type, payload) {
		window.postMessage({ alc: ALC_MARKER, type, payload }, '*');
	}
	function postResponse(requestId, ok, payload, error) {
		window.postMessage({ alc: ALC_MARKER, type: 'alc:response', requestId, ok, payload, error }, '*');
	}
	function toUrl(input) {
		if (typeof input === 'string') return input;
		if (input instanceof URL)     return input.href;
		if (input instanceof Request) return input.url;
		return '';
	}

	// Gemini uses multipart/mixed or application/json responses for streaming
	// The main endpoint: /_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate
	const GEMINI_STREAM_URL = 'StreamGenerate';
	const GEMINI_HISTORY_URL = 'GetConversation';

	// ── Fetch intercept ───────────────────────────────────────────
	window.fetch = async (...args) => {
		const url  = toUrl(args[0]);
		const opts = args[1] || {};

		if (url?.includes(GEMINI_STREAM_URL)) {
			post('alc:generation_start', {});
		}

		const response = await originalFetch.apply(window, args);

		const ct = response.headers.get('content-type') || '';

		if (url?.includes(GEMINI_STREAM_URL)) {
			handleGeminiStream(response.clone());
		}

		if (url?.includes(GEMINI_HISTORY_URL)) {
			handleGeminiHistory(response.clone());
		}

		// Rate limit
		if (response.status === 429 || response.status === 503) {
			post('alc:rate_limited', { message: 'You\'ve reached your Gemini usage limit. Try again later.' });
		}

		return response;
	};

	// Gemini streams are wrapped JSON arrays, often multiple frames
	// Format: ")]}'\n[[...]]" sections separated by newlines
	async function handleGeminiStream(response) {
		try {
			const reader  = response.body?.getReader?.();
			if (!reader) return;
			const decoder = new TextDecoder();
			let fullText  = '';

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				fullText += decoder.decode(value, { stream: true });
			}

			// Parse Gemini's wrapped JSON format
			// Each chunk starts with ")]}'\n" or is a raw JSON array
			const chunks = fullText.split(/\)]\}'\n?/);
			for (const chunk of chunks) {
				const trimmed = chunk.trim();
				if (!trimmed || trimmed === '\n') continue;
				try {
					const arr = JSON.parse(trimmed);
					// Gemini response is an array of arrays; drill down to find metadata
					const meta = extractGeminiMeta(arr);
					if (meta) post('alc:gemini_meta', meta);
				} catch { /* */ }
			}
		} catch { /* best-effort */ }
	}

	function extractGeminiMeta(arr) {
		// Walk the nested array looking for token count objects
		// Gemini embeds tokenCount / usageMetadata in the response
		const result = {};
		const walk = (node) => {
			if (!node || typeof node !== 'object') return;
			if (Array.isArray(node)) { node.forEach(walk); return; }
			// usageMetadata form
			if (typeof node.promptTokenCount === 'number') result.promptTokens = node.promptTokenCount;
			if (typeof node.candidatesTokenCount === 'number') result.completionTokens = node.candidatesTokenCount;
			if (typeof node.totalTokenCount === 'number') result.totalTokens = node.totalTokenCount;
			// Model name
			if (typeof node.modelVersion === 'string') result.model = node.modelVersion;
			Object.values(node).forEach(walk);
		};
		walk(arr);
		return Object.keys(result).length ? result : null;
	}

	async function handleGeminiHistory(response) {
		try {
			const text = await response.text();
			// Strip Gemini's XSSI prefix: )]}'\n
			const clean = text.replace(/^\)\]\}'\n/, '').trim();
			const json  = JSON.parse(clean);
			// Gemini conversation history
			const messages = extractGeminiMessages(json);
			if (messages.length) post('alc:conversation', { messages });
		} catch { /* */ }
	}

	function extractGeminiMessages(json) {
		const msgs = [];
		const walk = (node) => {
			if (!node || typeof node !== 'object') return;
			if (Array.isArray(node)) { node.forEach(walk); return; }
			// Message-like objects have 'text' and 'author' fields (0=user, 1=model)
			if (typeof node.text === 'string' && node.text.length > 0) {
				msgs.push({ text: node.text, role: node.author === '0' ? 'user' : 'model' });
				return;
			}
			Object.values(node).forEach(walk);
		};
		walk(json);
		return msgs;
	}

	// ── Request listener ──────────────────────────────────────────
	window.addEventListener('message', async (event) => {
		if (event.source !== window) return;
		const data = event.data;
		if (!data || data.alc !== ALC_MARKER || data.type !== 'alc:request') return;

		const { requestId, kind, payload } = data;
		try {
			if (kind === 'hash') {
				const text = typeof payload?.text === 'string' ? payload.text : '';
				if (!text || !crypto?.subtle?.digest) {
					postResponse(requestId, false, null, 'Hash unavailable'); return;
				}
				const buf  = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
				const hash = Array.from(new Uint8Array(buf).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
				postResponse(requestId, true, { hash }, null);
				return;
			}
			throw new Error(`Unknown kind: ${kind}`);
		} catch (e) {
			postResponse(requestId, false, null, e?.message || String(e));
		}
	});
})();
