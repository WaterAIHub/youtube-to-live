const YOUTUBE_TITLE_MAX_LENGTH = 100;

const state = {
  file: "",
  thumbnailPath: "",
  watchUrl: "",
  running: false,
  runtimeBusy: false,
  scheduleSubmitting: false,
  schedules: []
};

const els = {
  statusLine: document.getElementById("statusLine"),
  ffmpegPill: document.getElementById("ffmpegPill"),
  oauthPill: document.getElementById("oauthPill"),
  tokenPill: document.getElementById("tokenPill"),
  dropZone: document.getElementById("dropZone"),
  fileName: document.getElementById("fileName"),
  filePath: document.getElementById("filePath"),
  selectVideoButton: document.getElementById("selectVideoButton"),
  selectThumbnailButton: document.getElementById("selectThumbnailButton"),
  clearThumbnailButton: document.getElementById("clearThumbnailButton"),
  oauthPanel: document.getElementById("oauthPanel"),
  clientSecretsPath: document.getElementById("clientSecretsPath"),
  selectClientSecretsButton: document.getElementById("selectClientSecretsButton"),
  authorizeButton: document.getElementById("authorizeButton"),
  title: document.getElementById("title"),
  titleCount: document.getElementById("titleCount"),
  titleMessage: document.getElementById("titleMessage"),
  autoTruncateTitle: document.getElementById("autoTruncateTitle"),
  description: document.getElementById("description"),
  privacyStatus: document.getElementById("privacyStatus"),
  completeOnFinish: document.getElementById("completeOnFinish"),
  selfDeclaredMadeForKids: document.getElementById("selfDeclaredMadeForKids"),
  fps: document.getElementById("fps"),
  videoBitrate: document.getElementById("videoBitrate"),
  audioBitrate: document.getElementById("audioBitrate"),
  preset: document.getElementById("preset"),
  height: document.getElementById("height"),
  startAt: document.getElementById("startAt"),
  loop: document.getElementById("loop"),
  copy: document.getElementById("copy"),
  ensureAudio: document.getElementById("ensureAudio"),
  thumbnailDropZone: document.getElementById("thumbnailDropZone"),
  thumbnailPreview: document.getElementById("thumbnailPreview"),
  thumbnailName: document.getElementById("thumbnailName"),
  thumbnailPath: document.getElementById("thumbnailPath"),
  scheduledAt: document.getElementById("scheduledAt"),
  scheduleButton: document.getElementById("scheduleButton"),
  stopButton: document.getElementById("stopButton"),
  phase: document.getElementById("phase"),
  logs: document.getElementById("logs"),
  openWatchButton: document.getElementById("openWatchButton"),
  schedulesList: document.getElementById("schedulesList")
};

if (!window.ytl) {
  els.phase.textContent = "Electron bridge failed to load. Please restart the app.";
  els.logs.textContent = "Electron preload bridge is missing; buttons cannot call the desktop backend.\n";
  throw new Error("Electron preload bridge is missing.");
}

window.ytl.onLog((message) => appendLog(message));
window.ytl.onState((nextState) => applyRuntimeState(nextState));
window.ytl.onSchedulesChanged((schedules) => renderSchedules(schedules));

init();

async function init() {
  setDefaultScheduleTime();
  bindEvents();
  restoreTitlePreference();
  updateTitleValidation();
  await refreshSettings();
  await refreshSchedules();
}

function bindEvents() {
  els.selectVideoButton.addEventListener("click", selectVideo);
  els.selectThumbnailButton.addEventListener("click", selectThumbnail);
  els.clearThumbnailButton.addEventListener("click", clearThumbnail);
  els.selectClientSecretsButton.addEventListener("click", selectClientSecrets);
  els.authorizeButton.addEventListener("click", authorize);
  els.scheduleButton.addEventListener("click", createSchedule);
  els.title.addEventListener("input", () => updateTitleValidation());
  els.autoTruncateTitle.addEventListener("change", () => {
    localStorage.setItem("autoTruncateTitle", String(els.autoTruncateTitle.checked));
    updateTitleValidation();
  });
  els.stopButton.addEventListener("click", stopStream);
  els.openWatchButton.addEventListener("click", () => {
    if (state.watchUrl) {
      window.ytl.openExternal(state.watchUrl);
    }
  });

  els.dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    els.dropZone.classList.add("dragging");
  });

  els.dropZone.addEventListener("dragleave", () => {
    els.dropZone.classList.remove("dragging");
  });

  els.dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    els.dropZone.classList.remove("dragging");
    const file = event.dataTransfer?.files?.[0];
    if (!file) {
      return;
    }

    const path = window.ytl.getPathForFile(file);
    if (path) {
      setFile(path);
    }
  });

  els.thumbnailDropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    els.thumbnailDropZone.classList.add("dragging");
  });

  els.thumbnailDropZone.addEventListener("dragleave", () => {
    els.thumbnailDropZone.classList.remove("dragging");
  });

  els.thumbnailDropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    els.thumbnailDropZone.classList.remove("dragging");
    const file = event.dataTransfer?.files?.[0];
    if (!file) {
      return;
    }

    const path = window.ytl.getPathForFile(file);
    if (!path || !isThumbnailPath(path)) {
      showError(new Error("請選擇 JPG 或 PNG 縮圖。"));
      return;
    }

    setThumbnail(path);
  });

  els.schedulesList.addEventListener("click", handleScheduleAction);
}

