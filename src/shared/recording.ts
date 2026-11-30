export const recordingExtensions = ['.mp4', '.mov', '.mkv', '.webm', '.m4v'];

export function recordingExtension(name: string) {
  const dot = name.lastIndexOf('.');
  const extension = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return recordingExtensions.find(supported => supported === extension);
}
