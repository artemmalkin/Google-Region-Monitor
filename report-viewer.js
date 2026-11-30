(() => {
  'use strict';

  const reportId = new URLSearchParams(location.search).get('id') || '';
  const reportRoot = document.getElementById('report-content');
  const statusElement = document.getElementById('autosave-status');
  const exportButton = document.getElementById('export-html');
  const errorElement = document.getElementById('viewer-error');
  const MIN_REQUEST_INTERVAL_MS = 2500;
  const INITIAL_RETRY_DELAY_MS = 15000;
  const MAX_RETRY_DELAY_MS = 60 * 1000;

  let sourceDocument = null;
  let originalScripts = [];
  let reportRecord = null;
  let excludedDomains = [];
  let initialResolved = 0;
  let totalTokens = 0;
  let resolvedThisTab = 0;
  let restoredCount = 0;
  let failedAttempts = 0;
  let savedCount = 0;
  let savedBytes = 0;
  let dynamicExcludedUniqueLinks = 0;
  let dynamicExcludedResultEntries = 0;
  let retryTimer = null;
  let requestInProgress = false;
  let nextRequestAllowedAt = 0;
  const retryStates = new Map();
  const dynamicExcludedKeys = new Set();

  function setStatus(message, state = 'normal') {
    statusElement.textContent = message;
    statusElement.dataset.state = state;
  }

  function showError(message) {
    errorElement.hidden = false;
    errorElement.textContent = message;
    reportRoot.hidden = true;
    exportButton.disabled = true;
    setStatus('Автоматическое сохранение недоступно.', 'error');
  }

  function normalizeUniqueUrl(value) {
    try {
      const url = new URL(String(value || ''));
      url.hash = '';
      url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_.+|gclid|fbclid|dclid|ved|usg|ocid|ref_src|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
      return url.toString();
    } catch (_) {
      return String(value || '').trim();
    }
  }

  function getDestinationHostname(value) {
    try {
      return new URL(String(value || '')).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    } catch (_) {
      return '';
    }
  }

  function isExcludedDestination(value) {
    const hostname = getDestinationHostname(value);
    return Boolean(hostname) && excludedDomains.some((domain) => (
      domain.startsWith('.')
        ? hostname.endsWith(domain)
        : (hostname === domain || hostname.endsWith(`.${domain}`))
    ));
  }

  function queryAll(selector) {
    return Array.from(reportRoot.querySelectorAll(selector));
  }

  function groupLinksBySource() {
    const grouped = new Map();
    for (const link of queryAll('[data-google-goto-source]')) {
      const source = link.getAttribute('data-google-goto-source') || '';
      if (!source) continue;
      if (!grouped.has(source)) grouped.set(source, []);
      grouped.get(source).push(link);
    }
    return grouped;
  }

  function updateReportStatistics() {
    for (const page of queryAll('section.page')) {
      if (!page.querySelector('article.result[data-report-result-card="true"]')) page.remove();
    }
    for (const query of queryAll('section.query')) {
      if (!query.querySelector('section.page') && !query.querySelector('.warning')) query.remove();
    }

    const cards = queryAll('article.result[data-report-result-card="true"]');
    const visibleCards = cards.filter((card) => card.getAttribute('data-report-hidden-result') !== 'true');
    const hiddenCards = cards.filter((card) => card.getAttribute('data-report-hidden-result') === 'true');
    const uniqueLinks = new Set(queryAll('a[data-report-result-link="true"]')
      .map((link) => normalizeUniqueUrl(link.href || link.getAttribute('href')))
      .filter(Boolean));
    const summary = reportRoot.querySelector('#report-results-summary');
    if (summary) {
      summary.textContent = `Результатов в отчёте: ${cards.length}; в основном списке: ${visibleCards.length}; скрыто ChatGPT: ${hiddenCards.length}; уникальных ссылок: ${uniqueLinks.size}.`;
    }
    const hiddenSummary = reportRoot.querySelector('#hidden-results-summary');
    if (hiddenSummary) hiddenSummary.textContent = `Показать скрытые результаты ChatGPT (${hiddenCards.length})`;
    const hiddenSection = reportRoot.querySelector('#hidden-results-section');
    if (!hiddenCards.length && hiddenSection) hiddenSection.remove();
  }

  function updateDomainFilterStatistics() {
    const summary = reportRoot.querySelector('#domain-filter-stats');
    if (!summary) return;
    const domainsCount = Number(summary.getAttribute('data-excluded-domains') || 0);
    const uniqueCount = Number(summary.getAttribute('data-excluded-unique-links') || 0) + dynamicExcludedUniqueLinks;
    const entriesCount = Number(summary.getAttribute('data-excluded-result-entries') || 0) + dynamicExcludedResultEntries;
    summary.textContent = `применено доменов: ${domainsCount}; исключено уникальных ссылок: ${uniqueCount} (удалено вхождений: ${entriesCount}). Адреса исключённых ссылок не сохраняются в отчёте.`;
  }

  function updateGotoSummary() {
    const summary = reportRoot.querySelector('#google-goto-summary');
    if (!summary) return;
    const pending = retryStates.size;
    const parts = [`Ссылки Google /goto: разрешено ${initialResolved + restoredCount + resolvedThisTab} из ${Math.max(totalTokens, initialResolved + restoredCount + resolvedThisTab + pending)}`];
    if (pending) parts.push(`в очереди фоновой проверки осталось ${pending}`);
    if (failedAttempts) parts.push(`неудачных попыток ${failedAttempts}; повторные проверки продолжаются с паузой до 60 секунд на ссылку`);
    if (dynamicExcludedResultEntries) parts.push(`удалено по фильтру доменов ${dynamicExcludedResultEntries}`);
    summary.textContent = `${parts.join('; ')}.`;
  }

  function applyResolvedDestination(source, destination, excluded) {
    const grouped = groupLinksBySource();
    const links = grouped.get(source) || [];
    if (!links.length) return false;
    const cards = new Set(links
      .map((link) => link.closest('article.result[data-report-result-card="true"]'))
      .filter(Boolean));

    if (excluded && cards.size) {
      for (const card of cards) {
        card.remove();
        dynamicExcludedResultEntries++;
      }
      const key = normalizeUniqueUrl(destination);
      if (key && !dynamicExcludedKeys.has(key)) {
        dynamicExcludedKeys.add(key);
        dynamicExcludedUniqueLinks++;
      }
    } else {
      for (const link of links) {
        link.href = destination;
        if (link.getAttribute('data-google-goto-display') === 'true') link.textContent = destination;
        link.removeAttribute('data-google-goto-source');
        link.removeAttribute('data-google-goto-display');
      }
    }
    updateReportStatistics();
    updateDomainFilterStatistics();
    return true;
  }

  function isSafeDestination(value) {
    try {
      const parsed = new URL(String(value || ''));
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        && !(/(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) && /^\/(goto|url|aclk)(\/|\?|$)/i.test(parsed.pathname));
    } catch (_) {
      return false;
    }
  }

  function requestDestination(source) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'RESOLVE_GOOGLE_GOTO_URL', url: source }, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError || !response || !response.ok || !isSafeDestination(response.url)) {
            resolve('');
            return;
          }
          try { resolve(new URL(response.url).href); }
          catch (_) { resolve(''); }
        });
      } catch (_) {
        resolve('');
      }
    });
  }

  function scheduleNextAttempt() {
    if (requestInProgress || !retryStates.size) return;
    let nextAt = Infinity;
    for (const state of retryStates.values()) {
      nextAt = Math.min(nextAt, Math.max(state.nextAttemptAt, nextRequestAllowedAt));
    }
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void attemptNextSource();
    }, Math.max(0, nextAt - Date.now()));
  }

  async function persistResolution(source, destination, excluded) {
    try {
      const result = await GRMReportStorage.saveResolution(reportId, source, destination, excluded);
      if (!result.saved) {
        const reason = result.reason === 'report-limit'
          ? 'Достигнут лимит автосохранения для этого отчёта. Нажмите «Экспорт в HTML», чтобы сохранить полный текущий результат.'
          : 'Автосохранение недоступно для этого отчёта. Используйте экспорт HTML.';
        setStatus(reason, 'warning');
        return;
      }
      savedCount = result.count;
      savedBytes = result.bytes;
      setStatus(`Автосохранение включено: сохранено обработанных ссылок ${savedCount}. Данные хранятся локально и автоматически очищаются по лимиту.`, 'normal');
    } catch (error) {
      setStatus(`Не удалось сохранить ссылку автоматически: ${error?.message || String(error)}. Текущий отчёт можно экспортировать в HTML.`, 'warning');
    }
  }

  async function attemptNextSource() {
    if (requestInProgress || !retryStates.size) return;
    const now = Date.now();
    let selectedSource = '';
    let selectedState = null;
    let selectedAt = Infinity;
    for (const [source, state] of retryStates) {
      const availableAt = Math.max(state.nextAttemptAt, nextRequestAllowedAt);
      if (availableAt < selectedAt) {
        selectedAt = availableAt;
        selectedSource = source;
        selectedState = state;
      }
    }
    if (!selectedState || selectedAt > now) {
      scheduleNextAttempt();
      return;
    }

    requestInProgress = true;
    selectedState.attempts++;
    try {
      const destination = await requestDestination(selectedSource);
      if (destination) {
        retryStates.delete(selectedSource);
        const excluded = isExcludedDestination(destination);
        applyResolvedDestination(selectedSource, destination, excluded);
        resolvedThisTab++;
        await persistResolution(selectedSource, destination, excluded);
      } else {
        failedAttempts++;
        const exponent = Math.min(selectedState.attempts - 1, 5);
        selectedState.nextAttemptAt = Date.now() + Math.min(MAX_RETRY_DELAY_MS, INITIAL_RETRY_DELAY_MS * (2 ** exponent));
      }
    } catch (_) {
      failedAttempts++;
      const exponent = Math.min(selectedState.attempts - 1, 5);
      selectedState.nextAttemptAt = Date.now() + Math.min(MAX_RETRY_DELAY_MS, INITIAL_RETRY_DELAY_MS * (2 ** exponent));
    } finally {
      requestInProgress = false;
      nextRequestAllowedAt = Date.now() + MIN_REQUEST_INTERVAL_MS;
      updateGotoSummary();
      scheduleNextAttempt();
    }
  }

  function buildExportHtml() {
    const language = sourceDocument.documentElement.getAttribute('lang') || 'ru';
    const headParts = Array.from(sourceDocument.head.children)
      .filter((element) => element.tagName.toLowerCase() !== 'script')
      .map((element) => element.outerHTML);
    const scriptParts = originalScripts.map((script) => script.outerHTML);
    const bodyMarkup = reportRoot.innerHTML;
    return `<!doctype html>\n<html lang="${language}"><head>${headParts.join('\n')}</head><body>${bodyMarkup}\n${scriptParts.join('\n')}</body></html>`;
  }

  function exportHtml() {
    if (!sourceDocument || !reportRecord) return;
    try {
      const blob = new Blob([buildExportHtml()], { type: 'text/html;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `google-report-${timestamp}.html`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      setStatus(`HTML экспортирован. Автосохранено ссылок: ${savedCount}.`, 'normal');
    } catch (error) {
      setStatus(`Не удалось экспортировать HTML: ${error?.message || String(error)}`, 'error');
    }
  }

  function mountReport(html) {
    sourceDocument = new DOMParser().parseFromString(html, 'text/html');
    if (!sourceDocument || !sourceDocument.body || sourceDocument.querySelector('parsererror')) {
      throw new Error('Не удалось прочитать HTML отчёта.');
    }
    document.title = sourceDocument.title || 'Отчёт Google Region Monitor';
    originalScripts = Array.from(sourceDocument.querySelectorAll('script'));
    for (const element of Array.from(sourceDocument.head.children)) {
      if (element.tagName.toLowerCase() === 'script') continue;
      if (element.tagName.toLowerCase() === 'title') continue;
      document.head.append(document.importNode(element, true));
    }
    reportRoot.replaceChildren();
    for (const node of Array.from(sourceDocument.body.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE && node.tagName.toLowerCase() === 'script') continue;
      reportRoot.append(document.importNode(node, true));
    }
    try {
      excludedDomains = JSON.parse(sourceDocument.querySelector('meta[name="google-region-monitor:excluded-domains"]')?.getAttribute('content') || '[]');
      if (!Array.isArray(excludedDomains)) excludedDomains = [];
    } catch (_) {
      excludedDomains = [];
    }
    initialResolved = Number(sourceDocument.querySelector('meta[name="google-region-monitor:goto-resolved"]')?.getAttribute('content') || 0);
    totalTokens = Number(sourceDocument.querySelector('meta[name="google-region-monitor:goto-total"]')?.getAttribute('content') || 0);
  }

  async function initialize() {
    if (!reportId) {
      showError('В адресе вкладки отсутствует идентификатор отчёта. Сформируйте отчёт заново.');
      return;
    }
    if (!globalThis.GRMReportStorage) {
      showError('Модуль локального хранилища не загрузился. Перезагрузите расширение и сформируйте отчёт заново.');
      return;
    }

    try {
      await GRMReportStorage.cleanup();
      reportRecord = await GRMReportStorage.getReport(reportId);
      if (!reportRecord) {
        showError('Этот отчёт больше не найден в локальном хранилище. Возможно, он был автоматически очищен по сроку хранения или лимиту памяти. Сформируйте отчёт заново.');
        return;
      }
      mountReport(reportRecord.html);
      const savedResolutions = await GRMReportStorage.getResolutions(reportId);
      for (const item of savedResolutions) {
        if (applyResolvedDestination(item.source, item.destination, Boolean(item.excluded))) {
          restoredCount++;
          savedCount++;
          savedBytes += Number(item.sizeBytes) || 0;
        }
      }

      const linksBySource = groupLinksBySource();
      for (const source of linksBySource.keys()) {
        retryStates.set(source, { attempts: 0, nextAttemptAt: Date.now() });
      }
      updateReportStatistics();
      updateDomainFilterStatistics();
      updateGotoSummary();
      setStatus(`Автосохранение включено: ранее сохранено ссылок ${savedCount}. Новые обработанные ссылки будут сохраняться автоматически.`, 'normal');
      void attemptNextSource();
    } catch (error) {
      showError(`Не удалось открыть отчёт: ${error?.message || String(error)}`);
    }
  }

  exportButton.addEventListener('click', exportHtml);
  void initialize();
})();
