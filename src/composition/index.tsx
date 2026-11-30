import {Composition, registerRoot} from 'remotion';
import {fps, height, width} from '../shared/project';
import {Short} from './Short';

function Root() {
  return <Composition id="Short" component={Short} fps={fps} width={width} height={height} durationInFrames={1}
    defaultProps={{duration: 1, cuts: [], tracks: {
      webcam: {url: '', width: 1, height: 1}, desktop: {url: '', width: 1, height: 1}, audio: {url: ''},
    }}} calculateMetadata={({props}) => ({durationInFrames: props.duration})} />;
}

registerRoot(Root);
