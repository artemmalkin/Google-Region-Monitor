'use strict';

const resultId = new URLSearchParams(location.search).get('id') || '';
const $ = (id) => document.getElementById(id);

function renderRegionalityResult(result) {
  if (!result) {
    $('stage').textContent = 'Результат не найден. Возможно, он был удалён из локальной истории.';
    $('spinner').hidden = true;
    return;
  }

  const target = $('target-url');
  target.textContent = result.title ? `${result.title}\n${result.url || ''}` : (result.url || 'Адрес не указан');
  $('stage').textContent = result.stage || (result.status === 'complete' ? 'Проверка завершена.' : 'Проверка выполняется…');
  $('spinner').hidden = result.status !== 'running';

  const answerSection = $('answer-section');
  answerSection.hidden = !result.answer;
  $('answer').textContent = result.answer || '';

  const sourceList = $('sources');
  sourceList.replaceChildren();
  for (const source of Array.isArray(result.sources) ? result.sources : []) {
    try {
      const url = new URL(source.url);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = source.label || url.hostname;
      item.append(link);
      sourceList.append(item);
    } catch (_) { /* Ignore malformed AI-provided URLs. */ }
  }
  $('sources-section').hidden = sourceList.childElementCount === 0;

  $('error').textContent = result.error || '';
  $('error-section').hidden = !result.error;

  const context = result.pageContext;
  if (context) {
    const details = [
      context.title ? `Заголовок: ${context.title}` : '',
      context.siteName ? `Сайт: ${context.siteName}` : '',
      context.description ? `Описание: ${context.description}` : '',
      context.platform ? `Платформа: ${context.platform}` : '',
      context.scrapeHttpCode ? `HTTP сайта: ${context.scrapeHttpCode}` : '',
      context.aiLayout ? `Тип ответа Google: ${context.aiLayout}` : '',
      context.excerpt ? `Фрагмент страницы: ${context.excerpt}` : ''
    ].filter(Boolean).join('\n\n');
    $('details').textContent = details;
    $('details-section').hidden = !details;
  }
}

async function loadRegionalityResult() {
  if (!resultId) {
    renderRegionalityResult(null);
    return;
  }
  const stored = await chrome.storage.local.get({ mediaRegionalityCheckResults: {} });
  const result = stored.mediaRegionalityCheckResults?.[resultId];
  renderRegionalityResult(result);
}

loadRegionalityResult().catch((error) => {
  $('spinner').hidden = true;
  $('stage').textContent = 'Не удалось прочитать локальный результат проверки.';
  $('error').textContent = error?.message || String(error);
  $('error-section').hidden = false;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.mediaRegionalityCheckResults) {
    loadRegionalityResult().catch((error) => console.warn('Не удалось обновить результат:', error));
  }
});
