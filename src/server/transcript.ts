import {createHash, randomUUID} from 'node:crypto';
import {existsSync, createReadStream} from 'node:fs';
import {rename, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import type {Project, Segment, Transcript} from '../shared/project';
import {extractAnalysisAudio} from './media';
import {RequestError, run} from './process';
import {projectDir, readJson, transcriptPath, updateProject, writeJson} from './store';

type RawWord = {start: number; end: number; text: string};
type RawSegment = RawWord & {words: RawWord[]};

async function whisper(args: string[], signal: AbortSignal) {
  const venv = resolve('.venv/bin/python');
  const python = process.env.AUTOCLIP_PYTHON || (existsSync(venv) ? venv : 'python3');
  try {
    return await run(python, [resolve('scripts/transcribe.py'), ...args], signal);
  } catch (error) {
    if (signal.aborted) throw error;
    const execError = error as NodeJS.ErrnoException & {stderr?: string};
    if (execError.code === 'ENOENT' || execError.stderr?.includes('Install the packages')) {
      throw new RequestError('Set up the MLX Whisper Python environment using the README.', 422);
    }
    throw new RequestError('MLX Whisper failed. Check the Python setup, model download, and available memory.', 422);
  }
}

export async function transcribe(project: Project, signal: AbortSignal, progress: (text: string) => void) {
  progress('Checking the local Whisper model');
  const config = process.env.AUTOCLIP_WHISPER_MODEL ? [process.env.AUTOCLIP_WHISPER_MODEL] : [];
  const {engine, model} = JSON.parse(await whisper(['engine', ...config], signal)) as {engine: string; model: string};
  const audio = project.media.audio;
  const input = project.media[audio.source].fingerprint + ':' + audio.stream;
  const revision = createHash('sha256').update(input + '\n' + engine).digest('hex');
  const path = transcriptPath(project.id, revision);
  let transcript: Transcript;
  if (existsSync(path)) {
    transcript = await readJson<Transcript>(path);
    progress('Reusing the cached transcript');
  } else {
    const dir = projectDir(project.id);
    const wav = join(dir, 'analysis.wav');
    const tempWav = join(dir, randomUUID() + '.wav');
    const tempJson = join(dir, randomUUID() + '.jsonl');
    try {
      if (!existsSync(wav)) {
        progress('Extracting the master track');
        await extractAnalysisAudio(project, tempWav, signal);
        await rename(tempWav, wav);
      }
      progress('Transcribing the recording locally');
      await whisper(['transcribe', wav, model, tempJson], signal);
      const segments: Segment[] = [];
      const lines = createInterface({input: createReadStream(tempJson)});
      const interval = (word: RawWord) => ({
        startMs: Math.max(audio.range.startMs, Math.round(word.start * 1000) + audio.originMs),
        endMs: Math.min(audio.range.endMs, Math.round(word.end * 1000) + audio.originMs),
        text: word.text,
      });
      for await (const line of lines) {
        signal.throwIfAborted();
        const raw = JSON.parse(line) as RawSegment;
        const segment = interval(raw);
        if (segment.endMs <= segment.startMs || !segment.text.trim()) continue;
        const id = 's' + (segments.length + 1);
        const words = raw.words.map((word, index) => ({...interval(word), id: id + 'w' + (index + 1)}))
          .filter(word => word.endMs > word.startMs && word.text.trim());
        segments.push({...segment, id, words});
      }
      transcript = {revision, engine, segments};
      signal.throwIfAborted();
      await writeJson(path, transcript);
    } finally {
      await Promise.all([tempWav, tempJson].map(file => rm(file, {force: true})));
    }
  }
  await updateProject(project.id, latest => {
    signal.throwIfAborted();
    latest.transcript = {revision, engine, segments: transcript.segments.length};
  });
}
