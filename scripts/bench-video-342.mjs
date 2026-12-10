// EXP-342 · rejulgamento único de todos os filmes do mesmo briefing (Reels Esfera Conecta, 30 s): EXP-332, EXP-333,
// EXP-337 e EXP-343, mais a versão final do HappyWan 720p. Mesma rubrica 1–5 para todos, três juízes de famílias
// diferentes; a nota de um filme é a média dos juízes de família diferente da do modelo que o fez (nenhum modelo é
// julgado pela própria família). Pares sorteados nas duas ordens medem o viés de posição do juiz que assiste ao vídeo.
// A nota vai para cada candidato no laboratório (mean + scores.exp342); as notas antigas ficam guardadas.
//   node --env-file=.env scripts/bench-video-342.mjs [--pairs 12]
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
process.env.MEMORAVEL_DB = "postgres";

const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const BENCH = path.resolve(".runtime/video/bench");
const SHEETS = "D:/Memoravel/exp-342/folhas";
const ffmpeg = process.env.FFMPEG || "ffmpeg";
const { createLabStore, startRound } = await import("../server/lab.mjs");
const { routingPolicy } = await import("../server/ai.mjs");
const { closePool } = await import("../server/sql.mjs");
const store = createLabStore();

// ---------- candidatos: item do laboratório → arquivo ----------
const DIR332 = { "openai/gpt-6.2-astra": "openai-gpt-6-2-astra", "anthropic/claude-opus-5.5-direto": "anthropic-claude-opus-5-5-direto", "hibrido/codigo+seedance-2.5": "hibrido-codigo-seedance-2-5", "openai/gpt-6.2-sol": "openai-gpt-6-2-sol", "google/gemini-4-neon": "google-gemini-4-neon", "google/gemini-4-carbon": "google-gemini-4-carbon", "anthropic/claude-sonnet-5.5": "anthropic-claude-sonnet-5-5", "anthropic/claude-fable-5.2": "anthropic-claude-fable-5-2", "higgsfield/seedance-2.5": "higgsfield-seedance-2-5", "anthropic/claude-opus-5.5": "anthropic-claude-opus-5-5" };
const FILE333 = { "(I)": "higgsfield-seedance-2-5", "(X)": "seedance-15s-480p", "(Y)": "seedance-15s-720p", "(W)": "previa-imagens-codigo", "(Q)": "seedance-30s-480p" };
const fileOf = (item) => {
  if (item.run_id === "EXP-332") return path.join(BENCH, DIR332[item.model], "video.mp4");
  if (item.run_id === "EXP-333") { const k = Object.keys(FILE333).find((s) => item.model.endsWith(s)); return k && path.join(BENCH, FILE333[k], "video.mp4"); }
  if (item.run_id === "EXP-337") { if (/versão final/.test(item.model)) return path.join(BENCH, "happywan-30s-720p-final", "video.mp4"); const l = item.model.match(/\(([KLNRU])(?: = [A-Z])?\)$/)?.[1]; return l && path.join(BENCH, "cegos-337", `${l}.mp4`); }
  if (item.run_id === "EXP-343") return path.join(BENCH, item.output?.path || "");
  return null;
};
// Família de quem fez a parte julgável: quem escreveu o código (filmes e camadas) ou, no vídeo gerado com a camada
// escrita pelo Opus na sessão, a Anthropic também; juiz da mesma família não conta para aquele filme.
const familyOf = (model) => /gemini|google/.test(model) ? "google" : /gpt|openai/.test(model) ? "openai" : /claude|anthropic|seedance|happy-wan|magi|hibrido|codigo/.test(model) ? "anthropic" : "outro";

// A versão final do HappyWan 720p (legenda corrigida) entra como candidato do EXP-337.
const FINAL = { key: "EXP-337|reels-esfera-conecta-30s|video|alibaba/happy-wan · 30s · 720p (U) · versão final", run_id: "EXP-337", brief_id: "reels-esfera-conecta-30s", role: "video", model: "alibaba/happy-wan · 30s · 720p (U) · versão final (legenda corrigida)", provider: "higgsfield", output: { path: "happywan-30s-720p-final/video.mp4", videoSeconds: 30, notes: "camada de texto escrita pelo Claude Opus 5.5 na sessão; corrige a legenda duplicada das versões votadas" }, checks: { reusedFrom: "EXP-337 (mesmo take do U)" }, cost_usd: 3.0, seconds: 1619, status: "done", created_at: "2026-12-09T00:00:00.000Z" };
if (!(await store.item(FINAL.key))) await store.saveItem(FINAL);

