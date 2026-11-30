// ==================================================================
// Agent perception + action executor (content script, top frame).
//
// PERCEIVE  -> reads the page: interactive elements (with ids, labels,
//              values, boxes), visible text blocks, and where the rule
//              detector (content.js / rule.js) found personal data.
//              Raw values never leave the extension: the side panel
//              sanitizes this before anything is sent to the planner.
// MEASURE_SPANS -> screen rectangles for character ranges (for blacking
//              out the screenshot).
// EXECUTE   -> click / type / select / check / scroll on an element id.
//
// Unlike the "Redact page" demo, agent mode does not change the page.
// ==================================================================

(() => {
    if (window.__privacyAgentLoaded) return;
    window.__privacyAgentLoaded = true;

    // -------------------------------------------------------------- ids
    // Element ids are kept in a WeakMap, so the page DOM is not modified.
    const idOf = new WeakMap();
    const elementById = new Map();
    let nextId = 1;

    function agentId(el) {
        let id = idOf.get(el);
        if (!id) {
            id = nextId++;
            idOf.set(el, id);
        }
        elementById.set(id, el);
        return id;
    }

    // -------------------------------------------------------------- categories
    // Detector category names (rule.js / context-rules.js) -> token names
    const TOKEN_CATEGORY = {
        "Email Address": "EMAIL", "UPI ID": "UPI",
        "Indian Phone Number": "PHONE", "Phone Number": "PHONE", "Emergency Contact": "PHONE",
        "Aadhaar ID": "AADHAAR", "Health ID": "HEALTH_ID", "PAN ID": "PAN", "APAAR ID": "APAAR",
        "Indian PIN Code": "PIN", "PIN / ZIP Code": "PIN", "IFSC Code": "IFSC", "OTP": "OTP",
        "Credit/Debit Card Number": "CARD", "Credit / Debit Card": "CARD", "Card CVV / CVC": "CVV",
        "Card Expiry Date": "CARD_EXPIRY", "Bank Account Number": "ACCOUNT", "UPI": "UPI",
        "Passport Number": "PASSPORT", "Voter ID": "VOTER_ID", "Driving Licence": "DL",
        "Other Government ID": "GOV_ID", "Student ID": "STUDENT_ID", "Employee ID": "EMPLOYEE_ID",
        "Full Name": "NAME", "Person Name": "NAME", "Family Information": "NAME",
        "Date of Birth": "DOB", "Gender": "GENDER", "Nationality": "NATIONALITY", "Marital Status": "MARITAL",
        "Home Address": "ADDRESS", "Address": "ADDRESS", "Address Component": "ADDRESS", "Location": "LOCATION",
        "Password": "PASSWORD", "Username": "USERNAME", "Security Answer": "SECRET",
        "Financial Information": "FINANCIAL", "Education Information": "EDUCATION",
        "Employment Information": "EMPLOYMENT", "Medical Information": "MEDICAL", "Biometric Information": "BIOMETRIC"
    };
    const tokenCategory = (c) => TOKEN_CATEGORY[c] || "PII";

    // -------------------------------------------------------------- visibility
    function isVisible(el) {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        const s = getComputedStyle(el);
        return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
    }

    const box = (r) => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];

    function inRange(r, margin) {
        return r.bottom > -margin && r.top < innerHeight + margin && r.right > 0 && r.left < innerWidth;
    }

    const clean = (s, max = 200) => (s || "").replace(/\s+/g, " ").trim().slice(0, max);

    // -------------------------------------------------------------- labels
    const INTERACTIVE = [
        "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary",
        "[role=button]", "[role=link]", "[role=checkbox]", "[role=radio]", "[role=tab]",
        "[role=menuitem]", "[role=option]", "[role=switch]", "[contenteditable=''], [contenteditable=true]"
    ].join(",");

    function roleOf(el) {
        const role = el.getAttribute("role");
        if (role) return role === "switch" ? "checkbox" : role;
        const tag = el.tagName;
        if (tag === "A") return "link";
        if (tag === "BUTTON" || tag === "SUMMARY") return "button";
        if (tag === "SELECT") return "select";
        if (tag === "TEXTAREA") return "textarea";
        if (tag === "INPUT") {
            const t = (el.type || "text").toLowerCase();
            if (t === "checkbox") return "checkbox";
            if (t === "radio") return "radio";
            if (["submit", "button", "reset", "image"].includes(t)) return "button";
            return "textbox";
        }
        if (el.isContentEditable) return "textbox";
        return "button";
    }

    function textWithoutControls(node) {
        const copy = node.cloneNode(true);
        copy.querySelectorAll("input, select, textarea, button, option, script, style").forEach((x) => x.remove());
        return clean(copy.textContent).replace(/\s*\*\s*$/, "").replace(/\s*\*\s+/g, " ");
    }

    function labelOf(el, role) {
        const aria = el.getAttribute("aria-label");
        if (aria) return clean(aria);
        const by = el.getAttribute("aria-labelledby");
        if (by) {
            const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
            if (t.trim()) return clean(t);
        }
        if (["textbox", "textarea", "select", "checkbox", "radio"].includes(role) && el.labels && el.labels.length) {
            const t = textWithoutControls(el.labels[0]);
            if (t) return t;
        }
        if (role === "button" || role === "link" || role === "tab" || role === "menuitem") {
            const t = clean(el.innerText || el.value || el.getAttribute("title") || el.getAttribute("alt") || "");
            if (t) return t;
            const img = el.querySelector("img[alt]");
            if (img) return clean(img.alt);
        }
        const ph = el.getAttribute("placeholder") || el.getAttribute("title");
        if (ph) return clean(ph);
        // nearest text just before the control (e.g. "<div>Email</div><input>")
        let prev = el.previousElementSibling || el.parentElement?.previousElementSibling;
        if (prev && prev.textContent.trim() && prev.textContent.length < 80) return clean(prev.textContent);
        return clean((el.name || el.id || "").replace(/[_-]+/g, " "));
    }

    function groupLabel(el) {
        const fs = el.closest("fieldset");
        const legend = fs?.querySelector("legend");
        if (legend) return clean(legend.textContent).replace(/\s*\*\s*$/, "");
        return clean((el.name || "").replace(/[_-]+/g, " "));
    }

    // -------------------------------------------------------------- text blocks
    const BLOCK_SELECTOR = "p, div, td, th, li, dd, dt, h1, h2, h3, h4, h5, h6, address, section, article, blockquote, header, footer, main, nav, aside, figcaption, caption, legend, pre, span.block, body";
    const SKIP_TEXT_IN = "script, style, noscript, template, select, option, textarea, button, a, label, input, [aria-hidden=true], .pa-overlay";

    function collectTextBlocks(margin) {
        const blocks = [];
        const byElement = new Map();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) continue;
            const parent = node.parentElement;
            if (!parent || parent.closest(SKIP_TEXT_IN)) continue;
            const blockEl = parent.closest(BLOCK_SELECTOR) || document.body;
            let block = byElement.get(blockEl);
            if (!block) {
                block = { el: blockEl, text: "", segments: [] };
                byElement.set(blockEl, block);
                blocks.push(block);
            }
            if (block.text && !/\s$/.test(block.text) && !/^\s/.test(node.textContent)) block.text += " ";
            const start = block.text.length;
            block.text += node.textContent;
            block.segments.push({ node, start, end: block.text.length });
        }

        // visible blocks near the viewport only
        return blocks.filter((b) => {
            const range = document.createRange();
            range.selectNodeContents(b.segments[0].node);
            const r = range.getBoundingClientRect();
            if (!r.width && !r.height) return false;
            const style = getComputedStyle(b.el);
            if (style.visibility === "hidden" || style.display === "none") return false;
            b.rect = r;
            return inRange(r, margin);
        });
    }

    // -------------------------------------------------------------- rule detections -> spans
    function ruleSpans(blocks, detections) {
        const nodeToBlock = new Map();
        blocks.forEach((b, bi) => b.segments.forEach((s) => nodeToBlock.set(s.node, { bi, seg: s })));

        const spans = blocks.map(() => []);
        const inputCategories = new Map();

        for (const d of detections) {
            const category = tokenCategory(d.category);

            if (d.textNode) {
                const hit = nodeToBlock.get(d.textNode);
                if (!hit) continue;
                const nodeText = d.textNode.textContent;
                let from = 0;
                let index;
                // find this occurrence (skip ones already used by the same category)
                while ((index = nodeText.indexOf(d.matchedText, from)) !== -1) {
                    const start = hit.seg.start + index;
                    if (!spans[hit.bi].some((s) => s.start === start)) {
                        spans[hit.bi].push({ start, end: start + d.matchedText.length, category, source: "rule" });
                        break;
                    }
                    from = index + 1;
                }
                continue;
            }

            const el = d.element;
            if (!el) continue;

            if (el.matches("input, select, textarea")) {
                if (!inputCategories.has(el)) inputCategories.set(el, category);
                continue;
            }

            // a whole element is a value (label -> value rules): every text node inside it
            blocks.forEach((b, bi) => {
                b.segments.forEach((s) => {
                    if (!el.contains(s.node)) return;
                    const raw = b.text.slice(s.start, s.end);
                    const lead = raw.length - raw.trimStart().length;
                    const trimmed = raw.trim();
                    if (!trimmed) return;
                    spans[bi].push({ start: s.start + lead, end: s.start + lead + trimmed.length, category, source: "rule" });
                });
            });
        }

        return { spans: spans.map(mergeSpans), inputCategories };
    }

    function mergeSpans(list) {
        const sorted = list.slice().sort((a, b) => a.start - b.start || b.end - a.end);
        const out = [];
        for (const s of sorted) {
            const last = out[out.length - 1];
            if (last && s.start < last.end) {
                last.end = Math.max(last.end, s.end);
            } else {
                out.push({ ...s });
            }
        }
        return out;
    }

    // -------------------------------------------------------------- PERCEIVE
    let lastBlocks = [];

    function perceive({ margin = innerHeight, maxElements = 150, maxBlocks = 150 } = {}) {
        const t0 = performance.now();

        // 1. rule-based detection on the live page (no redaction)
        const detections = typeof scanPage === "function" ? scanPage() : [];
        const tRules = performance.now();

        // 2. text blocks
        const blocks = collectTextBlocks(margin).slice(0, maxBlocks);
        lastBlocks = blocks;
        const { spans, inputCategories } = ruleSpans(blocks, detections);

        // 3. interactive elements
        const elements = [];
        const radioGroupsSeen = new Set();
        for (const el of document.querySelectorAll(INTERACTIVE)) {
            if (el.closest(".pa-overlay")) continue;
            if (!isVisible(el)) continue;
            const r = el.getBoundingClientRect();
            if (!inRange(r, margin)) continue;
            const role = roleOf(el);
            const item = {
                id: agentId(el),
                role,
                tag: el.tagName.toLowerCase(),
                label: labelOf(el, role),
                box: box(r),
                in_view: inRange(r, 0)
            };
            if (el.tagName === "INPUT") item.type = (el.type || "text").toLowerCase();
            if (el.name) item.name = el.name;
            if (el.disabled) item.disabled = true;
            if (el.required || el.getAttribute("aria-required") === "true") item.required = true;
            if (role === "link" && el.getAttribute("href")) item.href = el.getAttribute("href");
            if (el.placeholder) item.placeholder = clean(el.placeholder, 80);

            if (role === "checkbox" || role === "radio") {
                item.checked = Boolean(el.checked || el.getAttribute("aria-checked") === "true");
                if (role === "radio") {
                    item.group = groupLabel(el);
                    radioGroupsSeen.add(el.name);
                }
            } else if (el.tagName === "SELECT") {
                item.options = [...el.options].slice(0, 40).map((o) => clean(o.text, 60));
                item.value = el.selectedIndex >= 0 ? clean(el.options[el.selectedIndex]?.text, 80) : "";
            } else if (["textbox", "textarea"].includes(role)) {
                const raw = el.isContentEditable ? el.innerText : el.value;
                item.value = (raw || "").slice(0, 500);
                if (item.type === "password" && item.value) item.value = "\u0000PASSWORD";
            }

            const cat = inputCategories.get(el);
            if (cat) item.sensitive = cat;
            if (item.type === "password") item.sensitive = "PASSWORD";
            elements.push(item);
            if (elements.length >= maxElements) break;
        }

        // 4. iframes: we don't read inside them, so the screenshot hides them
        const frames = [...document.querySelectorAll("iframe, frame, embed, object")]
            .filter(isVisible).map((f) => box(f.getBoundingClientRect())).filter((b) => inRange({ top: b[1], bottom: b[1] + b[3], left: b[0], right: b[0] + b[2] }, 0));

        return {
            url: location.href,
            title: document.title,
            viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
            scroll: { y: Math.round(scrollY), max: Math.round(document.documentElement.scrollHeight) },
            elements,
            blocks: blocks.map((b, i) => ({ id: i, text: b.text, box: box(b.rect), spans: spans[i] })),
            frames,
            timings: { rules_ms: Math.round(tRules - t0), total_ms: Math.round(performance.now() - t0) },
            rule_detections: detections.length
        };
    }

    // -------------------------------------------------------------- MEASURE_SPANS
    // [{block, start, end}] and [{element}] -> viewport rectangles
    function measureSpans({ spans = [], elements = [] }) {
        const rects = [];
        const add = (r) => {
            if (r.width > 0 && r.height > 0 && inRange(r, 0)) rects.push(box(r));
        };
        for (const s of spans) {
            const b = lastBlocks[s.block];
            if (!b) continue;
            for (const seg of b.segments) {
                const a = Math.max(s.start, seg.start);
                const e = Math.min(s.end, seg.end);
                if (e <= a || !seg.node.isConnected) continue;
                const range = document.createRange();
                range.setStart(seg.node, a - seg.start);
                range.setEnd(seg.node, e - seg.start);
                [...range.getClientRects()].forEach(add);
            }
        }
        for (const id of elements) {
            const el = elementById.get(id);
            if (el?.isConnected) add(el.getBoundingClientRect());
        }
        return { rects, viewport: { width: innerWidth, height: innerHeight } };
    }

    // -------------------------------------------------------------- EXECUTE
    function highlight(el, color = "#2563eb") {
        try {
            const r = el.getBoundingClientRect();
            const o = document.createElement("div");
            o.className = "pa-overlay";
            Object.assign(o.style, {
                position: "fixed", left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`,
                height: `${r.height + 8}px`, border: `3px solid ${color}`, borderRadius: "6px",
                background: "rgba(37, 99, 235, 0.08)", zIndex: 2147483647, pointerEvents: "none", transition: "opacity .4s"
            });
            document.documentElement.appendChild(o);
            setTimeout(() => { o.style.opacity = "0"; }, 700);
            setTimeout(() => o.remove(), 1200);
        } catch { /* ignore */ }
    }

    function setNativeValue(el, value) {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
            : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, value); else el.value = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // dd/mm/yyyy, dd-mm-yyyy, "12 August 2004" -> yyyy-mm-dd for <input type=date>
    function toIsoDate(value) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
        let m = value.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
        if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
        const d = new Date(value);
        if (!isNaN(d)) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        return value;
    }

    const loose = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

    function pickOption(options, wanted) {
        const w = loose(wanted);
        return options.find((o) => loose(o.text) === w || loose(o.value) === w)
            || options.find((o) => w && (loose(o.text).includes(w) || w.includes(loose(o.text))) && loose(o.text));
    }

    async function execute(action) {
        const el = action.element != null ? elementById.get(Number(action.element)) : null;
        if (["click", "type", "select", "check"].includes(action.type)) {
            if (!el || !el.isConnected) return { ok: false, error: `Element ${action.element} is no longer on the page` };
            el.scrollIntoView({ block: "center", inline: "nearest" });
            highlight(el);
            await new Promise((r) => setTimeout(r, 250));
        }

        switch (action.type) {
            case "click": {
                el.focus?.();
                el.click();
                return { ok: true };
            }
            case "type": {
                let value = String(action.text ?? "");
                el.focus?.();
                if (el.isContentEditable) {
                    el.textContent = value;
                    el.dispatchEvent(new Event("input", { bubbles: true }));
                } else {
                    if (el.type === "date") value = toIsoDate(value);
                    if (el.type === "number") value = value.replace(/[^\d.-]/g, "");
                    setNativeValue(el, value);
                }
                el.blur?.();
                return { ok: true };
            }
            case "select": {
                const wanted = String(action.option ?? "");
                if (el.tagName === "SELECT") {
                    const opt = pickOption([...el.options], wanted);
                    if (!opt) return { ok: false, error: `No option matching the requested value in "${labelOf(el, "select")}"` };
                    setNativeValue(el, opt.value);
                    return { ok: true };
                }
                if (el.type === "radio" || el.getAttribute("role") === "radio") {
                    const group = el.name
                        ? [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`)]
                        : [el];
                    const options = group.map((r) => ({ el: r, text: labelOf(r, "radio"), value: r.value }));
                    const opt = pickOption(options, wanted);
                    if (!opt) return { ok: false, error: "No radio option matches the requested value" };
                    highlight(opt.el);
                    opt.el.click();
                    return { ok: true };
                }
                return { ok: false, error: "Element is not a dropdown or radio group" };
            }
            case "check": {
                const want = action.checked !== false;
                const now = Boolean(el.checked || el.getAttribute("aria-checked") === "true");
                if (now !== want) el.click();
                return { ok: true };
            }
            case "scroll": {
                window.scrollBy({ top: (action.direction === "up" ? -1 : 1) * innerHeight * 0.8, behavior: "instant" });
                return { ok: true };
            }
            case "navigate": {
                location.href = action.url;
                return { ok: true, navigated: true };
            }
            case "wait": {
                await new Promise((r) => setTimeout(r, Math.min(Number(action.ms) || 500, 5000)));
                return { ok: true };
            }
            default:
                return { ok: false, error: `Unknown action ${action.type}` };
        }
    }

    // -------------------------------------------------------------- messages
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === "AGENT_PING") {
            sendResponse({ ok: true, url: location.href, ready: document.readyState });
            return false;
        }
        if (message.action === "AGENT_PERCEIVE") {
            try { sendResponse(perceive(message.options || {})); }
            catch (err) { sendResponse({ error: String(err && err.stack || err) }); }
            return false;
        }
        if (message.action === "AGENT_MEASURE") {
            sendResponse(measureSpans(message));
            return false;
        }
        if (message.action === "AGENT_EXECUTE") {
            execute(message.command).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
            return true;
        }
        return false;
    });
})();
