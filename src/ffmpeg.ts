import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

import { redactDestination } from "./config.js";
import type { FfmpegStreamOptions } from "./types.js";

export interface MediaProbe {
  hasAudio: boolean;
  hasVideo: boolean;
}

export async function assertReadableFile(file: string): Promise<void> {
  await access(file);
}

export async function ensureExecutable(binary: string): Promise<void> {
  await resolveExecutable(binary);
}

export async function resolveExecutable(binary: string): Promise<string> {
  const candidates = executableCandidates(binary);
  let lastError: unknown;

  for (const candidate of candidates) {
    try {
      await verifyExecutable(candidate);
      return candidate;
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(`${binary} not found or not executable. Last error: ${String(lastError)}`);
}

async function verifyExecutable(command: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, ["-version"], { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => {
      code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code ?? "unknown"}`));
    });
  });
}

export async function probeMedia(file: string): Promise<MediaProbe> {
  try {
    return await probeMediaWithFfprobe(file);
  } catch (error) {
    if (error instanceof Error && /ffprobe.*(not found|ENOENT)/i.test(error.message)) {
      return probeMediaWithFfmpeg(file);
    }

    throw error;
  }
}

async function probeMediaWithFfprobe(file: string): Promise<MediaProbe> {
  const ffprobe = await resolveExecutable("ffprobe");
  const args = ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", file];

  return new Promise((resolve, reject) => {
    const child = spawn(ffprobe, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe failed: ${stderr.trim() || `exit code ${code ?? "unknown"}`}`));
        return;
      }

      try {
        const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string }> };
        const streams = parsed.streams ?? [];
        resolve({
          hasAudio: streams.some((stream) => stream.codec_type === "audio"),
          hasVideo: streams.some((stream) => stream.codec_type === "video")
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

async function probeMediaWithFfmpeg(file: string): Promise<MediaProbe> {
  const ffmpeg = await resolveExecutable("ffmpeg");
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("exit", () => {
      const hasVideo = /Stream #\d+:\d+.*Video:/i.test(stderr);
      const hasAudio = /Stream #\d+:\d+.*Audio:/i.test(stderr);
      if (!hasVideo && !hasAudio) {
        reject(new Error(`Could not detect media streams with ffmpeg: ${stderr.trim()}`));
        return;
      }

      resolve({ hasAudio, hasVideo });
    });
  });
}

export function buildDestinationUrl(options: { destination?: string; rtmpUrl?: string; streamKey?: string }): string {
  if (options.destination) {
    return options.destination;
  }

  if (!options.rtmpUrl || !options.streamKey) {
    throw new Error("Provide either --destination or both --rtmp-url and --stream-key.");
  }

  return `${options.rtmpUrl.replace(/\/$/, "")}/${options.streamKey}`;
}

export async function buildFfmpegArgs(
  file: string,
  destinationUrl: string,
  options: FfmpegStreamOptions
): Promise<string[]> {
  await assertReadableFile(file);
  const probe = await probeMedia(file);
  if (!probe.hasVideo) {
    throw new Error("Input file does not contain a video stream.");
  }

  if (options.copy && options.ensureAudio && !probe.hasAudio) {
    throw new Error("--copy cannot add silent audio. Remove --copy or pass --no-ensure-audio.");
  }

  const args = ["-hide_banner", "-loglevel", "info"];

  if (options.loop) {
    args.push("-stream_loop", "-1");
  }

  args.push("-re");

  if (options.startAt) {
    args.push("-ss", options.startAt);
  }

  args.push("-i", file);

  const useSilentAudio = options.ensureAudio && !probe.hasAudio;
  if (useSilentAudio) {
    args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
  }

  args.push("-map", "0:v:0");
  if (probe.hasAudio) {
    args.push("-map", "0:a:0");
  } else if (useSilentAudio) {
    args.push("-map", "1:a:0");
  }

  if (options.copy) {
    args.push("-c", "copy");
  } else {
    if (options.height) {
      args.push("-vf", `scale=-2:${options.height}`);
    }

    const gopSize = String(options.fps * 2);
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      options.preset,
      "-tune",
      "zerolatency",
      "-profile:v",
      "high",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(options.fps),
      "-g",
      gopSize,
      "-keyint_min",
      gopSize,
      "-sc_threshold",
      "0",
      "-b:v",
      options.videoBitrate,
      "-maxrate",
      options.videoBitrate,
      "-bufsize",
      multiplyBitrate(options.videoBitrate, 2)
    );

    if (probe.hasAudio || useSilentAudio) {
      args.push("-c:a", "aac", "-b:a", options.audioBitrate, "-ar", "44100", "-ac", "2");
    }
  }

  if (useSilentAudio && !options.loop) {
    args.push("-shortest");
  }

  args.push(...options.extraArgs, "-f", "flv", destinationUrl);
  return args;
}

export async function startFfmpeg(
  file: string,
  destinationUrl: string,
  options: FfmpegStreamOptions
): Promise<{ child?: ChildProcess; exit: Promise<number>; args: string[] }> {
  const ffmpeg = await resolveExecutable("ffmpeg");

  const args = await buildFfmpegArgs(file, destinationUrl, options);
  const displayArgs = args.map((arg) => (arg === destinationUrl ? redactDestination(destinationUrl) : arg));
  console.log(`ffmpeg destination: ${redactDestination(destinationUrl)}`);
  console.log(`ffmpeg args: ${shellQuote(ffmpeg)} ${displayArgs.map(shellQuote).join(" ")}`);

  const child = spawn(ffmpeg, args, {
    stdio: ["ignore", "inherit", "inherit"]
  });

  const exit = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) {
        resolve(130);
      } else {
        resolve(code ?? 1);
      }
    });
  });

  return { child, exit, args };
}

function executableCandidates(binary: string): string[] {
  if (binary.includes("/")) {
    return [binary];
  }

  return [
    ...bundledExecutableCandidates(binary),
    binary,
    join(homedir(), ".local", "bin", binary),
    join(homedir(), "bin", binary),
    join("/opt/homebrew/bin", binary),
    join("/usr/local/bin", binary),
    join("/usr/bin", binary),
    join("/bin", binary)
  ];
}

function bundledExecutableCandidates(binary: string): string[] {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!resourcesPath || process.platform !== "darwin") {
    return [];
  }

  return [join(resourcesPath, "bin", `darwin-${process.arch}`, binary)];
}

function multiplyBitrate(value: string, factor: number): string {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)([kKmM]?)$/);
  if (!match) {
    return value;
  }

  const number = Number(match[1]) * factor;
  return `${Math.round(number)}${match[2]}`;
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9_/:=@.,+-]+$/.test(value)) {
    return value;
  }

  return `'${value.replaceAll("'", "'\\''")}'`;
}
