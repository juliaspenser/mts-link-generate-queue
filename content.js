/**
 * MTS Link Daily Standup — Content Script
 *
 * Стратегии извлечения участников:
 * 1. Перехват fetch/XHR для поиска API-ответов с участниками
 * 2. Поиск в DOM по известным паттернам MTS Link
 * 3. Прямой API-запрос с токеном из localStorage/cookie
 */

(function () {
  "use strict";

  // ── Состояние ──────────────────────────────────────────────────────────────
  const state = {
    participants: [],       // { name, id? }
    authToken: null,
    sessionId: null,
    eventId: null,
    chatChannelId: null,
  };

  // ── Извлечение IDs из URL ──────────────────────────────────────────────────
  function parseUrlIds() {
    const path = location.pathname;
    const href = location.href;

    // Формат 1: /j/96632489/Name/stream-new/3374206395
    let m = path.match(/\/j\/(\d+)\/[^/]+\/stream-new\/(\d+)/);
    if (m) { state.eventId = m[1]; state.sessionId = m[2]; return; }

    // Формат 2: /j/96632489/stream-new/3374206395
    m = path.match(/\/j\/(\d+)\/stream-new\/(\d+)/);
    if (m) { state.eventId = m[1]; state.sessionId = m[2]; return; }

    // Формат 3: /eventsessions/3374206395
    m = path.match(/\/eventsessions\/(\d+)/);
    if (m) { state.sessionId = m[1]; return; }

    // Формат 4: любые два числа в пути — берём как eventId и sessionId
    const nums = path.match(/\/(\d{5,})/g);
    if (nums && nums.length >= 2) {
      state.eventId   = nums[0].slice(1);
      state.sessionId = nums[1].slice(1);
      return;
    }
    if (nums && nums.length === 1) {
      state.sessionId = nums[0].slice(1);
    }

    // Из query string: ?sessionId=...&eventId=...
    const sp = new URLSearchParams(location.search);
    if (sp.get("sessionId")) state.sessionId = sp.get("sessionId");
    if (sp.get("eventId"))   state.eventId   = sp.get("eventId");
  }

  // ── Перехват сетевых запросов ──────────────────────────────────────────────
  function interceptNetwork() {
    // --- fetch ---
    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const resp = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === "string" ? args[0] : args[0]?.url ?? "";
        if (isParticipantUrl(url)) {
          resp.clone().json().then(handleParticipantResponse).catch(() => {});
        }
        if (isChatUrl(url)) {
          resp.clone().json().then(handleChatResponse).catch(() => {});
        }
        // Токен из заголовков запроса
        const headers = args[1]?.headers;
        if (headers) {
          const token = (headers instanceof Headers)
            ? headers.get("x-auth-token")
            : headers["x-auth-token"];
          if (token) state.authToken = token;
        }
      } catch (_) {}
      return resp;
    };

    // --- XMLHttpRequest ---
    const XHR = XMLHttpRequest.prototype;
    const origOpen = XHR.open;
    const origSend = XHR.send;
    const origSetHeader = XHR.setRequestHeader;

    XHR.open = function (method, url, ...rest) {
      this._url = url;
      return origOpen.apply(this, [method, url, ...rest]);
    };

    XHR.setRequestHeader = function (name, value) {
      if (name.toLowerCase() === "x-auth-token") state.authToken = value;
      return origSetHeader.apply(this, arguments);
    };

    XHR.send = function (...args) {
      this.addEventListener("load", () => {
        try {
          if (isParticipantUrl(this._url)) {
            handleParticipantResponse(JSON.parse(this.responseText));
          }
          if (isChatUrl(this._url)) {
            handleChatResponse(JSON.parse(this.responseText));
          }
        } catch (_) {}
      });
      return origSend.apply(this, args);
    };
  }

  function isParticipantUrl(url) {
    if (!url) return false;
    return (
      url.includes("participations") ||
      url.includes("participants") ||
      url.includes("members") ||
      url.includes("visitors") ||
      url.includes("attendees")
    );
  }

  function isChatUrl(url) {
    if (!url) return false;
    return (
      url.includes("/chats/") ||
      url.includes("/chat/") ||
      url.includes("channel") ||
      url.includes("messages")
    );
  }

  // ── Разбор ответов API ─────────────────────────────────────────────────────
  function handleParticipantResponse(data) {
    const names = [];

    // Формат /eventsessions/{id}/participations
    const list = data?.results ?? data?.data ?? data?.participants ?? data ?? [];
    const arr = Array.isArray(list) ? list : Object.values(list);

    arr.forEach((item) => {
      const name =
        item.name ??
        item.displayName ??
        item.fullName ??
        (item.firstName
          ? `${item.firstName} ${item.lastName ?? ""}`.trim()
          : null) ??
        item.email ??
        null;
      if (name) names.push({ name, id: item.id ?? item.userId ?? null });
    });

    if (names.length > 0) mergeParticipants(names);
  }

  function handleChatResponse(data) {
    // Ищем ID чата для последующей отправки
    const channelId =
      data?.channelId ??
      data?.channel_id ??
      data?.id ??
      data?.chatId ??
      data?.chat_id ??
      data?.channel?.id ??
      data?.data?.channelId ??
      data?.data?.id ??
      null;
    if (channelId) state.chatChannelId = channelId;
  }

  // Пробуем достать chatChannelId из URL страницы или DOM
  function findChatChannelIdFromPage() {
    // Из URL: /chats/channels/12345/...
    const m = location.href.match(/\/chats\/channels?\/(\d+)/);
    if (m) return m[1];

    // Из атрибутов DOM
    const el = document.querySelector('[data-channel-id],[data-chat-id],[data-chatid]');
    if (el) {
      return (
        el.dataset.channelId ??
        el.dataset.chatId ??
        el.dataset.chatid ??
        null
      );
    }
    return null;
  }

  // ── DOM-наблюдатель ────────────────────────────────────────────────────────

  // Набор CSS-селекторов, охватывающих разные версии MTS Link / Webinar
  const PARTICIPANT_SELECTORS = [
    // MTS Link / Webinar — CSS Modules (хэш меняется при деплое, матчим по префиксу)
    '[class*="UserRowName__name"]',
    '[class*="UserRow__name"]',
    '[class*="UserRow__userName"]',
    '[class*="UserRow__title"]',
    '[class*="ParticipantRow__name"]',
    '[class*="ParticipantRow__title"]',
    '[class*="AttendeeRow__name"]',
    '[class*="MemberRow__name"]',
    // Webinar.ru / MTS Link — известные классы
    '[class*="participant"] [class*="name"]',
    '[class*="Participant"] [class*="name"]',
    '[class*="participant-item"] [class*="name"]',
    '[class*="attendee"] [class*="name"]',
    '[class*="user-name"]',
    '[class*="userName"]',
    '[class*="member-name"]',
    '[class*="memberName"]',
    // BigBlueButton-like
    ".participantsList .participantName",
    ".participant-name",
    // Общие data-атрибуты
    '[data-test="participantName"]',
    '[data-testid="participant-name"]',
    // Список без уточнения — берём li внутри participant-list
    '[class*="participants-list"] li',
    '[class*="participantsList"] li',
    '[class*="ParticipantList"] [class*="Name"]',
  ];

  function scrapeDOM() {
    const found = new Set();

    for (const sel of PARTICIPANT_SELECTORS) {
      document.querySelectorAll(sel).forEach((el) => {
        const text = el.textContent.trim();
        if (text && text.length > 1 && text.length < 80) found.add(text);
      });
    }

    if (found.size > 0) {
      mergeParticipants([...found].map((name) => ({ name })));
    }
  }

  function startDOMObserver() {
    scrapeDOM();
    const observer = new MutationObserver(() => scrapeDOM());
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ── Объединение и дедупликация участников ─────────────────────────────────
  function mergeParticipants(newItems) {
    const existing = new Set(state.participants.map((p) => p.name));
    let added = false;
    newItems.forEach((item) => {
      if (!existing.has(item.name)) {
        state.participants.push(item);
        existing.add(item.name);
        added = true;
      }
    });
    if (added) {
      chrome.runtime.sendMessage({
        type: "PARTICIPANTS_UPDATED",
        participants: state.participants,
      }).catch(() => {});
    }
  }

  // ── Прокрутка списка участников ───────────────────────────────────────────
  async function scrollParticipantsList() {
    const containerSelectors = [
      '[class*="ParticipantList"]',
      '[class*="participantList"]',
      '[class*="participants-list"]',
      '[class*="participantsList"]',
      '[class*="Participants"] [class*="list"]',
      '[class*="participants"] [class*="list"]',
      '[class*="UserList"]',
      '[class*="userList"]',
      '[class*="MemberList"]',
      '[class*="memberList"]',
      '[class*="AttendeeList"]',
      '[class*="attendeeList"]',
    ];

    let container = null;
    for (const sel of containerSelectors) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight) {
        container = el;
        break;
      }
    }

    if (!container) return;

    const STEP = 300;
    const PAUSE = 400;
    let noChangeRounds = 0;

    while (noChangeRounds < 2) {
      const prevCount = state.participants.length;
      container.scrollTop += STEP;
      await new Promise((r) => setTimeout(r, PAUSE));
      scrapeDOM();

      if (state.participants.length > prevCount) {
        noChangeRounds = 0;
      } else {
        noChangeRounds++;
      }

      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 10) {
        break;
      }
    }

    container.scrollTop = 0;
  }

  // ── Открытие панели участников ────────────────────────────────────────────
  function openParticipantsPanel() {
    const selectors = [
      // MTS Link / Webinar — кнопки с иконкой участников
      'button[class*="participant"]',
      'button[class*="Participant"]',
      '[class*="participant"][role="button"]',
      '[class*="Participant"][role="button"]',
      // По aria-label / title
      'button[aria-label*="участник"]',
      'button[aria-label*="Участник"]',
      'button[title*="участник"]',
      'button[title*="Участник"]',
      'button[aria-label*="participant"]',
      // data-test атрибуты
      '[data-test*="participant"]',
      '[data-testid*="participant"]',
      // Иконка «люди» — типичные паттерны
      'button[class*="people"]',
      'button[class*="People"]',
      'button[class*="members"]',
      'button[class*="Members"]',
      'button[class*="users"]',
      'button[class*="Users"]',
      // Боковая панель / таб
      '[class*="sidebar"] button:nth-child(2)',
      '[class*="panel-tab"][class*="participant"]',
    ];

    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn) {
        btn.click();
        return true;
      }
    }
    return false;
  }

  // ── Прямой API-вызов ───────────────────────────────────────────────────────
  async function fetchParticipantsViaAPI() {
    if (!state.sessionId) return;
    const token = await getToken();
    if (!token) return;

    const endpoints = [
      `https://userapi.mts-link.ru/eventsessions/${state.sessionId}/participations`,
      `https://userapi.webinar.ru/eventsessions/${state.sessionId}/participations`,
    ];

    for (const url of endpoints) {
      try {
        const r = await fetch(url, {
          headers: { "x-auth-token": token },
        });
        if (r.ok) {
          handleParticipantResponse(await r.json());
          break;
        }
      } catch (_) {}
    }
  }

  function getTokenFromStorage() {
    const knownKeys = [
      "authToken", "auth_token", "x-auth-token", "token",
      "accessToken", "access_token", "webinarToken", "sessionToken",
      "userToken", "user_token", "apiToken", "api_token", "jwt",
    ];

    // 1. localStorage — известные ключи
    for (const k of knownKeys) {
      const v = localStorage.getItem(k);
      if (v && v.length > 10) return v;
    }

    // 2. sessionStorage — известные ключи
    for (const k of knownKeys) {
      const v = sessionStorage.getItem(k);
      if (v && v.length > 10) return v;
    }

    // 3. localStorage — перебор всех ключей, ищем по имени или значению похожему на токен
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const kl = k.toLowerCase();
      if (kl.includes("token") || kl.includes("auth") || kl.includes("session")) {
        const v = localStorage.getItem(k);
        if (v && v.length > 10 && v.length < 512 && !v.startsWith("{") && !v.startsWith("[")) {
          return v;
        }
        // JSON-объект с токеном внутри
        if (v && v.startsWith("{")) {
          try {
            const obj = JSON.parse(v);
            const inner = obj.token ?? obj.authToken ?? obj.auth_token ?? obj.accessToken ?? obj.value;
            if (inner && typeof inner === "string" && inner.length > 10) return inner;
          } catch (_) {}
        }
      }
    }

    // 4. sessionStorage — перебор всех ключей
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (!k) continue;
      const kl = k.toLowerCase();
      if (kl.includes("token") || kl.includes("auth") || kl.includes("session")) {
        const v = sessionStorage.getItem(k);
        if (v && v.length > 10 && v.length < 512 && !v.startsWith("{") && !v.startsWith("[")) {
          return v;
        }
        if (v && v.startsWith("{")) {
          try {
            const obj = JSON.parse(v);
            const inner = obj.token ?? obj.authToken ?? obj.auth_token ?? obj.accessToken ?? obj.value;
            if (inner && typeof inner === "string" && inner.length > 10) return inner;
          } catch (_) {}
        }
      }
    }

    // 5. Глобальные переменные window
    const windowKeys = [
      "authToken", "auth_token", "token", "accessToken",
      "webinarToken", "userToken", "__token", "_token",
    ];
    for (const k of windowKeys) {
      const v = window[k];
      if (v && typeof v === "string" && v.length > 10) return v;
    }

    // 6. Объекты конфигурации / store, типичные для Webinar/MTS Link
    const storeKeys = ["__STORE__", "__store__", "webinarApp", "appConfig", "__APP__", "__CONFIG__"];
    for (const k of storeKeys) {
      try {
        const store = window[k];
        if (!store) continue;
        const token =
          store?.state?.auth?.token ??
          store?.auth?.token ??
          store?.token ??
          store?.authToken ??
          store?.user?.token ??
          store?.getState?.()?.auth?.token;
        if (token && typeof token === "string" && token.length > 10) return token;
      } catch (_) {}
    }

    return null;
  }

  // ── Отправка сообщения в чат ───────────────────────────────────────────────
  async function getToken() {
    if (state.authToken) return state.authToken;
    const local = getTokenFromStorage();
    if (local) { state.authToken = local; return local; }
    // Запрашиваем из cookies через background service worker
    try {
      const resp = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "GET_AUTH_TOKEN_FROM_COOKIES" }, resolve);
      });
      if (resp?.token) { state.authToken = resp.token; return resp.token; }
    } catch (_) {}
    return null;
  }

  function isChatPanelOpen() {
    const chatInputSelectors = [
      '[class*="chat"] textarea',
      '[class*="Chat"] textarea',
      '[class*="message-input"] textarea',
      '[class*="messageInput"] textarea',
      '[class*="chat-input"] textarea',
      'textarea[placeholder*="сообщение"]',
      'textarea[placeholder*="message"]',
      'textarea[placeholder*="Написать"]',
      '[contenteditable="true"][class*="chat"]',
      '[contenteditable="true"][class*="Chat"]',
      '[contenteditable="true"][class*="input"]',
      '[contenteditable="true"][class*="Input"]',
      '[contenteditable="true"][class*="message"]',
      '[contenteditable="true"][class*="Message"]',
      '[contenteditable="true"][class*="editor"]',
      '[contenteditable="true"][class*="Editor"]',
      '[contenteditable="true"][placeholder*="сообщение"]',
      '[contenteditable="true"][placeholder*="Написать"]',
      '[contenteditable="true"][data-placeholder]',
    ];
    for (const sel of chatInputSelectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return true;
    }
    return false;
  }

  function openChatPanel() {
    const selectors = [
      'button[class*="chat"]',
      'button[class*="Chat"]',
      '[class*="chat"][role="button"]',
      '[class*="Chat"][role="button"]',
      'button[aria-label*="чат"]',
      'button[aria-label*="Чат"]',
      'button[title*="чат"]',
      'button[title*="Чат"]',
      'button[aria-label*="chat"]',
      'button[title*="chat"]',
      '[data-test*="chat"]',
      '[data-testid*="chat"]',
      '[class*="ChatButton"]',
      '[class*="chat-button"]',
      '[class*="chat-tab"]',
      '[class*="ChatTab"]',
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn) { btn.click(); return true; }
    }
    return false;
  }

  async function postToChat(text) {
    // Открываем панель чата только если она ещё не открыта
    if (!isChatPanelOpen()) {
      openChatPanel();
      await new Promise((r) => setTimeout(r, 600));
    }

    // Способ 1: симуляция ввода в поле чата (не требует токена)
    const sent = simulateChatInput(text);
    if (sent) return { ok: true, method: "dom" };

    const token = await getToken();

    // Способ 2: прямой API-вызов
    const channelId = state.chatChannelId || findChatChannelIdFromPage();
    if (token && channelId) {
      const endpoints = [
        `https://userapi.mts-link.ru/chats/channels/${channelId}/send-message`,
        `https://userapi.webinar.ru/chats/channels/${channelId}/send-message`,
        `https://userapi.mts-link.ru/chats/channels/${channelId}/messages`,
        `https://userapi.webinar.ru/chats/channels/${channelId}/messages`,
      ];
      for (const url of endpoints) {
        try {
          const r = await fetch(url, {
            method: "POST",
            headers: {
              "x-auth-token": token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text, message: text }),
          });
          if (r.ok) return { ok: true, method: "api" };
        } catch (_) {}
      }
      return { ok: false, error: `Нет доступа к API чата (token есть, channelId: ${channelId})` };
    }

    // Диагностика: что именно отсутствует
    if (!token) return { ok: false, error: "Не найден токен авторизации — обнови страницу конференции" };
    if (!channelId) return { ok: false, error: "Не найден ID чата — открой вкладку чата в конференции" };

    return { ok: false, error: "Не удалось отправить сообщение" };
  }

  function simulateChatInput(text) {
    const chatSelectors = [
      // textarea-варианты
      '[class*="chat"] textarea',
      '[class*="Chat"] textarea',
      '[class*="message-input"] textarea',
      '[class*="messageInput"] textarea',
      '[class*="chat-input"] textarea',
      'textarea[placeholder*="сообщение"]',
      'textarea[placeholder*="message"]',
      'textarea[placeholder*="Написать"]',
      // contenteditable-варианты (MTS Link / Webinar чаще всего)
      '[contenteditable="true"][class*="chat"]',
      '[contenteditable="true"][class*="Chat"]',
      '[contenteditable="true"][class*="input"]',
      '[contenteditable="true"][class*="Input"]',
      '[contenteditable="true"][class*="message"]',
      '[contenteditable="true"][class*="Message"]',
      '[contenteditable="true"][class*="editor"]',
      '[contenteditable="true"][class*="Editor"]',
      // плейсхолдер на contenteditable
      '[contenteditable="true"][placeholder*="сообщение"]',
      '[contenteditable="true"][placeholder*="Написать"]',
      '[contenteditable="true"][data-placeholder]',
    ];

    const sendBtnSelectors = [
      'button[class*="send-btn"]',
      'button[class*="sendBtn"]',
      'button[class*="send-button"]',
      'button[class*="sendButton"]',
      'button[class*="submit"][class*="chat"]',
      'button[class*="submit"][class*="message"]',
      'button[aria-label*="тправить"]',
      'button[title*="тправить"]',
      '[class*="chat"] button[type="submit"]',
    ];

    for (const sel of chatSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;

      el.focus();

      if (el.isContentEditable) {
        // Для contenteditable: очищаем и вставляем через execCommand (React/Vue реагируют)
        el.textContent = "";
        // execCommand deprecated, но всё ещё работает во всех браузерах
        document.execCommand("insertText", false, text);
        // Если execCommand не сработал — вставляем напрямую и стреляем событиями
        if (!el.textContent) {
          el.textContent = text;
          el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
        }
      } else {
        // Для textarea / input
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (nativeSetter) {
          nativeSetter.call(el, text);
        } else {
          el.value = text;
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }

      // Небольшая пауза — даём фреймворку обработать ввод
      setTimeout(() => {
        // Сначала пробуем кнопку отправки
        for (const btnSel of sendBtnSelectors) {
          const btn = document.querySelector(btnSel);
          if (btn && !btn.disabled) {
            btn.click();
            return;
          }
        }
        // Fallback: Enter
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", keyCode: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", keyCode: 13, bubbles: true }));
      }, 150);

      return true;
    }
    return false;
  }

  // ── Обработчик сообщений от popup ─────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case "GET_PARTICIPANTS":
        (async () => {
          if (state.participants.length === 0) {
            openParticipantsPanel();
            // Даём DOM-наблюдателю время подхватить элементы
            await new Promise((r) => setTimeout(r, 800));
            scrapeDOM();
          }
          // Прокручиваем список, чтобы загрузить всех участников при виртуальном скролле
          await scrollParticipantsList();
          if (state.participants.length === 0) {
            await fetchParticipantsViaAPI();
          }
          const token = await getToken();
          sendResponse({
            participants: state.participants,
            sessionId: state.sessionId,
            eventId: state.eventId,
            hasToken: !!token,
          });
        })();
        return true; // async sendResponse

      case "OPEN_PARTICIPANTS_PANEL": {
        const opened = openParticipantsPanel();
        sendResponse({ opened });
        break;
      }

      case "POST_TO_CHAT":
        postToChat(msg.text).then(sendResponse);
        return true; // async

      case "REFRESH":
        (async () => {
          state.participants = [];
          scrapeDOM();
          await fetchParticipantsViaAPI();
          sendResponse({ ok: true });
        })();
        return true;
    }
  });

  // ── Инициализация ──────────────────────────────────────────────────────────
  parseUrlIds();
  interceptNetwork();
  if (document.body) {
    startDOMObserver();
  } else {
    document.addEventListener("DOMContentLoaded", startDOMObserver);
  }

  // Повторный опрос API через несколько секунд (страница может грузиться дольше)
  setTimeout(fetchParticipantsViaAPI, 3000);
  setTimeout(fetchParticipantsViaAPI, 8000);
})();
