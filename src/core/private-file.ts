// 소유자만 읽어야 하는 파일(인증서, 비밀번호 파일)을 읽고 쓴다.
import { constants } from "node:fs";
import { chmod, mkdir, open, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const PRIVATE_FILE_ERROR = "인증서 파일은 소유자만 읽을 수 있어야 합니다.";

/**
 * 파일을 읽어도 되는지 본다. 문제가 있으면 이유를, 없으면 null을 돌려준다.
 * POSIX에서는 소유자가 나이고 다른 사람에게 아무 권한도 없어야 한다.
 * Windows에는 이런 권한 비트가 없다(mode가 늘 0o666으로 보인다). 폴더가 사용자 프로필 아래에 있어
 * 다른 일반 사용자가 읽지 못하는 것에 기대고, 여기서는 보통 파일인지만 본다.
 */
export function privateFileProblem(
  stat: { isFile: boolean; mode: number; uid: number },
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): string | null {
  if (!stat.isFile) return PRIVATE_FILE_ERROR;
  if (platform === "win32") return null;
  if ((stat.mode & 0o077) || stat.uid !== uid) return PRIVATE_FILE_ERROR;
  return null;
}

export async function readPrivate(path: string, platform: NodeJS.Platform = process.platform): Promise<Buffer> {
  // O_NOFOLLOW는 Windows에 없다(undefined). 있는 곳에서만 심볼릭 링크를 따라가지 않는다.
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    const problem = privateFileProblem({ isFile: stat.isFile(), mode: stat.mode, uid: stat.uid }, platform);
    if (problem) throw new Error(problem);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** 소유자만 읽을 수 있게 쓴다. 쓰다가 끊겨도 옛 파일이 깨지지 않도록 옆에 쓰고 이름을 바꾼다. */
export async function writePrivate(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, data, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}
