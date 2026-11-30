"""Runs a token-level GLiNER PII model (e.g. knowledgator/gliner-pii-edge-v1.0)
from its ONNX file on exported text units.

GLiNER is "zero-shot": you pass the list of things to find as plain words
("name", "phone number", ...) together with the text. The JavaScript gliner
library does not support token-level models yet, so this follows the official
Python implementation (gliner 0.2.x: processor.prepare_inputs, prepare_word_mask
and decoding.TokenDecoder).

Usage:
  python3 models/run_gliner_token.py <model_dir> <onnx_file> units.json preds/out.json

Needs: pip install onnxruntime tokenizers
"""
import json
import re
import sys
import time

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

# What to ask the model for -> our label (see eval/categories.js)
LABELS = {
    "name": "NAME",
    "name medical professional": "NAME",
    "dob": "DOB",
    "email address": "EMAIL",
    "phone number": "PHONE",
    "location address": "ADDRESS",
    "bank account": "BANK_ACCOUNT",
    "user name": "USERNAME",
    "password": "PASSWORD",
    "medical condition": "MEDICAL",
}
MIN_SCORE = 0.3          # keep everything above this; scoring can raise it with --threshold
WORD_PATTERN = re.compile(r"\w+(?:[-_]\w+)*|\S")   # GLiNER's "whitespace" splitter


def sigmoid(x):
    return 1 / (1 + np.exp(-x))


def predict(sess, tok, cfg, text):
    words = [(m.group(), m.start(), m.end()) for m in WORD_PATTERN.finditer(text)]
    if not words:
        return []

    prompt = []
    for label in LABELS:
        prompt += [cfg["ent_token"], label]
    prompt.append(cfg["sep_token"])

    enc = tok.encode(prompt + [w for w, _, _ in words], is_pretokenized=True)
    ids = np.array([enc.ids], dtype=np.int64)

    # word index (1-based, text words only) on the first sub-token of each word
    words_mask = np.zeros_like(ids)
    seen = set()
    for t, wid in enumerate(enc.word_ids):
        if wid is None or wid < len(prompt) or wid in seen:
            continue
        seen.add(wid)
        words_mask[0, t] = wid - len(prompt) + 1

    logits = sess.run(None, {
        "input_ids": ids,
        "attention_mask": np.ones_like(ids),
        "words_mask": words_mask,
        "text_lengths": np.array([[len(words)]], dtype=np.int64),
    })[0][0]                                   # (words, classes, 3)
    probs = sigmoid(logits)
    start, end, inside = probs[..., 0], probs[..., 1], probs[..., 2]
    names = list(LABELS)

    spans = []
    for st, c in zip(*np.where(start > MIN_SCORE)):
        for ed in np.where(end[:, c] > MIN_SCORE)[0]:
            if ed < st:
                continue
            ins = inside[st:ed + 1, c]
            if (ins < MIN_SCORE).any():
                continue
            score = float(min(ins.min(), start[st, c], end[ed, c]))
            spans.append((score, int(st), int(ed), names[c]))

    # flat NER: best-scoring spans first, no overlaps
    spans.sort(reverse=True)
    taken, out = set(), []
    for score, st, ed, name in spans:
        if any(i in taken for i in range(st, ed + 1)):
            continue
        taken.update(range(st, ed + 1))
        out.append({"start": words[st][1], "end": words[ed][2], "label": LABELS[name],
                    "model_label": name, "score": round(score, 4)})
    return out


def main():
    model_dir, onnx_file, units_file, out_file = sys.argv[1:5]
    cfg = json.load(open(f"{model_dir}/gliner_config.json"))
    tok = Tokenizer.from_file(f"{model_dir}/tokenizer.json")
    tok.no_truncation()
    tok.no_padding()

    t_load = time.time()
    sess = ort.InferenceSession(f"{model_dir}/{onnx_file}", providers=["CPUExecutionProvider"])
    load_s = time.time() - t_load

    units = json.load(open(units_file))
    preds = []
    t0 = time.time()
    for u in units:
        for p in predict(sess, tok, cfg, u["text"]):
            preds.append({"page": u["page"], "unit": u["unit"], **p, "text": u["text"][p["start"]:p["end"]]})
    run_s = time.time() - t0

    json.dump({"model": model_dir, "onnx": onnx_file, "labels": LABELS, "load_seconds": load_s,
               "run_seconds": run_s, "units": len(units), "predictions": preds}, open(out_file, "w"), indent=1)
    print(f"{model_dir}: {len(preds)} spans, {len(units)} units in {run_s:.2f}s (load {load_s:.2f}s)")


if __name__ == "__main__":
    main()
