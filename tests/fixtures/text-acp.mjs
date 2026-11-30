import {Readable, Writable} from 'node:stream';
import {agent, methods, ndJsonStream} from '@agentclientprotocol/sdk';

let currentModel = 'fixture-default';
let pending;
let authenticated = process.env.AUTOCLIP_FIXTURE_AUTH !== '1';
const sessionId = 'fixture-session';
const modelOptions = () => [{
  id: 'model', type: 'select', name: 'Model', category: 'model', currentValue: currentModel,
  options: [{value: 'fixture-default', name: 'Fixture default'}, {value: 'fixture-other', name: 'Fixture alternate'}],
}];

agent({name: 'Autoclip text fixture'})
  .onRequest(methods.agent.initialize, async () => ({
    protocolVersion: 1,
    agentInfo: {name: 'autoclip-text-fixture', version: '1'},
    agentCapabilities: {promptCapabilities: {image: false}},
    authMethods: [{id: 'fixture', name: 'Fixture authentication'}],
  }))
  .onRequest(methods.agent.authenticate, async () => {
    authenticated = true;
    return {};
  })
  .onRequest(methods.agent.session.new, async () => {
    if (!authenticated) throw new Error('Authentication required');
    return {sessionId, configOptions: modelOptions()};
  })
  .onRequest(methods.agent.session.setConfigOption, async ({params}) => {
    currentModel = params.value;
    return {configOptions: modelOptions()};
  })
  .onNotification(methods.agent.session.cancel, async () => pending?.({stopReason: 'cancelled'}))
  .onRequest(methods.agent.session.prompt, async ({params, client}) => {
    if (params.prompt.some(block => block.type !== 'text')) throw new Error('This endpoint is text-only');
    const text = params.prompt[0].text;
    if (text === 'wait for cancellation') return new Promise(resolve => {pending = resolve;});
    const evidence = JSON.parse(text.split('Recording evidence: ')[1]);
    const anchors = evidence.excerpts ?? [];
    const her = {helpful: 5, emotional: 1, relatable: 2, rationale: 'It gives the viewer a concrete editing step.'};
    const first = {
      hook: 'Open on the finished result',
      takeaway: 'Show the finished result first to establish the payoff',
      focus: 'both', her, support: [{from: anchors[0]?.id, to: anchors.at(-1)?.id}],
    };
    const second = {
      hook: 'Keep your source cuts synchronized',
      takeaway: 'Pick a single master track to preserve audio alignment',
      focus: 'desktop', her, support: [{from: anchors[0]?.id, to: anchors.at(-1)?.id}],
    };
    let body;
    if (evidence.candidate) body = {cuts: anchors.slice(0, 2).reverse().map((item, index) =>
      ({from: item.id, to: item.id, beats: [{anchor: item.id, layout: index === 0 ? 'stacked' : 'webcam', transition: 'hard'}]}))};
    else if (evidence.options) body = {ranked: evidence.options.map(item => item.ref)};
    else if (process.env.AUTOCLIP_FIXTURE_INVALID === '1') body = {candidates: [{...first,
      support: [{from: 'unknown', to: 'unknown'}]}]};
    else body = {candidates: evidence.prior.length ? [first, second] : [first]};
    const output = JSON.stringify(body);
    for (const chunk of [output.slice(0, 22), output.slice(22)]) {
      await client.notify(methods.client.session.update, {
        sessionId, update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: chunk}},
      });
    }
    return {stopReason: 'end_turn'};
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
