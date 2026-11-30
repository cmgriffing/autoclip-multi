import {randomUUID} from 'node:crypto';
import {mkdir, open, readFile, readdir, rename, rm} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {z} from 'zod';
import type {Project, Selection, Transcript} from '../shared/project';
import {RequestError} from './process';

export const dataDir = resolve(process.env.AUTOCLIP_DATA_DIR || '.autoclip');
const pending = new Map<string, Promise<unknown>>();

export async function serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const next = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  pending.set(key, next);
  try {
    return await next;
  } finally {
    if (pending.get(key) === next) pending.delete(key);
  }
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(value, null, 2) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } finally {
    await rm(temp, {force: true});
  }
}

export function projectDir(id: string) {
  if (!z.uuid().safeParse(id).success) throw new RequestError('Project not found', 404);
  return join(dataDir, 'projects', id);
}

function manifest(id: string) {
  return join(projectDir(id), 'project.json');
}

export async function loadProject(id: string): Promise<Project> {
  try {
    const project = await readJson<Project>(manifest(id));
    if (project.version !== 1 || project.id !== id) throw new Error('Unsupported project document');
    return project;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError('Project not found', 404);
    throw error;
  }
}

export async function listProjects() {
  const root = join(dataDir, 'projects');
  await mkdir(root, {recursive: true, mode: 0o700});
  const entries = await readdir(root, {withFileTypes: true});
  const projects = await Promise.all(entries.filter(entry => entry.isDirectory() && z.uuid().safeParse(entry.name).success)
    .map(async ({name: id}) => {
      try {
        const {name, createdAt} = await loadProject(id);
        return {id, name, createdAt};
      } catch (error) {
        if (error instanceof RequestError && error.status === 404) return null;
        throw error;
      }
    }));
  return projects.filter(project => project !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const saveNewProject = (project: Project) => writeJson(manifest(project.id), project);

export function updateProject<T>(id: string, update: (project: Project) => T): Promise<{project: Project; value: T}> {
  return serialized(id, async () => {
    const project = await loadProject(id);
    const value = update(project);
    project.revision = (project.revision ?? 0) + 1;
    await writeJson(manifest(id), project);
    return {project, value};
  });
}

export async function readTranscript(project: Project): Promise<Transcript | null> {
  return project.transcript ? readJson(transcriptPath(project.id, project.transcript.revision)) : null;
}

export function transcriptPath(id: string, revision: string) {
  return join(projectDir(id), 'transcripts', revision + '.json');
}

const settingsPath = join(dataDir, 'preferences.json');
export async function getDefaultSelection(): Promise<Selection | undefined> {
  try {
    return (await readJson<{selection: Selection}>(settingsPath)).selection;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
export const saveDefaultSelection = (selection: Selection) =>
  serialized(settingsPath, () => writeJson(settingsPath, {selection}));
