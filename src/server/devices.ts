// 연결된 기기 장부. 폰마다 따로 만든 접속 열쇠를 관리한다.
//  - 연결 코드는 10분 동안 한 번만 쓸 수 있고, 쓰는 순간 그 기기만의 열쇠로 바뀐다.
//  - 열쇠는 해시로만 파일에 남긴다. 기기 하나를 끊어도 다른 기기는 그대로다.
//  - 파일에서 기기를 지우면 다음 요청부터 그 기기는 접속할 수 없다.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { SourceClass } from "./network.ts";

export type Device = {
  id: string;
  name: string;
  /** 접속 열쇠의 SHA-256. 열쇠 자체는 저장하지 않는다. */
  tokenHash: string;
  pairedAt: string;
  lastSeenAt: string | null;
  lastSource: SourceClass | null;
};
export type DeviceInfo = Omit<Device, "tokenHash">;
export type Offer = { code: string; expiresAt: number };

export const OFFER_TTL_MS = 10 * 60_000;
/** 남은 시간이 이보다 짧은 코드는 다시 보여 주지 않고 새로 만든다. */
const OFFER_REUSE_MIN_MS = 60_000;
/** 코드를 이만큼 틀리면 그 코드는 버린다. 60비트 코드라 이 횟수로는 맞힐 수 없다. */
export const MAX_FAILED_CLAIMS = 10;
const MAX_DEVICES = 20;
const SEEN_FLUSH_MS = 60_000;
// 헷갈리는 글자(0·O, 1·I)를 뺀 32자. 한 글자가 5비트다.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const sameHash = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** 사람이 옮겨 적은 코드에서 구분 기호와 대소문자 차이를 없앤다. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
export const formatCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1-");

export class PairingError extends Error {}

