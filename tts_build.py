#!/usr/bin/env python3
"""Generate Vietnamese voiceover via edge-tts, extract word timings, and build timeline.json + voice_master.wav."""

import argparse
import asyncio
import json
import os
import re
import subprocess
import tempfile
import wave

import edge_tts

SAMPLE_RATE = 48000
CHANNELS = 2
BYTES_PER_SAMPLE = 2
FRAME_BYTES = CHANNELS * BYTES_PER_SAMPLE


def fallback_word_timings(text: str, audio_dur: float) -> list[dict]:
    tokens = [tok for tok in re.split(r"\s+", text.strip()) if tok]
    if not tokens:
        return []
    weights = [max(1, len(re.sub(r"[^\w\u00C0-\u1EF9]", "", tok)) or 1) for tok in tokens]
    total_w = sum(weights)
    words = []
    cur = 0.0
    for tok, w in zip(tokens, weights):
        dur = audio_dur * (w / total_w)
        words.append({
            "text": tok,
            "start": round(cur, 4),
            "end": round(cur + dur, 4),
        })
        cur += dur
    if words:
        words[-1]["end"] = round(audio_dur, 4)
    return words


async def synth_scene_once(text: str, voice: str, rate: str, mp3_path: str) -> list[dict]:
    comm = edge_tts.Communicate(text, voice=voice, rate=rate, boundary="WordBoundary")
    word_events = []
    audio_chunks = bytearray()

    async for chunk in comm.stream():
        ctype = chunk.get("type")
        if ctype == "audio":
            audio_chunks.extend(chunk["data"])
        elif ctype == "WordBoundary":
            offset_sec = float(chunk.get("offset", 0)) / 1e7
            dur_sec = float(chunk.get("duration", 0)) / 1e7
            wtext = str(chunk.get("text", "")).strip()
            if wtext:
                word_events.append({
                    "text": wtext,
                    "start": round(offset_sec, 4),
                    "end": round(offset_sec + max(0.05, dur_sec), 4),
                })

    if not audio_chunks:
        raise RuntimeError(f"edge-tts returned empty audio for text: {text!r}")

    with open(mp3_path, "wb") as f:
        f.write(audio_chunks)

    return word_events


async def synth_scene(text: str, voice: str, rate: str, mp3_path: str) -> list[dict]:
    last_err = None
    for attempt in range(1, 5):
        try:
            return await asyncio.wait_for(
                synth_scene_once(text, voice, rate, mp3_path),
                timeout=25.0,
            )
        except Exception as err:
            last_err = err
            wait_s = attempt * 2.0
            print(f"  WARN edge-tts attempt {attempt}/4 failed ({type(err).__name__}: {err}), retrying in {wait_s}s...")
            await asyncio.sleep(wait_s)
    raise RuntimeError(f"edge-tts failed after 4 attempts: {last_err}")


def decode_mp3_to_pcm(mp3_path: str) -> bytes:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            mp3_path,
            "-f",
            "s16le",
            "-ar",
            str(SAMPLE_RATE),
            "-ac",
            str(CHANNELS),
            "-",
        ],
        capture_output=True,
        check=True,
    )
    return proc.stdout


