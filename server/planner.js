// Planning: decides the next browser action from a SANITIZED observation.
//
// Two planners:
//   - heuristic: offline, deterministic, no API key. Good for form tasks and demos.
//   - llm:       Claude (Anthropic API) or any OpenAI-compatible API
//                (OpenAI, Groq, OpenRouter, Gemini's OpenAI endpoint, local Ollama / LM Studio).
// If the LLM fails or returns something invalid, the heuristic planner is used instead.

const ACTION_TYPES = ["click", "type", "select", "check", "scroll", "navigate", "wait", "done", "fail"];

// ------------------------------------------------------------------ vault keys
// Field label words -> key in the user's local vault. Checked in this order, first match wins
// (specific keys before generic ones, e.g. "father's name" before "name").
const VAULT_FIELDS = [
    ["father_name", ["father", "guardian"]],
    ["mother_name", ["mother"]],
    ["email", ["email", "e mail", "mail id"]],
    ["ifsc", ["ifsc"]],
    ["bank_account", ["account number", "account no", "bank account", "a c no", "acct"]],
    ["aadhaar", ["aadhaar", "aadhar", "uid"]],
    ["pan", ["pan"]],
    ["dob", ["date of birth", "dob", "birth date", "birthday"]],
    ["phone", ["mobile", "phone", "contact number", "cell"]],
    ["gender", ["gender", "sex"]],
    ["pincode", ["pin code", "pincode", "postal code", "zip"]],
    ["state", ["state"]],
    ["city", ["city", "district", "town"]],
    ["annual_income", ["income", "annual"]],
    ["occupation", ["occupation", "profession"]],
    ["course", ["course", "programme", "program", "degree"]],
    ["college", ["college", "institute", "university", "school"]],
    ["first_name", ["first name", "given name"]],
    ["last_name", ["last name", "surname", "family name"]],
    ["username", ["username", "user name", "user id", "login id"]],
    ["address", ["address", "residence", "street"]],
    ["full_name", ["full name", "name", "applicant", "student name", "candidate"]]
];

const SUBMIT_WORDS = /\b(submit|apply|save|update|send|register|continue|proceed|confirm|next)\b/i;
const SUCCESS_WORDS = /\b(success(fully)?|submitted|thank you|received|message sent|reference (no|number|id)|ticket (no|number|id)|application id)\b/i;
const CONSENT_WORDS = /\b(agree|declare|consent|accept|confirm|certify)\b/i;
const FORM_INTENT = /\b(fill|apply|submit|update|send|contact|register|book|enter|complete|message|write)\b/i;
const STOP_WORDS = new Set("the a an to for of on in and my me with please this that page form from into fill out complete open go using details detail your our".split(" "));

const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function vaultKeyFor(label, available) {
    const text = ` ${norm(label)} `;
    for (const [key, words] of VAULT_FIELDS) {
        if (available && !available.includes(key)) continue;
        if (words.some((w) => text.includes(` ${w} `))) return key;
    }
    return null;
}

function actedOn(history, url) {
    const ids = new Set();
    const clicked = new Set();
    for (const h of history || []) {
        if (h.url !== url || !h.action) continue;
        if (h.action.element != null) ids.add(h.action.element);
        if (h.action.type === "click") clicked.add(h.action.element);
    }
    return { ids, clicked };
}

