import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, rename, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {bundle} from '@remotion/bundler';
import {makeCancelSignal, renderMedia, selectComposition} from '@remotion/renderer';
import type {Draft, Export, Project, Transcript} from '../shared/project';
import {resolveTimeline} from '../shared/timeline';
import {dataDir, projectDir, updateProject} from './store';

let bundlePromise: Promise<string> | undefined;

export async function renderDraft(project: Project, draft: Draft, transcript: Transcript | null, origin: string,
  signal: AbortSignal, progress: (text: string) => void) {
  const id = randomUUID();
  const dir = join(projectDir(project.id), 'exports');
  await mkdir(dir, {recursive: true, mode: 0o700});
  const pending = join(dir, '.' + id + '.mp4');
  const path = join(dir, id + '.mp4');
  const inputProps = resolveTimeline(project.id, project.media, draft, transcript, origin);
  progress('Preparing the composition');
  const serveUrl = await (bundlePromise ??= bundle({entryPoint: resolve('src/composition/index.tsx'),
    outDir: join(dataDir, 'render-bundle'), enableCaching: false, publicDir: null})
    .catch(error => { bundlePromise = undefined; throw error; }));
  signal.throwIfAborted();
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browserExecutable = process.env.AUTOCLIP_CHROME || (existsSync(chrome) ? chrome : undefined);
  const {cancel, cancelSignal} = makeCancelSignal();
  signal.addEventListener('abort', cancel, {once: true});
  let recorded = false;
  try {
    const composition = await selectComposition({serveUrl, id: 'Short', inputProps, browserExecutable,
      chromeMode: browserExecutable ? 'chrome-for-testing' : undefined});
    signal.throwIfAborted();
    await renderMedia({serveUrl, composition, inputProps, codec: 'h264', audioCodec: 'aac', browserExecutable,
      chromeMode: browserExecutable ? 'chrome-for-testing' : undefined, outputLocation: pending, cancelSignal,
      concurrency: 2, offthreadVideoThreads: 2, overwrite: false, onProgress: ({progress: ratio}) =>
        progress('Rendering · ' + Math.round(ratio * 100) + '%')});
    signal.throwIfAborted();
    await rename(pending, path);
    const record: Export = {id, draft, transcriptRevision: transcript?.revision, createdAt: new Date().toISOString()};
    await updateProject(project.id, latest => {
      signal.throwIfAborted();
      latest.exports.push(record);
    });
    recorded = true;
  } finally {
    signal.removeEventListener('abort', cancel);
    await rm(pending, {force: true});
    if (!recorded) await rm(path, {force: true});
  }
}
