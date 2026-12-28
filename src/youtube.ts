import { createReadStream } from "node:fs";
import { extname } from "node:path";
import { google, youtube_v3 } from "googleapis";

import type { GoogleOAuth2Client } from "./config.js";
import { validateBroadcastTitle } from "./title.js";
import type { FrameRate, LatencyPreference, LiveResources, ManagedLiveOptions, PrivacyStatus, Resolution } from "./types.js";

export function getYouTubeClient(auth: GoogleOAuth2Client): youtube_v3.Youtube {
  return google.youtube({ version: "v3", auth });
}

export async function createLiveResources(
  youtube: youtube_v3.Youtube,
  options: ManagedLiveOptions
): Promise<LiveResources> {
  validateBroadcastTitle(options.title);

  const broadcast = await youtube.liveBroadcasts.insert({
    part: ["snippet", "contentDetails", "status"],
    requestBody: {
      snippet: {
        title: options.title,
        description: options.description,
        scheduledStartTime: options.scheduledStartTime
      },
      status: {
        privacyStatus: options.privacyStatus,
        selfDeclaredMadeForKids: options.selfDeclaredMadeForKids
      },
      contentDetails: {
        enableAutoStart: true,
        enableAutoStop: options.completeOnFinish,
        enableDvr: options.enableDvr,
        latencyPreference: options.latencyPreference,
        monitorStream: {
          enableMonitorStream: false
        },
        recordFromStart: options.recordFromStart
      }
    }
  });

  const broadcastId = requireId(broadcast.data.id, "broadcast");

  const stream = await youtube.liveStreams.insert({
    part: ["snippet", "cdn", "contentDetails", "status"],
    requestBody: {
      snippet: {
        title: `${options.title} input`,
        description: "Created by youtube-to-live"
      },
      cdn: {
        ingestionType: "rtmp",
        resolution: options.resolution,
        frameRate: options.frameRate
      },
      contentDetails: {
        isReusable: false
      }
    }
  });

  const streamId = requireId(stream.data.id, "stream");

  await youtube.liveBroadcasts.bind({
    part: ["id", "snippet", "contentDetails", "status"],
    id: broadcastId,
    streamId
  });

  const ingestionInfo = stream.data.cdn?.ingestionInfo;
  const streamName = requireId(ingestionInfo?.streamName, "stream name");
  const ingestionAddress = options.useRtmps
    ? ingestionInfo?.rtmpsIngestionAddress ?? ingestionInfo?.ingestionAddress
    : ingestionInfo?.ingestionAddress;

  if (!ingestionAddress) {
    throw new Error("YouTube did not return an ingestion address.");
  }

  return {
    broadcastId,
    streamId,
    watchUrl: `https://www.youtube.com/watch?v=${broadcastId}`,
    ingestionUrl: `${ingestionAddress.replace(/\/$/, "")}/${streamName}`,
    ingestionAddress,
    streamName
  };
}

export async function waitForStreamActive(
  youtube: youtube_v3.Youtube,
  streamId: string,
  options: { timeoutMs: number; intervalMs: number; log?: (message: string) => void; warn?: (message: string) => void }
): Promise<void> {
  const start = Date.now();
  let lastStatus = "unknown";
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;

  while (Date.now() - start < options.timeoutMs) {
    const stream = await getStream(youtube, streamId);
    const streamStatus = stream.status?.streamStatus ?? "unknown";
    const health = stream.status?.healthStatus?.status ?? "unknown";
    const issues = stream.status?.healthStatus?.configurationIssues ?? [];

    if (streamStatus !== lastStatus) {
      log(`YouTube stream status: ${streamStatus}; health: ${health}`);
      lastStatus = streamStatus;
    }

    for (const issue of issues) {
      warn(`YouTube health issue [${issue.severity ?? "unknown"}]: ${issue.reason ?? issue.type ?? "unknown"}`);
    }

    if (streamStatus === "active") {
      return;
    }

    if (streamStatus === "error") {
      throw new Error("YouTube reported stream status=error.");
    }

    await sleep(options.intervalMs);
  }

  throw new Error(`Timed out waiting for YouTube stream to become active after ${Math.round(options.timeoutMs / 1000)}s.`);
}

export async function transitionBroadcast(
  youtube: youtube_v3.Youtube,
  broadcastId: string,
  status: "testing" | "live" | "complete"
): Promise<void> {
  const response = await youtube.liveBroadcasts.transition({
    part: ["id", "snippet", "contentDetails", "status"],
    id: broadcastId,
    broadcastStatus: status
  });

  console.log(`Broadcast ${broadcastId} transitioned to ${response.data.status?.lifeCycleStatus ?? status}.`);
}

export async function getBroadcastLifeCycleStatus(
  youtube: youtube_v3.Youtube,
  broadcastId: string
): Promise<string | undefined> {
  const response = await youtube.liveBroadcasts.list({
    part: ["status"],
    id: [broadcastId]
  });

  return response.data.items?.[0]?.status?.lifeCycleStatus ?? undefined;
}

export async function setVideoThumbnail(
  youtube: youtube_v3.Youtube,
  videoId: string,
  thumbnailPath: string
): Promise<void> {
  await youtube.thumbnails.set({
    videoId,
    media: {
      mimeType: thumbnailMimeType(thumbnailPath),
      body: createReadStream(thumbnailPath)
    }
  });
}

export function parsePrivacyStatus(value: string): PrivacyStatus {
  if (value === "private" || value === "unlisted" || value === "public") {
    return value;
  }

  throw new Error("--privacy must be one of private, unlisted, public.");
}

export function parseResolution(value: string): Resolution {
  const allowed: Resolution[] = ["240p", "360p", "480p", "720p", "1080p", "1440p", "2160p", "variable"];
  if (allowed.includes(value as Resolution)) {
    return value as Resolution;
  }

  throw new Error(`--resolution must be one of ${allowed.join(", ")}.`);
}

export function parseFrameRate(value: string): FrameRate {
  const allowed: FrameRate[] = ["30fps", "60fps", "variable"];
  if (allowed.includes(value as FrameRate)) {
    return value as FrameRate;
  }

  throw new Error(`--frame-rate must be one of ${allowed.join(", ")}.`);
}

export function parseLatencyPreference(value: string): LatencyPreference {
  const allowed: LatencyPreference[] = ["normal", "low", "ultraLow"];
  if (allowed.includes(value as LatencyPreference)) {
    return value as LatencyPreference;
  }

  throw new Error(`--latency must be one of ${allowed.join(", ")}.`);
}

export function thumbnailMimeType(path: string): "image/jpeg" | "image/png" {
  const extension = extname(path).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") {
    return "image/jpeg";
  }

  if (extension === ".png") {
    return "image/png";
  }

  throw new Error("Thumbnail must be a JPG or PNG image.");
}

async function getStream(youtube: youtube_v3.Youtube, streamId: string): Promise<youtube_v3.Schema$LiveStream> {
  const response = await youtube.liveStreams.list({
    part: ["status"],
    id: [streamId]
  });

  const stream = response.data.items?.[0];
  if (!stream) {
    throw new Error(`YouTube stream not found: ${streamId}`);
  }

  return stream;
}

function requireId(value: string | null | undefined, label: string): string {
  if (!value) {
    throw new Error(`YouTube did not return a ${label} id.`);
  }

  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
