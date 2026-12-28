#!/usr/bin/env node

import { Command } from "commander";

import { authorizeWithBrowser, loadAuthorizedClient } from "./auth.js";
import { DEFAULT_TOKEN_FILE, redactDestination, resolvePath } from "./config.js";
import { buildDestinationUrl, ensureExecutable, startFfmpeg } from "./ffmpeg.js";
import type { FfmpegStreamOptions, ManagedLiveOptions, TransitionMode } from "./types.js";
import {
  createLiveResources,
  getBroadcastLifeCycleStatus,
  getYouTubeClient,
  parseFrameRate,
  parseLatencyPreference,
  parsePrivacyStatus,
  parseResolution,
  transitionBroadcast,
  waitForStreamActive
} from "./youtube.js";

const program = new Command();

program
  .name("youtube-to-live")
  .description("Stream local video files into a real YouTube Live broadcast.")
  .version("0.1.0");

program
  .command("auth")
  .description("Authorize YouTube access and store a refresh token locally.")
  .option("--client-secrets <path>", "Google OAuth client_secret JSON path")
  .option("--token-file <path>", "OAuth token output path", DEFAULT_TOKEN_FILE)
  .option("--no-open", "Print the OAuth URL without opening a browser")
  .action(async (options) => {
    await authorizeWithBrowser({
      clientSecretsPath: options.clientSecrets,
      tokenFile: options.tokenFile,
      openBrowser: options.open
    });
  });

program
  .command("go-live")
  .description("Create a YouTube Live broadcast, bind a stream, push a local file, and optionally transition live.")
  .argument("<file>", "Local video file")
  .requiredOption("--title <title>", "Broadcast title")
  .option("--description <text>", "Broadcast description", "")
  .option("--privacy <status>", "private, unlisted, or public", "public")
  .option("--made-for-kids", "Declare the broadcast as made for kids", false)
  .option("--start-time <iso>", "Scheduled start time; defaults to 60 seconds from now")
  .option("--resolution <value>", "240p, 360p, 480p, 720p, 1080p, 1440p, 2160p, or variable", "variable")
  .option("--frame-rate <value>", "30fps, 60fps, or variable", "variable")
  .option("--latency <value>", "normal, low, or ultraLow", "normal")
  .option("--transition <mode>", "manual API transition or YouTube auto-start", "manual")
  .option("--no-complete", "Do not transition the broadcast to complete when ffmpeg exits")
  .option("--no-rtmps", "Use RTMP instead of RTMPS when YouTube returns both")
  .option("--no-dvr", "Disable DVR on the live broadcast")
  .option("--no-record", "Do not record from the start")
  .option("--client-secrets <path>", "Google OAuth client_secret JSON path")
  .option("--token-file <path>", "OAuth token path", DEFAULT_TOKEN_FILE)
  .addOption(ffmpegOption("--copy", "Copy input codecs instead of re-encoding; input must already be RTMP-compatible", false))
  .addOption(ffmpegOption("--loop", "Loop the file forever", false))
  .addOption(ffmpegOption("--no-ensure-audio", "Do not add silent AAC audio when the input has no audio"))
  .option("--fps <number>", "Output FPS for re-encoding", parsePositiveInt, 30)
  .option("--video-bitrate <value>", "Video bitrate for re-encoding", "4500k")
  .option("--audio-bitrate <value>", "Audio bitrate for re-encoding", "128k")
  .option("--preset <value>", "libx264 preset", "veryfast")
  .option("--height <pixels>", "Scale output height while preserving aspect ratio", parsePositiveInt)
  .option("--start-at <timestamp>", "Seek input before streaming, e.g. 00:10:00")
  .option("--extra-ffmpeg-arg <arg>", "Pass an extra ffmpeg output argument; repeatable", collect, [])
  .action(async (file, options) => {
    const transitionMode = parseTransitionMode(options.transition);
    const scheduledStartTime = options.startTime ?? new Date(Date.now() + 60_000).toISOString();

    const managedOptions: ManagedLiveOptions = {
      file: resolvePath(file),
      title: options.title,
      description: options.description,
      privacyStatus: parsePrivacyStatus(options.privacy),
      selfDeclaredMadeForKids: Boolean(options.madeForKids),
      scheduledStartTime,
      resolution: parseResolution(options.resolution),
      frameRate: parseFrameRate(options.frameRate),
      latencyPreference: parseLatencyPreference(options.latency),
      enableDvr: Boolean(options.dvr),
      recordFromStart: Boolean(options.record),
      transitionMode,
      completeOnFinish: Boolean(options.complete),
      useRtmps: Boolean(options.rtmps),
      streamOptions: parseFfmpegOptions(options)
    };

    await runManagedLive(managedOptions, {
      clientSecretsPath: options.clientSecrets,
      tokenFile: options.tokenFile
    });
  });

