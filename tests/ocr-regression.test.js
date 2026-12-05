const assert = require('node:assert/strict');
const test = require('node:test');
const bundledAddressKnowledge = require('../data/address-knowledge.json');

global.window = globalThis;
require('../js/address-fix.js');
require('../js/ocr.js');
require('../js/geocode.js');

function makeLines(texts) {
  return texts.map((text, index) => ({
    text,
    bbox: {
      x0: 100,
      y0: (index + 2) * 100,
      x1: 1400,
      y1: (index + 2) * 100 + 50
    }
  }));
}

test('cleans OCR icon noise while retaining order, fares, and visible truncation', async () => {
  window.BeeOcr.setAddressKnowledge({
    version: 1,
    entries: [
      {
        match: 'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở L...',
        completed: 'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở Lê Trọng Tấn',
        reason: 'Ngữ cảnh tên cơ sở; cần xác minh.'
      },
      {
        match: 'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, Thàn...',
        completed: 'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, TP. Hồ Chí Minh',
        reason: 'Ngữ cảnh hành chính; cần xác minh.'
      }
    ]
  });
  const lines = makeLines([
    '17:30, 28/11 58.000đ',
    'beBike',
    'Nhà Xe Tân Lập Thành, 84 Hùng Vương,',
    'S> P.9, Q.5, Hồ Chí Minh',
    'ọ Đại Học Công Nghiệp TP.HCM - Cổng 2,',
    '12 Nguyễn Văn Bảo, Phường Hạnh Thông...',
    '17:55, 28/11 56.000đ',
    'beBike',
    'O Cổng Chính - Đại Học Công Nghiệp Thực',
    '=2 Phẩm Thành Phố Hồ Chí Minh - Trụ Sở L...',
    'ọ Nhà Xe Cúc Phương, 97I Nguyễn Duy',
    'Dương, Phường An Đông, Thành Phố Hồ...',
    '18:30, 28/11 28.000đ',
    'beBike',
    'L- Điểm Đón Trả - Tòa Nhà Phương Nam, 28',
    '=2 Trường Sơn, Phường Tân Sơn Hòa, Thàn...',
    'ọ 766/16/23/8 Cách Mạng Tháng 8,',
    'Phường Tân Sơn Nhất, Thành Phố Hồ Chí...'
  ]);

  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null,
    { sourceImage: 'image_1' }
  );

  assert.equal(orders.length, 3);
  assert.deepEqual(orders.map(order => order.fare), [58000, 56000, 28000]);
  assert.deepEqual(orders.map(order => order.serviceType), ['beBike', 'beBike', 'beBike']);
  assert.deepEqual(orders.map(order => order.address), [
    'Nhà Xe Tân Lập Thành, 84 Hùng Vương, Phường 9, Quận 5, TP. Hồ Chí Minh',
    'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở Lê Trọng Tấn',
    'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, TP. Hồ Chí Minh'
  ]);
  assert.equal(orders[1].address_inference.source, 'local_json_knowledge');
  assert.equal(orders[1].address_inference.original.endsWith('L...'), true);
  assert.equal(orders[1].validation.address_inferred, true);
  assert.equal(orders[2].address_inference.source, 'local_json_knowledge');
  assert.equal(orders[2].address_inference.original.endsWith('Thàn...'), true);
  assert.equal(orders[2].validation.address_inferred, true);
  const inferredTrip = window.BeeOcr.toStructuredTrip(orders[1]);
  assert.equal(inferredTrip.address_inference.completed, orders[1].address);
  assert.equal(inferredTrip.validation.address_inferred, true);
  assert.deepEqual(orders.map(order => order.dropoff), [
    'Đại Học Công Nghiệp TP. Hồ Chí Minh - Cổng 2, 12 Nguyễn Văn Bảo, Phường Hạnh Thông...',
    'Nhà Xe Cúc Phương, 97I Nguyễn Duy Dương, Phường An Đông, Thành Phố Hồ...',
    '766/16/23/8 Cách Mạng Tháng 8, Phường Tân Sơn Nhất, Thành Phố Hồ Chí...'
  ]);
  assert.equal(orders[0].time, '17:30');
  assert.equal(orders[0].date, '28/11');
  assert.equal(orders[0].service, 'beBike');
  assert.deepEqual(orders[0].price, { min: 58000, max: 58000, currency: 'VND' });
  assert.deepEqual(orders[0].pickup, {
    name: 'Nhà Xe Tân Lập Thành',
    address: '84 Hùng Vương, Phường 9, Quận 5, TP. Hồ Chí Minh',
    truncated: false
  });
  assert.equal(orders[0].dropoffLocation.name, 'Đại Học Công Nghiệp TP. Hồ Chí Minh - Cổng 2');
  assert.equal(orders[0].source_image, 'image_1');
  assert.equal(orders[0].validation.address_truncated, true);
  assert.ok(orders[0].ocr_lines.every(line => 'confidence' in line && 'bbox' in line && 'field_type' in line));
  const exportedTrip = window.BeeOcr.toStructuredTrip(orders[0]);
  assert.deepEqual(Object.keys(exportedTrip), [
    'time', 'date', 'service', 'price', 'pickup', 'dropoff', 'source_image',
    'validation', 'card_index', 'card_bbox', 'image_width', 'image_height', 'ocr_lines'
  ]);
  assert.equal(exportedTrip.dropoff.name, 'Đại Học Công Nghiệp TP. Hồ Chí Minh - Cổng 2');
  assert.equal(exportedTrip.validation.date_verified, true);
});

