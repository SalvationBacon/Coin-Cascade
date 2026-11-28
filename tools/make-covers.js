#!/usr/bin/env node
// Covers and a preview clip for CrazyGames, made from real renders of the in-game 3D cabinet.
//
//   node tools/make-covers.js            covers only
//   node tools/make-covers.js --video    covers + an 18 s landscape preview clip (needs ffmpeg)
//
// Writes dist/portal/covers/cover-landscape-1920x1080.png, cover-portrait-800x1200.png,
// cover-square-800x800.png and (with --video) dist/portal/covers/preview-1920x1080.mp4.
//
// How: the game is served locally and played in headless Chromium at MAX graphics with the HUD hidden. The
// cabinet is cut out of the dark background (colour key), then placed on a bright arcade backdrop with the
// title. For the clip the game runs on a fixed 30 fps clock (requestAnimationFrame and performance.now are
// stepped by hand), so every frame is the same length however slow the software renderer is.

const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const outDir = path.join(root, "dist", "portal", "covers");
const VIDEO = process.argv.includes("--video");
const FPS = 30, CLIP_S = 18, COVER_HOLD_S = 2;

// a well-stocked machine: colourful coins, special pegs, the bonus marker and Hot Hand, so it looks alive
const SAVE = {
  bank: 5000, earned: 4.5e6, dropped: 12000, rebirths: 12, ascensions: 3, tokens: 0, gems: 1, runEarned: 600,
  up: { regen: 6, cooldown: 10, coinspeed: 4, pusher: 4, edge: 3, value: 3, jackpot: 4, wide: 3, luck: 3, goldpeg: 5, pegpower: 2, splitpeg: 2, doublepeg: 1, double: 3, hothand: 1, marker: 1, cap: 6 },
  rup: { golden: 3 }, aup: { shine: 2, fever: 1 }, layout: "classic", goldRandom: true, pegsRandom: true,
};
// a pusher full of mixed coins (values and resting places taken from a real save), so the shelf is colourful
const SHELF = (() => { const rnd = (x => () => (x = (x * 16807) % 2147483647) / 2147483647)(11), vals = [1, 1, 2, 3, 4, 5, 10, 10, 22, 25, 50, 100], out = [];
  for (let i = 0; i < 95; i++) { const v = vals[Math.floor(rnd() * vals.length)]; out.push([v, v, (rnd() - 0.5) * 6.6, 0.15 + (i % 4) * 0.2, 0.5 + rnd() * 2.6, 0, rnd() * 2 - 1, 0, 1]); }
  for (let i = 0; i < 40; i++) { const v = vals[Math.floor(rnd() * vals.length)]; out.push([v, v, (rnd() - 0.5) * 6.6, 1.0 + (i % 3) * 0.2, -2.9 + rnd() * 2.2, 0, rnd() * 2 - 1, 0, 1]); }
  return out; })();
SAVE.coins = SHELF;
const SETTINGS = { seenTut: true, seenBank: true, seenShop: true, panel: false, gfx: "max", music: false, sound: false, theme: "midnight" };

const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".css": "text/css" };
function serve() {
  const srv = http.createServer((req, res) => {
    let f = path.join(root, decodeURIComponent(req.url.split("?")[0]));
    if (f.endsWith("/")) f += "index.html";
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, "127.0.0.1", () => r(srv)));
}

// hide everything that isn't the machine (the tray is part of the cabinet, so it stays)
const HIDE_HUD = `.top, .rail, #tree, .hint, .toast, #toast, .ver, #title, .title, #welcome, #tut, .eventBanner, .placeBanner, .reels, #reels,
  .tiltBtn, .chBadge, #zoomBar, .overlay, #loading, .pop, .bankPop, .fxLayer { display: none !important; } #jarUnit, #jarCount { visibility: hidden !important; }`;

