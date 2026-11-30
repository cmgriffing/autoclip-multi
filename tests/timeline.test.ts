import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {initialFraming, type Media, type Project, type Transcript} from '../src/shared/project';
import {coverage, framingAt, resolveTimeline} from '../src/shared/timeline';

const video = {path: '/test.mp4', fingerprint: 'test', width: 1920, height: 1080, stream: 0, playback: 'original' as const,
  range: {startMs: 0, endMs: 9000}, originMs: 0};
const media: Media = {webcam: video, desktop: {...video, originMs: 40},
  audio: {source: 'webcam', stream: 1, originMs: 25, range: {startMs: 25, endMs: 8800}},
  shared: {startMs: 40, endMs: 8800}};
const cut = (startMs: number, endMs: number) => ({
  id: randomUUID(), range: {startMs, endMs}, framing: [initialFraming(randomUUID())],
});
const text: Transcript = {revision: 'test', engine: 'fixture', segments: [
  {id: 's1', startMs: 400, endMs: 1800, text: 'earlier explanation', words: [
    {id: 's1w1', startMs: 400, endMs: 900, text: 'earlier'},
    {id: 's1w2', startMs: 1000, endMs: 1800, text: 'explanation'},
  ]},
  {id: 's2', startMs: 4000, endMs: 5200, text: 'later payoff', words: [
    {id: 's2w1', startMs: 4000, endMs: 4500, text: 'later'},
    {id: 's2w2', startMs: 4600, endMs: 5200, text: 'payoff'},
  ]},
]};

test('later hooks, repeated trimmed words, and three media origins share the same output timeline', () => {
  const resolved = resolveTimeline('fixture', media,
    {name: 'Later hook', cuts: [cut(4300, 5300), cut(500, 1900), cut(700, 950)]}, text);
  assert.equal(resolved.duration, 80);
  assert.deepEqual(resolved.cuts.map(item => item.from), [0, 30, 72]);
  assert.ok(Math.abs(resolved.cuts[0].trim.desktop - 127.8) < 1e-8);
  assert.ok(Math.abs(resolved.cuts[0].trim.audio - 128.25) < 1e-8);
  assert.deepEqual(resolved.cuts.map(item => item.captions.map(word => word.text)),
    [['later', 'payoff'], ['earlier', 'explanation'], ['earlier']]);
  assert.equal(resolved.cuts[0].captions[0].startFrame, 0);
  assert.equal(resolved.cuts[2].captions[0].endFrame, 7);
});

test('smooth points interpolate compatible crops while layout switches stay at the specified time', () => {
  const item = cut(100, 2300);
  const original = item.framing[0];
  item.framing.push({...original, id: randomUUID(), atMs: 1000, transition: 'smooth',
    webcam: {...original.webcam, x: 0.9, zoom: 2}});
  item.framing.push({...original, id: randomUUID(), atMs: 2000, transition: 'smooth', layout: 'desktop'});
  assert.equal(framingAt(item, 500).webcam.x, 0.7);
  assert.equal(framingAt(item, 500).webcam.zoom, 1.5);
  assert.equal(framingAt(item, 1999).layout, 'stacked');
  assert.equal(framingAt(item, 2000).layout, 'desktop');
});

test('coverage retains the export snapshot independently of later trims and includes suggestions as unclipped', () => {
  const draft = {id: randomUUID(), name: 'Test', revision: 1, updatedAt: '', cuts: [cut(500, 2000)]};
  const project: Project = {id: randomUUID(), name: 'Test', version: 1, createdAt: '', media,
    candidates: [{id: randomUUID(), scanId: randomUUID(), hook: 'Different idea', takeaway: 'Another cut',
      her: {helpful: 5, emotional: 0, relatable: 0, rationale: 'Test'}, state: 'suggested', focus: 'both',
      ranges: [{startMs: 3000, endMs: 4000}], anchors: ['s1']}],
    drafts: [{...draft, revision: 2, cuts: [cut(800, 1500)]}], scans: [], draftSelections: {},
    exports: [{id: randomUUID(), createdAt: '', draft}]};
  assert.deepEqual(coverage(project), {
    suggested: [{startMs: 3000, endMs: 4000}],
    drafts: [{startMs: 800, endMs: 1500}],
    exported: [{startMs: 500, endMs: 2000}],
    unclipped: [{startMs: 40, endMs: 500}, {startMs: 2000, endMs: 8800}],
  });
});
