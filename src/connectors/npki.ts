import {
  createDecipheriv,
  createHash,
  createPrivateKey,
  getCiphers,
  sign as cryptoSign,
  type KeyObject
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PBE_SEED_OID = "1.2.410.200004.1.15";
const VID_RANDOM_OID = "1.2.410.200004.10.1.1.3";
const PKCS7_DATA_OID = "1.2.840.113549.1.7.1";
const PKCS7_SIGNED_DATA_OID = "1.2.840.113549.1.7.2";
const RSA_ENCRYPTION_OID = "1.2.840.113549.1.1.1";
const SHA256_OID = "2.16.840.1.101.3.4.2.1";
const CONTENT_TYPE_OID = "1.2.840.113549.1.9.3";
const MESSAGE_DIGEST_OID = "1.2.840.113549.1.9.4";
const SIGNING_TIME_OID = "1.2.840.113549.1.9.5";

interface Tlv {
  tag: number;
  start: number;
  valueStart: number;
  next: number;
}

export class NpkiKeyError extends Error {
  readonly code: "BAD_PASSWORD" | "UNSUPPORTED_KEY";

  constructor(code: "BAD_PASSWORD" | "UNSUPPORTED_KEY", message: string) {
    super(message);
    this.code = code;
    this.name = "NpkiKeyError";
  }
}

export interface DecryptedNpkiKey {
  keyObject: KeyObject;
  vidRandom: string | null;
}

function readTlv(value: Buffer, offset: number): Tlv {
  if (offset < 0 || offset + 2 > value.length) throw new Error("Invalid DER value.");
  const tag = value[offset];
  let length = value[offset + 1];
  let headerLength = 2;
  if (length & 0x80) {
    const lengthBytes = length & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4 || offset + 2 + lengthBytes > value.length) {
      throw new Error("Invalid DER length.");
    }
    length = 0;
    for (let index = 0; index < lengthBytes; index += 1) {
      length = (length << 8) | value[offset + 2 + index];
    }
    headerLength = 2 + lengthBytes;
  }
  const valueStart = offset + headerLength;
  const next = valueStart + length;
  if (next > value.length) throw new Error("Invalid DER boundary.");
  return { tag, start: offset, valueStart, next };
}

export function encodeOid(value: string): Buffer {
  const parts = value.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length < 2 || parts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    throw new Error("Invalid OID.");
  }
  const encoded: number[] = [40 * parts[0] + parts[1]];
  for (const part of parts.slice(2)) {
    let current = part;
    const stack = [current & 0x7f];
    current >>>= 7;
    while (current > 0) {
      stack.unshift((current & 0x7f) | 0x80);
      current >>>= 7;
    }
    encoded.push(...stack);
  }
  return Buffer.from(encoded);
}

function oidEquals(value: Buffer, tlv: Tlv, oid: string): boolean {
  return encodeOid(oid).equals(value.subarray(tlv.valueStart, tlv.next));
}

export function deriveSeedKeyIv(
  password: string,
  salt: Buffer,
  iterations: number
): { key: Buffer; iv: Buffer } {
  if (!Number.isSafeInteger(iterations) || iterations <= 0) {
    throw new Error("Invalid NPKI key iteration count.");
  }
  let derived = createHash("sha1")
    .update(Buffer.concat([Buffer.from(password, "utf8"), salt]))
    .digest();
  for (let index = 1; index < iterations; index += 1) {
    derived = createHash("sha1").update(derived).digest();
  }
  return {
    key: derived.subarray(0, 16),
    iv: createHash("sha1").update(derived.subarray(16, 20)).digest().subarray(0, 16)
  };
}

// 별도 Node 프로세스에서 OpenSSL legacy provider 를 켜고 SEED 를 푼다. 키 재료는
// 인자가 아니라 표준 입력으로만 넘긴다. Node 는 실행 중에 provider 를 올릴 수 없어
// 프로세스를 따로 띄운다.
const SEED_CHILD_SCRIPT = [
  'const c=require("node:crypto");',
  'const i=JSON.parse(require("node:fs").readFileSync(0,"utf8"));',
  'const d=c.createDecipheriv("seed-cbc",Buffer.from(i.k,"hex"),Buffer.from(i.v,"hex"));',
  'process.stdout.write(Buffer.concat([d.update(Buffer.from(i.c,"base64")),d.final()]).toString("base64"));'
].join("");

// 부모의 NODE_OPTIONS(로더 등)를 물려주지 않도록 환경을 비운다.
// Windows에서는 SystemRoot가 없으면 Node가 시스템 DLL(난수 등)을 찾지 못해 켜지지 않으므로 그것만 남긴다.
export function seedChildEnv(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): NodeJS.ProcessEnv {
  if (platform !== "win32") return {};
  const kept: NodeJS.ProcessEnv = {};
  for (const name of ["SystemRoot", "windir"]) {
    // Windows의 환경 변수 이름은 대소문자를 가리지 않는다.
    const found = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase());
    if (found && env[found]) kept[name] = env[found];
  }
  return kept;
}

