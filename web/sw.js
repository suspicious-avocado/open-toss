// 서비스 워커: 앱 화면(HTML·JS·CSS)만 폰에 보관해 빨리 뜨게 하고,
// 컴퓨터에 닿지 않을 때도 "연결할 수 없음" 화면을 보여 준다.
// 금융 데이터(/api, /mcp)는 절대 보관하지 않고 항상 서버에서 받는다.
const BUILD = "__BUILD__"; // 빌드할 때마다 바뀌어 이전 보관분을 지운다
const CACHE = `open-toss-shell-${BUILD}`;

// 설치되는 순간 앱 화면을 미리 보관한다. 그래야 처음 연 직후에도 "인터넷이 끊겨도 열리는 앱"으로 인정받아
// 브라우저가 설치 버튼을 내준다 (다음 방문까지 기다리지 않는다).
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png"];
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (path) => {
      const res = await fetch(new Request(path, { cache: "reload" }));
      if (res.ok) await cache.put(path, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/mcp/")) return;

  // 이름에 내용 해시가 들어간 파일은 바뀌지 않으므로 보관분을 먼저 쓴다.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  // 화면 이동은 서버가 먼저다. 서버에 닿지 않을 때만 보관해 둔 앱 화면을 쓴다.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        // 주소에 연결 코드가 붙어 있을 수 있으므로 항상 "/" 이름으로만 보관한다.
        if (res.ok && res.headers.get("content-type")?.includes("text/html")) cache.put("/", res.clone());
        return res;
      } catch {
        // 컴퓨터에 닿지 않을 때: 보관해 둔 앱 화면을 열어 "연결할 수 없음"을 보여 준다.
        return (await cache.match("/")) ?? new Response("<meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><p style='font-family:system-ui;padding:32px'>컴퓨터에 연결할 수 없습니다.</p>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      }
    })());
  }
});
