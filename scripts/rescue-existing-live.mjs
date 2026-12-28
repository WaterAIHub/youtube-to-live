import fs from "node:fs";
import { loadAuthorizedClient } from "../dist/auth.js";
import { getYouTubeClient, transitionBroadcast, waitForStreamActive } from "../dist/youtube.js";
import { redactDestination } from "../dist/config.js";
import { startFfmpeg } from "../dist/ffmpeg.js";

const args = process.argv.slice(2);
const useRtmp = args.includes("--rtmp");
const positional = args.filter((arg) => arg !== "--rtmp");
const [broadcastId, file] = positional;

if (!broadcastId || !file) {
  console.error("Usage: node scripts/rescue-existing-live.mjs <broadcastId> <video-file>");
  process.exit(2);
}

const settingsPath = `${process.env.HOME}/Library/Application Support/youtube-to-live/settings.json`;
const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
const auth = await loadAuthorizedClient({ clientSecretsPath: settings.clientSecretsPath });
const youtube = getYouTubeClient(auth);

const broadcast = await getBroadcast(youtube, broadcastId);
const streamId = broadcast.contentDetails?.boundStreamId;
if (!streamId) {
  throw new Error(`Broadcast ${broadcastId} has no bound stream.`);
}

console.log(`Rescuing broadcast: ${broadcast.snippet?.title ?? broadcastId}`);
console.log(`Broadcast URL: https://www.youtube.com/watch?v=${broadcastId}`);
console.log(`Bound stream: ${streamId}`);

const stream = await getStream(youtube, streamId);
const ingestionInfo = stream.cdn?.ingestionInfo;
const ingestionAddress = useRtmp
  ? ingestionInfo?.ingestionAddress
  : ingestionInfo?.rtmpsIngestionAddress ?? ingestionInfo?.ingestionAddress;
const streamName = ingestionInfo?.streamName;
if (!ingestionAddress || !streamName) {
  throw new Error(`Stream ${streamId} is missing ingestion info.`);
}

const destinationUrl = `${ingestionAddress.replace(/\/$/, "")}/${streamName}`;
console.log(`Destination: ${redactDestination(destinationUrl)}`);

const { child, exit } = await startFfmpeg(file, destinationUrl, {
  copy: false,
  loop: false,
  ensureAudio: true,
  fps: 30,
  videoBitrate: "4500k",
  audioBitrate: "128k",
  preset: "veryfast",
  extraArgs: [],
  dryRun: false
});

const stop = () => {
  child?.kill("SIGINT");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  await Promise.race([
    waitForStreamActive(youtube, streamId, {
      timeoutMs: 180_000,
      intervalMs: 5_000,
      log: console.log,
      warn: console.warn
    }),
    exit.then((code) => {
      throw new Error(`ffmpeg exited before YouTube stream became active (code ${code}).`);
    })
  ]);

  const latestBroadcast = await getBroadcast(youtube, broadcastId);
  if (latestBroadcast.status?.lifeCycleStatus === "live") {
    console.log("Broadcast is already live.");
  } else {
    console.log("YouTube stream is active. Transitioning broadcast to live...");
    await transitionBroadcast(youtube, broadcastId, "live");
  }
  console.log(`LIVE: https://www.youtube.com/watch?v=${broadcastId}`);

  const code = await exit;
  console.log(`ffmpeg exited with code ${code}.`);

  try {
    await transitionBroadcast(youtube, broadcastId, "complete");
    console.log("Broadcast completed.");
  } catch (error) {
    console.warn(`Could not transition broadcast to complete: ${error instanceof Error ? error.message : String(error)}`);
  }

  process.exitCode = code;
} catch (error) {
  stop();
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
}

async function getBroadcast(youtube, id) {
  const response = await youtube.liveBroadcasts.list({
    part: ["id", "snippet", "status", "contentDetails"],
    id: [id]
  });
  const item = response.data.items?.[0];
  if (!item) {
    throw new Error(`Broadcast not found: ${id}`);
  }
  return item;
}

async function getStream(youtube, id) {
  const response = await youtube.liveStreams.list({
    part: ["id", "snippet", "status", "cdn"],
    id: [id]
  });
  const item = response.data.items?.[0];
  if (!item) {
    throw new Error(`Stream not found: ${id}`);
  }
  return item;
}
