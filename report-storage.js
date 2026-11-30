(() => {
  'use strict';

  const DB_NAME = 'google-region-monitor-reports';
  const DB_VERSION = 1;
  const MAX_REPORTS = 6;
  const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
  const MAX_REPORT_HTML_BYTES = 8 * 1024 * 1024;
  const MAX_RESOLUTION_BYTES_PER_REPORT = 2 * 1024 * 1024;
  const MAX_RESOLUTIONS_PER_REPORT = 3000;
  const MAX_AGE_MS = 21 * 24 * 60 * 60 * 1000;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error('IndexedDB недоступна: автоматическое сохранение отключено.'));
        return;
      }
      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('reports')) {
          db.createObjectStore('reports', { keyPath: 'reportId' });
        }
        if (!db.objectStoreNames.contains('resolutions')) {
          const store = db.createObjectStore('resolutions', { keyPath: 'id' });
          store.createIndex('byReport', 'reportId', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Не удалось открыть локальную базу отчётов.'));
      request.onblocked = () => reject(new Error('Обновление локальной базы заблокировано другой вкладкой отчёта.'));
    });
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Ошибка чтения локальной базы отчётов.'));
    });
  }

  async function getAllFrom(storeName) {
    const db = await openDatabase();
    try {
      const tx = db.transaction(storeName, 'readonly');
      return await requestResult(tx.objectStore(storeName).getAll());
    } finally {
      db.close();
    }
  }

  async function cleanup() {
    const [reports, resolutions] = await Promise.all([
      getAllFrom('reports'),
      getAllFrom('resolutions')
    ]);
    const now = Date.now();
    const byId = new Map(reports.map((report) => [report.reportId, report]));
    const totalBytes = (report) => Math.max(0, Number(report.htmlBytes) || 0) + Math.max(0, Number(report.resolutionBytes) || 0);
    let currentTotalBytes = reports.reduce((sum, report) => sum + totalBytes(report), 0);
    const ordered = [...reports].sort((a, b) => (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0));
    const removeIds = new Set();

    for (const report of ordered) {
      const isExpired = !Number(report.updatedAt) || now - Number(report.updatedAt) > MAX_AGE_MS;
      const tooManyReports = reports.length - removeIds.size > MAX_REPORTS;
      const tooLarge = currentTotalBytes > MAX_TOTAL_BYTES;
      if (isExpired || tooManyReports || tooLarge) {
        removeIds.add(report.reportId);
        currentTotalBytes -= totalBytes(report);
      }
    }

    if (!removeIds.size) return { removedReports: 0, bytesInUse: currentTotalBytes };

    const db = await openDatabase();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['reports', 'resolutions'], 'readwrite');
        const reportStore = tx.objectStore('reports');
        const resolutionStore = tx.objectStore('resolutions');
        for (const reportId of removeIds) {
          reportStore.delete(reportId);
          const cursorRequest = resolutionStore.index('byReport').openCursor(IDBKeyRange.only(reportId));
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            }
          };
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Не удалось очистить старые отчёты.'));
        tx.onabort = () => reject(tx.error || new Error('Очистка старых отчётов отменена.'));
      });
    } finally {
      db.close();
    }
    return { removedReports: removeIds.size, bytesInUse: currentTotalBytes };
  }

  async function saveReport({ reportId, html, createdAt = Date.now(), metadata = {} }) {
    const id = String(reportId || '').trim();
    const source = String(html || '');
    if (!id) throw new Error('Не задан идентификатор отчёта.');
    const htmlBytes = new Blob([source]).size;
    if (htmlBytes > MAX_REPORT_HTML_BYTES) {
      throw new Error(`Отчёт слишком большой для локального автосохранения (${(htmlBytes / 1024 / 1024).toFixed(1)} МБ; лимит ${(MAX_REPORT_HTML_BYTES / 1024 / 1024).toFixed(0)} МБ). Экспорт HTML остаётся доступен.`);
    }
    const now = Date.now();
    await cleanup();
    const record = {
      reportId: id,
      html: source,
      htmlBytes,
      resolutionBytes: 0,
      resolutionCount: 0,
      createdAt: Number(createdAt) || now,
      updatedAt: now,
      metadata: metadata && typeof metadata === 'object' ? metadata : {}
    };
    const db = await openDatabase();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('reports', 'readwrite');
        tx.objectStore('reports').put(record);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Не удалось сохранить исходный HTML отчёта.'));
        tx.onabort = () => reject(tx.error || new Error('Сохранение HTML отчёта отменено.'));
      });
    } finally {
      db.close();
    }
    await cleanup();
    return { htmlBytes, limits: getLimits() };
  }

  async function getReport(reportId) {
    const db = await openDatabase();
    try {
      const tx = db.transaction('reports', 'readonly');
      return await requestResult(tx.objectStore('reports').get(String(reportId || '')));
    } finally {
      db.close();
    }
  }

  async function getResolutions(reportId) {
    const db = await openDatabase();
    try {
      const tx = db.transaction('resolutions', 'readonly');
      return await requestResult(tx.objectStore('resolutions').index('byReport').getAll(String(reportId || '')));
    } finally {
      db.close();
    }
  }

  async function saveResolution(reportId, source, destination, excluded = false) {
    const id = String(reportId || '').trim();
    const sourceUrl = String(source || '');
    const targetUrl = String(destination || '');
    if (!id || !sourceUrl || !targetUrl) return { saved: false, reason: 'invalid' };
    const now = Date.now();
    const entryId = `${id}\u001f${sourceUrl}`;
    const sizeBytes = new Blob([sourceUrl, targetUrl]).size + 96;
    const db = await openDatabase();
    let result = { saved: false, reason: 'missing-report' };
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['reports', 'resolutions'], 'readwrite');
        const reports = tx.objectStore('reports');
        const resolutions = tx.objectStore('resolutions');
        const existingRequest = resolutions.get(entryId);
        const reportRequest = reports.get(id);
        let pending = 2;
        let existing;
        let report;
        const completeRead = () => {
          pending--;
          if (pending !== 0) return;
          if (!report) return;
          const oldBytes = Number(existing?.sizeBytes) || 0;
          const oldCount = existing ? 1 : 0;
          const nextBytes = Math.max(0, Number(report.resolutionBytes) || 0) - oldBytes + sizeBytes;
          const nextCount = Math.max(0, Number(report.resolutionCount) || 0) - oldCount + 1;
          if (nextBytes > MAX_RESOLUTION_BYTES_PER_REPORT || nextCount > MAX_RESOLUTIONS_PER_REPORT) {
            result = { saved: false, reason: 'report-limit' };
            return;
          }
          resolutions.put({ id: entryId, reportId: id, source: sourceUrl, destination: targetUrl, excluded: Boolean(excluded), sizeBytes, updatedAt: now });
          report.resolutionBytes = nextBytes;
          report.resolutionCount = nextCount;
          report.updatedAt = now;
          reports.put(report);
          result = { saved: true, count: nextCount, bytes: nextBytes };
        };
        existingRequest.onsuccess = () => { existing = existingRequest.result || null; completeRead(); };
        reportRequest.onsuccess = () => { report = reportRequest.result || null; completeRead(); };
        existingRequest.onerror = () => reject(existingRequest.error || new Error('Не удалось проверить сохранённую ссылку.'));
        reportRequest.onerror = () => reject(reportRequest.error || new Error('Не удалось проверить отчёт.'));
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Не удалось автоматически сохранить обработанную ссылку.'));
        tx.onabort = () => reject(tx.error || new Error('Автосохранение ссылки отменено.'));
      });
    } finally {
      db.close();
    }
    // Enforce the global storage budget after every successful write, not in
    // batches. This keeps concurrent/long-running report tabs from gradually
    // pushing IndexedDB beyond the extension's declared retention budget.
    if (result.saved) await cleanup();
    return result;
  }

  function getLimits() {
    return {
      maxReports: MAX_REPORTS,
      maxTotalBytes: MAX_TOTAL_BYTES,
      maxReportHtmlBytes: MAX_REPORT_HTML_BYTES,
      maxResolutionBytesPerReport: MAX_RESOLUTION_BYTES_PER_REPORT,
      maxResolutionsPerReport: MAX_RESOLUTIONS_PER_REPORT,
      maxAgeMs: MAX_AGE_MS
    };
  }

  globalThis.GRMReportStorage = Object.freeze({
    saveReport,
    getReport,
    getResolutions,
    saveResolution,
    cleanup,
    getLimits
  });
})();
