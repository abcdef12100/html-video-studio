"""Bounded development benchmark; no long-lived service or production queue."""
import argparse, json, os, time, wave, subprocess, resource
from pathlib import Path
from concurrent.futures import ProcessPoolExecutor
import multiprocessing as mp

def worker(request, out, mode, precision, threads, count):
    os.environ["OMP_NUM_THREADS"] = str(threads)
    os.environ["OPENBLAS_NUM_THREADS"] = str(threads)
    os.environ["MKL_NUM_THREADS"] = str(threads)
    from vieneu import Vieneu
    import numpy as np
    import soundfile as sf
    start = time.perf_counter()
    opts = {"mode": mode, "threads": threads}
    if mode == "v3turbo":
        opts["precision"] = precision
    tts = Vieneu(**opts)
    load = time.perf_counter() - start
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    records = []
    for i in range(count):
        t = time.perf_counter()
        audio = tts.infer(request["text"], voice=request.get("voice", "Hải Đăng"))
        infer = time.perf_counter() - t
        audio = np.asarray(audio)
        if not audio.size or not np.isfinite(audio).all() or np.max(np.abs(audio)) < 1e-5:
            raise ValueError("Invalid or silent audio")
        wav = out / f"{i}.wav"
        tts.save(audio, str(wav))
        data, sr = sf.read(wav)
        duration = len(data) / sr
        if duration < 25 or duration > 100:
            raise ValueError(f"Unexpected fixture duration {duration}")
        subprocess.run(["ffmpeg","-nostdin","-loglevel","error","-y","-i",str(wav),"-codec:a","libmp3lame","-q:a","2",str(wav.with_suffix(".mp3"))],check=True)
        records.append({"audio_seconds":duration,"infer_seconds":infer,"rtf":infer/duration,"sample_rate":sr,"peak":float(np.max(np.abs(data)))})
    return {"load_seconds":load,"samples":records,"peak_rss_kib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--mode",choices=["v3turbo","v3nano"],default="v3turbo")
    p.add_argument("--precision",choices=["fp32","int8"],default="fp32")
    p.add_argument("--threads",type=int,default=2)
    p.add_argument("--workers",type=int,choices=[1,2],default=1)
    p.add_argument("--output",required=True)
    args=p.parse_args()
    out=Path(args.output);out.mkdir(parents=True,exist_ok=True)
    cpu_count=len(os.sched_getaffinity(0))
    threads=max(1,min(args.threads,cpu_count//args.workers))
    cpuinfo=Path("/proc/cpuinfo").read_text()
    if args.precision=="int8" and not any(flag in cpuinfo.split() for flag in ("avx512_vnni","avx_vnni","avx512vnni","avxvnni")):
        (out/"metrics.json").write_text(json.dumps({"status":"skipped","reason":"CPU lacks VNNI"}))
        return
    req=json.loads(Path("vieneu-worker/sample.json").read_text())
    start=time.perf_counter()
    with ProcessPoolExecutor(max_workers=args.workers,mp_context=mp.get_context("spawn")) as pool:
        tasks=[pool.submit(worker,req,str(out/f"worker-{i}"),args.mode,args.precision,threads,2//args.workers) for i in range(args.workers)]
        results=[f.result() for f in tasks]
    wall=time.perf_counter()-start
    total=sum(s["audio_seconds"] for r in results for s in r["samples"])
    metrics={"status":"success","mode":args.mode,"precision":args.precision,"threads_per_worker":threads,"workers":args.workers,"cpu_count":cpu_count,"wall_seconds":wall,"audio_seconds":total,"throughput":total/wall,"results":results}
    (out/"metrics.json").write_text(json.dumps(metrics,indent=2))
    print(json.dumps(metrics,indent=2))
if __name__=="__main__":
    main()
