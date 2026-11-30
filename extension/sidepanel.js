// ==================================================================
// Side panel: runs the agent loop.
//
//   for each step:
//     1. PERCEIVE   content script reads the page (elements, text, rule hits)
//     2. ML         on-device PII model on the text (Balanced / Thorough)
//     3. SANITIZE   personal data -> tokens; token map stays here
//     4. SCREENSHOT redacted + element markers + OCR check (Thorough)
//     5. CHECK      final leak check of the exact outgoing payload
//     6. PLAN       POST sanitized payload to the planner server
//     7. EXECUTE    tokens -> real values locally, then act on the page
//   every request is written to the privacy ledger.
// ==================================================================
import {
    TokenStore, VAULT_FIELDS, DEMO_VAULT, sanitizeObservation, sanitizeTask,
    detokenize, finalLeakCheck
} from "./sanitizer.js";
import { captureRedacted } from "./screenshot.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const tokens = (s) => esc(s)
    .replace(/(\{\{vault\.[a-z_]+\}\})/g, '<span class="vtok">$1</span>')
    .replace(/(\[[A-Z_]+(?:_\d+)?\])/g, '<span class="tok">$1</span>');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ settings / storage
const DEFAULT_SETTINGS = {
    serverUrl: "http://localhost:8787",
    planner: "auto",
    mode: "balanced",
    maxSteps: 30,
    allowList: "",
    screenshotBalanced: false,
    slowMo: true
};

async function getSettings() {
    const { settings } = await chrome.storage.local.get("settings");
    return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}
async function saveSettings(patch) {
    const s = { ...(await getSettings()), ...patch };
    await chrome.storage.local.set({ settings: s });
    return s;
}
async function getVault() {
    const { vault } = await chrome.storage.local.get("vault");
    return vault || {};
}
async function getLedger() {
    const { ledger } = await chrome.storage.local.get("ledger");
    return ledger || [];
}
async function addLedger(entry) {
    const ledger = await getLedger();
    ledger.unshift(entry);
    await chrome.storage.local.set({ ledger: ledger.slice(0, 300) });
}

// ------------------------------------------------------------------ on-device ML (Web Worker)
const ml = {
    worker: null,
    pending: new Map(),
    nextId: 1,
    ready: null,
    start() {
        this.worker = new Worker("ml-worker.bundle.js");
        this.worker.onmessage = (e) => {
            const p = this.pending.get(e.data.id);
            if (!p) return;
            this.pending.delete(e.data.id);
            e.data.ok ? p.resolve(e.data) : p.reject(new Error(e.data.error));
        };
        this.worker.onerror = (e) => setModelStatus("red", `model error: ${e.message}`);
    },
    call(type, payload) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.worker.postMessage({ id, type, ...payload });
        });
    },
    async init(allow) {
        this.ready = this.call("init", { options: { allow } });
        return this.ready;
    },
    async detect(texts, allow) {
        return this.call("detect", { texts, options: { allow } });
    }
};

function setModelStatus(color, text) {
    $("modelStatus").className = `dot ${color}`;
    $("modelText").textContent = text;
}

async function startModel() {
    const settings = await getSettings();
    try {
        ml.start();
        const t0 = performance.now();
        const r = await ml.init(allowList(settings));
        const mb = (r.info?.files?.model?.bytes || 0) / 1e6;
        setModelStatus("green", `PII model ready (${mb.toFixed(1)} MB, ${Math.round(performance.now() - t0)} ms)`);
    } catch (err) {
        setModelStatus("red", "PII model failed to load");
        console.error(err);
    }
}

const allowList = (s) => s.allowList.split("\n").map((x) => x.trim()).filter(Boolean);

// ------------------------------------------------------------------ server
async function checkServer() {
    const s = await getSettings();
    try {
        const r = await fetch(`${s.serverUrl}/api/health`, { cache: "no-store" });
        const h = await r.json();
        $("serverStatus").className = "dot green";
        $("serverText").textContent = h.provider === "heuristic" ? "server: offline planner" : `server: ${h.provider} · ${h.model}`;
        return h;
    } catch {
        $("serverStatus").className = "dot red";
        $("serverText").textContent = "server not reachable";
        return null;
    }
}

// ------------------------------------------------------------------ tabs / content script
async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
}

