// Runs the SHIPPED model setup: @newmean-ai/pii SDK (built-in WebAssembly engine)
// with the model files bundled in extension/models/pii-medium.
// Usage: node models/run_newmean_sdk.mjs units.json preds/out.json [sensitivity]
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRedactor } from "@newmean-ai/pii";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelDir = path.resolve(here, "../../extension/models/pii-medium");
const [unitsFile, outFile, sens = "0"] = process.argv.slice(2);
const LABELS = { PERSON: "NAME", PERSON_L2: "NAME", ADDRESS: "ADDRESS", USERNAME: "USERNAME", DATE_OF_BIRTH: "DOB",
  EMAIL: "EMAIL", PHONE: "PHONE", ID_NUMBER: "GOV_ID", FINANCIAL: "FINANCIAL", SECRET: "PASSWORD", ORG: "ORG", URL: "URL", URL_L2: "URL" };

// serve the bundled model files from disk
const fileFetch = async (url) => {
  const p = path.join(modelDir, url.replace("local://model/", ""));
  const buf = fs.readFileSync(p);
  return new Response(buf, { status: 200 });
};

const t0 = performance.now();
const redactor = await createRedactor({ size: "medium", modelUrl: "local://model/", fetch: fileFetch, cache: false, sensitivity: Number(sens), strictShortNames: process.env.STRICT === "1" });
const loadMs = performance.now() - t0;
const units = JSON.parse(fs.readFileSync(unitsFile, "utf8"));
const preds = [];
const t1 = performance.now();
for (const u of units) {
  for (const s of await redactor.detect(u.text)) {
    preds.push({ page: u.page, unit: u.unit, start: s.start, end: s.end, label: LABELS[s.label] || s.label, model_label: s.label, score: 1, text: u.text.slice(s.start, s.end) });
  }
}
const ms = performance.now() - t1;
fs.writeFileSync(outFile, JSON.stringify({ model: "newmean pii-medium (SDK " + redactor.info.packageVersion + ", " + redactor.engine + ")", sensitivity: Number(sens), loadMs, ms, units: units.length, predictions: preds }, null, 1));
console.log(`SDK ${redactor.engine} sens=${sens}: load ${loadMs.toFixed(0)} ms, ${units.length} units in ${ms.toFixed(0)} ms, ${preds.length} spans`);
