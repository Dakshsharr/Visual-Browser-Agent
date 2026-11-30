#!/usr/bin/env node
// End-to-end test of the whole system in real Chrome:
//   loads the extension, opens the side panel, runs agent tasks on the demo site,
//   then checks (1) the task really finished (the demo site received the form with
//   the vault values), (2) the planner never received raw personal data.
//
// Needs: the servers running (node server/index.js), Chrome or Chromium, and
//   npm install puppeteer-core   (in eval/)
// Usage: CHROME=/path/to/chrome node e2e/run-e2e.js [fast|balanced|thorough ...]

const puppeteer = require("puppeteer-core");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const EXT = path.resolve(__dirname, "../../extension");
const PLANNER = process.env.PLANNER || "http://localhost:8787";
const DEMO = process.env.DEMO || "http://localhost:8788";
const CHROME = process.env.CHROME || ["/usr/bin/google-chrome", "/usr/bin/chromium", "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => fs.existsSync(p));
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["fast", "balanced", "thorough"];

const TASKS = [
    { name: "scholarship", start: "/", task: "Apply for the merit scholarship: fill in the application with my details and submit it", form: "scholarship",
      expect: { full_name: "full_name", father_name: "father_name", dob: "dob", gender: "gender", email: "email", mobile: "phone", aadhaar: "aadhaar", state: "state", address: "address", pincode: "pincode", income: "annual_income", account_number: "bank_account", ifsc: "ifsc" } },
    { name: "kyc", start: "/", task: "Update my bank KYC details and submit", form: "kyc",
      expect: { pan: "pan", aadhaar: "aadhaar", occupation: "occupation", city: "city", address: "address", pincode: "pincode" } },
    { name: "contact", start: "/", task: 'Contact the help desk with the message "I have not received my scholarship for October, please check."', form: "contact",
      expect: { name: "full_name", email: "email" } }
];

// Chromium hashes native path code units for unpacked extension IDs:
// UTF-16LE on Windows, UTF-8 on POSIX. Hashing the JS string as UTF-8 on
// Windows produces a different ID and makes the sidepanel URL look blocked.
const extPathBytes = process.platform === "win32" ? Buffer.from(EXT, "utf16le") : Buffer.from(EXT, "utf8");
const extId = [...crypto.createHash("sha256").update(extPathBytes).digest("hex").slice(0, 32)]
    .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");

(async () => {
    const browser = await puppeteer.launch({
        executablePath: CHROME, headless: process.env.HEADFUL ? false : true,
        args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox", "--window-size=1280,900"]
    });
    const results = [];
    // the extension's side panel page, opened as a normal tab for testing
    const panel = await browser.newPage();
    const panelLogs = [];
    panel.on("console", (m) => panelLogs.push(m.text()));
    panel.on("pageerror", (e) => panelLogs.push("PAGEERROR " + e.message));
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
    await panel.waitForFunction(() => /ready|failed/.test(document.getElementById("modelText").textContent), { timeout: 60000 });
    const modelText = await panel.$eval("#modelText", (e) => e.textContent);
    console.log(`Model: ${modelText}`);
    await panel.evaluate(async () => {
        await window.__agent.saveSettings({ slowMo: false, planner: "auto" });
        const { DEMO_VAULT } = await import("./sanitizer.js");
        await chrome.storage.local.set({ vault: DEMO_VAULT, ledger: [] });
    });
    const vault = await panel.evaluate(async () => (await chrome.storage.local.get("vault")).vault);

    for (const mode of MODES) {
        for (const t of TASKS) {
            await fetch(`${PLANNER}/api/log/clear`, { method: "POST" });
            const before = (await (await fetch(`${DEMO}/api/submissions`)).json()).length;

            // target tab in its own window, made "active" for the side panel
            const target = await panel.evaluate(async (url) => {
                window.__origQuery = window.__origQuery || chrome.tabs.query.bind(chrome.tabs);
                const w = await chrome.windows.create({ url, focused: true, width: 1280, height: 900 });
                await new Promise((r) => setTimeout(r, 1500));
                const [tab] = await window.__origQuery({ windowId: w.id, active: true });
                window.__target = tab;
                chrome.tabs.query = async () => [window.__target];
                return tab;
            }, DEMO + t.start);

            const t0 = Date.now();
            await panel.evaluate((task, mode) => {
                document.getElementById("task").value = task;
                document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
                document.getElementById("run").click();
            }, t.task, mode);
            await new Promise((r) => setTimeout(r, 500));
            await panel.waitForFunction(() => !document.getElementById("run").disabled, { timeout: 300000 });
            const secs = (Date.now() - t0) / 1000;
            const summary = await panel.$eval("#summary", (e) => e.innerText.replace(/\s+/g, " "));

            // 1. did the demo site receive the right data?
            const subs = await (await fetch(`${DEMO}/api/submissions`)).json();
            const sub = subs.length > before ? subs[0] : null;
            const wrong = [];
            if (sub && sub.form === t.form) {
                for (const [field, key] of Object.entries(t.expect)) {
                    const got = String(sub.data[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
                    const want = String(vault[key]).replace(/\s+/g, " ").trim().toLowerCase();
                    if (got !== want) wrong.push(`${field}: got "${sub.data[field]}"`);
                }
                if (t.form === "contact" && !/october/i.test(sub.data.message || "")) wrong.push("message missing");
            }
            const success = Boolean(sub && sub.form === t.form && !wrong.length);

            // 2. did the planner ever receive raw personal data?
            const log = await (await fetch(`${PLANNER}/api/log`)).json();
            const serverLeaks = log.reduce((n, e) => n + e.leaks.length, 0);
            const sentText = JSON.stringify(log.map((e) => ({ t: e.task, o: e.observation, h: e.history })));
            const rawVaultSeen = Object.entries(vault)
                .filter(([k, v]) => ["full_name", "father_name", "email", "phone", "aadhaar", "pan", "bank_account", "ifsc", "address"].includes(k))
                .filter(([, v]) => sentText.toLowerCase().includes(String(v).toLowerCase()) || sentText.replace(/\D/g, "").includes(String(v).replace(/\D/g, "")) && /\d{6,}/.test(String(v).replace(/\D/g, "")))
                .map(([k]) => k);
            const ledger = await panel.evaluate(() => window.__agent.getLedger());
            const runLedger = ledger.filter((e) => e.task && e.mode === mode).slice(0, log.length);
            const avg = (k) => Math.round(runLedger.reduce((n, e) => n + (e.timings[k] || 0), 0) / Math.max(1, runLedger.length));

            const row = {
                mode, task: t.name, success, steps: log.length, seconds: Number(secs.toFixed(1)),
                server_leaks: serverLeaks, raw_vault_values_seen_by_server: rawVaultSeen,
                kb_sent: Number((log.reduce((n, e) => n + e.bytes, 0) / 1024).toFixed(1)),
                avg_ms: { perceive: avg("perceive"), ml: avg("ml"), sanitize: avg("sanitize"), screenshot: avg("screenshot"), ocr: avg("ocr"), network: avg("network"), plan: avg("plan"), execute: avg("execute"), total: avg("total") },
                wrong, summary: summary.slice(0, 160)
            };
            results.push(row);
            console.log(`${mode.padEnd(9)} ${t.name.padEnd(12)} ${success ? "PASS" : "FAIL"}  steps ${String(row.steps).padStart(2)}  ${secs.toFixed(1)}s  server leaks ${serverLeaks}  raw vault values seen ${rawVaultSeen.length}${wrong.length ? "  wrong: " + wrong.join("; ") : ""}`);
            if (!success) console.log("   summary:", summary.slice(0, 300));

            await panel.evaluate(async (winId) => chrome.windows.remove(winId), target.windowId).catch(() => {});
        }
    }

    fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
    fs.writeFileSync(path.join(__dirname, "results", "e2e.json"), JSON.stringify({ time: new Date().toISOString(), model: modelText, results }, null, 2));
    const errors = panelLogs.filter((l) => /error/i.test(l));
    if (errors.length) console.log("Side panel errors:\n  " + errors.slice(0, 10).join("\n  "));
    const passed = results.filter((r) => r.success).length;
    console.log(`\n${passed}/${results.length} tasks passed, ${results.reduce((n, r) => n + r.server_leaks, 0)} server-side leaks, results in e2e/results/e2e.json`);
    await browser.close();
    process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