const items = [];
// No EXP-343 só entra a camada (formato do voto cego do EXP-337); o filme só em código fica fora, por decisão do usuário.
for (const run of ["EXP-332", "EXP-333", "EXP-337", "EXP-343"]) for (const i of await store.items(run)) if (i.role === "video" && i.status === "done" && !(run === "EXP-343" && /filme em código/.test(i.model))) items.push(i);
const candidates = items.map((i) => ({ item: i, file: fileOf(i) })).filter((c) => c.file && fs.existsSync(c.file));
const missing = items.filter((i) => !candidates.some((c) => c.item.key === i.key)).map((i) => `${i.run_id} ${i.model}`);
// o mesmo arquivo (o I aparece no EXP-332 e no EXP-333) é julgado uma vez
const films = [...new Map(candidates.map((c) => [path.resolve(c.file), { file: c.file, family: familyOf(c.item.model), items: [] }])).values()];
for (const c of candidates) films.find((f) => path.resolve(f.file) === path.resolve(c.file)).items.push(c.item);
console.log(`${films.length} filmes (${candidates.length} candidatos); sem arquivo: ${missing.join(", ") || "nenhum"}`);

const round = await startRound(store, { id: "EXP-342", experiment: "EXP-342", title: "Vídeo · rejulgamento único de todos os filmes do Reels Esfera Conecta (mesma rubrica e juízes)", task: "video", budget_usd: 3, config: { summary: false, briefs: [{ id: "reels-esfera-conecta-30s", title: "Reels Esfera Conecta, 30 s", format: "Vídeo curto (Reels)" }], method: "rubrica 1–5 (aderência, acabamento, movimento, legibilidade, identidade, defeitos); juízes Gemini 3.5 Flash (assiste ao MP4 com som), Claude Sonnet 5.5 e GPT-6.2 Sol (folhas de contato a cada 0,5 s); nota = média dos juízes de família diferente da do autor; pares nas duas ordens medem o viés de posição" } }, { retryFailed: true });

// ---------- material comum ----------
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.resolve(".runtime/video/reels-v2/film/events.js"), "utf8"), ctx);
const narration = ctx.window.CAPTIONS.map((c) => `${c.start.toFixed(1)}–${c.end.toFixed(1)} s: ${c.text}`).join("\n");
const CRITERIA = ["aderencia", "acabamento", "movimento", "legibilidade", "identidade", "defeitos"];
const RUBRIC = `Você é diretor de criação sênior e avalia, às cegas, um Reels vertical (cerca de 30 s, PT-BR) de uma marca jurídica. Não sabe como foi feito e isso não importa: julgue só o que o público veria no celular.
Objetivo da peça: apresentar o evento Esfera Conecta (Porto Alegre, cerca de 500 convidados; temas gestão, capital, tecnologia e liderança), a tese "crescer com estratégia, não só aumentar de tamanho" e a proposta da Esfera.Legal (cuida da operação, do capital e da tecnologia, sem mexer na sociedade do escritório), terminando com a pergunta ao público.
Marca: Esfera.Legal, tom sóbrio e premium, destaque bordô; a marca não tem símbolo (um logotipo inventado é defeito).
Narração (tempos aproximados):
${narration}
Dê notas inteiras de 1 a 5, usando a escala inteira (5 = nível de agência; 3 = aceitável com problemas visíveis; 1 = não publicável):
aderencia: imagem e texto acompanham a narração, cada coisa no seu tempo, sem conteúdo inventado;
acabamento: sofisticação visual de peça profissional (composição, tipografia, cor, imagem);
movimento: ritmo, transições e movimento de câmera ou de elementos (fluido, motivado, sem saltos);
legibilidade: todo texto legível no celular (tamanho, contraste, sem cortes, sem sobreposições, sem texto duplicado);
identidade: parece da marca descrita (sóbria, premium, bordô), sem símbolo inventado;
defeitos: 5 = nenhum defeito visível; desconte artefatos, quadros quebrados, texto errado, elementos que pulam.
Retorne somente JSON: {"aderencia":n,"acabamento":n,"movimento":n,"legibilidade":n,"identidade":n,"defeitos":n,"pior_defeito":"…","melhor_acerto":"…"}`;
const SCHEMA = { type: "OBJECT", required: [...CRITERIA, "pior_defeito", "melhor_acerto"], properties: Object.fromEntries([...CRITERIA.map((c) => [c, { type: "INTEGER" }]), ["pior_defeito", { type: "STRING" }], ["melhor_acerto", { type: "STRING" }]]) };
const meanOf = (s) => Math.round((CRITERIA.reduce((n, c) => n + Number(s[c] || 0), 0) / CRITERIA.length) * 100) / 100;

