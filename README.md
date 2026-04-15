# AI Limit Checker

> Token count · context bar · session usage · rate limit status  
> for **Claude · ChatGPT · Grok · Gemini · Perplexity** — in one floating widget.

---

## ⚡ Quick Start — 3 Steps

```
STEP 1 ─ Install in Chrome
│
│  1. Open  chrome://extensions  in your browser
│  2. Toggle ON  "Developer mode"  (top-right switch)
│  3. Click      "Load unpacked"
│  4. Select     this folder  (ai-limit-checker/)
│  ✅ Card appears with no red errors → Step 2.
│
STEP 2 ─ Use It
│
│  claude.ai          →  🟠 orange pill, bottom-right
│  chatgpt.com        →  🟢 green pill,  bottom-right
│  grok.com           →  🔵 blue pill,   bottom-right
│  gemini.google.com  →  💎 blue pill,   bottom-right
│  perplexity.ai      →  🔮 teal pill,   bottom-right
│
│  Click the pill → full panel with stats
│  Chat normally → stats update live (~1-2s delay)
│  ✅ Done.
```

---

## 📦 Installation (Visual Guide)

### Step 1 — Open Extensions Page

```
┌─────────────────────────────────────────────────────────────────────┐
│  Google Chrome                                                      │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  chrome://extensions                              [🔍] [☆]  │  │
│  └──────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

Type `chrome://extensions` in the address bar and press Enter.

---

### Step 2 — Enable Developer Mode

```
┌─────────────────────────────────────────────────────────────────────┐
│  Extensions                                                         │
│                                           Developer mode  [ ●──]   │
│                                                          ↑          │
│                                                    Toggle this ON   │
└─────────────────────────────────────────────────────────────────────┘
```

Click the **Developer mode** toggle in the top-right corner.

---

### Step 3 — Load the Extension

```
┌─────────────────────────────────────────────────────────────────────┐
│  Extensions                                                         │
│                                           Developer mode  [──● ]   │
│                                                                     │
│  [+ Load unpacked]  [Pack extension]  [Update]                      │
│       ↑                                                             │
│   Click this                                                        │
└─────────────────────────────────────────────────────────────────────┘
```

Click **Load unpacked** → Navigate to the `ai-limit-checker/` folder → Click **Select Folder**.

---

### Step 4 — Confirm It Loaded

```
┌─────────────────────────────────────────────────────────────────────┐
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │  🔍 AI Limit Checker                          [●] enabled  │   │
│  │  v1.1.0 — Token counter for Claude, ChatGPT, Grok…          │   │
│  │  ID: abcdef1234567890abcdef1234567890ab                      │   │
│  │  [Details]  [Remove]                                         │   │
│  └─────────────────────────────────────────────────────────────┘   │
│   ✅  No red "Errors" badge = loaded correctly                       │
└─────────────────────────────────────────────────────────────────────┘
```

If you see a red **Errors** badge → click it to see which file has a problem.

---

### Step 5 — See the Widget

```
  Your AI chat page (e.g. chatgpt.com)
  ┌───────────────────────────────────────────────────────────┐
  │                                                           │
  │   What can I help with?                                   │
  │                                                           │
  │                                                           │
  │                                                     ╔════════════════════╗
  │                                                     ║ 🟢 ChatGPT  ~4.2k ▓║  ← pill
  │                                                     ╚════════════════════╝
  └───────────────────────────────────────────────────────────┘
 
  Click the pill to expand:
  ┌─────────────────────────────┐
  │ 🟢 ChatGPT  [GPT-4o]      ✕ │
  │─────────────────────────────│
  │ CONTEXT               ~4.2k │
  │ █████░░░░░░░░░░░░░░░       │
  │ 4.2k / 128k token window    │
  │─────────────────────────────│
  │ SESSION (3 msgs)        7%  │
  │ ███░│░░░░░░░░░░░░░░░        │  ↑ time marker
  │ resets in 2h 14m            │
  │             ↻  REFRESH      │
  └─────────────────────────────┘
```

---

### Firefox Installation

```
1. Open:  about:debugging#/runtime/this-firefox
2. Click: "Load Temporary Add-on…"
3. Select: ai-limit-checker/manifest.json
```

> **Note:** Firefox requires re-loading on every browser restart (temporary add-on limitation).

---

## ✅ Supported Platforms

| Platform | Site | Token Count | Session Bar | Rate Limit |
|---|---|---|---|---|
| **Claude** | `claude.ai` | ✅ Exact (API) | ✅ 5h + 7d | ✅ SSE event |
| **ChatGPT** | `chatgpt.com` | ✅ DOM + SSE | ✅ Msg count | ✅ HTTP 429 |
| **Grok** | `grok.com` | ✅ DOM + API | ✅ Daily msgs | ✅ DOM + 429 |
| **Gemini** | `gemini.google.com` | ✅ DOM + `usageMetadata` | ✅ Msg count | ✅ DOM + 429 |
| **Perplexity** | `perplexity.ai` | ✅ DOM + API | ✅ Daily Pro | ✅ DOM + 429 |

---

## 🧠 How Token Counting Works

