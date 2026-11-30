#!/usr/bin/env node
/*
 * DOM detection evaluation for the Browser Privacy Agent extension.
 *
 * What it does:
 *   1. Loads every HTML page in eval/pages/ into a fake browser (jsdom).
 *   2. Injects the extension's real detection code (rule.js, context-rules.js,
 *      content.js) exactly like Chrome would, and calls scanPage().
 *   3. Compares what the extension flagged with the labels in the page
 *      (elements marked data-pii="CATEGORY").
 *   4. Prints precision / recall / F1 and writes detailed files to eval/results/.
 *
 * Usage (from the repo root):
 *   cd eval
 *   npm install
 *   npm run eval
 *
 * Options:
 *   --ext <folder>    extension folder to test   (default: ../extension)
 *   --pages <folder>  folder with labeled pages  (default: ./pages)
 *   --out <folder>    where to write results     (default: ./results)
 *   --preds <file>    also add an ML model's predictions (JSON from a model runner)
 *   --labels A,B      only use model predictions with these labels (e.g. NAME,ADDRESS)
 *   --threshold 0.5   only use model predictions with at least this score
 *   --no-rules        score the model alone, without the extension's rules
 *
 * Note: this only tests the DOM detector (content.js). The OCR / screenshot
 * part runs in popup.js and needs a real browser; it is not covered here.
 */

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { toLabel, acceptedFor } = require("./categories");
const { extractTextUnits, spanToNodePieces } = require("./text-units");

// ---------------------------------------------------------------- options
function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const EXT_DIR = path.resolve(__dirname, arg("--ext", "../extension"));
const PAGES_DIR = path.resolve(__dirname, arg("--pages", "pages"));
const OUT_DIR = path.resolve(__dirname, arg("--out", "results"));
const PREDS_FILE = arg("--preds", null);
const MODEL_LABELS = arg("--labels", null) ? arg("--labels").split(",").map((l) => l.trim().toUpperCase()) : null;
const THRESHOLD = Number(arg("--threshold", "0"));
const USE_RULES = !process.argv.includes("--no-rules");

// Model predictions grouped by page: { "01_x.html": [{unit, start, end, label, score}] }
const PREDS = PREDS_FILE ? loadPredictions(path.resolve(process.cwd(), PREDS_FILE)) : null;

function loadPredictions(file) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(raw) ? raw : raw.predictions;
    const byPage = {};
    for (const p of list) {
        if ((p.score ?? 1) < THRESHOLD) continue;
        const label = String(p.label).toUpperCase();
        if (MODEL_LABELS && !MODEL_LABELS.includes(label)) continue;
        (byPage[p.page] = byPage[p.page] || []).push({ ...p, label });
    }
    return byPage;
}

// A labeled item counts as "fully redacted" if at least this fraction of its
// characters was covered by the detector's matches.
const FULL_COVERAGE = 0.8;

// The content scripts in the order manifest.json loads them.
const CONTENT_SCRIPTS = ["rule.js", "context-rules.js", "content.js"];

