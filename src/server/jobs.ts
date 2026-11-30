import {randomUUID} from 'node:crypto';
import type {Job} from '../shared/project';
import {RequestError} from './process';

type Entry = {job: Job; controller: AbortController};
const entries = new Map<string, Entry>();
const active = new Map<string, string>();
const initialMessage = {transcribe: 'Preparing transcription', scan: 'Preparing scan', draft: 'Preparing draft', export: 'Preparing export'};

export function startJob(projectId: string, kind: Job['kind'],
  worker: (signal: AbortSignal, progress: (message: string) => void) => Promise<{message: string; draftId?: string}>) {
  if (active.has(projectId)) throw new RequestError('A job is already running for this project.', 409);
  if (active.size >= 2) throw new RequestError('Two projects are already running jobs. Retry when one finishes.', 429);
  const id = randomUUID();
  const job: Job = {id, projectId, kind, state: 'running', message: initialMessage[kind]};
  const controller = new AbortController();
  entries.set(id, {job, controller});
  active.set(projectId, id);
  void Promise.resolve().then(() => worker(controller.signal, message => {
    if (job.state === 'running') job.message = message;
  })).then(result => {
    Object.assign(job, result, {state: 'complete'});
  }).catch(error => {
    if (controller.signal.aborted) {
      job.state = 'cancelled';
      job.message = 'Job cancelled';
    } else {
      job.state = 'failed';
      job.message = error instanceof RequestError ? error.message : 'The job failed. Check the local app log and retry.';
      if (!(error instanceof RequestError)) console.error(error);
    }
  }).finally(() => {
    active.delete(projectId);
    setTimeout(() => entries.delete(id), 60 * 60_000).unref();
  });
  return job;
}

export function currentJob(projectId: string) {
  const id = active.get(projectId);
  return id ? getJob(projectId, id) : null;
}

export function getJob(projectId: string, id: string) {
  const entry = entries.get(id);
  if (!entry || entry.job.projectId !== projectId) throw new RequestError('Job not found', 404);
  return entry.job;
}

export function cancelJob(projectId: string, id: string) {
  const job = getJob(projectId, id);
  if (job.state === 'running') {
    job.state = 'cancelling';
    job.message = 'Cancelling…';
    entries.get(id)?.controller.abort();
  }
  return job;
}
