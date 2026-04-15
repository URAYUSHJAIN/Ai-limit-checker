(() => {
	'use strict';

	if (window.__alcBridge?.perplexity) return;
	window.__alcBridge = window.__alcBridge || {};
	window.__alcBridge.perplexity = true;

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

	function post(type, payload) { window.postMessage({ alc: ALC_MARKER, type, payload }, '*'); }
	function postResponse(requestId, ok, payload, error) {
		window.postMessage({ alc: ALC_MARKER, type: 'alc:response', requestId, ok, payload, error }, '*');
	}
	function toUrl(input) {
		if (typeof input === 'string') return input;
		if (input instanceof URL)     return input.href;
		if (input instanceof Request) return input.url;
		return '';
	}

	window.fetch = async (...args) => {
		const url  = toUrl(args[0]);
		const opts = args[1] || {};

		// Perplexity query endpoints
		const isQuery = url && (
			url.includes('/api/v1/perplexity') ||
			url.includes('/rest/default/perplexity') ||
			url.includes('/socket.io') ||
			(opts.method === 'POST' && url.includes('perplexity.ai'))
		);

		if (isQuery && opts.method === 'POST') {
			post('alc:generation_start', {});
			// Try to extract model from body
			try {
				const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
				if (body?.model_preference || body?.model) {
					post('alc:model', { model: body.model_preference || body.model });
				}
			} catch { /* */ }
		}

		const response = await originalFetch.apply(window, args);
		const ct = response.headers.get('content-type') || '';

		if (ct.includes('event-stream') || ct.includes('text/event-stream')) {
			handleEventStream(response.clone());
		} else if (ct.includes('application/json') && url?.includes('perplexity.ai')) {
			handleJsonResponse(response.clone());
		}

		if (response.status === 429 || response.status === 503) {
			post('alc:rate_limited', { message: 'You\'ve reached your Perplexity search limit. Upgrade for more.' });
		}
		return response;
	};

	async function handleJsonResponse(response) {
		try {
			const json = await response.json();
			// Perplexity sometimes returns usage in response
			if (json?.usage || json?.input_tokens !== undefined) {
				post('alc:usage_tokens', {
					prompt_tokens:     json.usage?.input_tokens  ?? json.input_tokens  ?? 0,
					completion_tokens: json.usage?.output_tokens ?? json.output_tokens ?? 0,
					total_tokens:      json.usage?.total_tokens  ?? (json.input_tokens + json.output_tokens) ?? 0,
				});
			}
			// Rate limit info
			if (json?.rate_limit || json?.remaining_searches !== undefined) {
				post('alc:session_info', {
					remaining: json.remaining_searches ?? null,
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
						if (json?.model) post('alc:model', { model: json.model });
						if (json?.usage) post('alc:usage_tokens', json.usage);
						// Perplexity often sends status in SSE
						if (json?.status === 'rate_limited' || json?.is_rate_limited) {
							post('alc:rate_limited', { message: 'Perplexity rate limit reached.' });
						}
					} catch { /* */ }
				}
			}
		} catch { /* best-effort */ }
	}

	window.addEventListener('message', async (event) => {
		if (event.source !== window) return;
		const data = event.data;
		if (!data || data.alc !== ALC_MARKER || data.type !== 'alc:request') return;
		const { requestId, kind, payload } = data;
		try {
			if (kind === 'hash') {
				const text = typeof payload?.text === 'string' ? payload.text : '';
				if (!text || !crypto?.subtle?.digest) { postResponse(requestId, false, null, 'Hash unavailable'); return; }
				const buf  = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
				const hash = Array.from(new Uint8Array(buf).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
				postResponse(requestId, true, { hash }, null); return;
			}
			postResponse(requestId, true, { note: 'not_implemented' }, null);
		} catch (e) { postResponse(requestId, false, null, e?.message || String(e)); }
	});
})();
