#!/usr/bin/env node
// Measures what personal data would reach the planner, per mode, using the
// extension's real pipeline (perception + rules + ML + vault + sanitizer) in Chrome.
// For every labeled value (data-pii) on the test pages: is its text still in the
// sanitized observation? Also counts how much normal text was hidden.
// Usage: node e2e/privacy-eval.js   (servers not needed; serves eval pages itself)
const puppeteer = require("puppeteer-core");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const fs = require("fs");

const EXT = path.resolve(__dirname, "../../extension");
const CHROME = process.env.CHROME || ["/usr/bin/google-chrome", "/usr/bin/chromium", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => fs.existsSync(p));
const extId = [...crypto.createHash("sha256").update(EXT).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
const ROOT = path.resolve(__dirname, "..");
const SETS = ["pages", "pages-heldout"];
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

const server = http.createServer((req, res) => {
    const f = path.join(ROOT, decodeURIComponent(req.url.split("?")[0]));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(f));
}).listen(8799);

(async () => {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true,
        args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox", "--window-size=1280,1000"] });
    const panel = await browser.newPage();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
    await panel.waitForFunction(() => /ready|failed/.test(document.getElementById("modelText").textContent), { timeout: 60000 });
    // empty vault: measure the detectors, not exact matching of the user's own data
    await panel.evaluate(() => chrome.storage.local.set({ vault: {} }));

    const summary = {};
    for (const set of SETS) {
        const files = fs.readdirSync(path.join(ROOT, set)).filter((f) => f.endsWith(".html")).sort();
        for (const mode of ["fast", "balanced"]) {
            let total = 0, leaked = 0, ms = 0, hiddenNonPii = 0, chars = 0;
            const leaks = [];
            for (const f of files) {
                const page = await browser.newPage();
                await page.setViewport({ width: 1280, height: 4000 });   // whole page in view
                await page.goto(`http://localhost:8799/${set}/${f}`, { waitUntil: "load" });
                const tabId = await panel.evaluate(async (url) => (await chrome.tabs.query({ url })).at(-1).id, `http://localhost:8799/${set}/${f}`);
                const gt = await page.evaluate(() => [...document.querySelectorAll("[data-pii]")]
                    .filter((e) => !e.matches("input,select,textarea") && !e.querySelector("[data-pii]"))
                    .map((e) => ({ label: e.getAttribute("data-pii"), text: e.textContent.trim() })));
                const r = await panel.evaluate((id, m) => window.__agent.sanitizeTab(id, m), tabId, mode);
                ms += r.ms;
                const sent = norm(JSON.stringify({ t: r.observation.text, e: r.observation.elements, u: r.observation.url, ti: r.observation.title }));
                for (const g of gt) {
                    if (norm(g.text).length < 3) continue;
                    total++;
                    if (sent.includes(norm(g.text))) { leaked++; leaks.push(`${f}: ${g.label} "${g.text.slice(0, 40)}"`); }
                }
                await page.close();
            }
            summary[`${set}/${mode}`] = { labeled_values: total, reached_server: leaked, protected_pct: Number((100 * (1 - leaked / total)).toFixed(1)), avg_sanitize_ms: Math.round(ms / files.length), leaks };
            console.log(`${set.padEnd(14)} ${mode.padEnd(9)} protected ${(100 * (1 - leaked / total)).toFixed(1)}%  (${leaked}/${total} labeled values would reach the server)  avg ${Math.round(ms / files.length)} ms/page`);
        }
    }
    fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
    fs.writeFileSync(path.join(__dirname, "results", "privacy.json"), JSON.stringify(summary, null, 2));
    await browser.close();
    server.close();
})().catch((e) => { console.error(e); process.exit(1); });
