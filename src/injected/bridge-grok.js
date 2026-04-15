(() => {
	'use strict';

	if (window.__alcBridge?.grok) return;
	window.__alcBridge = window.__alcBridge || {};
	window.__alcBridge.grok = true;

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

	// ── Fetch intercept ───────────────────────────────────────────
	window.fetch = async (...args) => {
		const url  = toUrl(args[0]);
		const opts = args[1] || {};

		if (opts.method === 'POST' && url?.includes('/api/')) {
			post('alc:generation_start', {});

			// Try to read model from body
			try {
				const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
				if (body?.model) post('alc:model', { model: body.model });
			} catch { /* */ }
		}

		const response = await originalFetch.apply(window, args);

		const ct = response.headers.get('content-type') || '';

		if (ct.includes('event-stream') || ct.includes('text/event-stream')) {
			handleEventStream(response.clone());
		} else if (ct.includes('application/json') && url?.includes('/api/')) {
			handleJsonResponse(response.clone(), url);
		}

		// Rate limit
		if (response.status === 429) {
			response.clone().text().then(t => {
				post('alc:rate_limited', { message: 'You\'ve reached your Grok message limit. Check back later.' });
			}).catch(() => post('alc:rate_limited', { message: 'Rate limit reached' }));
		}

		return response;
	};

	async function handleJsonResponse(response, url) {
		try {
			const json = await response.json();

			// Conversation data
			if (json?.conversation || json?.messages) {
				const messages = json.conversation?.messages || json.messages || [];
				post('alc:conversation', { messages });
			}

			// Rate limit info
			if (json?.rateLimit || json?.remaining !== undefined) {
				post('alc:session_info', {
					remaining:    json.remaining ?? null,
					resetAt:      json.resetAt ?? json.reset_at ?? null,
					windowMs:     json.windowMs ?? 24 * 60 * 60 * 1000,
				});
			}
		} catch { /* */ }
	}

	async function handleEventStream(response) {
		try {
			const reader  = response.body?.getReader?.();
			if (!reader) return;
			const decoder = new TextDecoder();
			let buffer = '';

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split(/\r\n|\r|\n/);
				buffer = lines.pop() || '';
				for (const line of lines) {
					if (!line.startsWith('data:')) continue;
					const raw = line.slice(5).trim();
					if (!raw || raw === '[DONE]') continue;
					try {
						const json = JSON.parse(raw);

						// Usage / token info
						if (json?.usage) {
							post('alc:usage_tokens', {
								total_tokens:      json.usage.total_tokens,
								prompt_tokens:     json.usage.prompt_tokens,
								completion_tokens: json.usage.completion_tokens,
							});
						}

						// Model
						if (json?.model) post('alc:model', { model: json.model });

						// Rate limit embedded
						if (json?.rateLimitRemaining !== undefined) {
							post('alc:session_info', { remaining: json.rateLimitRemaining });
						}
					} catch { /* */ }
				}
			}
		} catch { /* best-effort */ }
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
