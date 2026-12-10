// Estúdio de Reels: produz o vídeo de uma peça a partir do roteiro aprovado, uma etapa por vez, com as chaves da
// plataforma (o custo entra nos créditos da conta, como o texto). Ver src/studio-plan.mjs para o plano e o custo.
//   narracao  Gemini TTS (voz Charon), uma fala por cena; cronograma, palavras e legendas
//   imagens   uma imagem por plano (rota de imagem do "Quem faz o quê"), cada uma aprovada ou refeita
//   video     um plano filmado por imagem (rota de vídeo); assíncrono: enviar e depois atualizar
//   camada    o LLM da camada escreve a página de texto, legendas e marca sobre os planos
//   render    vai para a fila; o render roda local (scripts/studio-render.mjs), revisa a camada (medidor de texto +
//             revisão de visão, com até 2 correções pelo LLM da camada) e devolve o MP4 checado
// Revisão (modelo de visão barato, REVIEW_MODEL): a direção do roteiro vira "cena" (o que a câmera filma, sem texto) e
// "grafismo" (o que vai para a camada); cada imagem e cada clipe é conferido para não trazer texto escrito, que depois
// brigaria com a camada (EXP-343: o gerador desenhou "estratégia" e "liderança" na filmagem e a camada repetiu).
import { openDb } from "./sql.mjs";
import { parseScript, planStudio, timeline, TTS, STUDIO_STEPS, REVIEW_MODEL } from "../src/studio-plan.mjs";
import { mediaRoute, resolvedMedia } from "../src/media-catalog.mjs";
import { nativeGenerate, nativePoll, higgsfieldUploadImage } from "./native-media.mjs";
import { VIDEO_FORMATS } from "../src/production.mjs";
import { routingPolicy } from "./ai.mjs";

export const STUDIO_BUCKET = "estudio";
const SCHEMA = `PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS studio_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace TEXT NOT NULL, piece_id TEXT NOT NULL, status TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`;
const parse = (v) => (v == null ? {} : typeof v === "string" ? JSON.parse(v) : v);

export function createStudioStore(filename) {
  const db = openDb(filename, SCHEMA);
  const row = (r) => r && { ...r, state: parse(r.state) };
  return {
    async get(id) { return row(await db.get("SELECT * FROM studio_jobs WHERE id=?", id)); },
    async forPiece(userId, pieceId) { return row(await db.get("SELECT * FROM studio_jobs WHERE user_id=? AND piece_id=? ORDER BY created_at DESC LIMIT 1", userId, pieceId)); },
    async queued() { return (await db.all("SELECT * FROM studio_jobs WHERE status=? ORDER BY updated_at", "na-fila-render")).map(row); },
    async save(job) {
      const now = new Date().toISOString();
      await db.run("INSERT INTO studio_jobs (id, user_id, workspace, piece_id, status, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, state=excluded.state, updated_at=excluded.updated_at",
        job.id, job.user_id, job.workspace, job.piece_id, job.status, JSON.stringify(job.state), job.created_at || now, now);
      return { ...job, updated_at: now };
    },
    close: () => db.close(),
  };
}

