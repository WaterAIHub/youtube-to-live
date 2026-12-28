import { cp, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const source = resolve("src", "renderer");
const target = resolve("dist", "renderer");
const preloadSource = resolve("src", "electron", "preload.cjs");
const preloadTarget = resolve("dist", "electron", "preload.cjs");

await mkdir(dirname(target), { recursive: true });
await cp(source, target, { recursive: true });
await mkdir(dirname(preloadTarget), { recursive: true });
await cp(preloadSource, preloadTarget);
