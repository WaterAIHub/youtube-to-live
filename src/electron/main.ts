import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell, type OpenDialogOptions } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { access, chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { authorizeWithBrowser, loadAuthorizedClient } from "../auth.js";
import { DEFAULT_TOKEN_FILE, loadClientConfig, redactDestination, resolvePath } from "../config.js";
import { buildFfmpegArgs, ensureExecutable, resolveExecutable } from "../ffmpeg.js";
import { normalizeBroadcastTitle, validateBroadcastTitle } from "../title.js";
import type { FfmpegStreamOptions, ManagedLiveOptions, PrivacyStatus, TransitionMode } from "../types.js";
import {
  createLiveResources,
  getBroadcastLifeCycleStatus,
  getYouTubeClient,
  setVideoThumbnail,
  thumbnailMimeType,
  transitionBroadcast,
  waitForStreamActive
} from "../youtube.js";

interface AppSettings {
  clientSecretsPath?: string;
  tokenFile?: string;
}

interface StreamRequest {
  mode: "managed";
  file: string;
  title: string;
  autoTruncateTitle?: boolean;
  description: string;
  privacyStatus: PrivacyStatus;
  selfDeclaredMadeForKids: boolean;
  transitionMode: TransitionMode;
  completeOnFinish: boolean;
  loop: boolean;
  copy: boolean;
  ensureAudio: boolean;
  fps: number;
  videoBitrate: string;
  audioBitrate: string;
  preset: string;
  height?: number;
  startAt?: string;
  scheduledStartTime?: string;
  thumbnailPath?: string;
}

type ScheduleStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

interface ScheduledLive {
  id: string;
  request: StreamRequest;
  scheduledAt: string;
  createdAt: string;
  status: ScheduleStatus;
  lastError?: string;
  broadcastId?: string;
  streamId?: string;
  watchUrl?: string;
  startedAt?: string;
  completedAt?: string;
}

interface ActiveJob {
  child: ChildProcess;
  broadcastId?: string;
  streamId?: string;
  watchUrl?: string;
  destinationUrl: string;
  youtube?: ReturnType<typeof getYouTubeClient>;
  completeOnFinish: boolean;
  stopping: boolean;
  scheduleId?: string;
}

let mainWindow: BrowserWindow | undefined;
let activeJob: ActiveJob | undefined;
const scheduleTimers = new Map<string, NodeJS.Timeout>();
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const USER_THUMBNAIL_LIMIT_BYTES = 10 * 1024 * 1024;
const YOUTUBE_THUMBNAIL_LIMIT_BYTES = 2 * 1024 * 1024;
const USER_DATA_DIR_NAME = "youtube-to-live";
const IMPORTED_CLIENT_SECRETS_FILENAME = "oauth-client-secret.json";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 940,
    minHeight: 640,
    title: "YouTube to Live",
    backgroundColor: "#f7f5ef",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
}

