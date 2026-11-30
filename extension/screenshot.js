// ==================================================================
// Redacted screenshot for the planner.
//   1. capture the visible tab
//   2. black out every span the sanitizer tokenized + sensitive inputs
//   3. grey out iframes (their content is not read, so it is hidden)
//   4. (Thorough) OCR the redacted image; anything that still looks like
//      personal data (rules + vault values) is blacked out as well
//   5. draw numbered element markers ("set-of-marks") so a vision model can
//      refer to elements by id
// ==================================================================
import { recogniseText, extractOCRWords, groupOCRWords } from "./ocr.bundle.js";
import { ruleSpansForText, buildVaultMatchers, vaultSpansForText, isLabelVocabulary } from "./sanitizer.js";
import { detectContextualOCRValues } from "./ocr-context.js";

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

export async function captureRedacted({ tabId, windowId, raw, redactSpans, redactElements, vault, ocrVerify, marks = true }) {
    const t0 = performance.now();
    const shot = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    const measured = await chrome.tabs.sendMessage(tabId, { action: "AGENT_MEASURE", spans: redactSpans, elements: redactElements }, { frameId: 0 });

    const img = await loadImage(shot);
    const scale = img.naturalWidth / (measured.viewport.width || raw.viewport.width);
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);

    const pad = 2 * scale;
    ctx.fillStyle = "#000";
    for (const [x, y, w, h] of measured.rects) {
        ctx.fillRect(x * scale - pad, y * scale - pad, w * scale + 2 * pad, h * scale + 2 * pad);
    }

    // iframes are not read, so they are not shown either
    for (const [x, y, w, h] of raw.frames || []) {
        ctx.fillStyle = "#9ca3af";
        ctx.fillRect(x * scale, y * scale, w * scale, h * scale);
        ctx.fillStyle = "#111827";
        ctx.font = `${14 * scale}px sans-serif`;
        ctx.fillText("embedded frame hidden", x * scale + 8 * scale, y * scale + 20 * scale);
    }
    const captureMs = performance.now() - t0;

    // OCR verification pass on the already-redacted image
    let ocrCaught = 0;
    let ocrMs = 0;
    if (ocrVerify) {
        const t1 = performance.now();
        const data = await recogniseText(canvas.toDataURL("image/png"));
        const matchers = buildVaultMatchers(vault);
        const lines = groupOCRWords(extractOCRWords(data.tsv || ""));
        // label -> value pairs seen in the image ("Father's Name  Suresh ...")
        ctx.fillStyle = "#000";
        for (const d of detectContextualOCRValues(lines)) {
            // after DOM redaction, a label can look like a table header with the next
            // row's label as its "value": skip values that are just label words
            const value = d.words.map((w) => w.text).join(" ");
            if (!/[\p{L}\p{N}]{2,}/u.test(value) || isLabelVocabulary(value)) continue;
            for (const w of d.words) ctx.fillRect(w.x - pad, w.y - pad, w.width + 2 * pad, w.height + 2 * pad);
            ocrCaught++;
        }
        for (const line of lines) {
            const spans = [...ruleSpansForText(line.text), ...vaultSpansForText(line.text, matchers)];
            if (!spans.length) continue;
            // map character spans back to the OCR words they cover
            let pos = 0;
            const wordPos = line.words.map((w) => { const s = pos; pos += w.text.length + 1; return [s, s + w.text.length]; });
            ctx.fillStyle = "#000";
            for (const s of spans) {
                line.words.forEach((w, i) => {
                    if (wordPos[i][1] > s.start && wordPos[i][0] < s.end) {
                        ctx.fillRect(w.x - pad, w.y - pad, w.width + 2 * pad, w.height + 2 * pad);
                    }
                });
                ocrCaught++;
            }
        }
        ocrMs = performance.now() - t1;
    }

    // numbered element markers
    if (marks) {
        ctx.font = `bold ${11 * scale}px sans-serif`;
        ctx.textBaseline = "top";
        for (const e of raw.elements) {
            if (!e.in_view) continue;
            const [x, y, w, h] = e.box;
            ctx.strokeStyle = "rgba(37, 99, 235, 0.85)";
            ctx.lineWidth = 1.5 * scale;
            ctx.strokeRect(x * scale, y * scale, w * scale, h * scale);
            const label = String(e.id);
            const tw = ctx.measureText(label).width + 6 * scale;
            ctx.fillStyle = "#2563eb";
            ctx.fillRect(x * scale, Math.max(0, y * scale - 14 * scale), tw, 14 * scale);
            ctx.fillStyle = "#fff";
            ctx.fillText(label, x * scale + 3 * scale, Math.max(0, y * scale - 14 * scale) + 1.5 * scale);
        }
    }

    // smaller JPEG for the network
    const maxWidth = 1280;
    let out = canvas;
    if (canvas.width > maxWidth) {
        out = document.createElement("canvas");
        out.width = maxWidth;
        out.height = Math.round(canvas.height * maxWidth / canvas.width);
        out.getContext("2d").drawImage(canvas, 0, 0, out.width, out.height);
    }
    return {
        dataUrl: out.toDataURL("image/jpeg", 0.72),
        boxes: measured.rects.length,
        hiddenFrames: (raw.frames || []).length,
        ocrCaught,
        captureMs: Math.round(captureMs),
        ocrMs: Math.round(ocrMs)
    };
}
