// ==================================================================
// Sanitizer: turns the raw observation from the page into the version
// that is allowed to leave the device.
//
// Personal data found by three detectors is replaced with tokens:
//   rule  - regex + checksums + label context (rule.js, context-rules.js)
//   ml    - on-device PII model (names, addresses, usernames)
//   vault - the user's own stored details, matched exactly
// The same value always gets the same token ([AADHAAR_1]) for the whole
// task. The token -> value map stays in memory in the side panel; only
// tokens are sent. detokenize() puts real values back into an action
// right before it runs on the page.
// ==================================================================

// Vault fields: key -> token category. Only identifying values are searched
// for on pages (gender, state, occupation are too generic to match).
export const VAULT_FIELDS = {
    full_name: { label: "Full name", category: "NAME", match: true },
    first_name: { label: "First name", category: "NAME", match: false },
    last_name: { label: "Last name", category: "NAME", match: false },
    father_name: { label: "Father's / guardian's name", category: "NAME", match: true },
    mother_name: { label: "Mother's name", category: "NAME", match: true },
    email: { label: "Email", category: "EMAIL", match: true },
    phone: { label: "Mobile number", category: "PHONE", match: true },
    dob: { label: "Date of birth (YYYY-MM-DD)", category: "DOB", match: true },
    gender: { label: "Gender", category: "GENDER", match: false },
    address: { label: "Address", category: "ADDRESS", match: true },
    city: { label: "City", category: "LOCATION", match: false },
    state: { label: "State", category: "LOCATION", match: false },
    pincode: { label: "PIN code", category: "PIN", match: true },
    aadhaar: { label: "Aadhaar number", category: "AADHAAR", match: true },
    pan: { label: "PAN", category: "PAN", match: true },
    bank_account: { label: "Bank account number", category: "ACCOUNT", match: true },
    ifsc: { label: "IFSC", category: "IFSC", match: true },
    annual_income: { label: "Annual family income (Rs.)", category: "FINANCIAL", match: false },
    occupation: { label: "Occupation", category: "OCCUPATION", match: false },
    course: { label: "Course", category: "EDUCATION", match: false },
    college: { label: "College", category: "EDUCATION", match: false },
    username: { label: "Username", category: "USERNAME", match: true }
};

// Fictional demo persona (matches the demo website). Used by "Load demo profile".
export const DEMO_VAULT = {
    full_name: "Priya Sharma", first_name: "Priya", last_name: "Sharma",
    father_name: "Suresh Kumar Sharma", mother_name: "Anita Sharma",
    email: "priya.sharma88@example.com", phone: "9845012345", dob: "2004-08-12", gender: "Female",
    address: "Flat 304, Shanti Apartments, Sector 21, Dwarka, New Delhi", city: "New Delhi", state: "Delhi",
    pincode: "110075", aadhaar: "7260 1815 9082", pan: "BXTPP4821K", bank_account: "50100234567890",
    ifsc: "HDFC0001234", annual_income: "240000", occupation: "Student",
    course: "B.Tech Computer Science", college: "City Institute of Technology", username: "priya_s"
};

const ML_CATEGORY = { PERSON: "NAME", PERSON_L2: "NAME", ADDRESS: "ADDRESS", USERNAME: "USERNAME", DATE_OF_BIRTH: "DOB",
    EMAIL: "EMAIL", PHONE: "PHONE", ID_NUMBER: "ID", FINANCIAL: "FINANCIAL", SECRET: "SECRET" };

const SOURCE_PRIORITY = { rule: 3, vault: 2, ml: 1, ocr: 0 };

// ------------------------------------------------------------------ token store
const normalizeValue = (v) => String(v).toLowerCase().replace(/[\s\-.,()/]+/g, "");

