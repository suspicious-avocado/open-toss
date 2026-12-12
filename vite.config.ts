import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// 정적 데모: 서버 없이 보는 화면을 따로 빌드한다 (`npm run build:demo`).
// 가짜 서버와 가짜 데이터가 함께 묶이고, 저장소 이름 아래 주소(GitHub Pages)에서 열리게 경로를 맞춘다.
const STATIC_DEMO = process.env.VITE_STATIC_DEMO === "1";
const DEMO_BASE = (process.env.OPEN_TOSS_DEMO_BASE ?? "/open-toss/").replace(/\/*$/, "/");
const DEMO_OUT = "dist-demo";
const FIXTURES = resolve(process.env.OPEN_TOSS_DEMO_FIXTURES ?? resolve(import.meta.dirname, "web/src/static-demo/fixtures.json"));

/** 서비스 워커에 빌드 번호를 넣는다. 번호가 바뀌면 폰이 이전 화면 보관분을 지운다. */
const serviceWorker = (): Plugin => ({
  name: "open-toss-service-worker",
  apply: "build",
  generateBundle() {
    const source = readFileSync(resolve(import.meta.dirname, "web/sw.js"), "utf8");
    this.emitFile({ type: "asset", fileName: "sw.js", source: source.replace("__BUILD__", Date.now().toString(36)) });
  },
});

/** 정적 데모의 가짜 데이터를 묶음에 넣는다. 평소 빌드에서는 이 모듈을 부르는 코드가 없어 아무것도 넣지 않는다. */
const demoFixtures = (): Plugin => {
  const id = "virtual:open-toss-demo-fixtures";
  return {
    name: "open-toss-demo-fixtures",
    resolveId: (source) => (source === id ? `\0${id}` : null),
    load(loaded) {
      if (loaded !== `\0${id}`) return null;
      if (!STATIC_DEMO) return "export default null;";
      if (!existsSync(FIXTURES)) this.error("정적 데모의 가짜 데이터가 없습니다. `npm run demo:fixtures`를 먼저 실행하세요.");
      return `export default ${JSON.stringify(JSON.parse(readFileSync(FIXTURES, "utf8")))};`;
    },
  };
};

/** 정적 데모의 앱 정보 파일: 주소가 저장소 이름 아래에 놓이므로 시작 주소와 아이콘 경로를 거기에 맞춘다. */
let outDir = "";
const demoManifest = (): Plugin => ({
  name: "open-toss-demo-manifest",
  apply: "build",
  configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
  closeBundle() {
    const file = resolve(outDir, "manifest.webmanifest");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { id: string; start_url: string; scope: string; icons: { src: string }[] };
    const under = (path: string) => DEMO_BASE + path.replace(/^\//, "");
    Object.assign(manifest, { id: DEMO_BASE, start_url: DEMO_BASE, scope: DEMO_BASE, icons: manifest.icons.map((icon) => ({ ...icon, src: under(icon.src) })) });
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  },
});

export default defineConfig({
  root: "web",
  base: STATIC_DEMO ? DEMO_BASE : "/",
  define: { __STATIC_DEMO__: JSON.stringify(STATIC_DEMO) },
  plugins: [react(), demoFixtures(), ...(STATIC_DEMO ? [demoManifest()] : [serviceWorker()])],
  build: {
    outDir: STATIC_DEMO ? DEMO_OUT : "dist",
    emptyOutDir: true,
    rolldownOptions: STATIC_DEMO ? { input: [resolve("web/index.html"), resolve("web/watch/index.html"), resolve("web/watch/loan/index.html")] } : {},
  },
  server: { proxy: { "/api": `http://127.0.0.1:${process.env.OPEN_TOSS_PORT ?? 8787}` } },
});