export function createDeviceRegistry(file: string) {
  let devices: Device[] = [];
  // 파일이 밖에서 바뀌었는지는 수정 시각과 크기로 알아본다. null이면 아직 읽지 않은 것.
  let loadedStamp: string | null = null;
  const stamp = () => { if (!existsSync(file)) return "none"; const s = statSync(file); return `${s.mtimeMs}:${s.size}`; };
  let checkedAt = 0;
  let offer: (Offer & { hash: Buffer; failures: number }) | null = null;
  let unsavedSeen = false;
  let savedSeenAt = 0;

  function load() {
    if (!existsSync(file)) { devices = []; loadedStamp = "none"; return; }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { devices?: Device[] };
    devices = (parsed.devices ?? []).filter((d) => d && typeof d.id === "string" && typeof d.tokenHash === "string");
    loadedStamp = stamp();
  }
  /** 파일이 밖에서 바뀌었으면 다시 읽는다. 초당 한 번만 확인한다. */
  function refresh(now: number) {
    if (loadedStamp !== null && now - checkedAt < 1000) return;
    checkedAt = now;
    if (stamp() !== loadedStamp) load();
  }
  function save() {
    // 쓰다가 끊겨도 장부가 깨지지 않도록 옆에 쓰고 이름을 바꾼다.
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, devices }, null, 2), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
    loadedStamp = stamp();
    unsavedSeen = false;
  }
  const info = ({ tokenHash: _hash, ...rest }: Device): DeviceInfo => rest;

  return {
    /** 연결 코드를 만든다. 아직 쓰지 않은 코드가 넉넉히 남아 있으면 그대로 다시 준다. */
    offer(now = Date.now(), fresh = false): Offer {
      if (!fresh && offer && offer.expiresAt - now > OFFER_REUSE_MIN_MS) return { code: offer.code, expiresAt: offer.expiresAt };
      const bytes = randomBytes(CODE_LENGTH);
      const code = Array.from(bytes, (b) => ALPHABET[b & 31]).join("");
      offer = { code, expiresAt: now + OFFER_TTL_MS, hash: sha256(code), failures: 0 };
      return { code, expiresAt: offer.expiresAt };
    },
    cancelOffer() { offer = null; },
    pendingOffer(now = Date.now()): Offer | null {
      return offer && offer.expiresAt > now ? { code: offer.code, expiresAt: offer.expiresAt } : null;
    },

    /** 코드를 기기 열쇠로 바꾼다. 성공하면 코드는 사라지고, 돌려준 열쇠는 이때 한 번만 볼 수 있다. */
    claim(input: { code: string; name: string; source: SourceClass; now?: number }): { device: DeviceInfo; credential: string } {
      const now = input.now ?? Date.now();
      refresh(now);
      if (offer && offer.expiresAt <= now) offer = null;
      const given = normalizeCode(input.code);
      if (!offer) throw new PairingError("연결 코드가 없거나 시간이 지났습니다. 컴퓨터에서 새 코드를 만들어 주세요.");
      if (given.length !== CODE_LENGTH || !sameHash(sha256(given), offer.hash)) {
        offer.failures += 1;
        if (offer.failures >= MAX_FAILED_CLAIMS) {
          offer = null;
          throw new PairingError("코드를 여러 번 틀려 이 코드를 폐기했습니다. 컴퓨터에서 새 코드를 만들어 주세요.");
        }
        throw new PairingError("연결 코드가 맞지 않습니다.");
      }
      if (devices.length >= MAX_DEVICES) throw new PairingError(`기기는 ${MAX_DEVICES}대까지 연결할 수 있습니다. 쓰지 않는 기기를 먼저 끊어 주세요.`);
      offer = null;
      const secret = randomBytes(32).toString("base64url");
      const stamp = new Date(now).toISOString();
      const device: Device = {
        id: randomUUID(), name: input.name.trim().slice(0, 40) || "기기", tokenHash: sha256(secret).toString("hex"),
        pairedAt: stamp, lastSeenAt: stamp, lastSource: input.source,
      };
      devices.push(device);
      save();
      return { device: info(device), credential: `${device.id}.${secret}` };
    },

    /** 요청에 실린 열쇠가 연결된 기기의 것이면 그 기기를 돌려준다. */
    authenticate(credential: string, source: SourceClass, now = Date.now()): DeviceInfo | null {
      const dot = credential.indexOf(".");
      if (dot < 1 || credential.length > 200) return null;
      refresh(now);
      const device = devices.find((d) => d.id === credential.slice(0, dot));
      if (!device || !sameHash(sha256(credential.slice(dot + 1)), Buffer.from(device.tokenHash, "hex"))) return null;
      device.lastSeenAt = new Date(now).toISOString();
      device.lastSource = source;
      unsavedSeen = true;
      // 마지막 접속 시각은 자주 바뀌므로 모아서 쓴다.
      if (now - savedSeenAt > SEEN_FLUSH_MS) {
        savedSeenAt = now;
        try { save(); } catch { /* 다음에 다시 쓴다 */ }
      }
      return info(device);
    },

    list(now = Date.now()): DeviceInfo[] {
      refresh(now);
      return devices.map(info);
    },
    rename(id: string, name: string): boolean {
      const device = devices.find((d) => d.id === id);
      const next = name.trim().slice(0, 40);
      if (!device || !next) return false;
      device.name = next;
      save();
      return true;
    },
    /** 기기를 끊는다. 그 기기의 열쇠는 바로 쓸 수 없게 된다. */
    revoke(id: string): boolean {
      const before = devices.length;
      devices = devices.filter((d) => d.id !== id);
      if (devices.length === before) return false;
      save();
      return true;
    },
    flush() { if (unsavedSeen) save(); },
  };
}
export type DeviceRegistry = ReturnType<typeof createDeviceRegistry>;

/** 브라우저가 알려 준 정보로 기기 이름을 짓는다. 사용자가 나중에 바꿀 수 있다. */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "아이폰";
  if (/iPad/.test(ua)) return "아이패드";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "안드로이드 폰" : "안드로이드 태블릿";
  if (/Macintosh/.test(ua)) return "맥";
  if (/Windows/.test(ua)) return "윈도우 PC";
  if (/Linux/.test(ua)) return "리눅스 PC";
  return "기기";
}
