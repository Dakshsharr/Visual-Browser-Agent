// Server-side leak check.
//
// The browser is supposed to replace every piece of personal data with a token
// like [NAME_1] or {{vault.email}} before sending anything. This module scans
// whatever the server receives for raw personal data anyway, as an independent
// audit. Anything found is reported back to the extension and shown on the
// inspector page.

const VERHOEFF_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
];
const VERHOEFF_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 7, 8, 6, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
];

function verhoeff(digits) {
    let c = 0;
    [...digits].reverse().forEach((d, i) => { c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(d)]]; });
    return c === 0;
}

function luhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2) { d *= 2; if (d > 9) d -= 9; }
        sum += d;
    }
    return sum % 10 === 0;
}

const CHECKS = [
    { type: "EMAIL", re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
    { type: "PHONE", re: /(?<![\w+])(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\w])/g },
    { type: "AADHAAR", re: /(?<![\w-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![\w])/g, ok: (v) => verhoeff(v.replace(/\D/g, "")) },
    { type: "PAN", re: /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/g },
    { type: "CARD", re: /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g, ok: (v) => { const d = v.replace(/\D/g, ""); return /^(4|5[1-5]|3[47]|6|8[12])/.test(d) && luhn(d); } },
    { type: "IFSC", re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g }
];

// Returns [{type, sample}] for raw personal data found in any string in `value`.
// The sample is masked so the log itself does not store the leaked value.
function findLeaks(value) {
    const leaks = [];
    const visit = (v, path) => {
        if (typeof v === "string") {
            // screenshots are checked by the extension (OCR); skip base64 blobs here
            if (v.startsWith("data:image/")) return;
            for (const c of CHECKS) {
                for (const m of v.matchAll(c.re)) {
                    if (c.ok && !c.ok(m[0])) continue;
                    leaks.push({ type: c.type, path, sample: mask(m[0]) });
                }
            }
        } else if (Array.isArray(v)) {
            v.forEach((x, i) => visit(x, `${path}[${i}]`));
        } else if (v && typeof v === "object") {
            for (const [k, x] of Object.entries(v)) visit(x, path ? `${path}.${k}` : k);
        }
    };
    visit(value, "");
    return leaks;
}

function mask(s) {
    if (s.length <= 4) return "****";
    return s.slice(0, 2) + "*".repeat(Math.max(0, s.length - 4)) + s.slice(-2);
}

// Counts the privacy tokens in a payload: [NAME_1], {{vault.email}} ...
function countTokens(value) {
    const text = JSON.stringify(value);
    const pseudo = text.match(/\[[A-Z_]+_\d+\]/g) || [];
    const vault = text.match(/\{\{vault\.[a-z_]+\}\}/g) || [];
    return { pseudonyms: new Set(pseudo).size, vault_refs: new Set(vault).size };
}

module.exports = { findLeaks, countTokens, verhoeff, luhn };
