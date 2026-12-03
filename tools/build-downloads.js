#!/usr/bin/env node
// Builds the two player-facing zips of Coin Cascade from the public web build at the repo root.
//
//   node tools/build-downloads.js
//
// dist/itch/coin-cascade-itch-v<version>.zip
//   The public web build exactly as it is on GitHub Pages (index.html at the root, lib/, icons, manifest,
//   service worker). Upload it to itch as an HTML5 game. Cloud save stays in.
//
// dist/download/coin-cascade-v<version>.zip
//   One self-contained "Coin Cascade.html" that plays offline from the player's computer with a double-click.
//   Browsers refuse to load the separate lib/ files from a file:// page, so the 3D and physics libraries
//   and the two fonts are packed inside the page (base64), and the page loads them from there. Analytics,
//   the app manifest and the online font links are left out; without the manifest the game knows it's a
//   standalone copy (no service worker, no install button, and cloud save explains it works on the website).

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const fontsDir = path.join(__dirname, "portal-fonts");
const src = fs.readFileSync(path.join(root, "index.html"), "utf8");
const version = (src.match(/const VERSION = "([0-9.]+)"/) || [])[1];
if (!version) throw new Error("VERSION not found in index.html");
const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
if (!sw.includes(`'cc-v${version}'`)) throw new Error(`sw.js CACHE is not cc-v${version}: bump it so returning players get the new build`);

function zipDir(dir, zip) {
  fs.mkdirSync(path.dirname(zip), { recursive: true });
  fs.rmSync(zip, { force: true });
  execFileSync("zip", ["-r", "-X", "-q", zip, "."], { cwd: dir });
  return fs.statSync(zip).size;
}
function replaceOnce(html, from, to) {
  const n = html.split(from).length - 1;
  if (n !== 1) throw new Error(`expected exactly one "${String(from).slice(0, 60)}", found ${n}`);
  return html.replace(from, to);
}
function strip(html, re) {
  const next = html.replace(re, "");
  if (next === html) throw new Error("expected tag not found: " + re);
  return next;
}

// ---- itch: the public build as-is ----
function buildItch() {
  const dir = path.join(root, "dist", "itch", "files");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "lib"), { recursive: true });
  const files = ["index.html", "sw.js", "manifest.json", "favicon.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "preview.png", "LICENSE"];
  for (const f of files) fs.copyFileSync(path.join(root, f), path.join(dir, f));
  for (const f of fs.readdirSync(path.join(root, "lib"))) fs.copyFileSync(path.join(root, "lib", f), path.join(dir, "lib", f));
  const zip = path.join(root, "dist", "itch", `coin-cascade-itch-v${version}.zip`);
  return { zip, bytes: zipDir(dir, zip) };
}

// ---- download: one self-contained page ----
function buildDownload() {
  let html = src;
  html = strip(html, /<link rel="manifest"[^>]*>\n?/);
  html = strip(html, /<script data-goatcounter[\s\S]*?<\/script>\n?/);
  html = strip(html, /<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">\n?/);
  html = strip(html, /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^"]*">\n?/);
  const b64 = f => fs.readFileSync(f).toString("base64");
  const fontCss = `<style>
@font-face { font-family: "Press Start 2P"; font-style: normal; font-weight: 400; font-display: swap; src: url(data:font/woff2;base64,${b64(path.join(fontsDir, "press-start-2p-latin.woff2"))}) format("woff2"); }
@font-face { font-family: "VT323"; font-style: normal; font-weight: 400; font-display: swap; src: url(data:font/woff2;base64,${b64(path.join(fontsDir, "vt323-latin.woff2"))}) format("woff2"); }
</style>
`;
  html = replaceOnce(html, "<style>", fontCss + "<style>");
  // the libraries, packed in the page; the loader tries them first
  const libs = ["three.module.js", "rapier.es.js"].map(f => `<script type="text/plain" id="cc-lib-${f}">${b64(path.join(root, "lib", f))}</script>`).join("\n");
  html = replaceOnce(html, '<script type="module">', libs + '\n<script type="module">');
  const helper = `// this copy carries its libraries inside the page (see tools/build-downloads.js)
const embedded = f => { const el = document.getElementById("cc-lib-" + f); if (!el) return [];
  const bin = atob(el.textContent.trim()), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return [URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }))]; };
`;
  html = replaceOnce(html, 'setLoad("Loading the 3D engine…", 0);', helper + 'setLoad("Loading the 3D engine…", 0);');
  html = replaceOnce(html, '...local("three.module.js")', '...embedded("three.module.js"), ...local("three.module.js")');
  html = replaceOnce(html, '...local("rapier.es.js")', '...embedded("rapier.es.js"), ...local("rapier.es.js")');
  for (const bad of ["data-goatcounter", "gc.zgo.at", "fonts.googleapis.com", '<link rel="manifest"']) if (html.includes(bad)) throw new Error("download build still has " + bad);

  const dir = path.join(root, "dist", "download", "files");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Coin Cascade.html"), html);
  fs.writeFileSync(path.join(dir, "README.txt"), `Coin Cascade v${version}

How to play: open "Coin Cascade.html" in Chrome, Edge, Firefox or Safari (double-click it). No internet needed.

Your progress is saved in that browser, for this file. Keep the file where it is, or use EXPORT SAVE on the title
screen to back it up and IMPORT SAVE to load it into another copy or the online version.

Cloud save (Google sign-in) only works in the online version and the installed app.

Fonts: Press Start 2P and VT323, SIL Open Font License (see the OFL files). Coin Cascade: see LICENSE.
`);
  for (const f of ["OFL-PressStart2P.txt", "OFL-VT323.txt"]) fs.copyFileSync(path.join(fontsDir, f), path.join(dir, f));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(dir, "LICENSE.txt"));
  const zip = path.join(root, "dist", "download", `coin-cascade-v${version}.zip`);
  return { zip, bytes: zipDir(dir, zip) };
}

const itch = buildItch(), dl = buildDownload();
const mb = b => (b / 1048576).toFixed(1) + " MB";
console.log(`itch:     ${path.relative(root, itch.zip)} (${mb(itch.bytes)})`);
console.log(`download: ${path.relative(root, dl.zip)} (${mb(dl.bytes)})`);