async function ensureContentScript(tabId) {
    try {
        const r = await chrome.tabs.sendMessage(tabId, { action: "AGENT_PING" }, { frameId: 0 });
        if (r?.ok) return true;
    } catch { /* not injected yet */ }
    await chrome.scripting.executeScript({
        target: { tabId },
        files: ["rule.js", "context-rules.js", "content.js", "agent-content.js"]
    });
    return true;
}

async function waitForPage(tabId, timeout = 10000) {
    const t0 = Date.now();
    await sleep(350);
    while (Date.now() - t0 < timeout) {
        try {
            const tab = await chrome.tabs.get(tabId);
            if (tab.status === "complete") {
                const r = await chrome.tabs.sendMessage(tabId, { action: "AGENT_PING" }, { frameId: 0 }).catch(() => null);
                if (r?.ok) return true;
                await ensureContentScript(tabId).catch(() => {});
            }
        } catch { /* tab closed or navigating */ }
        await sleep(200);
    }
    return false;
}

// ------------------------------------------------------------------ one perception + sanitization
async function observe(tab, mode, store, vault, settings) {
    const timings = {};
    let t = performance.now();
    await ensureContentScript(tab.id);
    const raw = await chrome.tabs.sendMessage(tab.id, { action: "AGENT_PERCEIVE" }, { frameId: 0 });
    if (!raw || raw.error) throw new Error(raw?.error || "Could not read the page");
    timings.perceive = performance.now() - t;

    // on-device model on block text, element labels and non-sensitive values
    let mlOut = null;
    if (mode !== "fast") {
        t = performance.now();
        const texts = [];
        const where = [];
        raw.blocks.forEach((b, i) => { texts.push(b.text); where.push(["blocks", i]); });
        raw.elements.forEach((e) => {
            if (e.label && ["link", "button", "tab", "menuitem"].includes(e.role)) { texts.push(e.label); where.push(["labels", e.id]); }
            if (e.value && !e.sensitive && e.value !== "\u0000PASSWORD" && e.role !== "select") { texts.push(e.value); where.push(["values", e.id]); }
        });
        const r = await ml.detect(texts, allowList(settings));
        mlOut = { blocks: [], labels: {}, values: {} };
        r.spans.forEach((spans, i) => {
            const [kind, key] = where[i];
            mlOut[kind][key] = spans;
        });
        timings.ml = performance.now() - t;
    }

    t = performance.now();
    const result = sanitizeObservation(raw, mlOut, vault, store);
    timings.sanitize = performance.now() - t;
    return { raw, ...result, timings };
}

// ------------------------------------------------------------------ agent loop
let running = false;
let stopRequested = false;

