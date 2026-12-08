import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** 서비스 워커에 빌드 번호를 넣는다. 번호가 바뀌면 폰이 이전 화면 보관분을 지운다. */
const serviceWorker = (): Plugin => ({
  name: "open-toss-service-worker",
  apply: "build",
  generateBundle() {
    const source = readFileSync(resolve(import.meta.dirname, "web/sw.js"), "utf8");
    this.emitFile({ type: "asset", fileName: "sw.js", source: source.replace("__BUILD__", Date.now().toString(36)) });
  },
});

export default defineConfig({
  root: "web",
  plugins: [react(), serviceWorker()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": `http://127.0.0.1:${process.env.OPEN_TOSS_PORT ?? 8787}` } },
});
