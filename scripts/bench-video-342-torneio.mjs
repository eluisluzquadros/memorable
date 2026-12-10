// EXP-342 · desempate (critério aprovado pelo usuário em 2026-12-09):
//   1. nota de cada juiz normalizada (z) entre os filmes: um juiz que dá 5 para tudo não pesa sozinho;
//      nota do filme = média dos z dos juízes de família diferente da do autor;
//   2. torneio todos contra todos entre os 10 melhores pelo passo 1: o juiz que assiste ao vídeo (Gemini) vê os dois
//      filmes e escolhe; cada par nas duas ordens; só conta a vitória que se repete nas duas ordens (anula o viés de
//      posição); força de cada filme por Bradley-Terry (empate = meia vitória);
//   3. empate restante: média de "defeitos" e "legibilidade" → menos problemas na checagem automática → menor custo
//      por segundo.
// Grava em cada candidato: scores.exp342 (z, posição, torneio) e mean = nota composta na escala 1–5.
//   node --env-file=.env scripts/bench-video-342-torneio.mjs [--top 10]
import fs from "node:fs";
import path from "node:path";
process.env.MEMORAVEL_DB = "postgres";
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const TOP = Number(opt("top", 10));
const BENCH = path.resolve(".runtime/video/bench");
const { createLabStore, startRound } = await import("../server/lab.mjs");
const { closePool } = await import("../server/sql.mjs");
const store = createLabStore();

// ---------- notas individuais do EXP-342 ----------
const judgeItems = (await store.items("EXP-342")).filter((i) => i.status === "done" && i.key.includes("|solo|"));
const filmOf = (i) => i.output.film;
const films = [...new Set(judgeItems.map(filmOf))];
const JUDGES = ["google/gemini-3.5-flash", "anthropic/claude-sonnet-5.5", "openai/gpt-6.2-sol"];
const FAMILY = { "google/gemini-3.5-flash": "google", "anthropic/claude-sonnet-5.5": "anthropic", "openai/gpt-6.2-sol": "openai" };
const score = (film, judge) => judgeItems.find((i) => filmOf(i) === film && i.model === judge)?.output;

// candidatos (itens "video") por arquivo, para família e custo
const candidates = [];
for (const run of ["EXP-332", "EXP-333", "EXP-337", "EXP-343"]) for (const i of await store.items(run)) if (i.role === "video" && i.scores?.exp342) candidates.push(i);
const filmOfItem = (i) => Object.keys(i.scores.exp342.juizes || {}).length ? films.find((f) => Object.values(i.scores.exp342.juizes).some((s) => s.film === f)) : null;
const byFilm = new Map(films.map((f) => [f, candidates.filter((c) => filmOfItem(c) === f)]));
const excluded = (film) => new Set(byFilm.get(film)?.[0]?.scores.exp342.excluidos || []);

// ---------- 1 · normalização por juiz ----------
const stats = Object.fromEntries(JUDGES.map((j) => {
  const v = films.map((f) => score(f, j)?.mean).filter(Number.isFinite);
  const mu = v.reduce((a, b) => a + b, 0) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / v.length);
  return [j, { mu, sd }];
}));
const zOf = (film) => {
  const ok = JUDGES.filter((j) => !excluded(film).has(j) && Number.isFinite(score(film, j)?.mean) && stats[j].sd > 0);
  return ok.length ? ok.reduce((n, j) => n + (score(film, j).mean - stats[j].mu) / stats[j].sd, 0) / ok.length : null;
};
const rawOf = (film) => { const ok = JUDGES.filter((j) => !excluded(film).has(j) && score(film, j)); return ok.reduce((n, j) => n + score(film, j).mean, 0) / ok.length; };
const quality = (film) => { const ok = JUDGES.filter((j) => !excluded(film).has(j) && score(film, j)); return ok.reduce((n, j) => n + (score(film, j).defeitos + score(film, j).legibilidade) / 2, 0) / ok.length; };
const qaProblems = (film) => { try { const t = fs.readFileSync(path.join(BENCH, path.dirname(film), "qa.txt"), "utf8"); return ((t.split("PROBLEMAS:")[1] || "").match(/^- /gm) || []).length; } catch { return 0; } };
const perSecond = (film) => { const c = byFilm.get(film)?.[0]; const s = c?.output?.videoSeconds || 30; return Number.isFinite(c?.cost_usd) ? c.cost_usd / s : Infinity; };
for (const j of JUDGES) console.log(`${j.padEnd(28)} média ${stats[j].mu.toFixed(2)} · desvio ${stats[j].sd.toFixed(2)}`);
const ranked1 = films.map((f) => ({ film: f, z: zOf(f) })).filter((x) => x.z != null).sort((a, b) => b.z - a.z);
const top = ranked1.slice(0, TOP).map((x) => x.film);
console.log(`top ${TOP} pela nota normalizada: ${top.map((f) => f.replace("/video.mp4", "")).join(", ")}`);

