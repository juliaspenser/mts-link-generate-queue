/**
 * MTS Link Daily Standup — Service Worker (background)
 * Проксирует сообщения между popup и content script.
 */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Пробрасываем сообщения от popup в активную вкладку
  if (msg.type === "PARTICIPANTS_UPDATED") {
    // Content script → popup: обновление списка
    chrome.runtime
      .sendMessage(msg)
      .catch(() => {}); // popup может быть закрыт
  }

  // Ищем токен авторизации в cookies для доменов MTS Link / Webinar
  if (msg.type === "GET_AUTH_TOKEN_FROM_COOKIES") {
    const domains = [
      "my.mts-link.ru",
      "mts-link.ru",
      "webinar.ru",
      "userapi.mts-link.ru",
      "userapi.webinar.ru",
    ];
    const tokenCookieNames = [
      "auth_token", "authToken", "x-auth-token", "token",
      "accessToken", "access_token", "webinarToken", "sessionToken",
      "PHPSESSID", "session", "jwt",
    ];

    (async () => {
      for (const domain of domains) {
        const cookies = await chrome.cookies.getAll({ domain }).catch(() => []);
        for (const c of cookies) {
          if (
            tokenCookieNames.some((n) => c.name.toLowerCase().includes(n.toLowerCase())) ||
            (c.value.length > 20 && /^[a-zA-Z0-9_\-\.]+$/.test(c.value))
          ) {
            sendResponse({ token: c.value, source: `cookie:${domain}:${c.name}` });
            return;
          }
        }
      }
      sendResponse({ token: null });
    })();

    return true; // async
  }
});
