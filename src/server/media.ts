import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, realpath, rm, stat} from 'node:fs/promises';
import {extname, isAbsolute, join} from 'node:path';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import {frameMs, sourceSchema, type Project, type Range, type Source, type VideoAsset} from '../shared/project';
import {RequestError, run} from './process';
import {recordingExtension} from '../shared/recording';
import {projectDir, saveNewProject} from './store';

const localInput = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm'];
const fileSchema = z.string().trim().min(1).max(4096);
export const pairSchema = z.object({webcam: fileSchema, desktop: fileSchema});
export const importSchema = pairSchema.extend({
  name: z.string().trim().min(1).max(120),
  master: sourceSchema,
  stream: z.number().int().nonnegative(),
});

type Stream = {
  index: number; codec_type: string; codec_name: string; width?: number; height?: number;
  pix_fmt?: string; start_time?: string; duration?: string; sample_aspect_ratio?: string; field_order?: string;
  disposition?: {attached_pic?: number}; side_data_list?: {rotation?: number}[];
  tags?: {language?: string; title?: string};
};
type Probe = {streams: Stream[]; format: {format_name: string; start_time?: string}};

async function fingerprint(path: string) {
  const info = await stat(path, {bigint: true});
  if (!info.isFile()) throw new Error('Expected a regular file');
  return [info.dev, info.ino, info.size, info.mtimeNs].join(':');
}

