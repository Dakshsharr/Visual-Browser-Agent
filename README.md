# Privacy Browser Agent

**SIH 2026 PS 26171 (ISRO): On-device Visual Perception for Light-weight Browser Agents**

A Chrome extension that lets an AI agent work on web pages for you (fill forms, click, navigate)
**without sending your personal data anywhere**. The extension reads the screen on your device,
removes personal data locally, sends only a sanitized version to a planning server, and carries
out the actions it gets back, putting your real details back in on your device.

```
 Web page ──► Perception ──► Rules + on-device ML ──► Sanitized context ──► Planner server
 (your data)   (DOM, OCR)     (Aadhaar, PAN, names…)    ([NAME_1], {{vault.email}})   (LLM / offline)
     ▲                                                                                    │
     └──────────── Executor ◄── tokens → real values (locally) ◄──────── next action ◄────┘
```

## What it does (mapped to the problem statement)

| Requirement | How it is done |
|---|---|
| Read and understand the screen on-device | Content script reads interactive elements (with labels, values, positions) and visible text. Screenshot + Tesseract OCR run locally (Thorough mode). |
| Detect and sanitize PII locally, before any network request | 3 detectors: **rules** (regex + Verhoeff/Luhn checksums + label context), **on-device ML** (11 MB PII model, WebAssembly), **vault** (your own stored details). Values become tokens (`[AADHAAR_1]`); a final leak check scans the exact outgoing request. |
| Send only anonymized context to a server-side reasoning model | Planner server receives tokens only. Works with Claude, any OpenAI-compatible API (incl. free local Ollama), or a built-in offline planner. The server re-checks every request for leaks and shows it on a live inspector page. |
| Execute the returned actions, balancing latency vs accuracy | Click / type / select / check / scroll / navigate. Tokens are replaced with real values only on the device. Three modes: **Fast** (rules), **Balanced** (+ML), **Thorough** (+redacted screenshot + OCR check). |
| Audit trail | Privacy ledger: every request, what was hidden, leak-check results, latency per stage. Exportable as JSON. |

## Results (details in [docs/RESULTS.md](docs/RESULTS.md))

- **9/9 end-to-end tasks completed** (3 demo tasks × 3 modes) with **0 raw personal values** reaching the server.
- **Personal data hidden before sending** (20 labeled test pages, nothing tuned on the 8 held-out ones):
  Fast 80.5% / 28.6%, **Balanced 96.1% / 87.8%** (original / held-out pages).
- **Detection precision 100%** on the rule-based detector (checksums removed all 25 false positives of the first version).
- **Latency per step:** Fast 0.46 s, Balanced 0.62 s, Thorough 1.6 s (in Chrome; planning time of an LLM comes on top).
- **On-device footprint:** 11.3 MB model, loads in ~0.2 s, ~160 ms per page of text.

## Quick start (about 5 minutes)

You need **Node.js 18+** and **Google Chrome**. Nothing needs to be built or installed with npm to run it.

1. **Get the code**
   ```bash
   git clone https://github.com/Dakshsharr/Visual-Browser-Agent.git
   cd Visual-Browser-Agent
   ```
2. **Start the servers** (planner + demo website)
   ```bash
   node server/index.js
   ```
   You should see `Planner http://localhost:8787`, `Inspector http://localhost:8787/inspector` and `Demo site http://localhost:8788`.
3. **Load the extension:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, choose the `extension` folder.
4. **Open the demo site** http://localhost:8788, then click the extension's icon (pin it from the puzzle-piece menu). The side panel opens.
5. Click **Scholarship form**, choose **Balanced**, click **Run agent**. Watch it fill and submit the form.
   Open http://localhost:8787/inspector in another window to see exactly what the server received.

The demo profile (a fictional student) is loaded into the **Vault** tab automatically.
For the full lab walkthrough see **[docs/DEMO.md](docs/DEMO.md)**.

### Using an LLM (optional)

Without a key the offline planner is used (it handles the demo tasks). To use an LLM, copy
`server/.env.example` to `server/.env` and set one option:

```bash
ANTHROPIC_API_KEY=sk-ant-...            # Claude
# or
OPENAI_API_KEY=sk-...                    # OpenAI (or Groq/OpenRouter with LLM_BASE_URL)
# or, free and local, with Ollama (ollama.com, then: ollama pull qwen2.5:7b)
LLM_BASE_URL=http://localhost:11434/v1
LLM_MODEL=qwen2.5:7b
```

Restart `node server/index.js`. If the LLM fails or answers nonsense, the offline planner takes over and the side panel shows a warning.

## Project structure

```
extension/                 Chrome extension (Manifest V3)
  manifest.json
  sidepanel.html/.js/.css  UI + agent loop (perceive → ML → sanitize → screenshot → check → plan → execute)
  agent-content.js         perception (elements, text, boxes) + action executor
  content.js               rule-based detection on the page, "redact page" demo
  rule.js                  text rules: regex + Verhoeff (Aadhaar), Luhn (cards), context checks
  context-rules.js         label → value rules ("Father's Name" → the value next to it)
  sanitizer.js             tokens, vault matching, de-tokenizing, final leak check
  screenshot.js            redacted screenshot, element markers, OCR check
  ocr.js / ocr-context.js  Tesseract OCR (local) + label → value detection in images
  src/ml-worker.js         on-device PII model (Web Worker) → ml-worker.bundle.js
  models/pii-medium/       newmean-ai/pii-medium, 11 MB ONNX (Apache-2.0)
server/
  index.js                 planner API (:8787), inspector page, demo website (:8788)
  planner.js               offline planner + Claude / OpenAI-compatible LLM planner
  leakcheck.js             server-side audit for raw personal data
  demo/                    fictional scholarship portal + bank KYC + help desk
eval/                      evaluation: labeled test pages, scoring, model comparison, e2e tests
docs/                      architecture, results, lab demo script
```

## Running the evaluation

```bash
cd eval
npm install
npm run eval                           # rule detector precision/recall on 12 labeled pages
node run-dom-eval.js --pages pages-heldout
node e2e/privacy-eval.js               # how much personal data would reach the server, per mode (Chrome)
node e2e/run-e2e.js                    # full agent tasks in Chrome (needs `node server/index.js` running)
```
The Chrome tests find Chrome automatically; set `CHROME=/path/to/chrome` if needed.
Model comparison: [eval/MODEL_RESULTS.md](eval/MODEL_RESULTS.md).

## Rebuilding the bundles (only if you change ocr.js or src/ml-worker.js)

```bash
cd extension && npm install && npm run build
```

## Known limitations

- Only the top frame is read by the agent. Embedded frames are greyed out in screenshots instead (privacy-first), and their text is not sent.
- The ML model still misses some dates of birth written in sentences, medical text and amounts (see docs/RESULTS.md). It can mark public figures as personal names; add them to Settings → "Not personal data".
- The offline planner handles form filling and simple navigation. Open-ended tasks need an LLM.
- Text inside closed shadow DOM is not read.

## Team and credits

- Team: _add your names here_
- First version of the rule-based detection, label context and OCR redaction: Deeksha (see git history).
- PII model: [newmean-ai/pii-medium](https://huggingface.co/newmean-ai/pii-medium) (Apache-2.0) via `@newmean-ai/pii`.
- OCR: [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0).