app.whenReady().then(() => {
  configureUserDataPath();
  registerIpc();
  createWindow();
  void migrateStoredClientSecrets();
  void restoreSchedules();
  if (process.argv.includes("--authorize")) {
    setTimeout(() => {
      void startInteractiveAuthorization().catch((error) => {
        emitLog(`Authorization failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, 500);
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

function configureUserDataPath(): void {
  app.setPath("userData", join(app.getPath("appData"), USER_DATA_DIR_NAME));
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  if (activeJob?.child && !activeJob.stopping) {
    activeJob.child.kill("SIGINT");
  }
});

function registerIpc(): void {
  ipcMain.handle("settings:get", async () => {
    await migrateStoredClientSecrets();
    return {
      settings: await loadSettings(),
      status: await getStatus()
    };
  });

  ipcMain.handle("dialog:select-video", async () => {
    const result = await dialog.showOpenDialog({
      title: "選擇影片",
      properties: ["openFile"],
      filters: [
        { name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "m4v", "avi"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });

    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle("dialog:select-thumbnail", async () => {
    const result = await dialog.showOpenDialog({
      title: "選擇直播縮圖",
      properties: ["openFile"],
      filters: [
        { name: "Image", extensions: ["jpg", "jpeg", "png"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });

    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle("dialog:select-client-secrets", async () => {
    const result = await dialog.showOpenDialog({
      title: "選擇 Google OAuth client_secret JSON",
      properties: ["openFile"],
      filters: [
        { name: "JSON", extensions: ["json"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });

    if (result.canceled || !result.filePaths[0]) {
      return undefined;
    }

    const settings = await importClientSecretsToSettings(result.filePaths[0]);
    emitLog(`OAuth JSON imported to app data: ${settings.clientSecretsPath}`);
    return settings;
  });

  ipcMain.handle("auth:start", async () => {
    await startInteractiveAuthorization();
    return getStatus();
  });

  ipcMain.handle("stream:stop", async () => {
    await stopActiveJob();
    return { ok: true };
  });

  ipcMain.handle("schedule:list", async () => {
    return loadSchedules();
  });

  ipcMain.handle("schedule:create", async (_event, payload: { request: StreamRequest; scheduledAt: string }) => {
    const schedule = await createSchedule(payload.request, payload.scheduledAt);
    return schedule;
  });

  ipcMain.handle("schedule:cancel", async (_event, id: string) => {
    const schedules = await loadSchedules();
    const current = schedules.find((schedule) => schedule.id === id);
    if (!current) {
      throw new Error(`Schedule not found: ${id}`);
    }
    if (current.status !== "pending") {
      throw new Error("Only pending schedules can be cancelled.");
    }

    const schedule = await updateSchedule(id, {
      status: "cancelled",
      completedAt: new Date().toISOString()
    });
    clearScheduleTimer(id);
    await emitSchedulesChanged();
    return schedule;
  });

  ipcMain.handle("external:open", async (_event, url: string) => {
    await shell.openExternal(allowedYouTubeUrl(url));
    return { ok: true };
  });
}

function allowedYouTubeUrl(value: string): string {
  const url = new URL(value);
  const allowedHosts = new Set(["youtube.com", "www.youtube.com", "studio.youtube.com", "youtu.be"]);
  if (url.protocol !== "https:" || !allowedHosts.has(url.hostname) || url.username || url.password) {
    throw new Error("Only secure YouTube links can be opened from this app.");
  }

  return url.toString();
}

async function startInteractiveAuthorization(): Promise<void> {
  try {
    let settings = await loadSettings();
    if (!(await hasOAuthConfig(settings))) {
      emitState({ phase: "auth", message: "Choose your Google OAuth client_secret JSON first." });
      const selected = await promptForClientSecrets();
      if (!selected) {
        emitState({ phase: "idle", message: "Authorization canceled. OAuth JSON is required." });
        return;
      }

      settings = selected;
    }

    emitState({ phase: "auth", message: "Opening Google authorization in your browser." });
    await authorizeWithBrowser({
      clientSecretsPath: settings.clientSecretsPath,
      tokenFile: settings.tokenFile,
      openBrowser: true,
      timeoutMs: 2 * 60 * 1000
    });
    emitState({ phase: "idle", message: "Authorization saved." });
  } catch (error) {
    emitState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    emitLog(`Authorization failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

async function promptForClientSecrets(): Promise<AppSettings | undefined> {
  const options: OpenDialogOptions = {
    title: "選擇 Google OAuth client_secret JSON",
    properties: ["openFile"],
    filters: [
      { name: "JSON", extensions: ["json"] },
      { name: "All Files", extensions: ["*"] }
    ]
  };
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);

  if (result.canceled || !result.filePaths[0]) {
    return undefined;
  }

  const settings = await importClientSecretsToSettings(result.filePaths[0]);
  emitLog(`OAuth JSON imported to app data: ${settings.clientSecretsPath}`);
  return settings;
}

async function startStream(request: StreamRequest, scheduleId?: string): Promise<void> {
  const normalizedRequest = normalizeStreamRequest(request);
  if (normalizedRequest.thumbnailPath) {
    await validateThumbnailFile(normalizedRequest.thumbnailPath);
  }

  request = normalizedRequest;
  validateRequest(request);
  emitLog("Preparing live stream.");
  emitState({ phase: "starting", message: "Preparing stream..." });

  const file = resolvePath(request.file);
  let destinationUrl: string;
  let broadcastId: string | undefined;
  let streamId: string | undefined;
  let watchUrl: string | undefined;
  let youtube: ReturnType<typeof getYouTubeClient> | undefined;

  const settings = await loadSettings();
  const auth = await loadAuthorizedClient({
    clientSecretsPath: settings.clientSecretsPath,
    tokenFile: settings.tokenFile
  });
  youtube = getYouTubeClient(auth);

  emitLog("Creating YouTube broadcast and stream.");
  const resources = await createLiveResources(youtube, toManagedOptions(request, file));
  destinationUrl = resources.ingestionUrl;
  broadcastId = resources.broadcastId;
  streamId = resources.streamId;
  watchUrl = resources.watchUrl;
  emitLog(`Broadcast URL: ${resources.watchUrl}`);
  if (request.thumbnailPath) {
    await uploadThumbnail(youtube, resources.broadcastId, request.thumbnailPath);
  }
  emitState({
    phase: "starting",
    message: "YouTube broadcast created.",
    watchUrl: resources.watchUrl,
    broadcastId,
    streamId: resources.streamId
  });

  const child = await spawnFfmpeg(file, destinationUrl, toFfmpegOptions(request));
  activeJob = {
    child,
    broadcastId,
    streamId,
    watchUrl,
    youtube,
    destinationUrl,
    completeOnFinish: request.completeOnFinish,
    stopping: false,
    scheduleId
  };

  if (scheduleId) {
    await updateSchedule(scheduleId, {
      status: "running",
      startedAt: new Date().toISOString(),
      broadcastId,
      streamId,
      watchUrl,
      lastError: undefined
    });
    await emitSchedulesChanged();
  }

  const exitPromise = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(signal ? 130 : code ?? 1);
    });
  });

  void handleLifecycle(request, exitPromise).catch((error) => {
    emitState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    emitLog(`Error: ${error instanceof Error ? error.message : String(error)}`);
    activeJob?.child.kill("SIGINT");
  });
}

async function handleLifecycle(request: StreamRequest, exitPromise: Promise<number>): Promise<void> {
  const job = activeJob;
  if (!job) {
    return;
  }

  try {
    if (request.mode === "managed" && job.youtube && job.broadcastId && job.streamId) {
      if (request.transitionMode === "manual") {
        emitState({ phase: "waiting-youtube", message: "Waiting for YouTube to receive video..." });
        await Promise.race([
          waitForStreamActive(job.youtube, job.streamId, {
            timeoutMs: 180_000,
            intervalMs: 5_000,
            log: emitLog,
            warn: emitLog
          }).then(async () => {
            emitLog("YouTube stream is active. Transitioning broadcast to live.");
            await ensureBroadcastLive(job.youtube!, job.broadcastId!);
            emitState({
              phase: "live",
              message: "Broadcast is live.",
              watchUrl: job.watchUrl,
              broadcastId: job.broadcastId,
              streamId: job.streamId
            });
          }),
          exitPromise.then((code) => {
            throw new Error(`ffmpeg exited before YouTube became active (code ${code}).`);
          })
        ]);
      } else if (request.transitionMode === "auto") {
        emitState({
          phase: "streaming",
          message: "YouTube auto-start is enabled.",
          watchUrl: job.watchUrl,
          broadcastId: job.broadcastId,
          streamId: job.streamId
        });
      }
    }

    const code = await exitPromise;
    emitLog(`Stream process finished with code ${code}.`);

    if (job.stopping) {
      if (job.scheduleId) {
        await updateSchedule(job.scheduleId, {
          status: "cancelled",
          completedAt: new Date().toISOString()
        });
        await emitSchedulesChanged();
      }
      return;
    }

    if (job.youtube && job.broadcastId && job.completeOnFinish) {
      try {
        await transitionBroadcast(job.youtube, job.broadcastId, "complete");
        emitLog("Broadcast transitioned to complete.");
      } catch (error) {
        emitLog(`Could not complete broadcast: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (activeJob === job) {
      activeJob = undefined;
    }

    if (job.scheduleId) {
      await updateSchedule(job.scheduleId, {
        status: code === 0 ? "completed" : "failed",
        completedAt: new Date().toISOString(),
        lastError: code === 0 ? undefined : `ffmpeg exited with code ${code}`
      });
      await emitSchedulesChanged();
    }

    emitState({
      phase: code === 0 ? "idle" : "error",
      message: code === 0 ? "Stream finished." : `Stream finished with code ${code}.`,
      watchUrl: job.watchUrl,
      broadcastId: job.broadcastId,
      streamId: job.streamId
    });
  } catch (error) {
    if (job.stopping) {
      emitState({ phase: "idle", message: "Stream stopped." });
      return;
    }

    job.child.kill("SIGINT");
    if (activeJob === job) {
      activeJob = undefined;
    }
    if (job.scheduleId) {
      await updateSchedule(job.scheduleId, {
        status: "failed",
        completedAt: new Date().toISOString(),
        lastError: error instanceof Error ? error.message : String(error)
      });
      await emitSchedulesChanged();
    }
    throw error;
  }
}

async function spawnFfmpeg(file: string, destinationUrl: string, options: FfmpegStreamOptions): Promise<ChildProcess> {
  const ffmpeg = await resolveExecutable("ffmpeg");
  const args = await buildFfmpegArgs(file, destinationUrl, options);
  emitLog(`ffmpeg destination: ${redactDestination(destinationUrl)}`);
  emitLog(`ffmpeg args: ${shellQuote(ffmpeg)} ${redactArgs(args, destinationUrl).map(shellQuote).join(" ")}`);

  const child = spawn(ffmpeg, args, {
    stdio: ["ignore", "pipe", "pipe"]
  });

  child.stdout?.on("data", (chunk) => emitLog(sanitizeLog(String(chunk), destinationUrl)));
  child.stderr?.on("data", (chunk) => emitLog(sanitizeLog(String(chunk), destinationUrl)));
  child.once("exit", (code, signal) => {
    emitLog(`ffmpeg exited with ${signal ? `signal ${signal}` : `code ${code ?? 1}`}.`);
  });

  emitState({ phase: "streaming", message: "ffmpeg is pushing video." });
  return child;
}

async function stopActiveJob(): Promise<void> {
  const job = activeJob;
  if (!job) {
    emitState({ phase: "idle", message: "No active stream." });
    return;
  }

  job.stopping = true;
  emitState({ phase: "stopping", message: "Stopping stream..." });
  job.child.kill("SIGINT");

  if (job.youtube && job.broadcastId && job.completeOnFinish) {
    try {
      await transitionBroadcast(job.youtube, job.broadcastId, "complete");
      emitLog("Broadcast transitioned to complete.");
    } catch (error) {
      emitLog(`Could not complete broadcast: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  activeJob = undefined;
  emitState({ phase: "idle", message: "Stream stopped." });
}

async function getStatus(): Promise<Record<string, unknown>> {
  const settings = await loadSettings();
  const tokenFile = resolvePath(settings.tokenFile ?? DEFAULT_TOKEN_FILE);

  return {
    ffmpeg: await executableStatus("ffmpeg"),
    ffprobe: await executableStatus("ffprobe"),
    tokenFile,
    hasToken: await fileExists(tokenFile),
    hasOAuthConfig: await hasOAuthConfig(settings),
    active: Boolean(activeJob)
  };
}

async function executableStatus(binary: string): Promise<boolean> {
  try {
    await ensureExecutable(binary);
    return true;
  } catch {
    return false;
  }
}

async function hasOAuthConfig(settings: AppSettings): Promise<boolean> {
  try {
    await loadClientConfig(settings.clientSecretsPath);
    return true;
  } catch {
    return false;
  }
}

async function loadSettings(): Promise<AppSettings> {
  const path = settingsPath();
  try {
    return JSON.parse(await readFile(path, "utf8")) as AppSettings;
  } catch {
    return {};
  }
}

async function saveSettings(settings: AppSettings): Promise<void> {
  const path = settingsPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

function settingsPath(): string {
  return join(app.getPath("userData"), "settings.json");
}

async function importClientSecretsToSettings(sourcePath: string): Promise<AppSettings> {
  const importedPath = await importClientSecrets(sourcePath);
  const settings = await loadSettings();
  settings.clientSecretsPath = importedPath;
  await saveSettings(settings);
  return settings;
}

async function migrateStoredClientSecrets(): Promise<void> {
  const settings = await loadSettings();
  if (!settings.clientSecretsPath) {
    return;
  }

  const currentPath = resolvePath(settings.clientSecretsPath);
  const importedPath = importedClientSecretsPath();
  if (currentPath === importedPath) {
    return;
  }

  try {
    settings.clientSecretsPath = await importClientSecrets(currentPath);
    await saveSettings(settings);
    emitLog(`OAuth JSON imported to app data: ${settings.clientSecretsPath}`);
  } catch {
    // Keep the original path visible so the user can see which saved OAuth JSON is missing.
  }
}

async function importClientSecrets(sourcePath: string): Promise<string> {
  const resolvedSource = resolvePath(sourcePath);
  const destination = importedClientSecretsPath();

  await loadClientConfig(resolvedSource);
  if (resolvedSource !== destination) {
    const raw = await readFile(resolvedSource, "utf8");
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, raw.endsWith("\n") ? raw : `${raw}\n`, { mode: 0o600 });
  }
  await chmod(destination, 0o600);

  return destination;
}

function importedClientSecretsPath(): string {
  return join(app.getPath("userData"), IMPORTED_CLIENT_SECRETS_FILENAME);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function toManagedOptions(request: StreamRequest, file: string): ManagedLiveOptions {
  const scheduledStartTime = normalizeYouTubeStartTime(request.scheduledStartTime);

  return {
    file,
    title: request.title,
    description: request.description,
    privacyStatus: request.privacyStatus,
    selfDeclaredMadeForKids: request.selfDeclaredMadeForKids,
    scheduledStartTime,
    resolution: "variable",
    frameRate: "variable",
    latencyPreference: "normal",
    enableDvr: true,
    recordFromStart: true,
    transitionMode: request.transitionMode,
    completeOnFinish: request.completeOnFinish,
    useRtmps: false,
    streamOptions: toFfmpegOptions(request)
  };
}

function toFfmpegOptions(request: StreamRequest): FfmpegStreamOptions {
  return {
    copy: request.copy,
    loop: request.loop,
    ensureAudio: request.ensureAudio,
    fps: request.fps,
    videoBitrate: request.videoBitrate,
    audioBitrate: request.audioBitrate,
    preset: request.preset,
    height: request.height,
    startAt: request.startAt,
    extraArgs: []
  };
}

function validateRequest(request: StreamRequest): void {
  if (!request.file) {
    throw new Error("Please choose a video file.");
  }

  if (request.mode === "managed") {
    validateBroadcastTitle(request.title);
  }

}

async function restoreSchedules(): Promise<void> {
  const schedules = await dedupePendingSchedules(await loadSchedules());
  for (const schedule of schedules) {
    if (schedule.status === "pending") {
      armSchedule(schedule);
    }
  }
  await emitSchedulesChanged();
}

async function dedupePendingSchedules(schedules: ScheduledLive[]): Promise<ScheduledLive[]> {
  const seen = new Set<string>();
  let changed = false;
  const now = new Date().toISOString();

  const deduped = schedules.map((schedule) => {
    if (schedule.status !== "pending") {
      return schedule;
    }

    const key = `${schedule.scheduledAt}\0${resolvePath(schedule.request.file)}`;
    if (!seen.has(key)) {
      seen.add(key);
      return schedule;
    }

    changed = true;
    return {
      ...schedule,
      status: "cancelled" as const,
      completedAt: now,
      lastError: "Duplicate pending schedule cancelled; the earliest matching schedule was kept."
    };
  });

  if (changed) {
    await saveSchedules(deduped);
  }

  return deduped;
}

async function createSchedule(request: StreamRequest, scheduledAt: string): Promise<ScheduledLive> {
  const scheduledTime = new Date(scheduledAt);
  if (!Number.isFinite(scheduledTime.getTime())) {
    throw new Error("Please choose a valid schedule time.");
  }

  if (scheduledTime.getTime() <= Date.now()) {
    throw new Error("Schedule time must be in the future.");
  }

  request = normalizeStreamRequest(request);
  validateRequest(request);
  try {
    await access(resolvePath(request.file), constants.R_OK);
  } catch {
    throw new Error("Scheduled video file cannot be read. Please choose an existing file.");
  }
  if (request.thumbnailPath) {
    await validateThumbnailFile(request.thumbnailPath);
  }

  const settings = await loadSettings();
  if (!(await hasOAuthConfig(settings))) {
    throw new Error("Scheduled live needs a Google OAuth client_secret JSON.");
  }

  const tokenFile = resolvePath(settings.tokenFile ?? DEFAULT_TOKEN_FILE);
  if (!(await fileExists(tokenFile))) {
    throw new Error("Scheduled live needs Google authorization first.");
  }

  const schedule: ScheduledLive = {
    id: createScheduleId(),
    request: {
      ...request,
      mode: "managed",
      transitionMode: "manual",
      scheduledStartTime: scheduledTime.toISOString()
    },
    scheduledAt: scheduledTime.toISOString(),
    createdAt: new Date().toISOString(),
    status: "pending"
  };

  const schedules = await loadSchedules();
  if (
    schedules.some(
      (item) =>
        item.status === "pending" &&
        item.scheduledAt === schedule.scheduledAt &&
        resolvePath(item.request.file) === resolvePath(schedule.request.file)
    )
  ) {
    throw new Error("This video is already scheduled for the selected start time.");
  }

  schedules.push(schedule);
  await saveSchedules(schedules);
  armSchedule(schedule);
  await emitSchedulesChanged();
  emitLog(`Scheduled live created for ${scheduledTime.toLocaleString()}: ${request.title}`);
  return schedule;
}

function armSchedule(schedule: ScheduledLive): void {
  clearScheduleTimer(schedule.id);
  const delay = new Date(schedule.scheduledAt).getTime() - Date.now();
  const nextDelay = Math.max(1_000, Math.min(delay, MAX_TIMER_DELAY_MS));
  const timer = setTimeout(() => {
    if (delay > MAX_TIMER_DELAY_MS) {
      armSchedule(schedule);
      return;
    }

    void triggerSchedule(schedule.id);
  }, nextDelay);
  scheduleTimers.set(schedule.id, timer);
}

async function triggerSchedule(id: string): Promise<void> {
  clearScheduleTimer(id);
  const schedule = (await loadSchedules()).find((item) => item.id === id);
  if (!schedule || schedule.status !== "pending") {
    return;
  }

  if (activeJob) {
    await updateSchedule(id, {
      status: "failed",
      completedAt: new Date().toISOString(),
      lastError: "Another stream is already running."
    });
    await emitSchedulesChanged();
    return;
  }

  emitLog(`Scheduled live is starting: ${schedule.request.title}`);
  emitState({ phase: "starting", message: `Starting scheduled live: ${schedule.request.title}` });

  try {
    await startStream(schedule.request, id);
  } catch (error) {
    await updateSchedule(id, {
      status: "failed",
      completedAt: new Date().toISOString(),
      lastError: error instanceof Error ? error.message : String(error)
    });
    await emitSchedulesChanged();
    emitLog(`Scheduled live failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function loadSchedules(): Promise<ScheduledLive[]> {
  try {
    const parsed = JSON.parse(await readFile(schedulesPath(), "utf8")) as ScheduledLive[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveSchedules(schedules: ScheduledLive[]): Promise<void> {
  const path = schedulesPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(schedules, null, 2)}\n`, { mode: 0o600 });
}

async function updateSchedule(id: string, patch: Partial<ScheduledLive>): Promise<ScheduledLive> {
  const schedules = await loadSchedules();
  const index = schedules.findIndex((schedule) => schedule.id === id);
  if (index === -1) {
    throw new Error(`Schedule not found: ${id}`);
  }

  schedules[index] = { ...schedules[index], ...patch };
  await saveSchedules(schedules);
  return schedules[index];
}

async function emitSchedulesChanged(): Promise<void> {
  mainWindow?.webContents.send("schedule:changed", await loadSchedules());
}

function clearScheduleTimer(id: string): void {
  const timer = scheduleTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    scheduleTimers.delete(id);
  }
}

function schedulesPath(): string {
  return join(app.getPath("userData"), "schedules.json");
}

function createScheduleId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeYouTubeStartTime(value: string | undefined): string {
  const requested = value ? new Date(value).getTime() : Number.NaN;
  const minimum = Date.now() + 30_000;
  const timestamp = Number.isFinite(requested) ? Math.max(requested, minimum) : minimum;
  return new Date(timestamp).toISOString();
}

function normalizeStreamRequest(request: StreamRequest): StreamRequest {
  const file = request.file ? resolvePath(request.file) : request.file;
  const fileTitle = file ? titleFromVideoPath(file) : "";
  const autoTruncateTitle = request.autoTruncateTitle !== false;
  const requestedTitle = request.title?.trim() || fileTitle;
  const { title } = normalizeBroadcastTitle(requestedTitle, autoTruncateTitle);

  return {
    ...request,
    file,
    title,
    autoTruncateTitle,
    privacyStatus: request.privacyStatus ?? "public"
  };
}

async function ensureBroadcastLive(youtube: ReturnType<typeof getYouTubeClient>, broadcastId: string): Promise<void> {
  const status = await getBroadcastLifeCycleStatus(youtube, broadcastId);
  if (status === "live" || status === "liveStarting") {
    emitLog(`Broadcast already ${status}.`);
    return;
  }

  await transitionBroadcast(youtube, broadcastId, "live");
}

function titleFromVideoPath(path: string): string {
  const extension = extname(path);
  const title = basename(path, extension).trim();
  return title || "Local file live stream";
}

async function validateThumbnailFile(path: string): Promise<void> {
  const resolved = resolvePath(path);
  thumbnailMimeType(resolved);

  let info;
  try {
    info = await stat(resolved);
  } catch {
    throw new Error("Thumbnail file cannot be read. Please choose an existing JPG or PNG image.");
  }

  if (!info.isFile()) {
    throw new Error("Thumbnail must be a JPG or PNG image file.");
  }

  if (info.size > USER_THUMBNAIL_LIMIT_BYTES) {
    throw new Error("Thumbnail is larger than the 10 MB custom thumbnail limit.");
  }
}

async function uploadThumbnail(
  youtube: ReturnType<typeof getYouTubeClient>,
  broadcastId: string,
  thumbnailPath: string
): Promise<void> {
  try {
    const uploadPath = await prepareThumbnailForYouTube(thumbnailPath);
    emitLog(`Uploading thumbnail: ${uploadPath}`);
    await setVideoThumbnail(youtube, broadcastId, uploadPath);
    emitLog("Thumbnail uploaded.");
  } catch (error) {
    emitLog(`Thumbnail upload skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function prepareThumbnailForYouTube(path: string): Promise<string> {
  const resolved = resolvePath(path);
  const info = await stat(resolved);
  if (info.size <= YOUTUBE_THUMBNAIL_LIMIT_BYTES) {
    return resolved;
  }

  const image = nativeImage.createFromPath(resolved);
  if (image.isEmpty()) {
    throw new Error("Thumbnail image could not be decoded.");
  }

  const originalSize = image.getSize();
  const originalPixels = fitWithin(originalSize.width, originalSize.height, 1280, 720);
  const qualities = [92, 88, 84, 80, 76, 72, 68, 64, 60, 56, 52, 48, 44, 40];
  const scales = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42, 0.35];

  for (const scale of scales) {
    const width = Math.max(320, Math.round(originalPixels.width * scale));
    const height = Math.max(180, Math.round(originalPixels.height * scale));
    const resized = image.resize({ width, height, quality: "best" });

    for (const quality of qualities) {
      const buffer = resized.toJPEG(quality);
      if (buffer.byteLength <= YOUTUBE_THUMBNAIL_LIMIT_BYTES) {
        const output = await writePreparedThumbnail(buffer);
        emitLog(
          `Thumbnail compressed for YouTube: ${formatBytes(info.size)} -> ${formatBytes(buffer.byteLength)}.`
        );
        return output;
      }
    }
  }

  throw new Error("Thumbnail could not be compressed below YouTube's 2 MB upload limit.");
}

function fitWithin(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: maxWidth, height: maxHeight };
  }

  const ratio = Math.min(maxWidth / width, maxHeight / height, 1);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio))
  };
}

async function writePreparedThumbnail(buffer: Buffer): Promise<string> {
  const dir = join(app.getPath("userData"), "prepared-thumbnails");
  await mkdir(dir, { recursive: true });
  const path = join(dir, `thumbnail-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  await writeFile(path, buffer, { mode: 0o600 });
  return path;
}

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function emitLog(message: string): void {
  const trimmed = message.trimEnd();
  if (!trimmed) {
    return;
  }

  mainWindow?.webContents.send("stream:log", trimmed);
}

function emitState(state: Record<string, unknown>): void {
  mainWindow?.webContents.send("stream:state", state);
}

function sanitizeLog(message: string, destinationUrl: string): string {
  return message.replaceAll(destinationUrl, redactDestination(destinationUrl));
}

function redactArgs(args: string[], destinationUrl: string): string[] {
  return args.map((arg) => (arg === destinationUrl ? redactDestination(destinationUrl) : arg));
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9_/:=@.,+-]+$/.test(value)) {
    return value;
  }

  return `'${value.replaceAll("'", "'\\''")}'`;
}