export class TokenStore {
    constructor() {
        this.byValue = new Map();   // "NAME|priyasharma" -> "[NAME_1]"
        this.byToken = new Map();   // "[NAME_1]" -> "Priya Sharma"
        this.counts = {};
    }
    token(category, value) {
        const key = normalizeValue(value);
        // the same value keeps its first token even if a later detector names another category
        const existing = this.byValue.get(key);
        if (existing) return existing;
        const n = (this.counts[category] || 0) + 1;
        this.counts[category] = n;
        const token = `[${category}_${n}]`;
        this.byValue.set(key, token);
        this.byToken.set(token, value);
        return token;
    }
    get size() { return this.byToken.size; }
    entries() { return [...this.byToken.entries()]; }
}

// ------------------------------------------------------------------ detectors on plain strings
// Rule-based detection on a string (labels, URLs, OCR lines). Uses the same
// rules as the page scan (rule.js must be loaded as a classic script).
export function ruleSpansForText(text) {
    const rules = globalThis.TEXT_DETECTION_RULES || [];
    const spans = [];
    for (const rule of rules) {
        rule.pattern.lastIndex = 0;
        for (const m of text.matchAll(rule.pattern)) {
            if (rule.validate) {
                const ctx = { before: text.slice(Math.max(0, m.index - 60), m.index).toLowerCase(), after: "", label: "", header: "" };
                if (!rule.validate(m[0], ctx)) continue;
            }
            spans.push({ start: m.index, end: m.index + m[0].length, category: AGENT_CATEGORY(rule.category), source: "rule" });
        }
    }
    return spans;
}

const RULE_CATEGORY = {
    "Email Address": "EMAIL", "UPI ID": "UPI", "Indian Phone Number": "PHONE", "Aadhaar ID": "AADHAAR",
    "Health ID": "HEALTH_ID", "PAN ID": "PAN", "Indian PIN Code": "PIN", "IFSC Code": "IFSC", "OTP": "OTP",
    "Credit/Debit Card Number": "CARD", "Bank Account Number": "ACCOUNT", "APAAR ID": "APAAR",
    "Passport Number": "PASSPORT", "Student ID": "STUDENT_ID", "Employee ID": "EMPLOYEE_ID"
};
function AGENT_CATEGORY(c) { return RULE_CATEGORY[c] || "PII"; }

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Regexes that find the user's own vault values in any spacing/format.
export function buildVaultMatchers(vault) {
    const out = [];
    for (const [key, raw] of Object.entries(vault || {})) {
        const field = VAULT_FIELDS[key];
        const value = String(raw || "").trim();
        if (!field || !field.match || value.length < 3) continue;
        const variants = new Set([value]);
        if (key === "dob" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
            const [y, m, d] = value.split("-");
            const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
            [`${d}/${m}/${y}`, `${d}-${m}-${y}`, `${d}.${m}.${y}`, `${Number(d)} ${months[m - 1]} ${y}`, `${Number(d)} ${months[m - 1].slice(0, 3)} ${y}`].forEach((v) => variants.add(v));
        }
        for (const v of variants) {
            const digits = v.replace(/[\s-]/g, "");
            let source;
            if (/^\d{5,}$/.test(digits)) {
                // numbers: any spacing, optional +91 / 0 for phone numbers
                source = (key === "phone" ? "(?:\\+91[\\s-]?|0)?" : "") + digits.split("").map(escapeRe).join("[\\s-]?");
                source = `(?<![\\d])${source}(?![\\d])`;
            } else {
                source = `(?<![\\p{L}\\p{N}])${escapeRe(v).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`;
            }
            out.push({ key, category: field.category, re: new RegExp(source, "giu") });
        }
    }
    return out;
}

export function vaultSpansForText(text, matchers) {
    const spans = [];
    for (const m of matchers) {
        m.re.lastIndex = 0;
        for (const hit of text.matchAll(m.re)) {
            spans.push({ start: hit.index, end: hit.index + hit[0].length, category: m.category, source: "vault" });
        }
    }
    return spans;
}

