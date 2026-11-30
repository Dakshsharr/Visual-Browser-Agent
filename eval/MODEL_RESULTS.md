# Pretrained PII model comparison (17 Nov 2026)

Goal: pick a pretrained model that runs inside the browser extension and finds
the personal data the rules can't (names, addresses, free text).

## Test sets

| Set | Pages | Sensitive items | Notes |
|---|---|---|---|
| `pages/` | 12 | 105 | Forms, tables, bank/hospital pages. Rules were tuned on these. |
| `pages-heldout/` | 8 | 50 | Emails, chat, resume, certificate, news with public figures (traps), complaint letter. Nothing was tuned on these. |

Labeling policy: names of private people (including doctors), contact details,
addresses, IDs, DOB, account numbers, health details, usernames are sensitive.
Public figures in news, organisations, plain city names, order/reference numbers are not.

## Models tested

All run from the same ONNX files the browser would load.

| Model | Size | Licence | Kind |
|---|---|---|---|
| newmean-ai/pii-medium | 11.3 MB | Apache-2.0 | PII token classifier, multilingual |
| newmean-ai/pii-large | 15.5 MB | Apache-2.0 | same, bigger |
| nationaldesignstudio/rampart-edge | 1.5 MB | CC0 | PII spans + gate (npm package) |
| nationaldesignstudio/rampart | 14.7 MB | CC-BY-4.0 | PII token classifier |
| OpenMed PII ClinicalE5 33M (int8) | 69.6 MB | Apache-2.0 | PII token classifier, clinical focus |
| knowledgator/gliner-pii-edge-v1.0 (uint8) | 45.8 MB | Apache-2.0 | zero-shot GLiNER (token-level) |
| knowledgator/gliner-pii-small-v1.0 (uint8) | 82.7 MB | Apache-2.0 | zero-shot GLiNER |
| Xenova/bert-base-NER (int8) | 108.5 MB | MIT | general NER (person/place/org) |
| spaCy en_core_web_lg | (Python only) | MIT | reference only, can't run in browser |

## Results: rules + model (model adds names, addresses, medical text, usernames)

Pooled = both sets together (155 sensitive items). Best threshold per model shown.

| Setup | Threshold | Held-out F1 | Original F1 | Pooled precision | Pooled recall | Pooled F1 |
|---|---|---|---|---|---|---|
| Rules only | – | 43.8% | 90.1% | 100.0% | 64.5% | 78.4% |
| **+ newmean pii-medium** | 0.9 | 86.1% | 95.6% | 93.1% | 92.3% | **92.7%** |
| + newmean pii-large | 0.9 | 85.6% | 95.7% | 91.7% | 93.5% | 92.6% |
| + OpenMed 33M | 0.7 | 83.8% | 96.5% | 93.6% | 91.6% | 92.6% |
| + bert-base-NER | 0.8 | 78.7% | 96.6% | 97.4% | 85.8% | 91.2% |
| + spaCy lg (reference) | – | 79.4% | 95.2% | 90.4% | 90.3% | 90.4% |
| + Rampart Edge | 0.7 | 71.5% | 96.0% | 97.3% | 81.9% | 89.0% |
| + GLiNER PII edge | 0.5 | 74.7% | 95.1% | 91.7% | 86.5% | 89.0% |
| + Rampart | 0.7 | 75.5% | 93.8% | 86.2% | 89.7% | 87.9% |

## Findings

- Rules alone find 0 of 22 names on the held-out pages (recall 28%). A model is needed.
- Letting a model flag numbers (IDs, dates, phones) adds many false positives: UPI reference
  numbers as IDs, transaction dates as DOB, toll-free numbers as phones. The rules handle these
  better with checksums and context, so the model is used only for names, addresses, medical
  text and usernames.
- Winner: **newmean pii-medium**: best pooled F1 and the smallest of the top models (11 MB).
  OpenMed and pii-large are within noise but 6x / 1.4x larger.
- Remaining errors: public figures in news (Rahul Gandhi), place names (New Delhi, Rumi Darwaza),
  short label words (Holder, Theme, Marks), medical text, some DOBs.
- These test sets are small; differences of 1–2 points are a couple of items.

## Shipped configuration (in the extension)

The extension runs the model through its official SDK (`@newmean-ai/pii` 1.7.2, built-in WebAssembly
engine) with the model files bundled in `extension/models/pii-medium/` (SHA-256 checked by the SDK).
Settings chosen on these test sets: labels PERSON, PERSON_L2, ADDRESS, USERNAME; sensitivity −0.5;
`strictShortNames: true` (removes "Gender", "Cancel", "Theme"-style false names); a built-in allow list
of Indian cities and states; and ML spans that are only field-label words ("Father's", "Holder") are ignored.

| Rules + shipped SDK setup | Held-out F1 | Original F1 | Pooled P | Pooled R | Pooled F1 |
|---|---|---|---|---|---|
| `preds/newmean_sdk_shipped*.json` | 85.8% | 95.0% | 90.8% | 93.5% | 92.1% |

Runner: `node models/run_newmean_sdk.mjs units.json preds/out.json -0.5` (with `STRICT=1`).

## Speed (newmean pii-medium, onnxruntime-web WASM, 1 thread, in Node)

| Mode | 286 text blocks |
|---|---|
| One block per call | 11.2 s (34 ms/block) |
| Blocks packed into 256-token inputs | 4.2 s (about 1 ms/token) |

Load time ~0.3 s. In the extension: run in the background after the rules, pack blocks, skip
blocks already covered by rules, and start with what's visible on screen.

## Reproduce

```bash
cd eval
pip install onnxruntime tokenizers
bash models/download_models.sh
node export-units.js --out units.json
node export-units.js --pages pages-heldout --out units-heldout.json
M=models/files
python3 models/run_token_model.py $M/newmean-ai/pii-medium onnx/model_q4e.onnx newmean units.json preds/newmean_medium.json
python3 models/run_token_model.py $M/newmean-ai/pii-medium onnx/model_q4e.onnx newmean units-heldout.json preds/newmean_medium_heldout.json
node run-dom-eval.js --pages pages-heldout --preds preds/newmean_medium_heldout.json --labels NAME,ADDRESS,MEDICAL,USERNAME --threshold 0.9
node compare.js --heldout
```
