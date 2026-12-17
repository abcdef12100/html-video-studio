"""Tạo giọng Minh Quân 24 kHz và kiểm lời theo từng đoạn."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from importlib.metadata import version

import imageio_ffmpeg
import numpy as np
import soundfile as sf
import soxr

from verify import (RATE, Recognizer, check, confirm_name, checked_audio, digest, fingerprint, load_verified,
                    pcm16, save_verified, words, write_json)


def parts(source, limit=1350):
    """Split only at punctuation or a word boundary, retaining all text."""
    text = source.strip()
    while len(text) > limit:
        pos = max((m.end() for m in re.finditer(r"[.!?;]\s+", text[:limit])), default=0)
        if pos < limit//3:
            pos = text.rfind(" ", 0, limit)
        if pos <= 0:
            raise ValueError("Chuỗi quá dài và không có điểm ngắt")
        yield text[:pos].strip()
        text = text[pos:].strip()
    if text:
        yield text


def prepare(req):
    scenes = req.get("scenes")
    if scenes is None:
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("Thiếu lời đọc")
        scenes = [{"text": t} for t in parts(text)]
    if not isinstance(scenes, list) or not scenes:
        raise ValueError("Thiếu cảnh")
    rows = []
    for i, scene in enumerate(scenes):
        text = scene["text"]
        pause = float(scene.get("pause", 0.16 if i < len(scenes)-1 else 0))
        if not isinstance(text, str) or not words(text) or not 0 <= pause <= 10:
            raise ValueError(f"Lời hoặc thời gian nghỉ không hợp lệ tại cảnh {i+1}")
        rows.append(dict(text=text, pause=pause, id=scene.get("id", i+1)))
    if sum(len(s["text"]) for s in rows) > 20000:
        raise ValueError("Tối đa 20.000 ký tự mỗi lần")
    return rows


def plans(text, hint):
    spoken = hint.get("text", text)
    if words(text) != words(spoken):
        raise ValueError("Chỉ được điều chỉnh ngắt câu, không được thay chữ")
    variants = [(spoken, hint.get("seed", 2226), 6, 1.0),
                (text, 2126, 6, 1.0), (text, 117, 6, 0.96),
                (text, 359, 8, 0.94), (text, 456, 8, 1.)]
    return list(dict.fromkeys(variants))


def penalty(result):
    return sum(max(len(d["expected"].split()), len(d["heard"].split()))
               for d in result["differences"])


def identify(folder, extensions):
    return {f.name: digest(f) for f in sorted(folder.iterdir()) if f.suffix in extensions}


class Voice:
    def __init__(self, model, asr, cache, voice="Minh Quân", threads=2):
        self.cache = cache
        cache.mkdir(parents=True, exist_ok=True)
        self.voice, self.threads = voice, threads
        self.model, self.asr = model, asr
        self.tts = self.rec = self.whisper = None
        self.whisper_folder = Path("whisper-small")
        self.secondary_id = None
        self.signature = fingerprint([
            "v1", voice, threads, identify(model, {".onnx", ".json", ".npz", ".data"}),
            identify(asr, {".onnx", ".txt"}),
            {n: version(n) for n in ("vieneu", "sherpa-onnx", "onnxruntime", "soxr", "sea-g2p")},
            digest(__file__), digest(Path(__file__).with_name("verify.py"))])
        self.load = self.infer = self.verify = 0.0

    def init(self):
        if self.tts is not None:
            return
        start = time.perf_counter()
        from vieneu import Vieneu
        self.tts = Vieneu(mode="v3nano", threads=self.threads, onnx_dir=str(self.model))
        self.rec = Recognizer(self.asr, self.threads)
        self.load += time.perf_counter()-start

    def independent(self, samples):
        if self.whisper is None:
            from faster_whisper import WhisperModel
            self.whisper = WhisperModel(str(self.whisper_folder), device="cpu",
                                        compute_type="int8", cpu_threads=self.threads,
                                        local_files_only=True)
        pcm = soxr.resample(samples.astype("float32")/32768, RATE, 16000)
        chunks, _ = self.whisper.transcribe(pcm, language="vi", beam_size=3,
                                           temperature=0, condition_on_previous_text=False)
        return " ".join(chunk.text.strip() for chunk in chunks)

    def segment(self, source, hint, attempts):
        options = plans(source, hint)[:attempts]
        name = hint.get("proper_name")
        if name and self.secondary_id is None and (self.whisper_folder/"model.bin").exists():
            self.secondary_id = identify(self.whisper_folder, {".bin", ".txt", ".json"})
        key = fingerprint([self.signature, source, options, name, self.secondary_id if name else None])
        hit = load_verified(self.cache, key, source)
        if hit:
            samples, result = hit
            return samples, dict(result, cached=True)
        self.init()
        best, history = None, []
        for text, seed, steps, speed in options:
            start = time.perf_counter()
            waveform = self.tts.infer(text, voice=self.voice, seed=seed, steps=steps,
                                      speed=speed, sway=-1., cfg=3.)
            samples = pcm16(waveform)
            mid = time.perf_counter()
            result = check(source, self.rec.read(samples))
            diff = result["differences"]
            if name and self.secondary_id and len(diff)==1 and diff[0]["expected"]==name.casefold():
                other = self.independent(samples)
                result = confirm_name(source, result["heard"], other, name)
                result.update(secondary=other, proper_name=name)
            self.infer += mid-start
            self.verify += time.perf_counter()-mid
            result.update(seed=seed, steps=steps, speed=speed, spoken=text, source=source)
            history.append({k: result[k] for k in ("seed", "steps", "speed", "heard", "differences")})
            if best is None or penalty(result) < penalty(best[1]):
                best = (samples, result)
            if not result["differences"]:
                break
        samples, record = best
        record.update(trials=history, cached=False)
        if not record["differences"]:
            save_verified(self.cache, key, samples, record)
        return samples, record

    def render(self, scenes, hints, attempts):
        blocks, reports, cursor = [], [], 0
        for s in scenes:
            text = s["text"]
            hint = hints.get(fingerprint(text), {})
            samples, record = self.segment(text, hint, attempts)
            if record["differences"] and len(text)>180:
                # A long request only falls back to individual sentences if needed.
                subparts = list(parts(text, 155))
                if len(subparts)>1:
                    sub = [{"id":s["id"], "text":part, "pause":s["pause"] if k==len(subparts)-1 else .15}
                           for k, part in enumerate(subparts)]
                    audio, subreports = self.render(sub, hints, attempts)
                    blocks.append(audio)
                    for item in subreports:
                        item["start_sample"] += cursor
                        reports.append(item)
                    cursor += len(audio)
                    continue
            silence = np.zeros(round(s["pause"]*RATE), dtype=np.int16)
            blocks.extend([samples, silence])
            record.update(id=s["id"], start_sample=cursor, frames=len(samples), pause=len(silence))
            reports.append(record)
            cursor += len(samples)+len(silence)
            print(s["id"], "cache" if record["cached"] else len(record["trials"]),
                  record["differences"] or "OK", flush=True)
        return np.concatenate(blocks), reports


def final_check(engine, records, mp3, decoded):
    text = " ".join(r["source"] for r in records)
    key = fingerprint([engine.signature, text, digest(mp3)])
    cached = engine.cache / ("mp3-"+key+".json")
    heard = None
    if cached.exists():
        try:
            data = json.loads(cached.read_text(encoding="utf8"))
            if data["key"] == key and isinstance(data["heard"],str):
                heard = data["heard"]
        except (OSError, KeyError, TypeError, ValueError):
            pass
    hit = heard is not None
    if not hit:
        start = time.perf_counter()
        if not engine.rec:
            engine.rec = Recognizer(engine.asr, engine.threads)
        # Bound memory for long scripts by splitting only at known segment boundaries.
        groups, offset = [], 0
        for r in records:
            pos = r["start_sample"]
            if pos > offset and pos+r["frames"]-offset > 70*RATE:
                groups.append(decoded[offset:pos])
                offset = pos
        groups.append(decoded[offset:])
        heard = " ".join(engine.rec.read(group) for group in groups)
        engine.verify += time.perf_counter()-start
    result = check(text, heard)
    if result["differences"]:
        for r in records:
            if r.get("corroborated"):
                result = confirm_name(text, heard, r["secondary"], r["proper_name"])
                if not result["differences"]:
                    break
    if not hit and not result["differences"]:
        write_json(cached, {"key":key, "heard":heard})
    return dict(result, cached=hit)


def run():
    started = time.perf_counter()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--request", "--script", default="script.json")
    p.add_argument("--output", "--out", default="ready/video")
    p.add_argument("--steps", type=int, default=6, choices=[6],
                   help="Số bước ban đầu, tự tăng ở các lượt thử bổ sung")
    p.add_argument("--threads", type=int, default=2, choices=range(1, 9))
    p.add_argument("--attempts", type=int, default=3, choices=range(1, 6))
    p.add_argument("--cache", type=Path, default=Path("verified-cache"))
    p.add_argument("--onnx-dir", type=Path, default=Path("nano-int8"))
    p.add_argument("--asr", type=Path, default=Path("asr30"))
    p.add_argument("--hints", type=Path, default=Path("pauses.json"))
    p.add_argument("--voice")
    opts = p.parse_args()
    for env in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[env] = str(opts.threads)
    req = json.loads(Path(opts.request).read_text(encoding="utf8"))
    scenes = prepare(req)
    voice = opts.voice or req.get("voice", "Minh Quân")
    if not isinstance(voice, str) or not voice.strip():
        raise ValueError("Cần chọn giọng đọc")
    hints = json.loads(opts.hints.read_text(encoding="utf8")) if opts.hints.exists() else {}
    root = Path(opts.output)
    root.mkdir(exist_ok=True, parents=True)
    target = Path(tempfile.mkdtemp(dir=root, prefix="take-"))
    write_json(root/"status.json", {"status":"rendering", "folder":target.name})
    engine = Voice(opts.onnx_dir, opts.asr, opts.cache, voice, opts.threads)
    audio, records = engine.render(scenes, hints, opts.attempts)
    if words(" ".join(s["text"] for s in scenes)) != words(" ".join(r["source"] for r in records)):
        raise ValueError("Sai thứ tự hoặc thiếu nội dung")
    ok = not any(r["differences"] for r in records)
    name = "review"
    wav, mp3 = (target/(name+ext) for ext in (".wav",".mp3"))
    sf.write(wav, audio, RATE)
    decoded, rate = sf.read(wav, dtype="int16")
    if not np.array_equal(checked_audio(decoded,rate),audio):
        raise ValueError("Bản WAV không khớp âm thanh đã kiểm tra")
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-loglevel","error","-i",str(wav),
                    "-codec:a","libmp3lame","-q:a","2",str(mp3)],check=True)
    decoded, rate = sf.read(mp3,dtype="float32")
    checked_audio(decoded,rate)
    if abs(len(decoded)-len(audio)) > RATE*0.04:
        raise ValueError("MP3 lệch thời lượng")
    final = final_check(engine, records, mp3, decoded)
    ok = ok and not final["differences"]
    if ok:
        wav = wav.rename(target/"voice.wav")
        mp3 = mp3.rename(target/"voice.mp3")
    metrics = dict(status="completed" if ok else "needs_review", voice=voice, folder=target.name,
                   wav=wav.name, mp3=mp3.name, sample_rate=RATE, seconds=len(audio)/RATE,
                   model_load=engine.load, synth=engine.infer, recognition=engine.verify,
                   cache_hits=sum(x["cached"] for x in records), segments=len(records),
                   signature=engine.signature, wav_sha256=digest(wav), mp3_sha256=digest(mp3),
                   elapsed=time.perf_counter()-started)
    write_json(target/"report.json", dict(**metrics, records=records, mp3_check=final))
    write_json(root/"status.json", metrics)
    print(json.dumps(metrics,ensure_ascii=False))
    return 0 if ok else 2


if __name__ == "__main__":
    raise SystemExit(run())
