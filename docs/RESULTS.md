# Results

All numbers measured on 30 November 2026 with the code in this repository. How to reproduce each
one is at the end.

## Test data

| Set | Pages | Labeled personal values | Notes |
|---|---|---|---|
| `eval/pages/` | 12 | 105 | forms, tables, bank/hospital/student pages, decoy numbers (order IDs, UPI refs, SKUs, toll-free numbers) |
| `eval/pages-heldout/` | 8 | 50 | emails, chat, resume, certificate, news with public figures (traps), complaint letter. **No rule or setting was tuned on these.** |
| Demo website (`server/demo/`) | 5 | — | fictional scholarship portal, bank KYC, help desk; used for end-to-end tasks |

## 1. End-to-end agent tasks (real Chrome, extension loaded)

Task succeeds only if the demo website received the form **with exactly the vault values**.
"Raw values seen" checks the planner's log for any of the user's real details.

| Mode | Scholarship form (13 fields) | Bank KYC (6 fields) | Help desk message | Raw values seen by server | Server leak-check hits |
|---|---|---|---|---|---|
| Fast | ✓ 17 steps, 7.6 s | ✓ 10 steps, 4.5 s | ✓ 7 steps, 3.6 s | 0 | 0 |
| Balanced | ✓ 17 steps, 10.2 s | ✓ 10 steps, 6.5 s | ✓ 6 steps, 3.8 s | 0 | 0 |
| Thorough | ✓ 17 steps, 26.9 s | ✓ 10 steps, 16.4 s | ✓ 6 steps, 9.1 s | 0 | 0 |

**9/9 tasks completed, 0 leaks.** (Offline planner; with an LLM the planning time is added per step.)

## 2. Latency per step (average over the 9 runs)

| Stage | Fast | Balanced | Thorough |
|---|---|---|---|
| Perceive (DOM + rules) | 6 ms | 6 ms | 9 ms |
| On-device ML | – | 162 ms | 197 ms |
| Sanitize | 1 ms | <1 ms | 1 ms |
| Screenshot + redaction | – | – | 39 ms |
| OCR check | – | – | 867 ms |
| Network + planning (offline planner) | 6 ms | 5 ms | 9 ms |
| Execute (incl. 250 ms highlight + page load) | 443 ms | 433 ms | 433 ms |
| **Total per step** | **0.46 s** | **0.62 s** | **1.59 s** |
| Data sent per step | 4.2 KB | 4.2 KB | 79 KB (with screenshot) |

On-device footprint: PII model 11.3 MB (loads in ~0.2 s), ML worker code 150 KB, OCR engine ~3 MB (loaded only in Thorough mode).

## 3. How much personal data would reach the server (per mode)

The extension's real pipeline (perception + rules + ML + sanitizer) in Chrome, with an **empty
vault** (so this measures the detectors, not exact matching of the user's own data). A labeled
value counts as leaked if its text appears anywhere in the sanitized observation.

| Pages | Fast (rules) | Balanced (rules + ML) | Time per page (Balanced) |
|---|---|---|---|
| Original 12 pages (77 values) | 80.5% hidden | **96.1% hidden** | 189 ms |
| Held-out 8 pages (49 values) | 28.6% hidden | **87.8% hidden** | 222 ms |

Still leaked in Balanced: dates of birth inside sentences ("17 March 1998", "14th of august"),
amounts ("Rs. 1,85,000"), medical text, one employer name, one city on a social profile, and a
bank account number written in a sentence without the word "number". These are the next things to
improve.

## 4. Rule-based detector (precision matters most: false positives hide useful context)

| Version | Precision | Recall | F1 | False positives |
|---|---|---|---|---|
| First version (`24357e9`) | 73.4% | 63.5% | 68.1% | 25 |
| With checksums + context (current), original pages | **100%** | 81.9% | 90.1% | 0 |
| Current, held-out pages | **100%** | 28.0% | 43.8% | 0 |

Rules never produce false positives on either set, but miss most names and addresses in free
text. That is why the ML model is added.

## 5. Choosing the on-device model

8 pretrained models were compared (details: [eval/MODEL_RESULTS.md](../eval/MODEL_RESULTS.md)).
Shipped setup: **newmean-ai/pii-medium** through its SDK, labels person/address/username,
sensitivity −0.5, strict short names, plus rules for everything else.

| Rules + model (both test sets pooled, 155 values) | Precision | Recall | F1 |
|---|---|---|---|
| Rules only | 100% | 64.5% | 78.4% |
| + newmean pii-medium, shipped SDK setup | 90.8% | 93.5% | **92.1%** |
| + OpenMed PII 33M (70 MB) | 93.6% | 91.6% | 92.6% |
| + bert-base-NER (109 MB) | 97.4% | 85.8% | 91.2% |

newmean pii-medium was chosen: same F1 as the best, 6–10× smaller.

## 6. Screenshot redaction checks

- Text inside iframes, live-updating pages, scrolled pages and 150% display scaling are boxed correctly.
- In Thorough mode the redacted screenshot is OCR'd again before sending; anything still readable as
  personal data is blacked out (count shown per step in the side panel).

## Reproduce

```bash
node server/index.js                     # terminal 1
cd eval && npm install                   # terminal 2
npm run eval                             # section 4
node run-dom-eval.js --pages pages-heldout
node e2e/privacy-eval.js                 # section 3
node e2e/run-e2e.js                      # sections 1 and 2
```