// ---------------------------------------------------------------- helpers
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const clip = (s, n = 60) => {
    const t = (s || "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const pct = (x) => (x === null ? "  n/a" : (x * 100).toFixed(1).padStart(5) + "%");
const ratio = (a, b) => (b === 0 ? null : a / b);
const f1 = (p, r) => (p === null || r === null || p + r === 0 ? null : (2 * p * r) / (p + r));
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

// What fraction of the labeled element's characters do the matched strings cover?
function coverage(gtText, matchedTexts) {
    const target = norm(gtText);
    if (!target.length) return 1;
    const covered = new Array(target.length).fill(false);
    for (const m of matchedTexts) {
        const needle = norm(m);
        if (!needle) continue;
        let i = target.indexOf(needle);
        while (i !== -1) {
            for (let k = i; k < i + needle.length; k++) covered[k] = true;
            i = target.indexOf(needle, i + 1);
        }
    }
    return covered.filter(Boolean).length / target.length;
}

// ---------------------------------------------------------------- run detector on one page
function runDetector(html, scripts) {
    const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
    const { window } = dom;

    // content.js registers a chrome.runtime message listener at the end;
    // give it a harmless stub so it loads outside the extension.
    window.chrome = { runtime: { onMessage: { addListener() {} } } };

    for (const { name, code } of scripts) {
        try {
            window.eval(code);
        } catch (e) {
            throw new Error(`Failed to load ${name}: ${e.message}`);
        }
    }

    if (typeof window.scanPage !== "function") {
        throw new Error("scanPage() not found after loading content.js");
    }

    const detections = USE_RULES ? window.scanPage() : [];
    return { window, detections };
}

// ---------------------------------------------------------------- evaluate one page
function evaluatePage(fileName, html, scripts, unknownCategories) {
    const { window, detections } = runDetector(html, scripts);

    // Add the model's predictions as text matches on the right text nodes.
    if (PREDS && PREDS[fileName]) {
        const units = extractTextUnits(window.document);
        for (const p of PREDS[fileName]) {
            const unit = units[p.unit];
            if (!unit) continue;
            for (const piece of spanToNodePieces(unit, p.start, p.end)) {
                detections.push({
                    category: p.label,
                    fromModel: true,
                    textNode: piece.node,
                    matchedText: piece.text
                });
            }
        }
    }
    const doc = window.document;

    // Ground truth: every element with data-pii="..."
    const gtElements = [...doc.querySelectorAll("[data-pii]")];
    const gt = new Map(); // element -> record
    gtElements.forEach((el) => {
        gt.set(el, {
            el,
            label: el.getAttribute("data-pii").trim().toUpperCase(),
            text: el.matches("input, textarea, select")
                ? `<${el.tagName.toLowerCase()} name="${el.getAttribute("name") || ""}">`
                : el.textContent,
            fullHit: false,          // whole element redacted (input/context/container)
            matchedTexts: [],         // regex matches inside it
            predictedLabels: new Set()
        });
    });

    // Predictions, de-duplicated into "redaction targets":
    //   text match   -> (parent element, matched text)
    //   input/context -> the element itself
    const targets = new Map(); // key -> target
    let keyCounter = 0;
    const elementKeys = new WeakMap();
    const elKey = (el) => {
        if (!elementKeys.has(el)) elementKeys.set(el, `e${keyCounter++}`);
        return elementKeys.get(el);
    };

    for (const d of detections) {
        const kind = d.textNode ? "text" : d.type === "context" ? "context" : "input";
        const el = kind === "text" ? d.textNode.parentElement : d.element;
        if (!el) continue;

        let label = d.fromModel ? d.category : toLabel(d.category);
        if (!label) {
            unknownCategories.add(d.category);
            label = d.category;
        }

        const key = kind === "text" ? `${elKey(el)}|${norm(d.matchedText)}` : elKey(el);
        if (!targets.has(key)) {
            targets.set(key, {
                kind,
                el,
                shownText: kind === "text" ? d.matchedText : el.matches("input, textarea, select")
                    ? `<${el.tagName.toLowerCase()} name="${el.getAttribute("name") || ""}">`
                    : el.textContent,
                labels: new Set(),
                hits: [],             // ground-truth records this target overlaps
                overRedaction: false
            });
        }
        const t = targets.get(key);
        t.labels.add(label);

        // Which labeled element(s) does this target overlap?
        const owner = el.closest("[data-pii]");
        if (owner) {
            const rec = gt.get(owner);
            if (!t.hits.includes(rec)) t.hits.push(rec);
            if (kind === "text") rec.matchedTexts.push(d.matchedText);
            else rec.fullHit = true;
            rec.predictedLabels.add(label);
        } else if (kind !== "text") {
            // A whole container got redacted: it covers any labeled elements inside it.
            const inner = [...el.querySelectorAll("[data-pii]")];
            const top = inner.filter((x) => !inner.some((y) => y !== x && y.contains(x)));
            if (top.length) {
                top.forEach((x) => {
                    const rec = gt.get(x);
                    if (!t.hits.includes(rec)) t.hits.push(rec);
                    rec.fullHit = true;
                    rec.predictedLabels.add(label);
                });
                const innerLen = top.reduce((s, x) => s + norm(x.textContent).length, 0);
                if (norm(el.textContent).length > innerLen + 3) t.overRedaction = true;
            }
        }
    }

    // Score ground truth
    const gtRecords = [...gt.values()].map((rec) => {
        const cov = rec.fullHit ? 1 : coverage(rec.text, rec.matchedTexts);
        const status = cov >= FULL_COVERAGE ? "full" : cov > 0 ? "partial" : "missed";
        const categoryCorrect = acceptedFor(rec.label).some((l) => rec.predictedLabels.has(l));
        return { ...rec, coverage: cov, status, categoryCorrect };
    });

    const targetList = [...targets.values()].map((t) => ({ ...t, tp: t.hits.length > 0 }));

    return { fileName, gtRecords, targetList };
}

// ---------------------------------------------------------------- main
function main() {
    if (!fs.existsSync(EXT_DIR)) {
        console.error(`Extension folder not found: ${EXT_DIR}\nUse --ext <folder>.`);
        process.exit(1);
    }
    const scripts = CONTENT_SCRIPTS.map((name) => {
        const p = path.join(EXT_DIR, name);
        if (!fs.existsSync(p)) {
            console.error(`Missing ${name} in ${EXT_DIR}`);
            process.exit(1);
        }
        return { name, code: fs.readFileSync(p, "utf8") };
    });

    const pageFiles = fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith(".html")).sort();
    if (!pageFiles.length) {
        console.error(`No .html files in ${PAGES_DIR}`);
        process.exit(1);
    }

    const unknownCategories = new Set();
    const pages = [];
    for (const f of pageFiles) {
        const html = fs.readFileSync(path.join(PAGES_DIR, f), "utf8");
        try {
            pages.push(evaluatePage(f, html, scripts, unknownCategories));
        } catch (e) {
            console.error(`ERROR on ${f}: ${e.message}`);
            process.exit(1);
        }
    }

    // ----- overall (category-agnostic): "did the sensitive thing get flagged at all?"
    const allGt = pages.flatMap((p) => p.gtRecords.map((r) => ({ ...r, page: p.fileName })));
    const allTargets = pages.flatMap((p) => p.targetList.map((t) => ({ ...t, page: p.fileName })));

    const nGt = allGt.length;
    const nFull = allGt.filter((r) => r.status === "full").length;
    const nPartial = allGt.filter((r) => r.status === "partial").length;
    const nMissed = allGt.filter((r) => r.status === "missed").length;
    const nPred = allTargets.length;
    const nTP = allTargets.filter((t) => t.tp).length;
    const nFP = nPred - nTP;
    const nOver = allTargets.filter((t) => t.overRedaction).length;

    const precision = ratio(nTP, nPred);
    const recall = ratio(nFull + nPartial, nGt);
    const strictRecall = ratio(nFull, nGt);

    // ----- per category (category must also be right)
    const labels = new Set([...allGt.map((r) => r.label), ...allTargets.flatMap((t) => [...t.labels])]);
    const perCategory = [...labels].sort().map((label) => {
        const gtOfLabel = allGt.filter((r) => r.label === label);
        const found = gtOfLabel.filter((r) => r.status !== "missed" && r.categoryCorrect).length;
        const predOfLabel = allTargets.filter((t) => t.labels.has(label));
        const correct = predOfLabel.filter((t) => t.hits.some((h) => acceptedFor(h.label).includes(label))).length;
        const p = ratio(correct, predOfLabel.length);
        const r = ratio(found, gtOfLabel.length);
        return { label, gt: gtOfLabel.length, found, predicted: predOfLabel.length, correct, precision: p, recall: r, f1: f1(p, r) };
    });

    // ----- print
    const line = "-".repeat(78);
    console.log(`\nDOM detection evaluation`);
    console.log(`Extension: ${EXT_DIR}`);
    console.log(`Pages:     ${pageFiles.length} files in ${PAGES_DIR}`);
    if (PREDS_FILE) {
        console.log(`Model:     ${PREDS_FILE}` +
            (MODEL_LABELS ? `  labels=${MODEL_LABELS.join(",")}` : "") +
            (THRESHOLD ? `  threshold=${THRESHOLD}` : "") +
            (USE_RULES ? "  + rules" : "  (model only, no rules)"));
    }
    console.log("");

    console.log("OVERALL (was the sensitive item flagged at all, any category)");
    console.log(line);
    console.log(`Labeled sensitive items : ${nGt}`);
    console.log(`  fully redacted        : ${nFull}`);
    console.log(`  partly redacted       : ${nPartial}   (less than ${FULL_COVERAGE * 100}% of the text covered)`);
    console.log(`  missed                : ${nMissed}`);
    console.log(`Things the extension flagged : ${nPred}`);
    console.log(`  correct (true positive)    : ${nTP}`);
    console.log(`  wrong (false positive)     : ${nFP}`);
    console.log(`  redacted extra text around : ${nOver}`);
    console.log(line);
    console.log(`PRECISION     ${pct(precision)}`);
    console.log(`RECALL        ${pct(recall)}    (strict, fully redacted only: ${pct(strictRecall)})`);
    console.log(`F1            ${pct(f1(precision, recall))}`);
    console.log(line);

    console.log("\nPER CATEGORY (prediction must have the right category)");
    console.log(line);
    console.log("Category          Labeled  Found  Recall   Flagged  Correct  Precision     F1");
    for (const c of perCategory) {
        console.log(
            c.label.padEnd(17) +
            String(c.gt).padStart(8) +
            String(c.found).padStart(7) +
            pct(c.recall).padStart(8) +
            String(c.predicted).padStart(10) +
            String(c.correct).padStart(9) +
            pct(c.precision).padStart(11) +
            pct(c.f1).padStart(8)
        );
    }
    console.log(line);

    console.log("\nPER PAGE");
    console.log(line);
    console.log("Page                               Labeled  Missed  Flagged  False pos.");
    for (const p of pages) {
        const missed = p.gtRecords.filter((r) => r.status === "missed").length;
        const fp = p.targetList.filter((t) => !t.tp).length;
        console.log(
            p.fileName.padEnd(35) +
            String(p.gtRecords.length).padStart(7) +
            String(missed).padStart(8) +
            String(p.targetList.length).padStart(9) +
            String(fp).padStart(12)
        );
    }
    console.log(line);

    if (unknownCategories.size) {
        console.log(`\nWARNING: categories not in categories.js: ${[...unknownCategories].join(", ")}`);
    }

    // ----- write files
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const fpRows = allTargets.filter((t) => !t.tp);
    fs.writeFileSync(
        path.join(OUT_DIR, "false_positives.csv"),
        ["page,flagged_as,kind,element,text"]
            .concat(fpRows.map((t) => [t.page, [...t.labels].join("|"), t.kind, t.el.tagName.toLowerCase(), clip(t.shownText, 80)].map(csvCell).join(",")))
            .join("\n") + "\n"
    );

    const missRows = allGt.filter((r) => r.status !== "full");
    fs.writeFileSync(
        path.join(OUT_DIR, "missed.csv"),
        ["page,label,status,coverage,text"]
            .concat(missRows.map((r) => [r.page, r.label, r.status, r.coverage.toFixed(2), clip(r.text, 80)].map(csvCell).join(",")))
            .join("\n") + "\n"
    );

    const wrongCatRows = allGt.filter((r) => r.status !== "missed" && !r.categoryCorrect);
    fs.writeFileSync(
        path.join(OUT_DIR, "wrong_category.csv"),
        ["page,label,flagged_as,text"]
            .concat(wrongCatRows.map((r) => [r.page, r.label, [...r.predictedLabels].join("|"), clip(r.text, 80)].map(csvCell).join(",")))
            .join("\n") + "\n"
    );

    const report = {
        timestamp: new Date().toISOString(),
        extension: EXT_DIR,
        model: PREDS_FILE ? { preds: PREDS_FILE, labels: MODEL_LABELS, threshold: THRESHOLD, rules: USE_RULES } : null,
        pages: pageFiles.length,
        overall: {
            labeled: nGt, fully_redacted: nFull, partly_redacted: nPartial, missed: nMissed,
            flagged: nPred, true_positives: nTP, false_positives: nFP, over_redaction: nOver,
            precision, recall, strict_recall: strictRecall, f1: f1(precision, recall)
        },
        per_category: perCategory,
        per_page: pages.map((p) => ({
            page: p.fileName,
            labeled: p.gtRecords.length,
            missed: p.gtRecords.filter((r) => r.status === "missed").length,
            flagged: p.targetList.length,
            false_positives: p.targetList.filter((t) => !t.tp).length
        }))
    };
    fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));

    console.log(`\nDetails written to ${path.relative(process.cwd(), OUT_DIR) || "."}/`);
    console.log("  report.json          all numbers");
    console.log("  false_positives.csv  everything flagged that is not sensitive");
    console.log("  missed.csv           sensitive items missed or only partly covered");
    console.log("  wrong_category.csv   caught, but labeled as the wrong category\n");
}

main();