```
Primary method  →  DOM scanning  (always works)
   Read all visible conversation text
   Count tokens using BPE tokenizer (o200k — same as GPT-4o / Claude)
   Update widget on every DOM change

Secondary method  →  API interception  (more accurate when available)
   Wrap window.fetch in the page world (bridge script)
   Read SSE stream and JSON responses
   Extract exact token counts if the API includes them
   Override DOM estimate with exact count
```

The DOM method gives an **approximate count** (within ~10%) that is always available.  
The API method gives the **exact count** when the platform exposes it.

---

## 🔧 How It Works (Architecture)

```
chrome://extensions loads the extension
        │
        ├─ manifest.json declares two content scripts per platform:
        │       [world: "MAIN"]   bridge-*.js    runs at document_start
        │       [world: isolated] adapter + UI   runs at document_idle
        │
        ▼
bridge-*.js (PAGE world — can access real window.fetch)
   Wraps fetch → detects API calls → reads SSE/JSON
   window.postMessage → sends events to content script
        │
        ▼
adapter (ISOLATED world — can access Chrome APIs)
   ALC.bridge.on('alc:usage_tokens') → parse token count
   MutationObserver → DOM scan on every message
   widget.setTokens(...)  /  widget.setUsage(...)
        │
        ▼
ui.js → LimitWidget renders the floating pill + panel
```

---

## 🗂️ File Structure

```
ai-limit-checker/
├── manifest.json                MV3 — 10 content script entries (2 per platform)
├── test.html                    Standalone widget demo (open in browser)
├── README.md                    This file
├── icons/                       Extension icons (16 / 32 / 48 / 128 px)
├── vendor/
│   └── o200k_base.js            BPE tokenizer (gpt-tokenizer, MIT)
└── src/
    ├── styles.css               Glassmorphism widget CSS
    ├── core/
    │   ├── constants.js         Platform config (colors, limits, names)
    │   ├── bridge-client.js     postMessage RPC bus + DOM utilities
    │   ├── tokens.js            Token counting + per-message cache
    │   └── ui.js                LimitWidget class (shared by all platforms)
    ├── adapters/
    │   ├── claude.js            Claude orchestration (SSE + REST usage)
    │   ├── chatgpt.js           ChatGPT (DOM scan + SSE token chunk)
    │   ├── grok.js              Grok (DOM scan + API session info)
    │   ├── gemini.js            Gemini (DOM scan + usageMetadata)
    │   └── perplexity.js        Perplexity (DOM scan + search count)
    └── injected/
        ├── bridge-claude.js     Fetch interceptor — claude.ai
        ├── bridge-chatgpt.js    Fetch interceptor — chatgpt.com
        ├── bridge-grok.js       Fetch interceptor — grok.com
        ├── bridge-gemini.js     Fetch interceptor — gemini.google.com
        └── bridge-perplexity.js Fetch interceptor — perplexity.ai
```

---

## 🤝 Contributing

All contributions welcome! Here's how:

### Report a Bug
1. Open the site where the widget isn't working
2. Press `F12` → Console tab
3. Look for errors mentioning `AILimitChecker`, `alc-`, or `bridge`
4. Open a GitHub issue with:
   - Which platform (Claude/ChatGPT/Grok/Gemini/Perplexity)
   - What you expected vs what you saw
   - Any console errors

### Fix a Selector
The DOM selectors in `src/adapters/*.js` break when AI companies update their UI. To fix:
1. Open the AI site → `F12` → Elements tab
2. Find the message container elements
3. Note the CSS class names or data attributes
4. Update the `USER_SELECTORS` or `ASST_SELECTORS` arrays in the adapter file
5. Test with `test.html` first, then with the real extension

### Add a New Platform
1. Add config to `src/core/constants.js` (name, accent color, context limit)
2. Create `src/injected/bridge-{platform}.js` (fetch interceptor)
3. Create `src/adapters/{platform}.js` (DOM scanner + event handlers)
4. Add two content script entries to `manifest.json`
5. Add a card to `test.html`

### Improve Token Accuracy
The DOM scanning is approximate. If you find a way to get exact token counts from a platform's API, update the bridge and adapter files. Exact counts override DOM estimates automatically.

---

## ⚠️ Known Limitations

| Platform | Limitation |
|---|---|
| **All** | Token count is from **visible text only** — doesn't include system prompts or hidden context |
| **Claude** | Exact counts via API; cache timer works for 5-hour window |
| **ChatGPT** | Session message limits are **estimated** — actual limits vary by plan |
| **Grok** | Daily limits are **estimated** — actual limits not exposed via API |
| **Gemini** | Session counts from DOM — exact counts via `usageMetadata` when available |
| **Perplexity** | Pro search count estimated — actual remaining may vary |

---

## 🔒 Privacy

- **Zero external requests** — all data stays in your browser
- **Zero telemetry** — no tracking, no analytics
- Reads only what **you** are already loading (uses your existing session)
- The bridge script can only read data the page itself receives

---

## Credits

- Token counting: [gpt-tokenizer](https://github.com/niieani/gpt-tokenizer) (MIT)
- Inspired by: [claude-counter](../claude-counter)

## License

MIT — do whatever you want, just keep the credit line.
