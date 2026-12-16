import argparse
import json
from pathlib import Path
import subprocess
from vieneu import Vieneu

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--request", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    req = json.loads(Path(args.request).read_text(encoding="utf-8"))
    text = req["text"]
    voice = req.get("voice", "Hải Đăng")
    if not isinstance(text, str) or not text.strip() or len(text) > 20000:
        raise ValueError("Invalid text length")
    if not isinstance(voice, str) or not voice.strip() or len(voice) > 100:
        raise ValueError("Invalid voice")
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    tts = Vieneu(mode="v3turbo")
    audio = tts.infer(text, voice=voice)
    wav = out / "voice.wav"
    tts.save(audio, str(wav))
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-i", str(wav), "-codec:a", "libmp3lame", "-q:a", "2", str(out / "voice.mp3")], check=True)
    (out / "status.json").write_text(json.dumps({"status":"completed", "voice":voice}, ensure_ascii=False), encoding="utf-8")

if __name__ == "__main__":
    main()
