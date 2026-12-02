# Обновления Google Region Monitor — v1.12.0

## 1.12.0 — параллельный Google Search API + Scrape и гибкая политика режимов

- Добавлен режим `2captcha+scrape`: для каждого запроса параллельно выполняются Google Search API и 2Captcha Scrape. Результаты сводятся в единый отчёт, URL дедуплицируются, а происхождение каждой ссылки помечается.
- Лимит `twoCaptchaMaxConcurrentTasks` общий для API и Scrape: он ограничивает суммарное число активных заданий обоих источников.
- Добавлены параметры `searchModePolicy`, `availableSearchModes`, `defaultSearchMode` и `fixedSearchMode`. Можно ограничить список доступных режимов или зафиксировать один режим без возможности локального переключения.
- Сохранена совместимость со старым `searchBackend`; старое поле по-прежнему принудительно фиксирует режим, если новые поля политики не используются.
- README содержит справочник настроек и примеры конфигураций; добавлены `config/release-settings.example.json` и `config/release-settings.schema.json`.

## 1.11.1 — корректная обработка Google /goto в белом списке доменов

- Белый список больше не удаляет неразрешённые ссылки Google `/goto` только из-за отсутствия конечного домена. При наличии `siteUrlHint` проверяется подсказка Google; без неё проверка откладывается до получения конечного URL.
- После разрешения ссылки фильтры применяются повторно; исключающие домены имеют приоритет над разрешёнными.

## 1.11.0 — объединённый Web + News и настройка AI Overview

- Добавлен режим `Web + News`: для каждого поискового выражения расширение запускает два отдельных задания Google Search API — стандартную веб-выдачу и Google News (`udm=12`) — и объединяет их результаты в одну страницу одного HTML-отчёта.
- В карточках результатов указано, из какого метода пришла ссылка (`Web` или `News`); издатель и время публикации новостей сохраняются. Ответ AI Overview и его источники остаются частью Web-результатов.
- Переключатель `with_ai` действует на задание Web как в режиме `Web`, так и в `Web + News`; к News и отдельному AI Mode (`udm=50`) он не применяется. По умолчанию расширение включает сбор AI Overview (`with_ai=true`), с возможностью выключить его.
- В `GRM-SETTINGS` для `twoCaptchaGoogleSearchType` разрешено значение `web_news`; параметр `twoCaptchaGoogleSearchWithAi` централизованно фиксирует состояние `with_ai`. Если соответствующий ключ присутствует в Release, элемент интерфейса блокируется; удаление ключа возвращает локальное управление.
- В режиме `Web + News` создаются два платных API-задания на поисковое выражение (по одному на метод); статистика стоимости учитывает оба `response_id`.

## 1.11.0 — проверка региональности СМИ и аудитории профилей через Google AI

- Добавлено контекстное меню Chrome «Проверить региональность СМИ / аудиторию профиля», доступное по правому клику на любой HTTP/HTTPS-странице.
- Проверка загружает страницу через 2Captcha Scrape, извлекает заголовок, метаописание и короткий текстовый фрагмент, затем передаёт контекст в Google Search API с AI Mode (`udm=50`). Задания запускаются через асинхронный API `/tasks/request` и отслеживаются по `response_id` через `/tasks/result`, чтобы не держать синхронный HTTP-запрос открытым.
- Для СМИ Google AI определяет предполагаемую страну редакции и целевой рынок отдельно; для профилей соцсетей — платформу, язык, тематику и вероятную географию аудитории. В результате отображаются объяснение и ссылки на источники.
- Используется сохранённый локально API-ключ 2Captcha. Если его нет, результат покажет, где его добавить. Ключ и секретные URL-параметры страницы не отправляются в GitHub; очевидные токены/сессии удаляются перед внешним запросом.
- Добавлена удалённая настройка `mediaRegionalityCheckEnabled` в `GRM-SETTINGS`. Значение `false` удаляет пункт контекстного меню; значение `true` включает его. Если ключ отсутствует или блок `GRM-SETTINGS` снят, функция доступна по умолчанию. Служебная проверка Release выполняется при запуске и затем каждый час.
- Добавлена отдельная вкладка результата с состояниями выполнения, выводом Google AI, ссылками на источники и извлечёнными метаданными страницы.
- Проверка является оценкой по открытым данным: география подписчиков соцсети не равна фактической аналитике аккаунта; при недостатке источников Google AI должен указывать низкую уверенность или невозможность достоверного вывода.


## 1.11.0 — настройки News и AI в 2Captcha Google Search API

