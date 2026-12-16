import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function startStaticServer(rootDir) {
  const absRoot = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
      const target = path.resolve(absRoot, relPath || "index.html");
      if (!target.startsWith(absRoot + path.sep) && target !== absRoot) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404).end("Not Found");
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(target).pipe(res);
    } catch (err) {
      res.writeHead(500).end(String(err));
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function parsePositiveNumber(val, fallback, name) {
  if (val === undefined || val === null || String(val).trim() === "") {
    return fallback;
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid ${name}: ${val}`);
  }
  return n;
}

function parseNonNegInt(val, fallback, name) {
  if (val === undefined || val === null || String(val).trim() === "") {
    return fallback;
  }
  const n = Number(val);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid ${name}: ${val}`);
  }
  return n;
}

function findChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    "/usr/local/bin/chromium",
    "/usr/local/bin/google-chrome",
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    `Could not locate Chrome/Chromium binary. Checked: ${candidates.join(", ")}`
  );
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(new Error(`CDP WebSocket connection error: ${err?.message || err}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener("open", onOpen);
        this.ws.removeEventListener("error", onError);
      };
      this.ws.addEventListener("open", onOpen);
      this.ws.addEventListener("error", onError);
    });

    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(typeof event.data === "string" ? event.data : event.data.toString());
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result || {});
          }
        }
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of [...set]) {
            fn(msg.params || {});
          }
        }
      }
    });

    this.ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error("CDP WebSocket closed unexpectedly"));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let timer;
      const handler = (params) => {
        clearTimeout(timer);
        const set = this.listeners.get(method);
        if (set) set.delete(handler);
        resolve(params);
      };
      if (!this.listeners.has(method)) {
        this.listeners.set(method, new Set());
      }
      this.listeners.get(method).add(handler);
      timer = setTimeout(() => {
        const set = this.listeners.get(method);
        if (set) set.delete(handler);
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
    });
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

async function launchChrome(chromePath, userDataDir) {
  const proc = spawn(
    chromePath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Chrome DevTools startup timed out. stderr=${stderrBuf}`));
    }, 15000);

    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (code=${code}, signal=${signal}): ${stderrBuf}`));
    });
  });

  const urlObj = new URL(wsBrowserUrl);
  const httpBase = `http://${urlObj.host}`;

  let pageTarget = null;
  for (let attempt = 0; attempt < 20; attempt++) {
    const res = await fetch(`${httpBase}/json/list`);
    if (res.ok) {
      const list = await res.json();
      pageTarget = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (pageTarget) break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!pageTarget) {
    const res = await fetch(`${httpBase}/json/new?about:blank`, { method: "PUT" });
    if (res.ok) {
      pageTarget = await res.json();
    }
  }

  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error(`Could not obtain CDP page target from ${httpBase}`);
  }

  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

function runCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c) => (stdout += c.toString()));
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code, signal) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} failed (code=${code}, signal=${signal}): ${stderr}`));
    });
  });
}

async function renderWorker(workerIdx, rangeStart, rangeEnd, cfg) {
  const frameCount = rangeEnd - rangeStart;
  if (frameCount <= 0) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cdp-w${workerIdx}-`));
  const chunkFile = `chunk_${workerIdx}.mp4`;
  let chromeProc = null;
  let cdp = null;
  let ffmpeg = null;

  try {
    const { proc, pageWsUrl } = await launchChrome(cfg.chromePath, tmpDir);
    chromeProc = proc;

    cdp = new CdpClient(pageWsUrl);
    await cdp.connect();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const loadDone = cdp.waitForEvent("Page.loadEventFired", 15000);
    await cdp.send("Page.navigate", { url: cfg.sceneUrl });
    await loadDone;

    await cdp.send("Runtime.evaluate", {
      expression: `(async () => {
        if (window.__sceneReady) await window.__sceneReady;
        await Promise.all([...document.images].map((img) =>
          img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; })
        ));
        return true;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    const hookCheck = await cdp.send("Runtime.evaluate", {
      expression: "typeof window.__renderFrame === 'function'",
      returnByValue: true,
    });
    if (!hookCheck?.result?.value) {
      throw new Error(`Worker ${workerIdx}: scene.html did not expose window.__renderFrame`);
    }

    const ffmpegStderr = [];
    ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-r",
        String(cfg.fps),
        "-i",
        "-",
        "-vf",
        "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-level:v",
        "4.1",
        "-pix_fmt",
        "yuv420p",
        "-color_range",
        "tv",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-crf",
        String(cfg.crf),
        "-preset",
        cfg.preset,
        "-r",
        String(cfg.fps),
        "-video_track_timescale",
        "90000",
        "-movflags",
        "+faststart",
        chunkFile,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );

    ffmpeg.stderr.on("data", (chunk) => ffmpegStderr.push(chunk.toString()));

    const ffmpegExit = new Promise((resolve, reject) => {
      ffmpeg.on("error", reject);
      ffmpeg.on("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`Worker ${workerIdx} ffmpeg exit ${code}/${signal}: ${ffmpegStderr.join("")}`));
      });
    });

    ffmpeg.stdin.on("error", (err) => {
      console.error(`Worker ${workerIdx} ffmpeg stdin error: ${err.message}`);
    });

    for (let f = rangeStart; f < rangeEnd; f++) {
      await cdp.send("Runtime.evaluate", {
        expression: `window.__renderFrame(${f}, ${cfg.fps}, ${cfg.totalFrames})`,
        returnByValue: true,
      });

      const shot = await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: cfg.jpegQuality,
      });

      const jpegBuf = Buffer.from(shot.data, "base64");
      if (f === cfg.midFrame) {
        fs.writeFileSync("preview.jpg", jpegBuf);
      }

      if (!ffmpeg.stdin.write(jpegBuf)) {
        await once(ffmpeg.stdin, "drain");
      }
    }

    ffmpeg.stdin.end();
    await ffmpegExit;
    console.log(`Worker ${workerIdx}: rendered frames [${rangeStart}..${rangeEnd - 1}] (${frameCount} frames) -> ${chunkFile}`);
    return chunkFile;
  } finally {
    if (cdp) cdp.close();
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill("SIGKILL");
      await Promise.race([
        once(chromeProc, "exit").catch(() => {}),
        new Promise((r) => setTimeout(r, 800)),
      ]);
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient temp-dir lock errors after Chrome exit on ephemeral runners
    }
  }
}

async function main() {
  const startedAt = new Date().toISOString();
  const tStart = Date.now();

  const width = Math.round(parsePositiveNumber(process.env.WIDTH, 1080, "WIDTH"));
  const height = Math.round(parsePositiveNumber(process.env.HEIGHT, 1920, "HEIGHT"));

  const timelineFile = (process.env.TIMELINE_FILE || "").trim();
  let timelineMeta = null;
  if (timelineFile) {
    const absTimeline = path.resolve(timelineFile);
    if (!fs.existsSync(absTimeline)) {
      throw new Error(`Missing TIMELINE_FILE: ${absTimeline}`);
    }
    timelineMeta = JSON.parse(fs.readFileSync(absTimeline, "utf8"));
  }

  const fps = Math.round(parsePositiveNumber(process.env.FPS || timelineMeta?.fps, 30, "FPS"));
  const duration = parsePositiveNumber(process.env.DURATION || timelineMeta?.totalDuration, 15, "DURATION");
  const totalFrames = timelineMeta?.totalFrames
    ? Math.max(1, Math.round(Number(timelineMeta.totalFrames)))
    : Math.max(1, Math.round(duration * fps));
  const midFrame = Math.floor(totalFrames / 2);

  const shardTotal = Math.round(parsePositiveNumber(process.env.SHARD_TOTAL, 1, "SHARD_TOTAL"));
  const shardIndex = parseNonNegInt(process.env.SHARD_INDEX, 0, "SHARD_INDEX");
  if (shardIndex >= shardTotal) {
    throw new Error(`SHARD_INDEX (${shardIndex}) must be < SHARD_TOTAL (${shardTotal})`);
  }

  const cpus = os.cpus().length;
  const rawWorkers = (process.env.WORKERS || "auto").trim().toLowerCase();
  const requestedWorkers =
    rawWorkers === "auto"
      ? Math.max(1, Math.min(cpus, 4))
      : Math.round(parsePositiveNumber(rawWorkers, 1, "WORKERS"));

  const outVideo = process.env.OUT_VIDEO || "output.mp4";
  const outMetrics = process.env.OUT_METRICS || "metrics.json";
  const audioFile = (process.env.AUDIO_FILE || "").trim();
  const jpegQuality = Math.min(100, Math.max(1, Math.round(parsePositiveNumber(process.env.JPEG_QUALITY, 92, "JPEG_QUALITY"))));
  const crf = Math.round(parseNonNegInt(process.env.CRF, 22, "CRF"));
  const preset = (process.env.PRESET || "veryfast").trim();

  const title = process.env.TITLE || "";
  const subtitle = process.env.SUBTITLE || "";
  const chromePath = findChromePath();

  const sceneRel = (process.env.SCENE_FILE || "scene.html").replace(/^\/+/, "");
  const scenePath = path.resolve(sceneRel);
  if (!fs.existsSync(scenePath)) {
    throw new Error(`Missing scene file: ${scenePath}`);
  }

  const { server, port } = await startStaticServer(process.cwd());
  const query = new URLSearchParams({
    headless: "1",
    dur: String(duration),
    fps: String(fps),
  });
  if (title.trim()) query.set("title", title.trim());
  if (subtitle.trim()) query.set("subtitle", subtitle.trim());
  const sceneUrl = `http://127.0.0.1:${port}/${sceneRel}?${query.toString()}`;

  // Compute shard slice
  const shardStart = Math.floor((shardIndex * totalFrames) / shardTotal);
  const shardEnd = Math.floor(((shardIndex + 1) * totalFrames) / shardTotal);
  const shardFrames = shardEnd - shardStart;
  const workerCount = Math.max(1, Math.min(requestedWorkers, shardFrames));

  console.log(
    `CDP Turbo Config: ${width}x${height} @ ${fps}fps, duration=${duration}s (${totalFrames} total frames), ` +
      `shard=${shardIndex + 1}/${shardTotal} [${shardStart}..${shardEnd - 1}] (${shardFrames} frames), ` +
      `cpus=${cpus}, workers=${workerCount}, chrome=${chromePath}`
  );

  // Clean previous local chunk artifacts
  for (const name of fs.readdirSync(".")) {
    if (/^chunk_\d+\.mp4$/.test(name) || name === "concat.txt") {
      fs.unlinkSync(name);
    }
  }

  const workerPromises = [];
  for (let w = 0; w < workerCount; w++) {
    const wStart = shardStart + Math.floor((w * shardFrames) / workerCount);
    const wEnd = shardStart + Math.floor(((w + 1) * shardFrames) / workerCount);
    workerPromises.push(
      renderWorker(w, wStart, wEnd, {
        width,
        height,
        fps,
        totalFrames,
        midFrame,
        sceneUrl,
        chromePath,
        jpegQuality,
        crf,
        preset,
      })
    );
  }

  const renderStartMs = Date.now();
  let chunkFiles;
  try {
    chunkFiles = (await Promise.all(workerPromises)).filter(Boolean);
  } finally {
    server.close();
  }
  const renderMs = Date.now() - renderStartMs;

  if (chunkFiles.length === 0) {
    throw new Error("No video chunks were produced.");
  }

  const stitchStartMs = Date.now();
  const concatContent = chunkFiles.map((f) => `file '${path.resolve(f)}'`).join("\n") + "\n";
  fs.writeFileSync("concat.txt", concatContent);

  if (audioFile && fs.existsSync(audioFile)) {
    await runCommand("ffmpeg", [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "concat.txt",
      "-i",
      audioFile,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-af",
      "loudnorm=I=-14:TP=-1:LRA=11",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outVideo,
    ]);
  } else {
    await runCommand("ffmpeg", [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "concat.txt",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      outVideo,
    ]);
  }
  const stitchMs = Date.now() - stitchStartMs;
  const totalMs = Date.now() - tStart;
  const finishedAt = new Date().toISOString();
  const outputBytes = fs.statSync(outVideo).size;
  const effectiveFps = Number((shardFrames / Math.max(0.001, renderMs / 1000)).toFixed(2));

  const metrics = {
    cpus,
    workers: workerCount,
    shardIndex,
    shardTotal,
    width,
    height,
    fps,
    duration,
    totalFrames,
    framesRendered: shardFrames,
    renderMs,
    stitchMs,
    totalMs,
    effectiveFps,
    hasAudio: Boolean(audioFile && fs.existsSync(audioFile)),
    outputVideo: outVideo,
    outputBytes,
    startedAt,
    finishedAt,
  };
  fs.writeFileSync(outMetrics, JSON.stringify(metrics, null, 2) + "\n");

  console.log(
    `Done: ${outVideo} (${outputBytes} bytes) | render=${(renderMs / 1000).toFixed(2)}s ` +
      `(${effectiveFps} fps) | stitch=${(stitchMs / 1000).toFixed(2)}s | total=${(totalMs / 1000).toFixed(2)}s`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