test('rejects incomplete and duplicate address-knowledge entries', () => {
  assert.throws(
    () => window.BeeOcr.setAddressKnowledge({
      version: 1,
      entries: [{
        match: 'Địa chỉ đầy đủ không bị cắt',
        completed: 'Một địa chỉ khác',
        reason: 'Thiếu dấu cắt.'
      }]
    }),
    /match phải bị cắt/
  );
  assert.equal(window.BeeOcr.setAddressKnowledge({
    version: 1,
    entries: [{
      match: 'Địa chỉ thử nghiệm...',
      completed: 'Địa chỉ thử nghiệm hoàn chỉnh',
      reason: 'Dữ liệu đối chiếu.'
    }]
  }), 1);
  assert.throws(
    () => window.BeeOcr.setAddressKnowledge({
      version: 1,
      entries: [
        { match: 'Địa chỉ thử nghiệm...', completed: 'Một địa chỉ', reason: 'Lý do 1.' },
        { match: 'Địa chỉ thử nghiệm...', completed: 'Địa chỉ khác', reason: 'Lý do 2.' }
      ]
    }),
    /match bị trùng/
  );
});

test('merges saved address rules without hiding bundled address completions', async () => {
  const bundledEntries = [
    {
      match: 'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở L...',
      completed: 'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở Lê Trọng Tấn',
      reason: 'Địa chỉ đối chiếu trong repo.'
    },
    {
      match: 'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, Thàn...',
      completed: 'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, TP. Hồ Chí Minh',
      reason: 'Địa chỉ đối chiếu trong repo.'
    }
  ];
  window.BeeOcr.setAddressKnowledge({ version: 1, entries: bundledEntries });
  assert.equal(window.BeeOcr.mergeAddressKnowledge({
    version: 1,
    entries: [
      {
        match: 'Địa chỉ cá nhân bị cắt...',
        completed: 'Địa chỉ cá nhân đã xác minh',
        reason: 'Dữ liệu đã lưu ở trình duyệt.'
      },
      {
        match: bundledEntries[0].match,
        completed: 'Kết quả cũ từ localStorage',
        reason: 'Dữ liệu cũ.'
      }
    ]
  }, { preferExisting: true }), 3);

  const lines = makeLines([
    '17:30, 28/11 58.000đ',
    'beBike',
    bundledEntries[0].match,
    'ọ 12 Nguyễn Văn Bảo, TP. Hồ Chí Minh',
    '17:55, 28/11 56.000đ',
    'beBike',
    bundledEntries[1].match,
    'ọ 14 Nguyễn Văn Bảo, TP. Hồ Chí Minh'
  ]);
  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null
  );

  assert.deepEqual(orders.map(order => order.address), bundledEntries.map(entry => entry.completed));
  assert.deepEqual(orders.map(order => order.address_inference.source), [
    'local_json_knowledge',
    'local_json_knowledge'
  ]);
});

