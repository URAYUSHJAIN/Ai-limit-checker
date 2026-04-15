(() => {
	'use strict';

	// Guard: prevent double-run when both manifest "world":"MAIN" AND
	// legacy <script> injection are used (Firefox fallback)
	if (window.__alcBridge?.claude) return;
	window.__alcBridge = window.__alcBridge || {};
	window.__alcBridge.claude = true;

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
	function toAbsoluteUrl(input) {
		if (typeof input === 'string') return input.startsWith('/') ? `https://claude.ai${input}` : input;
		if (input instanceof URL)     return input.href;
		if (input instanceof Request) return input.url;
		return '';
	}
	function getConversationMeta(url) {
		const m = url.match(/^https:\/\/claude\.ai\/api\/organizations\/([^/]+)\/chat_conversations\/([^/?]+)/);
		return m ? { orgId: m[1], conversationId: m[2] } : null;
	}

	window.fetch = async (...args) => {
		const url  = toAbsoluteUrl(args[0]);
		const opts = args[1] || {};
		if (url && opts.method === 'POST' && (url.includes('/completion') || url.includes('/retry_completion'))) {
			post('alc:generation_start', {});
		}
		const response = await originalFetch.apply(window, args);
		const ct = response.headers.get('content-type') || '';
		if (ct.includes('event-stream')) handleEventStream(response.clone());
		if (url && url.includes('/chat_conversations/') && url.includes('tree=')) {
			const meta = getConversationMeta(url);
			if (meta) handleConversation(meta, response.clone());
		}
		return response;
	};

	async function handleConversation({ orgId, conversationId }, response) {
		try {
			const data = await response.json();
			post('alc:conversation', { orgId, conversationId, data });
		} catch { /* ignore */ }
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
					if (!raw) continue;
					try {
						const json = JSON.parse(raw);
						if (json?.type === 'message_limit' && json.message_limit) {
							post('alc:message_limit', json.message_limit);
						}
					} catch { /* ignore */ }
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
			if (kind === 'usage') {
				const { orgId } = payload;
				if (!orgId) throw new Error('Missing orgId');
				const res  = await originalFetch(`https://claude.ai/api/organizations/${orgId}/usage`, { method: 'GET', credentials: 'include' });
				postResponse(requestId, true, await res.json(), null); return;
			}
			if (kind === 'conversation') {
				const { orgId, conversationId } = payload;
				if (!orgId || !conversationId) throw new Error('Missing orgId/conversationId');
				const url  = `https://claude.ai/api/organizations/${orgId}/chat_conversations/${conversationId}?tree=true&rendering_mode=messages&render_all_tools=true`;
				const res  = await originalFetch(url, { method: 'GET', credentials: 'include' });
				const json = await res.json();
				post('alc:conversation', { orgId, conversationId, data: json });
				postResponse(requestId, true, json, null); return;
			}
			throw new Error(`Unknown kind: ${kind}`);
		} catch (e) { postResponse(requestId, false, null, e?.message || String(e)); }
	});
})();
