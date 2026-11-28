/**
 * Module điều phối ứng dụng chính (UI & Interactions) cho Bee Distance
 */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const STORAGE_KEY = 'bee-distance-history-v1';
  const ADDRESS_KNOWLEDGE_STORAGE_KEY = 'bee-distance-address-knowledge-v2';
  const LEGACY_ADDRESS_KNOWLEDGE_STORAGE_KEY = 'bee-distance-address-knowledge-v1';

  let imageFile = null;
  let addresses = [];
  let orderFares = {};
  let orderFareRanges = {};
  let orderDropoffs = {};
  let orderTypes = {};
  let results = [];
  let latestOcrOrders = [];

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function setStatus(id, text, type = '') {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'status' + (type ? ' ' + type : '');
  }

  async function initializeAddressKnowledge() {
    let storageError = null;
    let legacySaved = null;
    let customSaved = null;
    let bundledLoaded = false;
    let bundledCount = 0;
    let bundledError = null;
    let savedLoaded = false;
    let activeCount = 0;
    const savedErrors = [];
    try {
      legacySaved = localStorage.getItem(LEGACY_ADDRESS_KNOWLEDGE_STORAGE_KEY);
      customSaved = localStorage.getItem(ADDRESS_KNOWLEDGE_STORAGE_KEY);
    } catch (error) {
      storageError = error;
    }

    if (['http:', 'https:'].includes(window.location.protocol)) {
      try {
        const response = await fetch(new URL('./data/address-knowledge.json', document.baseURI));
        if (!response.ok) {
          throw new Error(`Tải JSON mẫu thất bại với HTTP ${response.status}.`);
        }
        bundledCount = window.BeeOcr.setAddressKnowledge(await response.json());
        activeCount = bundledCount;
        bundledLoaded = true;
      } catch (error) {
        bundledError = error;
      }
    }

    const mergeSavedData = (serialized, preferExisting) => {
      if (!serialized) return;
      try {
        const data = JSON.parse(serialized);
        activeCount = bundledLoaded || savedLoaded
          ? window.BeeOcr.mergeAddressKnowledge(data, { preferExisting })
          : window.BeeOcr.setAddressKnowledge(data);
        savedLoaded = true;
      } catch (error) {
        savedErrors.push(error.message || String(error));
      }
    };
    mergeSavedData(legacySaved, true);
    mergeSavedData(customSaved, false);

    if (bundledLoaded) {
      const mergedMessage = savedLoaded
        ? `Đã nạp JSON repo và gộp dữ liệu địa chỉ đã lưu (${activeCount} mục duy nhất).`
        : `Đã nạp ${bundledCount} mục địa chỉ từ JSON trong repo.`;
      const warnings = [
        ...savedErrors,
        ...(storageError ? [`Không đọc được dữ liệu trình duyệt: ${storageError.message || storageError}`] : [])
      ];
      setStatus(
        'addressKnowledgeStatus',
        warnings.length ? `${mergedMessage} Cảnh báo: ${warnings.join(' ')}` : mergedMessage,
        warnings.length ? 'err' : 'ok'
      );
      return;
    }

    if (savedLoaded) {
      const warnings = [
        ...(bundledError ? [`Không tải được JSON repo: ${bundledError.message || bundledError}.`] : []),
        ...savedErrors
      ];
      setStatus(
        'addressKnowledgeStatus',
        warnings.length
          ? `${warnings.join(' ')} Đang dùng ${activeCount} mục đã lưu.`
          : `Đã nạp ${activeCount} mục địa chỉ đã lưu.`,
        warnings.length ? 'err' : 'ok'
      );
      return;
    }

    if (bundledError) {
      setStatus(
        'addressKnowledgeStatus',
        `Không tự nạp được JSON mẫu: ${bundledError.message || bundledError}. Hãy chọn file JSON thủ công.`,
        'err'
      );
      return;
    }

    if (storageError) {
      setStatus(
        'addressKnowledgeStatus',
        `Không đọc được bộ nhớ trình duyệt: ${storageError.message || storageError}. Hãy chọn file JSON thủ công.`,
        'err'
      );
    }
  }

  function initializeBrowserOcr() {
    const toggle = $('browserOcrEnabled');
    if (!toggle) return;
    const supported = window.BeeOcr.canRunBrowserOcr();
    toggle.checked = false;
    toggle.disabled = !supported;
    setStatus(
      'browserOcrStatus',
      supported
        ? 'Tùy chọn: chỉ tạo gợi ý, không ghi đè Tesseract. Lần đầu tải model ~43 MB và runtime WASM ~29 MB.'
        : 'Model cần HTTPS/localhost và WebGPU. App vẫn dùng Tesseract + JSON trên trình duyệt này.',
      ''
    );
  }

  function originValue() {
    return $('originAddress')?.value.trim() || '';
  }

  function hasOrigin() {
    return !!originValue();
  }

  function normalizeOrderText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim();
  }

  function hasSameOrderIdentity(address, order) {
    return !!order.serviceType && !!order.dropoff && order.fare != null &&
      orderTypes[address] === order.serviceType &&
      Number(orderFares[address]) === Number(order.fare) &&
      normalizeOrderText(orderDropoffs[address]) === normalizeOrderText(order.dropoff);
  }

  function deleteOrderMetadata(address) {
    delete orderFares[address];
    delete orderFareRanges[address];
    delete orderDropoffs[address];
    delete orderTypes[address];
  }

  function invalidateRouteResults() {
    if (!results.length) return;
    results = [];
    renderResults();
    setStatus(
      'routeStatus',
      'Dữ liệu đơn hàng vừa thay đổi. Hãy tính lại khoảng cách để cập nhật kết quả.',
      'ok'
    );
  }

  function renderAddresses() {
    const root = $('addresses');
    if (!addresses.length) {
      root.innerHTML = '<div class="muted">Chưa có địa chỉ. Hãy chọn ảnh để bắt đầu hoặc bấm "+ Thêm địa chỉ".</div>';
      $('routeBtn').disabled = true;
      return;
    }

    root.innerHTML = '';
    addresses.forEach((addr, i) => {
      const div = document.createElement('div');
      div.className = 'address-item';
      const fare = orderFares[addr];
      const fareRange = orderFareRanges[addr];
      const dropoff = orderDropoffs[addr];
      const serviceType = orderTypes[addr];
      const sourceOrder = latestOcrOrders.find(order => order.address === addr);
      const inferredAddress = sourceOrder?.address_inference;
      const browserOcrReview = sourceOrder?.validation?.address_ocr_review;
      const browserOcrSuggestions = (sourceOrder?.ocr_lines || [])
        .filter(line => line.browser_ocr_suggested && ['pickup', 'dropoff'].includes(line.field_type))
        .map(line => `${line.field_type === 'pickup' ? 'Đón' : 'Đến'}: ${line.browser_ocr_text}`);
      const isDelivery = serviceType === 'Giao hàng Siêu tốc';
      const pickupLabel = isDelivery ? 'Điểm lấy hàng' : 'Điểm đón khách';

      div.innerHTML = `
        <div>
          <div style="font-size:12px;font-weight:700;color:#0b4a99;margin-bottom:4px">Đơn #${i + 1}${serviceType ? ` — ${escapeHtml(serviceType)}` : ''} · ${pickupLabel}:</div>
          <input type="text" aria-label="${pickupLabel} ${i + 1}" value="${escapeHtml(addr)}" data-index="${i}">
          ${inferredAddress ? `<div class="muted" style="margin-top:4px;color:#9a6700">Địa chỉ được hoàn thiện từ JSON cục bộ, chưa được xác minh độc lập. ${escapeHtml(inferredAddress.reason)}</div>` : ''}
          ${browserOcrReview ? '<div class="muted" style="margin-top:4px;color:#9a6700">Gợi ý WebGPU khác Tesseract; kết quả hiện tại vẫn giữ nguyên Tesseract.</div>' : ''}
          ${browserOcrSuggestions.map(suggestion => `<div class="muted" style="margin-top:4px;color:#9a6700">Gợi ý model (đối chiếu ảnh): ${escapeHtml(suggestion)}</div>`).join('')}
          ${dropoff ? `<div class="muted" style="margin-top:4px;font-size:12px;color:#475467">🚩 <b>Điểm đến:</b> ${escapeHtml(dropoff)}</div>` : ''}
          <small>
            Giá cước: 
            <input type="number" min="0" step="1000" data-fare="${i}" value="${fare ?? ''}" placeholder="đồng" style="width:120px;padding:5px 8px;border:1px solid #d0d5dd;border-radius:6px"> đ
          </small>
          ${fareRange ? `<div class="muted">OCR nhận dạng khoảng ${Number(fareRange.min).toLocaleString('vi-VN')}–${Number(fareRange.max).toLocaleString('vi-VN')} đ</div>` : ''}
        </div>
        <div class="address-actions">
          <button class="secondary" data-up="${i}" title="Chuyển lên">↑</button>
          <button class="secondary" data-down="${i}" title="Chuyển xuống">↓</button>
          <button class="secondary danger" data-delete="${i}" title="Xóa">✕</button>
        </div>
      `;
      root.appendChild(div);
    });

    // Event listeners
    root.querySelectorAll('input[data-index]').forEach(inp => {
      inp.addEventListener('change', e => {
        const i = +e.target.dataset.index;
        const oldAddr = addresses[i];
        const newAddr = e.target.value.trim();
        addresses[i] = newAddr;
        if (oldAddr !== newAddr) {
          if (orderFares[oldAddr] !== undefined) {
            orderFares[newAddr] = orderFares[oldAddr];
            delete orderFares[oldAddr];
          }
          if (orderFareRanges[oldAddr] !== undefined) {
            orderFareRanges[newAddr] = orderFareRanges[oldAddr];
            delete orderFareRanges[oldAddr];
          }
          if (orderDropoffs[oldAddr] !== undefined) {
            orderDropoffs[newAddr] = orderDropoffs[oldAddr];
            delete orderDropoffs[oldAddr];
          }
          if (orderTypes[oldAddr] !== undefined) {
            orderTypes[newAddr] = orderTypes[oldAddr];
            delete orderTypes[oldAddr];
          }
          invalidateRouteResults();
        }
      });
    });

    root.querySelectorAll('input[data-fare]').forEach(inp => {
      inp.addEventListener('change', e => {
        const v = parseFloat(e.target.value);
        const idx = +e.target.dataset.fare;
        orderFares[addresses[idx]] = isNaN(v) ? null : v;
        delete orderFareRanges[addresses[idx]];
        invalidateRouteResults();
        renderAddresses();
      });
    });

    root.querySelectorAll('[data-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = +btn.dataset.delete;
        const addr = addresses[idx];
        delete orderFares[addr];
        delete orderFareRanges[addr];
        delete orderDropoffs[addr];
        delete orderTypes[addr];
        addresses.splice(idx, 1);
        invalidateRouteResults();
        renderAddresses();
      });
    });

    root.querySelectorAll('[data-up]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = +btn.dataset.up;
        if (i > 0) {
          [addresses[i - 1], addresses[i]] = [addresses[i], addresses[i - 1]];
          invalidateRouteResults();
          renderAddresses();
        }
      });
    });

    root.querySelectorAll('[data-down]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = +btn.dataset.down;
        if (i < addresses.length - 1) {
          [addresses[i + 1], addresses[i]] = [addresses[i], addresses[i + 1]];
          renderAddresses();
        }
      });
    });

    $('routeBtn').disabled = !hasOrigin() || !addresses.some(x => x.trim());
  }

  // Chọn ảnh
  $('imageInput')?.addEventListener('change', e => {
    imageFile = e.target.files[0] || null;
    $('ocrBtn').disabled = !imageFile;
    latestOcrOrders = [];
    $('exportJsonBtn').disabled = true;
    if (imageFile) {
      const url = URL.createObjectURL(imageFile);
      $('preview').src = url;
      $('preview').hidden = false;
      setStatus('ocrStatus', `Đã chọn: ${imageFile.name} (${Math.round(imageFile.size / 1024)} KB). Bấm “Đọc địa chỉ bằng OCR” để bắt đầu.`, 'ok');
    }
  });

  $('addressKnowledgeInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const count = window.BeeOcr.mergeAddressKnowledge(data);
      try {
        localStorage.setItem(ADDRESS_KNOWLEDGE_STORAGE_KEY, JSON.stringify(data));
        setStatus('addressKnowledgeStatus', `Đã nạp và lưu ${count} mục địa chỉ cục bộ.`, 'ok');
      } catch (error) {
        setStatus(
          'addressKnowledgeStatus',
          `Đã nạp ${count} mục cho phiên này nhưng không lưu được trên trình duyệt: ${error.message || error}`,
          'err'
        );
      }
    } catch (error) {
      setStatus(
        'addressKnowledgeStatus',
        `Không nạp được file JSON: ${error.message || error}. Bộ dữ liệu trước đó (nếu có) vẫn được giữ.`,
        'err'
      );
    } finally {
      e.target.value = '';
    }
  });

  $('browserOcrEnabled')?.addEventListener('change', () => {
    if ($('browserOcrEnabled').checked) {
      setStatus('browserOcrStatus', 'Model WebGPU sẽ được nạp khi quét (~43 MB model + ~29 MB runtime); gợi ý không tự thay Tesseract.', 'ok');
    } else {
      setStatus('browserOcrStatus', 'Đang dùng Tesseract + JSON; model WebGPU chưa được nạp.', '');
    }
  });

  // Bấm nút Đọc OCR
  $('ocrBtn')?.addEventListener('click', async () => {
    if (!imageFile) return;
    $('ocrBtn').disabled = true;

    try {
      setStatus('ocrStatus', 'Đang nạp bộ nhận diện OCR...', 'loading');
      const worker = await window.BeeOcr.getOcrWorker(msg => {
        setStatus('ocrStatus', msg, 'loading');
      });

      setStatus('ocrStatus', 'Đang tối ưu độ phân giải ảnh...', 'loading');
      const preparedCanvas = await window.BeeOcr.prepareOcrImage(imageFile);

      setStatus('ocrStatus', 'Đang dò và cắt từng card chuyến...', 'loading');
      const startTime = performance.now();
      const recognition = await window.BeeOcr.recognizeTripCards(
        preparedCanvas,
        worker,
        imageFile.name,
        {
          useLocalAi: $('localAiEnabled')?.checked,
          useBrowserOcr: $('browserOcrEnabled')?.checked,
          onAiStatus: msg => setStatus('ocrStatus', msg, 'loading'),
          onBrowserOcrStatus: msg => setStatus('ocrStatus', msg, 'loading')
        }
      );
      const scanDuration = ((performance.now() - startTime) / 1000).toFixed(1);

      if ($('ocrRaw')) {
        $('ocrRaw').textContent = recognition.rawText || '(Không nhận diện được chữ nào)';
        $('ocrRawWrap').hidden = false;
      }

      const foundOrders = recognition.orders;
      latestOcrOrders = foundOrders;
      $('exportJsonBtn').disabled = !foundOrders.length;

      if (foundOrders.length) {
        let addedCount = 0;
        let updatedCount = 0;
        const completeOrders = foundOrders.filter(order => order.address.trim());
        completeOrders.forEach(o => {
          const matchingIndices = addresses
            .map((address, index) => ({ address, index }))
            .filter(({ address }) =>
              address.toLowerCase() === o.address.toLowerCase() ||
              hasSameOrderIdentity(address, o)
            );
          const target = matchingIndices.find(
            ({ address }) => address.toLowerCase() === o.address.toLowerCase()
          ) || matchingIndices[0];

          let address;
          if (target) {
            let targetIndex = target.index;
            const previousAddress = addresses[targetIndex];
            address = o.address;
            addresses[targetIndex] = address;
            for (const match of matchingIndices.slice().reverse()) {
              if (match.index === target.index) continue;
              const duplicateAddress = addresses[match.index];
              addresses.splice(match.index, 1);
              if (!addresses.includes(duplicateAddress)) deleteOrderMetadata(duplicateAddress);
              if (match.index < targetIndex) targetIndex--;
            }
            if (previousAddress !== address && !addresses.includes(previousAddress)) {
              deleteOrderMetadata(previousAddress);
            }
            updatedCount++;
          } else {
            address = o.address;
            addresses.push(address);
            addedCount++;
          }

          orderFares[address] = o.fare;
          if (o.fareMin != null && o.fareMax != null) {
            orderFareRanges[address] = { min: o.fareMin, max: o.fareMax };
          } else {
            delete orderFareRanges[address];
          }
          if (o.dropoff) orderDropoffs[address] = o.dropoff;
          else delete orderDropoffs[address];
          if (o.serviceType) orderTypes[address] = o.serviceType;
          else delete orderTypes[address];
        });

        invalidateRouteResults();
        renderAddresses();
        const serviceCounts = foundOrders.reduce((counts, order) => {
          const type = order.serviceType || 'Chưa rõ loại';
          counts[type] = (counts[type] || 0) + 1;
          return counts;
        }, {});
        const serviceSummary = Object.entries(serviceCounts)
          .map(([type, count]) => `${count} ${type}`)
          .join(', ');
        const cropSummary = recognition.usedCardCrops
          ? `Đã OCR riêng ${recognition.cardCount} card; `
          : 'Không dò được viền card, đã OCR toàn ảnh; ';
        const aiOrders = foundOrders.filter(order => order.ai);
        const aiReviewCount = aiOrders.filter(order => order.ai.review_required).length;
        const inferredAddressCount = foundOrders.filter(order => order.address_inference).length;
        const aiSummary = $('localAiEnabled')?.checked
          ? recognition.aiErrors.length
            ? ` AI cục bộ lỗi ở ${recognition.aiErrors.length} card: ${recognition.aiErrors[0].message} Giữ kết quả Tesseract.`
            : ` Đã xử lý ${aiOrders.length}/${foundOrders.length} chuyến bằng AI cục bộ; ${aiReviewCount} chuyến có trường AI khác OCR/cần rà soát.`
          : '';
        const partialSummary = foundOrders.length > completeOrders.length
          ? ` Có ${foundOrders.length - completeOrders.length} card bị cắt/thiếu địa chỉ (chỉ có trong JSON).`
          : '';
        const inferredSummary = inferredAddressCount
          ? ` Đã hoàn thiện ${inferredAddressCount} địa chỉ bằng JSON cục bộ; chưa được xác minh độc lập.`
          : '';
        const browserOcrSummary = $('browserOcrEnabled')?.checked
          ? recognition.browserOcrErrors.length
            ? ` Model OCR WebGPU lỗi: ${recognition.browserOcrErrors[0].message} Giữ Tesseract + JSON.`
            : ` Model WebGPU đã đọc ${recognition.browserOcrStats.linesProcessed} dòng; có ${recognition.browserOcrStats.linesSuggested} gợi ý khác Tesseract. Không tự ghi đè; hãy đối chiếu ảnh.`
          : '';
        setStatus(
          'ocrStatus',
          `✅ Quét xong trong ${scanDuration}s! ${cropSummary}nhận diện ${foundOrders.length} chuyến (${serviceSummary}); thêm ${addedCount} địa chỉ, cập nhật ${updatedCount}.${browserOcrSummary}${aiSummary}${inferredSummary}${partialSummary} Vui lòng rà lại địa chỉ và giá cước trước khi tính khoảng cách.`,
          'ok'
        );
      } else {
        latestOcrOrders = [];
        $('exportJsonBtn').disabled = true;
        const aiFailure = recognition.aiErrors?.length
          ? ` AI cục bộ không nhận diện được: ${recognition.aiErrors.map(error => error.message).join(' ')}`
          : '';
        const browserOcrFailure = recognition.browserOcrErrors?.length
          ? ` Model OCR WebGPU không khả dụng: ${recognition.browserOcrErrors[0].message} App đã giữ Tesseract + JSON.`
          : '';
        setStatus(
          'ocrStatus',
          `OCR đã quét nhưng chưa nhận diện được địa chỉ phù hợp.${browserOcrFailure}${aiFailure} Vui lòng bấm vào "Xem chữ OCR gốc" để kiểm tra.`,
          'err'
        );
      }
    } catch (err) {
      console.error(err);
      setStatus('ocrStatus', 'Lỗi khi chạy OCR: ' + (err.message || err), 'err');
    } finally {
      $('ocrBtn').disabled = !imageFile;
    }
  });

  $('exportJsonBtn')?.addEventListener('click', () => {
    if (!latestOcrOrders.length) return;
    const trips = latestOcrOrders.map(window.BeeOcr.toStructuredTrip);
    const blob = new Blob([JSON.stringify(trips, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const baseName = imageFile?.name.replace(/\.[^.]+$/, '') || 'ocr-trips';
    link.href = url;
    link.download = `${baseName}-trips.json`;
    link.click();
    URL.revokeObjectURL(url);
  });

  // Nút thêm địa chỉ thủ công
  $('addBtn')?.addEventListener('click', () => {
    addresses.push('');
    invalidateRouteResults();
    renderAddresses();
    const inputs = $('addresses').querySelectorAll('input[type="text"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });

  // Nút xóa danh sách
  $('clearBtn')?.addEventListener('click', () => {
    if (addresses.length && !confirm('Bạn có chắc muốn xóa toàn bộ danh sách địa chỉ?')) return;
    addresses = [];
    orderFares = {};
    orderFareRanges = {};
    orderDropoffs = {};
    orderTypes = {};
    results = [];
    renderAddresses();
    renderResults();
    setStatus('routeStatus', 'Đã xóa danh sách địa chỉ.');
  });

  // Khi thay đổi địa chỉ xuất phát
  $('originAddress')?.addEventListener('input', () => {
    renderAddresses();
  });

  // Tính khoảng cách
  $('routeBtn')?.addEventListener('click', async () => {
    const fixer = window.AddressFixer;
    addresses = addresses.map(a => {
      const cleaned = fixer ? fixer.cleanAndFixAddress(a) : a.trim();
      if (cleaned !== a) {
        if (orderFares[a] !== undefined) {
          orderFares[cleaned] = orderFares[a];
          delete orderFares[a];
        }
        if (orderFareRanges[a] !== undefined) {
          orderFareRanges[cleaned] = orderFareRanges[a];
          delete orderFareRanges[a];
        }
        if (orderDropoffs[a] !== undefined) {
          orderDropoffs[cleaned] = orderDropoffs[a];
          delete orderDropoffs[a];
        }
        if (orderTypes[a] !== undefined) {
          orderTypes[cleaned] = orderTypes[a];
          delete orderTypes[a];
        }
      }
      return cleaned;
    });
    renderAddresses();

    const validList = addresses.map(x => x.trim()).filter(Boolean);
    if (!hasOrigin() || !validList.length) {
      setStatus('routeStatus', 'Cần nhập địa chỉ xuất phát và có ít nhất 1 địa chỉ đơn hàng.', 'err');
      return;
    }

    $('routeBtn').disabled = true;
    results = validList.map(address => ({
      address,
      dropoff: orderDropoffs[address] ?? null,
      serviceType: orderTypes[address] ?? null,
      fare: orderFares[address] ?? null,
      fareMin: orderFareRanges[address]?.min ?? null,
      fareMax: orderFareRanges[address]?.max ?? null,
      kmManual: null,
      km: null,
      minutes: null
    }));
    renderResults();

    let originPoint;
    try {
      setStatus('routeStatus', 'Đang định vị địa chỉ xuất phát...', 'loading');
      originPoint = await window.BeeGeocode.getOriginPoint(originValue());
    } catch (e) {
      setStatus('routeStatus', e.message, 'err');
      $('routeBtn').disabled = false;
      return;
    }

    for (let i = 0; i < results.length; i++) {
      setStatus('routeStatus', `Đang tính lộ trình đến điểm đón đơn ${i + 1}/${results.length}: ${results[i].address}`, 'loading');
      await window.BeeGeocode.estimateOrder(results[i], originPoint);
      renderResults();
      await new Promise(r => setTimeout(r, 600));
    }

    sortResults();
    renderResults();
    saveHistory();

    const badCount = results.filter(r => r.km == null && r.kmManual == null).length;
    if (badCount) {
      setStatus('routeStatus', `Hoàn tất! Có ${badCount} đơn chưa tự động tính được đường đi — bạn có thể bấm "Mở Google Maps" và tự điền số km.`, 'err');
    } else {
      setStatus('routeStatus', '✅ Đã tính xong khoảng cách đường bộ xe máy đến các điểm đón!', 'ok');
    }

    $('routeBtn').disabled = false;
  });

  function fmtTime(min) {
    if (min < 60) return `${Math.max(1, Math.round(min))} phút`;
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return `${h} giờ${m ? ' ' + m + ' phút' : ''}`;
  }

  function mapsUrl(r) {
    return 'https://www.google.com/maps/dir/?api=1&origin=' +
      encodeURIComponent(originValue()) +
      '&destination=' + encodeURIComponent(r.address + ', Việt Nam') +
      '&travelmode=two-wheeler';
  }

  function effKm(r) {
    return r.kmManual != null ? r.kmManual : (r.km != null ? r.km : null);
  }

  function formatFare(r) {
    if (r.fareMin != null && r.fareMax != null && r.fareMin !== r.fareMax) {
      return `${Number(r.fareMin).toLocaleString('vi-VN')}–${Number(r.fareMax).toLocaleString('vi-VN')} đ`;
    }
    return r.fare != null ? `${Number(r.fare).toLocaleString('vi-VN')} đ` : '';
  }

  function pickupRole(serviceType) {
    return serviceType === 'Giao hàng Siêu tốc' ? 'Lấy hàng' : 'Đón khách';
  }

  function sortResults() {
    const mode = $('sortMode')?.value || 'distance';
    const val = r => {
      const k = effKm(r);
      return (r.fare != null && k > 0) ? (r.fare / k) : -1;
    };

    if (mode === 'fare') {
      results.sort((a, b) => (b.fare ?? -1) - (a.fare ?? -1));
    } else if (mode === 'value') {
      results.sort((a, b) => val(b) - val(a));
    } else {
      results.sort((a, b) => (effKm(a) ?? Infinity) - (effKm(b) ?? Infinity));
    }
  }

  $('sortMode')?.addEventListener('change', () => {
    sortResults();
    renderResults();
  });

  function renderResults() {
    const root = $('results');
    if (!results.length) {
      root.innerHTML = '<div class="muted">Chưa có kết quả.</div>';
      $('mapsAllBtn').disabled = true;
      return;
    }

    root.innerHTML = '';
    results.forEach((r, i) => {
      const k = effKm(r);
      const div = document.createElement('div');
      div.className = 'result';

      const left = document.createElement('div');
      const right = document.createElement('div');

      left.innerHTML = `
        <h3>${i + 1}. ${r.serviceType ? `${escapeHtml(r.serviceType)} · ` : ''}📍 ${pickupRole(r.serviceType)}: ${escapeHtml(r.address)}</h3>
        ${r.dropoff ? `<div style="margin:3px 0 6px;color:#475467;font-size:13px">🚩 <b>Đến:</b> ${escapeHtml(r.dropoff)}</div>` : ''}
        ${r.point ? `<div class="muted">📍 Đã định vị: ${escapeHtml(r.point.label)}</div>` : ''}
        ${r.fare != null ? `<div style="margin-top:5px;font-weight:700;color:#b54708">💵 Giá cước: ${formatFare(r)}</div>` : ''}
        ${k > 0 && r.fare != null ? `<div class="muted">⭐ Đơn giá: ${r.fareMin != null && r.fareMax != null ? `${(r.fareMin / k).toLocaleString('vi-VN', { maximumFractionDigits: 0 })}–` : ''}${(r.fare / k).toLocaleString('vi-VN', { maximumFractionDigits: 0 })} đ/km</div>` : ''}
        ${r.estimateError ? `<div class="muted" style="color:#b42318;margin-top:6px">⚠️ ${escapeHtml(r.estimateError)}</div>` : ''}
        ${r.uncertain && r.km != null ? '<span class="pill">Cần đối chiếu thêm trên Google Maps</span>' : ''}
      `;

      right.innerHTML = `
        <div class="metric">${k != null ? k.toFixed(1) + ' km' : '— km'}</div>
        <div class="submetric">
          ${r.kmManual != null ? 'Tự nhập theo Google Maps' : (r.km != null ? fmtTime(r.minutes) + ' ước tính' : (r.estimateError ? 'Chưa xác định' : 'Đang tính...'))}
        </div>
        <div style="text-align:right;margin-top:10px">
          <button class="secondary" data-maps="${i}">Mở Google Maps</button>
        </div>
        <div style="text-align:right;margin-top:8px">
          <input type="number" step="0.1" min="0" placeholder="Km (Google)" value="${r.kmManual ?? ''}" data-manual="${i}" style="width:125px;padding:6px 8px;border:1px solid #d0d5dd;border-radius:6px">
        </div>
      `;

      right.querySelector('[data-maps]').addEventListener('click', () => {
        window.open(mapsUrl(r), '_blank', 'noopener');
      });

      right.querySelector('[data-manual]').addEventListener('change', e => {
        const v = parseFloat(String(e.target.value).replace(',', '.'));
        r.kmManual = isNaN(v) ? null : v;
        sortResults();
        renderResults();
        saveHistory();
      });

      div.append(left, right);
      root.appendChild(div);
    });

    $('mapsAllBtn').disabled = !results.length;
  }

  // Mở Maps điểm gần nhất
  $('mapsAllBtn')?.addEventListener('click', () => {
    const nearest = results[0];
    if (nearest) window.open(mapsUrl(nearest), '_blank', 'noopener');
  });

  // Quản lý lịch sử
  function getHistory() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveHistory() {
    const valid = results.filter(r => effKm(r) != null);
    if (!valid.length) return;
    const history = getHistory();
    history.unshift({
      date: new Date().toLocaleString('vi-VN'),
      origin: originValue(),
      items: valid.map(r => ({
        address: r.address,
        dropoff: r.dropoff ?? null,
        serviceType: r.serviceType ?? null,
        km: effKm(r),
        fare: r.fare ?? null,
        fareMin: r.fareMin ?? null,
        fareMax: r.fareMax ?? null,
        minutes: r.minutes ?? null
      }))
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(0, 30)));
  }

  $('historyBtn')?.addEventListener('click', () => {
    const root = $('history');
    const h = getHistory();
    root.innerHTML = '<hr><h3 style="font-size:16px;margin:12px 0 8px">Lịch sử tra cứu gần đây</h3>';

    if (!h.length) {
      root.innerHTML += '<div class="muted">Chưa có lịch sử được lưu.</div>';
      return;
    }

    h.forEach(entry => {
      const box = document.createElement('div');
      box.className = 'status';
      box.style.marginBottom = '10px';
      box.innerHTML = `
        <b>🕒 ${escapeHtml(entry.date)}</b> · Xuất phát: <i>${escapeHtml(entry.origin)}</i><br>
        ${entry.items.map(x => `• <b>${x.serviceType ? `${escapeHtml(x.serviceType)} · ` : ''}${pickupRole(x.serviceType)}:</b> ${escapeHtml(x.address)}${x.dropoff ? ` ➔ <b>Đến:</b> ${escapeHtml(x.dropoff)}` : ''} — <b>${x.km.toFixed(1)} km</b>${x.fare ? ` (${formatFare(x)})` : ''}${x.minutes != null ? ` (~${fmtTime(x.minutes)})` : ''}`).join('<br>')}
      `;
      root.appendChild(box);
    });
  });

  $('clearHistoryBtn')?.addEventListener('click', () => {
    if (confirm('Bạn có muốn xóa toàn bộ lịch sử Bee Distance trên thiết bị này?')) {
      localStorage.removeItem(STORAGE_KEY);
      $('history').innerHTML = '';
      alert('Đã xóa sạch lịch sử.');
    }
  });

  // Khởi động
  initializeAddressKnowledge();
  initializeBrowserOcr();
  renderAddresses();
})();
