# CLAUDE.md — MTS Link Daily Standup Extension

## Что это

Chrome-расширение (Manifest V3) для рандомизации порядка участников на дейли-митингах в конференциях MTS Link (`my.mts-link.ru`). Без сборки и зависимостей — чистый JS.

## Архитектура

```
popup.js  ──sendMessage──►  content.js  ──fetch──►  MTS Link API
    ▲                           │
    └──────────────────────────┘
         (через background.js для cookies)
```

**Три изолированных контекста Chrome-расширения:**

- `popup.js` — UI-логика. Управляет состоянием (`participants[]`, `shuffled[]`), рендерит списки, отправляет сообщения в content script через `chrome.tabs.sendMessage`
- `content.js` — работает в контексте страницы MTS Link. Содержит всю логику получения данных (перехват сети, DOM, API) и отправки в чат. Оборачивает `window.fetch` и `XMLHttpRequest.prototype` для перехвата
- `background.js` — service worker. Проксирует push-уведомления от content script в popup, предоставляет доступ к `chrome.cookies`

## Ключевые файлы

| Файл | Ответственность |
|---|---|
| `content.js` | Вся логика извлечения участников и отправки в чат |
| `popup.js` | UI, шаффл (Fisher-Yates), хранение в `chrome.storage.local` |
| `background.js` | Прокси сообщений + cookies |
| `manifest.json` | Разрешения, host_permissions, точки входа |

## Типы сообщений между контекстами

```
popup → content:
  GET_PARTICIPANTS   → { participants[], sessionId, eventId, hasToken }
  POST_TO_CHAT       → { ok, method?, error? }
  REFRESH            → { ok }
  OPEN_PARTICIPANTS_PANEL → { opened }

content → popup (push через background):
  PARTICIPANTS_UPDATED → { participants[] }

popup → background:
  GET_AUTH_TOKEN_FROM_COOKIES → { token, source? }
```

## Соглашения

- Строгий режим (`"use strict"`) во всех JS-файлах
- HTML экранируется через `escHtml()` перед вставкой в DOM (XSS-защита)
- Все async-обработчики в `chrome.runtime.onMessage` возвращают `true` для поддержки async `sendResponse`
- Дедупликация участников по имени (`Set` из `name`)
- `chrome.storage.local` — единственное постоянное хранилище; только popup читает/пишет
- Нет зависимостей, нет сборки — всё подключается напрямую через `manifest.json`

## Разработка и отладка

Расширение загружается как распакованное через `chrome://extensions/` → «Загрузить распакованное расширение».

После изменений в `background.js` или `manifest.json` — нажать «Обновить» на странице расширений.  
После изменений в `popup.js`/`popup.html`/`popup.css` — достаточно закрыть и снова открыть popup.  
После изменений в `content.js` — перезагрузить вкладку с конференцией.

**Инструменты отладки:**
- Popup: правая кнопка на иконке расширения → «Просмотр кода всплывающего окна»
- Content script: DevTools на вкладке с конференцией (`my.mts-link.ru`), вкладка Sources → Content scripts
- Background service worker: `chrome://extensions/` → «Service worker» (ссылка в карточке расширения)

## Известные ограничения

- Парсинг DOM завязан на CSS-классах MTS Link — при смене CSS Modules хэшей может потребоваться обновление `PARTICIPANT_SELECTORS` и `containerSelectors` в `scrollParticipantsList()` в `content.js`
- Отправка в чат через симуляцию DOM-ввода (`execCommand`) — deprecated API, но продолжает работать во всех текущих браузерах
- Токен авторизации ищется эвристически: если MTS Link изменит механизм хранения сессий, потребуется обновить `getTokenFromStorage()` в `content.js`
- Автоскролл списка участников (`scrollParticipantsList`) работает только если список рендерится в DOM-контейнере с overflow scroll; при server-side pagination через API скролл не поможет и данные будут получены через `fetchParticipantsViaAPI()`
- `isChatPanelOpen()` определяет открытость чата по наличию видимого поля ввода — если MTS Link изменит структуру чата, потребуется обновить селекторы в этой функции
