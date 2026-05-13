"use strict";

// ── Состояние ────────────────────────────────────────────────────────────────
let participants = [];  // { name, id? }
let shuffled     = [];
let activeTabId  = null;

// ── DOM-элементы ─────────────────────────────────────────────────────────────
const statusBar       = document.getElementById("statusBar");
const btnLoad         = document.getElementById("btnLoad");
const btnShuffle      = document.getElementById("btnShuffle");
const btnRefresh      = document.getElementById("btnRefresh");
const btnManualAdd    = document.getElementById("btnManualAdd");
const btnClearAll     = document.getElementById("btnClearAll");
const btnReShuffle    = document.getElementById("btnReShuffle");
const btnCopyResult   = document.getElementById("btnCopyResult");
const btnPostChat     = document.getElementById("btnPostChat");
const manualInput     = document.getElementById("manualInput");
const participantsList= document.getElementById("participantsList");
const resultSection   = document.getElementById("resultSection");
const resultList      = document.getElementById("resultList");
const countBadge      = document.getElementById("countBadge");

// ── Утилиты статус-бара ───────────────────────────────────────────────────────
function setStatus(text, type = "info") {
  statusBar.textContent = text;
  statusBar.className = `status-bar status-${type}`;
}

function setLoading(is) {
  const icon = btnRefresh.querySelector("svg");
  if (is) icon.classList.add("spinning");
  else     icon.classList.remove("spinning");
  btnLoad.disabled = is;
}

// ── Рендер списка участников ──────────────────────────────────────────────────
function renderParticipants() {
  countBadge.textContent = participants.length;
  btnClearAll.style.display = participants.length ? "inline" : "none";
  btnShuffle.disabled = participants.length < 2;

  if (!participants.length) {
    participantsList.innerHTML = '<p class="empty-hint">Список пуст</p>';
    return;
  }

  participantsList.innerHTML = participants
    .map((p, i) => `
      <div class="participant-item">
        <span class="participant-name">${escHtml(p.name)}</span>
        <button class="btn-remove" data-idx="${i}" title="Удалить">×</button>
      </div>`)
    .join("");

  participantsList.querySelectorAll(".btn-remove").forEach((btn) => {
    btn.addEventListener("click", () => {
      participants.splice(Number(btn.dataset.idx), 1);
      renderParticipants();
      if (!shuffled.length) return;
      // Убираем из перемешанного тоже
      const removed = btn.closest(".participant-item")
        .querySelector(".participant-name").textContent;
      shuffled = shuffled.filter((n) => n !== removed);
      renderResult();
    });
  });
}

// ── Рендер результата шаффла ──────────────────────────────────────────────────
function renderResult() {
  if (!shuffled.length) {
    resultSection.style.display = "none";
    return;
  }
  resultSection.style.display = "block";
  resultList.innerHTML = shuffled
    .map((name, i) => {
      const numClass = i === 0 ? "first" : i === 1 ? "second" : i === 2 ? "third" : "";
      return `<div class="result-item">
        <span class="result-num ${numClass}">${i + 1}</span>
        <span>${escHtml(name)}</span>
      </div>`;
    })
    .join("");
}

// ── Fisher-Yates shuffle ──────────────────────────────────────────────────────
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function doShuffle() {
  if (participants.length < 2) return;
  shuffled = shuffle(participants.map((p) => p.name));
  renderResult();
  setStatus(`Порядок для ${shuffled.length} участников готов!`, "success");
}

// ── Текст для публикации ──────────────────────────────────────────────────────
function buildChatText() {
  const lines = ["Список:", ...shuffled.map((n, i) => `${i + 1}. ${n}`)];
  return lines.join("\n");
}

// ── Загрузка участников из вкладки ───────────────────────────────────────────
async function loadParticipants() {
  if (!activeTabId) {
    setStatus("Нет активной вкладки MTS Link", "error");
    return;
  }
  setLoading(true);
  setStatus("Запрашиваю участников…", "loading");

  try {
    const resp = await sendToTab({ type: "GET_PARTICIPANTS" });
    if (!resp) {
      setStatus("Контент-скрипт не отвечает. Перезагрузи страницу.", "error");
      return;
    }

    if (resp.participants?.length) {
      mergeParticipants(resp.participants);
      setStatus(`Найдено ${participants.length} участников`, "success");
    } else {
      setStatus(
        resp.hasToken
          ? "Участников не нашёл — открой вкладку «Участники» в конференции и нажми «Обновить»"
          : "Не нашёл участников. Открой панель участников вручную и нажми «Обновить».",
        "error"
      );
    }
  } catch (e) {
    setStatus("Ошибка: " + e.message, "error");
  } finally {
    setLoading(false);
  }
}

