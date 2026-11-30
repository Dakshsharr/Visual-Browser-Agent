"""Runs an ONNX token-classification (BIO) PII/NER model on exported text units.

The model files are the same ONNX files the browser extension would load, so the
numbers carry over (the browser uses onnxruntime-web with the same weights).

Usage:
  python3 models/run_token_model.py <model_dir> <onnx_file> <label_map> units.json preds/out.json

  label_map is one of the keys in LABEL_MAPS below.

Needs: pip install onnxruntime tokenizers
"""
import json
import sys
import time

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

# Model label -> our label (see eval/categories.js). Labels not listed are ignored.
LABEL_MAPS = {
    "conll": {"PER": "NAME", "LOC": "LOCATION", "ORG": "ORG", "MISC": "MISC"},
    "rampart": {
        "GIVEN_NAME": "NAME", "SURNAME": "NAME",
        "BUILDING_NUMBER": "ADDRESS", "STREET_NAME": "ADDRESS", "SECONDARY_ADDRESS": "ADDRESS",
        "CITY": "ADDRESS", "STATE": "ADDRESS", "ZIP_CODE": "ADDRESS",
        "EMAIL": "EMAIL", "PHONE": "PHONE", "BANK_ACCOUNT": "BANK_ACCOUNT",
        "GOVERNMENT_ID": "GOV_ID", "PASSPORT": "PASSPORT", "DRIVERS_LICENSE": "GOV_ID",
        "TAX_ID": "GOV_ID", "URL": "URL",
    },
    "newmean": {
        "PERSON": "NAME", "PERSON_L2": "NAME", "ADDRESS": "ADDRESS", "DATE_OF_BIRTH": "DOB",
        "EMAIL": "EMAIL", "PHONE": "PHONE", "FINANCIAL": "FINANCIAL", "ID_NUMBER": "GOV_ID",
        "ORG": "ORG", "USERNAME": "USERNAME", "URL": "URL", "URL_L2": "URL", "SECRET": "PASSWORD",
    },
    "openmed": {
        "first_name": "NAME", "last_name": "NAME",
        "street_address": "ADDRESS", "city": "ADDRESS", "state": "ADDRESS", "county": "ADDRESS",
        "postcode": "ADDRESS", "country": "LOCATION",
        "date_of_birth": "DOB", "email": "EMAIL", "phone_number": "PHONE", "fax_number": "PHONE",
        "user_name": "USERNAME", "password": "PASSWORD", "account_number": "BANK_ACCOUNT",
        "credit_debit_card": "CARD", "cvv": "CVV", "ssn": "GOV_ID", "tax_id": "GOV_ID",
        "certificate_license_number": "GOV_ID", "unique_id": "GOV_ID", "customer_id": "OTHER_ID",
        "employee_id": "EMPLOYEE_ID", "medical_record_number": "MEDICAL", "blood_type": "MEDICAL",
        "health_plan_beneficiary_number": "HEALTH_ID", "company_name": "ORG", "pin": "PIN",
    },
}

# Spans of the same label separated only by these characters are merged
# ("Rohan" + "Verma" -> one name, "12 MG Road" + ", " + "Pune" -> one address).
MERGE_GAP = {"ADDRESS": set(" ,.-\n\t/")}
DEFAULT_GAP = set(" .\t")


def snap_to_words(text, start, end):
    """Extend a span to whole words and trim spaces/punctuation at the edges."""
    while start > 0 and text[start - 1].isalnum():
        start -= 1
    while end < len(text) and text[end].isalnum():
        end += 1
    while start < end and not text[start].isalnum():
        start += 1
    while end > start and not text[end - 1].isalnum():
        end -= 1
    return start, end
MAX_TOKENS = 512


def softmax(x):
    e = np.exp(x - x.max(-1, keepdims=True))
    return e / e.sum(-1, keepdims=True)


def main():
    model_dir, onnx_file, map_name, units_file, out_file = sys.argv[1:6]
    label_map = LABEL_MAPS[map_name]
    config = json.load(open(f"{model_dir}/config.json"))
    id2label = {int(k): v for k, v in config["id2label"].items()}

    tok = Tokenizer.from_file(f"{model_dir}/tokenizer.json")
    tok.enable_truncation(MAX_TOKENS, stride=64)
    tok.no_padding()

    t_load = time.time()
    sess = ort.InferenceSession(f"{model_dir}/{onnx_file}", providers=["CPUExecutionProvider"])
    input_names = {i.name for i in sess.get_inputs()}
    load_s = time.time() - t_load

    units = json.load(open(units_file))
    preds = []
    t0 = time.time()

    for u in units:
        text = u["text"]
        first = tok.encode(text)
        encodings = [first] + list(first.overflowing)
        token_preds = {}  # char offset -> (label, prob, end)

        for enc in encodings:
            ids = np.array([enc.ids], dtype=np.int64)
            feeds = {"input_ids": ids, "attention_mask": np.ones_like(ids)}
            if "token_type_ids" in input_names:
                feeds["token_type_ids"] = np.zeros_like(ids)
            probs = softmax(sess.run(None, feeds)[0][0])
            for i, (s, e) in enumerate(enc.offsets):
                if enc.special_tokens_mask[i] or e <= s:
                    continue  # [CLS], [SEP], padding
                if s in token_preds:
                    continue
                k = int(probs[i].argmax())
                token_preds[s] = (id2label[k], float(probs[i][k]), e)

        # BIO decode into spans of our labels
        spans = []
        current = None
        prev_end = None
        for s in sorted(token_preds):
            tag, p, e = token_preds[s]
            kind = tag[2:] if tag[:2] in ("B-", "I-") else tag if tag != "O" else None
            ours = label_map.get(kind) if kind else None
            is_subword = prev_end is not None and s == prev_end and current is not None
            prev_end = e
            if ours is None and not is_subword:
                current = None
                continue
            if current and (is_subword or (ours == current["label"] and not tag.startswith("B-"))):
                current["end"] = e
                current["scores"].append(p)
                continue
            if ours is None:
                current = None
                continue
            current = {"start": s, "end": e, "label": ours, "scores": [p]}
            spans.append(current)

        for sp in spans:
            sp["start"], sp["end"] = snap_to_words(text, sp["start"], sp["end"])
        spans = [sp for sp in spans if sp["end"] > sp["start"]]

        # merge neighbours of the same label
        merged = []
        for sp in spans:
            gap_chars = MERGE_GAP.get(sp["label"], DEFAULT_GAP)
            if merged and merged[-1]["label"] == sp["label"] and \
                    sp["start"] - merged[-1]["end"] <= 3 and \
                    all(c in gap_chars for c in text[merged[-1]["end"]:sp["start"]]):
                merged[-1]["end"] = sp["end"]
                merged[-1]["scores"] += sp["scores"]
            elif merged and sp["start"] < merged[-1]["end"]:
                continue  # overlaps the previous span after snapping
            else:
                merged.append(dict(sp))

        for sp in merged:
            preds.append({
                "page": u["page"], "unit": u["unit"], "start": sp["start"], "end": sp["end"],
                "label": sp["label"], "score": round(float(np.mean(sp["scores"])), 4),
                "text": text[sp["start"]:sp["end"]],
            })

    run_s = time.time() - t0
    json.dump({"model": model_dir, "onnx": onnx_file, "load_seconds": load_s, "run_seconds": run_s,
               "units": len(units), "predictions": preds}, open(out_file, "w"), indent=1)
    print(f"{model_dir}: {len(preds)} spans, {len(units)} units in {run_s:.2f}s (load {load_s:.2f}s)")


if __name__ == "__main__":
    main()