async function runAgent() {
    const taskText = $("task").value.trim();
    if (!taskText) { $("task").focus(); return; }
    const settings = await getSettings();
    const mode = document.querySelector("input[name=mode]:checked").value;
    await saveSettings({ mode });
    const vault = await getVault();
    const tab = await activeTab();
    if (!tab || !/^https?:/.test(tab.url || "")) {
        showSummary("bad", "Open a normal web page (http/https) first.");
        return;
    }

    running = true;
    stopRequested = false;
    $("run").disabled = true;
    $("stop").disabled = false;
    $("steps").innerHTML = "";

    const session = Math.random().toString(36).slice(2, 10);
    const store = new TokenStore();
    const history = [];
    const totals = { steps: 0, items: 0, leaksFixed: 0, serverLeaks: 0, bytes: 0, started: performance.now(), categories: {} };
    const sendScreenshot = mode === "thorough" || (mode === "balanced" && settings.screenshotBalanced);

    // the task itself may contain personal data
    let taskMl = [];
    if (mode !== "fast") taskMl = (await ml.detect([taskText], allowList(settings))).spans[0];
    const task = sanitizeTask(taskText, vault, store, taskMl);
    showSummary("running", `Running in <b>${mode}</b> mode…`, `Task sent as: ${tokens(task.text)}`);

    let outcome = { status: "stopped", text: "Stopped." };
    try {
        for (let step = 1; step <= settings.maxSteps; step++) {
            if (stopRequested) break;
            const stepT0 = performance.now();
            const card = addStepCard(step);

            // 1-3. perceive, ML, sanitize
            const obs = await observe(tab, mode, store, vault, settings);
            const timings = { ...obs.timings };

            // 4. redacted screenshot
            let shot = null;
            if (sendScreenshot) {
                shot = await captureRedacted({
                    tabId: tab.id, windowId: tab.windowId, raw: obs.raw, redactSpans: obs.redactSpans,
                    redactElements: obs.redactElements, vault, ocrVerify: mode === "thorough"
                });
                timings.screenshot = shot.captureMs;
                if (shot.ocrMs) timings.ocr = shot.ocrMs;
            }

            // 5. final leak check on the exact payload
            let payload = {
                session, step, task: task.text, planner: settings.planner,
                observation: obs.observation, history, vault_keys: Object.keys(vault).filter((k) => vault[k])
            };
            const check = finalLeakCheck(payload, vault, store);
            payload = check.payload;
            totals.leaksFixed += check.findings.length;
            if (shot) payload.screenshot = shot.dataUrl;

            // 6. plan
            const body = JSON.stringify(payload);
            const tNet = performance.now();
            const res = await fetch(`${settings.serverUrl}/api/plan`, {
                method: "POST", headers: { "content-type": "application/json" }, body
            });
            if (!res.ok) throw new Error(`Planner server error ${res.status}`);
            const plan = await res.json();
            const roundTrip = performance.now() - tNet;
            timings.plan = plan.plan_ms || 0;
            timings.network = Math.max(0, roundTrip - timings.plan);

            const action = plan.action;
            const serverLeaks = plan.server_leak_check?.leaks?.length || 0;
            totals.serverLeaks += serverLeaks;
            totals.bytes += body.length;
            totals.items += obs.stats.items;
            for (const [k, v] of Object.entries(obs.stats.categories)) totals.categories[k] = (totals.categories[k] || 0) + v;

            // 7. execute (with real values, locally)
            let result = "ok";
            if (!["done", "fail"].includes(action.type)) {
                const { action: concrete, missing } = detokenize(action, vault, store);
                if (missing.length) {
                    result = `error: vault has no value for ${missing.join(", ")}`;
                } else {
                    const tExec = performance.now();
                    const urlBefore = (await chrome.tabs.get(tab.id)).url;
                    let r;
                    if (concrete.type === "navigate") {
                        await chrome.tabs.update(tab.id, { url: concrete.url });
                        r = { ok: true };
                    } else {
                        r = await chrome.tabs.sendMessage(tab.id, { action: "AGENT_EXECUTE", command: concrete }, { frameId: 0 })
                            .catch((err) => ({ ok: true, note: String(err) })); // the page may unload during a click
                    }
                    if (!r?.ok) result = `error: ${r?.error || "failed"}`;
                    await sleep(150);
                    const tabNow = await chrome.tabs.get(tab.id);
                    if (concrete.type === "navigate" || concrete.type === "click" || tabNow.url !== urlBefore || tabNow.status !== "complete") {
                        await waitForPage(tab.id);
                    }
                    timings.execute = performance.now() - tExec;
                }
            }
            timings.total = performance.now() - stepT0;

            history.push({ action, result, url: obs.observation.url, submit: plan.submit, group: plan.group, label: plan.label });
            totals.steps = step;

            const entry = {
                time: new Date().toISOString(), session, step, mode, task: task.text,
                url: obs.observation.url, bytes: body.length, screenshot_sent: Boolean(shot),
                protected: obs.stats, tokens_total: store.size,
                local_check: { fixed: check.findings.length, categories: check.findings.map((f) => f.category) },
                server_check: plan.server_leak_check, planner: plan.planner, warning: plan.warning,
                action, reasoning: plan.reasoning, result,
                timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])),
                screenshot_boxes: shot ? { blacked_out: shot.boxes, ocr_caught: shot.ocrCaught, frames_hidden: shot.hiddenFrames } : null
            };
            await addLedger(entry);
            fillStepCard(card, entry, payload, shot);

            if (action.type === "done") { outcome = { status: "ok", text: action.summary || "Task completed." }; break; }
            if (action.type === "fail") { outcome = { status: "bad", text: action.reason || "The planner could not complete the task." }; break; }
            if (step === settings.maxSteps) outcome = { status: "bad", text: `Stopped after ${step} steps.` };
            if (settings.slowMo) await sleep(800);
        }
    } catch (err) {
        console.error(err);
        outcome = { status: "bad", text: String(err.message || err) };
    } finally {
        running = false;
        $("run").disabled = false;
        $("stop").disabled = true;
    }

    const secs = ((performance.now() - totals.started) / 1000).toFixed(1);
    const cats = Object.entries(totals.categories).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
    showSummary(outcome.status, tokens(outcome.text), [
        `${totals.steps} steps`, `${secs} s`, `${store.size} values tokenized`,
        `${(totals.bytes / 1024).toFixed(0)} KB sent`,
        `server leak check: ${totals.serverLeaks === 0 ? "0 leaks" : totals.serverLeaks + " flagged"}`,
        totals.leaksFixed ? `${totals.leaksFixed} caught by final check` : null,
        cats ? `hidden: ${cats}` : null
    ].filter(Boolean).map((x) => `<span>${x}</span>`).join(""));
    renderLedger();
}