async function openGame(browser, w, h, scale, manualClock) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  await page.addInitScript(([save, settings, manual]) => {
    localStorage.clear(); localStorage.setItem("cc_save_v4", save); localStorage.setItem("cc_settings", settings);
    if (manual) { // a fixed clock: frames only advance when the script steps them
      let t = 0, q = [];
      window.__clock = { step(ms) { t += ms; const run = q; q = []; for (const f of run) f(t); } };
      performance.now = () => t;
      window.requestAnimationFrame = f => { q.push(f); return q.length; };
    }
  }, [JSON.stringify(SAVE), JSON.stringify(SETTINGS), manualClock]);
  return { ctx, page };
}

async function startPlaying(page, url) {
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#tPlay,#tContinue"), null, { timeout: 60000 });
}

// cut the machine out of a screenshot: background-coloured pixels become transparent, then crop to what's left
async function cutOut(page, pngB64) {
  return page.evaluate(async b64 => {
    const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height), px = d.data;
    const bg = [px[0], px[1], px[2]]; // the corner is the plain background
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let i = 0; i < px.length; i += 4) {
      const dist = Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]);
      const a = Math.max(0, Math.min(1, (dist - 10) / 30)); // a soft edge instead of a hard key
      px[i + 3] = Math.round(255 * a);
      if (a > 0.5) { const p = i / 4, x = p % c.width, y = (p / c.width) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    g.putImageData(d, 0, 0);
    const pad = 6, o = document.createElement("canvas"); o.width = x1 - x0 + pad * 2; o.height = y1 - y0 + pad * 2;
    o.getContext("2d").drawImage(c, x0 - pad, y0 - pad, o.width, o.height, 0, 0, o.width, o.height);
    return o.toDataURL("image/png");
  }, pngB64);
}

// the backdrop and title, shared by the covers and the clip
const COMPOSE = `
window.drawBackdrop = (g, W, H) => {
  // a warm arcade glow: deep teal floor to midnight blue, with a gold spotlight behind the machine
  const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, "#0e2a3c"); sky.addColorStop(0.55, "#0b3b44"); sky.addColorStop(1, "#08202a");
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  const spot = (x, y, r, c) => { const s = g.createRadialGradient(x, y, 0, x, y, r); s.addColorStop(0, c); s.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = s; g.fillRect(0, 0, W, H); };
  spot(W * 0.62, H * 0.45, Math.max(W, H) * 0.55, "rgba(255,190,70,0.55)");
  spot(W * 0.15, H * 0.9, Math.max(W, H) * 0.45, "rgba(40,220,200,0.30)");
  spot(W * 0.95, H * 0.05, Math.max(W, H) * 0.35, "rgba(255,120,60,0.25)");
  // soft light rays
  g.save(); g.globalCompositeOperation = "lighter"; g.translate(W * 0.62, -H * 0.1);
  for (let i = -5; i <= 5; i++) { g.rotate(0.11); g.fillStyle = "rgba(255,210,120,0.035)"; g.fillRect(-W * 0.03, 0, W * 0.06, H * 1.6); }
  g.restore();
  // falling gold coins, smooth and lit (not pixel art)
  const rnd = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(7);
  for (let i = 0; i < 26; i++) {
    const x = rnd() * W, y = rnd() * H, r = (0.012 + rnd() * 0.025) * Math.min(W, H) * 2, t = 0.25 + rnd() * 0.75;
    g.save(); g.translate(x, y); g.rotate(rnd() * 3); g.scale(1, t); g.globalAlpha = 0.35 + rnd() * 0.5;
    const cg = g.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r); cg.addColorStop(0, "#fff4c0"); cg.addColorStop(0.5, "#ffc93a"); cg.addColorStop(1, "#b86a08");
    g.fillStyle = cg; g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill();
    g.lineWidth = r * 0.12; g.strokeStyle = "#8a4a04"; g.stroke(); g.restore();
  }
};
window.drawTitle = (g, x, y, size, align) => {
  g.save(); g.textAlign = align; g.textBaseline = "alphabetic";
  const line = (text, yy, fs, fill) => {
    g.font = "900 " + fs + "px 'Inter Display', 'Inter', sans-serif";
    g.lineJoin = "round"; g.lineWidth = fs * 0.16; g.strokeStyle = "#1a0d02"; g.strokeText(text, x, yy);
    g.shadowColor = "rgba(255,200,80,0.6)"; g.shadowBlur = fs * 0.35; g.fillStyle = fill; g.fillText(text, x, yy); g.shadowBlur = 0;
    const gl = g.createLinearGradient(0, yy - fs, 0, yy); gl.addColorStop(0, "rgba(255,255,255,0.55)"); gl.addColorStop(0.5, "rgba(255,255,255,0)");
    g.fillStyle = gl; g.fillText(text, x, yy);
  };
  const gold = g.createLinearGradient(0, y - size, 0, y + size * 1.1); gold.addColorStop(0, "#fff1a0"); gold.addColorStop(0.45, "#ffc531"); gold.addColorStop(1, "#ff8a1c");
  line("COIN", y, size, gold);
  const cyan = g.createLinearGradient(0, y, 0, y + size * 1.1); cyan.addColorStop(0, "#e9fffb"); cyan.addColorStop(1, "#5fe6d4");
  line("CASCADE", y + size * 1.02, size, cyan);
  g.restore();
};
window.placeMachine = (g, img, cx, cy, h) => {
  const w = img.width * h / img.height;
  g.save(); g.shadowColor = "rgba(0,0,0,0.55)"; g.shadowBlur = h * 0.05; g.shadowOffsetY = h * 0.02;
  g.drawImage(img, cx - w / 2, cy - h / 2, w, h); g.restore();
  return w;
};`;

