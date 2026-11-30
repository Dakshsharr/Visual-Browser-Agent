#!/usr/bin/env bash
# Downloads the ONNX model files compared in MODEL_RESULTS.md into eval/models/files/.
# Usage (from eval/):  bash models/download_models.sh
set -e
DEST="$(dirname "$0")/files"

get() {
  repo=$1; shift
  for f in "$@"; do
    mkdir -p "$DEST/$repo/$(dirname "$f")"
    if [ ! -s "$DEST/$repo/$f" ]; then
      echo "downloading $repo/$f"
      curl -sSL -o "$DEST/$repo/$f" "https://huggingface.co/$repo/resolve/main/$f"
    fi
  done
}

# Recommended model (11 MB)
get newmean-ai/pii-medium config.json tokenizer.json tokenizer_config.json onnx/model_q4e.onnx

# Other models from the comparison
get newmean-ai/pii-large config.json tokenizer.json tokenizer_config.json onnx/model_q4e.onnx
get OpenMed/OpenMed-PII-ClinicalE5-Small-33M-v1-onnx-android config.json tokenizer.json tokenizer_config.json model_int8.onnx
get Xenova/bert-base-NER config.json tokenizer.json tokenizer_config.json onnx/model_int8.onnx
get nationaldesignstudio/rampart config.json tokenizer.json tokenizer_config.json onnx/model_q4.onnx
get knowledgator/gliner-pii-edge-v1.0 gliner_config.json tokenizer.json tokenizer_config.json onnx/model_quint8.onnx
get knowledgator/gliner-pii-small-v1.0 gliner_config.json tokenizer.json tokenizer_config.json onnx/model_quint8.onnx

echo "done -> $DEST"