// PCM 16 bits mono → WAV; silêncio de N segundos.
export const wav = (pcm, rate) => {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
const silence = (seconds, rate) => Buffer.alloc(Math.max(0, Math.round(seconds * rate)) * 2);

// Gemini TTS (só a fala: instrução de estilo vira texto lido em voz alta, EXP-328). Devolve PCM, taxa e uso.
export function geminiTts({ key = process.env.GEMINI_API_KEY, fetchImpl = fetch } = {}) {
  return async (text) => {
    if (!key) throw new Error("A narração precisa da chave do Gemini (GEMINI_API_KEY) configurada no serviço.");
    for (let attempt = 1; ; attempt++) {
      const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${TTS.model}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, signal: AbortSignal.timeout(120000), body: JSON.stringify({ contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS.voice } } } } }) });
      if (r.ok) {
        const data = await r.json();
        const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part) throw new Error("A voz não devolveu áudio para esta fala.");
        const rate = Number((part.inlineData.mimeType.match(/rate=(\d+)/) || [])[1]) || 24000;
        const pcm = Buffer.from(part.inlineData.data, "base64");
        const inT = data.usageMetadata?.promptTokenCount || 0, outT = data.usageMetadata?.candidatesTokenCount || 0;
        return { pcm, rate, seconds: pcm.length / 2 / rate, usage: { inputTokens: inT, outputTokens: outT, cost: (inT * 0.5 + outT * 10) / 1e6 } };
      }
      // Cota esgotada no plano gratuito ou modelo ocupado: espera e tenta de novo, depois explica.
      if (r.status === 429 && attempt >= 3) throw new Error("A voz do Gemini recusou por cota (HTTP 429). No plano gratuito do Google são poucas chamadas por dia: ative o faturamento da chave.");
      if (![429, 500, 503].includes(r.status) || attempt >= 4) throw new Error(`A voz do Gemini respondeu HTTP ${r.status}.`);
      await new Promise((s) => setTimeout(s, 4000 * attempt));
    }
  };
}

const keyOf = (provider) => provider === "gemini" ? process.env.GEMINI_API_KEY
  : provider === "higgsfield-api" ? ((s) => (s && s.includes(":") ? s : process.env.HF_API_KEY_ID && s ? `${process.env.HF_API_KEY_ID}:${s}` : null))(process.env.HF_API_KEY_SECRET)
  : provider === "openai" ? process.env.OPENAI_API_KEY
  : provider === "openrouter" ? process.env.MEMORABLE_AI_KEY : null;

// Imagem pelo OpenRouter (a rota do benchmark), com a política de privacidade da plataforma.
export async function openrouterImage({ model, prompt, aspectRatio = "9:16", size = "2K" }, key, { fetchImpl = fetch, provider } = {}) {
  const r = await fetchImpl(process.env.MEMORABLE_AI_URL || "https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(180000), body: JSON.stringify({ model, modalities: ["image", "text"], image_config: { aspect_ratio: aspectRatio, image_size: size }, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], usage: { include: true }, ...(provider ? { provider } : {}) }) });
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    if (r.status === 404 && /data policy|Zero data retention/i.test(detail)) throw new Error(`O modelo ${model} não tem provedor que cumpra a política de privacidade (sem treino e sem retenção).`);
    throw new Error(`OpenRouter: imagem recusada (HTTP ${r.status}).`);
  }
  const body = await r.json();
  const url = body.choices?.[0]?.message?.images?.[0]?.image_url?.url || "";
  const m = url.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  if (!m) throw new Error("O OpenRouter não devolveu a imagem.");
  return { status: "completed", assets: [{ mimeType: m[1], data: m[2] }], cost: Number.isFinite(body.usage?.cost) ? body.usage.cost : null };
}

