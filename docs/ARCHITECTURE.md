# Architecture

## Overview

```mermaid
flowchart LR
    subgraph Device["User's device (Chrome)"]
        P["Web page"]
        CS["Content script<br/>perception + executor<br/>(agent-content.js, content.js)"]
        SP["Side panel<br/>agent loop (sidepanel.js)"]
        ML["Web Worker<br/>PII model 11 MB<br/>(ml-worker.bundle.js)"]
        OCR["Tesseract OCR<br/>(local WASM)"]
        V[("Vault + token map<br/>(never sent)")]
        L[("Privacy ledger")]
    end
    subgraph Server["Planner server"]
        API["/api/plan<br/>leak check + planner"]
        LLM["LLM (Claude / OpenAI-compatible / Ollama)<br/>or offline planner"]
        INS["Inspector page"]
    end
    P -- DOM --> CS
    CS -- raw observation --> SP
    SP -- text --> ML
    ML -- spans --> SP
    SP -- screenshot --> OCR
    V --- SP
    SP -- "sanitized observation<br/>tokens only" --> API
    API --> LLM
    API --> INS
    API -- "action with tokens" --> SP
    SP -- "action with real values" --> CS
    CS -- click / type --> P
    SP --> L
```

Only the arrow from the side panel to the planner leaves the device. Everything on its left stays
in the browser.

## One agent step

| # | Stage | Where | What happens |
|---|---|---|---|
| 1 | Perceive | content script | Interactive elements (id, role, label, value, required, options, position) and visible text blocks are read. The rule detector runs on the live page and marks spans (Aadhaar, PAN, phone, "Name → value" pairs …). The page is **not** modified. |
| 2 | ML | Web Worker | Text blocks, link/button labels and non-sensitive field values go through the on-device PII model (names, addresses, usernames). Skipped in Fast mode. |
| 3 | Sanitize | side panel | Rule, ML and vault spans are merged. Each value becomes a token: the same value always gets the same token for the whole task (`[NAME_1]`). Sensitive form fields (password, Aadhaar…) are tokenized as a whole. The token → value map stays in memory. |
| 4 | Screenshot (Thorough) | side panel | Visible tab captured; every tokenized span and sensitive field blacked out; iframes greyed out; OCR runs on the *redacted* image and blacks out anything still matching a rule, a vault value or a "label: value" pattern; numbered element markers drawn. |
| 5 | Final check | side panel | The exact JSON to be sent is scanned again (rules + vault values). Anything found is tokenized before sending and counted in the ledger. |
| 6 | Plan | server | Server runs its own leak check (independent audit), then asks the LLM or the offline planner for one action. Returns the action plus the audit result. |
| 7 | Execute | content script | `{{vault.email}}` and `[NAME_1]` are replaced with real values **in the side panel**, then the action is performed. Navigation is awaited. |

## Tokens

| Token | Meaning | Created by |
|---|---|---|
| `[AADHAAR_1]`, `[NAME_2]` … | a value seen on the page or typed in the task | sanitizer, per task |
| `{{vault.email}}` … | one of the user's stored details | planner (it only knows the key names) |
| `[PASSWORD]` | any password field value | sanitizer |

The planner can use tokens in actions (`{"type":"type","element":12,"text":"{{vault.email}}"}`). It
can copy a page value into a field (`"text":"[ACCOUNT_1]"`) without ever seeing it.

## Detectors

| Detector | Finds | Strength | Weakness |
|---|---|---|---|
| Rules (`rule.js`, `context-rules.js`) | Aadhaar (Verhoeff), cards (Luhn + network), PAN, IFSC, phone, email, UPI, PIN, OTP, bank account / APAAR / passport (only next to their label), label → value pairs, sensitive input fields | precise (100% on test pages), instant | can't understand free text ("My name is …") |
| ML (newmean-ai/pii-medium) | names, addresses, usernames in any text | understands context, 54 languages | some misses on Indian dates/medical text; can tag public figures |
| Vault | the user's own details in any spacing/format | exact | only the user's own data |
| OCR check (Thorough) | anything left in the screenshot image | covers canvas/images | slow (~0.9 s) |

Numbers are deliberately left to the rules: the model flagged reference numbers, dates and
toll-free numbers as IDs/DOBs/phones (see `eval/MODEL_RESULTS.md`).

## Latency vs accuracy

| Mode | Per step (Chrome) | Personal values hidden (held-out pages) | Sends screenshot |
|---|---|---|---|
| Fast | ~0.46 s | 28.6% | no |
| Balanced | ~0.62 s | 87.8% | optional |
| Thorough | ~1.6 s | 87.8% + OCR check of the image | yes (redacted, ~80 KB) |

The user picks the mode per task in the side panel.

## Privacy guarantees and limits

- Raw values only exist in the page, the content script, the side panel's memory and the vault (`chrome.storage.local`). The ledger stores categories and counts, never values.
- Two independent checks on every request: the extension's final check (fixes and reports) and the server's audit (reports). Both are visible during the demo.
- Fail-safe defaults: iframes and password fields are always hidden; screenshots are only sent in Thorough mode.
- Not covered: closed shadow DOM text, text inside iframes (hidden instead), PII the detectors miss (see results). The demo website itself receives the real form values when the agent submits; that is the point of the task.

## Files

See the project structure in the [README](../README.md).
