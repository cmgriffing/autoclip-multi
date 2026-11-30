import {contains, fps, frameMs, mediaUrl, type Crop, type Cut, type DraftInput, type Framing,
  type Media, type Project, type Range, type Source, type Transcript} from './project';

export type Caption = {startFrame: number; endFrame: number; text: string};
export type ResolvedCut = {
  cut: Cut; from: number; duration: number; rate: number;
  trim: Record<Source | 'audio', number>; captions: Caption[];
};
export type CompositionProps = {
  cuts: ResolvedCut[];
  duration: number;
  tracks: Record<Source, {url: string; width: number; height: number}> & {audio: {url: string}};
};

export function resolveTimeline(projectId: string, media: Media, draft: DraftInput, transcript: Transcript | null,
  baseUrl = ''): CompositionProps {
  let elapsed = 0;
  const segments = transcript?.segments ?? [];
  const cuts = draft.cuts.map(cut => {
    if (!contains(media.shared, cut.range)) throw new Error('A cut is outside the usable shared recording');
    const {startMs, endMs} = cut.range;
    const from = Math.round(elapsed / frameMs);
    elapsed += endMs - startMs;
    const duration = Math.round(elapsed / frameMs) - from;
    const rate = (endMs - startMs) / (duration * frameMs);
    const trim = {
      webcam: Math.max(0, (startMs - media.webcam.originMs) / frameMs),
      desktop: Math.max(0, (startMs - media.desktop.originMs) / frameMs),
      audio: Math.max(0, (startMs - media.audio.originMs) / frameMs),
    };
    const captions = segments.flatMap(segment => {
      if (segment.endMs <= startMs || segment.startMs >= endMs) return [];
      const speech = segment.words.length ? segment.words : [segment];
      return speech.flatMap(word => {
        const start = Math.max(word.startMs, startMs);
        const end = Math.min(word.endMs, endMs);
        if (end <= start) return [];
        const startFrame = Math.floor((start - startMs) / (frameMs * rate));
        const endFrame = Math.min(duration, Math.ceil((end - startMs) / (frameMs * rate)));
        return [{startFrame, endFrame, text: word.text.trim()}];
      });
    }).sort((a, b) => a.startFrame - b.startFrame);
    return {cut, from, duration, rate, trim, captions};
  });
  const track = (source: Source) => ({
    url: baseUrl + mediaUrl(projectId, source),
    width: media[source].width,
    height: media[source].height,
  });
  return {cuts, duration: Math.round(elapsed * fps / 1000),
    tracks: {webcam: track('webcam'), desktop: track('desktop'), audio: {url: baseUrl + mediaUrl(projectId, 'audio')}}};
}

function blendCrop(left: Crop, right: Crop, t: number): Crop {
  if (left.fit !== right.fit) return left;
  return {
    x: left.x + (right.x - left.x) * t,
    y: left.y + (right.y - left.y) * t,
    zoom: left.zoom + (right.zoom - left.zoom) * t,
    fit: left.fit,
  };
}

export function framingAt(cut: Cut, atMs: number): Framing {
  const index = cut.framing.findLastIndex(point => point.atMs <= atMs);
  const current = cut.framing[Math.max(index, 0)];
  const next = cut.framing[index + 1];
  if (!next || next.transition === 'hard' || next.layout !== current.layout) return current;
  const fraction = (atMs - current.atMs) / (next.atMs - current.atMs);
  return {...current, webcam: blendCrop(current.webcam, next.webcam, fraction),
    desktop: blendCrop(current.desktop, next.desktop, fraction)};
}

function merge(ranges: Range[], shared: Range): Range[] {
  const result: Range[] = [];
  for (const range of ranges.toSorted((a, b) => a.startMs - b.startMs)) {
    const startMs = Math.max(shared.startMs, range.startMs);
    const endMs = Math.min(shared.endMs, range.endMs);
    if (startMs >= endMs) continue;
    const last = result.at(-1);
    if (last && last.endMs >= startMs) last.endMs = Math.max(last.endMs, endMs);
    else result.push({startMs, endMs});
  }
  return result;
}

export function coverage(project: Project) {
  const {shared} = project.media;
  const suggested = merge(project.candidates.flatMap(candidate => candidate.ranges), shared);
  const drafts = merge(project.drafts.flatMap(draft => draft.cuts.map(cut => cut.range)), shared);
  const exported = merge(project.exports.flatMap(record => record.draft.cuts.map(cut => cut.range)), shared);
  const unclipped: Range[] = [];
  let startMs = shared.startMs;
  for (const range of merge([...drafts, ...exported], shared)) {
    if (range.startMs > startMs) unclipped.push({startMs, endMs: range.startMs});
    startMs = range.endMs;
  }
  if (startMs < shared.endMs) unclipped.push({startMs, endMs: shared.endMs});
  return {suggested, drafts, exported, unclipped};
}