const SHOT_RULES = "Vertical 9:16 frame, photoreal, natural light, no text, no letters, no numbers, no logos, no signage, no watermarks; no identifiable real person (hands or silhouettes only when a person is needed).";
// Só a paleta vai para a imagem: a estética da marca costuma falar de tipografia, e isso convida o gerador a escrever.
const paletteOf = (brand = {}) => String(brand.colors || "").split(",").map((c) => c.trim()).filter((c) => c && !/object Object/.test(c)).join(", ");
const styleOf = (brand = {}) => (paletteOf(brand) ? `Colour palette: ${paletteOf(brand)}` : "");
// Sem a cena do diretor de fotografia: só as frases da direção que não falam de texto, grafismo, som ou transição,
// sem trechos entre aspas, nomes em CAIXA_ALTA e códigos de cor; nada sobrando, um fundo neutro filmável.
const GRAPHIC_WORDS = /(frase|palavra|texto|legenda|cart[ãa]o|card|tipogr|fonte|poppins|logo|t[íi]tulo|n[úu]mero|risc|entrada|sa[íi]da|[áa]udio|trilha|voz|corte)/i;
export const sceneFallback = (visual = "") => String(visual).split(/(?<=[.!?])\s+/).filter((f) => !GRAPHIC_WORDS.test(f))
  .map((f) => f.replace(/['"“”‘’][^'"“”‘’]{0,200}['"“”‘’]/g, "").replace(/\b[A-Z][A-Z0-9_]{3,}\b:?/g, "").replace(/#[0-9a-f]{3,6}\b/gi, "")).join(" ").replace(/\s+([,.])/g, "$1").replace(/\s+/g, " ").trim()
  || "Soft, evenly lit neutral backdrop with subtle paper texture and shallow depth of field";

const SCENE_SYSTEM = `Você é o diretor de fotografia de um Reels vertical (9:16). Para cada plano, separe a direção do roteiro em duas partes:
- "cena": em inglês, só o que a câmera filma — lugar, objetos, materiais, luz, enquadramento, movimento de câmera lento. Nada escrito: sem texto, palavra, letra, número, cartão, legenda, tipografia, logotipo, placa, tela com interface ou risco sobre palavra; tudo isso é feito depois em código, na camada gráfica. Se o plano for só tipográfico (um cartão de texto), descreva um fundo filmável discreto que sustente esse cartão (superfície, textura, luz, profundidade). Sem pessoa real identificável (mãos ou silhuetas quando precisar de alguém). Até 60 palavras.
- "grafismo": em português, o que a direção pede de texto e elementos gráficos (vai para a camada).
Retorne somente {"planos":[{"plano":1,"cena":"...","grafismo":"..."}]}.`;
const TEXT_CHECK_SYSTEM = `Você confere a filmagem de um Reels antes da camada de texto. Todo texto do vídeo é feito depois em código, então a imagem ou o clipe não pode ter nada escrito. Liste todo texto legível ou com forma de escrita que aparece em algum momento: palavras, letras, números, placas, logotipos, legendas, telas com texto, riscos sobre palavras. Ignore textura que não tem forma de letra.
Retorne somente {"texto": ["..."], "onde": "uma frase curta"} — "texto" vazio se não houver nada escrito.`;

// Regras de leitura da KB video-production (quick-reference): as mesmas que scripts/textcheck.mjs mede no render.
const LAYER_RULES = `- Texto na tela só do roteiro, com acentos; nada inventado. Nenhum texto aparece duas vezes ao mesmo tempo: se um cartão ou palavra-chave mostra a fala, a legenda daquela fala não aparece; se "textoJaNaFilmagem" lista algo num plano, não repita esse texto na camada daquele plano. Dois textos nunca se cruzam.
- Área segura: todo texto dentro de x 72–888 e y 288–1248 (os 192 px da direita e o rodapé ficam para os botões do Reels).
- Tamanho: todo texto ≥ 48 px, a assinatura da marca inclusive; mensagem-chave ≥ 64 px.
- Legenda: faixa y 1150–1250, ≥ 52 px, uma linha (as legendas já vêm com até 26 caracteres), sobre pílula ou véu.
- Contraste: ≥ 7:1 contra o pior pixel do fundo (mínimo 4,5:1). Sobre a filmagem, ponha cartão, pílula ou véu escuro atrás de todo texto; sombra sozinha não basta.
- Cada texto fica ≥ 1,6 s na tela. Nada aparece de repente: entradas com deslocamento, escala 0,96→1 e opacidade, curva expo-out.`;

// Revisão do Reels pronto (render local): o medidor de texto aponta falhas na camada e um modelo de visão olha a folha
// de quadros do vídeo final e da filmagem sozinha, separando o que é da camada do que já veio na filmagem.
export const REVIEW_SYSTEM = `Você revisa um Reels pronto antes da entrega. Recebe duas folhas de quadros (a cada 0,5 s, com o tempo no canto): a primeira é o vídeo final (filmagem + camada de texto), a segunda é só a filmagem. Recebe também o roteiro de cada plano (fala, direção e grafismo pedido) e o que o medidor automático já achou.
Texto que a direção ou o grafismo pede (ex.: uma palavra de destaque, um termo riscado) é intencional, não é erro. Num quadro de entrada ou saída de um elemento (até ~0,5 s), desfoque de movimento e opacidade parcial são esperados; só aponte borrão ou fantasma que fica além da transição.
Aponte só problemas que um espectador veria: texto repetido ao mesmo tempo, textos que se cruzam ou se cobrem, texto cortado ou fora da tela, texto ilegível sobre o fundo, texto escrito dentro da filmagem, palavra com erro ou sem acento, elemento gráfico estranho (fundo de cartão ou tarja vazio, risco solto, fantasma de texto que permanece).
Para cada problema diga a origem: "camada" (texto feito em código — some na segunda folha) ou "filmagem" (aparece também na segunda folha). Seja específico: instante, texto e o que fazer.
Retorne somente {"problemas":[{"origem":"camada"|"filmagem","instante":"2,5–3,5 s","texto":"...","problema":"...","correcao":"..."}],"aprovado":true|false} — "aprovado" é true quando não há problema de camada nem de filmagem.`;
export const LAYER_FIX_SYSTEM = `Corrija a camada gráfica de um Reels: uma página HTML gravada quadro a quadro sobre a filmagem (contrato: events.js, footage.js, window.__comp e window.__seek(t) puro em t — mantenha tudo isso igual). Você recebe a página atual e a lista de problemas medidos ou vistos no vídeo renderizado.
Corrija só esses problemas, sem mudar o que está certo: mesmas falas, mesma marca, mesma ideia de animação. Regras que a página corrigida precisa cumprir:
${LAYER_RULES}
Retorne somente {"html": "<!doctype html>...", "mudancas": ["..."]} com a página completa corrigida.`;

// Página da camada: o mesmo contrato do EXP-343 (events.js + footage.js, __seek puro em t).
const LAYER_SYSTEM = (duration, brand) => `Você é motion designer. O vídeo já está filmado e cortado no tempo da narração (${duration.toFixed(2)} s, 1080×1920, 24 fps). Você cria só a camada gráfica por cima: texto na tela, legendas, cartões de palavra-chave e a assinatura da marca. Entregue UMA página HTML que será gravada quadro a quadro; a narração já está pronta.
Contrato técnico (obrigatório):
- Antes do seu código a página carrega <script src="events.js"></script> (window.WORDS: cada palavra falada {w, raw, s, e}; window.CAPTIONS: legendas {text, start, end}) e <script src="footage.js"></script>, que põe o vídeo filmado em tela cheia (<img id="footage">, z-index 0) e define window.footage(t), assíncrona. No início do seu __seek, chame await footage(t). Desenhe a sua camada acima (z-index ≥ 1) e não altere o #footage.
- Exponha window.__comp = {width:1080, height:1920, fps:24, duration:${duration.toFixed(4)}} e window.__seek = async (t) => {...}; __seek é função pura de t (nada de requestAnimationFrame, transições ou animações CSS, Date.now ou aleatório sem semente).
- Única fonte externa permitida: Google Fonts (<link> de fonts.googleapis.com); nenhum outro arquivo, imagem ou biblioteca.
Regras de marca e de leitura:
- A marca é "${brand.name || "a marca"}" escrita em tipografia${brand.fonts ? ` (${brand.fonts})` : ""}; não desenhe logotipo, símbolo ou ícone que a marca não tem.${brand.colors ? ` Cores da marca: ${brand.colors}.` : ""}
${LAYER_RULES}
Retorne somente {"html": "<!doctype html>..."} com a página completa.`;

export function createStudio({ store, storage, platform, observability, model, tts = geminiTts(), fetchImpl = fetch, creditsPerUsd = 1000 }) {
  // Toda chamada paga passa pelo registro de custo: entra nos créditos da conta e da marca.
  // O nome da etapa vai como "system" do registro: é ele que dá a função (Narração, Imagem, Vídeo) no painel de custos.
  const paid = (owner, workspace, label, provider, run) => { const call = observability.instrument(Object.assign((s, d, observe) => run(observe), { modelName: label }), { owner, route: "/api/estudio", provider, runTag: "estudio", workspace }); return () => call(label, null); };
  const path = (job, name) => `${job.user_id}/${job.id}/${name}`;
  const own = async (user, id) => { const job = await store.get(id); if (!job || job.user_id !== user.id) throw Object.assign(new Error("Trabalho do estúdio não encontrado."), { status: 404 }); return job; };
  // Um novo estado da etapa substitui o anterior: um erro velho não fica pendurado numa etapa que já deu certo.
  const setStep = (job, step, status, extra = {}) => { const { error, ...prev } = job.state.steps[step] || {}; job.state.steps[step] = { ...prev, status, ...extra, at: new Date().toISOString() }; };
  const reviewer = (user, job) => model(REVIEW_MODEL, user.id, job.workspace);
  // Cena e grafismo de todos os planos numa chamada; sem resposta útil, a direção limpa (sceneFallback).
  async function scenes(user, job) {
    if (job.state.shots.every((s) => s.scene)) return;
    let usage = {}, planos = [];
    try {
      const out = await reviewer(user, job)(SCENE_SYSTEM, { marca: { paleta: paletteOf(job.state.brand) }, planos: job.state.shots.map((s) => ({ plano: s.n, segundos: s.seconds, fala: s.speech, direcao: s.visual })) }, (u) => { usage = { ...usage, ...u }; });
      planos = Array.isArray(out?.planos) ? out.planos : [];
    } catch { /* a direção limpa serve de cena */ }
    spend(job, "revisao", usage.cost ?? 0);
    for (const shot of job.state.shots) {
      const p = planos.find((x) => Number(x.plano) === shot.n);
      shot.scene = String(p?.cena || "").trim().slice(0, 800) || sceneFallback(shot.visual);
      shot.graphics = String(p?.grafismo || "").trim().slice(0, 800) || null;
    }
  }
  // Texto escrito numa imagem ou clipe: { texto: [...], onde } ou { erro } (a checagem não decide sozinha).
  async function writtenText(user, job, media) {
    let usage = {};
    try {
      const out = await reviewer(user, job)(TEXT_CHECK_SYSTEM, { pedido: "Liste o texto escrito.", ...media }, (u) => { usage = { ...usage, ...u }; });
      spend(job, "revisao", usage.cost ?? 0);
      const texto = (Array.isArray(out?.texto) ? out.texto : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
      return { texto, onde: texto.length ? String(out?.onde || "").slice(0, 300) : "" };
    } catch (e) { spend(job, "revisao", usage.cost ?? 0); return { texto: [], erro: `Checagem de texto não concluída: ${e.message}`.slice(0, 300) }; }
  }
  const spend = (job, step, usd) => { job.state.spent = { ...(job.state.spent || {}), [step]: Math.round(((job.state.spent?.[step] || 0) + (usd || 0)) * 1e4) / 1e4 }; };

  async function view(job) {
    if (!job) return null;
    const s = job.state;
    const files = [s.narration?.path, ...s.shots.flatMap((x) => [x.image?.path, x.clip?.path]), s.layer?.path, s.render?.path].filter(Boolean);
    const links = await storage.signMany(files, 3600);
    const link = (p) => (p ? links[p] || null : null);
    const spent = Object.values(s.spent || {}).reduce((a, b) => a + b, 0);
    return {
      id: job.id, piece_id: job.piece_id, status: job.status, steps: s.steps, routes: s.routes,
      estimate: { ...s.cost, credits: Math.round(s.cost.total * creditsPerUsd) }, spent: { usd: Math.round(spent * 1e4) / 1e4, credits: Math.round(spent * creditsPerUsd) },
      duration: s.timeline?.duration || s.seconds,
      narration: s.narration ? { url: link(s.narration.path), seconds: s.narration.seconds } : null,
      shots: s.shots.map((x) => ({ id: x.id, n: x.n, seconds: x.seconds, start: x.start, end: x.end, speech: x.speech, visual: x.visual, scene: x.scene || null, image: x.image && { url: link(x.image.path), approved: Boolean(x.image.approved), text: x.image.check?.texto || [], checkError: x.image.check?.erro || null }, clip: x.clip && { status: x.clip.status, url: link(x.clip.path), error: x.clip.error, text: x.clip.check?.texto || [], checkError: x.clip.check?.erro || null } })),
      layer: s.layer ? { url: link(s.layer.path), model: s.layer.model } : null,
      render: s.render ? { url: link(s.render.path), status: s.render.status, qa: s.render.qa, review: s.render.review || null, at: s.render.at } : null,
    };
  }

  return {
    view,
    async forPiece(user, pieceId) { return view(await store.forPiece(user.id, pieceId)); },

    // Um trabalho por peça de vídeo, com o plano e a estimativa pela política atual de mídia.
    async create(user, { workspace, piece, brand }) {
      if (!piece?.id || !VIDEO_FORMATS.includes(piece.format)) throw new Error("O estúdio produz peças de vídeo (Reels e outros formatos de vídeo).");
      const scenes = parseScript(piece.body);
      const plan = planStudio(scenes, resolvedMedia(await platform.modelPolicy()));
      const job = { id: crypto.randomUUID(), user_id: user.id, workspace, piece_id: piece.id, status: "rascunho", state: { title: String(piece.title || "").slice(0, 200), format: piece.format, brand: { name: brand?.name, colors: brand?.colors, fonts: brand?.fonts, aesthetic: brand?.aesthetic }, ...plan, spent: {} } };
      return view(await store.save(job));
    },

    async narrate(user, id) {
      const job = await own(user, id);
      setStep(job, "narracao", "em-andamento"); await store.save(job);
      const spoken = [];
      try {
        for (const shot of job.state.shots) {
          const r = await paid(user.id, job.workspace, `Estúdio de Reels · narração · ${TTS.model}`, "google", async (observe) => { const out = await tts(shot.speech); observe(out.usage); return out; })();
          spoken.push(r); spend(job, "narracao", r.usage.cost);
        }
      } catch (e) { setStep(job, "narracao", "erro", { error: e.message }); await store.save(job); throw e; }
      const rate = spoken[0].rate;
      const t = timeline(job.state.shots, spoken.map((x) => ({ seconds: x.seconds })));
      // narração inteira: cada fala começa 0,15 s depois do início do seu plano
      const parts = [];
      t.shots.forEach((shot, i) => { parts.push(silence(0.15, rate), spoken[i].pcm, silence(shot.end - shot.start - 0.15 - spoken[i].seconds, rate)); });
      const audio = wav(Buffer.concat(parts), rate);
      const file = path(job, "narracao.wav");
      await storage.upload(file, audio, "audio/wav");
      job.state.shots = job.state.shots.map((s, i) => ({ ...s, start: t.shots[i].start, end: t.shots[i].end, speechSeconds: t.shots[i].speechSeconds }));
      job.state.timeline = { duration: t.duration, words: t.words, captions: t.captions };
      job.state.narration = { path: file, seconds: t.duration };
      setStep(job, "narracao", "pronto"); job.status = "narrado";
      return view(await store.save(job));
    },

    // Todas as imagens ou só uma (refazer). Uma imagem nova sempre volta para aprovação.
    async images(user, id, { shot: only } = {}) {
      const job = await own(user, id);
      const route = mediaRoute(job.state.routes.image);
      const key = keyOf(route.provider);
      if (!key) throw new Error(`A rota de imagem (${route.label}) precisa da chave do provedor configurada no serviço.`);
      setStep(job, "imagens", "em-andamento"); await store.save(job);
      await scenes(user, job); await store.save(job);
      for (const shot of job.state.shots.filter((s) => !only || s.id === only)) {
        const prompt = [shot.scene, styleOf(job.state.brand), SHOT_RULES].filter(Boolean).join(". ");
        try {
          const r = await paid(user.id, job.workspace, `Estúdio de Reels · imagem · ${route.model}`, route.provider, async (observe) => {
            const out = route.provider === "openrouter" ? await openrouterImage({ model: route.model, prompt }, key, { fetchImpl, provider: routingPolicy() || undefined }) : await nativeGenerate({ provider: route.provider, kind: "image", prompt, model: route.model, aspectRatio: "9:16" }, key, { fetchImpl });
            observe({ cost: out.cost ?? route.usd ?? 0 }); return out;
          })();
          if (r.status !== "completed" || !r.assets?.[0]) throw new Error("O provedor não devolveu a imagem.");
          const ext = r.assets[0].mimeType === "image/jpeg" ? "jpg" : r.assets[0].mimeType === "image/webp" ? "webp" : "png";
          const file = path(job, `${shot.id}-${Date.now()}.${ext}`);
          await storage.upload(file, Buffer.from(r.assets[0].data, "base64"), r.assets[0].mimeType);
          shot.image = { path: file, mime: r.assets[0].mimeType, prompt, approved: false };
          shot.clip = null; // a imagem mudou: o plano filmado precisa ser refeito
          spend(job, "imagens", r.cost ?? route.usd ?? 0);
          shot.image.check = await writtenText(user, job, { __images: [{ mimeType: r.assets[0].mimeType, data: r.assets[0].data }] });
        } catch (e) { shot.image = { ...(shot.image || {}), error: e.message }; }
        await store.save(job);
      }
      const done = job.state.shots.every((s) => s.image?.path);
      setStep(job, "imagens", done ? "aguardando-aprovacao" : "erro", done ? {} : { error: "Algumas imagens não foram geradas; refaça as que faltam." });
      return view(await store.save(job));
    },

    async approve(user, id, { shot, approved = true }) {
      const job = await own(user, id);
      const s = job.state.shots.find((x) => x.id === shot);
      if (!s?.image?.path) throw new Error("Esse plano ainda não tem imagem.");
      s.image.approved = Boolean(approved);
      if (job.state.shots.every((x) => x.image?.approved)) setStep(job, "imagens", "pronto");
      else setStep(job, "imagens", "aguardando-aprovacao");
      return view(await store.save(job));
    },

    // Envia um plano filmado por imagem aprovada; a rota "imagens animadas" não gera vídeo.
    // { shot }: refaz só esse plano (ex.: o clipe veio com texto escrito).
    async video(user, id, { shot: only } = {}) {
      const job = await own(user, id);
      if (!job.state.shots.every((s) => s.image?.approved)) throw new Error("Aprove a imagem de todos os planos antes do vídeo.");
      if (!job.state.timeline) throw new Error("Gere a narração antes do vídeo: ela define a duração de cada plano.");
      const route = mediaRoute(job.state.routes.video);
      if (!job.state.routes.filmed) { setStep(job, "video", "dispensado"); return view(await store.save(job)); }
      const key = keyOf(route.provider);
      if (!key) throw new Error(`A rota de vídeo (${route.label}) precisa da chave do provedor configurada no serviço.`);
      const images = createImageStore(storage);
      if (only && !job.state.shots.some((s) => s.id === only)) throw new Error("Plano não encontrado.");
      await scenes(user, job);
      for (const shot of job.state.shots.filter((s) => (only ? s.id === only : !s.clip || s.clip.status === "falhou"))) {
        const seconds = Math.min(45, Math.max(2, Math.ceil(shot.end - shot.start)));
        try {
          const ref = route.provider === "higgsfield-api" ? [await higgsfieldUploadImage(await images.bytes(shot.image.path), shot.image.mime, key, { fetchImpl })] : [];
          const r = await paid(user.id, job.workspace, `Estúdio de Reels · vídeo · ${route.model}`, route.provider, async (observe) => { const out = await nativeGenerate({ provider: route.provider, kind: "video", model: route.model, prompt: `${shot.scene || sceneFallback(shot.visual)}. Slow, steady camera; keep the subject, colours and framing of the reference image. ${SHOT_RULES}`, aspectRatio: "9:16", seconds, imageUrls: ref, idempotencyKey: `${job.id}-${shot.id}-${shot.image.path}${only ? `-${Date.now()}` : ""}` }, key, { fetchImpl }); observe({ cost: (route.usd ?? 0) * seconds }); return out; })();
          shot.clip = { status: "enviado", remoteId: r.remoteId, provider: route.provider, model: route.model, kind: "video", seconds };
          spend(job, "video", (route.usd ?? 0) * seconds);
        } catch (e) { shot.clip = { status: "falhou", error: e.message }; }
        await store.save(job);
      }
      setStep(job, "video", job.state.shots.some((s) => s.clip?.status === "falhou") ? "erro" : "em-andamento");
      return view(await store.save(job));
    },

    // Confere os planos enviados e guarda os prontos.
    async refreshVideo(user, id) {
      const job = await own(user, id);
      const route = mediaRoute(job.state.routes.video), key = keyOf(route.provider);
      for (const shot of job.state.shots.filter((s) => s.clip?.status === "enviado")) {
        try {
          const r = await nativePoll({ provider: shot.clip.provider, kind: "video", model: shot.clip.model, remoteId: shot.clip.remoteId }, key, { fetchImpl });
          if (r.status === "completed") {
            const file = path(job, `${shot.id}-${Date.now()}.mp4`);
            await storage.upload(file, Buffer.from(r.assets[0].data, "base64"), "video/mp4");
            shot.clip = { ...shot.clip, status: "pronto", path: file };
            shot.clip.check = await writtenText(user, job, { __videos: [{ mimeType: "video/mp4", data: r.assets[0].data }] });
          } else if (r.status === "failed") shot.clip = { ...shot.clip, status: "falhou", error: r.error };
        } catch (e) { shot.clip = { ...shot.clip, error: e.message }; }
      }
      const all = job.state.shots.map((s) => s.clip?.status);
      setStep(job, "video", all.every((x) => x === "pronto") ? "pronto" : all.some((x) => x === "falhou") ? "erro" : "em-andamento");
      return view(await store.save(job));
    },

    async layer(user, id) {
      const job = await own(user, id);
      if (!job.state.timeline) throw new Error("Gere a narração antes da camada.");
      if (job.state.routes.filmed ? !job.state.shots.every((s) => s.clip?.status === "pronto") : !job.state.shots.every((s) => s.image?.approved)) throw new Error("Os planos precisam estar prontos antes da camada.");
      setStep(job, "camada", "em-andamento"); await store.save(job);
      const t = job.state.timeline;
      const data = { marca: job.state.brand, roteiro: job.state.shots.map((s) => ({ plano: s.n, inicio: s.start, fim: s.end, fala: s.speech, direcao: s.visual, grafismo: s.graphics || undefined, filmagem: s.scene || undefined, textoJaNaFilmagem: s.clip?.check?.texto?.length ? s.clip.check.texto : undefined })), duracaoSegundos: t.duration, narracaoPalavraAPalavra: t.words.map((w) => `${w.s.toFixed(2)}–${w.e.toFixed(2)} ${w.raw}`).join("\n"), legendas: t.captions };
      let out, usage = {};
      try { out = await model(job.state.routes.layer, user.id, job.workspace)(LAYER_SYSTEM(t.duration, job.state.brand || {}), data, (u) => { usage = { ...usage, ...u }; }); }
      catch (e) { setStep(job, "camada", "erro", { error: e.message }); await store.save(job); throw e; }
      const html = String(out?.html || "");
      if (!/__seek/.test(html) || !/footage\.js/.test(html) || !/events\.js/.test(html)) { setStep(job, "camada", "erro", { error: "A página da camada veio sem o contrato (__seek, events.js, footage.js). Gere de novo." }); return view(await store.save(job)); }
      const file = path(job, `camada-${Date.now()}.html`);
      await storage.upload(file, Buffer.from(html, "utf8"), "text/html");
      job.state.layer = { path: file, model: job.state.routes.layer };
      spend(job, "camada", usage.cost ?? 0); // o registro do modelo já cobra os créditos; aqui só o total do trabalho
      setStep(job, "camada", "pronto");
      return view(await store.save(job));
    },

    async queueRender(user, id) {
      const job = await own(user, id);
      if (!job.state.layer) throw new Error("Escreva a camada antes do render.");
      job.status = "na-fila-render"; job.state.render = { status: "na-fila" };
      setStep(job, "render", "na-fila");
      return view(await store.save(job));
    },
  };
}

function createImageStore(storage) { return { bytes: (p) => storage.download(p) }; }
export const STUDIO_STEP_IDS = STUDIO_STEPS.map(([id]) => id);
