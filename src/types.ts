export type PrivacyStatus = "private" | "unlisted" | "public";
export type Resolution = "240p" | "360p" | "480p" | "720p" | "1080p" | "1440p" | "2160p" | "variable";
export type FrameRate = "30fps" | "60fps" | "variable";
export type LatencyPreference = "normal" | "low" | "ultraLow";
export type TransitionMode = "manual" | "auto";

export interface ClientConfig {
  clientId: string;
  clientSecret: string;
}

export interface ManagedLiveOptions {
  file: string;
  title: string;
  description: string;
  privacyStatus: PrivacyStatus;
  selfDeclaredMadeForKids: boolean;
  scheduledStartTime: string;
  resolution: Resolution;
  frameRate: FrameRate;
  latencyPreference: LatencyPreference;
  enableDvr: boolean;
  recordFromStart: boolean;
  transitionMode: TransitionMode;
  completeOnFinish: boolean;
  useRtmps: boolean;
  streamOptions: FfmpegStreamOptions;
}

export interface FfmpegStreamOptions {
  copy: boolean;
  loop: boolean;
  ensureAudio: boolean;
  fps: number;
  videoBitrate: string;
  audioBitrate: string;
  preset: string;
  height?: number;
  startAt?: string;
  extraArgs: string[];
}

export interface ManualStreamOptions extends FfmpegStreamOptions {
  destinationUrl: string;
}

export interface LiveResources {
  broadcastId: string;
  streamId: string;
  watchUrl: string;
  ingestionUrl: string;
  ingestionAddress: string;
  streamName: string;
}
