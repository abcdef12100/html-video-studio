import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright-core";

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
    if (fs.existsSync(p)) {
      return p;
    }
  }
  throw new Error(
    `Could not locate Chrome/Chromium executable. Checked: ${candidates.join(", ")}`
  );
}

async function main() {
  const width = Math.round(parsePositiveNumber(process.env.WIDTH, 720, "WIDTH"));
  const height = Math.round(parsePositiveNumber(process.env.HEIGHT, 1280, "HEIGHT"));
  const fps = Math.round(parsePositiveNumber(process.env.FPS, 30, "FPS"));
  const duration = parsePositiveNumber(process.env.DURATION, 5, "DURATION");
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const midFrame = Math.floor(totalFrames / 2);

  const title = process.env.TITLE || "";
  const subtitle = process.env.SUBTITLE || "";
  const chromePath = findChromePath();

  const scenePath = path.resolve("scene.html");
  if (!fs.existsSync(scenePath)) {
    throw new Error(`Missing scene file: ${scenePath}`);
  }

  const query = new URLSearchParams({ headless: "1" });
  if (title.trim()) query.set("title", title.trim());
  if (subtitle.trim()) query.set("subtitle", subtitle.trim());
  const sceneUrl = `file://${scenePath}?${query.toString()}`;

  console.log(
    `Render config: ${width}x${height} @ ${fps}fps, duration=${duration}s (${totalFrames} frames), chrome=${chromePath}`
  );

  let browser;
  let ffmpeg;
  const ffmpegStderr = [];

  try {
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
      ],
    });

    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    await page.goto(sceneUrl, { waitUntil: "load" });
    const hasHook = await page.evaluate(
      () => typeof window.__renderFrame === "function"
    );
    if (!hasHook) {
      throw new Error("scene.html did not expose window.__renderFrame");
    }

    ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-r",
        String(fps),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-preset",
        "fast",
        "output.mp4",
      ],
      { stdio: ["pipe", "inherit", "pipe"] }
    );

    ffmpeg.stderr.on("data", (chunk) => {
      ffmpegStderr.push(chunk.toString());
    });

    const ffmpegExit = new Promise((resolve, reject) => {
      ffmpeg.on("error", reject);
      ffmpeg.on("close", (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              `ffmpeg exited with code=${code} signal=${signal}\n${ffmpegStderr.join("")}`
            )
          );
        }
      });
    });

    ffmpeg.stdin.on("error", (err) => {
      console.error("ffmpeg stdin error:", err.message);
    });

    const tStart = Date.now();
    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate(
        ({ frame, fpsVal, total }) => {
          window.__renderFrame(frame, fpsVal, total);
        },
        { frame: f, fpsVal: fps, total: totalFrames }
      );

      const pngBuffer = await page.screenshot({ type: "png" });
      if (f === midFrame) {
        fs.writeFileSync("preview.png", pngBuffer);
      }

      if (!ffmpeg.stdin.write(pngBuffer)) {
        await once(ffmpeg.stdin, "drain");
      }

      if ((f + 1) % fps === 0 || f === totalFrames - 1) {
        console.log(`Rendered frame ${f + 1}/${totalFrames}`);
      }
    }

    ffmpeg.stdin.end();
    await ffmpegExit;

    const elapsedSec = ((Date.now() - tStart) / 1000).toFixed(2);
    const mp4Bytes = fs.statSync("output.mp4").size;
    const pngBytes = fs.statSync("preview.png").size;
    console.log(
      `Render complete in ${elapsedSec}s: output.mp4=${mp4Bytes} bytes, preview.png=${pngBytes} bytes`
    );
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
