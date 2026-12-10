// Publica na área "Entregas" da conta demo mktmemoravel (workspace "Escritório de advocacia") tudo o que o benchmark
// de vídeo gerou, sem gerar nada de novo: etapas, imagens de referência, vídeos de cada candidato, testes cegos (por
// letra, com gabarito), testes de voz e as peças do EXP-339. Os números das tabelas vêm do laboratório.
// Vídeos e imagens sobem como cópias web (H.264 ≤ 4 Mbps, JPEG ≤ 1600 px, áudio AAC), feitas uma vez em
// D:/Memoravel/entregas-web; os originais não mudam. Idempotente: reenviar sobrescreve os mesmos caminhos.
//   node --env-file=.env scripts/deliveries-publish.mjs
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
process.env.MEMORAVEL_DB = "postgres";
const { createDeliveryStore, createStorage } = await import("../server/deliveries.mjs");
const { openDb, closePool } = await import("../server/sql.mjs");

const RV = "D:/Memoravel/runtime-video", WEB = "D:/Memoravel/entregas-web", ffmpeg = process.env.FFMPEG || "ffmpeg";
const EMAIL = "mktmemoravel@gmail.com", WORKSPACE_NAME = "Escritório de advocacia";
const db = openDb(undefined, "");
const user = await db.get("SELECT id FROM users WHERE email=?", EMAIL);
if (!user) throw new Error(`Conta ${EMAIL} não encontrada.`);
const state = await db.get("SELECT document FROM account_state WHERE user_id=?", user.id);
const doc = typeof state.document === "string" ? JSON.parse(state.document) : state.document;
const workspace = doc.workspaces.find((w) => w.name === WORKSPACE_NAME && !w.archived)?.id;
if (!workspace) throw new Error(`Workspace "${WORKSPACE_NAME}" não encontrado.`);
const storage = createStorage(), store = createDeliveryStore();

