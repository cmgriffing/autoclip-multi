import {randomUUID} from 'node:crypto';
import {Router, type ErrorRequestHandler} from 'express';
import {join} from 'node:path';
import {z} from 'zod';
import {contains, draftInputSchema, selectionSchema, sourceSchema, type Draft} from '../shared/project';
import {checkHarness, findHarness, harnesses} from './acp';
import {generateDraft, scanProject} from './editorial';
import {cancelJob, currentJob, getJob, startJob} from './jobs';
import {importProject, importSchema, inspectPair, pairSchema, playbackPath} from './media';
import {RequestError} from './process';
import {renderDraft} from './render';
import {getDefaultSelection, listProjects, loadProject, projectDir, readTranscript, saveDefaultSelection, updateProject} from './store';
import {transcribe} from './transcript';

const draftEdit = draftInputSchema.extend({revision: z.number().int().positive()});
const jobInput = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('transcribe')}),
  z.object({kind: z.literal('scan')}),
  z.object({kind: z.literal('draft'), candidateId: z.uuid()}),
  z.object({kind: z.literal('export'), draftId: z.uuid(), revision: z.number().int().positive()}),
]);

export function api(origin: () => string) {
  const router = Router();
  let importing = false;
  let connecting = false;
  router.get('/projects', async (_req, res) => {res.json(await listProjects());});
  router.post('/media-checks', async (req, res) => {res.json(await inspectPair(pairSchema.parse(req.body)));});
  router.post('/projects', async (req, res) => {
    if (importing) throw new RequestError('Another pair is being imported.', 409);
    importing = true;
    try {
      const project = await importProject(importSchema.parse(req.body));
      res.status(201).location('/api/projects/' + project.id).json(project);
    } finally {
      importing = false;
    }
  });
  router.get('/projects/:id', async (req, res) => {res.json(await loadProject(req.params.id));});
  router.get('/projects/:id/transcript', async (req, res) => {res.json(await readTranscript(await loadProject(req.params.id)));});
  router.get('/projects/:id/media/:source', async (req, res, next) => {
    const project = await loadProject(req.params.id);
    const source = sourceSchema.or(z.literal('audio')).parse(req.params.source);
    res.sendFile(await playbackPath(project, source), {cacheControl: false}, error => {if (error) next(error);});
  });
  router.get('/projects/:id/exports/:exportId', async (req, res, next) => {
    const project = await loadProject(req.params.id);
    const file = project.exports.find(record => record.id === req.params.exportId);
    if (!file) throw new RequestError('Export not found', 404);
    res.download(join(projectDir(project.id), 'exports', file.id + '.mp4'), 'short-' + file.id.slice(0, 8) + '.mp4',
      error => {if (error) next(error);});
  });
  router.get('/settings', async (_req, res) => {
    const [entries, selection] = await Promise.all([harnesses(), getDefaultSelection()]);
    res.json({harnesses: entries.map(({id, label}) => ({id, label})), selection});
  });
  router.post('/harnesses/:id/check', async (req, res) => {
    const {method} = z.object({method: z.string().max(160).optional()}).parse(req.body);
    if (connecting) throw new RequestError('A harness connection check is already running.', 409);
    connecting = true;
    try {
      res.json(await checkHarness(await findHarness(req.params.id), method));
    } finally {
      connecting = false;
    }
  });
  router.put('/settings/selection', async (req, res) => {
    const selection = selectionSchema.parse(req.body);
    await findHarness(selection.harness);
    await saveDefaultSelection(selection);
    res.json({selection});
  });
  router.put('/projects/:id/selection', async (req, res) => {
    const {selection} = z.object({selection: selectionSchema.nullable()}).parse(req.body);
    if (selection) await findHarness(selection.harness);
    const {project} = await updateProject(req.params.id, latest => {latest.selection = selection ?? undefined;});
    res.json(project);
  });
  router.patch('/projects/:id/candidates/:candidateId', async (req, res) => {
    const {state} = z.object({state: z.enum(['dismissed', 'suggested'])}).parse(req.body);
    const {project} = await updateProject(req.params.id, latest => {
      const candidate = latest.candidates.find(item => item.id === req.params.candidateId);
      if (!candidate) throw new RequestError('Candidate not found', 404);
      candidate.state = state === 'suggested' && latest.drafts.some(draft => draft.candidateId === candidate.id) ? 'drafted' : state;
    });
    res.json(project);
  });
  router.post('/projects/:id/drafts', async (req, res) => {
    const input = draftInputSchema.parse(req.body);
    const draft: Draft = {...input, id: randomUUID(), revision: 1, updatedAt: new Date().toISOString()};
    const {project} = await updateProject(req.params.id, latest => {
      if (draft.cuts.some(cut => !contains(latest.media.shared, cut.range))) throw new RequestError('A cut is outside the shared recording', 422);
      latest.drafts.push(draft);
    });
    res.status(201).json({project, draftId: draft.id});
  });
  router.put('/projects/:id/drafts/:draftId', async (req, res) => {
    const {revision, ...input} = draftEdit.parse(req.body);
    const {project} = await updateProject(req.params.id, latest => {
      const index = latest.drafts.findIndex(draft => draft.id === req.params.draftId);
      if (index < 0) throw new RequestError('Draft not found', 404);
      const draft = latest.drafts[index];
      if (draft.revision !== revision) throw new RequestError('This draft changed in another tab. Reopen it to see the latest version.', 409);
      if (input.cuts.some(cut => !contains(latest.media.shared, cut.range))) throw new RequestError('A cut is outside the shared recording', 422);
      latest.drafts[index] = {...draft, ...input, revision: revision + 1, updatedAt: new Date().toISOString()};
    });
    res.json(project);
  });
  router.get('/projects/:id/jobs', async (req, res) => {
    await loadProject(req.params.id);
    res.json(currentJob(req.params.id));
  });
  router.get('/projects/:id/jobs/:jobId', (req, res) => {res.json(getJob(req.params.id, req.params.jobId));});
  router.delete('/projects/:id/jobs/:jobId', (req, res) => {res.status(202).json(cancelJob(req.params.id, req.params.jobId));});
  router.post('/projects/:id/jobs', async (req, res) => {
    const input = jobInput.parse(req.body);
    const project = await loadProject(req.params.id);
    const draft = input.kind === 'export' ? project.drafts.find(item => item.id === input.draftId) : undefined;
    if (input.kind === 'export' && (!draft || draft.revision !== input.revision)) {
      throw new RequestError('Save the current draft before exporting.', 409);
    }
    const job = startJob(project.id, input.kind, async (signal, progress) => {
      switch (input.kind) {
        case 'transcribe':
          await transcribe(project, signal, progress);
          return {message: 'Transcript ready'};
        case 'scan': {
          const count = await scanProject(project, signal, progress);
          return {message: count ? count + (count === 1 ? ' new idea' : ' new ideas') : 'No new distinct ideas in this scan'};
        }
        case 'draft':
          return {draftId: await generateDraft(project, input.candidateId, signal, progress), message: 'Draft ready'};
        case 'export':
          await renderDraft(project, draft!, await readTranscript(project), origin(), signal, progress);
          return {message: 'MP4 export ready'};
      }
    });
    res.status(202).location('/api/projects/' + project.id + '/jobs/' + job.id).json(job);
  });
  router.use((_req, _res, next) => next(new RequestError('Endpoint not found', 404)));
  return router;
}

export const errorResponse: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {next(error); return;}
  if (error instanceof z.ZodError) {
    const problems = error.issues.slice(0, 3).map(issue => (issue.path.length ? issue.path.join('.') + ' · ' : '') + issue.message);
    res.status(422).json({error: {message: problems.join('. ')}});
  } else if (error instanceof RequestError) {
    res.status(error.status).json({error: {message: error.message}});
  } else if (error.status >= 400 && error.status < 500) {
    res.status(error.status).json({error: {message: error.status === 404 ? 'Local file not found' : 'Invalid request'}});
  } else {
    console.error(error);
    res.status(500).json({error: {message: 'The local service failed. Check its log and retry.'}});
  }
};
