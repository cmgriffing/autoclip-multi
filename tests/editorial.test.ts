import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {after, test} from 'node:test';
import type {Project, Transcript} from '../src/shared/project';

const dir = await mkdtemp(join(tmpdir(), 'autoclip-editorial-test-'));
process.env.AUTOCLIP_DATA_DIR = dir;
const {checkHarness, findHarness, withEditorialSession} = await import('../src/server/acp');
const {generateDraft, scanProject} = await import('../src/server/editorial');
const {loadProject, saveNewProject, transcriptPath, updateProject, writeJson} = await import('../src/server/store');
const fixture = {id: 'text-fixture', label: 'Text fixture', command: process.execPath,
  args: [resolve('tests/fixtures/text-acp.mjs')], env: {}};

after(() => rm(dir, {recursive: true, force: true}));

test('ACP discovers authentication, streams text, applies model options, and rejects a missing model', async () => {
  const needsAuth = {...fixture, env: {AUTOCLIP_FIXTURE_AUTH: '1'}};
  const unavailable = await checkHarness(needsAuth);
  assert.ok(unavailable.sessionError);
  assert.equal(unavailable.auth[0].id, 'fixture');
  const authenticated = await checkHarness(needsAuth, 'fixture');
  assert.equal(authenticated.sessionError, undefined);
  assert.equal(authenticated.images, false);
  assert.deepEqual(authenticated.models.map(model => model.id), ['fixture-default', 'fixture-other']);
  await writeJson(join(dir, 'harnesses.json'), [fixture]);
  const configured = await findHarness('text-fixture');
  assert.equal(configured.command, process.execPath);
  await withEditorialSession({harness: fixture.id, model: 'fixture-other'}, new AbortController().signal, async session => {
    assert.equal(session.selection.model, 'fixture-other');
    assert.equal(session.images, false);
  });
  await assert.rejects(withEditorialSession({harness: fixture.id, model: 'missing'}, new AbortController().signal,
    async () => assert.fail('Missing model should prevent the prompt')), /unavailable/);
  const cancelled = new AbortController();
  await assert.rejects(withEditorialSession({harness: fixture.id}, cancelled.signal, async session => {
    setTimeout(() => cancelled.abort(), 40);
    await session.prompt([{type: 'text', text: 'wait for cancellation'}]);
  }), {name: 'AbortError'});
});

test('text-only endpoint builds a later-hook draft and rescans skip repeats while allowing shared setup', async () => {
  await writeJson(join(dir, 'harnesses.json'), [fixture]);
  const projectId = randomUUID();
  const revision = 'fixture-transcript';
  const range = {startMs: 0, endMs: 10000};
  const video = {path: join(dir, 'missing-test-source.mp4'), fingerprint: 'fixture', width: 1920, height: 1080,
    originMs: 0, range, playback: 'original' as const, stream: 0};
  const project: Project = {id: projectId, version: 1, name: 'Test', createdAt: '',
    media: {webcam: video, desktop: video, shared: range, audio: {source: 'webcam', stream: 1, originMs: 0, range}},
    transcript: {revision, engine: 'fixture', segments: 2},
    selection: {harness: fixture.id, model: 'fixture-other'},
    candidates: [], scans: [], drafts: [], draftSelections: {}, exports: []};
  const transcript: Transcript = {revision, engine: 'fixture', segments: [
    {id: 's1', startMs: 500, endMs: 1900, text: 'Start with one master track.', words: []},
    {id: 's2', startMs: 7000, endMs: 8500, text: 'Open on the finished result first.', words: []},
  ]};
  await saveNewProject(project);
  await writeJson(transcriptPath(projectId, revision), transcript);
  const signal = new AbortController().signal;
  assert.equal(await scanProject(project, signal, () => {}), 1);
  let saved = await loadProject(projectId);
  const [first] = saved.candidates;
  assert.equal(saved.scans[0].selection.model, 'fixture-other');
  assert.equal(first.state, 'suggested');
  const draftId = await generateDraft(saved, first.id, signal, () => {});
  saved = await loadProject(projectId);
  assert.equal(saved.drafts[0].id, draftId);
  assert.deepEqual(saved.drafts[0].cuts.map(cut => cut.range.startMs), [7000, 500]);
  assert.equal(saved.drafts[0].cuts[0].framing[0].desktop.fit, 'contain');
  await updateProject(projectId, latest => {latest.candidates[0].state = 'dismissed';});
  assert.equal(await scanProject(await loadProject(projectId), signal, () => {}), 1);
  saved = await loadProject(projectId);
  assert.equal(saved.candidates[1].hook, 'Keep your source cuts synchronized');
  assert.deepEqual(saved.candidates[0].ranges, saved.candidates[1].ranges);
  assert.equal(await scanProject(saved, signal, () => {}), 0);
  saved = await loadProject(projectId);
  assert.equal(saved.scans.length, 3);
  assert.equal(saved.candidates.length, 2);
  await Promise.all([
    updateProject(projectId, latest => {latest.drafts[0].name = 'Kept my edit';}),
    updateProject(projectId, latest => {latest.candidates[0].state = 'suggested';}),
  ]);
  saved = await loadProject(projectId);
  assert.equal(saved.drafts[0].name, 'Kept my edit');
  assert.equal(saved.candidates[0].state, 'suggested');
  await writeJson(join(dir, 'harnesses.json'), [{...fixture, env: {AUTOCLIP_FIXTURE_INVALID: '1'}}]);
  await assert.rejects(scanProject(saved, signal, () => {}), /invalid speech anchor/);
  assert.deepEqual(await loadProject(projectId), saved);
});
