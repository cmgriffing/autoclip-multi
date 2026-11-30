import {useRef, useState, type DragEvent, type FormEvent} from 'react';
import type {Project, Source} from '../shared/project';
import {recordingExtension, recordingExtensions} from '../shared/recording';
import {api, sourceLabel} from './api';

declare global {
  interface Window {
    autoclipFiles?: {pathForFile: (file: File) => string};
  }
}

const roles = ['webcam', 'desktop'] as const;
type Paths = Record<Source, string>;
type Checks = Record<Source, {width: number; height: number; codec: string; audio: {index: number; label: string}[]}>;

function recordingName(path: string) {
  const fileName = path.split(/[\\/]/).at(-1) ?? '';
  const extension = recordingExtension(fileName);
  return (extension ? fileName.slice(0, -extension.length) : fileName).trim();
}

function roleFromName(path: string): Source | undefined {
  const words = recordingName(path).toLowerCase().split(/[^a-z0-9]+/);
  const webcam = words.some(word => ['webcam', 'camera', 'cam', 'facecam'].includes(word));
  const desktop = words.some(word => ['desktop', 'screen', 'display', 'screencap'].includes(word));
  if (webcam !== desktop) return webcam ? 'webcam' : 'desktop';
}

function RecordingField({role, path, checked, busy, onPathChange, onFiles}: {
  role: Source; path: string; checked?: Checks[Source]; busy: boolean;
  onPathChange: (path: string) => void; onFiles: (files: FileList) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const label = sourceLabel[role];
  const hasFileBridge = Boolean(window.autoclipFiles);
  const dragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy || !hasFileBridge ? 'none' : 'copy';
    if (!busy && hasFileBridge) setDragging(true);
  };
  return <fieldset className="recording-field" disabled={busy}
    onDragOver={dragOver}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setDragging(false);
      if (!busy) onFiles(event.dataTransfer.files);
    }}>
    <legend>{label} recording</legend>
    {hasFileBridge && <div className={'recording-drop' + (dragging && !busy ? ' drag-active' : '')}>
      <span>Drop a recording here</span>
      <button type="button" aria-label={'Choose ' + role + ' file'} onClick={() => input.current?.click()}>Choose file</button>
      <input ref={input} id={role + '-file'} type="file" accept={recordingExtensions.join(',')} hidden
        onChange={event => {
          if (event.currentTarget.files?.length) onFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
    </div>}
    <label>{label} recording path<input className="mono" value={path} required
      onChange={event => onPathChange(event.target.value)}
      placeholder={'/Users/you/Recordings/' + (role === 'webcam' ? 'webcam.mp4' : 'desktop.mkv')} /></label>
    {checked && <small>{checked.width} × {checked.height} · {checked.codec}</small>}
  </fieldset>;
}

export function ImportProject({onComplete}: {onComplete: (project: Project) => void}) {
  const [name, setName] = useState('');
  const [paths, setPaths] = useState<Paths>({webcam: '', desktop: ''});
  const [checked, setChecked] = useState<Checks>();
  const [master, setMaster] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canCheck = roles.every(role => paths[role].trim());
  const defaultName = recordingName(paths.webcam.trim()).slice(0, 120) || 'Untitled recording';

  const changePaths = (change: Partial<Paths>) => {
    setPaths(current => ({...current, ...change}));
    setChecked(undefined);
    setError('');
  };

  const chooseFiles = (role: Source, files: FileList) => {
    const bridge = window.autoclipFiles;
    if (!bridge) {
      setError('Open the desktop editor to drop recordings here, or paste their absolute paths.');
      return;
    }
    if (files.length < 1 || files.length > 2 || [...files].some(file => !recordingExtension(file.name))) {
      setError('Choose one or two MP4, MOV, MKV, WebM, or M4V recordings.');
      return;
    }
    const [first, second] = [...files].map(file => bridge.pathForFile(file));
    if (!first || (files.length === 2 && !second)) {
      setError('Drop recordings directly from Finder or use Choose file.');
      return;
    }
    if (!second) {
      changePaths({[role]: first});
      return;
    }
    const a = roleFromName(first);
    const b = roleFromName(second);
    const desktopFirst = (a === 'desktop' && b !== 'desktop') || (b === 'webcam' && a !== 'webcam');
    changePaths(desktopFirst ? {webcam: second, desktop: first} : {webcam: first, desktop: second});
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !canCheck) return;
    setBusy(true);
    setError('');
    try {
      if (!checked) {
        const check = await api<Checks>('/media-checks', 'POST', paths);
        const first = roles.find(role => check[role].audio.length);
        setChecked(check);
        setMaster(first === undefined ? '' : first + ':' + check[first].audio[0].index);
      } else {
        const [role, index] = master.split(':');
        onComplete(await api<Project>('/projects', 'POST', {
          ...paths, name: name.trim() || defaultName, master: role, stream: Number(index),
        }));
      }
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return <section className="import-screen">
    <div className="section-kicker">Recording project</div>
    <h1>Import a synchronized pair</h1>
    <p className="body-copy">Choose your webcam and desktop recordings from the same take. The editor uses one master track for transcription, playback, and export.</p>
    <form className="import-form" onSubmit={submit}
      onDragOver={event => {if (event.dataTransfer.types.includes('Files')) event.preventDefault();}}
      onDrop={event => {if (event.dataTransfer.types.includes('Files')) event.preventDefault();}}>
      <div className="recording-pair">
        {roles.map(role => <RecordingField key={role} role={role} path={paths[role]} checked={checked?.[role]} busy={busy}
          onPathChange={path => changePaths({[role]: path})} onFiles={files => chooseFiles(role, files)} />)}
      </div>
      <div className="recording-options">
        <small>{window.autoclipFiles ? 'You can drop both recordings together.' : 'Open the desktop editor for Finder drops and the file picker.'}</small>
        {canCheck && <button type="button" disabled={busy} onClick={() =>
          changePaths({webcam: paths.desktop, desktop: paths.webcam})}>Swap recordings</button>}
      </div>
      <label>Project name (optional)<input value={name} disabled={busy} maxLength={120}
        onChange={event => setName(event.target.value)} placeholder={defaultName} /></label>
      {checked && <label>Master audio<select value={master} disabled={busy} required onChange={event => setMaster(event.target.value)}>
        {!master && <option value="">No audio tracks found</option>}
        {roles.flatMap(role => checked[role].audio.map(track =>
          <option key={role + track.index} value={role + ':' + track.index}>{sourceLabel[role]} · Track {track.index} · {track.label}</option>))}
      </select></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !canCheck || Boolean(checked && !master)}>
        {busy ? (checked ? 'Preparing media…' : 'Checking recordings…') : checked ? 'Create project' : 'Check recordings'}
      </button>
    </form>
  </section>;
}