// ---------- cópias web + envio (uma vez por chave) ----------
const sent = new Map();
// Already in the bucket (path → bytes), so a rerun after a network drop only sends what is missing.
const MANIFEST = path.join(WEB, ".enviados.json");
const uploaded = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : {};
function webCopy(src, key) {
  const ext = path.extname(src).toLowerCase();
  const kind = ext === ".mp4" ? "video" : ext === ".wav" ? "audio" : "image";
  const out = path.join(WEB, key + (kind === "video" ? ".mp4" : kind === "audio" ? ".m4a" : ".jpg"));
  if (!fs.existsSync(out)) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const args = kind === "video"
      ? ["-i", src, "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-maxrate", "4M", "-bufsize", "8M", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
      : kind === "audio" ? ["-i", src, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
      : ["-i", src, "-vf", "scale='min(1600,iw)':-2", "-q:v", "4"];
    execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...args, out]);
    console.log(`cópia web ${key} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
  }
  return { out, mime: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mp4" : "image/jpeg", ext: path.extname(out) };
}
async function file(src, key, meta) {
  if (!sent.has(key)) {
    const { out, mime, ext } = webCopy(src, key);
    const p = `${user.id}/${key}${ext}`;
    const bytes = fs.statSync(out).size;
    if (uploaded[p] !== bytes) for (let attempt = 1; ; attempt++) { // the network drops now and then on large files: try again
      try { await storage.upload(p, fs.readFileSync(out), mime); uploaded[p] = bytes; fs.writeFileSync(MANIFEST, JSON.stringify(uploaded, null, 1)); break; }
      catch (e) { if (attempt >= 6) throw e; console.log(`nova tentativa ${attempt} para ${key}: ${e.cause?.code || e.message}`); await new Promise((r) => setTimeout(r, 3000 * attempt)); }
    }
    sent.set(key, { path: p, mime });
  }
  return { ...sent.get(key), ...meta };
}

// ---------- custos por candidato (laboratório) ----------
const r332 = JSON.parse(fs.readFileSync(`${RV}/bench/resultado.json`, "utf8"));
const cost332 = (m) => ({ "higgsfield/seedance-2.5": 15, "hibrido/codigo+seedance-2.5": 0, "anthropic/claude-opus-5.5-direto": 0 })[m] ?? r332.find((x) => x.model === m)?.cost_usd ?? null;
const DIR2MODEL = (d) => ({ "openai-gpt-6-2-astra": "openai/gpt-6.2-astra", "anthropic-claude-opus-5-5-direto": "anthropic/claude-opus-5.5-direto", "hibrido-codigo-seedance-2-5": "hibrido/codigo+seedance-2.5", "openai-gpt-6-2-sol": "openai/gpt-6.2-sol", "google-gemini-4-neon": "google/gemini-4-neon", "google-gemini-4-carbon": "google/gemini-4-carbon", "anthropic-claude-sonnet-5-5": "anthropic/claude-sonnet-5.5", "anthropic-claude-fable-5-2": "anthropic/claude-fable-5.2", "higgsfield-seedance-2-5": "higgsfield/seedance-2.5", "anthropic-claude-opus-5-5": "anthropic/claude-opus-5.5" })[d];
const LABEL332 = { "openai/gpt-6.2-astra": "GPT-6.2 Astra (código)", "anthropic/claude-opus-5.5-direto": "Claude Opus 5.5 direto na sessão (código, referência)", "hibrido/codigo+seedance-2.5": "Híbrido: código + Seedance", "openai/gpt-6.2-sol": "GPT-6.2 Sol (código)", "google/gemini-4-neon": "Gemini 4 Neon (código)", "google/gemini-4-carbon": "Gemini 4 Carbon (código)", "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5 (código)", "anthropic/claude-fable-5.2": "Claude Fable 5.2 (código)", "higgsfield/seedance-2.5": "Seedance 2.5 · rascunhos + final 720p", "anthropic/claude-opus-5.5": "Claude Opus 5.5 via API (código)" };

// ---------- documentos de rastreabilidade (texto inline, legível na página) ----------
const DOCS = "Prompts e roteiros (rastreabilidade)";
const read = (f) => fs.readFileSync(f, "utf8");
const textDoc = (label, text, note) => ({ label, group: DOCS, mime: "text/markdown", text: String(text).trim(), note });
const benchSrc = read("scripts/bench-video.mjs");
const writerSystem = benchSrc.slice(benchSrc.indexOf("const writerSystem = `") + 22, benchSrc.indexOf("`;", benchSrc.indexOf("const writerSystem = `")));
const words = JSON.parse(read(`${RV}/reels-v2/words.json`));
const narration = (Array.isArray(words) ? words : []).map((w) => w.raw || w.w).join(" ");
const VOICE = `Modelo: gemini-2.5-flash-preview-tts (API do Google, cota gratuita).
Voz: Charon. Testadas também Kore e Orus (Gemini) e coral/ash (GPT Audio Mini, OpenRouter).
Pedido: só a frase, sem instrução de estilo (o gemini-3.8-flash-tts lia a instrução em voz alta, como "director's notes").
Checagem: duração ≤ 0,55 s por palavra + transcrição comparada ao texto; até 3 refações.
Uma gravação inteira para o Reels; tempos de cada palavra medidos pelas pausas reais (silencedetect).`;

const deliveries = [];

// ---------- 0 · Resultado final ----------
deliveries.push({
  id: "bench-video-337", kind: "overview", sort: 0, experiment: "EXP-328 → EXP-339",
  title: "Benchmark de vídeo: resultado final",
  summary: "Um mesmo Reels de 30 s (Esfera Conecta) feito de vários jeitos ao longo das rodadas: animação em código escrita por LLMs, três modelos de vídeo (Seedance 2.5, HappyWan, MAGI-2), híbridos e camadas de texto escritas por 5 LLMs sobre a mesma filmagem, sempre com a mesma narração e trilha. No fim, um ranking único (EXP-342) julgou todos os filmes com a mesma rubrica e os mesmos juízes, mais um torneio de comparação direta; seus votos cegos entram ao lado como sinal.",
  facts: [
    { label: "Excelência", value: "Opus 5.5 escrevendo a camada sobre HappyWan 720p", hint: "≈ US$ 3,37 por Reels de 30 s; 2º no ranking único e 2º no seu voto" },
    { label: "Equilibrado", value: "HappyWan 480p com a camada em código", hint: "≈ US$ 1,50 por 30 s; o mais barato do top 10 a até 60% do custo da Excelência" },
    { label: "Essencial", value: "Imagens por plano animadas em código", hint: "≈ US$ 0,69 por roteiro; sem vídeo gerado" },
    { label: "Seu 1º lugar no último voto cego", value: "HappyWan 720p com a camada do Opus na sessão", hint: "a versão final; os juízes não a diferenciam dos outros vídeos gerados" },
  ],
  steps: [
    { title: "EXP-328 · 18/11.", text: "Rodada 1: duas cenas em código e em modelos de vídeo. Teste de voz: Charon escolhida de ouvido." },
    { title: "EXP-332 · 24/11.", text: "Reels de 30 s: 7 LLMs escrevem o filme em código × Seedance 2.5 × híbrido. Voto cego: Seedance (US$ 15)." },
    { title: "EXP-333 · 24/11.", text: "Cortar custo do Seedance: imagens por plano e uma geração 30 s 480p sem rascunho empatam com o vencedor a ~28 % do custo." },
    { title: "EXP-337 · 08/12.", text: "HappyWan × MAGI-2 × Seedance, mesmo roteiro e mesma camada de texto. Voto cego: HappyWan 720p, a 1/5 do custo." },
    { title: "EXP-339 · 09/12.", text: "Carrossel e Reels só em código, na identidade da Esfera.Legal, para teste cego contra o time humano." },
    { title: "EXP-343 · 09/12.", text: "Os 5 melhores LLMs escrevem a camada de texto sobre a mesma filmagem do HappyWan 720p da versão final." },
    { title: "EXP-342 · 09/12.", text: "Rejulgamento único de 25 filmes + torneio entre os 10 melhores + seu voto cego entre os 4 finalistas. Perfis definidos." },
  ],
  runs: ["EXP-332", "EXP-333", "EXP-337", "EXP-343"],
  files: [await file(`${RV}/bench/happywan-30s-720p-final/video.mp4`, "exp-337/vencedor-happywan-720p", { label: "Vencedor: HappyWan 720p (versão final)", group: "Vídeo vencedor", model: "HappyWan 720p", costUsd: 3.0 })],
  blind: [],
});

// ---------- 1 · EXP-328: rodada 1 e testes de voz ----------
{
  const files = [
    await file(`${RV}/b/video.mp4`, "exp-328/b-sonnet", { label: "Claude Sonnet 5.5", group: "Rodada 1 · animação em código (cenas 1 e 2, 11 s)", model: "anthropic/claude-sonnet-5.5", costUsd: 0.077 }),
    await file(`${RV}/b/anthropic/claude-opus-5.5/video.mp4`, "exp-328/b-opus", { label: "Claude Opus 5.5", group: "Rodada 1 · animação em código (cenas 1 e 2, 11 s)", model: "anthropic/claude-opus-5.5", costUsd: 0.112 }),
    await file(`${RV}/b/deepseek/deepseek-v4-pro-0813/video.mp4`, "exp-328/b-deepseek", { label: "DeepSeek V4 Pro", group: "Rodada 1 · animação em código (cenas 1 e 2, 11 s)", model: "deepseek/deepseek-v4-pro", costUsd: 0.0056, note: "textos sobrepostos" }),
    await file(`${RV}/a/anthropic-claude-opus-5-5-direto-unido.mp4`, "exp-328/a-opus-direto", { label: "Claude Opus 5.5 direto, com voz do Windows", group: "Rodada 1 · animação em código (cenas 1 e 2, 11 s)", model: "Claude Code (sessão)", costUsd: 0, note: "voz reprovada pelo usuário" }),
    await file(`${RV}/a/alibaba-happy-horse-1-1-unido.mp4`, "exp-328/a-happy-horse", { label: "Happy Horse 1.1", group: "Rodada 1 · modelos de vídeo (método depois considerado inválido)", model: "alibaba/happy-horse-1.1", costUsd: 1.4, note: "locução saiu em inglês" }),
    await file(`${RV}/a/kling-kling-2-5-turbo-pro-unido.mp4`, "exp-328/a-kling", { label: "Kling 2.5 Turbo Pro", group: "Rodada 1 · modelos de vídeo (método depois considerado inválido)", model: "kling/kling-2.5-turbo-pro", costUsd: 0.525, note: "sem áudio" }),
    // teste cego de voz: letras sorteadas
    await file(`${RV}/voz-gemini/Orus/video.mp4`, "exp-328/voz-orus", { label: "Orus", letter: "A", group: "voz", model: "Gemini TTS · voz Orus", costUsd: 0 }),
    await file(`${RV}/voz-gemini/Charon/video.mp4`, "exp-328/voz-charon", { label: "Charon (escolhida)", letter: "B", group: "voz", model: "Gemini TTS · voz Charon", costUsd: 0 }),
    await file(`${RV}/voz-gemini/Kore/video.mp4`, "exp-328/voz-kore", { label: "Kore", letter: "C", group: "voz", model: "Gemini TTS · voz Kore", costUsd: 0 }),
    await file(`${RV}/reels-v2/voz-v1/fala.wav`, "exp-328/narracao-tomada-1", { label: "Tomada 1 (25,0 s)", group: "Narração do Reels de 30 s · voz Charon", model: "gemini-2.5-flash-preview-tts", costUsd: 0 }),
    await file(`${RV}/reels-v2/voz-v2/fala.wav`, "exp-328/narracao-tomada-2", { label: "Tomada 2 (27,3 s)", group: "Narração do Reels de 30 s · voz Charon", model: "gemini-2.5-flash-preview-tts", costUsd: 0 }),
    textDoc("Configuração da voz (Gemini TTS)", VOICE),
    textDoc("Falas do teste de voz", "1. Crescer não é só ter mais processos.\n2. No Escritório Conecta, em Porto Alegre, cerca de quinhentos convidados debatem gestão, capital, tecnologia e liderança."),
    textDoc("Texto da narração do Reels de 30 s (tomada final)", narration),
    await file(`${RV}/reels-v2/voz/fala.wav`, "exp-328/narracao-final", { label: "Tomada final, usada em todos os filmes (27,0 s)", group: "Narração do Reels de 30 s · voz Charon", model: "gemini-2.5-flash-preview-tts", costUsd: 0, note: "\"A Esfera.Legal cuida\"" }),
  ];
  deliveries.push({
    id: "exp-328", kind: "benchmark", sort: 1, experiment: "EXP-328",
    title: "Rodada 1 e testes de voz",
    summary: "Primeiro teste com duas cenas do Reels (11 s): animação em código escrita por LLMs contra modelos de vídeo. Daqui saíram duas regras que valem até hoje: texto na tela é sempre feito em código, e a narração é Gemini TTS com a voz Charon.",
    facts: [
      { label: "Voz escolhida", value: "Charon", hint: "Gemini TTS, grave e direta" },
      { label: "Custo da narração", usd: 0, hint: "cota gratuita do Gemini (10 pedidos/dia)" },
      { label: "Alternativa testada", value: "GPT Audio Mini", hint: "≈ US$ 0,0014 por voz; continua falando além da frase" },
    ],
    steps: [
      { title: "Animação em código.", text: "Sonnet 5.5, Opus 5.5 e DeepSeek V4 Pro escreveram as duas cenas; o Opus direto na sessão fez a referência com a voz do Windows, que foi reprovada." },
      { title: "Modelos de vídeo.", text: "Happy Horse 1.1 e Kling 2.5 pela Higgsfield. Nenhum escreve português na tela de forma confiável; o Happy Horse narrou em inglês. O método desta parte foi revisto depois (EXP-332)." },
      { title: "Vozes.", text: "Gemini TTS com Kore, Charon e Orus, com a animação ressincronizada às pausas reais de cada voz. O modelo lia a instrução de estilo em voz alta; a solução foi mandar só a frase." },
      { title: "Julgamento.", text: "Um juiz cego de áudio empatou Kore e Charon por efeito de posição; a escolha final foi de ouvido: Charon." },
      { title: "Narração do Reels.", text: "Três tomadas para o Reels de 30 s; a final corrige a marca na fala (\"A Esfera.Legal cuida\")." },
    ],
    runs: ["EXP-308-v1"],
    files,
    blind: [{ group: "voz", title: "Teste cego de voz", question: "Mesma animação e mesmo texto, três vozes do Gemini TTS. Qual soa mais natural para a marca?", result: "Escolhida de ouvido: Charon (B).", judge: "Juiz cego de áudio (Gemini, A/B nas duas ordens): Kore e Charon empatados; a primeira ouvida sempre levava a nota maior." }],
  });
}

// ---------- 2 · EXP-332 ----------
{
  const files = [
    textDoc("Cenário aprovado (roteiro, planos e gatilhos)", read(`${RV}/reels-v2/cenario.md`)),
    textDoc("Narração (texto falado)", narration, "voz Charon, uma gravação, igual para todos os filmes"),
    textDoc("Pedido aos 7 LLMs (prompt de sistema do filme em código)", writerSystem, "mais o cenário, os tempos de cada palavra e as legendas"),
    textDoc("Trilha sonora original (sintetizada em código)", read(`${RV}/reels-v2/film/sound.mjs`), "mesma trilha para todos; piano abafado, pulso grave e efeitos ligados aos eventos"),
    textDoc("Prompt do Seedance · rascunho 1 (480p)", read(`${RV}/reels-v2/hf/prompt-30s-v1.txt`)),
    textDoc("Prompt do Seedance · rascunho 2 (480p)", read(`${RV}/reels-v2/hf/prompt-30s-v2.txt`)),
    textDoc("Prompt do Seedance · final 720p (o I)", read(`${RV}/reels-v2/hf/prompt-30s.txt`)),
    await file(`${RV}/reels-v2/storyboard-sheet.jpg`, "exp-332/storyboard", { label: "Storyboard aprovado (planos do cenário)", group: "Cenário", vertical: false }),
  ];
  const versions = [["v1", "salto de câmera achado pela checagem automática"], ["v2", "sobreposição de texto na folha de contato"], ["v3", "correções da v1 e v2"], ["v4", "trilha desacelerava a partir de 27 s"], ["v5", "versão final: trilha corrigida e marca Esfera.Legal"]];
  for (const [v, note] of versions) files.push(await file(`${RV}/reels-v2/reels-v2-${v}.mp4`, `exp-332/referencia-${v}`, { label: `Filme de referência ${v}`, group: "Filme de referência em código: da v1 à v5", model: "Claude Opus 5.5 (sessão)", note }));
  const map = JSON.parse(fs.readFileSync(`${RV}/.mapa-voto-cego.json`, "utf8"));
  for (const [letter, dir] of Object.entries(map)) {
    const m = DIR2MODEL(dir);
    files.push(await file(`${RV}/bench/${dir}/video.mp4`, `exp-332/${letter}`, { letter, group: "voto-332", label: LABEL332[m] || m, model: m, costUsd: cost332(m) }));
  }
  deliveries.push({
    id: "exp-332", kind: "benchmark", sort: 2, experiment: "EXP-332",
    title: "Reels de 30 s: 7 LLMs em código × Seedance 2.5 × híbrido",
    summary: "Mesmo cenário, mesma narração (Charon) e mesma trilha para todos; muda só a imagem. Sete LLMs escreveram o filme inteiro em código, a Higgsfield gerou um take de 30 s com Seedance 2.5 e o híbrido intercala os dois.",
    facts: [
      { label: "Escolhido no voto cego", value: "I · Seedance 2.5", hint: "2 rascunhos 480p + final 720p" },
      { label: "Custo do vencedor", usd: 15, hint: "contra US$ 0,07 a 1,65 por filme em código" },
      { label: "Achado", value: "5 de 7 LLMs inventaram um logo", hint: "regra: pedir o logo real ou só o nome em tipografia" },
    ],
    steps: [
      { title: "Cenário e storyboard aprovados.", text: "Tabela de planos, tempos e gatilhos de 30 s, 9:16." },
      { title: "Narração e trilha.", text: "Uma tomada Charon e trilha original sintetizada em código, iguais para todos." },
      { title: "Filme de referência.", text: "O Opus direto na sessão fez a referência em código, corrigida da v1 à v5 com a checagem automática." },
      { title: "7 LLMs pela API.", text: "Fable 5.2, Opus 5.5, Sonnet 5.5, GPT-6.2 Astra e Sol, Gemini 4 Neon e Carbon escreveram o filme do mesmo cenário." },
      { title: "Seedance 2.5 e híbrido.", text: "Take de 30 s pela Higgsfield, reeditado no tempo da fala, com texto e legenda em código; o híbrido reaproveita o take." },
      { title: "Juízes e voto cego.", text: "Checagem automática, juízes de visão de outra família, juiz Gemini que assiste ao MP4 (2 ordens) e o voto cego no celular, que decide." },
    ],
    runs: ["EXP-332"],
    files,
    blind: [{ group: "voto-332", title: "Voto cego · 10 versões (A–J)", question: "Mesmo roteiro, mesma voz e mesma trilha. Qual você publicaria?", result: "Seu voto: I (Seedance 2.5, US$ 15).", judge: "Juiz Gemini comparativo: Seedance em 1º nas duas ordens (nota 9,5) e GPT-6.2 Sol em último; o meio da tabela mudava com a ordem." }],
  });
}

// ---------- 3 · EXP-333 ----------
{
  const files = [];
  for (let i = 1; i <= 12; i++) {
    const n = String(i).padStart(2, "0");
    files.push(await file(`${RV}/reels-v2/stills/${n}.jpg`, `exp-333/imagem-${n}`, { label: `Plano ${i}`, group: "Imagens de referência (12 planos)", model: "Nano Banana 2.1", costUsd: 0.055 }));
  }
  files.push(await file(`${RV}/reels-v2/stills/04-azul.jpg`, "exp-333/imagem-04-azul", { label: "Plano 4 · cordões azuis (descartada)", group: "Imagens de referência (12 planos)", note: "o cliente apontou: os crachás do evento são vermelhos" }));
  files.push(textDoc("Prompts das 12 imagens de referência (Nano Banana)", read(`${RV}/reels-v2/film/make-stills.mjs`), "inclui a descrição de cada plano e as regras: sem texto, cidade plana, mesa da referência"));
  files.push(textDoc("Prompt do Seedance · 15 s (X e Y)", read(`${RV}/reels-v2/hf/prompt-15s.txt`)));
  files.push(textDoc("Prompt do Seedance · 30 s 480p sem rascunho (Q)", read(`${RV}/reels-v2/hf/prompt-30s-ref.txt`)));
  const I = `${RV}/bench/higgsfield-seedance-2-5/video.mp4`;
  files.push(await file(`${RV}/bench/previa-imagens-codigo/video.mp4`, "exp-333/W", { letter: "W", group: "voto-333a", label: "Prévia: as 12 imagens animadas em código", model: "código + imagens", costUsd: 0.69 }));
  files.push(await file(`${RV}/bench/seedance-15s-480p/video.mp4`, "exp-333/X", { letter: "X", group: "voto-333a", label: "Seedance 2.5 · 15 s 480p, sem rascunho", model: "higgsfield/seedance-2.5", costUsd: 2.45 }));
  files.push(await file(`${RV}/bench/seedance-15s-720p/video.mp4`, "exp-333/Y", { letter: "Y", group: "voto-333a", label: "Seedance 2.5 · 15 s 720p, sem rascunho", model: "higgsfield/seedance-2.5", costUsd: 4.67 }));
  files.push(await file(I, "exp-332/I", { letter: "Z", group: "voto-333a", label: "Seedance 2.5 · 30 s com rascunhos (o I do EXP-332)", model: "higgsfield/seedance-2.5", costUsd: 15 }));
  files.push(await file(I, "exp-332/I", { letter: "P", group: "voto-333b", label: "Seedance 2.5 · 30 s com rascunhos (o I)", model: "higgsfield/seedance-2.5", costUsd: 15 }));
  files.push(await file(`${RV}/bench/seedance-30s-480p/video.mp4`, "exp-333/Q", { letter: "Q", group: "voto-333b", label: "Seedance 2.5 · 30 s 480p, sem rascunho", model: "higgsfield/seedance-2.5", costUsd: 4.22, note: "a caneta não traça" }));
  files.push(await file(`${RV}/reels-v2/final/reels-esfera-conecta.mp4`, "exp-333/final-case", { label: "Versão final do case (o I com caneta riscando e crachás vermelhos)", group: "Versão final do case", model: "higgsfield/seedance-2.5", costUsd: 15 }));
  deliveries.push({
    id: "exp-333", kind: "benchmark", sort: 3, experiment: "EXP-333",
    title: "Cortar o custo do Seedance sem perder qualidade",
    summary: "O Seedance venceu o EXP-332, mas custou US$ 15. Aqui as imagens de cada plano são aprovadas antes e o modelo de vídeo é pago uma vez só, sem rascunho. Dois votos cegos decidiram a nova regra.",
    facts: [
      { label: "Nova regra", value: "30 s 480p sem rascunho", hint: "empatou com o vencedor no voto cego" },
      { label: "Custo da nova regra", usd: 4.22, hint: "US$ 3,53 de vídeo + US$ 0,69 de imagens (≈ 72 % menos)" },
      { label: "Lição", value: "Fatos visuais vêm do cliente", hint: "cores do crachá, cenário e marca, antes das imagens" },
    ],
    steps: [
      { title: "12 imagens, uma por plano.", text: "Nano Banana em 2K, checadas pelo agente: sem texto, cidade plana, mesa igual à referência. O plano 4 foi refeito com cordões vermelhos." },
      { title: "Prévia sem custo de vídeo.", text: "As imagens animadas em código (W) concorrem como opção barata." },
      { title: "Seedance de 15 s sem rascunho.", text: "480p (X) e 720p (Y), saíram utilizáveis de primeira." },
      { title: "Voto cego 2 (W–Z).", text: "O I do EXP-332 (Z) ainda venceu." },
      { title: "Seedance de 30 s 480p sem rascunho (Q).", text: "Isolar o custo dos rascunhos: US$ 3,53." },
      { title: "Voto cego 3 (P × Q).", text: "Empate: a versão sem rascunho vira o padrão." },
    ],
    runs: ["EXP-333"],
    files,
    blind: [
      { group: "voto-333a", title: "Voto cego 2 · W, X, Y e Z", question: "Prévia em código, duas versões de 15 s e o vencedor do EXP-332.", result: "Seu voto: Z (o I, US$ 15). As versões baratas não igualaram.", judge: "Juiz Gemini (4 rodadas): Z e X empatados em 1,75 de posição média; W 3,0; Y 3,5. O juiz não substitui o voto humano neste critério." },
      { group: "voto-333b", title: "Voto cego 3 · P × Q", question: "O vencedor com rascunhos contra uma geração de 30 s 480p sem rascunho.", result: "Seu voto: empate. Q custa ≈ 28 % do P.", judge: "Juiz Gemini: 1 a 1, decidido pela ordem." },
    ],
  });
}

// ---------- 4 · EXP-337 ----------
{
  const files = [
    await file(`${RV}/reels-v2/stills-circulo/02.jpg`, "exp-337/referencia-caneta", { label: "Nova referência do plano 2: círculo fino", group: "Plano da caneta refeito em cada modelo", model: "Nano Banana", costUsd: 0.0537, note: "a faixa grossa vinha da imagem antiga, não só do prompt" }),
  ];
  for (const [k, label, m, c] of [["happywan-480p", "HappyWan 480p", "alibaba/happy-wan", null], ["happywan-720p", "HappyWan 720p", "alibaba/happy-wan", null], ["magi2-1080p", "MAGI-2 1080p", "sand-ai/magi-2", null], ["seedance-480p", "Seedance 2.5 480p", "higgsfield/seedance-2.5", null], ["seedance-720p", "Seedance 2.5 720p", "higgsfield/seedance-2.5", null]])
    files.push(await file(`${RV}/reels-v2/hf/plano2-${k}.mp4`, `exp-337/caneta-${k}`, { label: `Caneta · ${label} (4 s)`, group: "Plano da caneta refeito em cada modelo", model: m, costUsd: c }));
  files.push(textDoc("Prompt de 30 s · HappyWan e Seedance (com as 12 imagens)", read(`${RV}/reels-v2/hf/prompt-30s-ref.txt`)));
  files.push(textDoc("Prompt de 30 s · MAGI-2 (até 10 imagens)", read(`${RV}/reels-v2/hf/prompt-30s-magi2.txt`)));
  files.push(textDoc("Prompt do plano da caneta refeito (4 s, todos os modelos)", read(`${RV}/reels-v2/hf/prompt-plano2-circulo.txt`)));
  const map = JSON.parse(fs.readFileSync(`${RV}/bench/cegos-337/.mapa.json`, "utf8"));
  const cost = { K: 15, N: 3.53, R: 1.5, U: 3.0, L: 2.4 }, model = { K: "higgsfield/seedance-2.5", N: "higgsfield/seedance-2.5", R: "alibaba/happy-wan", U: "alibaba/happy-wan", L: "sand-ai/magi-2" };
  for (const [letter, label] of Object.entries(map)) files.push(await file(`${RV}/bench/cegos-337/${letter}.mp4`, `exp-337/${letter}`, { letter, group: "voto-337", label, model: model[letter], costUsd: cost[letter] }));
  deliveries.push({
    id: "exp-337", kind: "benchmark", sort: 4, experiment: "EXP-337",
    title: "HappyWan × MAGI-2 × Seedance 2.5",
    summary: "Mesmas 12 imagens, mesmo prompt e mesma camada de texto; uma geração de 30 s por modelo. Antes do voto, o plano da caneta foi refeito em todos com uma referência nova.",
    facts: [
      { label: "Escolhido no voto cego", value: "U · HappyWan 720p" },
      { label: "Custo por Reels de 30 s", usd: 3.0, hint: "1/5 do vencedor anterior" },
      { label: "Cortes mais precisos", value: "MAGI-2", hint: "12/12 planos a ≤ 0,12 s, mas inventa gestos na caneta" },
    ],
    steps: [
      { title: "Gerações de 30 s.", text: "HappyWan 480p e 720p pela API; MAGI-2 1080p pelo MCP (75 créditos); Seedance reaproveitado do EXP-333." },
      { title: "Caneta refeita.", text: "Nova imagem de referência com círculo fino e um clipe de 4 s por modelo. HappyWan desenha contínuo; Seedance faz o círculo surgir; MAGI-2 dá uma volta a mais." },
      { title: "Montagem.", text: "Re-edição pelos cortes devolvidos e a mesma camada de texto, narração e trilha em todos." },
      { title: "Juiz Gemini às cegas.", text: "Não discriminou: posição média 3,0 para todos." },
      { title: "Voto cego (K, L, N, R, U).", text: "HappyWan 720p vence." },
      { title: "Versão final.", text: "Corrigida a legenda que repetia o texto do cartão (as versões votadas ainda têm esse defeito)." },
    ],
    runs: ["EXP-337"],
    files,
    blind: [{ group: "voto-337", title: "Voto cego · 5 versões (K, L, N, R, U)", question: "Mesmo roteiro e mesma camada de texto; muda só o modelo de vídeo.", result: "Seu voto: U (HappyWan 720p, US$ 3,00).", judge: "Juiz Gemini às cegas (3 rodadas): não discrimina; cada versão foi 1ª e última em rodadas diferentes (notas 7,5–7,9)." }],
  });
}

// ---------- 5 · EXP-343: camadas escritas por 5 LLMs ----------
{
  const src343 = read("scripts/bench-video-343.mjs");
  const camadaPrompt = src343.slice(src343.indexOf("camada: `") + 9, src343.indexOf("`,", src343.indexOf("camada: `")));
  const B = `${RV}/bench`;
  const layer = [["anthropic-claude-opus-5-5", "Claude Opus 5.5", 0.3745], ["anthropic-claude-sonnet-5-5", "Claude Sonnet 5.5", 0.2404], ["google-gemini-4-neon", "Gemini 4 Neon", 0.5254], ["google-gemini-4-carbon", "Gemini 4 Carbon", 0.3168], ["openai-gpt-6-2-sol", "GPT-6.2 Sol", 0.0735]];
  const files = [textDoc("Pedido aos 5 LLMs (prompt de sistema da camada)", camadaPrompt, "mais o cenário corrigido (assinatura Esfera.Legal), os planos filmados com seus tempos, a narração palavra a palavra e as legendas")];
  for (const [slugM, name, cost] of layer) files.push(await file(`${B}/343-${slugM}-camada/video.mp4`, `exp-343/camada-${slugM}`, { label: `${name} · camada`, group: "As 5 camadas (mesma filmagem do HappyWan 720p)", model: name, costUsd: 3 + cost, note: `escrita US$ ${cost.toFixed(2)} + filmagem US$ 3,00` }));
  const map = JSON.parse(read("D:/Memoravel/exp-342/.mapa-voto-342.json"));
  const fileFor = { "anthropic/claude-opus-5.5 · camada": "anthropic-claude-opus-5-5", "anthropic/claude-sonnet-5.5 · camada": "anthropic-claude-sonnet-5-5", "google/gemini-4-neon · camada": "google-gemini-4-neon" };
  for (const [code, who] of Object.entries(map)) {
    const final = /U final/.test(who);
    files.push(await file(final ? `${B}/happywan-30s-720p-final/video.mp4` : `${B}/343-${fileFor[who]}-camada/video.mp4`, final ? "exp-337/vencedor-happywan-720p" : `exp-343/camada-${fileFor[who]}`, { letter: code, group: "voto-342", label: final ? "HappyWan 720p · camada do Claude Opus 5.5 na sessão (versão final)" : `${who.split("/")[1].replace(" · camada", "")} · camada pela API`, model: who }));
  }
  deliveries.push({
    id: "exp-343", kind: "benchmark", sort: 5, experiment: "EXP-343",
    title: "Quem escreve melhor a camada de texto: 5 LLMs sobre a mesma filmagem",
    summary: "Na versão final só o Claude Opus 5.5 (na sessão) tinha escrito a camada de texto, legendas e marca. Aqui os 5 LLMs mais bem avaliados recebem exatamente o mesmo material (filmagem do HappyWan 720p, cenário com a assinatura corrigida, narração e trilha) e escrevem a própria camada. O Claude Fable 5.2 ficou de fora por não ter provedor que cumpra a política sem treino e sem retenção.",
    facts: [
      { label: "Melhor camada (juízes e seu voto)", value: "Claude Opus 5.5" },
      { label: "Custo de escrita da camada", usd: 0.37, hint: "a filmagem (US$ 3,00) é a maior parte do custo" },
      { label: "Ordem no seu voto e no torneio", value: "Opus > Neon > Sonnet", hint: "as duas medidas concordaram" },
    ],
    steps: [
      { title: "Mesmo material para todos.", text: "Os planos filmados do HappyWan 720p chegam prontos (uma função mostra o quadro de cada instante); cada LLM escreve só a camada." },
      { title: "Cenário corrigido.", text: "A primeira versão do cenário ainda assinava \"Escritório de advocacia\"; as 5 camadas foram reescritas com \"Esfera.Legal\"." },
      { title: "Render e checagem iguais.", text: "24 fps, mesmo áudio; os saltos e o tempo parado que vêm da própria filmagem não contam contra o LLM." },
      { title: "Variante descartada.", text: "Os mesmos LLMs também fizeram o filme só em código; por sua decisão ele ficou registrado e fora do julgamento." },
      { title: "Voto cego 342.", text: "Você ordenou 4 finalistas: a versão final (camada do Opus na sessão) > Opus pela API > Neon > Sonnet." },
    ],
    runs: ["EXP-343"],
    files,
    blind: [{ group: "voto-342", title: "Voto cego 342 · 4 finalistas (17, 42, 58, 83)", question: "Mesma filmagem, narração e trilha; muda só quem escreveu a camada de texto.", result: "Seu voto: 83 > 58 > 42 > 17 (versão final > Opus API > Neon > Sonnet).", judge: "Torneio de juízes entre as camadas: Opus 2º, Neon 4º, Sonnet 5º no ranking único; a versão final não entrou no torneio (empatada no bloco dos vídeos gerados)." }],
  });
}

// ---------- 6 · EXP-342: ranking único ----------
{
  const src342 = read("scripts/bench-video-342.mjs");
  const rubric = src342.slice(src342.indexOf("const RUBRIC = `") + 16, src342.indexOf("`;", src342.indexOf("const RUBRIC = `")));
  const srcT = read("scripts/bench-video-342-torneio.mjs");
  const pairPrompt = srcT.slice(srcT.indexOf("const SYSTEM = `") + 16, srcT.indexOf("`;", srcT.indexOf("const SYSTEM = `")));
  deliveries.push({
    id: "exp-342", kind: "ranking", sort: 6, experiment: "EXP-342",
    title: "Ranking único: todos os filmes com a mesma régua",
    summary: "As notas das rodadas anteriores vinham de juízes e escalas diferentes. Aqui 25 filmes do mesmo briefing foram julgados com a mesma rubrica pelos mesmos três juízes, a nota de cada juiz foi normalizada e os 10 melhores se enfrentaram em comparação direta. Seus votos cegos aparecem ao lado de cada modelo.",
    facts: [
      { label: "Filmes julgados", value: "25", hint: "EXP-332, 333, 337 e 343" },
      { label: "Custo do julgamento", usd: 3.62, hint: "juízes e torneio" },
      { label: "Viés de posição medido", value: "40%", hint: "18 de 45 pares mudaram de escolha com a ordem: contaram como empate" },
      { label: "Limite", value: "Juízes não separam vídeos gerados", hint: "7 filmes empataram em 11º–17º; a ordem ali saiu do desempate" },
    ],
    steps: [
      { title: "Mesma rubrica, três juízes.", text: "Gemini 3.5 Flash assiste ao vídeo com som; Claude Sonnet 5.5 e GPT-6.2 Sol veem folhas de contato a cada 0,5 s. Nenhum modelo é julgado pela própria família." },
      { title: "Nota normalizada por juiz.", text: "Um juiz que dá 5 para tudo deixa de pesar sozinho; um juiz severo deixa de puxar tudo para baixo." },
      { title: "Torneio entre os 10 melhores.", text: "O juiz assiste a dois filmes e escolhe; cada par nas duas ordens; só conta a vitória que se repete. Força de cada filme por Bradley-Terry." },
      { title: "Desempate.", text: "Defeitos e legibilidade, depois a checagem automática, depois o custo por segundo." },
      { title: "Voto cego entre os 4 finalistas.", text: "Seu voto confirmou a ordem do torneio entre as camadas e mostrou que a versão final estava escondida no bloco empatado." },
      { title: "Perfis.", text: "Excelência = 1º com custo de geração; Equilibrado = o mais barato do top 10 a até 60% do custo da Excelência; Essencial = o mais barato da metade de cima." },
    ],
    runs: ["EXP-332", "EXP-333", "EXP-337", "EXP-343"],
    files: [textDoc("Rubrica do julgamento individual", rubric), textDoc("Pedido do torneio (comparação direta)", pairPrompt)],
    blind: [],
  });
}

// ---------- 7 · EXP-339 ----------
{
  const files = [];
  for (let i = 1; i <= 4; i++) files.push(await file(`D:/Memoravel/exp-339/carrossel/final/carrossel-${i}.jpg`, `exp-339/carrossel-${i}`, { label: `Carrossel · card ${i}`, group: "Carrossel (4 cards, 4:5)" }));
  files.push(await file("D:/Memoravel/exp-339/reels-nosso/reels-esfera-v4.mp4", "exp-339/reels", { label: "Reels · 21,5 s", group: "Reels" }));
  files.push(textDoc("Estilo medido do perfil @aesferalegal", read("../doc/instagram_esferalegal/ESTILO.md")));
  files.push(textDoc("Legenda do post e roteiro do teste cego", read("D:/Memoravel/exp-339/TEXTOS.md")));
  files.push(textDoc("Carrossel em código (HTML)", read("D:/Memoravel/exp-339/carrossel/carrossel.html")));
  files.push(textDoc("Reels em código (HTML)", read("D:/Memoravel/exp-339/reels-nosso/reels.html")));
  files.push(textDoc("Trilha do Reels (sintetizada em código)", read("D:/Memoravel/exp-339/reels-nosso/sound.mjs")));
  deliveries.push({
    id: "exp-339-pecas", kind: "pieces", sort: 7, experiment: "EXP-339",
    title: "Teste cego × time humano: carrossel e Reels da Esfera.Legal",
    summary: "Mesmo briefing do carrossel de lançamento da @aesferalegal (200 mil novas ações por mês; Capital, Geração de oportunidade, CRM e gestão), na identidade da marca. Tudo feito em código: nenhum modelo de imagem ou vídeo pago. Serão mostradas aos CEOs sem identificação, ao lado das peças do time humano.",
    facts: [
      { label: "Modelo", value: "Claude Opus 5.5", hint: "texto, layout, esfera, animação e trilha escritos em código" },
      { label: "Custo de geração", usd: 0, hint: "sem modelo de imagem ou vídeo pago" },
      { label: "Se feito pela API da plataforma", usd: 1.02, hint: "custo de escrever um filme em código com Opus 5.5 (EXP-332)" },
      { label: "Render", value: "≈ 4 min", hint: "Reels no computador local; carrossel em segundos" },
    ],
    steps: [
      { title: "Estilo medido.", text: "38 capturas do perfil: paleta vinho e preto, título pesado com palavra em vermelho, esfera de partículas." },
      { title: "Carrossel.", text: "Mesmos fatos do carrossel de lançamento deles, texto nosso; a esfera desenhada em código." },
      { title: "Reels.", text: "Texto cinético e esfera girando, trilha original sintetizada (−14,7 LUFS), sem narração." },
      { title: "Revisão.", text: "\"Falta braço\" (capacitista) trocado por \"Falta estrutura\"; contador e tempo morto corrigidos." },
    ],
    runs: [],
    files,
    blind: [],
  });
}

for (const d of deliveries) await store.save({ ...d, user_id: user.id, workspace });
console.log(`${deliveries.length} entregas publicadas para ${EMAIL} · ${WORKSPACE_NAME}; ${sent.size} arquivos no bucket.`);
await closePool();
