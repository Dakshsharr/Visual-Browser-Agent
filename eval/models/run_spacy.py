"""Reference runner: spaCy NER on the exported text units.

spaCy cannot run inside the browser extension; it is here only as a
well-known baseline to compare the browser models against.

Usage: python3 models/run_spacy.py units.json en_core_web_sm preds/spacy_sm.json
"""
import json, sys, time
import spacy

LABELS = {"PERSON": "NAME", "GPE": "LOCATION", "LOC": "LOCATION", "FAC": "ADDRESS", "ORG": "ORG", "DATE": "DATE"}

units_file, model_name, out_file = sys.argv[1:4]
units = json.load(open(units_file))
nlp = spacy.load(model_name)

t0 = time.time()
preds = []
for u, doc in zip(units, nlp.pipe([u["text"] for u in units])):
    for ent in doc.ents:
        if ent.label_ in LABELS:
            preds.append({"page": u["page"], "unit": u["unit"], "start": ent.start_char, "end": ent.end_char,
                          "label": LABELS[ent.label_], "score": 1.0, "text": ent.text})
elapsed = time.time() - t0
json.dump({"model": model_name, "seconds": elapsed, "units": len(units), "predictions": preds}, open(out_file, "w"), indent=1)
print(f"{model_name}: {len(preds)} entities in {len(units)} units, {elapsed:.2f}s")