async function refreshSettings() {
  try {
    const result = await window.ytl.getSettings();
    const settings = result.settings ?? {};
    const status = result.status ?? {};
    els.clientSecretsPath.value = settings.clientSecretsPath ?? "";
    setPill(els.ffmpegPill, "ffmpeg", Boolean(status.ffmpeg));
    setPill(els.oauthPill, "OAuth", Boolean(status.hasOAuthConfig));
    setPill(els.tokenPill, "Token", Boolean(status.hasToken));
    els.statusLine.textContent = status.active ? "Streaming" : "Ready";
  } catch (error) {
    showError(error);
  }
}

async function selectVideo() {
  try {
    const file = await window.ytl.selectVideo();
    if (file) {
      setFile(file);
    }
  } catch (error) {
    showError(error);
  }
}

async function selectThumbnail() {
  try {
    const file = await window.ytl.selectThumbnail();
    if (file) {
      setThumbnail(file);
    }
  } catch (error) {
    showError(error);
  }
}

async function selectClientSecrets() {
  try {
    const settings = await window.ytl.selectClientSecrets();
    if (settings?.clientSecretsPath) {
      els.clientSecretsPath.value = settings.clientSecretsPath;
    }
    await refreshSettings();
  } catch (error) {
    showError(error);
  }
}

async function authorize() {
  try {
    els.authorizeButton.disabled = true;
    setTimeout(() => {
      els.authorizeButton.disabled = false;
    }, 3000);
    appendLog("Starting Google OAuth authorization.");
    await window.ytl.authorize();
    await refreshSettings();
  } catch (error) {
    showError(error);
  } finally {
    els.authorizeButton.disabled = false;
  }
}

async function stopStream() {
  try {
    els.stopButton.disabled = true;
    await window.ytl.stopStream();
  } catch (error) {
    showError(error);
  }
}

async function createSchedule() {
  try {
    const titleValidation = updateTitleValidation();
    if (!titleValidation.valid) {
      throw new Error(titleValidation.message);
    }

    const scheduledAt = parseScheduleInput();
    const request = buildRequest();
    request.mode = "managed";
    request.transitionMode = "manual";
    state.scheduleSubmitting = true;
    updateScheduleButtonState();
    appendLog(`Creating scheduled live for ${formatDateTime(scheduledAt)}.`);
    await window.ytl.createSchedule({ request, scheduledAt });
    await refreshSchedules();
  } catch (error) {
    showError(error);
  } finally {
    state.scheduleSubmitting = false;
    updateScheduleButtonState();
  }
}

function buildRequest() {
  const height = els.height.value ? Number(els.height.value) : undefined;
  const startAt = els.startAt.value.trim() || undefined;

  return {
    mode: "managed",
    file: state.file,
    title: els.title.value.trim(),
    autoTruncateTitle: els.autoTruncateTitle.checked,
    description: els.description.value,
    privacyStatus: els.privacyStatus.value,
    selfDeclaredMadeForKids: els.selfDeclaredMadeForKids.checked,
    transitionMode: "manual",
    completeOnFinish: els.completeOnFinish.checked,
    loop: els.loop.checked,
    copy: els.copy.checked,
    ensureAudio: els.ensureAudio.checked,
    fps: Number(els.fps.value),
    videoBitrate: els.videoBitrate.value.trim(),
    audioBitrate: els.audioBitrate.value.trim(),
    preset: els.preset.value,
    height,
    startAt,
    thumbnailPath: state.thumbnailPath || undefined
  };
}

function setFile(path) {
  state.file = path;
  els.fileName.textContent = path.split(/[\\/]/).pop() || path;
  els.filePath.textContent = path;
  els.title.value = titleFromPath(path);
  updateTitleValidation();
}

function setThumbnail(path) {
  state.thumbnailPath = path;
  els.thumbnailName.textContent = basename(path);
  els.thumbnailPath.textContent = path;
  els.thumbnailPreview.src = pathToFileUrl(path);
  els.thumbnailPreview.hidden = false;
  els.thumbnailDropZone.classList.add("has-thumbnail");
  els.clearThumbnailButton.disabled = false;
}

