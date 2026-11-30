#!/usr/bin/env node
// Writes the text units of every test page to a JSON file, for model runners
// written in any language (Python, Node, ...).
//
// Usage: node export-units.js [--pages pages] [--out units.json]

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { extractTextUnits } = require("./text-units");

function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const pagesDir = path.resolve(__dirname, arg("--pages", "pages"));
const outFile = path.resolve(process.cwd(), arg("--out", "units.json"));

const out = [];
for (const file of fs.readdirSync(pagesDir).filter((f) => f.endsWith(".html")).sort()) {
    const dom = new JSDOM(fs.readFileSync(path.join(pagesDir, file), "utf8"));
    for (const unit of extractTextUnits(dom.window.document)) {
        out.push({ page: file, unit: unit.id, text: unit.text });
    }
}

fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(`${out.length} text units from ${pagesDir} -> ${outFile}`);
