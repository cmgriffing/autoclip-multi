import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export const command = promisify(execFile);

export async function run(executable: string, args: string[], signal?: AbortSignal) {
  return (await command(executable, args, {signal, maxBuffer: 16 * 1024 * 1024})).stdout;
}

export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