test('completes the bundled address aliases at different truncation points', async () => {
  window.BeeOcr.setAddressKnowledge(bundledAddressKnowledge);
  const first = bundledAddressKnowledge.entries[0];
  const second = bundledAddressKnowledge.entries[1];
  const lines = makeLines([
    '17:30, 28/11 58.000đ',
    'beBike',
    first.aliases[1],
    'ọ 12 Nguyễn Văn Bảo, TP. Hồ Chí Minh',
    '17:55, 28/11 56.000đ',
    'beBike',
    second.aliases[0],
    'ọ 14 Nguyễn Văn Bảo, TP. Hồ Chí Minh'
  ]);
  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null
  );

  assert.deepEqual(orders.map(order => order.address), [
    first.completed,
    second.completed
  ]);
  assert.ok(orders.every(order => order.validation.address_inferred));
});

test('provides current and former HCMC administrative names as review-only AI context', () => {
  const catalog = bundledAddressKnowledge.administrative_catalog;
  assert.equal(catalog.current_units.length, 168);
  assert.equal(catalog.current_units.filter(unit => unit.type === 'ward').length, 113);
  assert.equal(catalog.current_units.filter(unit => unit.type === 'commune').length, 54);
  assert.equal(catalog.current_units.filter(unit => unit.type === 'special_zone').length, 1);
  assert.equal(
    catalog.current_units.reduce((total, unit) => total + unit.former_units.length, 0),
    493
  );
  assert.equal(catalog.historical_districts.length, 42);
  window.BeeOcr.setAddressKnowledge(bundledAddressKnowledge);

  const currentNameCandidates = window.BeeOcr.getAdministrativeUnitCandidates(
    'Phường Cầu >? Ông Lãnh, TP. Hồ Chí Minh'
  );
  assert.ok(currentNameCandidates.some(candidate => candidate.includes('Phường Cầu Ông Lãnh')));

  const formerNameCandidates = window.BeeOcr.getAdministrativeUnitCandidates(
    'Phường Bến Nghé, Quận 1'
  );
  assert.ok(formerNameCandidates.some(candidate =>
    candidate.includes('Phường Sài Gòn') && candidate.includes('Phường Bến Nghé')
  ));
  assert.ok(window.BeeOcr.getAdministrativeUnitCandidates('Q.1').some(
    candidate => candidate.includes('Quận 1')
  ));
  window.BeeOcr.mergeAddressKnowledge({
    version: 1,
    entries: [{
      match: 'Địa chỉ cũ bị cắt...',
      completed: 'Địa chỉ cũ hoàn chỉnh',
      reason: 'Dữ liệu đã lưu ở trình duyệt.'
    }]
  }, { preferExisting: true });
  assert.ok(window.BeeOcr.getAdministrativeUnitCandidates('Phường Bến Nghé, Quận 1').some(
    candidate => candidate.includes('Phường Sài Gòn')
  ));
  assert.deepEqual(
    window.BeeOcr.getAdministrativeUnitCandidates('Đường thử nghiệm không có đơn vị hành chính'),
    []
  );
});

test('repairs split ward names and OCR-corrupted house numbers', async () => {
  const lines = makeLines([
    '19:20, 27/11 20.000đ',
    'beBike',
    'O 235B/A11/3 Nguyễn Văn Cừ, Phường Cầu',
    '=>? Ông Lãnh, Thành Phố Hồ Chí Minh',
    'ọ 139a Đường Triệu Quang Phục, Phường Chợ Lớn, Thành Phố Hồ Chí Minh',
    '20:05, 27/11 41.000đ',
    'beBike',
    'l- ó/3 Nguyễn Văn Thủ, P.Đa Kao, Q.1, Hồ',
    '=2 Chí Minh',
    'ọ 96 Phan Huy Thực, P.Tân Kiểng, Q.7, Hồ',
    'Chí Minh'
  ]);

  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null
  );

  assert.equal(orders.length, 2);
  assert.deepEqual(orders.map(order => order.fare), [20000, 41000]);
  assert.deepEqual(orders.map(order => order.address), [
    '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông Lãnh, TP. Hồ Chí Minh',
    '6/3 Nguyễn Văn Thủ, Phường Đa Kao, Quận 1, TP. Hồ Chí Minh'
  ]);
});