function seedCbcDecryptInChildNode(key: Buffer, iv: Buffer, ciphertext: Buffer): Buffer {
  const output = execFileSync(
    process.execPath,
    ["--openssl-legacy-provider", "-e", SEED_CHILD_SCRIPT],
    {
      input: JSON.stringify({
        k: key.toString("hex"),
        v: iv.toString("hex"),
        c: ciphertext.toString("base64")
      }),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      env: seedChildEnv()
    }
  );
  return Buffer.from(output.toString("utf8"), "base64");
}

function seedCbcDecryptWithOpensslCli(key: Buffer, iv: Buffer, ciphertext: Buffer): Buffer {
  const directory = mkdtempSync(join(tmpdir(), "open-toss-npki-"));
  const inputPath = join(directory, "encrypted.bin");
  const outputPath = join(directory, "decrypted.bin");
  try {
    writeFileSync(inputPath, ciphertext, { mode: 0o600 });
    execFileSync(
      "openssl",
      [
        "enc",
        "-provider",
        "legacy",
        "-provider",
        "default",
        "-d",
        "-seed-cbc",
        "-K",
        key.toString("hex"),
        "-iv",
        iv.toString("hex"),
        "-in",
        inputPath,
        "-out",
        outputPath
      ],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true }
    );
    return readFileSync(outputPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * SEED-CBC 복호화. 실행 환경마다 SEED 를 제공하는 곳이 달라 차례로 시도한다.
 * 1) 이 프로세스의 Node(legacy provider 가 이미 켜진 경우)
 * 2) legacy provider 를 켠 별도 Node 프로세스
 * 3) openssl CLI(OpenSSL 3). macOS 기본 openssl(LibreSSL)은 SEED 가 없어 실패한다.
 * 비밀번호가 틀리면 어느 경로든 패딩 오류로 실패하므로 모두 실패했을 때만 오류로 본다.
 */
export function seedCbcDecrypt(key: Buffer, iv: Buffer, ciphertext: Buffer): Buffer {
  if (key.length !== 16 || iv.length !== 16) throw new Error("Invalid SEED key material.");
  if (getCiphers().includes("seed-cbc")) {
    try {
      const decipher = createDecipheriv("seed-cbc", key, iv);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new NpkiKeyError("BAD_PASSWORD", "Certificate private key could not be decrypted.");
    }
  }
  for (const decrypt of [seedCbcDecryptInChildNode, seedCbcDecryptWithOpensslCli]) {
    try {
      return decrypt(key, iv, ciphertext);
    } catch {
      // 다음 경로를 시도한다.
    }
  }
  throw new NpkiKeyError("BAD_PASSWORD", "Certificate private key could not be decrypted.");
}

export function decryptNpkiKey(encryptedDer: Buffer, password: string): DecryptedNpkiKey {
  const outer = readTlv(encryptedDer, 0);
  const algorithm = readTlv(encryptedDer, outer.valueStart);
  const oid = readTlv(encryptedDer, algorithm.valueStart);
  if (!oidEquals(encryptedDer, oid, PBE_SEED_OID)) {
    throw new NpkiKeyError("UNSUPPORTED_KEY", "Unsupported certificate private key format.");
  }
  const parameters = readTlv(encryptedDer, oid.next);
  const salt = readTlv(encryptedDer, parameters.valueStart);
  const iterationsTlv = readTlv(encryptedDer, salt.next);
  const encrypted = readTlv(encryptedDer, algorithm.next);
  let iterations = 0;
  for (let index = iterationsTlv.valueStart; index < iterationsTlv.next; index += 1) {
    iterations = (iterations << 8) | encryptedDer[index];
  }
  const { key, iv } = deriveSeedKeyIv(
    password,
    encryptedDer.subarray(salt.valueStart, salt.next),
    iterations
  );
  const pkcs8 = seedCbcDecrypt(
    key,
    iv,
    encryptedDer.subarray(encrypted.valueStart, encrypted.next)
  );
  try {
    return {
      keyObject: createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }),
      vidRandom: extractVidRandom(pkcs8)
    };
  } catch {
    throw new NpkiKeyError("BAD_PASSWORD", "Certificate private key could not be opened.");
  }
}