function clearThumbnail() {
  state.thumbnailPath = "";
  els.thumbnailName.textContent = "未選擇縮圖";
  els.thumbnailPath.textContent = "選擇或拖放 JPG/PNG 圖片";
  els.thumbnailPreview.removeAttribute("src");
  els.thumbnailPreview.hidden = true;
  els.thumbnailDropZone.classList.remove("has-thumbnail");
  els.clearThumbnailButton.disabled = true;
}

async function refreshSchedules() {
  try {
    const schedules = await window.ytl.listSchedules();
    renderSchedules(schedules);
  } catch (error) {
    showError(error);
  }
}

async function handleScheduleAction(event) {
  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const button = target.closest("button[data-action]");
  if (!button) {
    return;
  }

  const action = button.dataset.action;
  const id = button.dataset.id;

  if (action === "open" && button.dataset.url) {
    await window.ytl.openExternal(button.dataset.url);
    return;
  }

  if (action !== "cancel" || !id) {
    return;
  }

  try {
    button.disabled = true;
    await window.ytl.cancelSchedule(id);
    appendLog("Scheduled live cancelled.");
    await refreshSchedules();
  } catch (error) {
    showError(error);
  }
}

function renderSchedules(schedules) {
  const items = Array.isArray(schedules) ? schedules : [];
  state.schedules = items;

  if (items.length === 0) {
    els.schedulesList.innerHTML = `<div class="schedule-empty">未有排程</div>`;
    return;
  }

  const active = items
    .filter((schedule) => ["pending", "running"].includes(schedule.status || "pending"))
    .sort((a, b) => {
      const statusOrder = Number((a.status || "pending") !== "running") - Number((b.status || "pending") !== "running");
      return statusOrder || scheduleTime(a) - scheduleTime(b);
    });
  const history = items
    .filter((schedule) => !["pending", "running"].includes(schedule.status || "pending"))
    .sort((a, b) => scheduleTime(b) - scheduleTime(a));
  const sections = [];

  if (active.length > 0) {
    sections.push(scheduleSection("即將直播", active, true));
  }
  if (history.length > 0) {
    sections.push(scheduleSection("歷史紀錄", history, false));
  }

  els.schedulesList.innerHTML = sections.join("");
  if (active.length > 0) {
    els.schedulesList.scrollTop = 0;
  }
}

function scheduleSection(label, schedules, active) {
  const sectionClass = active ? " is-active" : "";
  const cards = schedules.map((schedule) => scheduleCard(schedule, active)).join("");
  return `
    <div class="schedule-section-title${sectionClass}">
      <span>${escapeHtml(label)}</span>
      <span>${schedules.length}</span>
    </div>
    ${cards}
  `;
}

function scheduleCard(schedule, active) {
    const title = schedule.request?.title || "Untitled live";
    const file = schedule.request?.file || "";
    const thumbnailPath = schedule.request?.thumbnailPath || "";
    const status = schedule.status || "pending";
    const watchUrl = schedule.watchUrl || "";
    const lastError = schedule.lastError ? `<div class="schedule-error">${escapeHtml(schedule.lastError)}</div>` : "";
    const thumbnail = thumbnailPath
      ? `<div class="schedule-meta">縮圖：${escapeHtml(basename(thumbnailPath))}</div>`
      : "";
    const openButton = watchUrl
      ? `<button type="button" data-action="open" data-url="${escapeHtml(watchUrl)}">開啟</button>`
      : "";
    const cancelButton = status === "pending"
      ? `<button class="danger" type="button" data-action="cancel" data-id="${escapeHtml(schedule.id)}">取消</button>`
      : "";
    const activeClass = active ? " is-active" : "";

    return `
      <article class="schedule-item${activeClass}">
        <div class="schedule-head">
          <strong>${escapeHtml(title)}</strong>
          <span class="schedule-status ${statusClass(status)}">${escapeHtml(statusLabel(status))}</span>
        </div>
        <div class="schedule-meta">${escapeHtml(formatDateTime(schedule.scheduledAt))}</div>
        <div class="schedule-meta">${escapeHtml(basename(file))}</div>
        ${thumbnail}
        ${lastError}
        <div class="schedule-actions">${openButton}${cancelButton}</div>
      </article>
    `;
}

function scheduleTime(schedule) {
  const value = new Date(schedule.scheduledAt).getTime();
  return Number.isFinite(value) ? value : 0;
}

function applyRuntimeState(nextState) {
  if (nextState.message) {
    els.phase.textContent = String(nextState.message);
    els.statusLine.textContent = String(nextState.message);
  }

  if (nextState.watchUrl) {
    state.watchUrl = String(nextState.watchUrl);
    els.openWatchButton.disabled = false;
  }

  const phase = nextState.phase ? String(nextState.phase) : "";
  if (["starting", "waiting-youtube", "streaming", "live", "auth"].includes(phase)) {
    state.running = phase !== "auth";
    els.stopButton.disabled = phase === "auth";
  }

  if (["idle", "error", "stopping"].includes(phase)) {
    state.running = false;
    setBusy(false);
  }
}

