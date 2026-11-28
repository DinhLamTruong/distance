const assert = require('node:assert/strict');
const test = require('node:test');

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
    'Cổng Chính - Đại Học Công Nghiệp Thực Phẩm TP. Hồ Chí Minh - Trụ Sở L...',
    'Điểm Đón Trả - Tòa Nhà Phương Nam, 28 Trường Sơn, Phường Tân Sơn Hòa, Thàn...'
  ]);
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
    card_truncated: true
  });
});

test('uses local vision output to repair OCR fields and flags disagreements for review', () => {
  const order = {
    time: '17:30',
    date: '28/11',
    serviceType: 'beBike',
    service: 'beBike',
    fare: 56000,
    fareMin: null,
    fareMax: null,
    price: { min: 56000, max: 56000, currency: 'VND' },
    address: '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu >? Ông Lãnh',
    dropoff: '139A Đường Triệu Quang Phục',
    pickup: { name: null, address: 'OCR pickup', truncated: false },
    dropoffLocation: { name: null, address: 'OCR dropoff', truncated: false },
    validation: { price_verified: true, date_verified: true }
  };
  const aiTrip = window.BeeOcr.parseLocalAiTrip(JSON.stringify({
    time: '17:30',
    date: '28/11',
    service: 'beBike',
    price_min: 58000,
    price_max: 58000,
    pickup: '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông Lãnh',
    dropoff: '139A Đường Triệu Quang Phục',
    uncertain_fields: []
  }));
  const merged = window.BeeOcr.mergeLocalAiTrip(order, aiTrip);

  assert.equal(merged.address, '235B/A11/3 Nguyễn Văn Cừ, Phường Cầu Ông Lãnh');
  assert.equal(merged.fare, 58000);
  assert.equal(merged.ai.review_required, true);
  assert.equal(merged.validation.ai_review_required, true);
  assert.equal(merged.validation.price_verified, false);
  assert.equal(merged.ai.changes.pickup.ocr, order.ai.original.pickup);
  assert.equal(merged.ai.changes.price.ai, '58000-58000');
  assert.equal(window.BeeOcr.toStructuredTrip(merged).ai.model, 'qwen2.5vl:3b');
});

test('rejects malformed local vision JSON rather than silently accepting it', () => {
  assert.throws(
    () => window.BeeOcr.parseLocalAiTrip('not-json'),
    /JSON không hợp lệ/
  );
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
