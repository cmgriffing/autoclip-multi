import {z} from 'zod';

export const fps = 30;
export const width = 1080;
export const height = 1920;
export const frameMs = 1000 / fps;
export const sourceSchema = z.enum(['webcam', 'desktop']);
export type Source = z.infer<typeof sourceSchema>;

const milliseconds = z.number().int().nonnegative();
export const rangeSchema = z.object({startMs: milliseconds, endMs: milliseconds})
  .refine(({startMs, endMs}) => endMs > startMs, 'End must follow start');
export type Range = z.infer<typeof rangeSchema>;
export const contains = (outer: Range, inner: Range) =>
  inner.startMs >= outer.startMs && inner.endMs <= outer.endMs;

export const layoutSchema = z.enum(['webcam', 'desktop', 'stacked']);
export type Layout = z.infer<typeof layoutSchema>;
export const cropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  zoom: z.number().min(1).max(6),
  fit: z.enum(['cover', 'contain']),
});
export type Crop = z.infer<typeof cropSchema>;
export const framingSchema = z.object({
  id: z.uuid(),
  atMs: milliseconds,
  layout: layoutSchema,
  transition: z.enum(['hard', 'smooth']),
  webcam: cropSchema,
  desktop: cropSchema,
});
export type Framing = z.infer<typeof framingSchema>;
export const initialFraming = (id: string, layout: Layout = 'stacked'): Framing => ({
  id, layout, atMs: 0, transition: 'hard',
  webcam: {x: 0.5, y: 0.5, zoom: 1, fit: 'cover'},
  desktop: {x: 0.5, y: 0.5, zoom: 1, fit: 'contain'},
});

export const cutSchema = z.object({
  id: z.uuid(),
  range: rangeSchema,
  framing: z.array(framingSchema).min(1).max(100),
}).superRefine((cut, ctx) => {
  if (cut.range.endMs - cut.range.startMs < frameMs) {
    ctx.addIssue({code: 'custom', message: 'Each cut must last at least one output frame'});
  }
  if (cut.framing[0].atMs !== 0 || cut.framing.some((point, i, all) =>
    point.atMs >= cut.range.endMs - cut.range.startMs || (i > 0 && point.atMs <= all[i - 1].atMs)
  ) || new Set(cut.framing.map(point => point.id)).size !== cut.framing.length) {
    ctx.addIssue({code: 'custom', message: 'Framing needs unique points in time order, beginning at zero'});
  }
});
export type Cut = z.infer<typeof cutSchema>;
export const draftInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  cuts: z.array(cutSchema).min(1).max(100).refine(cuts => new Set(cuts.map(cut => cut.id)).size === cuts.length),
});
export type DraftInput = z.infer<typeof draftInputSchema>;
export type Draft = DraftInput & {id: string; candidateId?: string; revision: number; updatedAt: string};

export type VideoAsset = {
  path: string;
  fingerprint: string;
  stream: number;
  playback: 'original' | 'proxy';
  width: number;
  height: number;
  range: Range;
  originMs: number;
};
export type MasterAudio = {source: Source; stream: number; range: Range; originMs: number};
export type Media = {webcam: VideoAsset; desktop: VideoAsset; audio: MasterAudio; shared: Range};

export type Word = Range & {id: string; text: string};
export type Segment = Range & {id: string; text: string; words: Word[]};
export type Transcript = {revision: string; engine: string; segments: Segment[]};
export type TranscriptRef = Pick<Transcript, 'revision' | 'engine'> & {segments: number};

export const selectionSchema = z.object({harness: z.string().min(1).max(100), model: z.string().min(1).max(160).optional()});
export type Selection = z.infer<typeof selectionSchema>;
export const focusSchema = z.enum(['webcam', 'desktop', 'both']);
export const herSchema = z.object({
  helpful: z.number().int().min(0).max(5),
  emotional: z.number().int().min(0).max(5),
  relatable: z.number().int().min(0).max(5),
  rationale: z.string().trim().min(1).max(500),
});
export type Candidate = {
  id: string; hook: string; takeaway: string; her: z.infer<typeof herSchema>; focus: z.infer<typeof focusSchema>;
  anchors: string[]; ranges: Range[]; state: 'suggested' | 'dismissed' | 'drafted'; scanId: string;
};
export type Scan = {
  id: string; createdAt: string; considered: Range[]; candidateIds: string[]; selection: Selection;
};
export type Export = {id: string; draft: Draft; transcriptRevision?: string; createdAt: string};
export type Project = {
  version: 1; revision?: number; id: string; name: string; createdAt: string; media: Media;
  transcript?: TranscriptRef; selection?: Selection;
  candidates: Candidate[]; scans: Scan[]; drafts: Draft[]; draftSelections: Record<string, Selection>; exports: Export[];
};

export type Harness = {id: string; label: string};
export type HarnessStatus = {
  agent: string; images: boolean; auth: {id: string; name: string; description?: string}[];
  models: {id: string; label: string}[]; current?: string; sessionError?: string;
};
export type Job = {
  id: string; projectId: string; kind: 'transcribe' | 'scan' | 'draft' | 'export';
  state: 'running' | 'cancelling' | 'complete' | 'failed' | 'cancelled';
  message: string;
  draftId?: string;
};

export const mediaUrl = (projectId: string, source: Source | 'audio') => '/api/projects/' + projectId + '/media/' + source;
