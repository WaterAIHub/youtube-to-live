import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const buildDir = resolve("build");
const iconsetDir = join(buildDir, "icon.iconset");
const basePng = join(buildDir, "icon-1024.png");
const icnsPath = join(buildDir, "icon.icns");
const CRC_TABLE = createCrcTable();

await mkdir(buildDir, { recursive: true });
await rm(iconsetDir, { recursive: true, force: true });
await mkdir(iconsetDir, { recursive: true });
await writeFile(basePng, createIconPng(1024));

const sizes = [
  [16, "icon_16x16.png"],
  [32, "icon_16x16@2x.png"],
  [32, "icon_32x32.png"],
  [64, "icon_32x32@2x.png"],
  [128, "icon_128x128.png"],
  [256, "icon_128x128@2x.png"],
  [256, "icon_256x256.png"],
  [512, "icon_256x256@2x.png"],
  [512, "icon_512x512.png"],
  [1024, "icon_512x512@2x.png"]
];

for (const [size, name] of sizes) {
  const output = join(iconsetDir, name);
  run("sips", ["-z", String(size), String(size), basePng, "--out", output]);
}

await rm(icnsPath, { force: true });
run("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath]);
console.log(`Wrote ${icnsPath}`);

function createIconPng(size) {
  const pixels = Buffer.alloc(size * size * 4);

  drawRoundedRect(pixels, size, 76, 76, 872, 872, 205, [15, 15, 16, 255]);
  drawRoundedRect(pixels, size, 190, 280, 644, 464, 92, [255, 0, 51, 255]);
  drawRoundedRect(pixels, size, 228, 318, 568, 388, 62, [255, 32, 76, 255]);
  drawTriangle(pixels, size, [442, 386], [442, 638], [648, 512], [255, 255, 255, 255]);
  drawCircle(pixels, size, 794, 208, 76, [255, 255, 255, 255]);
  drawCircle(pixels, size, 794, 208, 44, [255, 0, 51, 255]);
  drawCircle(pixels, size, 794, 208, 24, [255, 255, 255, 255]);

  return encodePng(size, size, pixels);
}

function drawRoundedRect(buffer, canvasSize, x, y, width, height, radius, color) {
  const x2 = x + width;
  const y2 = y + height;
  for (let py = Math.max(0, y); py < Math.min(canvasSize, y2); py += 1) {
    for (let px = Math.max(0, x); px < Math.min(canvasSize, x2); px += 1) {
      if (insideRoundedRect(px + 0.5, py + 0.5, x, y, width, height, radius)) {
        setPixel(buffer, canvasSize, px, py, color);
      }
    }
  }
}

function insideRoundedRect(px, py, x, y, width, height, radius) {
  const innerX = px < x + radius ? x + radius : px > x + width - radius ? x + width - radius : px;
  const innerY = py < y + radius ? y + radius : py > y + height - radius ? y + height - radius : py;
  const dx = px - innerX;
  const dy = py - innerY;
  return dx * dx + dy * dy <= radius * radius;
}

function drawCircle(buffer, canvasSize, cx, cy, radius, color) {
  const x1 = Math.max(0, Math.floor(cx - radius));
  const x2 = Math.min(canvasSize, Math.ceil(cx + radius));
  const y1 = Math.max(0, Math.floor(cy - radius));
  const y2 = Math.min(canvasSize, Math.ceil(cy + radius));
  const r2 = radius * radius;

  for (let py = y1; py < y2; py += 1) {
    for (let px = x1; px < x2; px += 1) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) {
        setPixel(buffer, canvasSize, px, py, color);
      }
    }
  }
}

function drawTriangle(buffer, canvasSize, a, b, c, color) {
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const maxX = Math.min(canvasSize, Math.ceil(Math.max(a[0], b[0], c[0])));
  const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const maxY = Math.min(canvasSize, Math.ceil(Math.max(a[1], b[1], c[1])));

  for (let py = minY; py < maxY; py += 1) {
    for (let px = minX; px < maxX; px += 1) {
      if (insideTriangle(px + 0.5, py + 0.5, a, b, c)) {
        setPixel(buffer, canvasSize, px, py, color);
      }
    }
  }
}

function insideTriangle(px, py, a, b, c) {
  const area = edge(a, b, c);
  const w1 = edge([px, py], b, c);
  const w2 = edge(a, [px, py], c);
  const w3 = edge(a, b, [px, py]);
  return area < 0 ? w1 <= 0 && w2 <= 0 && w3 <= 0 : w1 >= 0 && w2 >= 0 && w3 >= 0;
}

function edge(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function setPixel(buffer, size, x, y, color) {
  const index = (y * size + x) * 4;
  buffer[index] = color[0];
  buffer[index + 1] = color[1];
  buffer[index + 2] = color[2];
  buffer[index + 3] = color[3];
}

function encodePng(width, height, pixels) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  return Buffer.concat([uint32(data.length), typeBuffer, data, uint32(crc32(Buffer.concat([typeBuffer, data])))]);
}

function uint32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createCrcTable() {
  return new Uint32Array(256).map((_, index) => {
  let c = index;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} failed with code ${result.status}`);
  }
}
