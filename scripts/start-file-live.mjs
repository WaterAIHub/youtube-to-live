import fs from "node:fs";
import { loadAuthorizedClient } from "../dist/auth.js";
import { getYouTubeClient, createLiveResources, transitionBroadcast, waitForStreamActive } from "../dist/youtube.js";
import { startFfmpeg } from "../dist/ffmpeg.js";

const [file, title = "Local file live stream"] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node scripts/start-file-live.mjs <video-file> [title]");
  process.exit(2);
}

const settingsPath = `${process.env.HOME}/Library/Application Support/youtube-to-live/settings.json`;
const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
const auth = await loadAuthorizedClient({ clientSecretsPath: settings.clientSecretsPath });
const youtube = getYouTubeClient(auth);

const streamOptions = {
  copy: false,
  loop: false,
  ensureAudio: true,
  fps: 30,
  videoBitrate: "4500k",
  audioBitrate: "128k",
  preset: "veryfast",
  extraArgs: [],
  dryRun: false
};

console.log("Creating replacement YouTube Live broadcast...");
const resources = await createLiveResources(youtube, {
  file,
  title,
  description: "",
  privacyStatus: "unlisted",
  selfDeclaredMadeForKids: false,
  scheduledStartTime: new Date(Date.now() + 30_000).toISOString(),
  resolution: "variable",
  frameRate: "variable",
  latencyPreference: "normal",
  enableDvr: true,
  recordFromStart: true,
  transitionMode: "manual",
  completeOnFinish: true,
  useRtmps: false,
  streamOptions
});

console.log(`Broadcast ID: ${resources.broadcastId}`);
console.log(`Stream ID: ${resources.streamId}`);
console.log(`Broadcast URL: ${resources.watchUrl}`);
fs.writeFileSync("logs/current-live.json", `${JSON.stringify(resources, null, 2)}\n`, { mode: 0o600 });

const { child, exit } = await startFfmpeg(file, resources.ingestionUrl, streamOptions);

let stopping = false;
const stop = () => {
  stopping = true;
  child?.kill("SIGINT");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  await Promise.race([
    waitForStreamActive(youtube, resources.streamId, {
      timeoutMs: 180_000,
      intervalMs: 5_000,
      log: console.log,
      warn: console.warn
    }),
    exit.then((code) => {
      throw new Error(`ffmpeg exited before YouTube stream became active (code ${code}).`);
    })
  ]);

  console.log("YouTube stream is active. Transitioning broadcast to live...");
  await transitionBroadcast(youtube, resources.broadcastId, "live");
  console.log(`LIVE: ${resources.watchUrl}`);

  const code = await exit;
  console.log(`ffmpeg exited with code ${code}.`);

  if (!stopping) {
    try {
      await transitionBroadcast(youtube, resources.broadcastId, "complete");
      console.log("Broadcast completed.");
    } catch (error) {
      console.warn(`Could not complete broadcast: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  process.exitCode = code;
} catch (error) {
  stop();
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
}
