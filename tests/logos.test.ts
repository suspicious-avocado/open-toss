// 금융사 로고: 홈페이지 아이콘을 한 번만 받아 보관하고, 그림이 아니거나 너무 작으면 쓰지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogos, iconCandidates, imageType, imageWidth, LOGO_SOURCES } from "../src/server/logos.ts";

/** 가로 크기만 맞춘 가짜 PNG. */
const png = (width: number) => {
  const data = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  data.writeUInt32BE(width, 16);
  return data;
};
/** 크기가 여럿 든 가짜 ICO. */
const ico = (...widths: number[]) => {
  const data = Buffer.alloc(6 + widths.length * 16 + 8);
  data.writeUInt16LE(1, 2);
  data.writeUInt16LE(widths.length, 4);
  widths.forEach((w, i) => { data[6 + i * 16] = w === 256 ? 0 : w; });
  return data;
};
/** 주소마다 정해 둔 답을 주는 가짜 fetch. 부른 주소를 calls에 남긴다. */
function fakeFetch(pages: Record<string, Buffer | string | number>) {
  const calls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = pages[url];
    if (body === undefined || typeof body === "number") return new Response("없음", { status: typeof body === "number" ? body : 404 });
    return new Response(typeof body === "string" ? body : new Uint8Array(body));
  }) as typeof fetch;
  return { fetcher, calls };
}
const dir = () => mkdtempSync(join(tmpdir(), "open-toss-logos-"));
const SITE = LOGO_SOURCES.kb.site, ORIGIN = new URL(SITE).origin;
const APP = `https://itunes.apple.com/lookup?country=kr&id=${LOGO_SOURCES.kb.app}`;

test("그림 종류와 크기는 내용의 첫 바이트로 본다", () => {
  assert.equal(imageType(png(64)), "png");
  assert.equal(imageType(ico(16, 48)), "ico");
  assert.equal(imageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null);
  assert.equal(imageType(Buffer.from("<!doctype html><title>없는 페이지</title>")), null);
  assert.equal(imageWidth(png(180), "png"), 180);
  assert.equal(imageWidth(ico(16, 32, 256), "ico"), 256);
});

test("아이콘 후보는 큰 것부터 고르고, SVG와 https가 아닌 주소는 뺀다", () => {
  const html = `
    <link rel="stylesheet" href="/a.css">
    <link rel="icon" href="/small.png" sizes="32x32">
    <link rel='apple-touch-icon' href='//static.example.com/touch.png?a=1&amp;b=2'>
    <link rel="icon" type="image/svg+xml" href="/logo.svg">
    <link rel="icon" href="http://plain.example.com/insecure.png" sizes="512x512">
    <link rel="shortcut icon" sizes="192x192" href=big.png>`;
  assert.deepEqual(iconCandidates(html, "https://bank.example.com/main/"), [
    "https://bank.example.com/main/big.png",
    "https://static.example.com/touch.png?a=1&b=2",
    "https://bank.example.com/small.png",
    "https://bank.example.com/apple-touch-icon.png",
    "https://bank.example.com/favicon.ico",
  ]);
});

test("로고는 한 번만 받아 데이터 폴더에 두고, 다음부터는 밖으로 나가지 않는다", async () => {
  const folder = dir();
  const { fetcher, calls } = fakeFetch({
    [SITE]: `<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/tiny.png" sizes="16x16">`,
    [`${ORIGIN}/touch.png`]: png(180),
  });
  const logos = createLogos({ dir: folder, fetch: fetcher });
  const [first, same] = await Promise.all([logos.get("kb"), logos.get("kb")]); // 동시에 물어도 한 번만 받는다
  assert.deepEqual([first?.mime, first?.data.length, same?.mime], ["image/png", 40, "image/png"]);
  assert.deepEqual(calls, [SITE, `${ORIGIN}/touch.png`]);
  assert.deepEqual(readdirSync(folder), ["kb.png"]);

  const again = createLogos({ dir: folder, fetch: fetcher }); // 서버를 다시 켠 뒤
  assert.equal((await again.get("kb"))?.mime, "image/png");
  assert.equal(calls.length, 2);
});

