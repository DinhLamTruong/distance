# Distance

Local-first OCR for Bee trip screenshots and motorcycle route estimates.

## OCR pipeline

- Tesseract.js 5 with Vietnamese trained data recognizes text in the browser.
- The scanner detects white trip-card bands from image pixels, crops each card, then OCRs cards separately. If card boundaries are not detected, it falls back to OCR on the full image.
- Trip cards are parsed into time, date, service, fare, pickup, and dropoff fields. The JSON export includes OCR confidence and bounding boxes, source image, and truncation/validation flags.
- A card clipped by the screenshot can still appear in the JSON when its time, service, and fare are visible. Missing addresses are left empty and flagged rather than invented.
- The OCR model confidence is an indicator, not proof that a price or address is correct. Review the exported evidence and the on-screen addresses.

Images are processed in the browser. When enabled, each detected card crop is sent only to the local Ollama service at `127.0.0.1`; no image is sent to a hosted AI API. Tesseract remains the fallback if Ollama is unavailable. The worker and OCR language files are loaded locally when available, with CDN fallbacks for those runtime assets.

## AI status

The optional local vision-language model is `qwen2.5vl:3b`. Install Ollama, then download the model once:

```powershell
ollama pull qwen2.5vl:3b
```

Keep Ollama running, open the app, and leave “Tăng cường bằng AI cục bộ” enabled. The AI's changes and any disagreements with Tesseract are included in the exported JSON and flagged for review; model output is not proof that an address or fare is correct. If Ollama is unavailable or inference fails, the scan continues with Tesseract and reports the AI error.

## Tests

Run the OCR regression suite with:

```powershell
node --test tests\ocr-regression.test.js
```
