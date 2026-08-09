import { createServer } from "node:http";
import { mkdir, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";

const root = resolve("dist");
const proofDir = resolve("proof");
const videoTempDir = resolve(".tmp-proof-video");
const port = 4173;

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webm": "video/webm",
  ".svg": "image/svg+xml",
};

const server = createServer(async (req, res) => {
  const url = req.url === "/" ? "/index.html" : req.url ?? "/index.html";
  const target = normalize(join(root, url));
  if (!target.startsWith(root)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  try {
    const info = await stat(target);
    const file = info.isDirectory() ? join(target, "index.html") : target;
    res.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end("not found");
  }
});

await new Promise((resolveServer) => server.listen(port, "127.0.0.1", resolveServer));
await mkdir(videoTempDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function preparePage(video = false) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: video ? { dir: videoTempDir, size: { width: 1440, height: 900 } } : undefined,
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    window.__carom.reset({ seed: 7 });
  });
  return { context, page };
}

{
  const { context, page } = await preparePage();
  await page.screenshot({ path: join(proofDir, "title.png") });
  await context.close();
}

{
  const { context, page } = await preparePage();
  await page.evaluate(() => {
    window.__carom.startMatch("versus");
    window.__carom.serve();
    window.__carom.setPaddle("left", { cy: 260, vy: 720 });
    window.__carom.setPaddle("right", { cy: 500, vy: -720 });
    window.__carom.setBall(0, { x: 620, y: 330, vx: 640, vy: 180, spin: 540 });
    window.__carom.step(14);
  });
  await page.screenshot({ path: join(proofDir, "gameplay.png") });
  await context.close();
}

{
  const { context, page } = await preparePage();
  await page.evaluate(() => {
    window.__carom.startMatch("versus");
    window.__carom.setScore(10, 9);
    window.__carom.serve();
    window.__carom.setBall(0, { x: 1268, y: 360, vx: 520, vy: 0, spin: 0 });
    window.__carom.step(4);
  });
  await page.screenshot({ path: join(proofDir, "game-over.png") });
  await context.close();
}

{
  const { context, page } = await preparePage(true);
  await page.evaluate(() => {
    window.__carom.startMatch("versus");
    window.__carom.serve();
    window.__carom.setPaddle("left", { cy: 320, vy: -720 });
    window.__carom.setPaddle("right", { cy: 410, vy: 720 });
    window.__carom.setBall(0, { x: 640, y: 360, vx: 700, vy: 120, spin: 620 });
    window.__carom.setAutoStep(true);
  });
  await page.waitForTimeout(3500);
  const video = await page.video();
  await context.close();
  if (!video) throw new Error("Missing recorded video.");
  await video.saveAs(join(proofDir, "rally.webm"));
}

await browser.close();
server.close();
await rm(videoTempDir, { recursive: true, force: true });
