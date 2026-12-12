// node scripts/make-icons.ts
// 홍보용 원본에서 브라우저·앱·홈 화면 아이콘을 만든다. 로컬 Chrome만 사용한다.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "web/public/icons");
const source = readFileSync(join(root, "docs/open-toss-symbol.png")).toString("base64");
const icons = [
  { name: "favicon.png", size: 64 },
  { name: "icon-192.png", size: 192 },
  { name: "icon-512.png", size: 512 },
  // 원본에 여백이 있어도 안드로이드의 원형 안전 영역 안에 심볼이 들어가도록 줄인다.
  { name: "maskable-512.png", size: 512, scale: 0.88, opaque: true },
  { name: "apple-touch-icon.png", size: 180, scale: 0.94, opaque: true },
];

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const images = await page.evaluate(async ({ source, icons }) => {
    const image = new Image();
    image.src = "data:image/png;base64," + source;
    await image.decode();
    return icons.map(({ name, size, scale = 1, opaque }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d")!;
      if (opaque) {
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, size, size);
      }
      ctx.imageSmoothingQuality = "high";
      const margin = Math.round(size * (1 - scale) / 2);
      ctx.drawImage(image, margin, margin, size - 2 * margin, size - 2 * margin);
      return { name, data: canvas.toDataURL().split(",")[1] };
    });
  }, { source, icons });
  for (const { name, data } of images) writeFileSync(join(out, name), Buffer.from(data, "base64"));
} finally {
  await browser.close();
}
