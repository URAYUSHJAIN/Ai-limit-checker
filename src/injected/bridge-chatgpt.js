(() => {
	'use strict';

	if (window.__alcBridge?.chatgpt) return;
	window.__alcBridge = window.__alcBridge || {};
	window.__alcBridge.chatgpt = true;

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
	function getConversationId(url) {
		const m = url.match(/\/backend-api\/conversation\/([a-f0-9-]+)/);
		return m ? m[1] : null;
	}

	window.fetch = async (...args) => {
		const url  = toUrl(args[0]);
		const opts = args[1] || {};

		if (url?.includes('/backend-api/conversation') && opts.method === 'POST') {
			let model = null;
			try { model = JSON.parse(opts.body)?.model || null; } catch { /* */ }
			post('alc:generation_start', { model });
		}

		const response = await originalFetch.apply(window, args);
		const ct = response.headers.get('content-type') || '';

		if (ct.includes('event-stream') && url?.includes('/backend-api/')) {
			handleEventStream(response.clone());
		}
		if (url && getConversationId(url) && opts.method !== 'POST') {
			handleConversationResponse(response.clone(), url);
		}
		if (response.status === 429) {
			response.clone().json()
				.then(j => post('alc:rate_limited', { message: j?.detail || 'Rate limit reached' }))
				.catch(() => post('alc:rate_limited', { message: 'Rate limit reached' }));
		}
		return response;
	};

	async function handleConversationResponse(response, url) {
		try {
			const data = await response.json();
			if (data?.mapping) {
				const messages = Object.values(data.mapping)
					.filter(n => n?.message?.content?.parts)
					.map(n => n.message);
				post('alc:conversation', { conversationId: getConversationId(url), messages });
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
						if (json?.error?.code === 'rate_limit_exceeded') {
							post('alc:rate_limited', { message: json.error.message || 'Rate limited' });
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
			if (kind === 'conversation') {
				const { conversationId } = payload;
				if (!conversationId) throw new Error('Missing conversationId');
				const res  = await originalFetch(`https://chatgpt.com/backend-api/conversation/${conversationId}`, { method: 'GET', credentials: 'include' });
				const json = await res.json();
				const messages = Object.values(json?.mapping || {}).filter(n => n?.message?.content?.parts).map(n => n.message);
				post('alc:conversation', { conversationId, messages });
				postResponse(requestId, true, json, null); return;
			}
			postResponse(requestId, true, { note: 'not_implemented' }, null);
		} catch (e) { postResponse(requestId, false, null, e?.message || String(e)); }
	});
})();
