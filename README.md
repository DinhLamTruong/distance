# Distance

Local-first OCR for Bee trip screenshots and motorcycle route estimates.

## OCR pipeline

- Tesseract.js 5 with Vietnamese trained data recognizes text in the browser.
- The scanner detects white trip-card bands from image pixels, crops each card, then OCRs cards separately. If card boundaries are not detected, it falls back to OCR on the full image.
- Trip cards are parsed into time, date, service, fare, pickup, and dropoff fields. The JSON export includes OCR confidence and bounding boxes, source image, and truncation/validation flags.
- A card clipped by the screenshot can still appear in the JSON when its time, service, and fare are visible. Missing addresses are left empty and flagged rather than invented.
- The scanner can complete a truncated pickup only when its OCR text matches a trusted entry in the local address JSON. Inferences remain marked `address_inferred` and are shown in the UI for manual verification; unmatched text keeps its ellipsis.
- The OCR model confidence is an indicator, not proof that a price or address is correct. Review the exported evidence and the on-screen addresses.

### Browser OCR model

The optional AsterNet Vietnamese line-recognition model and ONNX Runtime Web 1.31.1 are bundled under `models/asternet/` and `libs/onnxruntime/`. The model is loaded only when explicitly enabled in a browser with WebGPU and the app is served from HTTPS or localhost. It is not downloaded from a hosted AI service; on the tested desktop browser, first inference loaded about 43 MB of weights plus about 29 MB of WASM runtime from this repo. Browsers without WebGPU (including most `file://` sessions and some phones) continue with Tesseract and the local JSON reference. The option is off by default to avoid extra downloads, battery use, and unverified model suggestions.

When enabled, Tesseract still detects and crops cards first. AsterNet then rereads text lines in batches, excluding apparent service, time, and fare lines. Its output is a suggestion only: the app keeps Tesseract's text as the parsed result, shows differing model suggestions for manual comparison, and exports both texts, model confidence, and a review flag. This is a review aid, not verification: the model's published benchmark is not a measurement on Bee screenshots, and the threshold is not calibrated for this app. Verify addresses and prices against the source image.

The bundled model metadata identifies AsterNet 1.0-production by `asterxlabs` and declares MIT; it is pinned to [revision `aec29ab`](https://huggingface.co/asterxlabs/asternet-vietnamese-ocr/tree/aec29ab0aaf26061e861cb4b3a301988744c5fa3). The model SHA-256 is `10C96B533E1F64031D73EDFDDAFD7D4B13595544F11891F0531BCD72CB29BE80`. ONNX Runtime Web is also MIT-licensed. WebGPU execution support and speed vary by browser/device, and some model operations may run on CPU. The model is not trained by the app or by importing address JSON.

To use WebGPU locally, serve this folder over localhost instead of opening `index.html` as a `file://` URL. For example, from PowerShell:

```powershell
Set-Location D:\distance
python -m http.server 8000
```

Then open `http://localhost:8000/` in a browser with WebGPU support. The app still works without WebGPU; only the optional model suggestions are unavailable.

All OCR runs in the browser. The optional Ollama vision model (`qwen2.5vl:3b`) runs only on this computer when explicitly enabled and sends the card image to `127.0.0.1`; no image is sent to a hosted AI API. Tesseract remains the fallback if the browser model or Ollama is unavailable. The Tesseract worker and language files are loaded locally when available, with CDN fallbacks for those runtime assets.

## Local address JSON

The app does not train a model from JSON. The `entries` list is a small offline reference for exact, accent-insensitive matching of known truncated pickup text. The same file also contains an `administrative_catalog` with 168 current HCMC wards, communes, and the Côn Đảo special zone, 493 former-to-current unit relationships, and 42 historical district-level names across the pre-merger HCMC, Bình Dương, and Bà Rịa - Vũng Tàu areas. Current names are checked against Resolution 1685/NQ-UBTVQH15; the former-unit crosswalk is attributed and licensed in the JSON source metadata.

When Ollama is enabled, only administrative names that overlap the OCR text are included as review-only context. They are never applied as automatic address replacements; preserve historical names when the image shows them, and do not infer missing streets or points of interest from this catalog. It is an administrative-name reference, not a street/POI database or model training data.

When served over HTTP(S), the app automatically loads `data/address-knowledge.json`; legacy saved entries are merged without overriding newer repo defaults, while newly imported entries can override a matching completion rule. With `file://`, load JSON with the file picker. Imported data is kept separately in this browser's local storage when available, so it does not need to be selected again. Import a JSON file with this shape to add trusted completions:

```json
{
  "version": 1,
  "entries": [
    {
      "match": "OCR text ending in ...",
      "aliases": ["Another observed OCR variant ending in ..."],
      "completed": "Manually verified full pickup address",
      "reason": "Where this correction was verified"
    }
  ]
}
```

Only truncated `match` and `aliases` are accepted; aliases are optional exact OCR variants, not fuzzy matching. Each completion is an explicit replacement, not a general AI guess; use verified addresses and keep `reason` meaningful. These completion rules help only when OCR text matches an entry—they cannot cover every address or verify a location. Keep ambiguous truncations unmatched rather than guessing. The file picker works when opening `index.html` directly, where browsers restrict automatic reads of neighboring JSON files.

## AI status

The optional local vision-language model is `qwen2.5vl:3b`, run by Ollama on this computer (not bundled into the FE repo). It is off by default. To use it, install Ollama, then download the model once:

```powershell
ollama pull qwen2.5vl:3b
```

Keep Ollama running, open the app, and enable “Tăng cường bằng AI cục bộ qua Ollama”. The local administrative catalog is added only when likely names match the OCR text. Uncertain fields retain their truncation marker. AI changes and disagreements with Tesseract are included in exported JSON and flagged for review; model output is not proof that an address or fare is correct. If Ollama is unavailable or inference fails, the scan continues with Tesseract and reports the AI error. The local JSON reference works independently of Ollama.

## Tests

Run the OCR regression suite with:

```powershell
node --test tests\ocr-regression.test.js
```