function extractVidRandom(pkcs8: Buffer): string | null {
  try {
    const sequence = readTlv(pkcs8, 0);
    let field = readTlv(pkcs8, sequence.valueStart);
    field = readTlv(pkcs8, field.next);
    field = readTlv(pkcs8, field.next);
    if (field.next >= sequence.next) return null;
    const attributes = readTlv(pkcs8, field.next);
    if (attributes.tag !== 0xa0) return null;
    let offset = attributes.valueStart;
    while (offset < attributes.next) {
      const attribute = readTlv(pkcs8, offset);
      const oid = readTlv(pkcs8, attribute.valueStart);
      if (oidEquals(pkcs8, oid, VID_RANDOM_OID)) {
        const set = readTlv(pkcs8, oid.next);
        const bitString = readTlv(pkcs8, set.valueStart);
        const content = pkcs8.subarray(bitString.valueStart, bitString.next);
        const random = content[0] === 0 ? content.subarray(1) : content;
        return random.toString("base64");
      }
      offset = attribute.next;
    }
    return null;
  } catch {
    return null;
  }
}

export function createDelfinoPkcs7SignedData(input: {
  keyObject: KeyObject;
  signCertDer: Buffer;
  content: string | Buffer;
  signingTimeSeconds?: number;
}): string {
  const content = Buffer.isBuffer(input.content)
    ? input.content
    : Buffer.from(input.content, "utf8");
  const signingTimeSeconds = input.signingTimeSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(signingTimeSeconds) || signingTimeSeconds <= 0) {
    throw new Error("Invalid signing time.");
  }

  const identity = extractCertIssuerAndSerial(input.signCertDer);
  const sha256 = derSequence(derOid(SHA256_OID), derNull());
  const rsa = derSequence(derOid(RSA_ENCRYPTION_OID), derNull());
  const contentType = derSequence(derOid(CONTENT_TYPE_OID), derSet(derOid(PKCS7_DATA_OID)));
  const messageDigest = derSequence(
    derOid(MESSAGE_DIGEST_OID),
    derSet(der(0x04, createHash("sha256").update(content).digest()))
  );
  const signingTime = derSequence(
    derOid(SIGNING_TIME_OID),
    derSet(der(0x17, Buffer.from(toUtcTime(signingTimeSeconds), "ascii")))
  );
  const signedAttributes = [contentType, messageDigest, signingTime].sort(Buffer.compare);
  const signedAttributesContent = Buffer.concat(signedAttributes);
  const signature = cryptoSign("sha256", derSet(...signedAttributes), input.keyObject);
  const signerInfo = derSequence(
    derInteger(1),
    derSequence(identity.issuer, identity.serial),
    sha256,
    der(0xa0, signedAttributesContent),
    rsa,
    der(0x04, signature)
  );
  const signedData = derSequence(
    derInteger(1),
    derSet(sha256),
    derSequence(derOid(PKCS7_DATA_OID), der(0xa0, der(0x04, content))),
    der(0xa0, input.signCertDer),
    derSet(signerInfo)
  );
  return derSequence(derOid(PKCS7_SIGNED_DATA_OID), der(0xa0, signedData)).toString("base64");
}

function extractCertIssuerAndSerial(certificateDer: Buffer): { issuer: Buffer; serial: Buffer } {
  const certificate = readTlv(certificateDer, 0);
  if (certificate.tag !== 0x30 || certificate.next !== certificateDer.length) {
    throw new Error("Invalid certificate DER.");
  }
  const tbs = readTlv(certificateDer, certificate.valueStart);
  let offset = tbs.valueStart;
  let field = readTlv(certificateDer, offset);
  if (field.tag === 0xa0) {
    offset = field.next;
    field = readTlv(certificateDer, offset);
  }
  if (field.tag !== 0x02) throw new Error("Certificate serial number was not found.");
  const serial = certificateDer.subarray(offset, field.next);
  field = readTlv(certificateDer, field.next);
  field = readTlv(certificateDer, field.next);
  if (field.tag !== 0x30) throw new Error("Certificate issuer was not found.");
  return { issuer: certificateDer.subarray(field.start, field.next), serial };
}

function toUtcTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}` +
    `${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`;
}

function der(tag: number, content: Buffer): Buffer {
  if (content.length < 0x80) return Buffer.concat([Buffer.from([tag, content.length]), content]);
  const length: number[] = [];
  for (let value = content.length; value > 0; value >>>= 8) length.unshift(value & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | length.length, ...length]), content]);
}

function derSequence(...values: Buffer[]): Buffer {
  return der(0x30, Buffer.concat(values));
}

function derSet(...values: Buffer[]): Buffer {
  return der(0x31, Buffer.concat(values));
}

function derOid(value: string): Buffer {
  return der(0x06, encodeOid(value));
}

function derNull(): Buffer {
  return der(0x05, Buffer.alloc(0));
}

function derInteger(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x7f) {
    throw new Error("Unsupported DER integer.");
  }
  return der(0x02, Buffer.from([value]));
}