test("그림이 아니거나 너무 작은 아이콘은 건너뛰고, 다 실패하면 한동안 다시 시도하지 않는다", async () => {
  let now = 1_000_000;
  const { fetcher, calls } = fakeFetch({
    [SITE]: `<link rel="apple-touch-icon" href="/error.png"><link rel="icon" href="/tiny.ico">`,
    [`${ORIGIN}/error.png`]: "<!doctype html>로그인이 필요합니다",
    [`${ORIGIN}/tiny.ico`]: ico(16),
    [`${ORIGIN}/favicon.ico`]: ico(16, 48),
  });
  const logos = createLogos({ dir: dir(), fetch: fetcher, now: () => now });
  assert.equal((await logos.get("kb"))?.mime, "image/x-icon"); // 16px만 든 것은 버리고 48px가 든 것을 쓴다
  assert.ok(calls.includes(APP)); // 48px는 작으므로 앱 아이콘도 찾아봤고, 없어서 작은 것을 썼다

  const none = fakeFetch({ [SITE]: 500 });
  const failing = createLogos({ dir: dir(), fetch: none.fetcher, now: () => now });
  assert.equal(await failing.get("kb"), null);
  const tried = none.calls.length;
  assert.equal(await failing.get("kb"), null);
  assert.equal(none.calls.length, tried); // 바로 다시 물어도 나가지 않는다
  now += 7 * 3600_000;
  assert.equal(await failing.get("kb"), null);
  assert.ok(none.calls.length > tried); // 여섯 시간이 지나면 다시 해 본다
  assert.ok(calls.length > 0);
});

test("홈페이지 아이콘이 작으면 공식 앱 아이콘으로 대신한다", async () => {
  const artwork = "https://is1-ssl.mzstatic.com/image/thumb/icon.png/512x512bb.jpg";
  const { fetcher, calls } = fakeFetch({
    [SITE]: `<link rel="icon" href="/favicon-32.png" sizes="32x32">`,
    [`${ORIGIN}/favicon-32.png`]: png(32),
    [APP]: JSON.stringify({ resultCount: 1, results: [{ artworkUrl512: artwork }] }),
    "https://is1-ssl.mzstatic.com/image/thumb/icon.png/256x256bb.png": png(256),
  });
  const folder = dir();
  const logo = await createLogos({ dir: folder, fetch: fetcher }).get("kb");
  assert.equal(imageWidth(logo!.data, "png"), 256);
  assert.deepEqual(readdirSync(folder), ["kb.png"]);
  assert.ok(!calls.includes(artwork)); // 256px를 받았으면 원본은 받지 않는다

  // 홈페이지 아이콘이 충분히 크면 앱은 찾지 않는다.
  const big = fakeFetch({ [SITE]: `<link rel="apple-touch-icon" href="/touch.png">`, [`${ORIGIN}/touch.png`]: png(180) });
  assert.equal(imageWidth((await createLogos({ dir: dir(), fetch: big.fetcher }).get("kb"))!.data, "png"), 180);
  assert.ok(!big.calls.includes(APP));
});

test("앱 아이콘을 먼저 쓰기로 한 곳은 홈페이지에 큰 아이콘이 있어도 앱 아이콘을 쓴다", async () => {
  const { site, app, appFirst } = LOGO_SOURCES.ibk;
  assert.equal(appFirst, true);
  const artwork = "https://is1-ssl.mzstatic.com/image/thumb/app.png/512x512bb.jpg";
  const { fetcher, calls } = fakeFetch({
    [site]: `<link rel="apple-touch-icon" href="/touch.png">`,
    [`${new URL(site).origin}/touch.png`]: png(300),
    [`https://itunes.apple.com/lookup?country=kr&id=${app}`]: JSON.stringify({ results: [{ artworkUrl512: artwork }] }),
    "https://is1-ssl.mzstatic.com/image/thumb/app.png/256x256bb.png": png(256),
  });
  const logo = await createLogos({ dir: dir(), fetch: fetcher }).get("ibk");
  assert.equal(imageWidth(logo!.data, "png"), 256);
  assert.ok(!calls.includes(site)); // 앱 아이콘을 받았으면 홈페이지는 보지 않는다
});

test("표에 없는 번호와 데모 모드에서는 밖으로 나가지 않는다", async () => {
  const { fetcher, calls } = fakeFetch({});
  assert.equal(await createLogos({ dir: dir(), fetch: fetcher }).get("../../etc/passwd"), null);
  assert.equal(await createLogos({ dir: dir(), fetch: fetcher }).get("constructor"), null);
  assert.equal(await createLogos({ dir: dir(), fetch: fetcher, enabled: false }).get("kb"), null);
  assert.deepEqual(calls, []);
});
