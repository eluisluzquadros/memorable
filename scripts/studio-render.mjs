// Render local do Estúdio de Reels: pega os trabalhos na fila ("na-fila-render"), baixa o que o estúdio produziu,
// monta a filmagem no tempo de cada plano, renderiza a camada (render-film.mjs), confere (qa-video.mjs) e devolve o
// MP4 ao estúdio. Enquanto não há worker na nuvem, roda no computador da equipe.
// Revisão da camada antes de entregar (custo nos créditos da conta, como as outras etapas):
//   1. medidor de texto (textcheck.mjs) na página com a filmagem: tamanho, contraste, área segura, legenda, texto
//      duplicado e sobreposto; havendo falha, o LLM da camada corrige só isso e mede de novo;
//   2. render + QA; um modelo de visão (REVIEW_MODEL) olha a folha do vídeo final e a da filmagem sozinha e separa o
//      que é da camada (corrige e renderiza de novo) do que já veio na filmagem (avisa: refazer o plano).
//   No máximo MAX_FIXES correções de camada por trabalho, e nenhuma que leve a revisão além de --teto-usd.
//   node --env-file=.env scripts/studio-render.mjs [--job <id>] [--out D:/Memoravel/estudio] [--sem-revisao] [--teto-usd 0.5]
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
process.env.MEMORAVEL_DB = "postgres";
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(opt("out", "D:/Memoravel/estudio"));
const ffmpeg = process.env.FFMPEG || "ffmpeg", ffprobe = process.env.FFPROBE || "ffprobe";
const FPS = 24, W = 1080, H = 1920;
const { createStudioStore, STUDIO_BUCKET, REVIEW_SYSTEM, LAYER_FIX_SYSTEM } = await import("../server/studio.mjs");
const { REVIEW_MODEL, LAYER_FIX_USD } = await import("../src/studio-plan.mjs");
const { serverModel } = await import("../server/ai.mjs");
const { createObservability } = await import("../server/observability.mjs");
const { createStorage } = await import("../server/deliveries.mjs");
const { closePool } = await import("../server/sql.mjs");
const store = createStudioStore(), storage = createStorage({ bucket: STUDIO_BUCKET });
const observability = createObservability(path.resolve(".runtime"));
const REVIEW = !process.argv.includes("--sem-revisao"), MAX_FIXES = 2, CAP_USD = Number(opt("teto-usd", 0.5));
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
  const page = path.join(dir, "index.html");
  fs.writeFileSync(page, await storage.download(s.layer.path));
  const review = { rodadas: [], correcoes: 0, custoUsd: 0 };
  const ai = (name) => observability.instrument(serverModel(name), { owner: job.user_id, route: "/api/estudio", provider: "server", runTag: "estudio", workspace: job.workspace });
  const call = async (name, system, data) => { let usage = {}; const out = await ai(name)(system, data, (u) => { usage = { ...usage, ...u }; }); review.custoUsd += usage.cost || 0; return out; };
  const roteiro = s.shots.map((x) => ({ plano: x.n, inicio: x.start, fim: x.end, fala: x.speech, direcao: x.visual, grafismo: x.graphics || undefined }));
  // O LLM da camada corrige a página a partir da lista de problemas; a página nova sobe para o estúdio.
  const canFix = () => review.correcoes < MAX_FIXES && review.custoUsd + LAYER_FIX_USD <= CAP_USD;
  const fix = async (problemas) => {
    const out = await call(s.routes.layer, LAYER_FIX_SYSTEM, { pagina: fs.readFileSync(page, "utf8"), problemas, roteiro, legendas: s.timeline.captions, duracaoSegundos: s.timeline.duration });
    const html = String(out?.html || "");
    if (!/__seek/.test(html) || !/footage\.js/.test(html) || !/events\.js/.test(html)) throw new Error("a correção da camada veio sem o contrato (__seek, events.js, footage.js)");
    fs.writeFileSync(page, html);
    const file = `${job.user_id}/${job.id}/camada-${Date.now()}.html`;
    await storage.upload(file, Buffer.from(html, "utf8"), "text/html");
    s.layer = { ...s.layer, path: file, fixedBy: s.routes.layer };
    review.correcoes++;
    return (Array.isArray(out?.mudancas) ? out.mudancas : []).map(String).slice(0, 12);
  };
  // 1. medidor de texto: só as regras de nível "falha"
  const measure = (n) => {
    const r = spawnSync(process.execPath, ["scripts/textcheck.mjs", page, "--every", "0.5", "--out", path.join(dir, "textcheck"), "--nome", `rodada-${n}`], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    const file = path.join(dir, "textcheck", `rodada-${n}`, "resumo.json");
    if (r.status !== 0 || !fs.existsSync(file)) throw new Error(`o medidor de texto falhou: ${(r.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 300)}`);
    const sum = JSON.parse(fs.readFileSync(file, "utf8"));
    const out = Object.entries(sum.regras).filter(([, c]) => c.nivel === "falha" && c.ocorrencias).map(([regra, c]) => `${regra} — ${c.descricao}: ${c.ocorrencias} instante(s); ${c.exemplos.map((e) => `"${e.texto}" em ${e.t} s`).join("; ")}${c.pior ? `; pior valor ${c.pior.valor}` : ""}`);
    if (sum.errosDaPagina) out.push(`a página teve ${sum.errosDaPagina} erro(s) de JavaScript`);
    return out;
  };
  // Erro na revisão não segura a entrega: fica registrado e o vídeo sai com a última camada válida.
  const softly = async (step, fn) => { try { await fn(); } catch (e) { review.erro = `${step}: ${e.message}`.slice(0, 300); console.error(`revisão (${step}): ${e.message}`); } };
  if (REVIEW) await softly("medidor", async () => { for (let n = 0; ; n++) {
    const falhas = measure(n);
    review.rodadas.push({ etapa: "medidor", rodada: n, falhas });
    console.log(`medidor de texto, rodada ${n}: ${falhas.length ? falhas.length + " regra(s) com falha" : "sem falhas"}`);
    if (!falhas.length || !canFix()) break;
    const mudancas = await fix(falhas.map((f) => ({ origem: "medidor", problema: f })));
    review.rodadas.push({ etapa: "correcao", mudancas });
  } });
  const out = path.join(dir, "reels.mp4");
  const cuts = s.shots.slice(1).map((x) => x.start.toFixed(2)).join(",");
  const renderAndCheck = () => {
    const r = spawnSync(process.execPath, ["scripts/render-film.mjs", page, out, "--blur", "4", "--audio", narration], { encoding: "utf8", env: { ...process.env, FFMPEG: ffmpeg }, maxBuffer: 32 * 1024 * 1024 });
    if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`o render falhou: ${(r.stderr || r.stdout || "").split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300)}`);
    const qa = spawnSync(process.execPath, ["scripts/qa-video.mjs", out, "--sheet", path.join(dir, "folha.jpg"), ...(cuts ? ["--expect-cuts", cuts] : [])], { encoding: "utf8", env: { ...process.env, FFMPEG: ffmpeg } });
    const problems = ((qa.stdout || "").split("PROBLEMAS:")[1] || "").split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean);
    const loud = (qa.stdout || "").match(/loudness: ([^\n]+)/)?.[1] || "";
    return problems.length ? `${problems.length} aviso(s): ${problems.join("; ").slice(0, 400)}` : `sem problemas${loud ? ` · ${loud}` : ""}`;
  };
  // 2. revisão de visão: folha do vídeo final e da filmagem sozinha, quadros a cada 0,5 s
  const sheet = (video, file) => {
    const n = Math.max(1, Math.floor(seconds(video) / 0.5)), cols = 6, rows = Math.ceil(n / cols);
    const font = process.platform === "win32" ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : "";
    run(ffmpeg, ["-i", video, "-vf", `fps=2,scale=270:-2,drawtext=${font}text='%{pts\\:hms}':x=6:y=6:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.6,tile=${cols}x${rows}:padding=4:color=0x777777`, "-frames:v", "1", "-q:v", "3", file]);
    return { mimeType: "image/jpeg", data: fs.readFileSync(file).toString("base64") };
  };
  const look = async (medidor) => {
    const final = sheet(out, path.join(dir, "revisao-final.jpg")), raw = sheet(footage, path.join(dir, "revisao-filmagem.jpg"));
    const r = await call(REVIEW_MODEL, REVIEW_SYSTEM, { roteiro, medidor, __images: [final, raw] });
    const problemas = (Array.isArray(r?.problemas) ? r.problemas : []).map((p) => ({ origem: p.origem === "filmagem" ? "filmagem" : "camada", instante: String(p.instante || ""), texto: String(p.texto || ""), problema: String(p.problema || ""), correcao: String(p.correcao || "") }));
    review.rodadas.push({ etapa: "visao", problemas });
    console.log(`revisão de visão: ${problemas.length ? problemas.map((p) => `[${p.origem}] ${p.instante} ${p.problema}`).join(" · ") : "aprovado"}`);
    return problemas;
  };
  let qa = renderAndCheck();
  if (REVIEW) {
    const restantes = review.rodadas.filter((r) => r.etapa === "medidor").at(-1)?.falhas || [];
    let problemas = [];
    await softly("visão", async () => {
      problemas = await look(restantes);
      if (problemas.some((p) => p.origem === "camada") && canFix()) {
        const before = fs.readFileSync(page, "utf8"), layerBefore = s.layer;
        try {
          review.rodadas.push({ etapa: "correcao", mudancas: await fix(problemas.filter((p) => p.origem === "camada")) });
          const falhas = measure("final");
          review.rodadas.push({ etapa: "medidor", rodada: "final", falhas });
          qa = renderAndCheck();
          problemas = await look(falhas);
        } catch (e) { fs.writeFileSync(page, before); s.layer = layerBefore; qa = renderAndCheck(); throw e; } // volta à camada que já renderizou
      }
    });
    review.camada = problemas.filter((p) => p.origem === "camada");
    review.filmagem = problemas.filter((p) => p.origem === "filmagem");
    review.medidor = review.rodadas.filter((r) => r.etapa === "medidor").at(-1)?.falhas || [];
    review.aprovado = !problemas.length && !review.medidor.length;
    review.custoUsd = Math.round(review.custoUsd * 1e4) / 1e4;
  }
  return { out, qa, review: REVIEW ? review : null, layer: s.layer };
}

