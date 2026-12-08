// 홈 화면 아이콘(PNG)을 만든다. web/public/icon.svg와 같은 그림을 직접 계산해 그리므로
// 외부 도구가 필요 없고, 결과 파일에 메타데이터가 들어가지 않는다.
//   node scripts/make-icons.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join, resolve } from "node:path";

const OUT = resolve(import.meta.dirname, "../web/public/icons");
const BRAND = [0x2f, 0x6b, 0xff];
const WHITE = [0xff, 0xff, 0xff];
const SS = 4; // 가장자리를 부드럽게 하려고 한 픽셀을 SS×SS번 나눠 본다

type Shape = {
  /** 배경: 둥근 사각형(투명 모서리)이면 반지름 비율, 꽉 채우면 0 */
  cornerRatio: number;
  /** 고리 크기 배율. 마스크 아이콘은 가장자리가 잘리므로 줄인다. */
  scale: number;
};

/** 0..1 좌표의 한 점이 무슨 색인지. null이면 투명. */
function colorAt(x: number, y: number, shape: Shape): number[] | null {
  const r = shape.cornerRatio;
  if (r > 0) {
    const dx = Math.max(r - x, 0, x - (1 - r));
    const dy = Math.max(r - y, 0, y - (1 - r));
    if (dx * dx + dy * dy > r * r) return null;
  }
  const d = Math.hypot(x - 0.5, y - 0.5) / shape.scale;
  if (d <= 3.5 / 64) return WHITE;
  if (d >= 10 / 64 && d <= 16 / 64) return WHITE;
  return BRAND;
}

function render(size: number, shape: Shape): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    const row = py * (size * 4 + 1);
    raw[row] = 0; // 필터 없음
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size, shape);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const at = row + 1 + px * 4;
      if (a > 0) { raw[at] = Math.round(r / a); raw[at + 1] = Math.round(g / a); raw[at + 2] = Math.round(b / a); }
      raw[at + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return png(size, raw);
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function png(size: number, raw: Buffer): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8; // 채널당 8비트
  head[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const ROUNDED: Shape = { cornerRatio: 16 / 64, scale: 1 };
const FILES: [string, number, Shape][] = [
  ["icon-192.png", 192, ROUNDED],
  ["icon-512.png", 512, ROUNDED],
  // 안드로이드가 원·물방울 모양으로 자르는 아이콘. 그림을 가운데 80% 안에 둔다.
  ["maskable-512.png", 512, { cornerRatio: 0, scale: 0.78 }],
  // 아이폰 홈 화면. 모서리는 iOS가 깎으므로 꽉 채운다.
  ["apple-touch-icon.png", 180, { cornerRatio: 0, scale: 0.92 }],
];

mkdirSync(OUT, { recursive: true });
for (const [name, size, shape] of FILES) {
  writeFileSync(join(OUT, name), render(size, shape));
  console.log(`${name}  ${size}×${size}`);
}