- Добавлен выбор обычной веб-выдачи, Google News (`udm=12`) и AI Mode (`udm=50`).
- Для веб-выдачи добавлен переключатель `with_ai` для AI Overview; в объединённом режиме Web + News он применяется только к веб-заданию, а AI Mode остаётся отдельным типом поиска. Ответ Google AI и его источники отображаются в HTML-отчёте.
- News-результаты извлекаются из `groups.news`; в отчёте сохраняются издатель и время публикации.
- Настройки `twoCaptchaGoogleSearchType` и `twoCaptchaGoogleSearchWithAi` доступны в JSON-блоке `GRM-SETTINGS` и блокируют соответствующие элементы в интерфейсе.
- `filter=0` (как и `num`) не поддерживается Google Search API от 2Captcha. Этот параметр остаётся в URL для браузерного режима и 2Captcha Scrape.

## 1.10.9 — разрешённые домены в настройках профилей

- Рядом со списком исключаемых сайтов добавлен список разрешённых доменов (`allowedDomains`). Если список заполнен, в итоговом отчёте остаются только домены, поддомены и доменные зоны, совпадающие с указанными правилами, например `.ar` или `.com`.
- Исключаемые домены имеют приоритет над разрешёнными. Пустой список разрешённых доменов не ограничивает результаты.
- Настройка поддерживается при редактировании, импорте и экспорте профилей, а также при синхронизации стандартных профилей через GitHub.
- Фильтр применяется к обычным и скрытым результатам ChatGPT, а также к конечным адресам Google `/goto`, разрешившимся после открытия HTML-отчёта.

## 1.10.8 — общие настройки мониторинга через GitHub Release

- Добавлен быстрый пользовательский запрос в мониторинге: пользователь может сформировать отдельный отчёт с региональными и поисковыми настройками выбранного профиля, не меняя и не сохраняя его список запросов. Одноразовый режим отмечается в HTML-отчёте.
- Добавлен централизованный JSON-блок `GRM-SETTINGS` в описании последнего GitHub Release. Через него сопровождающий может задавать источник выдачи, период поиска, число страниц, интервал запросов Google, параллельность 2Captcha и настройки регионального фильтра ChatGPT.
- При успешной загрузке Release настройки применяются всем пользователям; управляемые поля блокируются в интерфейсе и сопровождаются пояснением.
- Удаление отдельных параметров снимает централизованное управление ими, а удаление всего блока возвращает локальные настройки.
- API-ключ 2Captcha не входит в допустимую схему и остаётся локальным. Некорректный блок не меняет ранее применённую конфигурацию.
- В 2Captcha Scrape увеличено ожидание результата асинхронного задания с 2 до 4 минут; отдельный сетевой таймаут составляет 45 секунд при создании задания и 20 секунд при опросе результата.
- Временные ошибки загрузки целевой страницы (сетевая ошибка/HTTP 408 или 5xx) повторяются до двух раз после завершения предыдущего задания; ошибки опроса результата повторяются до восьми раз без создания нового задания и без потери `response_id`.
- Диагностический лог и отчёт сохраняют все `response_id` повторных попыток; ошибки HTTP 403/429 по-прежнему считаются ограничением Google и не обходятся автоматическими повторами.

## 1.10.7 — исправления списка языков результатов Google

- Список доступных языков фильтра результатов (`lr`) отсортирован по русским названиям; испанский теперь находится на своём месте по алфавиту и не теряется в техническом порядке кодов.
- Исправлены подписи базовых кодов, отсутствующих в интерфейсном списке `hl`: `pt` отображается как «Португальский».
- Сохранено сопоставление региональных интерфейсных тегов с базовыми фильтрами результатов, включая `es-419` → `lang_es` и `pt-BR`/`pt-PT` → `lang_pt`.
- Проверен профиль Мексики (`hl=es-419`, `gl=MX`, `lr=lang_es|lang_en`).
- Добавлены проверки доступности испанского, корректной подписи португальского, сортировки списка и формирования языкового фильтра.

## 1.10.6 — форматирование Release и оповещения в мониторинге

- Описание последнего GitHub Release отображается с поддержкой Markdown: заголовки, абзацы, маркированные и нумерованные списки, выделение, ссылки, цитаты, таблицы и блоки кода. Используется тот же рендерер, что и для истории установленной версии.
- Добавлен отдельный блок «Оповещения» на вкладке «Мониторинг». Сообщения извлекаются из описания последнего GitHub Release по маркерам `GRM-ANNOUNCEMENT` и не смешиваются со списком изменений.
- Поддерживаются типы оповещений `info`, `warning`, `success` и `critical`; при запуске боковой панели оповещения обновляются вместе с проверкой GitHub Release, также можно обновить их вручную.
- Markdown из GitHub отображается через создание безопасных DOM-элементов; HTML из описания Release не вставляется в интерфейс.