// ---------- 2 · torneio ----------
const round = await startRound(store, { id: "EXP-342", experiment: "EXP-342", title: "Vídeo · rejulgamento único de todos os filmes do Reels Esfera Conecta (mesma rubrica e juízes)", task: "video", budget_usd: 3.7, config: { summary: false } }, { retryFailed: true });
// Juiz que assiste: o mesmo gemini-3.5-flash do julgamento individual, pelo OpenRouter com a política de privacidade
// (a chave direta do Google está no plano gratuito: 20 chamadas por dia). Vídeos em cópia leve (540×960, ~1 Mbps):
// o Gemini analisa a 1 quadro por segundo, e a cópia cabe na requisição.
const { routingPolicy } = await import("../server/ai.mjs");
const { execFileSync } = await import("node:child_process");
const LIGHT = "D:/Memoravel/exp-342/leves";
function light(film) {
  fs.mkdirSync(LIGHT, { recursive: true });
  const out = path.join(LIGHT, film.replace(/\//g, "__"));
  if (!fs.existsSync(out)) execFileSync(process.env.FFMPEG || "ffmpeg", ["-y", "-loglevel", "error", "-i", path.join(BENCH, film), "-vf", "scale=540:-2", "-c:v", "libx264", "-preset", "veryfast", "-b:v", "900k", "-maxrate", "1200k", "-bufsize", "2M", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out]);
  return { type: "video_url", video_url: { url: `data:video/mp4;base64,${fs.readFileSync(out).toString("base64")}` } };
}
const SYSTEM = `Você é diretor de criação sênior e compara, às cegas, duas versões do mesmo Reels vertical (cerca de 30 s, PT-BR) de uma marca jurídica (Esfera.Legal: sóbria, premium, destaque bordô; a marca não tem símbolo, logotipo inventado é defeito). As duas têm a mesma narração. Assista às duas inteiras. Escolha a que você publicaria no perfil da marca, pesando nesta ordem: clareza da mensagem para quem assiste uma vez; acabamento e sofisticação visual; legibilidade de todo texto no celular (sem cortes, sobreposições ou texto duplicado); sincronia com a fala; ritmo e movimento; defeitos visíveis. Não há empate: escolha uma. Retorne JSON {"melhor":"A" ou "B","margem":"clara" ou "pequena","motivo":"uma frase"}.`;
const SCHEMA = { type: "OBJECT", required: ["melhor", "margem", "motivo"], properties: { melhor: { type: "STRING" }, margem: { type: "STRING" }, motivo: { type: "STRING" } } };
async function ask(a, b) {
  const it = await round.call({ key: `torneio|${a}|${b}`, role: "juiz", model: "google/gemini-3.5-flash", briefId: "reels-esfera-conecta-30s", provider: "openrouter", invoke: async (observe) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await fetch(process.env.MEMORABLE_AI_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.MEMORABLE_AI_KEY}` }, signal: AbortSignal.timeout(300000), body: JSON.stringify({ model: "google/gemini-3.5-flash", messages: [{ role: "system", content: SYSTEM }, { role: "user", content: [{ type: "text", text: "Versão A:" }, light(a), { type: "text", text: "Versão B:" }, light(b)] }], response_format: { type: "json_object" }, max_tokens: 2000, temperature: 0.2, usage: { include: true }, provider: routingPolicy() }) });
        if (!r.ok) throw new Error(`OpenRouter HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
        const body = await r.json();
        observe({ inputTokens: body.usage?.prompt_tokens, outputTokens: body.usage?.completion_tokens, ...(Number.isFinite(body.usage?.cost) ? { cost: body.usage.cost } : {}) });
        const out = JSON.parse(String(body.choices[0].message.content).replace(/^```(?:json)?\s*/i, "").replace(/```$/, ""));
        if (!["A", "B"].includes(out.melhor)) throw new Error(`resposta sem A ou B: ${JSON.stringify(out).slice(0, 120)}`);
        return { a, b, ...out };
      } catch (e) { if (attempt >= 3) throw e; await new Promise((r) => setTimeout(r, 4000 * attempt)); }
    }
  } });
  return it?.output?.melhor;
}
const pairs = [];
for (let i = 0; i < top.length; i++) for (let k = i + 1; k < top.length; k++) pairs.push([top[i], top[k]]);
const results = [];
const queue = [...pairs];
await Promise.all(Array.from({ length: 4 }, async () => { // 4 pares por vez
  while (queue.length) {
    const [a, b] = queue.shift();
    const ab = await ask(a, b), ba = await ask(b, a);
    if (!ab || !ba) continue;
    const winA = ab === "A" && ba === "B", winB = ab === "B" && ba === "A";
    results.push({ a, b, winner: winA ? a : winB ? b : null });
  }
}));
const consistent = results.filter((r) => r.winner).length;
console.log(`torneio: ${results.length} pares, ${consistent} com vencedor nas duas ordens, ${results.length - consistent} empates (o juiz mudou de lado com a ordem)`);