const jobs = opt("job") ? [await store.get(opt("job"))].filter(Boolean) : await store.queued();
if (!jobs.length) console.log("Nenhum trabalho na fila de render.");
for (const job of jobs) {
  try {
    const { out, qa, review, layer } = await render(job);
    const file = `${job.user_id}/${job.id}/reels-${Date.now()}.mp4`;
    await storage.upload(file, fs.readFileSync(out), "video/mp4");
    const fresh = await store.get(job.id);
    fresh.status = "pronto";
    fresh.state.render = { status: "pronto", path: file, qa, review, at: new Date().toISOString() };
    fresh.state.layer = layer; // a camada corrigida na revisão passa a ser a do trabalho
    if (review) fresh.state.spent = { ...(fresh.state.spent || {}), revisao: Math.round(((fresh.state.spent?.revisao || 0) + review.custoUsd) * 1e4) / 1e4 };
    fresh.state.steps.render = { status: "pronto", at: new Date().toISOString() };
    await store.save(fresh);
    console.log(`pronto: ${out} · checagem: ${qa}${review ? ` · revisão: ${review.aprovado ? "aprovado" : `${review.camada.length} na camada, ${review.filmagem.length} na filmagem, ${review.medidor.length} do medidor`} · ${review.correcoes} correção(ões) · US$ ${review.custoUsd}` : ""}`);
  } catch (e) {
    const fresh = await store.get(job.id);
    fresh.status = "erro-render";
    fresh.state.render = { status: "erro", error: e.message, at: new Date().toISOString() };
    fresh.state.steps.render = { status: "erro", error: e.message, at: new Date().toISOString() };
    await store.save(fresh);
    console.error(`${job.id}: ${e.message}`);
  }
}
await observability.flush(); // o registro de custo termina (com novas tentativas) antes de fechar o banco
await closePool();
