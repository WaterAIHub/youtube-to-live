import "dotenv/config";

import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { google } from "googleapis";

import type { ClientConfig } from "./types.js";

export type GoogleOAuth2Client = InstanceType<typeof google.auth.OAuth2>;

const DEFAULT_APP_DIR = join(homedir(), ".config", "youtube-to-live");

export const DEFAULT_TOKEN_FILE = join(DEFAULT_APP_DIR, "token.json");
export const OAUTH_SCOPES = ["https://www.googleapis.com/auth/youtube"];

interface GoogleClientSecrets {
  installed?: {
    client_id?: string;
    client_secret?: string;
  };
  web?: {
    client_id?: string;
    client_secret?: string;
  };
}

export function resolvePath(path: string): string {
  return path.startsWith("~") ? join(homedir(), path.slice(1)) : resolve(path);
}

export async function ensureParentDir(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
}

export async function readJsonFile<T>(path: string): Promise<T> {
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw) as T;
}

export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await ensureParentDir(path);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

export async function loadClientConfig(clientSecretsPath?: string): Promise<ClientConfig> {
  const secretsPath = clientSecretsPath ?? process.env.GOOGLE_CLIENT_SECRETS;
  if (secretsPath) {
    const secrets = await readJsonFile<GoogleClientSecrets>(resolvePath(secretsPath));
    const source = secrets.installed ?? secrets.web;
    if (source?.client_id && source.client_secret) {
      return {
        clientId: source.client_id,
        clientSecret: source.client_secret
      };
    }

    throw new Error(`OAuth client secret file is missing installed.client_id/client_secret: ${secretsPath}`);
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "Missing Google OAuth credentials. Set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET or GOOGLE_CLIENT_SECRETS."
    );
  }

  return { clientId, clientSecret };
}

export async function createOAuthClient(options: {
  redirectUri?: string;
  clientSecretsPath?: string;
}): Promise<GoogleOAuth2Client> {
  const { clientId, clientSecret } = await loadClientConfig(options.clientSecretsPath);
  return new google.auth.OAuth2(clientId, clientSecret, options.redirectUri);
}

export function redactDestination(destinationUrl: string): string {
  const slash = destinationUrl.lastIndexOf("/");
  if (slash === -1) {
    return "<redacted>";
  }

  return `${destinationUrl.slice(0, slash + 1)}<stream-key>`;
}