// ---------- juiz que assiste: Gemini (API do Google) ----------
const G = "https://generativelanguage.googleapis.com", GKEY = process.env.GEMINI_API_KEY, GMODEL = "gemini-3.5-flash";
const uploaded = new Map();
async function upload(file) {
  if (uploaded.has(file)) return uploaded.get(file);
  const bytes = fs.readFileSync(file);
  const start = await fetch(`${G}/upload/v1beta/files`, { method: "POST", headers: { "x-goog-api-key": GKEY, "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(bytes.length), "X-Goog-Upload-Header-Content-Type": "video/mp4", "Content-Type": "application/json" }, body: JSON.stringify({ file: { display_name: "filme" } }) });
  const url = start.headers.get("x-goog-upload-url");
  if (!url) throw new Error(`upload recusado: HTTP ${start.status}`);
  let f = (await (await fetch(url, { method: "POST", headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" }, body: bytes })).json()).file;
  for (let i = 0; i < 60 && f.state !== "ACTIVE"; i++) { if (f.state === "FAILED") throw new Error("processamento do vídeo falhou"); await new Promise((r) => setTimeout(r, 3000)); f = await (await fetch(`${G}/v1beta/${f.name}`, { headers: { "x-goog-api-key": GKEY } })).json(); }
  uploaded.set(file, f);
  return f;
}
async function gemini(parts, system, schema, observe) {
  const r = await fetch(`${G}/v1beta/models/${GMODEL}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": GKEY }, signal: AbortSignal.timeout(600000), body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2 } }) });
  if (!r.ok) throw new Error(`Gemini HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const body = await r.json();
  // preço público do gemini-3.5-flash: US$ 0,30 por milhão de tokens de entrada e US$ 2,50 de saída
  const inT = body.usageMetadata?.promptTokenCount || 0, outT = body.usageMetadata?.candidatesTokenCount || 0;
  observe?.({ inputTokens: inT, outputTokens: outT, cost: (inT * 0.3 + outT * 2.5) / 1e6 });
  return JSON.parse(body.candidates[0].content.parts.map((p) => p.text).join(""));
}

// ---------- juízes de folha de contato: Claude Sonnet 5.5 e GPT-6.2 Sol (OpenRouter, roteamento com privacidade) ----------
function sheetsOf(file) {
  const id = path.relative(BENCH, file).replace(/\W+/g, "-");
  fs.mkdirSync(SHEETS, { recursive: true });
  const font = process.platform === "win32" ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : "";
  return [0, 1, 2, 3].map((k) => {
    const out = path.join(SHEETS, `${id}-${k + 1}.jpg`);
    if (!fs.existsSync(out)) execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-ss", String(k * 8), "-t", "8", "-i", file, "-vf", `fps=2,scale=270:-2,drawtext=${font}text='%{pts\\:hms\\:${k * 8}}':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6,tile=8x2`, "-frames:v", "1", "-q:v", "4", out]);
    return out;
  });
}
async function sheetJudge(model, file, observe) {
  const content = [{ type: "text", text: "Avalie este Reels. As quatro folhas mostram um quadro a cada 0,5 s (tempo no canto): segundos 0–8, 8–16, 16–24 e 24–32. Você não ouve o áudio; a narração está acima. Julgue o movimento pelo que muda entre quadros." }];
  for (const s of sheetsOf(file)) content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(s).toString("base64")}` } });
  const r = await fetch(process.env.MEMORABLE_AI_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.MEMORABLE_AI_KEY}` }, signal: AbortSignal.timeout(300000), body: JSON.stringify({ model, messages: [{ role: "system", content: RUBRIC + " Retorne somente JSON válido (formato json)." }, { role: "user", content }], response_format: { type: "json_object" }, max_tokens: 3000, usage: { include: true }, provider: routingPolicy() }) });
  if (!r.ok) throw new Error(`${model} HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const body = await r.json();
  observe?.({ inputTokens: body.usage?.prompt_tokens, outputTokens: body.usage?.completion_tokens, ...(Number.isFinite(body.usage?.cost) ? { cost: body.usage.cost } : {}) });
  return JSON.parse(String(body.choices[0].message.content).replace(/^```(?:json)?\s*/i, "").replace(/```$/, ""));
}

const JUDGES = [
  { id: "google/gemini-3.5-flash", family: "google", watch: true, run: (f, o) => upload(f.file).then((u) => gemini([{ text: "Avalie este Reels (vídeo com som)." }, { fileData: { mimeType: "video/mp4", fileUri: u.uri } }], RUBRIC, SCHEMA, o)) },
  { id: "anthropic/claude-sonnet-5.5", family: "anthropic", run: (f, o) => sheetJudge("anthropic/claude-sonnet-5.5", f.file, o) },
  { id: "openai/gpt-6.2-sol", family: "openai", run: (f, o) => sheetJudge("openai/gpt-6.2-sol", f.file, o) },
];
const filmId = (f) => path.relative(BENCH, f.file).split(path.sep).join("/");

// ---------- 1 · cada filme sozinho, pelos três juízes ----------
const scores = new Map();
for (const f of films) {
  const per = {};
  await Promise.all(JUDGES.map(async (j) => {
    const it = await round.call({ key: `solo|${filmId(f)}|${j.id}`, role: "juiz", model: j.id, briefId: "reels-esfera-conecta-30s", provider: j.watch ? "google" : "openrouter", invoke: async (o) => { const s = await j.run(f, o); return { film: filmId(f), ...s, mean: meanOf(s) }; } });
    if (it?.output) per[j.id] = it.output;
  }));
  scores.set(f, per);
  const eligible = JUDGES.filter((j) => j.family !== f.family && per[j.id]);
  console.log(`${filmId(f).padEnd(48)} ${JUDGES.map((j) => (per[j.id] ? per[j.id].mean.toFixed(2) : " —  ")).join("  ")}  → ${eligible.length ? (eligible.reduce((n, j) => n + per[j.id].mean, 0) / eligible.length).toFixed(2) : "—"}`);
}

// ---------- 2 · viés de posição: pares sorteados, nas duas ordens, pelo juiz que assiste ----------
const PAIRS = Number(opt("pairs", 12));
let seed = 342; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pairs = [];
while (pairs.length < Math.min(PAIRS, (films.length * (films.length - 1)) / 2)) {
  const a = Math.floor(rnd() * films.length), b = Math.floor(rnd() * films.length);
  if (a !== b && !pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) pairs.push([a, b]);
}
const PAIR_SCHEMA = { type: "OBJECT", required: ["melhor", "motivo"], properties: { melhor: { type: "STRING" }, motivo: { type: "STRING" } } };
let agree = 0, firstWins = 0, done = 0;
for (const [a, b] of pairs) {
  const ask = async (x, y) => {
    const it = await round.call({ key: `par|${filmId(films[x])}|${filmId(films[y])}`, role: "juiz", model: "google/gemini-3.5-flash", briefId: "reels-esfera-conecta-30s", provider: "google", invoke: async (o) => {
      const [ux, uy] = [await upload(films[x].file), await upload(films[y].file)];
      return gemini([{ text: "Versão A:" }, { fileData: { mimeType: "video/mp4", fileUri: ux.uri } }, { text: "Versão B:" }, { fileData: { mimeType: "video/mp4", fileUri: uy.uri } }, { text: 'Qual das duas versões você publicaria? Responda {"melhor":"A" ou "B","motivo":"…"}.' }], RUBRIC.split("Dê notas")[0], PAIR_SCHEMA, o);
    } });
    return it?.output?.melhor;
  };
  const ab = await ask(a, b), ba = await ask(b, a);
  if (!ab || !ba) continue;
  done++;
  if ((ab === "A") === (ba === "B")) agree++;
  firstWins += (ab === "A") + (ba === "A");
}
const bias = { pares: done, coerentes: agree, coerencia: done ? agree / done : null, primeiraVence: done ? firstWins / (2 * done) : null };
console.log(`viés de posição: ${done} pares, ${agree} coerentes nas duas ordens (${Math.round((bias.coerencia || 0) * 100)} %); a primeira versão venceu ${Math.round((bias.primeiraVence || 0) * 100)} % das vezes`);

// ---------- 3 · grava a nota única em cada candidato ----------
for (const f of films) {
  const per = scores.get(f) || {};
  const eligible = JUDGES.filter((j) => j.family !== f.family && per[j.id]);
  if (!eligible.length) continue;
  const mean = Math.round((eligible.reduce((n, j) => n + per[j.id].mean, 0) / eligible.length) * 100) / 100;
  for (const item of f.items) await store.saveItem({ ...item, mean, scores: { ...(item.scores || {}), anterior: item.mean != null ? { mean: item.mean } : undefined, exp342: { juizes: Object.fromEntries(eligible.map((j) => [j.id, per[j.id]])), excluidos: JUDGES.filter((j) => j.family === f.family).map((j) => j.id), mean } } });
}
const run = await store.run("EXP-342");
const openrouter = (await store.items("EXP-342")).filter((i) => i.provider === "openrouter").reduce((n, i) => n + (i.cost_usd || 0), 0);
await store.saveRun({ ...run, status: "done", config: { ...run.config, positionBias: bias, films: films.length, openrouter_usd: Math.round(openrouter * 1e6) / 1e6 } });
// EXP-328 (duas cenas de 11 s, outro briefing, método invalidado) sai do ranking de vídeo; continua no histórico e em Entregas.
const r328 = await store.run("EXP-308-v1");
if (r328) await store.saveRun({ ...r328, config: { ...r328.config, summary: false, summaryNote: "fora do ranking desde o EXP-342: outro briefing (2 cenas de 11 s) e método invalidado" } });
console.log(`EXP-342: US$ ${run.spent_usd.toFixed(4)} gastos · ${films.length} filmes julgados`);
await closePool();
