import {useEffect, useMemo, useRef, useState, type PointerEvent} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {Short, webcamHeight} from '../composition/Short';
import {fps, frameMs, height, initialFraming, width, type Crop, type Cut, type Draft, type DraftInput,
  type Framing, type Layout, type Project, type Range, type Source, type Transcript} from '../shared/project';
import {framingAt, resolveTimeline, type ResolvedCut} from '../shared/timeline';
import {formatTime, sourceLabel} from './api';

const layouts: Record<Layout, string> = {webcam: 'Webcam', desktop: 'Desktop', stacked: 'Stacked'};
const copyCut = (cut: Cut): Cut => ({...structuredClone(cut), id: crypto.randomUUID(),
  framing: cut.framing.map(point => ({...structuredClone(point), id: crypto.randomUUID()}))});

function numberField(label: string, value: number, min: number, max: number, step: number, change: (value: number) => void) {
  return <label>{label}<input type="number" key={value} defaultValue={value} min={min} max={max} step={step}
    onBlur={event => {
      const adjusted = event.target.valueAsNumber;
      if (Number.isFinite(adjusted) && adjusted >= min && adjusted <= max) change(adjusted);
      else event.target.value = String(value);
    }}
    onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur();}} /></label>;
}

function trimCut(cut: Cut, range: Range): Cut {
  const shift = range.startMs - cut.range.startMs;
  const duration = range.endMs - range.startMs;
  const base = framingAt(cut, Math.max(0, shift));
  return {...cut, range, framing: [{...base, atMs: 0}, ...cut.framing
    .filter(point => point.atMs - shift > 0 && point.atMs - shift < duration && point.id !== base.id)
    .map(point => ({...point, atMs: point.atMs - shift}))]};
}