## 1.10.5 — проверка лимита памяти после каждой записи

- Общий бюджет IndexedDB контролируется после каждой успешно сохранённой ссылки, чтобы ограничить рост хранилища во время длительной обработки.

## 1.10.4 — автоматическое открытие отчёта и ограниченное локальное автосохранение

- После завершения сбора отчёт открывается в отдельной вкладке расширения вместо автоматического скачивания файла.
- Добавлена отдельная кнопка «Экспорт в HTML» на вкладке отчёта; файл формируется из текущего DOM с уже обработанными ссылками.
- Конечные адреса Google `/goto` автоматически сохраняются по мере обработки в отдельном IndexedDB-хранилище и применяются при повторном открытии отчёта.
- Данные отчётов не записываются в `chrome.storage.local`; заданы жёсткие ограничения: 6 отчётов, 30 МБ общего объёма, 8 МБ HTML и 2 МБ разрешённых ссылок на отчёт, срок хранения 21 день.
- Удалены из интерфейса выбор файла и отдельная кнопка включения автосохранения.

## 1.10.3 — восстановлены фильтры результатов для тайского и вьетнамского языков

- Повторно проверен отдельный перечень кодов фильтра результатов `lr`.
- Добавлены `lang_th` (тайский) и `lang_vi` (вьетнамский) для обычной выдачи Google Search; соответствующие профили теперь могут ограничивать результаты этими языками.
- `bn` (бенгальский) и `ms` (малайский) поддерживаются как языки интерфейса `hl`, но не включены в `lr`, поскольку подтверждения их поддержки в фильтре результатов недостаточно.
- Если среди выбранных языков есть неподтверждённый код, `lr` по-прежнему целиком пропускается, чтобы не исключать часть целевых языков.
- Добавлены регрессионные проверки передачи `lang_vi`/`lang_th` и пропуска `lr` для `bn`/`ms`.


## 1.10.2 — региональные языки Google и корректная передача языковых фильтров

- Список языков интерфейса Google (`hl`) расширен до объединения двух опубликованных Google таблиц; добавлены редкие языки и региональные варианты, включая `es-419`, `fr-CA`, `en-GB`, `pt-BR`, `pt-PT` и `sr-Latn`.
- Разделены языки интерфейса (`hl`) и фильтра результатов (`lr`); выпадающий список `lr` ограничен кодами, опубликованными Google.
- Добавлено преобразование региональных интерфейсных тегов в общий код `lr`, когда такой код существует.
- Если профиль содержит хотя бы один язык без документированного значения `lr` (например, `vi`, `bn`, `ms` или `th`), языковой фильтр целиком опускается. Это предотвращает частичное исключение выбранных языков; исходные настройки профиля сохраняются, а причина показывается в журнале и отчёте.
- Для Мексики используется `hl=es-419` вместе с `gl=MX` и `lr=lang_es|lang_en`.
- Обновлён встроенный каталог из актуального пользовательского JSON: 19 профилей, все поисковые группы, запросы и исключения сохранены.
- Добавлены проверки кодов языков и фактически формируемого параметра `lr`.

## 1.10.1 — fix false CAPTCHA detection in Scrape HTML

- Fixed a false positive: generic Google page scripts (`hasCaptchaSupport=true`, shared `/sorry/index` handlers) are no longer treated as an actual CAPTCHA page.
- CAPTCHA detection now examines visible body text after removing scripts/styles and checks concrete challenge elements/forms.
- Validated against a real 2Captcha response: HTTP 200 with an ordinary Google SERP containing seven organic result headings. The previous detector stopped before page 2 and page 3.

## 1.10.0 — page-by-page 2Captcha Scrape mode

- Added a separate **2Captcha Scrape (HTML)** monitoring backend. The existing `google_search` backend remains available for side-by-side comparison.
- Each selected Google results page is fetched with one `task_type: "scrape"` task using `data_format: "raw"` and `format: "json"`; the extension parses the returned `body` HTML locally.
- Pagination uses ordinary Google offsets: no `start` for page 1, then `start=10`, `start=20`, and so on. Profile language/region, time filter, and `filter=0` stay in the Google URL.
- Added extraction of organic result titles, links, and snippets from each HTML page. Successfully fetched empty pages are retained in the report; failed pages are reported as missing.
- Further tasks stop when Google returns a CAPTCHA/automated-traffic page or target HTTP 403/429.
- API exchange logging records each Scrape request and raw response while redacting the API key and Authorization header.