test('detects individual card bands from image pixels without an OCR pass', () => {
  const width = 400;
  const height = 1000;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const card = (y >= 220 && y < 430) || (y >= 470 && y < 760);
      const white = card && x >= 10 && x < width - 10;
      const value = white ? 255 : 243;
      const index = (y * width + x) * 4;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  const canvas = {
    width,
    height,
    getContext: () => ({ getImageData: () => ({ width, height, data }) })
  };

  assert.deepEqual(window.BeeOcr.detectTripCardRegions(canvas), [
    { x0: 8, y0: 216, x1: 392, y1: 434 },
    { x0: 8, y0: 466, x1: 392, y1: 764 }
  ]);
});

test('does not turn a non-trip card crop into an order', async () => {
  const lines = makeLines(['Vv Xã Bình Hưng, Thành Phố Hồ Chí Minh']);
  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null,
    { isCardCrop: true }
  );
  assert.deepEqual(orders, []);
});

test('exports a visible but bottom-clipped trip with missing addresses flagged', async () => {
  const lines = makeLines([
    '20:05, 27/11 26.000đ',
    'beBike'
  ]);
  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null,
    { isCardCrop: true, cardTruncated: true, sourceImage: 'image_2' }
  );

  assert.equal(orders.length, 1);
  assert.equal(orders[0].time, '20:05');
  assert.equal(orders[0].date, '27/11');
  assert.equal(orders[0].price.min, 26000);
  assert.equal(orders[0].address, '');
  assert.deepEqual(orders[0].validation, {
    price_verified: false,
    date_verified: true,
    address_truncated: true,
    card_truncated: true,
    address_inferred: false,
    address_ocr_review: false
  });
});

test('preserves browser-model evidence and flags corrected address lines for review', async () => {
  const lines = makeLines([
    '17:30, 28/11 58.000đ',
    'beBike',
    'Nhà Xe Tân Lập Thành, 84 Hùng Vương, Phường 9, Quận 5, TP. Hồ Chí Minh',
    'Đại Học Công Nghiệp TP. Hồ Chí Minh - Cổng 2, 12 Nguyễn Văn Bảo...'
  ]);
  lines[2].tesseractText = 'Nhà Xe Tân Lập Thành, 84 Hùng Vương, P.9, Q.5';
  lines[2].browserOcrText = 'Nhà Xe Tân Lập Thành, 84 Hùng Vương, Phường 9, Quận 5, TP. Hồ Chí Minh';
  lines[2].browserOcrMeanTokenProbability = 0.96;
  lines[2].browserOcrSuggested = true;
  lines[2].browserOcrApplied = true;
  lines[2].text = lines[2].browserOcrText;

  const orders = await window.BeeOcr.extractOrders(
    { lines },
    { height: (lines.length + 2) * 100 },
    null
  );
  assert.equal(orders.length, 1);
  assert.equal(orders[0].validation.address_ocr_review, true);
  assert.equal(orders[0].address, lines[2].browserOcrText);
  assert.equal(orders[0].ocr_lines[2].text, lines[2].browserOcrText);
  assert.equal(orders[0].ocr_lines[2].tesseract_text, lines[2].tesseractText);
  assert.equal(orders[0].ocr_lines[2].browser_ocr_text, lines[2].browserOcrText);
  assert.equal(orders[0].ocr_lines[2].browser_ocr_mean_token_probability, 0.96);
  assert.equal(orders[0].ocr_lines[2].browser_ocr_suggested, true);
  assert.equal(orders[0].ocr_lines[2].browser_ocr_applied, true);
});

test('browser OCR only applies changed output to uncertain address lines', () => {
  const correction = '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông Lãnh';
  assert.equal(window.BeeOcr.shouldApplyBrowserOcrCorrection({
    text: '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu >? Ông Lãnh',
    confidence: 92
  }, correction), true);
  assert.equal(window.BeeOcr.shouldApplyBrowserOcrCorrection({
    text: '235B/A11/3 Nguyễn Văn Cừ, P. Cầu Ông Lãnh',
    confidence: 55
  }, correction), true);
  assert.equal(window.BeeOcr.shouldApplyBrowserOcrCorrection({
    text: '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông...',
    confidence: 92
  }, `${correction}...`), true);
  assert.equal(window.BeeOcr.shouldApplyBrowserOcrCorrection({
    text: '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông Lãnh',
    confidence: 96
  }, correction), false);
});

