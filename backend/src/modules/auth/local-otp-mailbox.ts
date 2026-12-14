import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeLocalOtp(directory: string, id: string, code: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, id + '.txt'), code + '\n', { mode: 0o600 });
}

export async function cleanLocalOtp(directory: string) {
  try {
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (!file.isFile() || !/^[a-f0-9-]{36}\.txt$/.test(file.name)) continue;
      const path = join(directory, file.name);
      if ((await stat(path)).mtimeMs < Date.now() - 600000) await unlink(path).catch(ignoreMissing);
    }
  } catch (error) {
    ignoreMissing(error);
  }
}

function ignoreMissing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
