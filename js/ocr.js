/**
 * Module xử lý OCR (Tesseract.js) và nhận diện đơn hàng / địa chỉ / giá tiền
 */
(function(window) {
  'use strict';

  let cachedWorkerPromise = null;
  const LOCAL_AI_MODEL = 'qwen2.5vl:3b';
  const LOCAL_AI_URL = 'http://127.0.0.1:11434/api/chat';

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
        workerPath: './libs/worker.min.js',
        corePath: './libs/core',
        langPath: './libs/lang',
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
              'Đọc đúng một card chuyến từ ảnh. Chỉ ghi nội dung nhìn thấy; không tự tìm, suy đoán hay chuẩn hóa địa chỉ. Giữ nguyên dấu tiếng Việt, tên địa điểm, số nhà, giá, và dấu ... nếu bị cắt. Phân biệt điểm đón/lấy hàng với điểm đến theo nhãn/icon trong ảnh. Văn bản OCR tham khảo (có thể sai):',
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
    let aiFailure = null;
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
      const { data } = await worker.recognize(canvas);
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
        aiErrors
      };
    }

    const orders = [];
    const rawText = [];
    for (const [index, region] of regions.entries()) {
      const cardCanvas = cropCanvas(canvas, region);
      const { data } = await worker.recognize(cardCanvas);
      rawText.push(data.text || '');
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
      aiErrors
    };
  }

  async function extractOrders(ocrData, preparedCanvas, worker, options = {}) {
    const canvasH = preparedCanvas?.height || 1000;
    const rawLines = (ocrData.lines || [])
      .map(x => ({
        text: normalizeLine(x.text || ''),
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
            return { text: line.text, confidence: line.confidence, bbox, field_type: fieldType };
          });
          const priceMin = fareRange?.min ?? fare;
          const priceMax = fareRange?.max ?? fare;
          orders.push({
            address: cleanedPickup || '',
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
              card_truncated: !!options.cardTruncated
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
    return trip;
  }

  window.BeeOcr = {
    loadTesseractLibrary,
    getOcrWorker,
    prepareOcrImage,
    detectTripCardRegions,
    recognizeTripCards,
    parseLocalAiTrip,
    mergeLocalAiTrip,
    extractOrders,
    toStructuredTrip,
    parseFareText,
    parseFareRange
  };
})(window);
