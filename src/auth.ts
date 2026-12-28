import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import open from "open";

import {
  createOAuthClient,
  DEFAULT_TOKEN_FILE,
  OAUTH_SCOPES,
  readJsonFile,
  resolvePath,
  writeJsonFile,
  type GoogleOAuth2Client
} from "./config.js";

interface AuthOptions {
  clientSecretsPath?: string;
  tokenFile?: string;
  openBrowser: boolean;
  timeoutMs?: number;
}

interface LoadAuthOptions {
  clientSecretsPath?: string;
  tokenFile?: string;
}

export async function authorizeWithBrowser(options: AuthOptions): Promise<void> {
  const tokenFile = resolvePath(options.tokenFile ?? DEFAULT_TOKEN_FILE);
  const state = randomBytes(16).toString("hex");

  let resolveCallback: (() => void) | undefined;
  let rejectCallback: ((error: Error) => void) | undefined;

  const callbackPromise = new Promise<void>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  const server = http.createServer();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
  const oauth2Client = await createOAuthClient({
    redirectUri,
    clientSecretsPath: options.clientSecretsPath
  });

  server.on("request", async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", redirectUri);
      if (url.pathname !== "/oauth2callback") {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      if (url.searchParams.get("state") !== state) {
        response.writeHead(400);
        response.end("OAuth state mismatch. Please run auth again.");
        rejectCallback?.(new Error("OAuth state mismatch"));
        return;
      }

      const error = url.searchParams.get("error");
      if (error) {
        response.writeHead(400);
        response.end(`OAuth failed: ${error}`);
        rejectCallback?.(new Error(`OAuth failed: ${error}`));
        return;
      }

      const code = url.searchParams.get("code");
      if (!code) {
        response.writeHead(400);
        response.end("Missing OAuth code.");
        rejectCallback?.(new Error("Missing OAuth code"));
        return;
      }

      const { tokens } = await oauth2Client.getToken(code);
      await writeJsonFile(tokenFile, tokens);

      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      response.end("YouTube authorization saved. You can close this tab and return to the terminal.");
      resolveCallback?.();
    } catch (error) {
      response.writeHead(500);
      response.end("Authorization failed. See terminal output.");
      rejectCallback?.(error instanceof Error ? error : new Error(String(error)));
    }
  });

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: OAUTH_SCOPES,
    state
  });

  console.log("Open this URL to authorize YouTube access:");
  console.log(authUrl);

  if (options.openBrowser) {
    await open(authUrl);
  }

  try {
    await withTimeout(callbackPromise, options.timeoutMs ?? 10 * 60 * 1000, "Timed out waiting for OAuth callback");
    console.log(`Saved OAuth token: ${tokenFile}`);
  } finally {
    server.close();
  }
}

export async function loadAuthorizedClient(options: LoadAuthOptions): Promise<GoogleOAuth2Client> {
  const tokenFile = resolvePath(options.tokenFile ?? DEFAULT_TOKEN_FILE);
  const oauth2Client = await createOAuthClient({
    clientSecretsPath: options.clientSecretsPath
  });

  const tokens = await readJsonFile<Record<string, unknown>>(tokenFile);
  oauth2Client.setCredentials(tokens);

  oauth2Client.on("tokens", async (newTokens) => {
    try {
      const existing = await readExistingToken(tokenFile);
      await writeJsonFile(tokenFile, { ...existing, ...newTokens });
    } catch (error) {
      console.warn(`Could not persist refreshed OAuth token: ${String(error)}`);
    }
  });

  return oauth2Client;
}

async function readExistingToken(path: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}
