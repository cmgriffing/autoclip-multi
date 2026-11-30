import hashlib
import json
import sys
import wave
from importlib.metadata import version
from pathlib import Path

MODEL = "mlx-community/whisper-large-v3-turbo@a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb"
RATE = 16000
WINDOW = 120 * RATE
OVERLAP = 2 * RATE


def engine(model):
    from huggingface_hub import snapshot_download

    path = Path(model).expanduser()
    if path.is_dir():
        path = path.resolve()
        fingerprint = hashlib.sha256()
        for asset in sorted(path.glob("*")):
            if asset.is_file() and asset.suffix in {".json", ".npz", ".safetensors"}:
                info = asset.stat()
                fingerprint.update(f"{asset.name}:{info.st_size}:{info.st_mtime_ns}".encode())
        model_version = fingerprint.hexdigest()
    else:
        repo, _, revision = model.partition("@")
        kwargs = {"repo_id": repo, "revision": revision or None}
        try:
            path = Path(snapshot_download(**kwargs, local_files_only=True))
        except FileNotFoundError:
            path = Path(snapshot_download(**kwargs, allow_patterns=["*.json", "*.npz", "*.safetensors"]))
        model_version = path.name
        model = repo
    return {"model": str(path), "engine": f"mlx-whisper {version('mlx-whisper')} / mlx {version('mlx')} / {model}@{model_version} / windows-v2"}


def speech_regions(samples, np):
    # Split long quiet stretches so decoding does not invent words in silence.
    tick = RATE // 4
    padded = np.pad(samples, (0, (-len(samples)) % tick))
    level = np.sqrt(np.mean(padded.reshape(-1, tick) ** 2, axis=1))
    activity = np.flatnonzero(level >= 0.0015)
    if not len(activity):
        return
    edges = np.flatnonzero(np.diff(activity) > 8) + 1
    padding = RATE * 3 // 4
    for group in np.split(activity, edges):
        yield max(0, group[0] * tick - padding), min(len(samples), (group[-1] + 1) * tick + padding)


def transcribe(audio_path, model):
    import mlx_whisper
    import numpy as np

    with wave.open(audio_path, "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Expected 16 kHz mono PCM")
        total = audio.getnframes()
        for begin in range(0, total, WINDOW):
            end = min(total, begin + WINDOW)
            left = max(0, begin - OVERLAP)
            right = min(total, end + OVERLAP)
            audio.setpos(left)
            samples = np.frombuffer(audio.readframes(right - left), dtype="<i2").astype(np.float32) / 32768
            for region_start, region_end in speech_regions(samples, np):
                prediction = mlx_whisper.transcribe(samples[region_start:region_end], path_or_hf_repo=model,
                                                     word_timestamps=True, verbose=None,
                                                     condition_on_previous_text=False)
                offset = (left + region_start) / RATE
                limit = (left + region_end) / RATE
                for segment in prediction["segments"]:
                    words = []
                    for word in segment.get("words", []):
                        start, stop = max(offset, word["start"] + offset), min(limit, word["end"] + offset)
                        if begin <= (start + stop) * RATE / 2 < end and stop > start:
                            words.append({"start": start, "end": stop, "text": word["word"]})
                    if words:
                        yield {"start": words[0]["start"], "end": max(word["end"] for word in words),
                               "text": "".join(word["text"] for word in words).strip(), "words": words}
                    elif not segment.get("words"):
                        start, stop = max(offset, segment["start"] + offset), min(limit, segment["end"] + offset)
                        if begin <= (start + stop) * RATE / 2 < end and stop > start and segment["text"].strip():
                            yield {"start": start, "end": stop, "text": segment["text"].strip(), "words": []}


if __name__ == "__main__":
    try:
        if sys.argv[1] == "engine":
            print(json.dumps(engine(sys.argv[2] if len(sys.argv) > 2 else MODEL)))
        else:
            _, _, audio, model, output = sys.argv
            with open(output, "w", encoding="utf-8") as target:
                for item in transcribe(audio, model):
                    target.write(json.dumps(item, ensure_ascii=False) + "\n")
    except ModuleNotFoundError:
        sys.exit("Install the packages in requirements.txt in the app's Python environment")
