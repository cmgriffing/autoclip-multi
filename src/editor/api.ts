import type {Source} from '../shared/project';

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method,
    headers: method === 'GET' ? undefined : {'Content-Type': 'application/json', 'X-Autoclip': '1'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error?.message ?? 'The local editor could not complete this request.');
  }
  return response.json() as Promise<T>;
}

export const projectApi = (id: string) => '/projects/' + id;
export const formatTime = (ms: number) => {
  const seconds = Math.max(0, ms) / 1000;
  const minutes = Math.floor(seconds / 60);
  return String(minutes).padStart(2, '0') + ':' + (seconds % 60).toFixed(3).padStart(6, '0');
};
export const sourceLabel: Record<Source, string> = {webcam: 'Webcam', desktop: 'Desktop'};
