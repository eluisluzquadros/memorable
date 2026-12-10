// Render local do Estúdio de Reels: pega os trabalhos na fila ("na-fila-render"), baixa o que o estúdio produziu,
// monta a filmagem no tempo de cada plano, renderiza a camada (render-film.mjs), confere (qa-video.mjs) e devolve o
// MP4 ao estúdio. Enquanto não há worker na nuvem, roda no computador da equipe.
//   node --env-file=.env scripts/studio-render.mjs [--job <id>] [--out D:/Memoravel/estudio]
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
process.env.MEMORAVEL_DB = "postgres";
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(opt("out", "D:/Memoravel/estudio"));
const ffmpeg = process.env.FFMPEG || "ffmpeg", ffprobe = process.env.FFPROBE || "ffprobe";
const FPS = 24, W = 1080, H = 1920;
const { createStudioStore, STUDIO_BUCKET } = await import("../server/studio.mjs");
const { createStorage } = await import("../server/deliveries.mjs");
const { closePool } = await import("../server/sql.mjs");
const store = createStudioStore(), storage = createStorage({ bucket: STUDIO_BUCKET });
const run = (bin, args) => execFileSync(bin, ["-y", "-loglevel", "error", ...args]);
const seconds = (file) => Number(execFileSync(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim());

async function render(job) {
  const s = job.state, dir = path.join(OUT, job.id), frames = path.join(dir, "frames");
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  const get = async (p, name) => { const f = path.join(dir, name); fs.writeFileSync(f, await storage.download(p)); return f; };
  console.log(`${job.id} · ${s.title} · ${s.shots.length} planos · ${s.timeline.duration.toFixed(2)} s`);
  const narration = await get(s.narration.path, "narracao.wav");
  const segments = [];
  for (const shot of s.shots) {
    const dur = shot.end - shot.start, seg = path.join(dir, `${shot.id}-seg.mp4`);
    const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},format=yuv420p`;
    if (shot.clip?.path) {
      const clip = await get(shot.clip.path, `${shot.id}.mp4`);
      const have = seconds(clip);
      // até 12% mais longo, o plano é esticado; além disso, segura o último quadro (esticar mais cria fantasma)
      const stretch = have < dur && dur / have <= 1.12 ? `setpts=${(dur / have).toFixed(4)}*PTS,` : "";
      const hold = have * (stretch ? dur / have : 1) < dur ? `,tpad=stop_mode=clone:stop_duration=${(dur - have).toFixed(3)}` : "";
      run(ffmpeg, ["-i", clip, "-an", "-vf", `${stretch}${cover}${hold}`, "-t", dur.toFixed(3), "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", seg]);
    } else {
      // rota "imagens animadas em código": aproximação lenta sobre a imagem aprovada
      const img = await get(shot.image.path, `${shot.id}.${shot.image.mime === "image/jpeg" ? "jpg" : "png"}`);
      const n = Math.round(dur * FPS);
      run(ffmpeg, ["-loop", "1", "-i", img, "-vf", `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='1+0.06*on/${n}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${n}:s=${W}x${H}:fps=${FPS},format=yuv420p`, "-t", dur.toFixed(3), "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", seg]);
    }
    segments.push(seg);
  }
  const list = path.join(dir, "segmentos.txt");
  fs.writeFileSync(list, segments.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"));
  const footage = path.join(dir, "filmagem.mp4");
  run(ffmpeg, ["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", footage]);
  run(ffmpeg, ["-i", footage, "-vf", `fps=${FPS}`, "-q:v", "3", path.join(frames, "%04d.jpg")]);
  const count = fs.readdirSync(frames).length;
  fs.writeFileSync(path.join(dir, "events.js"), `window.WORDS = ${JSON.stringify(s.timeline.words)};\nwindow.CAPTIONS = ${JSON.stringify(s.timeline.captions)};\n`);
  fs.writeFileSync(path.join(dir, "footage.js"), `(function () {
  var FPS = ${FPS}, FRAMES = ${count}, DIR = "frames/";
  var img = document.createElement("img");
  img.id = "footage";
  img.style.cssText = "position:absolute;left:0;top:0;width:${W}px;height:${H}px;object-fit:cover;z-index:0";
  function mount() { if (!img.isConnected && document.body) document.body.insertBefore(img, document.body.firstChild); }
  if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);
  window.footage = async function (t) {
    mount();
    var base = window.__mbBase != null ? window.__mbBase : t;
    var i = Math.min(FRAMES, Math.max(1, Math.floor(base * FPS + 1e-6) + 1));
    var src = DIR + String(i).padStart(4, "0") + ".jpg";
    if (img.getAttribute("src") !== src) { img.setAttribute("src", src); try { await img.decode(); } catch (e) {} }
  };
})();
`);
  await get(s.layer.path, "index.html");
  const out = path.join(dir, "reels.mp4");
  const r = spawnSync(process.execPath, ["scripts/render-film.mjs", path.join(dir, "index.html"), out, "--blur", "4", "--audio", narration], { encoding: "utf8", env: { ...process.env, FFMPEG: ffmpeg }, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`o render falhou: ${(r.stderr || r.stdout || "").split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300)}`);
  const cuts = s.shots.slice(1).map((x) => x.start.toFixed(2)).join(",");
  const qa = spawnSync(process.execPath, ["scripts/qa-video.mjs", out, "--sheet", path.join(dir, "folha.jpg"), ...(cuts ? ["--expect-cuts", cuts] : [])], { encoding: "utf8", env: { ...process.env, FFMPEG: ffmpeg } });
  const problems = ((qa.stdout || "").split("PROBLEMAS:")[1] || "").split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean);
  const loud = (qa.stdout || "").match(/loudness: ([^\n]+)/)?.[1] || "";
  return { out, qa: problems.length ? `${problems.length} aviso(s): ${problems.join("; ").slice(0, 400)}` : `sem problemas${loud ? ` · ${loud}` : ""}` };
}

const jobs = opt("job") ? [await store.get(opt("job"))].filter(Boolean) : await store.queued();
if (!jobs.length) console.log("Nenhum trabalho na fila de render.");
for (const job of jobs) {
  try {
    const { out, qa } = await render(job);
    const file = `${job.user_id}/${job.id}/reels-${Date.now()}.mp4`;
    await storage.upload(file, fs.readFileSync(out), "video/mp4");
    const fresh = await store.get(job.id);
    fresh.status = "pronto";
    fresh.state.render = { status: "pronto", path: file, qa, at: new Date().toISOString() };
    fresh.state.steps.render = { status: "pronto", at: new Date().toISOString() };
    await store.save(fresh);
    console.log(`pronto: ${out} · checagem: ${qa}`);
  } catch (e) {
    const fresh = await store.get(job.id);
    fresh.status = "erro-render";
    fresh.state.render = { status: "erro", error: e.message, at: new Date().toISOString() };
    fresh.state.steps.render = { status: "erro", error: e.message, at: new Date().toISOString() };
    await store.save(fresh);
    console.error(`${job.id}: ${e.message}`);
  }
}
await closePool();
