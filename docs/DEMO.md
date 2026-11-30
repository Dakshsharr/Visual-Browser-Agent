# Lab demo script (about 10 minutes)

Everything runs locally. No internet is needed unless you use a cloud LLM.

## Before the lab (do this once, on the demo laptop)

1. Install **Node.js 18+** and **Google Chrome**.
2. Clone the repo and load the extension: `chrome://extensions` → Developer mode → **Load unpacked** → select the `extension` folder. Pin the extension icon (puzzle-piece menu → pin).
3. Run `node server/index.js` once to check that ports 8787 and 8788 are free.
4. Optional: put an API key in `server/.env` (see `server/.env.example`) or install Ollama for a local LLM. Without it the offline planner is used; the demo works the same.
5. Do one full run-through of this script.

## Setup at the start (1 min)

1. Terminal: `node server/index.js`
2. Chrome window 1 (left): http://localhost:8788 → click the extension icon → side panel opens.
   Check the top of the panel: **server: offline planner** (or your LLM) and **PII model ready (11.3 MB …)**, both green.
3. Chrome window 2 (right): http://localhost:8787/inspector. This is "the server's view".
4. Side panel → **Privacy ledger** → Clear. Inspector → Clear.

## 1. The problem (1 min)

Open **My Profile** on the demo site. "An AI agent needs to see this page to help the user, but the
page has an Aadhaar number, PAN, bank account, phone, email, address. Cloud AI models must not
receive this. Our extension does all the seeing on the device and sends only a sanitized version."

## 2. What the server would see: Fast vs Balanced (2 min)

Still on My Profile:

1. Select **Fast** → click **Preview**. Point out: Aadhaar, PAN, bank account, phone, email are `[TOKENS]`
   (rules + checksums), and the user's own name is hidden (vault). But the mentor's name
   **"Dr. Arvind Rao"** in the Messages box is still visible: rules can't understand sentences.
2. Select **Balanced** → **Preview**. Now it is `Dr. [NAME_…]`: the on-device ML model caught it.
   The summary shows the extra time (about 0.2 s).
3. Select **Thorough** → **Preview**. A screenshot appears with every value blacked out and numbered
   boxes on the links. "This is what a vision LLM would get."

Message: *latency vs accuracy is a choice the user makes per task.*

## 3. The agent doing a real task (3 min)

1. Go to the demo **Home** page. In the side panel click the **Scholarship form** chip, choose **Balanced**, click **Run agent**.
2. While it runs:
   - the agent clicks **Apply**, then fills 13 fields one by one (blue highlight on each), ticks the declaration and submits;
   - every step card shows the action with tokens (e.g. `"text":"{{vault.aadhaar}}"`), **0 leaks**, and a latency bar.
3. Switch to the **inspector** window: every request the server received; personal data appears only
   as purple tokens; the counter "raw personal data found" stays **0**.
4. Back on the demo page: "Application submitted successfully" with a reference number. The website
   got the real values; the planner never did.

Optional: run **Bank KYC** in **Thorough** mode to show the redacted screenshots arriving in the inspector.

## 4. The vault and tokens (1 min)

Open the **Vault** tab: "The user's details live only in this browser. The planner only knows the
field names, like `{{vault.email}}`. The extension swaps the real value in just before typing."
Change the mobile number, run the scholarship task again on a fresh page, and show the new number
was submitted while the inspector still shows only `{{vault.phone}}`.

## 5. Privacy ledger and audit (1 min)

Open **Privacy ledger**: every request, what was hidden (by category), leak-check results, time per
step. Click **Export JSON**: this is the audit trail.

Mention the two independent checks: the extension re-scans the exact outgoing request before sending,
and the server scans everything it receives (shown in the inspector).

## 6. Results (1 min)

Show [RESULTS.md](RESULTS.md):
- 9/9 end-to-end tasks, 0 leaks;
- 96% / 88% of personal values hidden in Balanced mode (original / held-out pages) vs 81% / 29% with rules alone;
- rule detector precision 100% after adding checksums (was 73%);
- 0.46 / 0.62 / 1.6 s per step for Fast / Balanced / Thorough; 11 MB on-device model.

## Questions you may get

- **Why not just use a bigger cloud model to detect PII?** Then the PII would leave the device to be detected, which defeats the purpose.
- **Why both rules and ML?** Rules are exact for IDs (checksums) and never confuse an order number with an Aadhaar. ML understands names in sentences. Each covers the other's weakness (see eval/MODEL_RESULTS.md).
- **What if detection misses something?** The final leak check, the OCR check of the screenshot (Thorough), the server audit, and the ledger make misses visible. The remaining misses are listed in RESULTS.md.
- **Can the server still act on data it can't see?** Yes: it can say "type `[ACCOUNT_1]` into field 7" and the extension fills in the real value.
- **What about passwords and iframes?** Password values are always `[PASSWORD]`. Iframes are greyed out in screenshots because their content isn't read.

## If something goes wrong

| Problem | Fix |
|---|---|
| Panel says "server not reachable" | Start `node server/index.js`; check Settings → server URL is `http://localhost:8787` |
| Port already in use | Put `PLANNER_PORT=8790` and `DEMO_PORT=8791` in `server/.env`, restart, and update the server URL in Settings |
| "Could not read the page" | Reload the web page once (tabs opened before the extension was loaded) |
| Agent stops with "vault has no value for …" | Vault tab → Load demo profile → Save |
| LLM errors | The offline planner takes over automatically; or set Settings → Planner → Offline |
