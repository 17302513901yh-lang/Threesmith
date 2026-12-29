// Draws docs/assets/games.jpg: the two game examples as they render, right after Space, with what Threesmith measured.
// node scripts/games-picture.mjs   (needs `npm run build` and Chromium)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dirname, "..");
const { findChromium, WEBGL_ARGS } = await import("../dist/check/browser.js");
const { serveStatic } = await import("../dist/check/server.js");

function json(args) {
  let text;
  try {
    text = execFileSync("node", [join(repo, "dist/cli.js"), ...args, "--root", ".", "--json"], { cwd: repo, encoding: "utf8", timeout: 120_000 });
  } catch (e) {
    text = String(e.stdout ?? ""); // exit 1: it found problems
  }
  return JSON.parse(text);
}

function measure(name) {
  const page = `examples/${name}`;
  const feel = json(["feel", page, "Space"]).report;
  const look = json(["reference", page, "examples/game-mistakes/reference.jpg", "--no-save"]).report;
  const sweep = json(["play", page, "--sweep", "30,60,120", "--step", '{"type":"hold","key":"KeyD","ms":1000}', "--watch", "$('Runner').position.x"]);
  const at = sweep.differs[0];
  return [
    ["reacts after", `${Math.round(feel.responseMs)} ms`],
    ["sound", feel.sound ? "yes" : "none"],
    ["at 30 / 60 / 120 fps", at ? at.values.map((v) => (Math.round(v * 10) / 10).toString()).join(" / ") : "the same"],
    ["like the picture", `${look.score}/100`],
  ];
}

const server = await serveStatic(repo);
const browser = await chromium.launch({ executablePath: findChromium(), args: WEBGL_ARGS });
const shots = [];
for (const name of ["game-mistakes", "game-mistakes-fixed"]) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${server.url}/examples/${name}/index.html`);
  await page.waitForTimeout(800);
  await page.keyboard.press("Space");
  await page.waitForTimeout(60);
  shots.push({ png: (await page.screenshot()).toString("base64"), rows: measure(name) });
}
const card = (s, title, tone) => `<figure class="${tone}"><img src="data:image/png;base64,${s.png}"><figcaption><b>${title}</b><dl>${s.rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl></figcaption></figure>`;
const logo = readFileSync(join(repo, "docs/logo.svg")).toString("base64");
const page = await browser.newPage({ viewport: { width: 1280, height: 540 }, deviceScaleFactor: 1.5 });
await page.setContent(`<style>
*{box-sizing:border-box;margin:0}body{background:#faf8f3;color:#23212b;font:15px "DejaVu Sans",system-ui,sans-serif;padding:28px}
header{display:flex;align-items:center;gap:12px;font-size:20px;font-weight:700;margin-bottom:20px}header img{width:32px}header span{font-weight:400;color:#6d6873;font-size:15px}
main{display:grid;grid-template-columns:1fr 1fr;gap:24px}figure{border:1px solid #ddd4c8;border-radius:14px;overflow:hidden;background:#fff}figure>img{width:100%;display:block}
figcaption{padding:14px 18px 16px}dl{display:grid;grid-template-columns:.8fr .5fr 1.3fr 1fr;gap:12px;margin-top:10px}dt{color:#6d6873;font-size:11px}dd{margin:3px 0 0;font-weight:700;font-size:15px}
.bad dd{color:#b6402a}.good dd{color:#23734f}</style>
<header><img src="data:image/svg+xml;base64,${logo}">Both get 100/100 in the code review. <span>Only one is good to play.</span></header>
<main>${card(shots[0], "As written", "bad")}${card(shots[1], "After the fixes Threesmith named", "good")}</main>`);
await page.screenshot({ path: join(repo, "docs/assets/games.jpg"), type: "jpeg", quality: 88, fullPage: true });
await browser.close();
await server.close();
console.log(shots.map((s) => s.rows.map((r) => r.join(" ")).join(", ")).join("\n"));