// ------------------------------------------------------------------ UI: steps
function showSummary(kind, text, extra = "") {
    const el = $("summary");
    el.className = `summary ${kind}`;
    el.innerHTML = `<div class="big">${kind === "ok" ? "✓ " : kind === "bad" ? "✕ " : ""}${text}</div>${extra ? `<div class="kv">${extra}</div>` : ""}`;
}

function addStepCard(step) {
    const card = document.createElement("div");
    card.className = "step";
    card.innerHTML = `<div class="head"><span class="n">Step ${step}</span><span class="pill grey">reading page…</span></div>`;
    $("steps").prepend(card);
    return card;
}

const TIMING_COLORS = { perceive: "#60a5fa", ml: "#a78bfa", sanitize: "#f472b6", screenshot: "#fbbf24", ocr: "#fb923c", network: "#94a3b8", plan: "#34d399", execute: "#2563eb" };

function fillStepCard(card, e, payload, shot) {
    const t = e.timings;
    const parts = Object.keys(TIMING_COLORS).filter((k) => t[k]);
    const sum = parts.reduce((n, k) => n + t[k], 0) || 1;
    const bar = parts.map((k) => `<span style="width:${(t[k] / sum * 100).toFixed(1)}%;background:${TIMING_COLORS[k]}" title="${k} ${t[k]} ms"></span>`).join("");
    const legend = parts.map((k) => `<span><i style="background:${TIMING_COLORS[k]}"></i>${k} ${t[k]}ms</span>`).join("");
    const serverLeaks = e.server_check?.leaks?.length || 0;
    const cats = Object.entries(e.protected.categories).map(([k, v]) => `${k}×${v}`).join(" ");

    card.innerHTML = `
      <div class="head">
        <span class="n">Step ${e.step}</span>
        <span class="pill ${e.result === "ok" ? "grey" : "bad"}">${esc(e.action.type)}</span>
        <span class="pill ${serverLeaks ? "bad" : "ok"}">${serverLeaks ? serverLeaks + " leak(s)" : "0 leaks"}</span>
        <span class="pill grey">${e.protected.items} hidden</span>
        <span class="pill grey">${(e.bytes / 1024).toFixed(1)} KB</span>
        <span class="pill grey">${t.total} ms</span>
      </div>
      <div class="body">
        <div class="action">${tokens(JSON.stringify(e.action))}</div>
        <div class="reason">${tokens(e.reasoning || "")}</div>
        ${e.result !== "ok" ? `<div class="pill bad">${esc(e.result)}</div>` : ""}
        ${e.warning ? `<div class="pill warn" title="${esc(e.warning)}">LLM failed, offline planner used</div>` : ""}
        <div class="bar">${bar}</div><div class="legend">${legend}</div>
        <details><summary>What was hidden (${e.protected.items})</summary>
          <pre>${esc(cats || "nothing on this page")}\nby: ${esc(Object.entries(e.protected.sources).map(([k, v]) => `${k} ${v}`).join(", "))}${e.local_check.fixed ? `\nfinal check caught: ${esc(e.local_check.categories.join(", "))}` : ""}${shot ? `\nscreenshot: ${shot.boxes} boxes, ${shot.ocrCaught} caught by OCR, ${shot.hiddenFrames} frames hidden` : ""}</pre></details>
        <details><summary>Exactly what was sent</summary><pre>${tokens(JSON.stringify({ ...payload, screenshot: payload.screenshot ? "(redacted image below)" : undefined }, null, 1))}</pre></details>
        ${shot ? `<img class="shot" src="${shot.dataUrl}" alt="redacted screenshot sent to the planner">` : ""}
      </div>`;
    card.querySelector("img.shot")?.addEventListener("click", (ev) => window.open(ev.target.src));
}