// Field-label vocabulary ("Father's", "Aadhaar Number", "Holder"...) is not
// personal data, even when the model or OCR flags it. Built from the label
// rules in context-rules.js plus common form words.
let labelWords = null;
export function isLabelVocabulary(text) {
    if (!labelWords) {
        labelWords = new Set(["name", "number", "no", "holder", "details", "detail", "id", "code", "date", "of", "birth",
            "account", "address", "mobile", "phone", "email", "gender", "marks", "theme", "about", "profile", "my", "your",
            "aadhaar", "aadhar", "pan", "ifsc", "uid", "dob", "pin", "pincode", "upi", "abha", "apaar", "bank", "father", "mother",
            "guardian", "student", "full", "first", "last", "current", "permanent", "residential", "home", "contact", "emergency",
            "user", "username", "password", "card", "passport", "income", "annual", "family", "occupation", "state", "city"]);
        for (const rule of globalThis.CONTEXT_DETECTION_RULES || []) {
            for (const k of rule.keywords) {
                labelWords.add(k.toLowerCase());
                k.toLowerCase().split(/[\s-]+/).forEach((w) => labelWords.add(w.replace(/'s$/, "")));
            }
        }
    }
    const words = String(text).toLowerCase().replace(/['’]s\b/g, "").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
    return words.length > 0 && words.every((w) => labelWords.has(w));
}

export function mlSpansToAgent(spans = [], text = null) {
    return spans
        .filter((s) => text == null || !isLabelVocabulary(text.slice(s.start, s.end)))
        .map((s) => ({ start: s.start, end: s.end, category: ML_CATEGORY[s.label] || "PII", source: "ml" }));
}

// Union of overlapping spans; the category comes from the most reliable source.
export function mergeSpans(spans) {
    const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start || b.end - a.end);
    const out = [];
    for (const s of sorted) {
        const last = out[out.length - 1];
        if (last && s.start < last.end) {
            if (SOURCE_PRIORITY[s.source] > SOURCE_PRIORITY[last.source]) {
                last.category = s.category;
                last.source = s.source;
            }
            last.sources.add(s.source);
            last.end = Math.max(last.end, s.end);
        } else {
            out.push({ ...s, sources: new Set([s.source]) });
        }
    }
    return out;
}

// Replace spans in `text` with tokens. Returns { text, spans }.
export function applyTokens(text, spans, store, stats) {
    let out = text;
    const merged = mergeSpans(spans);
    for (let i = merged.length - 1; i >= 0; i--) {
        const s = merged[i];
        const value = text.slice(s.start, s.end).trim();
        if (!value) continue;
        const token = store.token(s.category, value);
        out = out.slice(0, s.start) + token + out.slice(s.end);
        if (stats) {
            stats.categories[s.category] = (stats.categories[s.category] || 0) + 1;
            for (const src of s.sources) stats.sources[src] = (stats.sources[src] || 0) + 1;
            stats.items++;
        }
    }
    return { text: out, spans: merged };
}

const collapse = (s) => (s || "").replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ observation
/**
 * raw:     observation from agent-content.js (AGENT_PERCEIVE)
 * ml:      { blocks: [[span]], values: {elementId: [span]}, labels: {elementId: [span]} } or null (Fast mode)
 * vault:   user's vault object
 * store:   TokenStore for this task
 * Returns { observation, stats, redactSpans } where redactSpans lists the
 * character ranges per block and element ids to black out in a screenshot.
 */
export function sanitizeObservation(raw, ml, vault, store) {
    const stats = { items: 0, categories: {}, sources: {} };
    const matchers = buildVaultMatchers(vault);
    const redactSpans = [];
    const redactElements = [];

    const cleanString = (s, extraSpans = []) => {
        if (!s) return s;
        const spans = [...ruleSpansForText(s), ...vaultSpansForText(s, matchers), ...extraSpans];
        return spans.length ? applyTokens(s, spans, store, stats).text : s;
    };

    // text blocks
    const text = [];
    raw.blocks.forEach((b, i) => {
        const spans = [
            ...(b.spans || []),
            ...vaultSpansForText(b.text, matchers),
            ...mlSpansToAgent(ml?.blocks?.[i], b.text)
        ];
        const { text: t, spans: merged } = applyTokens(b.text, spans, store, stats);
        merged.forEach((s) => redactSpans.push({ block: b.id, start: s.start, end: s.end }));
        const collapsed = collapse(t);
        if (collapsed) text.push({ id: b.id, text: collapsed.slice(0, 600), box: b.box });
    });

    // interactive elements
    const elements = raw.elements.map((e) => {
        const out = { ...e };
        out.label = cleanString(e.label, mlSpansToAgent(ml?.labels?.[e.id], e.label));
        if (e.placeholder) out.placeholder = cleanString(e.placeholder);
        if (e.group) out.group = cleanString(e.group);
        if (e.href) out.href = cleanString(e.href.replace(/^mailto:|^tel:/i, (p) => p.toLowerCase()));
        if (e.options) out.options = e.options.map((o) => cleanString(o));

        if (e.value) {
            if (e.value === "\u0000PASSWORD") {
                out.value = "[PASSWORD]";
                redactElements.push(e.id);
            } else if (e.sensitive && e.role !== "select") {
                // the whole value of a sensitive field (name, Aadhaar ...) becomes one token
                out.value = store.token(e.sensitive, e.value.trim());
                stats.categories[e.sensitive] = (stats.categories[e.sensitive] || 0) + 1;
                stats.sources.rule = (stats.sources.rule || 0) + 1;
                stats.items++;
                redactElements.push(e.id);
            } else {
                const before = out.value = cleanString(e.value, mlSpansToAgent(ml?.values?.[e.id], e.value));
                if (before !== e.value) redactElements.push(e.id);
            }
        }
        return out;
    });

    const observation = {
        url: cleanString(raw.url),
        title: cleanString(raw.title),
        viewport: raw.viewport,
        scroll: raw.scroll,
        elements,
        text,
        hidden_frames: raw.frames.length
    };

    return { observation, stats, redactSpans, redactElements };
}

// Task text typed by the user can contain personal data too.
export function sanitizeTask(task, vault, store, mlSpans) {
    const stats = { items: 0, categories: {}, sources: {} };
    const spans = [...ruleSpansForText(task), ...vaultSpansForText(task, buildVaultMatchers(vault)), ...mlSpansToAgent(mlSpans, task)];
    return { text: applyTokens(task, spans, store, stats).text, stats };
}

// ------------------------------------------------------------------ detokenize
// Replace {{vault.key}} and [CATEGORY_n] in an action with real values, locally.
export function detokenize(action, vault, store) {
    const fill = (s) => typeof s !== "string" ? s : s
        .replace(/\{\{\s*vault\.([a-z_]+)\s*\}\}/g, (m, key) => (vault[key] != null && vault[key] !== "" ? String(vault[key]) : m))
        .replace(/\[[A-Z_]+_\d+\]/g, (t) => store.byToken.get(t) ?? t);
    const out = {};
    for (const [k, v] of Object.entries(action)) out[k] = fill(v);
    const missing = JSON.stringify(out).match(/\{\{\s*vault\.[a-z_]+\s*\}\}/g);
    return { action: out, missing: missing || [] };
}

// ------------------------------------------------------------------ final check before sending
// Re-scans the exact outgoing payload. Anything still matching a rule or a
// vault value is a leak: it gets tokenized and reported.
export function finalLeakCheck(payload, vault, store) {
    const matchers = buildVaultMatchers(vault);
    const findings = [];
    const visit = (v) => {
        if (typeof v === "string") {
            if (v.startsWith("data:image/")) return v;
            const spans = [...ruleSpansForText(v), ...vaultSpansForText(v, matchers)]
                .filter((s) => !/^\[[A-Z_]+_\d+\]$/.test(v.slice(s.start, s.end)));
            if (!spans.length) return v;
            spans.forEach((s) => findings.push({ category: s.category, source: s.source }));
            return applyTokens(v, spans, store, null).text;
        }
        if (Array.isArray(v)) return v.map(visit);
        if (v && typeof v === "object") {
            const o = {};
            for (const [k, x] of Object.entries(v)) o[k] = visit(x);
            return o;
        }
        return v;
    };
    const fixed = visit(payload);
    return { payload: fixed, findings };
}
