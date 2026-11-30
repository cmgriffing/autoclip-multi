import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {Readable, Writable} from 'node:stream';
import {client, methods, ndJsonStream, type ClientContext, type ContentBlock, type InitializeResponse,
  type SessionConfigOption} from '@agentclientprotocol/sdk';
import {z} from 'zod';
import type {HarnessStatus, Selection} from '../shared/project';
import {RequestError} from './process';
import {dataDir, getDefaultSelection, readJson} from './store';

const launchSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/), label: z.string().trim().min(1).max(80),
  command: z.string().min(1), args: z.array(z.string()).max(50).default([]),
  env: z.record(z.string(), z.string()).default({}),
});
export type Launch = z.infer<typeof launchSchema>;

export async function harnesses(): Promise<Launch[]> {
  const builtin: Launch = {id: 'codex', label: 'Codex', command: process.execPath,
    args: [resolve('node_modules/@agentclientprotocol/codex-acp/dist/index.js')],
    env: {INITIAL_AGENT_MODE: 'read-only', CODEX_CONFIG: JSON.stringify({
      approval_policy: 'never', sandbox_mode: 'read-only', web_search: 'disabled',
      mcp_servers: {}, features: {shell_tool: false},
    })}};
  try {
    const configured = z.array(launchSchema).max(20).parse(await readJson(join(dataDir, 'harnesses.json')));
    if (new Set([builtin.id, ...configured.map(entry => entry.id)]).size !== configured.length + 1) {
      throw new RequestError('Harness IDs must be unique and cannot replace Codex', 422);
    }
    return [builtin, ...configured];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [builtin];
    if (error instanceof RequestError) throw error;
    throw new RequestError('Check the local harnesses.json launch configuration.', 422);
  }
}

export async function findHarness(id: string) {
  const entry = (await harnesses()).find(launch => launch.id === id);
  if (!entry) throw new RequestError('This harness is unavailable. Select a configured harness and retry.', 422);
  return entry;
}

export async function resolveSelection(override?: Selection) {
  const selection = override ?? await getDefaultSelection();
  if (!selection) throw new RequestError('Connect a default harness in Settings before starting an editorial job.', 422);
  return selection;
}

const modelState = (options: SessionConfigOption[] | undefined) => {
  const option = options?.find(entry => entry.type === 'select' && (entry.category === 'model' || entry.id === 'model'));
  if (!option || option.type !== 'select') return undefined;
  return {option: option.id, current: option.currentValue, models: option.options.flatMap(value =>
    'options' in value ? value.options : [value]).map(value => ({id: value.value, label: value.name}))};
};

const legacySchema = z.object({models: z.object({
  currentModelId: z.string(),
  availableModels: z.array(z.object({modelId: z.string(), name: z.string()})),
})});