test('completes the screenshot pickups and dropoffs from exact JSON rules', async () => {
  window.BeeOcr.setAddressKnowledge(bundledAddressKnowledge);
  const lines = makeLines([
    '17:30, 28/T" 58.000đ',
    'beBike',
    '- Nhà Xe Tân Lập Thành, 84 Hùng Vương,',
    'S> P.9, Q.5, Hồ Chí Minh',
    'ọ Đại Học Công Nghiệp TP.HCM - Cổng 2,',
    '12 Nguyễn Văn Bảo, Phường Hạnh Thông...',
    '17:55, 28/11 56.000đ',
    'beBike',
    '© Cổng Chính - Đại Học Công Nghiệp Thực',
    '=> Phẩm Thành Phố Hồ Chí Minh - Trụ Sở L...',
    'ọ Nhà Xe Cúc Phương, 97I Nguyễn Duy',
    'Dương, Phường An Đông, Thành Phố Hồ...',
    '18:30, 28/T 28.000đ',
    'beBike',
    'Q Điểm Đón Trả - Tòa Nhà Phương Nam, 28',
    '&Z Trường Sơn, Phường Tân Sơn Hòa, Thàn...',
    'ọ 766/16/23/8 Cách Mạng Tháng 8,',
    'Phường Tân Sơn Nhất, Thành Phố Hồ Chí...'
  ]).map(line => ({ ...line, confidence: 40 }));
  const canvas = {
    width: 200,
    height: 600,
    getContext: () => ({
      getImageData: () => ({
        width: 200,
        height: 600,
        data: new Uint8ClampedArray(200 * 600 * 4)
      })
    })
  };
  const worker = {
    recognize: async () => ({
      data: { lines, text: lines.map(line => line.text).join('\n') }
    })
  };

  const result = await window.BeeOcr.recognizeTripCards(
    canvas,
    worker,
    'known-address.png',
    { useBrowserOcr: true }
  );

  assert.equal(result.orders.length, 3);
  assert.equal(result.orders[0].dropoff, bundledAddressKnowledge.entries[4].completed);
  assert.equal(result.orders[0].dropoff_inference.source, 'local_json_knowledge');
  assert.equal(result.orders[1].address, bundledAddressKnowledge.entries[0].completed);
  assert.equal(result.orders[1].address_inference.source, 'local_json_knowledge');
  assert.equal(
    result.orders[1].address_inference.map_search,
    'Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở Lê Trọng Tấn'
  );
  assert.equal(result.orders[1].dropoff, bundledAddressKnowledge.entries[2].completed);
  assert.equal(result.orders[1].dropoff_inference.source, 'local_json_knowledge');
  assert.equal(result.orders[2].address, bundledAddressKnowledge.entries[1].completed);
  assert.equal(result.orders[2].address_inference.source, 'local_json_knowledge');
  assert.equal(result.orders[2].dropoff, bundledAddressKnowledge.entries[3].completed);
  assert.equal(result.orders[2].dropoff_inference.source, 'local_json_knowledge');
  assert.deepEqual(result.browserOcrErrors, []);
  assert.equal(result.browserOcrStats.linesProcessed, 0);
});

test('geocodes a named pickup against its following numbered street', async () => {
  const originalFetch = global.fetch;
  const requestedUrls = [];
  global.fetch = async url => {
    requestedUrls.push(String(url));
    if (String(url).includes('nominatim.openstreetmap.org')) {
      return {
        ok: true,
        json: async () => [{
          lat: 10.75,
          lon: 106.68,
          display_name: '84 Hùng Vương, Phường 9, Quận 5, Hồ Chí Minh',
          address: { road: 'Hùng Vương' }
        }]
      };
    }
    return { ok: true, json: async () => ({ features: [] }) };
  };

  try {
    const point = await window.BeeGeocode.geocodeSmart(
      'Nhà Xe Tân Lập Thành, 84 Hùng Vương, Phường 9, Quận 5, TP. Hồ Chí Minh',
      null
    );

    assert.equal(point.road, 'Hùng Vương');
    assert.ok(new URL(requestedUrls[0]).searchParams.get('q').includes('Nhà Xe Tân Lập Thành'));
  } finally {
    global.fetch = originalFetch;
  }
});