function setBusy(busy) {
  state.runtimeBusy = busy;
  els.authorizeButton.disabled = busy;
  updateScheduleButtonState();
  els.stopButton.disabled = !state.running;
}

function restoreTitlePreference() {
  const stored = localStorage.getItem("autoTruncateTitle");
  if (stored !== null) {
    els.autoTruncateTitle.checked = stored !== "false";
  }
}

function updateTitleValidation() {
  const originalCharacters = Array.from(els.title.value.trim());
  let truncatedCount = 0;

  if (els.autoTruncateTitle.checked && originalCharacters.length > YOUTUBE_TITLE_MAX_LENGTH) {
    truncatedCount = originalCharacters.length - YOUTUBE_TITLE_MAX_LENGTH;
    els.title.value = originalCharacters.slice(0, YOUTUBE_TITLE_MAX_LENGTH).join("");
  }

  const length = Array.from(els.title.value.trim()).length;
  const isEmpty = length === 0;
  const isTooLong = length > YOUTUBE_TITLE_MAX_LENGTH;
  const valid = !isEmpty && !isTooLong;
  let message = "標題符合 YouTube 字數限制";

  if (truncatedCount > 0) {
    message = `已自動截短 ${truncatedCount} 字，現在可安全建立直播`;
  } else if (isEmpty) {
    message = "請輸入直播標題";
  } else if (isTooLong) {
    message = `超出 ${length - YOUTUBE_TITLE_MAX_LENGTH} 字，請縮短或啟用自動截短`;
  }

  els.titleCount.textContent = `${length} / ${YOUTUBE_TITLE_MAX_LENGTH}`;
  els.titleCount.classList.toggle("is-error", !valid);
  els.titleMessage.textContent = message;
  els.titleMessage.classList.toggle("is-error", !valid);
  els.titleMessage.classList.toggle("is-warning", truncatedCount > 0);
  els.title.setAttribute("aria-invalid", String(!valid));
  updateScheduleButtonState(valid);

  return { valid, message };
}

function updateScheduleButtonState(titleValid = isTitleValid()) {
  els.scheduleButton.disabled = state.runtimeBusy || state.scheduleSubmitting || !titleValid;
}

function isTitleValid() {
  const length = Array.from(els.title.value.trim()).length;
  return length > 0 && length <= YOUTUBE_TITLE_MAX_LENGTH;
}

function setPill(element, label, ok) {
  element.textContent = ok ? `${label}: OK` : `${label}: Missing`;
  element.classList.toggle("ok", ok);
  element.classList.toggle("warn", !ok);
}

function appendLog(message) {
  const time = new Date().toLocaleTimeString();
  els.logs.textContent += `[${time}] ${message}\n`;
  els.logs.scrollTop = els.logs.scrollHeight;
}

function showError(error) {
  const message = error?.message ?? String(error);
  els.phase.textContent = message;
  appendLog(`Error: ${message}`);
}

function parseScheduleInput() {
  const date = new Date(els.scheduledAt.value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("請選擇有效的開播時間。");
  }

  return date.toISOString();
}

function setDefaultScheduleTime() {
  const minimum = new Date(Date.now() + 60_000);
  minimum.setSeconds(0, 0);
  els.scheduledAt.min = toDateTimeLocalValue(minimum);

  const initial = new Date(Date.now() + 5 * 60_000);
  initial.setSeconds(0, 0);
  els.scheduledAt.value = toDateTimeLocalValue(initial);
}

function toDateTimeLocalValue(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function formatDateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return String(value ?? "");
  }

  return date.toLocaleString("zh-Hant-HK", {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function basename(path) {
  return path.split(/[\\/]/).pop() || path;
}

function titleFromPath(path) {
  return basename(path).replace(/\.[^.\\/]+$/, "").trim() || "Local file live stream";
}

function isThumbnailPath(path) {
  return /\.(jpe?g|png)$/i.test(path);
}

function pathToFileUrl(path) {
  const normalized = path.replaceAll("\\", "/");
  const absolute = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${absolute.split("/").map(encodeURIComponent).join("/")}`;
}

function statusLabel(status) {
  return {
    pending: "等待",
    running: "直播中",
    completed: "已完成",
    failed: "失敗",
    cancelled: "已取消"
  }[status] ?? status;
}

function statusClass(status) {
  return {
    pending: "is-pending",
    running: "is-running",
    completed: "is-completed",
    failed: "is-failed",
    cancelled: "is-cancelled"
  }[status] ?? "is-pending";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
