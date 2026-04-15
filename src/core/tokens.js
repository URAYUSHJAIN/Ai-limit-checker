(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.tokens) return;

	const ROOT_MESSAGE_ID = '00000000-0000-4000-8000-000000000000';

	// ── Tokenizer access ──────────────────────────────────────────
	function getTokenizer() {
		return globalThis.GPTTokenizer_o200k_base || null;
	}

	function countTokens(text) {
		if (!text) return 0;
		const tok = getTokenizer();
		if (!tok?.countTokens) {
			// Rough fallback: ~4 chars per token
			return Math.ceil(text.length / 4);
		}
		try { return tok.countTokens(text); } catch { return 0; }
	}

	// ── Claude conversation helpers ───────────────────────────────
	function stableStringify(value) {
		const seen = new WeakSet();
		const normalize = (v) => {
			if (v === null || typeof v !== 'object') return v;
			if (seen.has(v)) return '[Circular]';
			seen.add(v);
			if (Array.isArray(v)) return v.map(normalize);
			const out = {};
			for (const key of Object.keys(v).sort()) out[key] = normalize(v[key]);
			return out;
		};
		try { return JSON.stringify(normalize(value)); } catch { return ''; }
	}

	function buildClaudeTrunk(conversation) {
		const messages = Array.isArray(conversation?.chat_messages) ? conversation.chat_messages : [];
		const byId = new Map();
		for (const msg of messages) {
			if (msg?.uuid) byId.set(msg.uuid, msg);
		}
		const leaf = conversation?.current_leaf_message_uuid;
		if (!leaf) return [];

		const trunk = [];
		let currentId = leaf;
		while (currentId && currentId !== ROOT_MESSAGE_ID) {
			const msg = byId.get(currentId);
			if (!msg) break;
			trunk.push(msg);
			currentId = msg.parent_message_uuid;
		}
		trunk.reverse();
		return trunk;
	}

	function isCountableClaudeContent(item) {
		if (!item || typeof item !== 'object') return false;
		if (typeof item.type !== 'string') return false;
		if (['thinking', 'redacted_thinking', 'image', 'document'].includes(item.type)) return false;
		return true;
	}

	function stringifyClaudeContent(item) {
		if (!isCountableClaudeContent(item)) return '';
		if (item.type === 'text' && typeof item.text === 'string') return item.text;
		if (item.type === 'tool_use')    return stableStringify({ id: item.id, name: item.name, input: item.input });
		if (item.type === 'tool_result') return stableStringify({ tool_use_id: item.tool_use_id, is_error: item.is_error, content: item.content });
		const minimal = {};
		if (typeof item.text    === 'string') minimal.text    = item.text;
		if (typeof item.title   === 'string') minimal.title   = item.title;
		if (typeof item.url     === 'string') minimal.url     = item.url;
		if (typeof item.content === 'string') minimal.content = item.content;
		if (Array.isArray(item.content))       minimal.content = item.content;
		return Object.keys(minimal).length ? stableStringify(minimal) : '';
	}

	function stringifyClaudeMessage(message) {
		const parts = [];
		const content = Array.isArray(message?.content) ? message.content : [];
		for (const item of content) {
			const s = stringifyClaudeContent(item);
			if (s) parts.push(s);
		}
		const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
		for (const a of attachments) {
			if (typeof a?.extracted_content === 'string' && a.extracted_content) parts.push(a.extracted_content);
		}
		return parts.join('\n');
	}

	// ── Generic message text extractor ───────────────────────────
	// Used by ChatGPT, Grok, Gemini where message format varies.
	function extractMessageText(message) {
		// ChatGPT format: message.content.parts = [string]
		if (Array.isArray(message?.content?.parts)) {
			return message.content.parts.filter(p => typeof p === 'string').join('\n');
		}
		// String content directly
		if (typeof message?.content === 'string') return message.content;
		// Array of blocks (Grok / Gemini may use this)
		if (Array.isArray(message?.content)) {
			return message.content.map(b => {
				if (typeof b === 'string') return b;
				if (typeof b?.text === 'string') return b.text;
				return '';
			}).filter(Boolean).join('\n');
		}
		// message.text fallback
		if (typeof message?.text === 'string') return message.text;
		return '';
	}

	// ── Hash for cache key ────────────────────────────────────────
	async function hashString(str) {
		if (!ALC.bridge?.requestHash) return null;
		try {
			const res = await ALC.bridge.requestHash(str);
			if (res?.hash) return res.hash;
		} catch { /* no fallback */ }
		return null;
	}

	async function fingerprint(text) {
		if (!text) return null;
		const hash = await hashString(text);
		if (!hash) return null;
		return `${text.length}:${hash}`;
	}

	// ── Token Cache ───────────────────────────────────────────────
	class TokenCache {
		constructor() { this._map = new Map(); }

		async getMsgTokens(id, text) {
			const fp = await fingerprint(text);
			if (!fp) return countTokens(text);
			const cached = this._map.get(id);
			if (cached && cached.fp === fp) return cached.tokens;
			const tokens = countTokens(text);
			this._map.set(id, { fp, tokens });
			return tokens;
		}

		pruneToIds(keepIds) {
			const keep = new Set(keepIds);
			for (const id of this._map.keys()) {
				if (!keep.has(id)) this._map.delete(id);
			}
		}
	}

	const tokenCache = new TokenCache();

	// ── Claude conversation metrics ────────────────────────────────
	async function computeClaudeMetrics(conversation) {
		const trunk   = buildClaudeTrunk(conversation);
		const trunkIds = trunk.map(m => m.uuid).filter(Boolean);
		tokenCache.pruneToIds(trunkIds);

		let totalTokens    = 0;
		let lastAssistantMs = null;

		for (const msg of trunk) {
			if (msg?.sender === 'assistant' && msg?.created_at) {
				const ms = Date.parse(msg.created_at);
				if (!lastAssistantMs || ms > lastAssistantMs) lastAssistantMs = ms;
			}
			const text   = stringifyClaudeMessage(msg);
			const tokens = msg?.uuid
				? await tokenCache.getMsgTokens(msg.uuid, text)
				: countTokens(text);
			totalTokens += tokens;
		}

		return {
			messageCount: trunk.length,
			totalTokens,
			lastAssistantMs,
			cachedUntil: lastAssistantMs ? lastAssistantMs + ALC.CONST.CACHE_WINDOW_MS : null,
		};
	}

	// ── Generic (ChatGPT / Grok / Gemini) message list counter ───
	async function computeGenericMetrics(messages, idField = 'id') {
		if (!Array.isArray(messages)) return { messageCount: 0, totalTokens: 0 };

		const ids = messages.map(m => m?.[idField]).filter(Boolean);
		tokenCache.pruneToIds(ids);

		let totalTokens = 0;
		for (const msg of messages) {
			const text   = extractMessageText(msg);
			const tokens = msg?.[idField]
				? await tokenCache.getMsgTokens(msg[idField], text)
				: countTokens(text);
			totalTokens += tokens;
		}

		return { messageCount: messages.length, totalTokens };
	}

	// ── Exports ───────────────────────────────────────────────────
	ALC.tokens = {
		countTokens,
		computeClaudeMetrics,
		computeGenericMetrics,
		extractMessageText,
	};
})();