// ------------------------------------------------------------------ preview (no network)
async function preview() {
    const settings = await getSettings();
    const mode = document.querySelector("input[name=mode]:checked").value;
    const vault = await getVault();
    const tab = await activeTab();
    if (!/^https?:/.test(tab?.url || "")) { showSummary("bad", "Open a normal web page first."); return; }
    const store = new TokenStore();
    const t0 = performance.now();
    const obs = await observe(tab, mode, store, vault, settings);
    let shot = null;
    if (mode === "thorough" || settings.screenshotBalanced) {
        shot = await captureRedacted({ tabId: tab.id, windowId: tab.windowId, raw: obs.raw, redactSpans: obs.redactSpans, redactElements: obs.redactElements, vault, ocrVerify: mode === "thorough" });
    }
    const ms = Math.round(performance.now() - t0);
    showSummary("ok", `Preview (${mode}): ${obs.stats.items} items hidden in ${ms} ms. Nothing was sent.`,
        Object.entries(obs.stats.categories).map(([k, v]) => `<span>${k} ${v}</span>`).join(""));
    $("steps").innerHTML = `<div class="step"><div class="head"><span class="n">What the planner would see</span></div><div class="body">
      <pre>${tokens(obs.observation.text.map((x) => x.text).join("\n"))}</pre>
      <details><summary>Elements (${obs.observation.elements.length})</summary><pre>${tokens(obs.observation.elements.map((e) => `#${e.id} ${e.role} "${e.label}"${e.value ? " = " + e.value : ""}${e.sensitive ? " [" + e.sensitive + " field]" : ""}`).join("\n"))}</pre></details>
      <details><summary>Timings</summary><pre>${esc(JSON.stringify(Object.fromEntries(Object.entries(obs.timings).map(([k, v]) => [k, Math.round(v)])), null, 1))}</pre></details>
      ${shot ? `<img class="shot" src="${shot.dataUrl}">` : ""}</div></div>`;
}

// ------------------------------------------------------------------ redact page demo (old feature)
async function redactPage(restore) {
    const tab = await activeTab();
    await ensureContentScript(tab.id);
    const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
    let n = 0;
    for (const f of frames) {
        const r = await chrome.tabs.sendMessage(tab.id, { action: restore ? "RESTORE_PAGE" : "SCAN_PAGE" }, { frameId: f.frameId }).catch(() => null);
        n += r?.total || 0;
    }
    showSummary("ok", restore ? "Page restored." : `Redacted ${n} items on the page (rules only). This changes the page itself; the agent never does that.`);
}

// ------------------------------------------------------------------ ledger tab
async function renderLedger() {
    const ledger = await getLedger();
    const leaks = ledger.reduce((n, e) => n + (e.server_check?.leaks?.length || 0), 0);
    const items = ledger.reduce((n, e) => n + (e.protected?.items || 0), 0);
    const avg = ledger.length ? Math.round(ledger.reduce((n, e) => n + (e.timings?.total || 0), 0) / ledger.length) : 0;
    $("ledgerStats").innerHTML = `
      <div class="stat"><b>${ledger.length}</b><span>requests sent</span></div>
      <div class="stat"><b style="color:${leaks ? "var(--bad)" : "var(--ok)"}">${leaks}</b><span>leaks found by server</span></div>
      <div class="stat"><b>${items}</b><span>values hidden</span></div>
      <div class="stat"><b>${avg} ms</b><span>average step time</span></div>`;
    $("ledger").innerHTML = ledger.slice(0, 100).map((e) => `
      <div class="ledger-row">
        <div class="meta">${esc(new Date(e.time).toLocaleString())} · ${esc(e.mode)} · step ${e.step} · ${(e.bytes / 1024).toFixed(1)} KB${e.screenshot_sent ? " + screenshot" : ""}</div>
        <div>${tokens(e.url)}</div>
        <div>${tokens(JSON.stringify(e.action))}</div>
        <div class="meta">hidden: ${esc(Object.entries(e.protected?.categories || {}).map(([k, v]) => `${k}×${v}`).join(" ") || "none")} · server check: ${(e.server_check?.leaks?.length || 0) === 0 ? "clean" : "FLAGGED"} · ${e.timings?.total} ms</div>
      </div>`).join("") || '<p class="hint">No requests yet.</p>';
}

// ------------------------------------------------------------------ vault tab
async function renderVault() {
    const vault = await getVault();
    $("vaultForm").innerHTML = Object.entries(VAULT_FIELDS).map(([key, f]) =>
        `<label for="v_${key}">${esc(f.label)}</label><input type="text" id="v_${key}" data-key="${key}" value="${esc(vault[key] || "")}" autocomplete="off">`).join("");
}
async function saveVault() {
    const vault = {};
    document.querySelectorAll("#vaultForm input").forEach((i) => { if (i.value.trim()) vault[i.dataset.key] = i.value.trim(); });
    await chrome.storage.local.set({ vault });
    $("vaultSaved").classList.remove("hidden");
    setTimeout(() => $("vaultSaved").classList.add("hidden"), 1500);
}

// ------------------------------------------------------------------ settings tab
async function renderSettings() {
    const s = await getSettings();
    $("serverUrl").value = s.serverUrl;
    $("planner").value = s.planner;
    $("maxSteps").value = s.maxSteps;
    $("allowList").value = s.allowList;
    $("screenshotBalanced").checked = s.screenshotBalanced;
    $("slowMo").checked = s.slowMo;
    document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
}

// ------------------------------------------------------------------ wiring
document.querySelectorAll("nav.tabs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("nav.tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === "ledger") renderLedger();
}));
document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => { $("task").value = c.dataset.task; }));
$("run").addEventListener("click", () => { if (!running) runAgent(); });
$("stop").addEventListener("click", () => { stopRequested = true; $("stop").disabled = true; });
$("preview").addEventListener("click", () => preview().catch((e) => showSummary("bad", esc(e.message))));
$("redactPage").addEventListener("click", () => redactPage(false));
$("restorePage").addEventListener("click", () => redactPage(true));
$("exportLedger").addEventListener("click", async () => {
    const blob = new Blob([JSON.stringify(await getLedger(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `privacy-ledger-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;
    a.click();
});
$("clearLedger").addEventListener("click", async () => { await chrome.storage.local.set({ ledger: [] }); renderLedger(); });
$("loadDemo").addEventListener("click", async () => { await chrome.storage.local.set({ vault: DEMO_VAULT }); renderVault(); });
$("clearVault").addEventListener("click", async () => { await chrome.storage.local.set({ vault: {} }); renderVault(); });
$("saveVault").addEventListener("click", saveVault);
$("saveSettings").addEventListener("click", async () => {
    await saveSettings({
        serverUrl: $("serverUrl").value.trim().replace(/\/$/, "") || DEFAULT_SETTINGS.serverUrl,
        planner: $("planner").value,
        maxSteps: Math.max(1, Math.min(100, Number($("maxSteps").value) || 30)),
        allowList: $("allowList").value,
        screenshotBalanced: $("screenshotBalanced").checked,
        slowMo: $("slowMo").checked
    });
    $("settingsSaved").classList.remove("hidden");
    setTimeout(() => $("settingsSaved").classList.add("hidden"), 1500);
    checkServer();
    ml.init(allowList(await getSettings()));
});

(async () => {
    // first run: demo vault so the demo works out of the box
    const { vault } = await chrome.storage.local.get("vault");
    if (!vault) await chrome.storage.local.set({ vault: DEMO_VAULT });
    await renderSettings();
    await renderVault();
    checkServer();
    setInterval(checkServer, 15000);
    startModel();
})();

// test hook (used by the automated end-to-end test)
window.__agent = {
    runAgent, preview, getLedger, getSettings, saveSettings,
    // sanitize a tab without sending anything (privacy evaluation)
    async sanitizeTab(tabId, mode) {
        const tab = await chrome.tabs.get(tabId);
        const t0 = performance.now();
        const r = await observe(tab, mode, new TokenStore(), await getVault(), await getSettings());
        return { observation: r.observation, stats: r.stats, timings: r.timings, ms: performance.now() - t0 };
    }
};