program
  .command("stream")
  .description("Push a local file to an existing YouTube Live stream key without using the YouTube API.")
  .argument("<file>", "Local video file")
  .option("--destination <url>", "Full RTMP/RTMPS destination URL including stream key")
  .option("--rtmp-url <url>", "RTMP/RTMPS ingestion URL, e.g. rtmp://a.rtmp.youtube.com/live2")
  .option("--stream-key <key>", "YouTube stream key")
  .addOption(ffmpegOption("--copy", "Copy input codecs instead of re-encoding; input must already be RTMP-compatible", false))
  .addOption(ffmpegOption("--loop", "Loop the file forever", false))
  .addOption(ffmpegOption("--no-ensure-audio", "Do not add silent AAC audio when the input has no audio"))
  .option("--fps <number>", "Output FPS for re-encoding", parsePositiveInt, 30)
  .option("--video-bitrate <value>", "Video bitrate for re-encoding", "4500k")
  .option("--audio-bitrate <value>", "Audio bitrate for re-encoding", "128k")
  .option("--preset <value>", "libx264 preset", "veryfast")
  .option("--height <pixels>", "Scale output height while preserving aspect ratio", parsePositiveInt)
  .option("--start-at <timestamp>", "Seek input before streaming, e.g. 00:10:00")
  .option("--extra-ffmpeg-arg <arg>", "Pass an extra ffmpeg output argument; repeatable", collect, [])
  .action(async (file, options) => {
    const destinationUrl = buildDestinationUrl({
      destination: options.destination,
      rtmpUrl: options.rtmpUrl,
      streamKey: options.streamKey
    });

    const { child, exit } = await startFfmpeg(resolvePath(file), destinationUrl, parseFfmpegOptions(options));
    attachShutdownHandler(child);
    const code = await exit;
    process.exitCode = code;
  });

program
  .command("doctor")
  .description("Check local tools and config needed by the project.")
  .option("--token-file <path>", "OAuth token path", DEFAULT_TOKEN_FILE)
  .action(async (options) => {
    await checkTool("ffmpeg");
    await checkTool("ffprobe", true);
    console.log(`Default token file: ${resolvePath(options.tokenFile)}`);
    console.log("Google OAuth credentials: set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET or GOOGLE_CLIENT_SECRETS.");
  });

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function runManagedLive(
  options: ManagedLiveOptions,
  authOptions: { clientSecretsPath?: string; tokenFile?: string }
): Promise<void> {
  const auth = await loadAuthorizedClient(authOptions);
  const youtube = getYouTubeClient(auth);

  console.log("Creating YouTube live broadcast and ingestion stream...");
  const resources = await createLiveResources(youtube, options);
  console.log(`Broadcast URL: ${resources.watchUrl}`);
  console.log(`Ingestion URL: ${redactDestination(resources.ingestionUrl)}`);

  const { child, exit } = await startFfmpeg(options.file, resources.ingestionUrl, options.streamOptions);
  attachShutdownHandler(child);

  try {
    if (options.transitionMode === "manual") {
      await Promise.race([
        waitForStreamActive(youtube, resources.streamId, { timeoutMs: 180_000, intervalMs: 5_000 }).then(async () => {
          await ensureBroadcastLive(youtube, resources.broadcastId);
        }),
        exit.then((code) => {
          throw new Error(`ffmpeg exited before YouTube reported an active stream (exit code ${code}).`);
        })
      ]);
    } else if (options.transitionMode === "auto") {
      console.log("YouTube auto-start is enabled; waiting for ffmpeg to finish.");
    }

    const code = await exit;
    console.log(`ffmpeg exited with code ${code}.`);

    if (options.completeOnFinish) {
      try {
        await transitionBroadcast(youtube, resources.broadcastId, "complete");
      } catch (error) {
        console.warn(`Could not transition broadcast to complete: ${String(error)}`);
      }
    }

    process.exitCode = code;
  } catch (error) {
    child?.kill("SIGINT");
    throw error;
  }
}

function parseFfmpegOptions(options: Record<string, unknown>): FfmpegStreamOptions {
  return {
    copy: Boolean(options.copy),
    loop: Boolean(options.loop),
    ensureAudio: Boolean(options.ensureAudio),
    fps: Number(options.fps),
    videoBitrate: String(options.videoBitrate),
    audioBitrate: String(options.audioBitrate),
    preset: String(options.preset),
    height: options.height === undefined ? undefined : Number(options.height),
    startAt: options.startAt === undefined ? undefined : String(options.startAt),
    extraArgs: Array.isArray(options.extraFfmpegArg) ? options.extraFfmpegArg.map(String) : []
  };
}

function attachShutdownHandler(child: { kill(signal: NodeJS.Signals): boolean } | undefined): void {
  if (!child) {
    return;
  }

  const stop = () => {
    child.kill("SIGINT");
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

function parseTransitionMode(value: string): TransitionMode {
  if (value === "manual" || value === "auto") {
    return value;
  }

  throw new Error("--transition must be one of manual, auto.");
}

async function ensureBroadcastLive(youtube: ReturnType<typeof getYouTubeClient>, broadcastId: string): Promise<void> {
  const status = await getBroadcastLifeCycleStatus(youtube, broadcastId);
  if (status === "live" || status === "liveStarting") {
    console.log(`Broadcast already ${status}.`);
    return;
  }

  await transitionBroadcast(youtube, broadcastId, "live");
}

function parsePositiveInt(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, got: ${value}`);
  }

  return parsed;
}

function collect(value: string, previous: string[]): string[] {
  previous.push(value);
  return previous;
}

function ffmpegOption(flags: string, description: string, defaultValue?: boolean) {
  return new Command().createOption(flags, description).default(defaultValue);
}

async function checkTool(binary: string, optional = false): Promise<void> {
  try {
    await ensureExecutable(binary);
    console.log(`${binary}: ok`);
  } catch (error) {
    const label = optional ? "optional; ffmpeg fallback will be used" : "missing or not executable";
    console.log(`${binary}: ${label} (${String(error)})`);
  }
}