## 1.9.9 — enforce profile domain exclusions after background URL resolution

- Embed the normalized excluded-domain list in every generated HTML report so background Google `/goto` resolution applies the same profile rules after opening.
- Remove a resolved result card when the final hostname matches an excluded domain or any of its subdomains. This also applies to the ChatGPT hidden-results section.
- Support leading-dot public suffix rules (for example, `.ru` and `.vn`) in the same profile field; ordinary domain rules continue to match the domain and its subdomains.
- Recalculate report totals, visible/hidden result counts, unique-link totals, and profile-domain exclusion counters immediately after removal.
- Save the updated HTML and its revised statistics through the report's existing explicit autosave permission.
- Keep unresolved `/goto` destinations in a persistent retry queue for as long as the report tab remains open. Run only one resolver request at a time, wait at least 2.5 seconds between requests, and apply per-link exponential backoff from 15 seconds up to 60 seconds with no retry-count limit. Save each successfully resolved URL through the existing report autosave permission.

## 1.9.8 — refreshed bundled standard profiles

- Replaced the bundled standard-profile catalog with the supplied current snapshot dated 28 November 2026.
- Kept all 19 profile IDs; refreshed the interface language and search groups/queries for Vietnam.
- Preserved v1.9.7 programmatic domain exclusions at report-assembly time; no exclusion operators are added to Google queries.

## 1.9.7 — profile domain exclusions during report assembly

- Added a per-profile list of excluded website domains (one per line or comma-separated), preserved through profile editing, export, and import.
- After Google results are collected and Google `/goto` links are resolved, matching results are removed programmatically from the report data. No `-site:` or other exclusion operator is added to Google queries.
- Exclusions match the configured domain and all its subdomains. Removed links are not added to ChatGPT's expandable hidden-results section or included in the final HTML; the report shows counts only.
- The setting is supported by user profiles and published standard profiles. Existing profiles without the field continue to work unchanged.

## 1.9.6 — configurable parallel 2Captcha tasks

- Added a persisted global 2Captcha task concurrency setting (1–10, default 3).
- Google Search API queries run concurrently; Scrape page and query tasks run concurrently while sharing the same global ceiling. Output order remains stable.
- Scrape task creation now uses asynchronous `/tasks/request` and retrieves the result by `response_id`.
- HTTP 503 task creation retries only after `Retry-After` confirms the task was not created. Safe polling retries use backoff; ambiguous POST network failures are not retried to avoid billable duplicates.
- Added regression tests for the concurrency ceiling, 503 retries, and stable output ordering.


## 1.9.5 — custom date range for Google search

- Added a custom date-range option beside the existing relative periods (hour, 24 hours, week, month, year, and all time).
- The start and end dates are sent to Google through the `tbs=cdr:1,cd_min:...,cd_max:...` filter.
- The end date is included in the selected calendar range. Invalid dates and reversed ranges are rejected before report generation.
- The selected range is applied consistently to browser search, 2Captcha Google Search API, 2Captcha Scrape, standalone query links, and every paginated Google URL.
- HTML reports show the exact selected dates and retain them in machine-readable metadata fields.
- Automated tests cover the generated Google filter and invalid date ranges.

## 1.9.4 — prefer direct 2Captcha/HTML URLs before Google redirects

- Before requesting a Google `/goto` URL, inspects structured 2Captcha result fields for an ordinary HTTP(S) destination (`url`, `link`, `target_url`, `destination_url`, `original_url`, `final_url`, `resolved_url`, and supported variants).
- Inspects Google HTML `href` and destination attributes (`data-url`, `data-href`, `data-dest-url`, `data-target-url`, `data-original-url`, `data-lpage`), plus absolute URLs embedded in `ping`. Opaque `CAES...` values are never treated as relative Google URLs.
- Merges structured and HTML results without discarding richer HTML metadata when titles match; a direct HTML target can replace a Google `/goto` wrapper.
- Uses Google `/goto` resolution only as a fallback. A visible domain from the Google breadcrumb is retained as a separate hint, never represented as the exact article URL.
- Report statistics distinguish direct URLs from JSON, direct URLs from HTML, Google redirect resolutions, unresolved links, and unresolved links with a domain hint.
- Automated tests: 38/38 passed. Live browser resolution against Google was not run as part of this package build.

## 1.9.3 — improve Google /goto resolution

- Reads the raw HTTP `Location` header through `webRequest.onHeadersReceived`, including responses that carry `Location` without a standard 3xx redirect status.
- Keeps `onBeforeRedirect` as a second capture path.
- Both listeners are scoped to `https://www.google.com/goto*`; destination URLs still pass HTTP(S) validation and nested Google redirect wrappers are rejected.
- Increases the response timeout to 12 seconds. URLs remain unresolved when Google does not provide a destination or rejects the request; 100% resolution cannot be guaranteed.