export function DraftEditor({project, draft, working, transcript, saving, exporting, onChange, onSave, onExport}: {
  project: Project; draft: Draft; working: DraftInput; transcript: Transcript | null; saving: boolean; exporting: boolean;
  onChange: (draft: DraftInput) => void; onSave: () => void; onExport: () => void;
}) {
  const player = useRef<PlayerRef>(null);
  const drag = useRef<{id: number; x: number; y: number; crop: Crop; w: number; h: number} | null>(null);
  const [frame, setFrame] = useState(0);
  const [selected, setSelected] = useState(working.cuts[0].id);
  const [pointId, setPointId] = useState(working.cuts[0].framing[0].id);
  const [dragSource, setDragSource] = useState<Source>();
  const {shared} = project.media;
  const timeline = useMemo(() => resolveTimeline(project.id, project.media, working, transcript),
    [project.id, project.media, working, transcript]);
  const index = Math.max(0, timeline.cuts.findIndex(item => item.cut.id === selected));
  const current = timeline.cuts[index];
  const point = current.cut.framing.find(item => item.id === pointId) ?? current.cut.framing[0];
  const visible = (['webcam', 'desktop'] as const).filter(source => point.layout === 'stacked' || source === point.layout);

  useEffect(() => {
    const instance = player.current;
    if (!instance) return;
    const update = ({detail}: {detail: {frame: number}}) => setFrame(detail.frame);
    instance.addEventListener('frameupdate', update);
    return () => instance.removeEventListener('frameupdate', update);
  }, []);

  const jump = (cut: ResolvedCut, atMs = 0) => {
    player.current?.pause();
    const position = cut.from + Math.min(cut.duration - 1, Math.ceil(atMs / (frameMs * cut.rate) - 0.0001));
    player.current?.seekTo(position);
    setFrame(position);
  };
  const selectCut = (cut: ResolvedCut) => {
    setSelected(cut.cut.id);
    setPointId(cut.cut.framing[0].id);
    setDragSource(undefined);
    jump(cut);
  };
  const replaceCut = (value: Cut) => onChange({...working, cuts: working.cuts.map(cut => cut.id === value.id ? value : cut)});
  const changePoint = (replacement: Framing) => replaceCut({...current.cut, framing: current.cut.framing
    .map(item => item.id === replacement.id ? replacement : item).sort((a, b) => a.atMs - b.atMs)});
  const choosePoint = (item: Framing) => {
    setPointId(item.id);
    setDragSource(undefined);
    jump(current, item.atMs);
  };
  const addPoint = () => {
    const target = timeline.cuts.find(item => frame >= item.from && frame < item.from + item.duration) ?? current;
    if (target.cut.framing.length >= 100) return;
    const atMs = Math.floor(Math.max(0, frame - target.from) * frameMs * target.rate + 0.0001);
    let next = target.cut.framing.find(item => item.atMs === atMs);
    if (!next) {
      next = {...framingAt(target.cut, atMs), id: crypto.randomUUID(), atMs};
      replaceCut({...target.cut, framing: [...target.cut.framing, next].sort((a, b) => a.atMs - b.atMs)});
    }
    setSelected(target.cut.id);
    setPointId(next.id);
    setDragSource(undefined);
    jump(target, next.atMs);
  };
  const moveCut = (direction: -1 | 1) => {
    const next = [...working.cuts];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    onChange({...working, cuts: next});
    const before = next.slice(0, index + direction).reduce((total, cut) => total + cut.range.endMs - cut.range.startMs, 0);
    jump({...current, from: Math.round(before / frameMs)}, point.atMs);
  };
  const appendCut = (repeat: boolean) => {
    const cut = repeat ? copyCut(current.cut) : {id: crypto.randomUUID(),
      range: {startMs: shared.startMs, endMs: Math.min(shared.endMs, shared.startMs + 6000)},
      framing: [initialFraming(crypto.randomUUID())]};
    const cuts = [...working.cuts, cut];
    onChange({...working, cuts});
    setSelected(cut.id);
    setPointId(cut.framing[0].id);
    setDragSource(undefined);
    requestAnimationFrame(() => {player.current?.pause(); player.current?.seekTo(timeline.duration);});
  };
  const deleteCut = () => {
    const remaining = working.cuts.filter(cut => cut.id !== current.cut.id);
    onChange({...working, cuts: remaining});
    const next = index === 0 ? {...timeline.cuts[1], from: 0} : timeline.cuts[index - 1];
    selectCut(next);
  };
  const changeCrop = (source: Source, change: Partial<Crop>) => {
    changePoint({...point, [source]: {...point[source], ...change}});
    if (!drag.current) jump(current, point.atMs);
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragSource) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const crop = point[dragSource];
    const asset = project.media[dragSource];
    const scale = (crop.fit === 'cover' ? Math.max : Math.min)(rect.width / asset.width, rect.height / asset.height) * crop.zoom;
    drag.current = {id: event.pointerId, x: event.clientX, y: event.clientY, crop, w: asset.width * scale, h: asset.height * scale};
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current;
    if (!dragSource || !gesture || gesture.id !== event.pointerId) return;
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    changeCrop(dragSource, {x: clamp(gesture.crop.x - (event.clientX - gesture.x) / gesture.w),
      y: clamp(gesture.crop.y - (event.clientY - gesture.y) / gesture.h)});
  };

  return <section className="draft-workspace">
    <div className="draft-bar">
      <input aria-label="Draft name" maxLength={120} value={working.name} onChange={event => onChange({...working, name: event.target.value})} />
      <span className="mono draft-revision">Rev {draft.revision}</span>
      <button disabled={saving || working === draft || !working.name.trim()} onClick={onSave}>{saving ? 'Saving…' : 'Save draft'}</button>
      <button className="primary" disabled={exporting || saving || !working.name.trim()} onClick={onExport}>Export MP4</button>
    </div>
    <div className="edit-grid">
      <div className="monitor">
        <div className="monitor-title"><span>PROGRAM</span><span>1080 × 1920 / 30 FPS</span></div>
        <div className="screen">
          <Player ref={player} component={Short} inputProps={timeline} durationInFrames={timeline.duration}
            compositionWidth={width} compositionHeight={height} fps={fps} controls
            style={{width: '100%', height: '100%'}} clickToPlay={!dragSource} />
          {dragSource && visible.includes(dragSource) && <div className="drag-crop"
            style={{top: point.layout === 'stacked' && dragSource === 'desktop' ? webcamHeight / height * 100 + '%' : 0,
              height: point.layout === 'stacked' ? (dragSource === 'webcam' ? webcamHeight : height - webcamHeight) / height * 100 + '%' : '100%'}}
            role="presentation" onPointerDown={startDrag} onPointerMove={moveDrag}
            onPointerUp={() => {drag.current = null;}} onPointerCancel={() => {drag.current = null;}}>
            <span>{sourceLabel[dragSource]} crop</span>
          </div>}
        </div>
        <div className="monitor-time mono">{formatTime(frame * frameMs)} <span>/ {formatTime(timeline.duration * frameMs)}</span></div>
        <div className="cut-strip" aria-label="Draft cut order">{timeline.cuts.map((cut, location) =>
          <button key={cut.cut.id} className={cut.cut.id === current.cut.id ? 'chosen' : ''} onClick={() => selectCut(cut)}
            title={formatTime(cut.cut.range.startMs) + ' – ' + formatTime(cut.cut.range.endMs)}>
            <span>{String(location + 1).padStart(2, '0')}</span> {formatTime(cut.cut.range.startMs)}
          </button>)}</div>
      </div>
      <aside className="inspector" aria-label="Cut and framing inspector">
        <div className="section-title"><h2>Cut {index + 1}</h2><span className="mono">{working.cuts.length} total</span></div>
        <div className="two-field">
          {numberField('Source in (s)', current.cut.range.startMs / 1000, shared.startMs / 1000,
            (current.cut.range.endMs - Math.ceil(frameMs)) / 1000, .001,
            start => replaceCut(trimCut(current.cut, {...current.cut.range, startMs: Math.round(start * 1000)})))}
          {numberField('Source out (s)', current.cut.range.endMs / 1000,
            (current.cut.range.startMs + Math.ceil(frameMs)) / 1000, shared.endMs / 1000, .001,
            end => replaceCut(trimCut(current.cut, {...current.cut.range, endMs: Math.round(end * 1000)})))}
        </div>
        <div className="button-row compact">
          <button disabled={index === 0} onClick={() => moveCut(-1)}>Move earlier</button>
          <button disabled={index === working.cuts.length - 1} onClick={() => moveCut(1)}>Move later</button>
          <button disabled={working.cuts.length >= 100} onClick={() => appendCut(true)}>Repeat</button>
          <button disabled={working.cuts.length <= 1} onClick={deleteCut}>Remove</button>
          <button disabled={working.cuts.length >= 100} onClick={() => appendCut(false)}>Add cut</button>
        </div>
        <div className="inspector-block">
          <div className="section-title"><h2>Framing points</h2><button disabled={current.cut.framing.length >= 100}
            onClick={addPoint}>Add at playhead</button></div>
          <div className="point-list">{current.cut.framing.map(item => <button key={item.id}
            className={item.id === point.id ? 'chosen' : ''} onClick={() => choosePoint(item)}>
            <span className="diamond" /><span className="mono">{formatTime(item.atMs)}</span><span>{layouts[item.layout]}</span>
          </button>)}</div>
          <div className="two-field">
            <label>Layout<select value={point.layout} onChange={event => {
              setDragSource(undefined);
              changePoint({...point, layout: event.target.value as Layout});
              jump(current, point.atMs);
            }}>
              {Object.entries(layouts).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label>Transition<select value={point.transition} disabled={point.atMs === 0}
              onChange={event => changePoint({...point, transition: event.target.value as Framing['transition']})}>
              <option value="hard">Hard cut</option><option value="smooth">Smooth crop</option>
            </select></label>
          </div>
          {point.atMs > 0 && <div className="two-field">
            {numberField('Point time (s)', point.atMs / 1000, .001,
              (current.cut.range.endMs - current.cut.range.startMs - 1) / 1000, .001, seconds => {
                const time = Math.round(seconds * 1000);
                if (current.cut.framing.some(item => item.id !== point.id && item.atMs === time)) return;
                changePoint({...point, atMs: time});
                jump(current, time);
              })}
            <button onClick={() => replaceCut({...current.cut, framing: current.cut.framing.filter(item => item.id !== point.id)})}>Remove point</button>
          </div>}
        </div>
        {visible.map(source => <div className="inspector-block" key={source}>
          <div className="section-title"><h2>{sourceLabel[source]} crop</h2>
            <button className={dragSource === source ? 'chosen' : ''} aria-pressed={dragSource === source} onClick={() => {
              jump(current, point.atMs); setDragSource(dragSource === source ? undefined : source);
            }}>{dragSource === source ? 'Finish drag' : 'Drag in preview'}</button></div>
          <div className="two-field">
            <label>Fit<select value={point[source].fit} onChange={event => changeCrop(source, {fit: event.target.value as Crop['fit']})}>
              <option value="cover">Fill frame</option><option value="contain">Wide view</option>
            </select></label>
            <label>Zoom <output>{point[source].zoom.toFixed(2)}×</output><input type="range" aria-label={sourceLabel[source] + ' zoom'} min={1} max={6} step={0.01}
              value={point[source].zoom} onChange={event => changeCrop(source, {zoom: event.target.valueAsNumber})} /></label>
          </div>
          <div className="two-field">
            <label>Center X<input type="range" min={0} max={1} step={0.005} value={point[source].x}
              onChange={event => changeCrop(source, {x: event.target.valueAsNumber})} /></label>
            <label>Center Y<input type="range" min={0} max={1} step={0.005} value={point[source].y}
              onChange={event => changeCrop(source, {y: event.target.valueAsNumber})} /></label>
          </div>
        </div>)}
      </aside>
    </div>
  </section>;
}
