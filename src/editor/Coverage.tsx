import type {Project, Range} from '../shared/project';
import {coverage} from '../shared/timeline';
import {formatTime} from './api';

export function Coverage({project}: {project: Project}) {
  const lanes = coverage(project);
  const {shared} = project.media;
  const total = shared.endMs - shared.startMs;
  const names = {suggested: 'Suggested', drafts: 'Draft cuts', exported: 'Exported', unclipped: 'Unclipped'};
  const style = (range: Range) => ({
    left: 100 * (range.startMs - shared.startMs) / total + '%',
    width: 100 * (range.endMs - range.startMs) / total + '%',
  });
  return <section className="coverage" aria-label="Source coverage">
    <div className="section-title"><h2>Source coverage</h2><span className="mono">{formatTime(shared.startMs)} – {formatTime(shared.endMs)}</span></div>
    {Object.entries(lanes).map(([id, ranges]) => <div className="coverage-row" key={id}>
      <span>{names[id as keyof typeof names]}</span>
      <div className={'coverage-track ' + id} role="img" aria-label={ranges.length ? ranges.map(range =>
        formatTime(range.startMs) + ' to ' + formatTime(range.endMs)).join(', ') : 'Empty'}>
        {ranges.map(range => <span key={range.startMs} style={style(range)}
          title={formatTime(range.startMs) + ' – ' + formatTime(range.endMs)} />)}
      </div>
    </div>)}
  </section>;
}