## 1.9.2 — resolve Google /goto result links

- Detects new `https://www.google.com/goto?url=...` organic result links.
- Resolves each unique token using a GET request with manual redirect handling and reads the destination from the HTTP `Location` header. The destination site itself is not loaded.
- Direct URLs are applied before ChatGPT region filtering and HTML report generation, including hidden-result entries.
- Unresolved tokens remain unchanged and are counted in the report/log instead of being guessed from display breadcrumbs.
- Adds the `webRequest` permission and observes only `https://www.google.com/goto*` redirects.

## 1.9.1 — release cleanup, one-task Google Search pagination, and billing statistics

- Removed the embedded manual 2Captcha developer console, its controls, styles, scripts, test file, and the now-unused clipboard permission. Normal monitoring, API-key storage, and API-log export remain available.
- Each `google_search` query now creates one Scraper API task with `page_num` equal to the selected page count (1–10). Multi-page HTML is returned in the same response using `with_html: true`; no separate offset task is created for each page.
- The standalone `scrape` backend is unchanged: it still creates one `task_type: "scrape"` task for each selected Google page.
- The explicit statistics refresh now loads `getBalance` and `task_history` for both `google_search` and `scrape`. Average cost uses completed `done` records and their `price` for the selected backend; last-report cost is reconciled using the report's saved response IDs.
- Task history is not requested automatically. The internal `x-debug.price` value is not used for billing calculations.

## 1.9.8 — corrected 2Captcha offset range

- Page 1 uses the base URL with `page_num=1`; page 2 uses the documented `start=10` mode without `page_num`.
- Pages 3 onward use `start=20` and `page_num=max(2, N-2)`, following the documented `start=20, page_num=2` example.
- For a 3-page selection, the API can return pages 3 and 4; page 4 is intentionally excluded from the final report.
- Removed the previous `start=20` + `page_num=1` request pattern that returned `no_results` in the v1.9.7 diagnostic log.
- A multi-page query uses no more than three sequential API tasks. Automatic balance/history requests remain disabled.

## 1.9.7 — initial offset pagination

- Page 1 used the base URL with `page_num=1`; page 2 used `start=10` without `page_num`; pages 3–N used `start=20` with `page_num=N-2`.
- Requests ran sequentially with a 750 ms pause; a 3–10-page query used up to three API tasks.
- Absolute `page_position.page` numbering was preserved and missing pages were reported rather than fabricated.

## Earlier 1.9.6 — one-task pagination implementation

- A single `google_search` task requested the selected range with `page_num` and `with_html: true`.
- HTML-derived organic results were merged with structured results, and pages missing from the API response were reported rather than invented.
- The API exchange log retained response bodies and HTML while redacting credentials.

## 1.9.5

- Added a post-run **Download 2Captcha API log** button. It exports a JSON trace of every API request and response, including polling requests, HTTP status, useful response headers, raw response bodies, and network errors.
- The trace is retained locally in memory for the most recent run; downloading it performs no new API requests.
- API keys and Authorization values are redacted before logging and export. The log includes search queries and result payloads, so review it before publishing publicly.
- The button is shown after a 2Captcha report or a failed 2Captcha run whenever diagnostic events are available.

## 1.9.4

- Multi-page 2Captcha search uses the documented `pages` parameter for the initial combined request.
- If the combined response omits pages, only the missing offsets are fetched with separate `start=10`, `start=20`, etc. requests; the per-page fallback omits the `pages` parameter as recommended by 2Captcha.
- Missing-page requests run sequentially with a 500 ms pause; pages already received are never requested again.
- If `/tasks/sync` returns `408`/`pending`, the extension retrieves the same task using `response_id` at a 3-second interval instead of creating a duplicate task.
- The monitoring log reports the number of API tasks and collected pages per query.
- Removed the redundant log text about balance/history requests. Automatic balance and task-history requests remain disabled.

## 1.9.3

- Для многостраничного поиска 2Captcha используется документированный параметр `page_num` (1–10); из поискового URL перед отправкой удаляются неподдерживаемые `num` и `filter`, а также `start`.
- Результаты группируются по `page_position.page`; если поле отсутствует, номер страницы вычисляется по абсолютному `position`.
- Мониторинг больше не запрашивает баланс и историю расходов до/после отчёта. При открытии расширения и сохранении ключа автоматические запросы статистики также не выполняются.
- HTML-отчёт больше не содержит баланс, оценку оставшихся заданий или статистику стоимости.
- Кнопка «Обновить баланс» выполняет один отдельный запрос `getBalance`; история задач не запрашивается. Средняя цена и последний подтверждённый расход остаются только в локальном кеше.