// ------------------------------------------------------------------ heuristic planner
function heuristicPlan({ task, observation, history, vault_keys }) {
    const obs = observation;
    const elements = (obs.elements || []).filter((e) => e.visible !== false && !e.disabled);
    const { ids: done, clicked } = actedOn(history, obs.url);
    const pageText = (obs.text || []).map((t) => t.text).join(" ");
    const steps = (history || []).length;

    if (steps >= 40) return { action: { type: "fail", reason: "Too many steps" }, reasoning: "Step limit reached." };

    // 1. Finished? (a success message after we clicked something on this site)
    const submittedBefore = (history || []).some((h) => h.action?.type === "click" && h.submit);
    if (submittedBefore && SUCCESS_WORDS.test(pageText)) {
        const line = (obs.text || []).find((t) => SUCCESS_WORDS.test(t.text));
        return { action: { type: "done", summary: line ? line.text.slice(0, 200) : "Form submitted." },
                 reasoning: "The page shows a success message after submitting." };
    }

    // 1b. Navigation-only task ("open my profile"): done once a click took us to a new page
    const last = (history || [])[history.length - 1];
    if (!FORM_INTENT.test(task) && last?.action?.type === "click" && last.url !== obs.url) {
        return { action: { type: "done", summary: `Opened "${obs.title}".` },
                 reasoning: "The requested page is open." };
    }

    // 2. Fill the next empty field we have data for
    const quoted = (task.match(/["“]([^"”]+)["”]/) || [])[1];
    for (const e of elements) {
        if (done.has(e.id)) continue;
        const label = e.label || e.placeholder || e.name || "";

        if (e.role === "checkbox") {
            if (!e.checked && CONSENT_WORDS.test(label)) {
                return { action: { type: "check", element: e.id, checked: true },
                         reasoning: `Tick the consent box "${label}".` };
            }
            continue;
        }
        if (e.role === "radio") {
            const key = vaultKeyFor(e.group || label, vault_keys);
            if (key && !e.checked && !(history || []).some((h) => h.url === obs.url && h.group === e.group && e.group)) {
                return { action: { type: "select", element: e.id, option: `{{vault.${key}}}` }, group: e.group,
                         reasoning: `Choose ${key.replace("_", " ")} in "${e.group || label}".` };
            }
            continue;
        }
        if (!["textbox", "textarea", "select", "combobox"].includes(e.role)) continue;
        if (e.value && e.value !== "" && e.role !== "select") continue;
        if (e.role === "select" && e.value && !/^(select|choose|--|-)/i.test(e.value)) continue;
        if (e.type === "search") continue;

        const key = vaultKeyFor(label, vault_keys);
        if (key) {
            if (e.role === "select") {
                return { action: { type: "select", element: e.id, option: `{{vault.${key}}}` },
                         reasoning: `Choose the ${key.replace("_", " ")} from the user's vault in "${label}".` };
            }
            return { action: { type: "type", element: e.id, text: `{{vault.${key}}}` },
                     reasoning: `Fill "${label}" with the user's ${key.replace("_", " ")} (vault token, value stays on device).` };
        }
        if (e.role === "textarea" && quoted) {
            return { action: { type: "type", element: e.id, text: quoted },
                     reasoning: `Type the message from the task into "${label}".` };
        }
    }

    // 3. All fillable fields done: submit (once per page)
    const hasForm = elements.some((e) => ["textbox", "textarea", "select", "checkbox", "radio"].includes(e.role));
    if (hasForm) {
        const submit = elements.find((e) => (e.role === "button" || e.type === "submit") && SUBMIT_WORDS.test(e.label || e.text || "") && !clicked.has(e.id));
        if (submit) {
            return { action: { type: "click", element: submit.id }, submit: true,
                     reasoning: `All fields I have data for are filled; click "${submit.label || submit.text}".` };
        }
    }

    // 4. Navigate towards the task: link/button sharing the most words with the task
    const taskWords = norm(task).split(" ").filter((w) => w.length > 2 && !STOP_WORDS.has(w));
    let best = null;
    let bestScore = 0;
    const clickedLabels = new Set((history || []).filter((h) => h.action?.type === "click").map((h) => h.label));
    for (const e of elements) {
        if (!["link", "button", "tab", "menuitem"].includes(e.role) || clicked.has(e.id)) continue;
        if (clickedLabels.has(e.label || e.text)) continue;   // don't go round in circles
        const words = norm(e.label || e.text).split(" ");
        const score = taskWords.filter((w) => words.some((x) => x.startsWith(w) || w.startsWith(x) && x.length > 3)).length;
        if (score > bestScore) { best = e; bestScore = score; }
    }
    if (best) {
        return { action: { type: "click", element: best.id }, label: best.label || best.text,
                 reasoning: `Open "${best.label || best.text}", which matches the task.` };
    }

    if (obs.scroll && obs.scroll.y + obs.viewport.height < obs.scroll.max - 20 && !(history || []).slice(-2).every((h) => h.action?.type === "scroll")) {
        return { action: { type: "scroll", direction: "down" }, reasoning: "Nothing to do in view; scroll down to see more." };
    }

    return { action: { type: "fail", reason: "No field, button or link on this page matches the task." },
             reasoning: "The offline planner could not find a next step." };
}

// ------------------------------------------------------------------ LLM planner
const SYSTEM_PROMPT = `You are the planning module of a privacy-preserving browser agent.

You get a SANITIZED observation of the user's current web page: interactive elements (with numeric ids), visible text, and sometimes a screenshot with personal data blacked out and element ids drawn as numbered boxes.
All personal data was removed on the user's device before it reached you:
- [CATEGORY_n] tokens (e.g. [NAME_1], [AADHAAR_1]) stand for values shown on the page. The same value always gets the same token.
- {{vault.key}} tokens stand for the user's own stored details. Available keys are listed in vault_keys.
You never see real values and must never invent personal data. To type the user's details, use vault tokens, e.g. {"type":"type","element":12,"text":"{{vault.email}}"}. To choose an option from the user's details, e.g. {"type":"select","element":7,"option":"{{vault.state}}"}. You may also reuse page tokens like [NAME_1]. Tokens are replaced with real values on the device after you answer.

Reply with ONLY one JSON object, no markdown:
{"reasoning": "<one short sentence>", "action": <action>}

Actions:
{"type":"click","element":<id>}
{"type":"type","element":<id>,"text":"<text or tokens>"}
{"type":"select","element":<id>,"option":"<option text or token>"}   (dropdowns and radio groups)
{"type":"check","element":<id>,"checked":true|false}
{"type":"scroll","direction":"down"|"up"}
{"type":"navigate","url":"<url>"}
{"type":"wait","ms":<milliseconds>}
{"type":"done","summary":"<what was achieved>"}
{"type":"fail","reason":"<why the task cannot be done>"}

Rules: one action per reply; only use element ids from the current observation; do not re-fill fields that already have a value; do not submit twice; tick consent/declaration boxes only if the task implies submitting; when the page confirms the task is finished, reply with done.`;

function buildUserPrompt({ task, observation, history, vault_keys }) {
    const recent = (history || []).slice(-12).map((h, i) =>
        `${i + 1}. ${JSON.stringify(h.action)} -> ${h.result || "ok"}${h.url ? ` (on ${h.url})` : ""}`).join("\n");
    return [
        `TASK: ${task}`,
        `VAULT_KEYS: ${JSON.stringify(vault_keys || [])}`,
        `PREVIOUS ACTIONS:\n${recent || "(none)"}`,
        `OBSERVATION:\n${JSON.stringify(compactObservation(observation))}`
    ].join("\n\n");
}

// Keeps the prompt small: drops empty fields and boxes.
function compactObservation(obs) {
    return {
        url: obs.url,
        title: obs.title,
        scroll: obs.scroll,
        elements: (obs.elements || []).filter((e) => e.visible !== false).map((e) => {
            const o = { id: e.id, role: e.role };
            for (const k of ["type", "label", "text", "placeholder", "value", "checked", "required", "disabled", "options", "group", "href", "sensitive"]) {
                if (e[k] !== undefined && e[k] !== "" && e[k] !== false && !(Array.isArray(e[k]) && !e[k].length)) o[k] = e[k];
            }
            return o;
        }),
        text: (obs.text || []).map((t) => t.text)
    };
}

function parseJson(text) {
    if (!text) return null;
    const cleaned = text.replace(/```(?:json)?/g, "");
    const start = cleaned.indexOf("{");
    if (start === -1) return null;
    let depth = 0;
    for (let i = start; i < cleaned.length; i++) {
        if (cleaned[i] === "{") depth++;
        else if (cleaned[i] === "}" && --depth === 0) {
            try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
        }
    }
    return null;
}

function validate(result, observation) {
    const action = result && (result.action || (result.type ? result : null));
    if (!action || !ACTION_TYPES.includes(action.type)) return null;
    const ids = new Set((observation.elements || []).map((e) => e.id));
    if (["click", "type", "select", "check"].includes(action.type) && !ids.has(Number(action.element))) return null;
    if (action.element != null) action.element = Number(action.element);
    return { action, reasoning: String(result.reasoning || "").slice(0, 400) };
}

async function callAnthropic(cfg, system, user, screenshot) {
    const content = [{ type: "text", text: user }];
    if (screenshot) {
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: screenshot.replace(/^data:image\/\w+;base64,/, "") } });
    }
    const res = await fetch(`${cfg.anthropicBaseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: cfg.model, max_tokens: 500, temperature: 0, system, messages: [{ role: "user", content }] })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
    return { text: (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join(""), usage: data.usage };
}

async function callOpenAI(cfg, system, user, screenshot) {
    const content = screenshot
        ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: screenshot } }]
        : user;
    const headers = { "content-type": "application/json" };
    if (cfg.openaiKey) headers.authorization = `Bearer ${cfg.openaiKey}`;
    const res = await fetch(`${cfg.openaiBaseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: cfg.model, temperature: 0, max_tokens: 500,
                               messages: [{ role: "system", content: system }, { role: "user", content }] })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`LLM API ${res.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
    return { text: data.choices?.[0]?.message?.content || "", usage: data.usage };
}

async function llmPlan(cfg, req) {
    const user = buildUserPrompt(req);
    const call = cfg.provider === "anthropic" ? callAnthropic : callOpenAI;
    const screenshot = cfg.vision ? req.screenshot : null;
    const { text, usage } = await call(cfg, SYSTEM_PROMPT, user, screenshot);
    const parsed = validate(parseJson(text), req.observation);
    if (!parsed) throw new Error(`LLM reply was not a valid action: ${text.slice(0, 200)}`);
    return { ...parsed, usage, prompt_chars: user.length };
}

// ------------------------------------------------------------------ entry point
async function plan(cfg, req) {
    const want = req.planner || "auto";
    const useLlm = want === "llm" || (want === "auto" && cfg.provider !== "heuristic");
    if (useLlm && cfg.provider !== "heuristic") {
        try {
            const r = await llmPlan(cfg, req);
            return { ...r, planner: `${cfg.provider}:${cfg.model}` };
        } catch (err) {
            const r = heuristicPlan(req);
            return { ...r, planner: "heuristic (LLM fallback)", warning: String(err.message || err).slice(0, 300) };
        }
    }
    return { ...heuristicPlan(req), planner: "heuristic" };
}

module.exports = { plan, heuristicPlan, vaultKeyFor, SYSTEM_PROMPT, buildUserPrompt, parseJson, validate };