async function compose(page, machineURL, W, H, layout) {
  return page.evaluate(async ([src, W, H, layout, code]) => {
    eval(code);
    const img = new Image(); img.src = src; await img.decode();
    await document.fonts.load("900 100px 'Inter Display'").catch(() => {});
    const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d");
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    drawBackdrop(g, W, H);
    if (layout === "landscape") { placeMachine(g, img, W * 0.68, H * 0.52, H * 0.96); drawTitle(g, W * 0.06, H * 0.42, H * 0.16, "left"); }
    else if (layout === "portrait") { drawTitle(g, W / 2, H * 0.13, W * 0.15, "center"); placeMachine(g, img, W / 2, H * 0.62, H * 0.72); }
    else if (layout === "square") { drawTitle(g, W / 2, H * 0.115, W * 0.095, "center"); placeMachine(g, img, W / 2, H * 0.61, H * 0.77); }
    return c.toDataURL("image/png");
  }, [machineURL, W, H, layout, COMPOSE]);
}
const savePng = (dataURL, file) => fs.writeFileSync(file, Buffer.from(dataURL.split(",")[1], "base64"));

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html#noroom`; // no arcade room: the machine is cut out by its background colour
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

  // 1. a big, sharp render of the cabinet mid-play
  const { ctx, page } = await openGame(browser, 900, 1200, 2, false);
  await startPlaying(page, url);
  await page.addStyleTag({ content: HIDE_HUD.replace("#title, .title, ", "") });
  await page.evaluate(() => document.querySelector("#tPlay,#tContinue").click());
  await page.addStyleTag({ content: HIDE_HUD });
  await page.waitForTimeout(2500); // let the machine settle and the game take input
  await page.evaluate(() => document.querySelector("#welcomeOk")?.click());
  const board = await page.evaluate(() => { const r = document.querySelector("#game canvas").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.25 }; });
  await page.mouse.move(board.x, board.y); await page.mouse.down();
  await page.waitForTimeout(6000); // coins in the air and on the pegs
  const shot = (await page.screenshot({ type: "png" })).toString("base64");
  await page.mouse.up();
  const machine = await cutOut(page, shot);
  savePng(machine, path.join(outDir, "machine-cutout.png"));

  const sizes = [["landscape", 1920, 1080, "cover-landscape-1920x1080.png"], ["portrait", 800, 1200, "cover-portrait-800x1200.png"], ["square", 800, 800, "cover-square-800x800.png"]];
  for (const [layout, W, H, name] of sizes) { savePng(await compose(page, machine, W, H, layout), path.join(outDir, name)); console.log(path.join(outDir, name)); }
  await ctx.close();

  // 2. the preview clip: 2 s on the cover, then the machine playing, filling the frame
  if (VIDEO) {
    const frames = path.join(outDir, "frames"); fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames);
    const cover = path.join(outDir, "cover-landscape-1920x1080.png");
    const { ctx: vctx, page: vp } = await openGame(browser, 720, 960, 1.5, true);
    await startPlaying(vp, url);
    for (let i = 0; i < 40; i++) await vp.evaluate(() => window.__clock.step(1000 / 30));
    await vp.evaluate(() => document.querySelector("#tPlay,#tContinue").click());
    await vp.addStyleTag({ content: HIDE_HUD });
    for (let i = 0; i < 60; i++) await vp.evaluate(() => window.__clock.step(1000 / 30)); // settle
    const vb = await vp.evaluate(() => { const r = document.querySelector("#game canvas").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height * 0.25 }; });
    await vp.mouse.move(vb.x, vb.y); await vp.mouse.down();
    const holdFrames = COVER_HOLD_S * FPS, total = CLIP_S * FPS;
    await vp.evaluate(src => { window.__cover = src; }, "data:image/png;base64," + fs.readFileSync(cover).toString("base64"));
    for (let f = 0; f < total; f++) {
      const file = path.join(frames, String(f).padStart(4, "0") + ".png");
      if (f < holdFrames) { fs.copyFileSync(cover, file); continue; }
      await vp.evaluate(() => window.__clock.step(1000 / 30));
      if (f % 45 === 0) { await vp.mouse.up(); await vp.mouse.move(vb.x + (Math.random() - 0.5) * 60, vb.y); await vp.mouse.down(); } // aim around a little
      const raw = (await vp.screenshot({ type: "png" })).toString("base64");
      const frame = await vp.evaluate(async ([b64, code, fade]) => {
        eval(code);
        const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
        // cut the machine out of the game's dark background (same soft key as the covers), cropped the same every frame
        const t = document.createElement("canvas"); t.width = img.width; t.height = img.height; const tg = t.getContext("2d"); tg.drawImage(img, 0, 0);
        const d = tg.getImageData(0, 0, t.width, t.height), px = d.data, bg = [px[0], px[1], px[2]];
        for (let i = 0; i < px.length; i += 4) { const dist = Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]); px[i + 3] = Math.round(255 * Math.max(0, Math.min(1, (dist - 10) / 30))); }
        tg.putImageData(d, 0, 0);
        if (!window.__crop) { let x0 = t.width, y0 = t.height, x1 = 0, y1 = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 128) { const p = (i - 3) / 4, x = p % t.width, y = (p / t.width) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } window.__crop = [x0 - 6, y0 - 6, x1 - x0 + 12, y1 - y0 + 12]; }
        const [cx, cy, cw, ch] = window.__crop;
        const c = document.createElement("canvas"); c.width = 1920; c.height = 1080; const g = c.getContext("2d");
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        drawBackdrop(g, 1920, 1080);
        // the whole machine fills the frame's height; the backdrop and title fill the sides (no letterbox bars)
        const h = 1060, w = cw * h / ch;
        g.save(); g.shadowColor = "rgba(0,0,0,0.55)"; g.shadowBlur = 50; g.shadowOffsetY = 20; g.drawImage(t, cx, cy, cw, ch, 1920 * 0.66 - w / 2, 10, w, h); g.restore();
        drawTitle(g, 115, 460, 170, "left");
        if (fade > 0) { const cov = new Image(); cov.src = window.__cover; await cov.decode(); g.globalAlpha = fade; g.drawImage(cov, 0, 0); g.globalAlpha = 1; }
        return c.toDataURL("image/png");
      }, [raw, COMPOSE, Math.max(0, 1 - (f - holdFrames) / 15)]);
      savePng(frame, file);
      if (f % 60 === 0) process.stdout.write(`frame ${f}/${total}\n`);
    }
    await vp.mouse.up(); await vctx.close();
    const mp4 = path.join(outDir, "preview-1920x1080.mp4");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(frames, "%04d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", mp4]);
    fs.rmSync(frames, { recursive: true, force: true });
    console.log(mp4);
  }
  await browser.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