## 1.9.0

- Из расширения убрана работа через Google Preferences: язык интерфейса (`hl`), страна (`gl`) и фильтр языка результатов (`lr`) теперь передаются прямо в ссылке поиска — так же, как в кликабельных запросах вкладки «Мониторинг».
- Удалены кнопки «Считать текущие», «Открыть Google Preferences», «Применить профиль в Google» и «Вернуть русский профиль», а также автоматическое переключение настроек Google при выборе профиля и перед/после мониторинга.
- Настройка профиля без кодов: страна и язык интерфейса выбираются из списков по названиям, языки фильтрации результатов добавляются и убираются кнопками-«чипами». Коды подставляются автоматически; формат хранения профилей и стандартные профили GitHub не изменились.
- Выбор домена Google (например, `google.co.id`) намеренно не добавлен: Google с 2017 года определяет страну по местоположению и параметру `gl`, а страновые домены с 2025 года перенаправляет на `google.com`, поэтому выдача от домена не становится более местной.


## 1.8.5

- В разделе «Мониторинг» каждый текст запроса открывается в новой вкладке Google по прямой ссылке; формирование отчёта не запускается.
- Прямая ссылка учитывает регион (`gl`), язык интерфейса (`hl`), языки результатов (`lr`) и выбранный период (`tbs`) текущего профиля.
- Открывается только первая страница результатов. Автоматический обход страниц и управление вкладкой мониторинга не задействуются.

## 1.8.4

- Исправлен номер версии расширения в `manifest.json`: теперь он совпадает с версией архива — `1.8.4`.
- Обновлены заголовки документации, чтобы установленная версия и сопровождающие файлы не расходились.
- Сохранены изменения синхронизации стандартных профилей из предыдущей сборки: принудительная загрузка с токеном использует GitHub Contents API вместо CDN-кэша.

## 1.8.3

- Исправлена загрузка стандартных профилей: `queryGroupsRevision` теперь сохраняется при нормализации GitHub JSON и записи в локальный кеш.
- После публикации изменённых групп поисковых запросов расширение распознаёт GitHub-версию как актуальную и больше не заменяет её группами из встроенного каталога.
- Добавлена проверка корректности `queryGroupsRevision` при синхронизации, чтобы повреждённая метаинформация не приводила к незаметной миграции профиля.


## 1.8.2

- В стандартных профилях запросы разделены на две обычные редактируемые группы данных: «Основные запросы» и «Росатом и его проекты». В коде мониторинга нет специальной логики для этих названий.
- В профилях Вьетнама, Индонезии и Китая сохранены дословно три старые поисковые строки Rosatom из исходного каталога v1.5.4.
- Добавлено `queryGroupsRevision: 2`: устаревшие сгруппированные GitHub-профили однократно обновляются до новой структуры, при этом сохраняются пользовательские дополнительные группы и строки.
- История установленной версии берётся только из точного раздела текущей версии в локальном `GITHUB_UPDATES.md`. Если запись версии отсутствует, расширение сообщает об этом, не показывая чужие изменения.
- Если описание GitHub Release пустое, история доступной версии сначала ищется в удалённом `GITHUB_UPDATES.md`, затем в локальном архиве с явной пометкой источника.

## 1.8.1

- The installed version shown in the panel is taken from `manifest.json`.
- The bundled installed-version changelog declares its own version and is rendered only when it matches the manifest version.
- A mismatch now shows a clear warning instead of displaying notes for one build under another build's version; the warning instructs users to replace the full unpacked folder from one ZIP archive.
- The remote release card uses the GitHub Release body when present. If the body is empty, it falls back to the exact version section in the packaged or remote `GITHUB_UPDATES.md`, clearly labelling the source. A download button is shown only when that release is newer than the installed extension.

## 1.8.0

- Added arbitrary `profileGroup` values to combine country profiles into user-named sets such as South Asia or Latin America. Both profile selectors group and alphabetize entries in the extension UI.
- Added editable `queryGroups` per profile. Group names and membership are profile data, not hard-coded categories.
- Removed company-specific query classification from the Monitoring UI.
- Standard profile display names and `profileGroup` can be overridden locally without creating a copy; optional GitHub publishing makes the metadata shared.
- Legacy flat `queries` arrays migrate into a neutral “Основные запросы” group. Explicit grouped GitHub profiles are authoritative during sync, so intentional group/query removals persist.
- Updated README, standard profile documentation and JSON schema.

