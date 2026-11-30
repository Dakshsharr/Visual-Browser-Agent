#!/usr/bin/env node
// Runs run-dom-eval.js for several setups and prints one comparison table.
//
// Usage: node compare.js [--heldout]
//   Edit SETUPS below to add models. Each "preds" file comes from a model runner
//   (see models/). For the held-out pages the runner output ends in _heldout.json.

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const HELDOUT = process.argv.includes("--heldout");
const PAGES = HELDOUT ? "pages-heldout" : "pages";
const suffix = HELDOUT ? "_heldout" : "";

// Model labels that count as personal data (organisations, plain places, URLs do not)
const PII_LABELS = "NAME,ADDRESS,EMAIL,PHONE,DOB,BANK_ACCOUNT,FINANCIAL,GOV_ID,USERNAME,PASSWORD," +
    "MEDICAL,CARD,CVV,HEALTH_ID,PASSPORT,EMPLOYEE_ID,UPI,PAN,AADHAAR";

// name, preds file (without .json), extra args
const SETUPS = [
    ["Rules only", null, []],
    ...fs.readdirSync(path.join(__dirname, "preds"))
        .filter((f) => f.endsWith(".json") && (HELDOUT ? f.endsWith("_heldout.json") : !f.endsWith("_heldout.json")))
        .map((f) => f.replace(/\.json$/, "").replace(/_heldout$/, ""))
        .sort()
        .flatMap((name) => [
            [`${name} (names)`, name, ["--labels", "NAME"]],
            [`${name} (PII labels)`, name, ["--labels", PII_LABELS]]
        ])
];

const pct = (x) => (x === null || x === undefined ? "  n/a" : (x * 100).toFixed(1).padStart(5) + "%");

console.log(`\nPages: ${PAGES}\n`);
console.log("Setup".padEnd(40) + "Precision  Recall   F1      FP  Missed  Names found");
console.log("-".repeat(98));

for (const [label, preds, extra] of SETUPS) {
    const out = path.join(__dirname, "results-compare");
    const args = ["run-dom-eval.js", "--pages", PAGES, "--out", "results-compare", ...extra];
    if (preds) args.push("--preds", path.join("preds", `${preds}${suffix}.json`));
    execFileSync("node", args, { cwd: __dirname, stdio: "ignore" });

    const r = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    const o = r.overall;
    const names = r.per_category.find((c) => c.label === "NAME");
    console.log(
        label.padEnd(40) +
        pct(o.precision).padStart(9) +
        pct(o.recall).padStart(8) +
        pct(o.f1).padStart(8) +
        String(o.false_positives).padStart(6) +
        String(o.missed).padStart(8) +
        `   ${names ? `${names.found}/${names.gt}` : "-"}`.padStart(12)
    );
}
console.log("");