// Bradley-Terry (MM de Hunter), empate = meia vitória para cada lado; meio jogo virtual contra a média evita força zero
const strength = Object.fromEntries(top.map((f) => [f, 1]));
const rec = Object.fromEntries(top.map((f) => [f, { v: 0, e: 0, d: 0 }]));
for (const r of results) { if (r.winner) { rec[r.winner].v++; rec[r.winner === r.a ? r.b : r.a].d++; } else { rec[r.a].e++; rec[r.b].e++; } }
for (let it = 0; it < 200; it++) {
  const next = {};
  for (const f of top) {
    const wins = rec[f].v + rec[f].e / 2 + 0.5;
    let den = 1 / (strength[f] + 1);
    for (const r of results) if (r.a === f || r.b === f) { const o = r.a === f ? r.b : r.a; den += 1 / (strength[f] + strength[o]); }
    next[f] = wins / den;
  }
  const norm = Object.values(next).reduce((a, b) => a + b, 0) / top.length;
  for (const f of top) strength[f] = next[f] / norm;
}

// ---------- 3 · ranking final com desempate em cascata ----------
const key = (f) => [strength[f] ?? -1, rec[f]?.v ?? -1, quality(f), -qaProblems(f), -perSecond(f)];
const cmp = (x, y) => { const a = key(x), b = key(y); for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return b[i] - a[i]; return 0; };
// fora do top 10: nota normalizada e, no empate, a mesma cascata (defeitos+legibilidade → checagem → custo por segundo)
const restKey = (f) => [zOf(f), quality(f), -qaProblems(f), -perSecond(f)];
const restCmp = (x, y) => { const a = restKey(x), b = restKey(y); for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return b[i] - a[i]; return 0; };
const final = [...[...top].sort(cmp), ...ranked1.slice(TOP).map((x) => x.film).sort(restCmp)];
const rawAll = final.map(rawOf), mu = rawAll.reduce((a, b) => a + b, 0) / rawAll.length, sd = Math.sqrt(rawAll.reduce((a, b) => a + (b - mu) ** 2, 0) / rawAll.length);
console.log("\nposição · filme · força BT · V/E/D · z · nota composta (1–5)");
for (const [n, f] of final.entries()) {
  const z = zOf(f), composite = Math.round(Math.min(5, Math.max(1, mu + z * sd)) * 100) / 100;
  for (const item of byFilm.get(f) || []) await store.saveItem({ ...item, mean: composite, scores: { ...item.scores, exp342: { ...item.scores.exp342, notaBruta: Math.round(rawOf(f) * 100) / 100, z: Math.round(z * 1000) / 1000, posicao: n + 1, torneio: rec[f] ? { forca: Math.round(strength[f] * 1000) / 1000, vitorias: rec[f].v, empates: rec[f].e, derrotas: rec[f].d } : null } } });
  console.log(`${String(n + 1).padStart(2)} · ${f.replace("/video.mp4", "").padEnd(44)} ${rec[f] ? `${strength[f].toFixed(2).padStart(5)} · ${rec[f].v}/${rec[f].e}/${rec[f].d}` : "   —  ·   —  "} · ${z.toFixed(2).padStart(5)} · ${composite.toFixed(2)}`);
}
const run = await store.run("EXP-342");
const openrouter = (await store.items("EXP-342")).filter((i) => i.provider === "openrouter").reduce((n, i) => n + (i.cost_usd || 0), 0);
await store.saveRun({ ...run, status: "done", config: { ...run.config, openrouter_usd: Math.round(openrouter * 1e6) / 1e6, tournament: { top: TOP, pares: results.length, consistentes: consistent, regra: "z por juiz → torneio todos contra todos no top 10 (vitória só nas duas ordens, Bradley-Terry) → defeitos+legibilidade → checagem automática → custo por segundo" }, ranking: final } });
console.log(`\nEXP-342: US$ ${run.spent_usd.toFixed(4)} gastos`);
await closePool();