## 1.7.0 (historical)

- Added a release notes panel and UI-level profile sorting.
- The previous version had a special company-specific query classification; it is replaced in 1.8.0 by user-managed named query groups.

# GitHub: профили и релизы расширения

## Версия 1.6.0 — страновые профили и оптимизация Google Search

- Каталог увеличен до 19 стран по двум методичкам; прежние профили Вьетнам, Индонезия и Китай сохранены, добавлено 16 новых.
- Близкие поисковые формулировки объединены через `OR`; отдельными остались самостоятельные тематические блоки и соцсети.
- Встроенный каталог из ZIP дополняет GitHub-каталог; при совпадающем ID поля GitHub имеют приоритет, а поисковые строки объединяются для миграции старых профилей без потери уникальных дополнительных запросов.
- Выпадающие списки стандартных и пользовательских профилей сортируются по алфавиту.

## 1. Подготовка репозитория

1. Создайте публичный репозиторий GitHub.
2. Загрузите в корень репозитория все файлы полного исходного архива.
3. Убедитесь, что существует `config/standard-profiles.json`.
4. Параметры проекта уже заданы в `github-config.js`: `artemmalkin/Google-Region-Monitor`, ветка `master`, путь `config/standard-profiles.json`. При необходимости измените их там до сборки.

## 2. Обновление стандартных профилей

Стандартные профили хранятся в `config/standard-profiles.json`. Отредактируйте массив `profiles` и сделайте commit/push. Пример одного элемента:

```json
{
  "id": "indonesia",
  "name": "Индонезия",
  "interfaceLang": "id",
  "resultLangs": "id, en",
  "region": "ID",
  "queries": [
    "rosatom",
    "\"rosatom\" AND \"rooppur\""
  ]
}
```

`id` должен быть уникальным в массиве. После commit расширения пользователей получат изменения:

- вручную — по кнопке **Проверить обновление** (она же проверяет GitHub Release);
- автоматически — примерно раз в 24 часа через Chrome Alarms и при запуске Chrome, если с предыдущей синхронизации прошло 24 часа.

Для загрузки используется публичный Raw URL `raw.githubusercontent.com`. При ошибке загрузки предыдущий стандартный список остаётся на месте. Локальные пользовательские профили не изменяются.

Подробная схема описана в [STANDARD_PROFILES.md](STANDARD_PROFILES.md), JSON Schema находится в `config/standard-profiles.schema.json`.

## 3. Добавление, редактирование и удаление стандартных профилей из расширения

Вставьте Fine-grained Personal Access Token с разрешением `Contents: Read and write` только для нужного репозитория.

- **Добавить мой профиль в GitHub** публикует выбранный пользовательский локальный профиль.
- **Сохранить изменения стандартного профиля в GitHub** обновляет стандартную запись с сохранением её постоянного `id`.
- Кнопка **×** рядом с выбором стандартного профиля удаляет его из `config/standard-profiles.json` после подтверждения.

Все три операции выполняются через GitHub Contents API и создают commit в настроенной ветке. Перед обновлением/удалением расширение читает актуальный файл и использует его SHA. При конфликте из-за параллельного commit действие завершается ошибкой без перезаписи более новой версии; нажмите «Проверить обновление» и повторите. После успешного commit расширение принудительно синхронизирует список.

Обычная кнопка «Сохранить профиль» по-прежнему создаёт локальную копию стандартного профиля и не изменяет общий список. Токен остаётся в локальном хранилище расширения и не попадает в экспорт профиля/конфигурации. Не коммитьте токен в GitHub и не передавайте его другим пользователям.

## 4. Публикация новой версии расширения

В `manifest.json` увеличьте номер `version`, отправьте коммит в GitHub и создайте соответствующий тег. Например:

```bash
git tag v1.4.0
git push origin v1.4.0
```

Workflow `.github/workflows/release.yml` проверит совпадение тега и `manifest.json`, соберёт `google-region-monitor.zip` и приложит архив к GitHub Release.

Расширение проверяет последний Release и предлагает скачать новый ZIP. У распакованной установки Chrome обновление файлов автоматически не устанавливается: после скачивания пользователь должен распаковать новую версию и перезагрузить расширение через `chrome://extensions`. Для штатного автообновления файлов расширения используйте Chrome Web Store.


## Настройки версии 1.3.0

Настройки репозитория задаются только в `github-config.js`: `owner`, `repository`, `branch`, `standardProfilesPath`. Не добавляйте Fine-grained token в этот файл. Токен задаётся пользователем в интерфейсе; кнопки добавления/обновления стандартного профиля появляются при заполненном токене. Ручная синхронизация стандартных профилей объединена с кнопкой «Проверить обновление».


