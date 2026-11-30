# Evaluation: precision / recall of the DOM detector

This folder measures how well the extension finds sensitive data.
It loads 12 labeled test pages, runs the extension's real detection code
(`extension/rule.js`, `extension/context-rules.js`, `extension/content.js`)
on them, and reports precision, recall and F1.

It does **not** need Chrome. It uses jsdom (a browser simulator for Node).
The OCR/screenshot part (`popup.js`) is not tested here.

## Run it

```bash
cd eval
npm install        # first time only
npm run eval
```

Test a different copy of the extension (e.g. another branch checked out elsewhere):

```bash
node run-dom-eval.js --ext ../path/to/extension
```

## What the numbers mean

- **Precision**: of everything the extension flagged, how much was really sensitive.
  Low precision = it blacks out harmless stuff (order numbers, SKUs, years).
- **Recall**: of all sensitive items on the pages, how many it flagged.
  Low recall = sensitive data leaks through.
- **Strict recall**: only counts items where at least 80% of the text was covered.
- **Per category**: the prediction must also have the right category
  (e.g. an Aadhaar number flagged as `CARD` counts as caught overall, but wrong for `CARD`).

Output files in `results/`:

| File | What's in it |
|---|---|
| `report.json` | All numbers |
| `false_positives.csv` | Everything flagged that is not sensitive |
| `missed.csv` | Sensitive items missed or only partly covered |
| `wrong_category.csv` | Caught, but with the wrong category |

`baseline.json` is the result for the code as of commit `24357e9` (Nov 11),
so you can compare after every change.

## Results history

| Version | Precision | Recall | F1 | False positives |
|---|---|---|---|---|
| Baseline (`24357e9`, Nov 11) | 73.4% | 63.5% | 68.1% | 25 |
| Precision checks (Nov 17) | 100.0% | 82.7% | 90.5% | 0 |

Note: the precision fixes were written while looking at these same 12 pages, so
these numbers are optimistic. Add new pages that nobody has tuned rules on
(a held-out set) to get an honest number.

## How the test pages are labeled

Every sensitive value is wrapped in an element with `data-pii="CATEGORY"`:

```html
<td data-pii="AADHAAR">7260 1815 9082</td>
<p>Call me at <span data-pii="PHONE">9876543210</span></p>
<input type="password" name="password" data-pii="PASSWORD">
```

Rules used when labeling:

- Input fields meant for sensitive data are labeled even when empty.
- Only personal data is labeled. Order IDs, UPI reference numbers, SKUs, tracking
  numbers, toll-free numbers, years, prices etc. are left **unlabeled on purpose**:
  they are decoys to measure false positives.
- Aadhaar numbers in the pages pass the real Verhoeff checksum and card numbers pass
  the Luhn check; the 12-digit decoys fail Verhoeff. So adding checksum validation
  should raise precision without hurting recall.
- Labels can be nested (`ADDRESS` containing `PIN_CODE`). Catching only the PIN does
  not count as catching the address.

Label names are listed in `categories.js`, which also maps the extension's category
names to them. If you add a rule with a new category name, add it there too.

## ML models

`pages-heldout/` has 8 more pages nothing was tuned on. `MODEL_RESULTS.md` compares
pretrained PII models on both sets and explains the pick (newmean pii-medium).

- `export-units.js` writes each page's text blocks to JSON for a model runner.
- `models/run_token_model.py`, `models/run_gliner_token.py`, `models/run_spacy.py` run a model
  and write predictions to `preds/`.
- `run-dom-eval.js --preds preds/x.json [--labels NAME,ADDRESS] [--threshold 0.9] [--no-rules]`
  scores rules + model.
- `compare.js [--heldout]` prints a table for every file in `preds/`.
- `models/run_newmean_sdk.mjs` runs the exact model setup shipped in the extension.

## End-to-end tests (real Chrome)

- `e2e/run-e2e.js [fast|balanced|thorough]`: loads the extension, runs the demo tasks, checks the
  demo site received the right values and the planner received no raw personal data.
  Needs `node server/index.js` running.
- `e2e/privacy-eval.js`: how much labeled personal data would reach the server, per mode.
- Results are written to `e2e/results/`. Set `CHROME=/path/to/chrome` if Chrome isn't found.

## Adding a test page

1. Create `pages/13_something.html` with realistic content.
2. Wrap every sensitive value in `data-pii="..."`.
3. Add some harmless look-alike numbers as decoys.
4. Run `npm run eval`.
