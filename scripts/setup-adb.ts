// adb(Android platform-tools)를 ~/.open-toss/platform-tools 에 내려받는다. 이미 있으면 아무것도 하지 않는다.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findAdb, LOCAL_ADB } from "../src/device/adb.ts";

const found = findAdb();
if (found) {
  console.log(`adb가 이미 있습니다: ${found}`);
  console.log(execFileSync(found, ["version"]).toString().split("\n")[0]);
  process.exit(0);
}
const os = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string];
if (!os) throw new Error(`지원하지 않는 OS입니다: ${process.platform}`);
const url = `https://dl.google.com/android/repository/platform-tools-latest-${os}.zip`;
const dir = join(homedir(), ".open-toss");
mkdirSync(dir, { recursive: true });
const zip = join(dir, "platform-tools.zip");
console.log(`내려받는 중: ${url}`);
const res = await fetch(url);
if (!res.ok) throw new Error(`다운로드 실패 (${res.status})`);
writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
if (process.platform === "win32") execFileSync("tar", ["-xf", zip, "-C", dir]);
else execFileSync("unzip", ["-oq", zip, "-d", dir]);
rmSync(zip);
console.log(`설치 완료: ${LOCAL_ADB}`);
console.log(execFileSync(LOCAL_ADB, ["version"]).toString().split("\n")[0]);