## Изменения версии 1.4.0

Управление стандартными профилями теперь доступно прямо из панели: редактирование с отправкой commit в GitHub и удаление с подтверждением. Fine-grained token нужен для каждой операции записи.


## Изменения версии 1.4.1

Исправлено применение настроек Google Preferences: расширение нажимает на внутреннюю область элемента управления, ищет подтверждение по служебному действию Google, не зависит от текста кнопки на конкретном языке и применяет `hl` последним.


## v1.4.3

- Исправлено применение выбора запросов для отчёта: старт мониторинга больше не перерисовывает список чекбоксов и не сбрасывает выбор на «все».
- Добавлена кнопка «Остановить». Ожидание текущей незавершённой страницы отменяется, а HTML-отчёт скачивается по ранее собранным результатам.
- В отчёт добавлена отметка о ручной остановке и число выбранных/начатых запросов.
- В `github-config.js` заданы параметры репозитория `artemmalkin/Google-Region-Monitor`, ветка `master`.

## v1.4.2

- Google Preferences теперь всегда открывается и активируется на переднем плане перед применением настроек; скрытая временная вкладка больше не используется и не закрывается сразу после выполнения.
- Добавлена команда возврата к русскому профилю: `hl=ru`, `lr=lang_ru`, `gl=RU`.
- После завершения мониторинга русский профиль восстанавливается автоматически по умолчанию; автоматический возврат можно отключить флажком.


## Версия 1.4.4

Поисковые URL включают `filter=0`, чтобы Google показывал результаты, которые обычно исключаются как очень похожие на уже выведенные. Параметр принудительно сохраняется на всех страницах пагинации. Для обхода более чем одной страницы используется обычная пагинация; `num=100` не включён, так как его поддержка Google нестабильна.


## v1.4.6

- Перед экспортом отчёта проверяются уникальные ссылки через веб-версию ChatGPT. Каждый пакет обрабатывается в новом чате.
- В первой реализации v1.4.6 выполнялась попытка переключать режим размышления; в v1.4.7 этот самописный клик удалён в пользу неизменённого механизма из рабочего примера.
- Из отчёта удаляются только URL, для которых ChatGPT вернул ID из переданного пакета.
- При ошибке ChatGPT исходные результаты сохраняются, а отчёт явно показывает, что AI-фильтр не был применён.


## v1.4.7

- Региональный фильтр через ChatGPT стал опциональным и настраивается в боковой панели.
- Протокол ChatGPT и `chatgpt_content.js` восстановлены по рабочему примеру без изменений.
- Каждый пакет отправляется в отдельном новом чате через исходную `startNewChatGPTChat()`.
- Убран самописный выбор режима размышления с нестабильными селекторами; в приложенном примере такого переключателя ChatGPT нет.

## v1.5.0

- Переключатель «Размышление» распознаётся по актуальной структуре composer из предоставленной HTML-разметки ChatGPT: `form[data-chatgpt-composer]` и `[data-composer-trailing-controls]` с `button[aria-pressed]`; добавлен запасной поиск по точному тексту кнопки.
- После клика переключатель больше не нажимается повторно: расширение ждёт, пока `aria-pressed` действительно станет `true`.
- Таймауты загрузки ChatGPT и появления элементов интерфейса увеличены до 120 секунд.
- Ожидание переключения режима «Размышление» увеличено до 120 секунд, ожидание генерации ответа — до 15 минут.
- Ожидание поля ввода и активной кнопки отправки в контент-скрипте увеличено до 120 секунд.


## v1.5.1

- Для регионального фильтра ChatGPT целевой регион берётся только из названия выбранного профиля (`profile.name`).
- Код Google `gl` и языковые настройки профиля удалены из входных данных ChatGPT.
- В JSON-запрос передаётся строковое поле `region` с названием профиля; результаты поиска передаются отдельно для идентификации самого СМИ.


## Примечание об истории v1.5.4

В исходном архиве v1.5.4 `GITHUB_UPDATES.md` содержит записи до v1.5.1 включительно и не содержит отдельного раздела v1.5.4. Поэтому интерфейс не должен приписывать v1.5.4 функции, добавленные в v1.8.0 и позднее. Новая логика показывает только точное совпадение версии; при отсутствии раздела выводится явное сообщение.

## 1.5.4

В исходном архиве v1.5.4 нет отдельной записи об изменениях: история в том архиве заканчивается на v1.5.1. Функции групп страновых профилей и групп поисковых запросов относятся к v1.8.0 и не должны отображаться как изменения v1.5.4.