// ── Слияние без дубликатов ────────────────────────────────────────────────────
function mergeParticipants(newItems) {
  const existing = new Set(participants.map((p) => p.name));
  newItems.forEach((p) => {
    if (!existing.has(p.name)) {
      participants.push(p);
      existing.add(p.name);
    }
  });
  renderParticipants();
  saveParticipants();
}

// ── Ручной ввод ──────────────────────────────────────────────────────────────
function addManual() {
  const lines = manualInput.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) return;

  mergeParticipants(lines.map((name) => ({ name })));
  manualInput.value = "";
  setStatus(`Добавлено ${lines.length} участников`, "success");
}

// ── Отправка в чат ────────────────────────────────────────────────────────────
async function postToChat() {
  if (!shuffled.length) return;
  if (!activeTabId) { setStatus("Нет активной вкладки MTS Link", "error"); return; }

  btnPostChat.disabled = true;
  setStatus("Отправляю в чат…", "loading");

  try {
    const resp = await sendToTab({
      type: "POST_TO_CHAT",
      text: buildChatText(),
    });

    if (resp?.ok) {
      setStatus("Список опубликован в чат!", "success");
    } else {
      setStatus(
        resp?.error ?? "Не удалось отправить. Попробуй скопировать вручную.",
        "error"
      );
    }
  } catch (e) {
    setStatus("Ошибка отправки: " + e.message, "error");
  } finally {
    btnPostChat.disabled = false;
  }
}

// ── Копирование ───────────────────────────────────────────────────────────────
async function copyResult() {
  if (!shuffled.length) return;
  try {
    await navigator.clipboard.writeText(buildChatText());
    const orig = btnCopyResult.textContent;
    btnCopyResult.textContent = "Скопировано!";
    setTimeout(() => { btnCopyResult.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Скопировать`; }, 1500);
  } catch (_) {
    setStatus("Не удалось скопировать", "error");
  }
}

// ── Связь с content script ────────────────────────────────────────────────────
function sendToTab(msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(activeTabId, msg, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp);
    });
  });
}

// ── Обновления от content script (push) ──────────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "PARTICIPANTS_UPDATED" && msg.participants?.length) {
    mergeParticipants(msg.participants);
    setStatus(`Обновлено: ${participants.length} участников`, "success");
  }
});

// ── Инициализация ─────────────────────────────────────────────────────────────
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url?.includes("my.mts-link.ru")) {
    activeTabId = tab.id;
    setStatus("Конференция обнаружена — нажми «Получить участников»", "info");
    btnLoad.disabled = false;
  } else {
    setStatus("Перейди на страницу конференции my.mts-link.ru", "error");
    btnLoad.disabled = true;
  }

  // Восстанавливаем сохранённых участников
  const stored = await chrome.storage.local.get("participants");
  if (stored.participants?.length) {
    participants = stored.participants;
    renderParticipants();
  }
}

// Сохраняем при изменении
function saveParticipants() {
  chrome.storage.local.set({ participants });
}

// ── Привязка событий ──────────────────────────────────────────────────────────
btnLoad.addEventListener("click", loadParticipants);

btnRefresh.addEventListener("click", async () => {
  if (!activeTabId) return;
  participants = [];
  renderParticipants();
  shuffled = [];
  renderResult();
  await sendToTab({ type: "REFRESH" });
  await loadParticipants();
});

btnShuffle.addEventListener("click", doShuffle);
btnReShuffle.addEventListener("click", doShuffle);
btnManualAdd.addEventListener("click", addManual);
btnPostChat.addEventListener("click", postToChat);
btnCopyResult.addEventListener("click", copyResult);

btnClearAll.addEventListener("click", () => {
  participants = [];
  shuffled = [];
  renderParticipants();
  renderResult();
  saveParticipants();
  setStatus("Список очищен", "info");
});

manualInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); addManual(); }
});

// ── Escape HTML ───────────────────────────────────────────────────────────────
function escHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

init();
