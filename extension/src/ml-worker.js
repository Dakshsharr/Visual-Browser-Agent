// On-device PII model, running in a Web Worker so the side panel stays responsive.
// Model: newmean-ai/pii-medium (11 MB, Apache-2.0), bundled in models/pii-medium/,
// run by the @newmean-ai/pii SDK's built-in WebAssembly engine. Nothing is downloaded.
import { createRedactor } from "@newmean-ai/pii";

// Labels the model is used for. Numbers and IDs are left to the rules (rule.js),
// which are more precise for them (checksums, context) - see eval/MODEL_RESULTS.md.
const LABELS = ["PERSON", "PERSON_L2", "ADDRESS", "USERNAME"];

// Places are not people: the model sometimes reads city/state names as names.
const PLACES = ["Delhi", "New Delhi", "Mumbai", "Bengaluru", "Bangalore", "Chennai", "Kolkata", "Hyderabad", "Pune",
    "Ahmedabad", "Jaipur", "Lucknow", "Kanpur", "Nagpur", "Indore", "Bhopal", "Patna", "Surat", "Vadodara", "Kochi",
    "Chandigarh", "Mysuru", "Mysore", "Coimbatore", "Visakhapatnam", "Noida", "Gurugram", "Gurgaon", "Udaipur",
    "Bihar", "Karnataka", "Kerala", "Maharashtra", "Tamil Nadu", "Telangana", "Andhra Pradesh", "Uttar Pradesh",
    "Madhya Pradesh", "Rajasthan", "Gujarat", "Punjab", "Haryana", "West Bengal", "Odisha", "Assam", "Goa",
    "Jharkhand", "Chhattisgarh", "Uttarakhand", "Himachal Pradesh", "Jammu and Kashmir", "India", "Bharat"];

let redactor = null;
let redactorKey = "";

async function getRedactor(options = {}) {
    const allow = [...PLACES, ...(options.allow || [])].filter(Boolean);
    const key = JSON.stringify([allow, options.sensitivity ?? -0.5]);
    if (!redactor || key !== redactorKey) {
        redactor?.dispose?.();
        redactor = await createRedactor({
            size: "medium",
            modelUrl: new URL("models/pii-medium/", self.location.href).href,
            cache: false,
            labels: LABELS,
            sensitivity: options.sensitivity ?? -0.5,
            strictShortNames: true,
            allow
        });
        redactorKey = key;
    }
    return redactor;
}

self.onmessage = async (event) => {
    const { id, type, texts, options } = event.data;
    try {
        const t0 = performance.now();
        const r = await getRedactor(options);
        const loadMs = performance.now() - t0;
        if (type === "init") {
            self.postMessage({ id, ok: true, loadMs, info: r.info });
            return;
        }
        if (type === "detect") {
            const t1 = performance.now();
            const spans = [];
            for (const text of texts) {
                spans.push(text && /\p{L}/u.test(text) ? await r.detect(text) : []);
            }
            self.postMessage({ id, ok: true, spans, ms: performance.now() - t1, loadMs });
        }
    } catch (err) {
        self.postMessage({ id, ok: false, error: String(err && err.message || err) });
    }
};
