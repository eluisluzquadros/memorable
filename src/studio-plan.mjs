// Estúdio de Reels: o plano de um vídeo a partir do roteiro aprovado de uma peça, sem efeitos colaterais.
// Etapas (cada uma com custo estimado antes de gastar): narração → imagens por plano (aprovação) → vídeo por plano
// (a rota do "Quem faz o quê") → camada de texto em código → render local → checagem → entrega.
import { MEDIA_ROUTES, mediaRoute, MEDIA_DEFAULTS } from "./media-catalog.mjs";

export const STUDIO_STEPS = [
  ["narracao", "Narração", "Voz Gemini TTS (Charon), uma fala por cena, com o tempo de cada palavra."],
  ["imagens", "Imagens por plano", "Uma imagem de referência por cena, sem texto. Aprove ou refaça cada uma."],
  ["video", "Vídeo por plano", "Os planos filmados, a partir de cada imagem, pela rota escolhida em \"Quem faz o quê\"."],
  ["camada", "Camada de texto", "Texto na tela, legendas e marca escritos em código sobre os planos."],
  ["render", "Render e revisão", "Monta o vídeo final, revisa texto repetido, sobreposto ou fora da área segura, corrige a camada se precisar e confere formato, cor, som e cortes."],
];
export const TTS = { model: "gemini-2.5-flash-preview-tts", voice: "Charon", usdPerSecond: 0.0003 }; // ~25 tokens de áudio/s a US$ 10/M
export const LAYER_USD = 0.4; // escrita da camada pelo Claude Opus 5.5 (EXP-343: US$ 0,37)
// Revisão: separa a cena filmável do grafismo, confere se imagem e clipe vieram com texto escrito e revisa o Reels
// pronto. Modelo de visão barato do catálogo (lê imagem e vídeo pelo OpenRouter).
export const REVIEW_MODEL = "google/gemini-3.8-flash";
export const REVIEW_USD = { base: 0.03, perShot: 0.01 }; // cena + revisão final; por plano, imagem + clipe
export const LAYER_FIX_USD = 0.2; // só quando a revisão acha problema na camada (até 2 rodadas)
const MIN_SHOT = 2; // o HappyWan aceita de 2 a 45 s por geração

// "CENA 1 · 5s\nFala: ...\nDireção: ..." (scriptBody de production.mjs) → cenas.
export function parseScript(body = "") {
  const scenes = [];
  for (const block of String(body).split(/\n(?=CENA\s+\d+)/i)) {
    const head = block.match(/CENA\s+(\d+)\s*·\s*(\d+(?:[.,]\d+)?)\s*s/i);
    if (!head) continue;
    const speech = (block.match(/Fala:\s*([\s\S]*?)(?=\nDireção:|$)/i)?.[1] || "").trim();
    const visual = (block.match(/Direção:\s*([\s\S]*)$/i)?.[1] || "").trim();
    scenes.push({ n: Number(head[1]), seconds: Number(head[2].replace(",", ".")), speech, visual });
  }
  return scenes;
}

// Planos e custo estimado. media = resolvedMedia(policy) (rotas escolhidas na plataforma).
export function planStudio(scenes, media = {}) {
  if (!scenes.length) throw new Error("O roteiro não tem cenas no formato \"CENA n · Xs / Fala / Direção\".");
  if (scenes.some((s) => !s.speech || !s.visual)) throw new Error("Toda cena precisa de fala e de direção visual.");
  const image = mediaRoute(media.image?.id || MEDIA_DEFAULTS.image), video = mediaRoute(media.video?.id || MEDIA_DEFAULTS.video);
  const shots = scenes.map((s, i) => ({ id: `plano-${i + 1}`, n: i + 1, seconds: Math.max(MIN_SHOT, s.seconds), speech: s.speech, visual: s.visual, image: null, clip: null }));
  const seconds = shots.reduce((n, s) => n + s.seconds, 0);
  const filmed = video && video.provider !== "codigo";
  const cost = {
    narracao: Math.round(seconds * TTS.usdPerSecond * 1e4) / 1e4,
    imagens: Math.round(shots.length * (image?.usd ?? 0.055) * 1e4) / 1e4,
    video: filmed ? Math.round(shots.reduce((n, s) => n + Math.ceil(s.seconds), 0) * (video.usd ?? 0) * 1e4) / 1e4 : 0,
    camada: LAYER_USD,
    revisao: Math.round((REVIEW_USD.base + shots.length * REVIEW_USD.perShot) * 1e4) / 1e4,
    render: 0,
  };
  cost.total = Math.round(Object.values(cost).reduce((a, b) => a + b, 0) * 1e4) / 1e4;
  return {
    shots, seconds,
    routes: { image: image?.id, video: video?.id, layer: media.layer || MEDIA_DEFAULTS.layer, filmed },
    cost,
    steps: Object.fromEntries(STUDIO_STEPS.map(([id]) => [id, { status: id === "video" && !filmed ? "dispensado" : "pendente" }])),
  };
}

// Tempo de cada palavra dentro de uma fala de duração conhecida (proporcional ao tamanho da palavra, com uma pausa
// curta depois de vírgula e ponto). Basta para sincronizar texto e legenda com a voz.
export function wordTimings(text, start, end) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const weight = (w) => w.replace(/[^\p{L}\p{N}]/gu, "").length + 2 + (/[.!?]$/.test(w) ? 4 : /[,;:]$/.test(w) ? 2 : 0);
  const total = words.reduce((n, w) => n + weight(w), 0) || 1;
  let t = start;
  return words.map((w) => { const d = ((end - start) * weight(w)) / total; const item = { w: w.replace(/[^\p{L}\p{N}-]/gu, "").toLowerCase(), raw: w, s: Math.round(t * 1000) / 1000, e: Math.round((t + d) * 1000) / 1000 }; t += d; return item; });
}

// Legendas de até `max` caracteres por linha, quebradas em fim de frase ou quando a linha enche.
export function captionsFrom(words, max = 26) { // KB: legenda 9:16 com 22–26 caracteres por linha
  const caps = [];
  let cur = [];
  const flush = () => { if (cur.length) caps.push({ text: cur.map((w) => w.raw).join(" "), start: cur[0].s, end: cur.at(-1).e }); cur = []; };
  for (const w of words) {
    if (cur.length && [...cur, w].map((x) => x.raw).join(" ").length > max) flush();
    cur.push(w);
    if (/[.!?]$/.test(w.raw)) flush();
  }
  flush();
  return caps;
}

// Cronograma final a partir das falas narradas: cada plano dura o que a fala dura (mais um respiro), nunca menos que
// o planejado no roteiro. Devolve os planos com início e fim, as palavras e as legendas.
export function timeline(shots, spoken, breath = 0.35) {
  let t = 0;
  const words = [], out = [];
  shots.forEach((shot, i) => {
    const speech = spoken[i]?.seconds ?? 0;
    const dur = Math.max(shot.seconds, Math.round((speech + breath) * 100) / 100);
    words.push(...wordTimings(shot.speech, t + 0.15, t + 0.15 + speech));
    out.push({ ...shot, start: Math.round(t * 1000) / 1000, end: Math.round((t + dur) * 1000) / 1000, speechSeconds: speech });
    t += dur;
  });
  return { shots: out, duration: Math.round(t * 1000) / 1000, words, captions: captionsFrom(words) };
}

export const studioRoutesFor = (role) => MEDIA_ROUTES.filter((r) => r.role === role);
