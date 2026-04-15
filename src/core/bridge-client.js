(() => {
	'use strict';

	const ALC = (globalThis.AILimitChecker = globalThis.AILimitChecker || {});
	if (ALC.bridge) return;

	// ── Helpers ───────────────────────────────────────────────────
	function getRuntime() {
		return globalThis.browser?.runtime || globalThis.chrome?.runtime || null;
	}

	function makeRequestId() {
		return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
	}

	// ── BridgeClient ──────────────────────────────────────────────
	// Handles postMessage communication between content scripts and
	// the injected bridge that runs in the page world (has fetch access).
	class BridgeClient {
		constructor() {
			this._pending   = new Map(); // requestId → { resolve, reject, timeoutId }
			this._listeners = new Map(); // event type → Set<fn>

			window.addEventListener('message', (event) => {
				if (event.source !== window) return;
				const data = event.data;
				if (!data || data.alc !== 'AILimitChecker') return;

				if (data.type === 'alc:response') {
					const { requestId, ok, payload, error } = data;
					const pending = this._pending.get(requestId);
					if (!pending) return;
					this._pending.delete(requestId);
					clearTimeout(pending.timeoutId);
					if (ok) pending.resolve(payload);
					else    pending.reject(new Error(error || 'Bridge request failed'));
					return;
				}

				// Broadcast events to registered listeners
				this._emit(data.type, data.payload);
			});
		}

		_emit(type, payload) {
			const listeners = this._listeners.get(type);
			if (!listeners) return;
			for (const fn of listeners) {
				try { fn(payload); } catch { /* ignore */ }
			}
		}

		/** Subscribe to an event emitted by the bridge. Returns unsubscribe fn. */
		on(type, fn) {
			if (!this._listeners.has(type)) this._listeners.set(type, new Set());
			this._listeners.get(type).add(fn);
			return () => this._listeners.get(type)?.delete(fn);
		}

		/** Send a request to the bridge and await its response. */
		request(kind, payload, { timeoutMs = 15000 } = {}) {
			const requestId = makeRequestId();
			return new Promise((resolve, reject) => {
				const timeoutId = setTimeout(() => {
					this._pending.delete(requestId);
					reject(new Error(`Bridge timeout (${kind})`));
				}, timeoutMs);

				this._pending.set(requestId, { resolve, reject, timeoutId });
				window.postMessage(
					{ alc: 'AILimitChecker', type: 'alc:request', requestId, kind, payload },
					'*'
				);
			});
		}

		// ── Typed request helpers ──────────────────────────────────
		requestUsage(args) {
			return this.request('usage', args, { timeoutMs: 15000 });
		}
		requestConversation(args) {
			return this.request('conversation', args, { timeoutMs: 20000 });
		}
		requestHash(text) {
			return this.request('hash', { text }, { timeoutMs: 5000 });
		}
	}

	// ── Bridge Injection ──────────────────────────────────────────
	let _bridgeReadyPromise = null;

	function injectBridgeOnce() {
		if (_bridgeReadyPromise) return _bridgeReadyPromise;

		const runtime = getRuntime();
		if (!runtime) return Promise.resolve(false);

		const platformCfg = ALC.PLATFORMS?.[ALC.PLATFORM];
		if (!platformCfg) return Promise.resolve(false);

		const { bridgeScriptId, bridgeScript } = platformCfg;

		if (document.getElementById(bridgeScriptId)) {
			_bridgeReadyPromise = Promise.resolve(true);
			return _bridgeReadyPromise;
		}

		_bridgeReadyPromise = new Promise((resolve) => {
			const script = document.createElement('script');
			script.id     = bridgeScriptId;
			script.src    = runtime.getURL(bridgeScript);
			script.onload  = () => resolve(true);
			script.onerror = () => resolve(false);
			(document.head || document.documentElement).appendChild(script);
		});

		return _bridgeReadyPromise;
	}

	// ── Utility: wait for a DOM element ──────────────────────────
	function waitForElement(selector, timeoutMs, root = document) {
		return new Promise((resolve) => {
			const existing = root.querySelector(selector);
			if (existing) { resolve(existing); return; }

			let timeoutId;
			const observer = new MutationObserver(() => {
				const el = root.querySelector(selector);
				if (el) {
					if (timeoutId) clearTimeout(timeoutId);
					observer.disconnect();
					resolve(el);
				}
			});
			observer.observe(document.body || document.documentElement, { childList: true, subtree: true });

			if (timeoutMs) {
				timeoutId = setTimeout(() => {
					observer.disconnect();
					resolve(null);
				}, timeoutMs);
			}
		});
	}

	// ── Utility: observe SPA URL changes ─────────────────────────
	function observeUrlChanges(callback) {
		let lastPath = window.location.pathname + window.location.search;

		const fireIfChanged = () => {
			const current = window.location.pathname + window.location.search;
			if (current !== lastPath) {
				lastPath = current;
				callback();
			}
		};

		window.addEventListener('alc:urlchange', fireIfChanged);
		window.addEventListener('popstate',       fireIfChanged);

		return () => {
			window.removeEventListener('alc:urlchange', fireIfChanged);
			window.removeEventListener('popstate',      fireIfChanged);
		};
	}

	// ── Exports ───────────────────────────────────────────────────
	ALC.bridge           = new BridgeClient();
	ALC.injectBridgeOnce = injectBridgeOnce;
	ALC.waitForElement   = waitForElement;
	ALC.observeUrlChanges = observeUrlChanges;
})();
