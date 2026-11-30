import {AbsoluteFill, Html5Audio, OffthreadVideo, Sequence, useCurrentFrame} from 'remotion';
import {frameMs, height, width, type Crop, type Layout} from '../shared/project';
import {framingAt, type CompositionProps, type ResolvedCut} from '../shared/timeline';

export const webcamHeight = 840;

function VideoLayer({track, crop, trim, rate, top, paneHeight}: {
  track: {url: string; width: number; height: number};
  crop: Crop; trim: number; rate: number; top: number; paneHeight: number;
}) {
  const fit = crop.fit === 'cover' ? Math.max : Math.min;
  const scale = fit(width / track.width, paneHeight / track.height) * crop.zoom;
  const videoWidth = track.width * scale;
  const videoHeight = track.height * scale;
  const position = (pane: number, video: number, center: number) =>
    video <= pane ? (pane - video) / 2 : Math.min(0, Math.max(pane - video, pane / 2 - center * video));
  return (
    <div style={{position: 'absolute', top, width, height: paneHeight, overflow: 'hidden', background: '#111116'}}>
      <OffthreadVideo src={track.url} trimBefore={trim} playbackRate={rate} muted pauseWhenBuffering
        acceptableTimeShiftInSeconds={0.06}
        style={{position: 'absolute', width: videoWidth, height: videoHeight, maxWidth: 'none',
          left: position(width, videoWidth, crop.x), top: position(paneHeight, videoHeight, crop.y)}} />
    </div>
  );
}

function Captions({cut, layout}: {cut: ResolvedCut; layout: Layout}) {
  const frame = useCurrentFrame();
  const active = cut.captions.findLastIndex(word => word.startFrame <= frame);
  if (active < 0 || frame >= cut.captions[active].endFrame + 3) return null;
  const group = active - (active % 4);
  const words = cut.captions.slice(group, group + 4);
  return (
    <div style={{position: 'absolute', left: 64, right: 64, bottom: layout === 'stacked' ? 210 : 255, textAlign: 'center',
      fontFamily: 'Arial, sans-serif', fontSize: 76, fontWeight: 800, lineHeight: 1.13, color: '#fff'}}>
      <span style={{background: 'rgba(16, 16, 23, 0.9)', padding: '10px 20px', borderRadius: 14, boxDecorationBreak: 'clone',
        WebkitBoxDecorationBreak: 'clone'}}>
        {words.map((word, index) => <span key={group + index} style={{color: group + index === active ? '#ffcb60' : '#fff'}}>
          {index > 0 ? ' ' : ''}{word.text}
        </span>)}
      </span>
    </div>
  );
}

function Scene({cut, tracks}: {cut: ResolvedCut; tracks: CompositionProps['tracks']}) {
  const frame = useCurrentFrame();
  const point = framingAt(cut.cut, frame * frameMs * cut.rate);
  const stack = point.layout === 'stacked';
  return (
    <AbsoluteFill style={{backgroundColor: '#111116'}}>
      {point.layout !== 'desktop' && <VideoLayer track={tracks.webcam} crop={point.webcam} trim={cut.trim.webcam}
        rate={cut.rate} top={0} paneHeight={stack ? webcamHeight : height} />}
      {point.layout !== 'webcam' && <VideoLayer track={tracks.desktop} crop={point.desktop} trim={cut.trim.desktop}
        rate={cut.rate} top={stack ? webcamHeight : 0} paneHeight={stack ? height - webcamHeight : height} />}
      <Html5Audio src={tracks.audio.url} trimBefore={cut.trim.audio} playbackRate={cut.rate}
        pauseWhenBuffering acceptableTimeShiftInSeconds={0.06} />
      <Captions cut={cut} layout={point.layout} />
    </AbsoluteFill>
  );
}

export function Short({cuts, tracks}: CompositionProps) {
  return <AbsoluteFill style={{backgroundColor: '#111116'}}>{cuts.map(cut =>
    <Sequence from={cut.from} durationInFrames={cut.duration} key={cut.cut.id}>
      <Scene cut={cut} tracks={tracks} />
    </Sequence>,
  )}</AbsoluteFill>;
}
