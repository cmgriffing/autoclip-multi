import {lazy, StrictMode, Suspense, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {initialFraming, type DraftInput, type Job, type Project, type Transcript} from '../shared/project';
import {api, formatTime, projectApi, sourceLabel} from './api';
import {Coverage} from './Coverage';
import {ImportProject} from './ImportProject';
import {HarnessSettings, type Settings} from './setup';
import './style.css';

const DraftEditor = lazy(() => import('./DraftEditor').then(module => ({default: module.DraftEditor})));

type ProjectItem = Pick<Project, 'id' | 'name' | 'createdAt'>;
type JobRequest = {kind: 'scan' | 'transcribe'} | {kind: 'draft'; candidateId: string} |
  {kind: 'export'; draftId: string; revision: number};

function App() {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [project, setProject] = useState<Project>();
  const [settings, setSettings] = useState<Settings>({harnesses: []});
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [draftId, setDraftId] = useState<string>();
  const [view, setView] = useState<'project' | 'import' | 'settings'>('import');
  const [job, setJob] = useState<Job | null>(null);
  const [retry, setRetry] = useState<JobRequest>();
  const [pending, setPending] = useState<Record<string, DraftInput>>({});
  const [showDismissed, setShowDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const currentId = useRef<string | undefined>(undefined);
  const navigating = useRef(0);
  const draft = project?.drafts.find(item => item.id === draftId);
  const working = draft ? pending[draft.id] ?? draft : undefined;
  const running = job?.state === 'running' || job?.state === 'cancelling';
  const setting = project?.selection ?? settings.selection;
  const report = (reason: unknown) => setError((reason as Error).message);
  const refreshSettings = async () => setSettings(await api<Settings>('/settings'));

  useEffect(() => {
    let disposed = false;
    Promise.all([api<ProjectItem[]>('/projects'), api<Settings>('/settings')]).then(([list, preferences]) => {
      if (disposed) return;
      setProjects(list);
      setSettings(preferences);
      const selected = new URLSearchParams(location.search).get('project');
      if (selected && list.some(item => item.id === selected)) void openProject(selected);
    }).catch(reason => {if (!disposed) report(reason);});
    return () => {disposed = true;};
  }, []);

  async function openProject(id: string, supplied?: Project) {
    const generation = ++navigating.current;
    setBusy(true);
    setError('');
    try {
      const active = await api<Job | null>(projectApi(id) + '/jobs');
      const [data, text] = await Promise.all([
        supplied ? Promise.resolve(supplied) : api<Project>(projectApi(id)),
        supplied ? Promise.resolve(null) : api<Transcript | null>(projectApi(id) + '/transcript'),
      ]);
      if (generation !== navigating.current) return;
      currentId.current = id;
      setProject(data);
      setTranscript(text);
      setJob(active);
      setRetry(undefined);
      setDraftId(undefined);
      setShowDismissed(false);
      setView('project');
      history.replaceState(null, '', '?project=' + id);
    } catch (reason) {
      if (generation === navigating.current) report(reason);
    } finally {
      if (generation === navigating.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!job || (job.state !== 'running' && job.state !== 'cancelling')) return;
    let disposed = false;
    let timeout: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const path = projectApi(job.projectId);
        const result = await api<Job>(path + '/jobs/' + job.id);
        if (disposed) return;
        if (result.state === 'running' || result.state === 'cancelling') {
          setJob(result);
          timeout = setTimeout(poll, 550);
          return;
        }
        if (result.state === 'complete') {
          const [latest, text] = await Promise.all([api<Project>(path), api<Transcript | null>(path + '/transcript')]);
          if (disposed || currentId.current !== latest.id) return;
          apply(latest);
          setTranscript(text);
          if (result.draftId) setDraftId(result.draftId);
        }
        setJob(result);
      } catch (reason) {
        if (!disposed) {
          if ((reason as Error).message === 'Job not found') {
            setJob({...job, state: 'failed', message: 'The local editor restarted. Run the job again.'});
          } else {
            timeout = setTimeout(poll, 1500);
          }
        }
      }
    };
    timeout = setTimeout(poll, 250);
    return () => {disposed = true; clearTimeout(timeout);};
  }, [job?.id]);

  function apply(project: Project) {
    if (currentId.current === project.id) setProject(current =>
      current?.id === project.id && (current.revision ?? 0) > (project.revision ?? 0) ? current : project,
    );
  }

  async function start(request: JobRequest, id = project?.id) {
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      const started = await api<Job>(projectApi(id) + '/jobs', 'POST', request);
      if (id === currentId.current) {
        setRetry(request);
        setJob(started);
      }
    } catch (reason) {report(reason);}
    finally {setBusy(false);}
  }

  async function addDraft() {
    if (!project) return;
    setBusy(true);
    setError('');
    try {
      const {shared} = project.media;
      const result = await api<{project: Project; draftId: string}>(projectApi(project.id) + '/drafts', 'POST', {
        name: 'Untitled Short',
        cuts: [{id: crypto.randomUUID(), range: {startMs: shared.startMs, endMs: Math.min(shared.endMs, shared.startMs + 8000)},
          framing: [initialFraming(crypto.randomUUID())]}],
      });
      apply(result.project);
      setDraftId(result.draftId);
    } catch (reason) {report(reason);}
    finally {setBusy(false);}
  }

  async function saveDraft(exportAfter: boolean) {
    if (!project || !draft || !working) return;
    setSaving(true);
    setError('');
    try {
      let revision = draft.revision;
      if (working !== draft) {
        const updated = await api<Project>(projectApi(project.id) + '/drafts/' + draft.id, 'PUT',
          {name: working.name, cuts: working.cuts, revision});
        revision = updated.drafts.find(item => item.id === draft.id)!.revision;
        apply(updated);
        setPending(current => {
          if (current[draft.id] !== working) return current;
          const next = {...current};
          delete next[draft.id];
          return next;
        });
      }
      if (exportAfter) await start({kind: 'export', draftId: draft.id, revision}, project.id);
    } catch (reason) {report(reason);}
    finally {setSaving(false);}
  }

  const showProject = () => {
    setView('project');
    setDraftId(undefined);
  };

  return <div className="app">
    <header className="topbar">
      <div className="wordmark"><span className="mark" aria-hidden="true" />AUTOCLIP<span className="wordmark-detail">/ SHORTS</span></div>
      <div className="top-actions">
        {project && <button className={view === 'project' && !draftId ? 'chosen' : ''} onClick={showProject}>Moments</button>}
        <button className={view === 'settings' ? 'chosen' : ''} onClick={() => setView('settings')}>Settings</button>
      </div>
    </header>
    <div className="workspace">
      <nav className="rail" aria-label="Projects and drafts">
        <div className="rail-title">Projects</div>
        <button className="new-project" onClick={() => {setError(''); setView('import');}}>＋ New project</button>
        <div className="project-list">{projects.map(item => <button key={item.id} title={item.name}
          className={project?.id === item.id && view !== 'import' ? 'chosen' : ''} disabled={busy}
          onClick={() => void openProject(item.id)}>{item.name}</button>)}</div>
        {project && <div className="rail-drafts">
          <div className="rail-title">Drafts</div>
          {project.drafts.length === 0 && <p className="muted">No drafts yet</p>}
          {project.drafts.map(item => <button key={item.id} className={view === 'project' && draftId === item.id ? 'chosen' : ''}
            title={item.name} onClick={() => {setDraftId(item.id); setView('project');}}>
            {item.name}{pending[item.id] && <span aria-label="Unsaved"> •</span>}
          </button>)}
          <button className="new-draft" disabled={busy} onClick={() => {setView('project'); void addDraft();}}>＋ Manual draft</button>
        </div>}
      </nav>
      <main>
        {error && <div className="notification error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
        {job && <div className={'notification ' + (job.state === 'failed' ? 'error' : '')} role={job.state === 'failed' ? 'alert' : 'status'}>
          <div><span className={'job-dot ' + (running ? 'working' : '')} /> {job.message}</div>
          <div className="button-row">
            {running && <button disabled={job.state === 'cancelling'} onClick={() => void api(projectApi(job.projectId) + '/jobs/' + job.id, 'DELETE').catch(report)}>Cancel job</button>}
            {!running && retry && (job.state === 'failed' || job.state === 'cancelled') &&
              <button onClick={() => {void start(retry);}}>Retry</button>}
            {!running && <button onClick={() => setJob(null)}>Dismiss</button>}
          </div>
        </div>}
        {view === 'import' && <ImportProject onComplete={item => {
          setProjects(list => [item, ...list]);
          void openProject(item.id, item);
        }} />}
        {view === 'settings' && <HarnessSettings key={project?.id} settings={settings} project={project}
          onDefault={selection => setSettings(current => ({...current, selection}))} onProject={apply} reload={refreshSettings} />}
        {view === 'project' && project && <>
          <header className="project-heading">
            <div><div className="section-kicker">Recording project</div><h1>{project.name}</h1>
              <p className="mono muted">{formatTime(project.media.shared.endMs - project.media.shared.startMs)} usable · Master {sourceLabel[project.media.audio.source]} / track {project.media.audio.stream}</p></div>
            <div className="button-row">
              {!project.transcript && <button disabled={busy || running} onClick={() => void start({kind: 'transcribe'})}>Transcribe audio</button>}
              {project.transcript && <>
                <span className="transcript-status">{project.transcript.segments} transcript segments</span>
                <button disabled={busy || running} onClick={() => void start({kind: 'transcribe'})}>Refresh transcript</button>
              </>}
              <button className="primary" disabled={busy || running || !project.transcript || !setting} onClick={() => void start({kind: 'scan'})}>
                {project.scans.length ? 'Find more moments' : 'Find moments'}</button>
            </div>
          </header>
          {draft && working ? <Suspense fallback={<p role="status">Loading preview…</p>}><DraftEditor key={draft.id} project={project} draft={draft} working={working} transcript={transcript}
            saving={saving} exporting={running || busy}
            onChange={value => setPending(current => ({...current, [draft.id]: value}))}
            onSave={() => void saveDraft(false)} onExport={() => void saveDraft(true)} /></Suspense> :
            <section className="moments">
              <div className="section-title"><h2>Moment shortlist</h2><span className="mono">{project.scans.length} {project.scans.length === 1 ? 'scan' : 'scans'}</span></div>
              {!setting && <p className="muted">Connect a harness in <button className="text-button" onClick={() => setView('settings')}>Settings</button> to find moments.</p>}
              {!project.candidates.length && <p className="muted">{project.scans.length ? 'Completed scans found no distinct suggestions.' :
                'Transcribe the master track and scan for ideas to start a shortlist.'}</p>}
              {project.candidates.some(candidate => candidate.state === 'dismissed') &&
                <label className="inline-check"><input type="checkbox" checked={showDismissed} onChange={event =>
                  setShowDismissed(event.target.checked)} /> Show dismissed</label>}
              <div className="candidate-list">{project.candidates.filter(candidate => showDismissed || candidate.state !== 'dismissed').map(candidate =>
                <article className="candidate" key={candidate.id}>
                  <div className="candidate-copy">
                    <div className="mono candidate-meta">{candidate.focus === 'both' ? 'Webcam + desktop' : sourceLabel[candidate.focus]}
                      {candidate.state === 'dismissed' ? ' · Dismissed' : candidate.state === 'drafted' ? ' · Drafted' : ''}</div>
                    <h3>{candidate.hook}</h3><p>{candidate.her.rationale}</p>
                    <div className="her">Helpful {candidate.her.helpful} · Emotional spark {candidate.her.emotional} · Relatable {candidate.her.relatable}</div>
                    <p className="mono muted">{candidate.ranges.map(range => formatTime(range.startMs) + '–' + formatTime(range.endMs)).join(' · ')}</p>
                  </div>
                  <div className="button-row">
                    {candidate.state !== 'dismissed' && <button className="primary" disabled={busy || running || !setting}
                      onClick={() => void start({kind: 'draft', candidateId: candidate.id})}>{candidate.state === 'drafted' ? 'Make another draft' : 'Generate draft'}</button>}
                    <button disabled={busy} onClick={() => void api<Project>(projectApi(project.id) + '/candidates/' + candidate.id, 'PATCH',
                      {state: candidate.state === 'dismissed' ? 'suggested' : 'dismissed'}).then(apply).catch(report)}>
                      {candidate.state === 'dismissed' ? 'Restore' : 'Dismiss'}</button>
                  </div>
                </article>)}</div>
            </section>}
          <Coverage project={project} />
          {project.exports.length > 0 && <section className="exports"><div className="section-title"><h2>Exports</h2></div>
            {project.exports.toReversed().map(record => <div className="export-row" key={record.id}>
              <span>{record.draft.name} <small>· Rev {record.draft.revision} · {new Date(record.createdAt).toLocaleString()}</small></span>
              <a href={'/api' + projectApi(project.id) + '/exports/' + record.id}>Download MP4</a>
            </div>)}
          </section>}
        </>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
