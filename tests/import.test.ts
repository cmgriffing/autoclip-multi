import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readdir, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {run} from '../src/server/process';

const directory = await mkdtemp(join(tmpdir(), 'autoclip-import-test-'));
process.env.AUTOCLIP_DATA_DIR = join(directory, 'data');
const {importProject, inspectPair, playbackPath} = await import('../src/server/media');
const {loadProject, projectDir} = await import('../src/server/store');

after(() => rm(directory, {recursive: true, force: true}));

test('project import links both original paths and reopens without copying the recordings', async () => {
  const mediaDir = join(directory, 'one take');
  await mkdir(mediaDir);
  const pair = {webcam: join(mediaDir, 'camera clip.mp4'), desktop: join(mediaDir, 'screen clip.mkv')};
  await Promise.all(Object.values(pair).map(path => run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'color=size=64x64:rate=30:duration=0.5', '-f', 'lavfi', '-i', 'sine=duration=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path])));
  assert.ok((await inspectPair(pair)).webcam.audio.some(track => track.index === 1));
  await assert.rejects(importProject({...pair, name: 'One take', master: 'webcam', stream: 99}), /unavailable/);

  const created = await importProject({...pair, name: 'One take', master: 'webcam', stream: 1});
  const reopened = await loadProject(created.id);
  assert.equal(reopened.media.webcam.path, await realpath(pair.webcam));
  assert.equal(reopened.media.desktop.path, await realpath(pair.desktop));
  assert.equal(await playbackPath(reopened, 'webcam'), await realpath(pair.webcam));
  assert.deepEqual((await readdir(projectDir(created.id))).sort(), ['desktop.mp4', 'master.m4a', 'project.json']);
});