async function probe(path: string) {
  if (!isAbsolute(path) || !recordingExtension(extname(path))) {
    throw new Error('Enter an absolute path to an MP4, MOV, MKV, or WebM');
  }
  const file = await realpath(path);
  const identity = await fingerprint(file);
  let result: Probe;
  try {
    result = JSON.parse(await run('ffprobe', ['-v', 'error', ...localInput,
      '-show_streams', '-show_format', '-of', 'json', file])) as Probe;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Install FFmpeg and ffprobe first');
    throw new Error('ffprobe could not read this recording');
  }
  const videos = result.streams.filter(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const video = videos[0];
  if (!video?.width || !video.height) throw new Error('No readable video stream was found');
  const audio = result.streams.filter(stream => stream.codec_type === 'audio');
  const baseline = Number(result.format.start_time) || 0;
  return {file, identity, format: result.format.format_name, baseline, video, videos: videos.length, audio};
}

async function checkedProbe(path: string, role: Source) {
  try {
    return await probe(path);
  } catch (error) {
    const detail = error instanceof Error && 'code' in error ? 'The file could not be opened' : (error as Error).message;
    throw new RequestError(role + ' · ' + detail, 422);
  }
}

export async function inspectPair(pair: z.infer<typeof pairSchema>) {
  const sources = await Promise.all([checkedProbe(pair.webcam, 'webcam'), checkedProbe(pair.desktop, 'desktop')]);
  return Object.fromEntries(sources.map((input, index) => [index === 0 ? 'webcam' : 'desktop', {
    width: input.video.width, height: input.video.height, codec: input.video.codec_name,
    audio: input.audio.map(track => ({
      index: track.index, label: track.tags?.title || track.tags?.language || track.codec_name,
    })),
  }]));
}

async function packetBounds(file: string, indices: number[]) {
  // Some containers omit stream durations. Scan packet timestamps without accumulating packets in memory.
  const child = spawn('ffprobe', ['-v', 'error', ...localInput, '-show_packets',
    '-show_entries', 'packet=stream_index,pts_time,duration_time', '-of', 'csv=p=0', file],
  {stdio: ['ignore', 'pipe', 'ignore']});
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  const bounds = new Map<number, {start: number; end: number}>();
  const lines = createInterface({input: child.stdout});
  try {
    for await (const line of lines) {
      const [index, timestamp, duration] = line.split(',');
      const pts = Number(timestamp);
      if (!indices.includes(Number(index)) || !Number.isFinite(pts)) continue;
      const end = pts + (Number(duration) || 0);
      const previous = bounds.get(Number(index));
      bounds.set(Number(index), {start: Math.min(pts, previous?.start ?? pts), end: Math.max(end, previous?.end ?? end)});
    }
    if (await done !== 0) throw new RequestError('Could not read stream timestamps', 422);
    return bounds;
  } finally {
    lines.close();
  }
}

async function streamRanges(input: Awaited<ReturnType<typeof probe>>, streams: Stream[]) {
  const missing = streams.filter(stream => !Number.isFinite(Number(stream.start_time)) || Number(stream.duration) <= 0 ||
    !Number.isFinite(Number(stream.duration)));
  const packets = missing.length ? await packetBounds(input.file, missing.map(stream => stream.index)) : new Map();
  return streams.map(stream => {
    const originalStart = Number(stream.start_time);
    const start = Number.isFinite(originalStart) ? originalStart : packets.get(stream.index)?.start;
    const duration = Number(stream.duration);
    const end = Number.isFinite(duration) && duration > 0 && start !== undefined ? start + duration : packets.get(stream.index)?.end;
    if (start === undefined || end === undefined || !(end > start)) {
      throw new RequestError('Could not establish timing for stream ' + stream.index, 422);
    }
    const originMs = Math.round((start - input.baseline) * 1000);
    const range: Range = {
      startMs: Math.max(0, Math.ceil((start - input.baseline) * 1000 - 0.001)),
      endMs: Math.floor((end - input.baseline) * 1000 + 0.001),
    };
    return {originMs, range};
  });
}

async function ffmpeg(args: string[], signal?: AbortSignal) {
  try {
    return await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError('Install FFmpeg and ffprobe first', 422);
    throw new RequestError('FFmpeg could not process this recording. Check its codec and available disk space.', 422);
  }
}

async function prepareVideo(input: Awaited<ReturnType<typeof probe>>, timing: {originMs: number; range: Range},
  destination: string): Promise<VideoAsset> {
  const video = input.video;
  const rotation = video.side_data_list?.find(data => data.rotation)?.rotation ?? 0;
  const original = input.format.split(',').includes('mp4') && /\.(mp4|m4v)$/i.test(input.file) &&
    input.videos === 1 && video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' &&
    rotation === 0 && timing.originMs === 0 && input.baseline === 0 &&
    (video.sample_aspect_ratio === '1:1' || !video.sample_aspect_ratio) &&
    (video.field_order === 'progressive' || !video.field_order);
  let width = video.width!;
  let height = video.height!;
  if (!original) {
    const filter = ['setpts=PTS-STARTPTS',
      'scale=trunc(iw*sar/2)*2:trunc(ih/2)*2', 'setsar=1'];
    if (video.field_order && video.field_order !== 'progressive') filter.unshift('bwdif=mode=send_frame:deint=interlaced');
    await ffmpeg([...localInput, '-i', input.file, '-map', '0:' + video.index, '-an',
      '-vf', filter.join(','), '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', destination]);
    const proxy = await probe(destination);
    width = proxy.video.width!;
    height = proxy.video.height!;
    const [proxyTiming] = await streamRanges(proxy, [proxy.video]);
    timing.range.endMs = Math.min(timing.range.endMs, timing.originMs + proxyTiming.range.endMs);
  }
  return {path: input.file, fingerprint: input.identity, stream: video.index, playback: original ? 'original' : 'proxy',
    width, height, ...timing};
}

export async function importProject(input: z.infer<typeof importSchema>): Promise<Project> {
  const id = randomUUID();
  const dir = projectDir(id);
  const [webcam, desktop] = await Promise.all([
    checkedProbe(input.webcam, 'webcam'), checkedProbe(input.desktop, 'desktop'),
  ]);
  const master = input.master === 'webcam' ? webcam : desktop;
  const track = master.audio.find(stream => stream.index === input.stream);
  if (!track) throw new RequestError('The selected ' + input.master + ' audio track is unavailable', 422);
  const [webcamTimes, desktopTimes] = await Promise.all([
    streamRanges(webcam, master === webcam ? [webcam.video, track] : [webcam.video]),
    streamRanges(desktop, master === desktop ? [desktop.video, track] : [desktop.video]),
  ]);
  const [webcamTime] = webcamTimes;
  const [desktopTime] = desktopTimes;
  const audio = {...(master === webcam ? webcamTimes[1] : desktopTimes[1]), source: input.master, stream: track.index};
  await mkdir(dir, {recursive: true, mode: 0o700});
  try {
    const prepared = await Promise.allSettled([
      prepareVideo(webcam, webcamTime, join(dir, 'webcam.mp4')),
      prepareVideo(desktop, desktopTime, join(dir, 'desktop.mp4')),
      ffmpeg([...localInput, '-i', master.file, '-map', '0:' + track.index, '-vn',
        '-af', 'asetpts=PTS-STARTPTS,aresample=async=1000:first_pts=0', '-c:a', 'aac', '-b:a', '256k',
        '-movflags', '+faststart', join(dir, 'master.m4a')]),
    ]);
    for (const result of prepared) if (result.status === 'rejected') throw result.reason;
    const [camResult, screenResult] = prepared;
    if (camResult.status !== 'fulfilled' || screenResult.status !== 'fulfilled') throw new Error('Media preparation failed');
    const cam = camResult.value;
    const screen = screenResult.value;
    const shared = {
      startMs: Math.max(cam.range.startMs, screen.range.startMs, audio.range.startMs),
      endMs: Math.min(cam.range.endMs, screen.range.endMs, audio.range.endMs),
    };
    if (shared.endMs - shared.startMs < frameMs) {
      throw new RequestError('Webcam, desktop, and master audio have no usable shared recording range', 422);
    }
    await Promise.all([cam, screen].map(assertOriginal));
    const project: Project = {version: 1, revision: 1, id, name: input.name, createdAt: new Date().toISOString(),
      media: {webcam: cam, desktop: screen, audio, shared}, candidates: [], scans: [], drafts: [], draftSelections: {}, exports: []};
    await saveNewProject(project);
    return project;
  } catch (error) {
    await rm(dir, {force: true, recursive: true});
    throw error;
  }
}

async function assertOriginal(source: VideoAsset) {
  if (await fingerprint(source.path).catch(() => null) !== source.fingerprint) {
    throw new RequestError('An original recording moved or changed. Import the current pair as a new project.', 422);
  }
}

export async function playbackPath(project: Project, source: Source | 'audio') {
  const dir = projectDir(project.id);
  if (source === 'audio') return join(dir, 'master.m4a');
  if (project.media[source].playback === 'proxy') return join(dir, source + '.mp4');
  await assertOriginal(project.media[source]);
  return project.media[source].path;
}

export async function extractAnalysisAudio(project: Project, destination: string, signal: AbortSignal) {
  const original = project.media[project.media.audio.source];
  await assertOriginal(original);
  await ffmpeg([...localInput, '-i', original.path, '-map', '0:' + project.media.audio.stream, '-vn',
    '-af', 'asetpts=PTS-STARTPTS,aresample=16000:async=1000:first_pts=0', '-ac', '1', '-c:a', 'pcm_s16le', destination], signal);
}

export async function extractFrame(project: Project, source: Source, atMs: number, destination: string, signal: AbortSignal) {
  await ffmpeg(['-ss', String((atMs - project.media[source].originMs) / 1000), ...localInput,
    '-i', await playbackPath(project, source), '-map', '0:v:0', '-frames:v', '1',
    '-vf', 'scale=640:640:force_original_aspect_ratio=decrease', '-q:v', '4', destination], signal);
}
