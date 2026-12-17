"""Vietnamese speech checks. The recognizer never receives the expected words."""
from difflib import SequenceMatcher
from pathlib import Path
import hashlib
import json
import os
import re
import tempfile
import unicodedata

import numpy as np
import soundfile as sf
import soxr

RATE = 24000


def words(text):
    return re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold())


def differences(source, heard):
    ref, actual = words(source), words(heard)
    return [{"from": i, "expected": " ".join(ref[i:j]), "heard": " ".join(actual[u:v])}
            for tag, i, j, u, v in SequenceMatcher(None, ref, actual, autojunk=False).get_opcodes()
            if tag != "equal"]


def check(source, heard):
    # A spelled-out Vietnamese letter is accepted only in the pronounced 'ba D'.
    def spoken(text):
        return re.sub(r"\bba\s+d\b", "ba đê", text, flags=re.IGNORECASE)

    if not words(source):
        raise ValueError("Lời thoại trống")
    return {"heard": heard, "raw": differences(source, heard),
            "differences": differences(spoken(source), spoken(heard))}


def confirm_name(source, heard, other, name):
    """Only a single uncertain name, corroborated independently in context."""
    result = check(source, heard)
    diffs = result["differences"]
    if not other or len(diffs) != 1 or not name or not isinstance(name, str):
        return result
    name = name.casefold()
    ref = words(source)
    if ref.count(name) != 1 or diffs[0]["expected"] != name or len(words(diffs[0]["heard"])) != 1:
        return result
    i = ref.index(name)
    if i < 2 or i+1 >= len(ref):
        return result
    secondary = words(other)
    if secondary.count(name) != 1:
        return result
    j = secondary.index(name)
    if j >= 2 and secondary[j-2:j+2] == ref[i-2:i+2]:
        result["corroborated"] = name
        result["differences"] = []
    return result


def reconfirm(record):
    return confirm_name(record["source"], record["heard"], record.get("secondary"),
                        record.get("proper_name"))


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fingerprint(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def write_json(path, obj):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf8", delete=False) as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, allow_nan=False)
    os.replace(f.name, path)


def checked_audio(pcm, rate):
    if rate != RATE or pcm.ndim != 1 or len(pcm) < 0.1*RATE:
        raise ValueError("Yêu cầu âm thanh mono 24 kHz")
    if not np.isfinite(pcm).all() or np.max(np.abs(pcm)) < 0.005:
        raise ValueError("Âm thanh trống hoặc hỏng")
    return pcm


def pcm16(wave):
    checked_audio(wave, RATE)
    # Only attenuate peaks. Keep word durations and all pauses intact.
    return np.rint(wave * (32767 * min(1, 0.96/np.max(np.abs(wave))))).astype("int16")


class Recognizer:
    def __init__(self, root, threads=2):
        import sherpa_onnx

        def model(prefix):
            path, = Path(root).glob(prefix+"*.onnx")
            return str(path)

        self.rec = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=model("encoder"), decoder=model("decoder"), joiner=model("joiner"),
            tokens=str(Path(root)/"tokens.txt"), num_threads=threads, decoding_method="greedy_search")

    def read(self, audio):
        if audio.dtype == np.int16:
            audio = audio.astype("float32")/32768
        checked_audio(audio, RATE)
        stream = self.rec.create_stream()
        stream.accept_waveform(16000, soxr.resample(audio, RATE, 16000))
        self.rec.decode_stream(stream)
        return stream.result.text.lower().strip()


def load_verified(folder, key, source):
    meta = folder / (key+".json")
    wav = folder / (key+".wav")
    if not meta.exists() or not wav.exists():
        return None
    try:
        record = json.loads(meta.read_text(encoding="utf8"))
        if record["key"] != key or record["sha256"] != digest(wav):
            return None
        if record["source"] != source or reconfirm(record)["differences"] or record["differences"]:
            return None
        audio, rate = sf.read(wav, dtype="int16")
        return checked_audio(audio, rate), record
    except (OSError, KeyError, TypeError, ValueError, sf.LibsndfileError):
        return None


def save_verified(folder, key, audio, record):
    if reconfirm(record)["differences"]:
        raise ValueError("Câu chưa đạt, không lưu vào bộ nhớ đệm")
    target = folder / (key+".wav")
    with tempfile.NamedTemporaryFile(dir=folder, suffix=".wav", delete=False) as f:
        sf.write(f, audio, RATE, subtype="PCM_16", format="WAV")
    os.replace(f.name, target)
    write_json(folder / (key+".json"), dict(record, key=key, sha256=digest(target)))