async def build_all(args: argparse.Namespace) -> None:
    script_path = os.path.join(args.template, "script.json")
    with open(script_path, "r", encoding="utf-8") as f:
        script = json.load(f)

    fps = int(script.get("fps", 30))
    scenes_cfg = script["scenes"]

    timeline_scenes = []
    sfx_cues = []
    master_pcm = bytearray()
    cursor = 0.0

    with tempfile.TemporaryDirectory(prefix="tts-build-") as tmp_dir:
        for idx, sc in enumerate(scenes_cfg):
            sc_id = sc["id"]
            text = sc["text"]
            pause = float(sc.get("pause", 0.18))
            mp3_path = os.path.join(tmp_dir, f"scene_{idx:02d}_{sc_id}.mp3")

            raw_words = await synth_scene(text, args.voice, args.rate, mp3_path)
            await asyncio.sleep(0.6)
            pcm = decode_mp3_to_pcm(mp3_path)
            num_samples = len(pcm) // FRAME_BYTES
            pcm = pcm[: num_samples * FRAME_BYTES]
            audio_dur = num_samples / float(SAMPLE_RATE)

            if len(raw_words) >= 2:
                words = []
                for w in raw_words:
                    ws = max(0.0, min(audio_dur, w["start"]))
                    we = max(ws + 0.04, min(audio_dur, w["end"]))
                    words.append({
                        "text": w["text"],
                        "start": round(cursor + ws, 4),
                        "end": round(cursor + we, 4),
                    })
            else:
                local_fb = fallback_word_timings(text, audio_dur)
                words = [
                    {
                        "text": w["text"],
                        "start": round(cursor + w["start"], 4),
                        "end": round(cursor + w["end"], 4),
                    }
                    for w in local_fb
                ]

            pause_samples = max(0, int(round(pause * SAMPLE_RATE)))
            pause_dur = pause_samples / float(SAMPLE_RATE)
            scene_dur = audio_dur + pause_dur
            scene_start = cursor
            scene_end = cursor + scene_dur

            scene_cues = []
            for cue in sc.get("sfx", []):
                if "atRatio" in cue:
                    local_t = float(cue["atRatio"]) * scene_dur
                else:
                    local_t = float(cue.get("at", 0.0))
                abs_t = round(scene_start + min(scene_dur, max(0.0, local_t)), 4)
                cobj = {"time": abs_t, "type": cue["type"]}
                scene_cues.append(cobj)
                sfx_cues.append(cobj)

            master_pcm.extend(pcm)
            master_pcm.extend(b"\x00" * (pause_samples * FRAME_BYTES))

            timeline_scenes.append({
                "id": sc_id,
                "start": round(scene_start, 4),
                "end": round(scene_end, 4),
                "audioDuration": round(audio_dur, 4),
                "duration": round(scene_dur, 4),
                "text": text,
                "words": words,
                "cues": scene_cues,
            })

            print(
                f"[{idx + 1:02d}/{len(scenes_cfg)}] {sc_id}: audio={audio_dur:.2f}s "
                f"+ pause={pause_dur:.2f}s | words={len(words)} ({'WB' if len(raw_words) >= 2 else 'FB'})"
            )
            cursor = scene_end

    total_samples = len(master_pcm) // FRAME_BYTES
    total_duration = round(total_samples / float(SAMPLE_RATE), 4)
    total_frames = max(1, int(round(total_duration * fps)))

    os.makedirs(os.path.dirname(os.path.abspath(args.out_audio)), exist_ok=True)
    with wave.open(args.out_audio, "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(BYTES_PER_SAMPLE)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(master_pcm)

    timeline = {
        "fps": fps,
        "voice": args.voice,
        "rate": args.rate,
        "totalDuration": total_duration,
        "totalFrames": total_frames,
        "scenes": timeline_scenes,
        "sfxCues": sfx_cues,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out_timeline)), exist_ok=True)
    with open(args.out_timeline, "w", encoding="utf-8") as f:
        json.dump(timeline, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(
        f"TTS Build Complete: {total_duration:.2f}s ({total_frames} frames @ {fps}fps) -> "
        f"{args.out_audio}, {args.out_timeline}"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--template", required=True)
    parser.add_argument("--voice", default="vi-VN-HoaiMyNeural")
    parser.add_argument("--rate", default="+12%")
    parser.add_argument("--out-audio", default="voice_master.wav")
    parser.add_argument("--out-timeline", default=None)
    args = parser.parse_args()
    if args.out_timeline is None:
        args.out_timeline = os.path.join(args.template, "timeline.json")
    asyncio.run(build_all(args))


if __name__ == "__main__":
    main()
