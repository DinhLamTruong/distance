# Distance

Browser-only OCR for trip screenshots and motorcycle route estimates. The static site and all OCR assets can be deployed together on GitHub Pages; no Node server, Ollama installation, or hosted AI API is required.

## OCR pipeline

- Tesseract.js with Vietnamese trained data reads the image in the browser.
- The scanner detects trip-card regions and reads cards separately, falling back to the full image when card boundaries are not detected.
- When a card's address OCR appears uncertain, the bundled AsterNet ONNX model can reread address lines using WebGPU. The image stays in the browser. The model is an OCR recognizer, not a general-purpose AI that can infer arbitrary missing streets.
- Browser-model output only replaces visibly uncertain OCR (low confidence, suspicious characters, or visible truncation). Original OCR, model output, and review flags are included in exported JSON. High-confidence text remains unchanged.
- The app loads `data/address-knowledge.json` at startup. Its exact, accent-insensitive entries complete only known truncated pickup or dropoff addresses; unmatched or missing text is not invented. Known named places can include `map_search`, a concise Google Maps query distinct from the full OCR address. The administrative catalog is reference context, not a street/POI database.
- Review addresses and any marked JSON completion against the screenshot. OCR confidence is not proof of correctness.

## Deploy and run

Deploy the repository as a static GitHub Pages site with the repository root as the site source. For local testing, serve the repository over `http://localhost` (for example with the VS Code Live Server extension) and open `index.html` through that server. Opening it as a `file://` URL is not supported.

The browser OCR model requires HTTPS or localhost and WebGPU support. Its first load downloads the bundled model (about 43 MB); browser caching should reduce later loads. If WebGPU or model initialization is unavailable, Tesseract and the local address data remain usable, and the app reports that browser AI OCR is unavailable. Actual WebGPU support and performance depend on the visitor's browser and device.

All model and runtime files are stored in this repository under `models/` and `libs/`. No screenshot is uploaded to an AI service. Tesseract library/data retain CDN fallbacks if their bundled assets cannot load.

## Tests

Run the OCR regression suite with:

```powershell
node --test tests\ocr-regression.test.js
```
