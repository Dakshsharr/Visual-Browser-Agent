#!/usr/bin/env node
// Starts two servers (no npm install needed, Node 18+):
//
//   Planner  http://localhost:8787   - receives SANITIZED observations, returns the next action
//            http://localhost:8787/inspector   - live view of everything the planner received
//   Demo     http://localhost:8788   - a fictional website the agent works on (forms with personal data)
//
// Configure the LLM in server/.env (see .env.example). Without a key the offline planner is used.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { plan } = require("./planner");
const { findLeaks, countTokens } = require("./leakcheck");

// ------------------------------------------------------------------ config
function loadEnv(file) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) {
            process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
        }
    }
}
loadEnv(path.join(__dirname, ".env"));

function config() {
    const env = process.env;
    let provider = (env.LLM_PROVIDER || "").toLowerCase();
    if (!provider) {
        if (env.ANTHROPIC_API_KEY) provider = "anthropic";
        else if (env.OPENAI_API_KEY || env.LLM_BASE_URL) provider = "openai";
        else provider = "heuristic";
    }
    const defaults = { anthropic: "claude-haiku-5-5", openai: "gpt-4o-mini", heuristic: "rules" };
    return {
        provider,
        model: env.LLM_MODEL || defaults[provider] || "gpt-4o-mini",
        anthropicKey: env.ANTHROPIC_API_KEY,
        anthropicBaseUrl: env.ANTHROPIC_BASE_URL || "https://api.anthropic.com",
        openaiKey: env.OPENAI_API_KEY,
        openaiBaseUrl: env.LLM_BASE_URL || "https://api.openai.com/v1",
        vision: env.LLM_VISION !== "false",
        plannerPort: Number(env.PLANNER_PORT || 8787),
        demoPort: Number(env.DEMO_PORT || 8788)
    };
}
const CFG = config();

// ------------------------------------------------------------------ helpers
const LOG = [];          // last requests the planner received (for the inspector)
const SUBMISSIONS = [];  // forms submitted on the demo site

function send(res, status, body, type = "application/json") {
    res.writeHead(status, {
        "content-type": type,
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "cache-control": "no-store"
    });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
}

function readBody(req, limit = 15 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", (c) => {
            size += c.length;
            if (size > limit) { reject(new Error("Request too large")); req.destroy(); }
            else chunks.push(c);
        });
        req.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            const type = req.headers["content-type"] || "";
            try {
                if (type.includes("application/json")) resolve(raw ? JSON.parse(raw) : {});
                else if (type.includes("application/x-www-form-urlencoded")) resolve(Object.fromEntries(new URLSearchParams(raw)));
                else resolve(raw);
            } catch (e) { reject(e); }
        });
        req.on("error", reject);
    });
}

function serveStatic(res, root, urlPath) {
    let file = path.normalize(path.join(root, decodeURIComponent(urlPath)));
    if (!file.startsWith(root)) return send(res, 403, "Forbidden", "text/plain");
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file) && fs.existsSync(file + ".html")) file += ".html";
    if (!fs.existsSync(file)) return send(res, 404, "Not found", "text/plain");
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
    send(res, 200, fs.readFileSync(file), types[path.extname(file)] || "application/octet-stream");
}

// ------------------------------------------------------------------ planner server
const planner = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
        if (req.method === "OPTIONS") return send(res, 204, "");

        if (url.pathname === "/api/health") {
            return send(res, 200, { ok: true, provider: CFG.provider, model: CFG.model, vision: CFG.vision });
        }

        if (url.pathname === "/api/plan" && req.method === "POST") {
            const t0 = Date.now();
            const body = await readBody(req);
            const { screenshot, ...rest } = body;

            // Independent audit: does the request contain raw personal data?
            const leaks = findLeaks(rest);
            const tokens = countTokens(rest);

            const result = await plan(CFG, { ...rest, screenshot });
            const entry = {
                time: new Date().toISOString(),
                session: body.session,
                step: body.step,
                task: body.task,
                bytes: Number(req.headers["content-length"] || 0),
                has_screenshot: Boolean(screenshot),
                screenshot: screenshot || null,
                leaks,
                tokens,
                observation: body.observation,
                history: body.history,
                response: { action: result.action, reasoning: result.reasoning, planner: result.planner, warning: result.warning },
                plan_ms: Date.now() - t0
            };
            LOG.unshift(entry);
            LOG.length = Math.min(LOG.length, 60);

            const flag = leaks.length ? `  !! ${leaks.length} possible leak(s)` : "";
            console.log(`[plan] step ${body.step} ${result.planner} -> ${JSON.stringify(result.action)} (${entry.plan_ms} ms, ${entry.bytes} B)${flag}`);

            return send(res, 200, {
                action: result.action,
                reasoning: result.reasoning,
                planner: result.planner,
                warning: result.warning,
                submit: result.submit,
                group: result.group,
                label: result.label,
                usage: result.usage,
                plan_ms: entry.plan_ms,
                server_leak_check: { leaks, ...tokens }
            });
        }

        if (url.pathname === "/api/log") {
            const full = url.searchParams.get("full") === "1";
            return send(res, 200, LOG.map((e) => (full ? e : { ...e, screenshot: e.screenshot ? "(image)" : null })));
        }

        if (url.pathname === "/api/log/clear" && req.method === "POST") {
            LOG.length = 0;
            return send(res, 200, { ok: true });
        }

        if (url.pathname === "/" || url.pathname === "/inspector") {
            return serveStatic(res, path.join(__dirname, "public"), "inspector.html");
        }

        return send(res, 404, { error: "not found" });
    } catch (err) {
        console.error(err);
        return send(res, 500, { error: String(err.message || err) });
    }
});

// ------------------------------------------------------------------ demo website
const demoRoot = path.join(__dirname, "demo");
const demo = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
        if (url.pathname === "/api/submit" && req.method === "POST") {
            const body = await readBody(req);
            const ref = "REF" + Date.now().toString().slice(-8);
            SUBMISSIONS.unshift({ time: new Date().toISOString(), ref, form: body._form || "form", data: body });
            SUBMISSIONS.length = Math.min(SUBMISSIONS.length, 50);
            console.log(`[demo] form "${body._form}" submitted, ref ${ref}`);
            return send(res, 200, { ok: true, ref });
        }
        if (url.pathname === "/api/submissions") return send(res, 200, SUBMISSIONS);
        return serveStatic(res, demoRoot, url.pathname);
    } catch (err) {
        return send(res, 500, { error: String(err.message || err) });
    }
});

if (require.main === module) {
    // Keep the planner and demo local to this machine. The planner can use
    // configured API credentials, so it must not be exposed to the LAN.
    planner.listen(CFG.plannerPort, "127.0.0.1", () => {
        console.log(`Planner   http://localhost:${CFG.plannerPort}   (provider: ${CFG.provider}, model: ${CFG.model})`);
        console.log(`Inspector http://localhost:${CFG.plannerPort}/inspector`);
    });
    demo.listen(CFG.demoPort, "127.0.0.1", () => console.log(`Demo site http://localhost:${CFG.demoPort}`));
}

module.exports = { planner, demo, CFG };
