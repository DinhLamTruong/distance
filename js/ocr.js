/**
 * Module xử lý OCR (Tesseract.js) và nhận diện đơn hàng / địa chỉ / giá tiền
 */
(function(window) {
  'use strict';

  let cachedWorkerPromise = null;
  let cachedBrowserOcrSessionPromise = null;
  let cachedBrowserOcrVocabPromise = null;
  let addressKnowledgeEntries = [];
  let administrativeCatalog = null;
  const LOCAL_AI_MODEL = 'qwen2.5vl:3b';
  const LOCAL_AI_URL = 'http://127.0.0.1:11434/api/chat';
  const BROWSER_OCR_MODEL_PATH = './models/asternet/asternet.onnx';
  const BROWSER_OCR_VOCAB_PATH = './models/asternet/vocab.json';
  const BROWSER_OCR_RUNTIME_PATH = './libs/onnxruntime/';

  /**
   * Tải thư viện Tesseract.js (ưu tiên local libs, fallback sang CDN)
   */
  async function loadTesseractLibrary() {
    if (window.Tesseract) return window.Tesseract;
    const sources = [
      './libs/tesseract.min.js',
      'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
      'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js'
    ];

    let lastError = null;
    for (const src of sources) {
      try {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          const timer = setTimeout(() => {
            script.remove();
            reject(new Error('Hết thời gian tải từ ' + src));
          }, 8000);
          script.src = src;
          script.async = true;
          script.onload = () => {
            clearTimeout(timer);
            resolve();
          };
          script.onerror = () => {
            clearTimeout(timer);
            script.remove();
            reject(new Error('Không tải được: ' + src));
          };
          document.head.appendChild(script);
        });
        if (window.Tesseract) return window.Tesseract;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error('Không thể tải thư viện Tesseract.js.');
  }

  function canRunBrowserOcr() {
    const protocol = window.location.protocol;
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    return window.isSecureContext && !!window.navigator.gpu &&
      (protocol === 'https:' || (protocol === 'http:' && localHost));
  }

  async function loadBrowserOcrSession(statusCallback) {
    if (!canRunBrowserOcr()) {
      throw new Error('OCR WebGPU cần HTTPS hoặc localhost cùng trình duyệt có WebGPU.');
    }

    if (!window.ort) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const timer = setTimeout(() => {
          script.remove();
          reject(new Error('Hết thời gian tải ONNX Runtime cục bộ.'));
        }, 15000);
        script.src = new URL(BROWSER_OCR_RUNTIME_PATH + 'ort.webgpu.min.js', document.baseURI).href;
        script.async = true;
        script.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        script.onerror = () => {
          clearTimeout(timer);
          script.remove();
          reject(new Error('Không tải được ONNX Runtime trong repo.'));
        };
        document.head.appendChild(script);
      });
    }

    if (!cachedBrowserOcrSessionPromise) {
      cachedBrowserOcrSessionPromise = (async () => {
        statusCallback?.('Đang khởi tạo WebGPU và nạp model OCR tiếng Việt (khoảng 43 MB)...');
        const runtime = window.ort;
        runtime.env.wasm.wasmPaths = new URL(BROWSER_OCR_RUNTIME_PATH, document.baseURI).href;
        runtime.env.wasm.numThreads = 1;
        runtime.env.wasm.proxy = false;
        runtime.env.logLevel = 'error';
        const modelUrl = new URL(BROWSER_OCR_MODEL_PATH, document.baseURI).href;
        return runtime.InferenceSession.create(modelUrl, {
          executionProviders: ['webgpu'],
          graphOptimizationLevel: 'all'
        });
      })();
    }

    try {
      return await cachedBrowserOcrSessionPromise;
    } catch (error) {
      cachedBrowserOcrSessionPromise = null;
      throw error;
    }
  }

  async function loadBrowserOcrVocab() {
    if (!cachedBrowserOcrVocabPromise) {
      cachedBrowserOcrVocabPromise = (async () => {
        const response = await fetch(new URL(BROWSER_OCR_VOCAB_PATH, document.baseURI));
        if (!response.ok) {
          throw new Error(`Không tải được bảng ký tự OCR (${response.status}).`);
        }
        const data = await response.json();
        if (!Array.isArray(data.chars) || data.chars.length !== 227 || data.chars[0] !== '<blank>') {
          throw new Error('Bảng ký tự OCR không khớp với model đã đóng gói.');
        }
        return data.chars;
      })();
    }

    try {
      return await cachedBrowserOcrVocabPromise;
    } catch (error) {
      cachedBrowserOcrVocabPromise = null;
      throw error;
    }
  }

  /**
   * Khởi tạo worker OCR một lần và tái sử dụng (giúp scan nhanh vượt trội)
   */
  async function getOcrWorker(statusCallback) {
    if (cachedWorkerPromise) return cachedWorkerPromise;

    cachedWorkerPromise = (async () => {
      const OCR = await loadTesseractLibrary();
      const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';

      const logger = m => {
        if (typeof statusCallback === 'function') {
          const label = m.status || 'Đang xử lý';
          const pct = m.progress == null ? '' : ` (${Math.round(m.progress * 100)}%)`;
          statusCallback(`${label}${pct}`);
        }
      };

      // Cấu hình local offline trong D:\distance\libs
      const localConfig = {
        workerPath: new URL('./libs/worker.min.js', document.baseURI).href,
        corePath: new URL('./libs/core/', document.baseURI).href,
        langPath: new URL('./libs/lang/', document.baseURI).href,
        gzip: true,
        cacheMethod: 'write',
        logger
      };

      // Cấu hình fallback CDN
      const cdnConfig = {
        workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
        corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
        langPath: 'https://tessdata.projectnaptha.com/4.0.0',
        gzip: true,
        cacheMethod: 'write',
        logger
      };

      if (isHttp) {
        try {
          return await OCR.createWorker('vie', 1, localConfig);
        } catch (e) {
          console.warn('Worker local không khởi tạo được, chuyển sang CDN...', e);
        }
      }

      try {
        return await OCR.createWorker('vie', 1, cdnConfig);
      } catch (err) {
        try {
          return await OCR.createWorker('vie', 1, localConfig);
        } catch (err2) {
          cachedWorkerPromise = null;
          throw new Error('Lỗi khởi tạo bộ nhận diện OCR: ' + (err.message || err));
        }
      }
    })().catch(err => {
      cachedWorkerPromise = null;
      throw err;
    });

    return cachedWorkerPromise;
  }

  /**
   * Phóng ảnh chụp màn hình vừa đủ và giữ nguyên màu/nét gốc để không làm mất dấu tiếng Việt.
   */
  function prepareOcrImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);

      img.onload = () => {
        try {
          const pixelBudget = 14000000;
          const scale = Math.min(
            2,
            Math.sqrt(pixelBudget / (img.width * img.height))
          );

          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);

          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          URL.revokeObjectURL(url);
          resolve(canvas);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Không thể tải hoặc giải mã tệp ảnh đã chọn.'));
      };

      img.src = url;
    });
  }

  /**
   * Trích xuất giá tiền từ chuỗi văn bản
   */
  function parseFareText(text, requireCurrency = false) {
    if (!text) return null;
    const cleaned = String(text)
      .replace(/[OoQ]/g, '0')
      .replace(/[óòọôơ]/gi, '6')
      .replace(/[Il|]/g, '1')
      .replace(/S/g, '5');

    const source = requireCurrency
      ? cleaned.replace(/(\d)\s*(?:đ|đồng|vnd|d)\b/ig, '$1đ')
      : cleaned;

    const pattern = requireCurrency
      ? /(?:^|[^\d])((?:\d{1,3}(?:[.,\s]\d{3})+)|\d{4,7})\s*đ(?=$|[^a-z])/ig
      : /(?:^|[^\d])((?:\d{1,3}(?:[.,\s]\d{3})+)|\d{4,7})(?=$|[^\d])/g;

    const matches = [...source.matchAll(pattern)];
    if (!matches.length) return null;

    const values = matches
      .map(m => Number(m[1].replace(/[.,\s]/g, '')))
      .filter(n => Number.isFinite(n) && n >= 1000 && n <= 10000000);

    if (!values.length) return null;
    return values.sort((a, b) => String(b).length - String(a).length || b - a)[0] ?? null;
  }

  function parseFareRange(text) {
    if (!text) return null;
    const cleaned = String(text)
      .replace(/[OoQ]/g, '0')
      .replace(/[óòọôơ]/gi, '6')
      .replace(/[Il|]/g, '1')
      .replace(/S/g, '5')
      .replace(/(\d)\s*(?:đ|đồng|vnd|d)\b/ig, '$1đ');
    const amounts = [...cleaned.matchAll(/(?:^|[^\d])((?:\d{1,3}(?:[.,\s]\d{3})+)|\d{4,7})\s*đ(?=$|[^a-z])/ig)]
      .map(match => Number(match[1].replace(/[.,\s]/g, '')))
      .filter(amount => Number.isFinite(amount) && amount >= 1000 && amount <= 10000000);

    if (amounts.length < 2 || !/đ\s*[-–—]\s*[\dOoQóòọôơIl|]/i.test(cleaned)) return null;
    return {
      min: Math.min(amounts[0], amounts[1]),
      max: Math.max(amounts[0], amounts[1])
    };
  }

  function normalizeLine(s) {
    return String(s || '').replace(/^[\s•·\-–—|¦]+/, '').replace(/\s+/g, ' ').trim();
  }

  function cleanOcrAddressFragment(text) {
    let line = normalizeLine(text);
    const truncationMarker = line.match(/(?:\.{2,}|…)\s*$/)?.[0].trim() || '';
    line = line
      .replace(/(?:\.{2,}|…)\s*$/, '')
      .replace(/^o\s+(?=cổng\s+chính\b)/iu, '')
      .replace(/^l\s*-\s*(?=điểm\s+đón\s+trả)/iu, '')
      .replace(/^l\s*-\s*(?=(?:[óòọôơo0]\s*)?\/\s*\d)/iu, '')
      .replace(/^[=~<>^]{1,2}\s*(?=2\s+(?:phẩm|trường\s+sơn)\b)/iu, '')
      .replace(/^(?:[ọỌ]|[©®]|[&@][\p{L}\d>?]*|s\s*=|[\p{L}]{1,2}(?=\s+\d))\s*/iu, '')
      .replace(/^[\p{L}\d]{1,2}[©®=~<>^]+\s+(?=(?:p\.?|q\.?|phường|quận|xã|thành|hồ)\b)/iu, '')
      .replace(/(^|\s)[©®=~<>^]{1,3}(?=\s|$)/gu, '$1')
      .replace(/^(?:[o0]\s*)?[óòọôơ](?=\s*\/\s*\d)/iu, '6')
      .replace(/^(\d)ó(?=\s)/iu, (_, digit) => `${digit}6`)
      .replace(/^(?:[©®]\s*)?\d{1,2}\s+(?=chí\s+minh\b)/iu, '')
      .replace(/\bS\?\s+(?=Ông\s+Lãnh\b)/iu, '')
      .replace(/(^|[\s,])Hồ\s+\d{1,2}\s+(?=Chí\s+Minh\b)/iu, '$1Hồ ')
      .replace(/\b36[óòọôơ](?:[óòọôơ6])?(?=\s+phan\s+văn\s+trị(?:\s|[,.;]|$))/iu, '366')
      .replace(/^[^\p{L}\p{N}]{0,3}(?:[\p{L}\p{N}]{1,3}[\p{P}\p{S}]*)?\s+(?=(?:thành\s+phố|tp\.?|hồ\s+chí\s+minh|ho\s+chi\s+minh)(?:\s|$|[,.;]))/iu, '')
      .trim();
    return truncationMarker && line ? `${line}${truncationMarker}` : line;
  }

  function fixKnownOcrAddressArtifacts(address) {
    return address
      .replace(/\bthực\s+2\s+phẩm\b/giu, 'Thực Phẩm')
      .replace(/\b(28)\s+2\s+(?=trường\s+sơn\b)/giu, '$1 ')
      .replace(/cầu\s*[=~<>^?]+\s*(?=ông\s+lãnh)/giu, 'Cầu ')
      .replace(/(^|[\s,])Hồ\s*[=~<>^?]*\s*\d{1,2}\s+(?=Chí\s+Minh\b)/giu, '$1Hồ ');
  }

  function normalizeServiceText(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim();
  }

  function getServiceType(text) {
    const service = normalizeServiceText(text);
    if (/^giao hang(?: sieu toc)?$/.test(service)) return 'Giao hàng Siêu tốc';
    if (/^be\s*bike$/.test(service)) return 'beBike';
    if (/^be\s*car$/.test(service)) return 'beCar';
    if (/^be\s*delivery$/.test(service)) return 'beDelivery';
    if (/^be\s*food$/.test(service)) return 'beFood';
    return null;
  }

  function isSupportedService(text) {
    const normalized = normalizeServiceText(text);
    return /(?:^|\s)(?:be\s*(?:bike|car|delivery|food)|giao\s+hang(?:\s+sieu\s+toc)?)(?=$|\s)/.test(normalized);
  }

  /**
   * Kiểm tra xem một dòng có phải là Header mở đầu một đơn hàng hay không:
   * - Có giờ hẹn: 04:35, 24/11
   * - HOẶC có giờ kèm giá tiền / beBike
   * - KHÔNG phải là đồng hồ thanh trạng thái ở mép trên cùng của điện thoại
   */
  function isOrderHeader(line, nextLines, imgHeight, isCardCrop = false) {
    const text = normalizeLine(line.text || '');
    if (!text) return false;

    // Loại bỏ đồng hồ thanh trạng thái hệ thống (y nằm trong 7% trên cùng của ảnh)
    if (!isCardCrop && line.bbox && imgHeight && (line.bbox.y0 / imgHeight) < 0.08) {
      return false;
    }

    // Khớp dạng giờ kèm ngày: "04:35, 24/11" hoặc "07:00, 24/11"
    const timeWithDate = /\b\d{1,2}:\d{2}\s*,\s*\d{1,2}\/\d{1,2}\b/;
    if (timeWithDate.test(text)) return true;

    // Chấp nhận mọi loại dịch vụ hỗ trợ, kể cả Giao hàng Siêu tốc.
    const pureTime = /\b\d{1,2}:\d{2}\b/;
    if (pureTime.test(text)) {
      const peek = [text, ...nextLines.map(l => l.text || '')].join(' ');
      if (isSupportedService(peek) && parseFareText(peek, true) !== null) {
        return true;
      }
    }

    return false;
  }

  /**
   * Trích xuất danh sách đơn hàng (địa chỉ điểm đón, điểm đến và giá cước) từ dữ liệu OCR
   */
  function splitLocation(address) {
    const text = String(address || '').trim();
    const firstComma = text.indexOf(',');
    if (firstComma < 0) return { name: null, address: text };

    const firstPart = text.slice(0, firstComma).trim();
    const startsWithAddress = /^(?:\d+[A-Za-z]?(?:[\/.-]\d+[A-Za-z]?)*\s+|hẻm\s+|ngõ\s+|ngách\s+|kiệt\s+)/iu.test(firstPart);
    if (startsWithAddress) return { name: null, address: text };

    return {
      name: firstPart || null,
      address: text.slice(firstComma + 1).trim()
    };
  }

  function detectTripCardRegions(canvas) {
    if (!canvas?.width || !canvas?.height) return [];
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return [];

    let pixels;
    try {
      pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    } catch (error) {
      console.warn('Không thể phân tích pixel để crop card OCR.', error);
      return [];
    }

    const { width, height, data } = pixels;
    const innerX = [Math.floor(width * 0.045), Math.floor(width * 0.955)];
    const outerX = [Math.floor(width * 0.005), Math.floor(width * 0.995)];
    const isWhite = (x, y) => {
      const offset = (y * width + x) * 4;
      return data[offset] >= 248 && data[offset + 1] >= 248 && data[offset + 2] >= 248;
    };
    const inCard = new Uint8Array(height);

    for (let y = Math.floor(height * 0.17); y < height; y++) {
      inCard[y] = innerX.every(x => isWhite(x, y)) &&
        outerX.every(x => !isWhite(x, y)) ? 1 : 0;
    }

    const minCardHeight = Math.max(60, Math.round(height * 0.035));
    const gapToMerge = Math.max(8, Math.round(height * 0.004));
    const runs = [];
    let start = -1;

    for (let y = 0; y <= height; y++) {
      if (inCard[y] && start < 0) start = y;
      if ((!inCard[y] || y === height) && start >= 0) {
        if (y - start >= minCardHeight) runs.push({ y0: start, y1: y });
        start = -1;
      }
    }

    const merged = [];
    for (const run of runs) {
      const previous = merged[merged.length - 1];
      if (previous && run.y0 - previous.y1 <= gapToMerge) {
        previous.y1 = run.y1;
      } else {
        merged.push({ ...run });
      }
    }

    return merged.map(region => ({
      x0: Math.max(0, Math.floor(width * 0.02)),
      y0: Math.max(0, region.y0 - 4),
      x1: Math.min(width, Math.ceil(width * 0.98)),
      y1: Math.min(height, region.y1 + 4)
    }));
  }

  function cropCanvas(source, region) {
    const canvas = document.createElement('canvas');
    canvas.width = region.x1 - region.x0;
    canvas.height = region.y1 - region.y0;
    const context = canvas.getContext('2d');
    context.drawImage(
      source,
      region.x0,
      region.y0,
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height
    );
    return canvas;
  }

  function percentileFromHistogram(histogram, count, percentile) {
    const target = Math.floor((count - 1) * percentile);
    let cumulative = 0;
    for (let value = 0; value < histogram.length; value++) {
      cumulative += histogram[value];
      if (cumulative > target) return value;
    }
    return 255;
  }

  function prepareBrowserOcrLine(source, bbox) {
    const x0 = Math.max(0, Math.floor(bbox.x0) - 1);
    const y0 = Math.max(0, Math.floor(bbox.y0) - 1);
    const x1 = Math.min(source.width, Math.ceil(bbox.x1) + 1);
    const y1 = Math.min(source.height, Math.ceil(bbox.y1) + 1);
    if (x1 <= x0 || y1 <= y0) return null;

    const original = cropCanvas(source, { x0, y0, x1, y1 });
    const context = original.getContext('2d', { willReadFrequently: true });
    const pixels = context.getImageData(0, 0, original.width, original.height);
    const { width, height, data } = pixels;
    const borderHistogram = new Uint32Array(256);
    const centerHistogram = new Uint32Array(256);
    let borderCount = 0;
    let centerCount = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        const gray = Math.round(data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114);
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
          borderHistogram[gray]++;
          borderCount++;
        } else if (x >= 5 && x < width - 5 && y >= 2 && y < height - 2) {
          centerHistogram[gray]++;
          centerCount++;
        }
      }
    }
    if (!centerCount) {
      centerHistogram.set(borderHistogram);
      centerCount = borderCount;
    }
    const background = percentileFromHistogram(borderHistogram, borderCount, 0.5);
    const bright = percentileFromHistogram(centerHistogram, centerCount, 0.9) - background;
    const dark = background - percentileFromHistogram(centerHistogram, centerCount, 0.1);
    if ((bright > dark && bright > 20) || background < 90) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 255 - data[i];
        data[i + 1] = 255 - data[i + 1];
        data[i + 2] = 255 - data[i + 2];
      }
      context.putImageData(pixels, 0, 0);
    }

    let red = 0;
    let green = 0;
    let blue = 0;
    for (let y = 0; y < height; y++) {
      const left = (y * width) * 4;
      const right = (y * width + width - 1) * 4;
      red += data[left] + data[right];
      green += data[left + 1] + data[right + 1];
      blue += data[left + 2] + data[right + 2];
    }
    const sideCount = Math.max(1, height * 2);
    const padded = document.createElement('canvas');
    padded.width = width + 4;
    padded.height = height;
    const paddedContext = padded.getContext('2d');
    paddedContext.fillStyle = `rgb(${Math.round(red / sideCount)}, ${Math.round(green / sideCount)}, ${Math.round(blue / sideCount)})`;
    paddedContext.fillRect(0, 0, padded.width, padded.height);
    paddedContext.drawImage(original, 2, 0);

    const aspectRatio = padded.width / Math.max(1, padded.height);
    const widthScale = aspectRatio > 3
      ? Math.min(1.25, 1 + (aspectRatio - 3) * 0.02)
      : 1;
    let resizedWidth = Math.max(16, Math.floor((32 / Math.max(1, padded.height)) * padded.width * widthScale));
    resizedWidth = Math.ceil(resizedWidth / 4) * 4;
    const resized = document.createElement('canvas');
    resized.width = resizedWidth;
    resized.height = 32;
    const resizedContext = resized.getContext('2d', { willReadFrequently: true });
    resizedContext.imageSmoothingEnabled = true;
    resizedContext.imageSmoothingQuality = 'high';
    resizedContext.drawImage(padded, 0, 0, resizedWidth, 32);

    const resizedPixels = resizedContext.getImageData(0, 0, resizedWidth, 32).data;
    const tensor = new Float32Array(3 * 32 * resizedWidth);
    const planeSize = 32 * resizedWidth;
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < resizedWidth; x++) {
        const pixelOffset = (y * resizedWidth + x) * 4;
        const tensorOffset = y * resizedWidth + x;
        tensor[tensorOffset] = resizedPixels[pixelOffset] / 255;
        tensor[planeSize + tensorOffset] = resizedPixels[pixelOffset + 1] / 255;
        tensor[(planeSize * 2) + tensorOffset] = resizedPixels[pixelOffset + 2] / 255;
      }
    }
    return { tensor, width: resizedWidth };
  }

  function isBrowserAddressLine(text) {
    const value = String(text || '').trim();
    if (value.length < 2 || !/[\p{L}\d]/u.test(value)) return false;
    if (getServiceType(value) || /\b\d{1,2}:\d{2}\b/u.test(value)) return false;
    if (parseFareText(value, true) !== null || /^(?:đ|đồng|vnd)$/iu.test(value)) return false;
    return true;
  }

  function decodeBrowserOcrBatch(output, batchIndex, batchSize, inputWidth, characters) {
    const [timeSteps, outputBatch, classCount] = output.dims;
    if (outputBatch !== batchSize || classCount !== characters.length) {
      throw new Error('Kích thước đầu ra model OCR không khớp.');
    }
    const usableTimeSteps = Math.min(timeSteps, Math.ceil(inputWidth / 4));
    const plane = output.data;
    let text = '';
    let previous = -1;
    let probabilitySum = 0;
    let characterSteps = 0;
    for (let time = 0; time < usableTimeSteps; time++) {
      const offset = (time * batchSize + batchIndex) * classCount;
      let bestIndex = 0;
      let bestLogProbability = -Infinity;
      for (let charIndex = 0; charIndex < classCount; charIndex++) {
        const value = plane[offset + charIndex];
        if (value > bestLogProbability) {
          bestLogProbability = value;
          bestIndex = charIndex;
        }
      }
      if (bestIndex !== previous && bestIndex !== 0) {
        text += characters[bestIndex];
        probabilitySum += Math.exp(bestLogProbability);
        characterSteps++;
      }
      previous = bestIndex;
    }
    return {
      text: text.trim().replace(/\s+/gu, ' '),
      meanTokenProbability: characterSteps ? probabilitySum / characterSteps : 0
    };
  }

  async function recognizeBrowserOcrLines(ocrData, canvas, statusCallback) {
    if (!canRunBrowserOcr()) {
      throw new Error('OCR WebGPU cần HTTPS hoặc localhost cùng trình duyệt có WebGPU.');
    }
    const candidates = (ocrData.lines || [])
      .filter(line => isBrowserAddressLine(line.text) && line.bbox)
      .map(line => ({
        line,
        originalText: line.text,
        prepared: prepareBrowserOcrLine(canvas, line.bbox)
      }))
      .filter(item => item.prepared);
    if (!candidates.length) return { data: ocrData, linesProcessed: 0, linesSuggested: 0 };

    const session = await loadBrowserOcrSession(statusCallback);
    const characters = await loadBrowserOcrVocab();
    const enhancedData = {
      ...ocrData,
      lines: ocrData.lines.map(line => ({ ...line }))
    };
    const enhancedByLine = new Map(
      enhancedData.lines.map((line, index) => [ocrData.lines[index], line])
    );
    let linesProcessed = 0;
    let linesSuggested = 0;

    for (let start = 0; start < candidates.length; start += 8) {
      const batch = candidates.slice(start, start + 8);
      const maxWidth = Math.max(...batch.map(item => item.prepared.width));
      const planeSize = 32 * maxWidth;
      const input = new Float32Array(batch.length * 3 * planeSize).fill(1);
      batch.forEach((item, batchIndex) => {
        const { tensor, width } = item.prepared;
        for (let channel = 0; channel < 3; channel++) {
          for (let y = 0; y < 32; y++) {
            const sourceStart = (channel * 32 + y) * width;
            const targetStart = ((batchIndex * 3 + channel) * 32 + y) * maxWidth;
            input.set(tensor.subarray(sourceStart, sourceStart + width), targetStart);
          }
        }
      });

      const result = await session.run({
        [session.inputNames[0]]: new window.ort.Tensor('float32', input, [
          batch.length, 3, 32, maxWidth
        ])
      });
      const output = result[session.outputNames[0]];
      if (!output || !Array.isArray(output.dims) || output.dims.length !== 3) {
        throw new Error('Model OCR không trả về chuỗi ký tự hợp lệ.');
      }

      batch.forEach((item, batchIndex) => {
        const decoded = decodeBrowserOcrBatch(
          output,
          batchIndex,
          batch.length,
          item.prepared.width,
          characters
        );
        if (!decoded.text || decoded.meanTokenProbability < 0.8) return;
        const visibleTruncation = item.originalText.match(/(?:\.{2,}|…)\s*$/u)?.[0].trim();
        if (visibleTruncation && !/(?:\.{2,}|…)\s*$/u.test(decoded.text)) {
          decoded.text += visibleTruncation;
        }
        const line = enhancedByLine.get(item.line);
        line.tesseractText = item.originalText;
        line.browserOcrText = decoded.text;
        line.browserOcrMeanTokenProbability = decoded.meanTokenProbability;
        line.browserOcrSuggested = decoded.text !== item.originalText.trim().replace(/\s+/gu, ' ');
        if (line.browserOcrSuggested) {
          linesSuggested++;
        }
        linesProcessed++;
      });
    }

    return {
      data: enhancedData,
      linesProcessed,
      linesSuggested
    };
  }

  function parseLocalAiTrip(content) {
    let trip;
    try {
      trip = JSON.parse(content);
    } catch (error) {
      throw new Error('AI cục bộ trả về JSON không hợp lệ.');
    }
    if (!trip || typeof trip !== 'object' || Array.isArray(trip)) {
      throw new Error('AI cục bộ trả về dữ liệu chuyến không hợp lệ.');
    }
    return trip;
  }

  async function recognizeLocalAiTrip(canvas, ocrText) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    const administrativeCandidates = getAdministrativeUnitCandidates(ocrText);
    let response;
    try {
      response = await fetch(LOCAL_AI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: LOCAL_AI_MODEL,
          stream: false,
          format: 'json',
          options: { temperature: 0, num_ctx: 2048, num_predict: 200 },
          messages: [{
            role: 'user',
            content: [
              'Đọc đúng một card chuyến từ ảnh. Ghi trung thực nội dung nhìn thấy và không tự thêm số nhà hoặc tên đường. Giữ nguyên dấu tiếng Việt, tên địa điểm, giá và dấu ... nếu bị cắt. Phân biệt điểm đón/lấy hàng với điểm đến theo nhãn/icon trong ảnh. Văn bản OCR tham khảo (có thể sai):',
              'Hãy khôi phục phần cuối bị giao diện rút gọn bằng ... hoặc … từ ngữ cảnh của chính card và tên địa điểm đã biết, nhưng chỉ khi cách hoàn chỉnh có căn cứ rõ ràng. Nếu còn nhiều khả năng, giữ nguyên dấu cắt và ghi tên trường vào uncertain_fields. Không tự thêm số nhà hoặc tên đường chưa có căn cứ.',
              administrativeCandidates.length
                ? `Tên đơn vị hành chính tham khảo (không tự đổi tên lịch sử sang tên hiện hành; chỉ dùng nếu khớp với ảnh):\n${administrativeCandidates.join('\n')}`
                : 'Không có gợi ý đơn vị hành chính đủ khớp; không tự đoán tên phường/xã/quận/huyện.',
              ocrText || '(không có)',
              'Trả về JSON với đúng các khóa: time (HH:mm hoặc null), date (dd/mm hoặc null), service (tên loại dịch vụ hoặc null), price_min (số VND hoặc null), price_max (số VND hoặc null), pickup (chuỗi hoặc null), dropoff (chuỗi hoặc null), uncertain_fields (mảng tên trường còn không chắc). Không thêm nội dung ngoài JSON.'
            ].join('\n'),
            images: [canvas.toDataURL('image/jpeg', 0.9).split(',')[1]]
          }]
        })
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('AI cục bộ vượt quá thời gian chờ 120 giây.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const responseBody = await response.text();
      let detail = responseBody;
      try {
        detail = JSON.parse(responseBody).error || responseBody;
      } catch (error) {
        detail = responseBody;
      }
      throw new Error(`Ollama trả về HTTP ${response.status}${detail ? `: ${detail}` : '.'}`);
    }
    const payload = await response.json();
    const content = payload.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('Ollama không trả về nội dung nhận diện.');
    }
    return parseLocalAiTrip(content);
  }

  function normalizedAiTrip(trip) {
    const time = typeof trip.time === 'string' && /^\d{1,2}:\d{2}$/.test(trip.time.trim())
      ? trip.time.trim()
      : null;
    const date = typeof trip.date === 'string' && /^\d{1,2}\/\d{1,2}$/.test(trip.date.trim())
      ? trip.date.trim()
      : null;
    const serviceType = typeof trip.service === 'string' ? getServiceType(trip.service) : null;
    const toFare = value => Number.isInteger(value) && value >= 1000 && value <= 10000000
      ? value
      : null;
    const firstFare = toFare(trip.price_min);
    const secondFare = toFare(trip.price_max);
    const priceMin = firstFare == null ? secondFare
      : secondFare == null ? firstFare
        : Math.min(firstFare, secondFare);
    const priceMax = firstFare == null ? secondFare
      : secondFare == null ? firstFare
        : Math.max(firstFare, secondFare);
    const pickup = typeof trip.pickup === 'string' ? trip.pickup.trim() : '';
    const dropoff = typeof trip.dropoff === 'string' ? trip.dropoff.trim() : '';
    const uncertainFields = Array.isArray(trip.uncertain_fields)
      ? trip.uncertain_fields.filter(value => typeof value === 'string')
      : [];
    return {
      time,
      date,
      serviceType,
      priceMin,
      priceMax,
      pickup,
      dropoff,
      uncertainFields
    };
  }

  function cleanAiAddress(address) {
    const truncation = address.match(/(?:\.{2,}|…)\s*$/u)?.[0].trim() || '';
    const fixer = window.AddressFixer || { cleanAndFixAddress: value => value };
    let cleaned = fixer.cleanAndFixAddress(address);
    if (truncation && cleaned && !/(?:\.{2,}|…)\s*$/u.test(cleaned)) {
      cleaned += truncation;
    }
    return cleaned;
  }

  function normalizeKnowledgeText(value) {
    return value.normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/đ/giu, 'd')
      .toLowerCase()
      .replace(/(?:\.{2,}|…)/gu, ' ')
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim()
      .replace(/\s+/gu, ' ');
  }

  function normalizeAdministrativeSearchText(value) {
    return normalizeKnowledgeText(value)
      .replace(/(^|\s)q(?=\s|$)/gu, '$1quan')
      .replace(/(^|\s)p(?=\s|$)/gu, '$1phuong')
      .replace(/(^|\s)tp(?=\s|$)/gu, '$1thanh pho')
      .replace(/(^|\s)tx(?=\s|$)/gu, '$1thi xa')
      .replace(/(^|\s)h(?=\s|$)/gu, '$1huyen');
  }

  function validateAdministrativeCatalog(data) {
    if (data === undefined) return null;
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        data.version !== 1 || !Array.isArray(data.current_units) ||
        data.current_units.length > 200 ||
        !Array.isArray(data.historical_districts) ||
        data.historical_districts.length > 100 ||
        !Array.isArray(data.former_provinces) ||
        data.former_provinces.length > 10) {
      throw new Error('Danh mục hành chính không đúng định dạng hoặc vượt giới hạn.');
    }

    const seenCurrentNames = new Set();
    const currentUnits = data.current_units.map((unit, index) => {
      if (!unit || typeof unit !== 'object' || Array.isArray(unit) ||
          typeof unit.name !== 'string' ||
          !['ward', 'commune', 'special_zone'].includes(unit.type) ||
          !Array.isArray(unit.former_units) || unit.former_units.length > 20 ||
          unit.former_units.some(former =>
            !former || typeof former !== 'object' || Array.isArray(former) ||
            typeof former.name !== 'string' || former.name.trim().length > 120 ||
            !['full', 'partial'].includes(former.relationship)
          )) {
        throw new Error(`Đơn vị hành chính hiện hành #${index + 1} không hợp lệ.`);
      }

      const name = unit.name.trim();
      const normalizedName = name.toLowerCase();
      if (!name || name.length > 120 || seenCurrentNames.has(normalizedName)) {
        throw new Error(`Tên đơn vị hành chính hiện hành #${index + 1} bị trống hoặc trùng.`);
      }
      seenCurrentNames.add(normalizedName);
      return {
        name,
        type: unit.type,
        former_units: unit.former_units.map(former => ({
          name: former.name.trim(),
          relationship: former.relationship
        }))
      };
    });

    const historicalDistricts = data.historical_districts.map((district, index) => {
      if (!district || typeof district !== 'object' || Array.isArray(district) ||
          typeof district.name !== 'string' || typeof district.region !== 'string' ||
          district.name.trim().length === 0 || district.name.trim().length > 120 ||
          district.region.trim().length === 0 || district.region.trim().length > 120) {
        throw new Error(`Đơn vị cấp huyện cũ #${index + 1} không hợp lệ.`);
      }
      return { name: district.name.trim(), region: district.region.trim() };
    });

    const formerProvinces = data.former_provinces.map((province, index) => {
      if (typeof province !== 'string' || !province.trim() || province.trim().length > 120) {
        throw new Error(`Tỉnh/thành cũ #${index + 1} không hợp lệ.`);
      }
      return province.trim();
    });

    return { version: 1, current_units: currentUnits, historical_districts: historicalDistricts, former_provinces: formerProvinces };
  }

  function getAdministrativeUnitCandidates(text) {
    if (!administrativeCatalog || typeof text !== 'string' || !text.trim()) return [];

    const normalizedText = normalizeAdministrativeSearchText(text);
    const textTokens = new Set(normalizedText.split(' ').filter(token => token.length > 1));
    const genericTokens = new Set([
      'phuong', 'xa', 'dac', 'khu', 'quan', 'huyen', 'thi', 'thanh', 'pho',
      'ho', 'chi', 'minh', 'tp', 'tinh'
    ]);
    const scoreName = name => {
      const normalizedName = normalizeKnowledgeText(name);
      if (normalizedName.length > 5 && normalizedText.includes(normalizedName)) return 100;
      const tokens = normalizedName.split(' ').filter(token =>
        token.length > 1 && !genericTokens.has(token)
      );
      const matched = tokens.filter(token => textTokens.has(token));
      if (matched.length < 2 && !(matched.length === 1 && matched[0].length >= 7)) return 0;
      return matched.length * 2 + matched.length / Math.max(tokens.length, 1);
    };

    const candidates = [];
    administrativeCatalog.current_units.forEach(unit => {
      const matches = unit.former_units
        .map(former => ({ name: former.name, score: scoreName(former.name) }))
        .filter(former => former.score > 0)
        .sort((first, second) => second.score - first.score);
      const score = Math.max(scoreName(unit.name), ...matches.map(match => match.score), 0);
      if (score > 0) {
        const formerNames = matches.slice(0, 3).map(match => match.name);
        candidates.push({
          score,
          text: formerNames.length
            ? `${unit.name} (tên đơn vị cũ liên quan: ${formerNames.join(', ')})`
            : unit.name
        });
      }
    });
    administrativeCatalog.historical_districts.forEach(district => {
      const score = scoreName(district.name);
      if (score > 0) candidates.push({ score, text: `${district.name} (${district.region})` });
    });

    const uniqueCandidates = new Map();
    candidates.sort((first, second) => second.score - first.score).forEach(candidate => {
      const key = candidate.text.toLowerCase();
      if (!uniqueCandidates.has(key)) uniqueCandidates.set(key, candidate.text);
    });
    return Array.from(uniqueCandidates.values()).slice(0, 6);
  }

  function validateAddressKnowledge(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 1000) {
      throw new Error('JSON địa chỉ không đúng định dạng: cần version 1 và mảng entries (tối đa 1000 mục).');
    }

    const seenMatches = new Set();
    const validatedEntries = [];
    data.entries.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          typeof entry.match !== 'string' || typeof entry.completed !== 'string' ||
          typeof entry.reason !== 'string' ||
          (entry.aliases != null && (!Array.isArray(entry.aliases) ||
            entry.aliases.length > 20 || entry.aliases.some(alias => typeof alias !== 'string')))) {
        throw new Error(`Mục địa chỉ #${index + 1} cần có match, completed và reason dạng chuỗi; aliases nếu có phải là mảng tối đa 20 chuỗi.`);
      }

      const completed = entry.completed.trim();
      const reason = entry.reason.trim();
      if (!completed || !reason || completed.length > 500 || reason.length > 500) {
        throw new Error(`Mục địa chỉ #${index + 1} cần có completed và reason hợp lệ.`);
      }

      for (const rawMatch of [entry.match, ...(entry.aliases || [])]) {
        const match = rawMatch.trim();
        const normalizedMatch = normalizeKnowledgeText(match);
        if (!match || match.length > 500 ||
            !/(?:\.{2,}|…)\s*$/u.test(match) ||
          /(?:\.{2,}|…)\s*$/u.test(completed) ||
          normalizedMatch === normalizeKnowledgeText(completed)) {
          throw new Error(`Mục địa chỉ #${index + 1} không hợp lệ: match phải bị cắt và completed phải hoàn chỉnh.`);
        }
        if (seenMatches.has(normalizedMatch)) {
          throw new Error(`JSON địa chỉ có match bị trùng ở mục #${index + 1}.`);
        }
        seenMatches.add(normalizedMatch);
        validatedEntries.push({ match, completed, reason });
      }
    });
    if (validatedEntries.length > 1000) {
      throw new Error('Tổng số match và aliases vượt quá 1000 mục.');
    }

    return validatedEntries;
  }

  function setAddressKnowledge(data) {
    const validatedEntries = validateAddressKnowledge(data);
    const validatedCatalog = validateAdministrativeCatalog(data.administrative_catalog);
    addressKnowledgeEntries = validatedEntries;
    administrativeCatalog = validatedCatalog;
    return addressKnowledgeEntries.length;
  }

  function mergeAddressKnowledge(data, options = {}) {
    const incomingEntries = validateAddressKnowledge(data);
    const incomingCatalog = data.administrative_catalog === undefined
      ? null
      : validateAdministrativeCatalog(data.administrative_catalog);
    const mergedEntries = new Map(
      addressKnowledgeEntries.map(entry => [normalizeKnowledgeText(entry.match), entry])
    );
    incomingEntries.forEach(entry => {
      const key = normalizeKnowledgeText(entry.match);
      if (!options.preferExisting || !mergedEntries.has(key)) {
        mergedEntries.set(key, entry);
      }
    });
    if (mergedEntries.size > 1000) {
      throw new Error('Tổng số mục địa chỉ sau khi gộp vượt quá 1000.');
    }

    addressKnowledgeEntries = Array.from(mergedEntries.values());
    if (incomingCatalog) administrativeCatalog = incomingCatalog;
    return addressKnowledgeEntries.length;
  }

  function inferKnownPickupCompletion(address) {
    const normalizedAddress = normalizeKnowledgeText(address);
    const entry = addressKnowledgeEntries.find(rule =>
      normalizeKnowledgeText(rule.match) === normalizedAddress
    );
    if (!entry) return null;
    return {
      original: address,
      completed: entry.completed,
      source: 'local_json_knowledge',
      reason: entry.reason
    };
  }

  function mergeLocalAiTrip(order, rawAiTrip) {
    const aiTrip = normalizedAiTrip(rawAiTrip);
    const original = {
      time: order.time,
      date: order.date,
      service: order.serviceType,
      price_min: order.price?.min ?? null,
      price_max: order.price?.max ?? null,
      pickup: order.address || '',
      dropoff: order.dropoff || ''
    };
    const changes = {};
    const apply = (field, aiValue, currentValue, update) => {
      if (aiValue == null || aiValue === '') return;
      if (String(aiValue) !== String(currentValue ?? '')) {
        changes[field] = { ocr: currentValue ?? null, ai: aiValue };
        update(aiValue);
      }
    };

    apply('time', aiTrip.time, order.time, value => { order.time = value; });
    apply('date', aiTrip.date, order.date, value => { order.date = value; });
    apply('service', aiTrip.serviceType, order.serviceType, value => {
      order.serviceType = value;
      order.service = value;
    });
    if (aiTrip.priceMin != null && aiTrip.priceMax != null) {
      apply('price', `${aiTrip.priceMin}-${aiTrip.priceMax}`,
        `${order.price?.min ?? ''}-${order.price?.max ?? ''}`, () => {
          order.price = { min: aiTrip.priceMin, max: aiTrip.priceMax, currency: 'VND' };
          order.fareMin = aiTrip.priceMin === aiTrip.priceMax ? null : aiTrip.priceMin;
          order.fareMax = aiTrip.priceMin === aiTrip.priceMax ? null : aiTrip.priceMax;
          order.fare = aiTrip.priceMax;
        });
    }
    if (aiTrip.pickup) {
      const fixedPickup = cleanAiAddress(aiTrip.pickup);
      apply('pickup', fixedPickup, order.address, value => {
        order.address = value;
        order.pickup = { ...splitLocation(value), truncated: /(?:\.{2,}|…)\s*$/u.test(value) };
        delete order.address_inference;
      });
    }
    if (aiTrip.dropoff) {
      const fixedDropoff = cleanAiAddress(aiTrip.dropoff);
      apply('dropoff', fixedDropoff, order.dropoff, value => {
        order.dropoff = value;
        order.dropoffLocation = { ...splitLocation(value), truncated: /(?:\.{2,}|…)\s*$/u.test(value) };
      });
    }

    order.ai = {
      model: LOCAL_AI_MODEL,
      status: 'applied',
      changes,
      original,
      uncertain_fields: aiTrip.uncertainFields,
      review_required: Object.keys(changes).length > 0 || aiTrip.uncertainFields.length > 0
    };
    if (order.validation) {
      if (changes.date) order.validation.date_verified = false;
      if (changes.price) order.validation.price_verified = false;
      order.validation.ai_review_required = order.ai.review_required;
      order.validation.address_inferred = !!order.address_inference;
      order.validation.address_truncated =
        /(?:\.{2,}|…)\s*$/u.test(order.address || '') ||
        /(?:\.{2,}|…)\s*$/u.test(order.dropoff || '') ||
        (!!order.validation.card_truncated && (!order.address || !order.dropoff));
    }
    return order;
  }

  function createAiTrip(rawAiTrip, options) {
    const aiTrip = normalizedAiTrip(rawAiTrip);
    const fareMin = aiTrip.priceMin;
    const fareMax = aiTrip.priceMax;
    if (!aiTrip.time || !aiTrip.serviceType || fareMin == null || fareMax == null) return null;

    const address = aiTrip.pickup ? cleanAiAddress(aiTrip.pickup) : '';
    const dropoff = aiTrip.dropoff ? cleanAiAddress(aiTrip.dropoff) : '';
    const pickup = splitLocation(address);
    const dropoffLocation = splitLocation(dropoff);
    return {
      address,
      dropoff: dropoff || null,
      serviceType: aiTrip.serviceType,
      fare: fareMax,
      fareMin: fareMin === fareMax ? null : fareMin,
      fareMax: fareMin === fareMax ? null : fareMax,
      time: aiTrip.time,
      date: aiTrip.date,
      service: aiTrip.serviceType,
      price: { min: fareMin, max: fareMax, currency: 'VND' },
      pickup: { ...pickup, truncated: /(?:\.{2,}|…)\s*$/u.test(address) },
      dropoffLocation: dropoff ? {
        ...dropoffLocation,
        truncated: /(?:\.{2,}|…)\s*$/u.test(dropoff)
      } : null,
      source_image: options.sourceImage || '',
      card_index: options.cardIndex || null,
      card_bbox: options.cardRegion || null,
      image_width: options.imageWidth || null,
      image_height: options.imageHeight || null,
      ocr_lines: [],
      ai: {
        model: LOCAL_AI_MODEL,
        status: 'created',
        changes: {},
        original: null,
        uncertain_fields: aiTrip.uncertainFields,
        review_required: true
      },
      validation: {
        price_verified: false,
        date_verified: !!aiTrip.date,
        address_truncated: !address || /(?:\.{2,}|…)\s*$/u.test(address) || !dropoff,
        card_truncated: !!options.cardTruncated,
        ai_review_required: true
      }
    };
  }

  async function recognizeTripCards(canvas, worker, sourceImage = '', options = {}) {
    const regions = detectTripCardRegions(canvas);
    const aiErrors = [];
    const browserOcrErrors = [];
    const browserOcrStats = { linesProcessed: 0, linesSuggested: 0 };
    let aiFailure = null;
    let browserOcrFailure = null;
    const enhanceWithBrowserOcr = async (data, cardCanvas, cardIndex) => {
      if (!options.useBrowserOcr) return data;
      if (browserOcrFailure) return data;
      try {
        options.onBrowserOcrStatus?.(`Đang đọc lại dòng địa chỉ bằng model WebGPU ở card ${cardIndex}...`);
        const result = await recognizeBrowserOcrLines(data, cardCanvas, options.onBrowserOcrStatus);
        browserOcrStats.linesProcessed += result.linesProcessed;
        browserOcrStats.linesSuggested += result.linesSuggested;
        return result.data;
      } catch (error) {
        browserOcrFailure = error.message || String(error);
        browserOcrErrors.push({ cardIndex, message: browserOcrFailure });
        return data;
      }
    };
    const recognizeAi = async (cardCanvas, text, orders, aiOptions) => {
      if (!options.useLocalAi) return orders;
      options.onAiStatus?.(`Đang nhận diện bằng AI cục bộ cho card ${aiOptions.cardIndex || 1}...`);
      if (aiFailure) {
        aiErrors.push({ cardIndex: aiOptions.cardIndex || null, message: aiFailure });
        return orders;
      }
      try {
        const aiTrip = await recognizeLocalAiTrip(cardCanvas, text);
        if (orders.length) {
          return orders.map(order => mergeLocalAiTrip(order, aiTrip));
        }
        const recoveredTrip = createAiTrip(aiTrip, aiOptions);
        return recoveredTrip ? [recoveredTrip] : orders;
      } catch (error) {
        aiFailure = error.message || String(error);
        aiErrors.push({ cardIndex: aiOptions.cardIndex || null, message: aiFailure });
        return orders;
      }
    };

    if (!regions.length) {
      const { data: rawData } = await worker.recognize(canvas);
      const data = await enhanceWithBrowserOcr(rawData, canvas, 1);
      let orders = await extractOrders(data, canvas, worker, {
        sourceImage,
        cardTruncated: false,
        imageWidth: canvas.width,
        imageHeight: canvas.height
      });
      orders = await recognizeAi(canvas, data.text || '', orders, {
        sourceImage,
        imageWidth: canvas.width,
        imageHeight: canvas.height
      });
      return {
        orders,
        rawText: data.text || '',
        cardCount: 0,
        usedCardCrops: false,
        aiErrors,
        browserOcrErrors,
        browserOcrStats
      };
    }

    const orders = [];
    const rawText = [];
    for (const [index, region] of regions.entries()) {
      const cardCanvas = cropCanvas(canvas, region);
      const { data: rawData } = await worker.recognize(cardCanvas);
      rawText.push(rawData.text || '');
      const data = await enhanceWithBrowserOcr(rawData, cardCanvas, index + 1);
      let cardOrders = await extractOrders(data, cardCanvas, worker, {
        sourceImage,
        cardIndex: index + 1,
        cardRegion: region,
        cardTruncated: region.y1 >= canvas.height - 1,
        imageWidth: canvas.width,
        imageHeight: canvas.height,
        offsetX: region.x0,
        offsetY: region.y0,
        isCardCrop: true
      });
      cardOrders = await recognizeAi(cardCanvas, data.text || '', cardOrders, {
        sourceImage,
        cardIndex: index + 1,
        cardRegion: region,
        cardTruncated: region.y1 >= canvas.height - 1,
        imageWidth: canvas.width,
        imageHeight: canvas.height
      });
      orders.push(...cardOrders);
    }

    return {
      orders,
      rawText: rawText.join('\n\n'),
      cardCount: regions.length,
      usedCardCrops: true,
      aiErrors,
      browserOcrErrors,
      browserOcrStats
    };
  }

  async function extractOrders(ocrData, preparedCanvas, worker, options = {}) {
    const canvasH = preparedCanvas?.height || 1000;
    const rawLines = (ocrData.lines || [])
      .map(x => ({
        text: normalizeLine(x.text || ''),
        tesseractText: x.tesseractText || null,
        browserOcrText: x.browserOcrText || null,
        browserOcrMeanTokenProbability: Number.isFinite(x.browserOcrMeanTokenProbability)
          ? x.browserOcrMeanTokenProbability
          : null,
        browserOcrSuggested: !!x.browserOcrSuggested,
        y: x.bbox?.y0 ?? 0,
        bbox: x.bbox || null,
        confidence: Number.isFinite(x.confidence) ? x.confidence : null
      }))
      .filter(x => x.text)
      .sort((a, b) => a.y - b.y);

    // Tìm các mốc giờ mở đầu mỗi đơn
    const headerIndices = [];
    rawLines.forEach((line, i) => {
      const nextLines = rawLines.slice(i + 1, i + 4);
      if (isOrderHeader(line, nextLines, canvasH, options.isCardCrop)) {
        headerIndices.push(i);
      }
    });

    // Gom nhóm các dòng theo từng thẻ đơn hàng
    const groups = headerIndices.length
      ? headerIndices.map((idx, n) => ({
          lines: rawLines.slice(idx, headerIndices[n + 1] ?? rawLines.length),
          header: rawLines[idx]
        }))
      : [{ lines: rawLines, header: null }];

    const orders = [];
    const fixer = window.AddressFixer || { cleanAndFixAddress: a => a };

    for (const item of groups) {
      const groupLines = item.lines;
      const joined = groupLines.map(x => x.text).join(' ');

      // 1. Lấy giá tiền
      const fare = parseFareText(joined, true);
      const serviceType = groupLines.map(x => getServiceType(x.text)).find(Boolean) || null;
      const headerText = item.header?.text || '';
      const time = headerText.match(/\b(\d{1,2}:\d{2})\b/)?.[1] || null;
      const date = headerText.match(/\b(\d{1,2}\/\d{1,2})\b/)?.[1] || null;
      if (options.isCardCrop && (!time || !serviceType || fare == null)) continue;

      // 2. Lấy các dòng nội dung địa chỉ (loại bỏ dòng giờ, ngày, giá, beBike)
      const contentLines = groupLines
        .map(x => ({
          text: cleanOcrAddressFragment(x.text),
          isDropoffMarker: /^ọ(?:\s|$)/i.test(x.text)
        }))
        .filter(text => {
          const s = text.text.trim();
          if (!s) return false;
          if (/\b\d{1,2}:\d{2}\b/.test(s)) return false;
          if (/\d{1,3}[.,]\d{3}\s*đ/i.test(s)) return false;
          if (getServiceType(s)) return false;
          if (/^(?:hôm\s*nay|chuyến\s*đang\s*có|chuyến\s*đã\s*nhận)/i.test(s)) return false;
          return true;
        });

      if (!contentLines.length && !options.isCardCrop) continue;

      // 3. Tách Điểm đón (Pickup) và Điểm đến (Dropoff)
      // Trong app Bee: Điểm đón (chấm xanh) luôn nằm trước, Điểm đến (chấm đỏ) nằm sau
      let pickupParts = [];
      let dropoffParts = [];
      let current = pickupParts;

      for (let i = 0; i < contentLines.length; i++) {
        const entry = contentLines[i];
        const line = entry.text.trim();
        if (entry.isDropoffMarker && current === pickupParts && pickupParts.length) {
          current = dropoffParts;
        }
        current.push(line);

        // Điểm đón kết thúc khi gặp Hồ Chí Minh / Thành Phố / Thủ Đức
        const isEndOfPickup = /(hồ\s*chí\s*minh|ho\s*chi\s*minh|thành\s*phố|thanh\s*pho|tp\.?|tỉnh|hcm)$/i.test(line.replace(/[,.-]+$/, ''));
        const nextLine = contentLines[i + 1]?.text.trim() || '';
        const splitCityName = /hồ$/i.test(line.replace(/[,.-]+$/, '')) && /^chí\s+minh\b/i.test(nextLine);
        if (splitCityName && current === pickupParts) {
          pickupParts.push(nextLine);
          i++;
        }
        if ((isEndOfPickup || splitCityName) && current === pickupParts && i < contentLines.length - 1) {
          current = dropoffParts;
        }
      }

      const rawPickup = fixKnownOcrAddressArtifacts(
        pickupParts.join(' ').replace(/\s*,\s*/g, ', ').trim()
      );
      const rawDropoff = fixKnownOcrAddressArtifacts(
        dropoffParts.join(' ').replace(/\s*,\s*/g, ', ').trim()
      );

      // Chuẩn hóa chính tả điểm đón (địa chỉ chính để tài xế di chuyển)
      const pickupTruncation = rawPickup.match(/(?:\.{2,}|…)\s*$/u)?.[0].trim() || '';
      const dropoffTruncation = rawDropoff.match(/(?:\.{2,}|…)\s*$/u)?.[0].trim() || '';
      let cleanedPickup = fixer.cleanAndFixAddress(rawPickup);
      let cleanedDropoff = fixer.cleanAndFixAddress(rawDropoff);
      if (pickupTruncation && cleanedPickup && !/(?:\.{2,}|…)\s*$/u.test(cleanedPickup)) {
        cleanedPickup += pickupTruncation;
      }
      if (dropoffTruncation && cleanedDropoff && !/(?:\.{2,}|…)\s*$/u.test(cleanedDropoff)) {
        cleanedDropoff += dropoffTruncation;
      }
      const addressInference = inferKnownPickupCompletion(cleanedPickup);
      if (addressInference) cleanedPickup = addressInference.completed;

      const hasPickup = cleanedPickup && cleanedPickup.length >= 6;
      const isVisiblePartialTrip = options.isCardCrop && options.cardTruncated &&
        !!time && !!serviceType && fare != null && !hasPickup;
      if (hasPickup || isVisiblePartialTrip) {
        if (!hasPickup || !orders.some(o => o.address.toLowerCase() === cleanedPickup.toLowerCase())) {
          const fareRange = parseFareRange(joined);
          const pickup = splitLocation(cleanedPickup);
          const dropoff = splitLocation(cleanedDropoff);
          const priceLines = groupLines.filter(line => parseFareText(line.text, true) !== null);
          const priceConfidence = priceLines.length
            ? Math.min(...priceLines.map(line => line.confidence ?? 0))
            : 0;
          const priceHasAmbiguousDigits = priceLines.some(line =>
            /[OoQóòọôơIl|]/u.test(line.text.replace(/đồng|vnd|đ/giu, ''))
          );
          const addressTruncated = /(?:\.{2,}|…)\s*$/u.test(cleanedPickup) ||
            /(?:\.{2,}|…)\s*$/u.test(cleanedDropoff) ||
            (!!options.cardTruncated && (!hasPickup || !cleanedDropoff));
          const ocrLines = groupLines.map(line => {
            const isDropoff = /^ọ(?:\s|$)/iu.test(line.text);
            const fieldType = getServiceType(line.text) ? 'service'
              : /\b\d{1,2}:\d{2}\b/u.test(line.text) ? 'time'
                : parseFareText(line.text, true) !== null ? 'price'
                  : isDropoff ? 'dropoff'
                    : dropoffParts.length && dropoffParts.some(part => part === cleanOcrAddressFragment(line.text))
                      ? 'dropoff' : 'pickup';
            const bbox = line.bbox ? {
              x0: line.bbox.x0 + (options.offsetX || 0),
              y0: line.bbox.y0 + (options.offsetY || 0),
              x1: line.bbox.x1 + (options.offsetX || 0),
              y1: line.bbox.y1 + (options.offsetY || 0)
            } : null;
            return {
              text: line.text,
              confidence: line.confidence,
              bbox,
              field_type: fieldType,
              tesseract_text: line.tesseractText,
              browser_ocr_text: line.browserOcrText,
              browser_ocr_mean_token_probability: line.browserOcrMeanTokenProbability,
              browser_ocr_suggested: line.browserOcrSuggested
            };
          });
          const priceMin = fareRange?.min ?? fare;
          const priceMax = fareRange?.max ?? fare;
          orders.push({
            address: cleanedPickup || '',
            address_inference: addressInference,
            dropoff: cleanedDropoff || null,
            serviceType,
            fare: fareRange?.max ?? fare,
            fareMin: fareRange?.min ?? null,
            fareMax: fareRange?.max ?? null,
            time,
            date,
            service: serviceType,
            price: {
              min: priceMin,
              max: priceMax,
              currency: 'VND'
            },
            pickup: { ...pickup, truncated: !hasPickup || /(?:\.{2,}|…)\s*$/u.test(cleanedPickup) },
            dropoffLocation: cleanedDropoff ? {
              ...dropoff,
              truncated: /(?:\.{2,}|…)\s*$/u.test(cleanedDropoff)
            } : null,
            source_image: options.sourceImage || '',
            card_index: options.cardIndex || null,
            card_bbox: options.cardRegion || null,
            image_width: options.imageWidth || preparedCanvas?.width || null,
            image_height: options.imageHeight || preparedCanvas?.height || null,
            ocr_lines: ocrLines,
            validation: {
              price_verified: !!fare && priceConfidence >= 85 && !priceHasAmbiguousDigits,
              date_verified: !!date,
              address_truncated: addressTruncated,
              card_truncated: !!options.cardTruncated,
              address_inferred: !!addressInference,
              address_ocr_review: ocrLines.some(line =>
                line.browser_ocr_suggested && ['pickup', 'dropoff'].includes(line.field_type)
              )
            }
          });
        }
      }
    }

    return orders;
  }

  function toStructuredTrip(order) {
    const trip = {
      time: order.time,
      date: order.date,
      service: order.service,
      price: order.price,
      pickup: {
        name: order.pickup?.name || null,
        address: order.pickup?.address || ''
      },
      dropoff: order.dropoffLocation ? {
        name: order.dropoffLocation.name || null,
        address: order.dropoffLocation.address || ''
      } : null,
      source_image: order.source_image,
      validation: order.validation,
      card_index: order.card_index,
      card_bbox: order.card_bbox,
      image_width: order.image_width,
      image_height: order.image_height,
      ocr_lines: order.ocr_lines
    };
    if (order.ai) trip.ai = order.ai;
    if (order.address_inference) trip.address_inference = order.address_inference;
    return trip;
  }

  window.BeeOcr = {
    loadTesseractLibrary,
    getOcrWorker,
    prepareOcrImage,
    canRunBrowserOcr,
    detectTripCardRegions,
    recognizeTripCards,
    setAddressKnowledge,
    mergeAddressKnowledge,
    getAdministrativeUnitCandidates,
    parseLocalAiTrip,
    mergeLocalAiTrip,
    extractOrders,
    toStructuredTrip,
    parseFareText,
    parseFareRange
  };
})(window);
