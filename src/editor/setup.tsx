import {useState, type FormEvent} from 'react';
import type {Harness, HarnessStatus, Project, Selection} from '../shared/project';
import {api, projectApi} from './api';

export type Settings = {harnesses: Harness[]; selection?: Selection};

export function HarnessSettings({settings, project, onDefault, onProject, reload}: {
  settings: Settings; project?: Project; onDefault: (selection: Selection) => void;
  onProject: (project: Project) => void; reload: () => Promise<void>;
}) {
  const inherited = project?.selection ?? settings.selection;
  const [harness, setHarness] = useState(inherited?.harness ?? settings.harnesses[0]?.id ?? '');
  const [model, setModel] = useState(inherited?.model ?? '');
  const [status, setStatus] = useState<HarnessStatus>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const execute = async (operation: () => Promise<void>) => {
    setBusy(true);
    setNotice('');
    setError('');
    try {await operation();} catch (reason) {setError((reason as Error).message);}
    finally {setBusy(false);}
  };
  const check = (method?: string) => execute(async () => {
    const result = await api<HarnessStatus>('/harnesses/' + encodeURIComponent(harness) + '/check', 'POST', method ? {method} : {});
    setStatus(result);
    if (model && !result.models.some(option => option.id === model) && !result.sessionError) {
      setModel('');
      setNotice('The saved model is unavailable. Choose a current model or use the harness default.');
    }
  });
  const save = (scope: 'app' | 'project' | 'inherit') => execute(async () => {
    const selection = {harness, model: model || undefined};
    if (scope === 'app') {
      await api('/settings/selection', 'PUT', selection);
      onDefault(selection);
      setNotice('App default saved.');
    } else if (project) {
      onProject(await api<Project>(projectApi(project.id) + '/selection', 'PUT', {selection: scope === 'inherit' ? null : selection}));
      setNotice(scope === 'inherit' ? 'Project now uses the app default.' : 'Project override saved.');
    }
  });
  return <section className="import-screen">
    <div className="section-kicker">Settings</div>
    <h1>Editorial harness</h1>
    <p className="body-copy">The connected harness receives timed transcript excerpts and, if supported, selected still frames when you run editorial jobs. Your source recordings stay in the local editor.</p>
    <div className="import-form">
      <label>Harness<select value={harness} disabled={busy} onChange={event => {setHarness(event.target.value); setModel(''); setStatus(undefined);}}>
        {settings.harnesses.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        {harness && !settings.harnesses.some(item => item.id === harness) && <option value={harness}>{harness} (unavailable)</option>}
      </select></label>
      <div className="button-row">
        <button className="primary" disabled={busy || !harness} onClick={() => void check()}>{busy ? 'Working…' : 'Check connection'}</button>
        <button disabled={busy} onClick={() => void execute(reload)}>Reload harness list</button>
      </div>
      {status && <>
        <p className="status-text">{status.agent} · {status.images ? 'Text and image input' : 'Text input'}{!status.sessionError && ' · Connected'}</p>
        {status.sessionError && <p className="error" role="alert">{status.sessionError}</p>}
        {status.auth.length > 0 && <div className="button-row">{status.auth.map(method =>
          <button key={method.id} disabled={busy} title={method.description} onClick={() => void check(method.id)}>Authenticate with {method.name}</button>)}</div>}
        {!status.sessionError && <>
          <label>Model<select value={model} disabled={busy} onChange={event => setModel(event.target.value)}>
            <option value="">Harness default{status.current ? ' · ' + status.current : ''}</option>
            {status.models.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select></label>
          <div className="button-row">
            <button disabled={busy} onClick={() => void save('app')}>Save as app default</button>
            {project && <button disabled={busy} onClick={() => void save('project')}>Set project override</button>}
          </div>
        </>}
      </>}
      {project?.selection && <button disabled={busy} onClick={() => void save('inherit')}>Use app default for this project</button>}
      <small>App default · {settings.selection ? settings.selection.harness + (settings.selection.model ? ' / ' + settings.selection.model : '') : 'Unconfigured'}
        {project && (' | Project · ' + (project.selection?.harness ?? 'Inherits default'))}</small>
      {notice && <div role="status">{notice}</div>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  </section>;
}