async function withConnection<T>(launch: Launch, timeout: AbortSignal,
  operation: (agent: ClientContext, init: InitializeResponse, cwd: string) => Promise<T>): Promise<T> {
  timeout.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'autoclip-acp-'));
  const processGroup = process.platform !== 'win32';
  const child = spawn(launch.command, launch.args, {cwd, env: {...process.env, ...launch.env},
    detached: processGroup, stdio: ['pipe', 'pipe', 'pipe']});
  const exited = new Promise<void>(done => child.once('close', () => done()));
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stderr.resume();
  const connection = client({name: 'Autoclip'})
    .onRequest(methods.client.session.requestPermission, async () => ({outcome: {outcome: 'cancelled'}}))
    .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
  const abort = () => connection.close(timeout.reason);
  timeout.addEventListener('abort', abort, {once: true});
  if (timeout.aborted) abort();
  try {
    const init = await connection.agent.request(methods.agent.initialize, {
      protocolVersion: 1, clientCapabilities: {},
      clientInfo: {name: 'autoclip-multi', title: 'Autoclip', version: '0.1.0'},
    }, {cancellationSignal: timeout, stopWaitingOnCancel: true});
    if (init.protocolVersion !== 1) throw new RequestError('The harness did not negotiate ACP v1', 422);
    return await operation(connection.agent, init, cwd);
  } finally {
    timeout.removeEventListener('abort', abort);
    connection.close();
    if (child.pid) {
      try {
        process.kill(processGroup ? -child.pid : child.pid, 'SIGTERM');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    await Promise.race([exited, new Promise<void>(done => setTimeout(done, 600).unref())]);
    await rm(cwd, {recursive: true, force: true});
  }
}

async function openSession(agent: ClientContext, cwd: string, signal: AbortSignal) {
  const session = await agent.buildSession(cwd).start({cancellationSignal: signal, stopWaitingOnCancel: true});
  const raw = session.newSessionResponse;
  const config = modelState(raw.configOptions ?? undefined);
  const legacy = legacySchema.safeParse(raw);
  const state = config ?? (legacy.success ? {option: null, current: legacy.data.models.currentModelId,
    models: legacy.data.models.availableModels.map(model => ({id: model.modelId, label: model.name}))} : undefined);
  return {session, state};
}

export async function checkHarness(launch: Launch, authenticate?: string): Promise<HarnessStatus> {
  const signal = AbortSignal.timeout(authenticate ? 180_000 : 20_000);
  try {
    return await withConnection(launch, signal, async (agent, init, cwd) => {
      const status: HarnessStatus = {agent: init.agentInfo?.title ?? init.agentInfo?.name ?? launch.label,
        images: init.agentCapabilities?.promptCapabilities?.image === true,
        auth: (init.authMethods ?? []).map(method => ({id: method.id, name: method.name, description: method.description ?? undefined})),
        models: []};
      if (authenticate) {
        if (!status.auth.some(method => method.id === authenticate)) {
          throw new RequestError('This authentication method is no longer available', 422);
        }
        await agent.request(methods.agent.authenticate, {methodId: authenticate}, {cancellationSignal: signal, stopWaitingOnCancel: true});
      }
      try {
        const {session, state} = await openSession(agent, cwd, signal);
        session.dispose();
        return {...status, models: state?.models ?? [], current: state?.current};
      } catch {
        return {...status, sessionError: 'The adapter responded but could not open a session. Complete authentication or check its local setup, then connect again.'};
      }
    });
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(authenticate ? 'Authentication did not complete. Check the harness and try again.' :
      'Could not connect to ' + launch.label + '. Check its launch configuration and try again.', 422);
  }
}

export async function withEditorialSession<T>(selection: Selection, cancelled: AbortSignal,
  operation: (session: {images: boolean; selection: Selection; prompt: (content: ContentBlock[]) => Promise<string>}) => Promise<T>) {
  const launch = await findHarness(selection.harness);
  const timeout = AbortSignal.timeout(8 * 60_000);
  const signal = AbortSignal.any([cancelled, timeout]);
  try {
    return await withConnection(launch, timeout, async (agent, init, cwd) => {
      const {session, state} = await openSession(agent, cwd, signal).catch(error => {
        signal.throwIfAborted();
        throw new RequestError('Could not open a session with ' + launch.label + '. Reconnect in Settings before retrying.', 422);
      });
      let model = state?.current;
      try {
        if (selection.model && !state?.models.some(option => option.id === selection.model)) {
          throw new RequestError('Model ' + selection.model + ' is unavailable. Reconnect and select a current model in Settings.', 422);
        }
        if (selection.model && state && state.current !== selection.model) {
          if (state.option) {
            const result = await agent.request(methods.agent.session.setConfigOption, {
              sessionId: session.sessionId, configId: state.option, value: selection.model,
            }, {cancellationSignal: signal, stopWaitingOnCancel: true});
            model = modelState(result.configOptions)?.current;
          } else {
            await agent.request('session/set_model', {sessionId: session.sessionId, modelId: selection.model}, {cancellationSignal: signal, stopWaitingOnCancel: true});
            model = selection.model;
          }
          if (model !== selection.model) throw new RequestError('The adapter did not select the requested model. Refresh Settings.', 422);
        }
        const images = init.agentCapabilities?.promptCapabilities?.image === true;
        return await operation({images, selection: {harness: selection.harness, model}, prompt: async content => {
          signal.throwIfAborted();
          const cancel = () => { void agent.notify(methods.agent.session.cancel, {sessionId: session.sessionId}).catch(() => {}); };
          // Send ACP cancellation first, then let it acknowledge before tearing down the process.
          const turnTimeout = AbortSignal.timeout(100_000);
          const waitForCancel = new AbortController();
          let cancelTimer: ReturnType<typeof setTimeout> | undefined;
          const stopOnAbort = () => {
            cancel();
            cancelTimer = setTimeout(() => waitForCancel.abort(), 1250);
          };
          cancelled.addEventListener('abort', stopOnAbort, {once: true});
          const turn = session.prompt(content, {
            cancellationSignal: AbortSignal.any([turnTimeout, waitForCancel.signal]),
            stopWaitingOnCancel: true,
          });
          const text = session.readText();
          try {
            const [response, output] = await Promise.all([turn, text]);
            signal.throwIfAborted();
            if (response.stopReason !== 'end_turn' || !output.trim() || output.length > 100_000) {
              throw new RequestError('The harness did not return a complete editorial response. Try again.', 422);
            }
            return output;
          } finally {
            cancelled.removeEventListener('abort', stopOnAbort);
            clearTimeout(cancelTimer);
          }
        }});
      } finally {
        session.dispose();
      }
    });
  } catch (error) {
    if (cancelled.aborted) throw cancelled.reason;
    if (signal.aborted) throw new RequestError('The harness timed out. Try again.', 422);
    if (error instanceof RequestError) throw error;
    throw new RequestError('The harness disconnected or rejected the editorial request. Reconnect or retry.', 422);
  }
}
