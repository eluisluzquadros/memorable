// "Quem faz o quê" para imagem e vídeo: as rotas de mídia que a plataforma sabe chamar, com o custo medido e a
// evidência do laboratório. A política da plataforma (modelPolicy.media) escolhe uma rota por função:
//   image  quadros-chave, imagens de referência por plano, capas
//   video  os planos filmados de um vídeo curto (ou nenhum: imagens animadas em código)
//   layer  o LLM que escreve a camada de texto, legendas e marca por cima (e a animação em código)
// Custos em dólar (o provedor cobra em dólar); a tela converte. Preço por segundo de vídeo ou por imagem.
export const MEDIA_ROLES = [
  ["image", "Imagem", "Quadros-chave, imagens de referência por plano e capas."],
  ["video", "Vídeo gerado", "Os planos filmados de um vídeo curto. Texto e marca nunca vêm do modelo de vídeo."],
  ["layer", "Camada de texto e animação", "O LLM que escreve texto na tela, legendas, cartões e marca sobre o vídeo, e a animação em código."],
];

export const MEDIA_ROUTES = [
  // imagem
  { id: "openrouter:google/gemini-nano-banana-2.1", role: "image", provider: "openrouter", model: "google/gemini-nano-banana-2.1", label: "Nano Banana 2.1 (OpenRouter)", usd: 0.055, per: "imagem", evidence: "EXP-333 e EXP-337: exatamente esta rota gerou as 12 imagens de referência de todos os vídeos do benchmark, aprovadas de primeira." },
  { id: "gemini:gemini-3.1-flash-image", role: "image", provider: "gemini", model: "gemini-3.1-flash-image", label: "Gemini 3.1 Flash Image (API do Google)", usd: 0.055, per: "imagem", evidence: "Mesma família do Nano Banana, direto no Google; exige a chave do Google com faturamento ativo." },
  { id: "openai:gpt-image-2", role: "image", provider: "openai", model: "gpt-image-2", label: "GPT Image 2", usd: null, per: "imagem", evidence: "Ainda não medido no laboratório (EXP-341)." },
  { id: "higgsfield-api:soul-standard", role: "image", provider: "higgsfield-api", model: "soul-standard", label: "Higgsfield Soul", usd: null, per: "imagem", evidence: "Ainda não medido no laboratório (EXP-341)." },
  // vídeo
  { id: "higgsfield-api:happy-wan-720p", role: "video", provider: "higgsfield-api", model: "happy-wan-720p", label: "HappyWan 720p (Alibaba Wan 4.0)", usd: 0.1, per: "segundo", labMatch: /happy-wan.*720p|HappyWan 720p/i, evidence: "EXP-337: escolhido no voto cego; EXP-342: base da Excelência e 1º no último voto cego." },
  { id: "higgsfield-api:happy-wan-480p", role: "video", provider: "higgsfield-api", model: "happy-wan-480p", label: "HappyWan 480p (Alibaba Wan 4.0)", usd: 0.05, per: "segundo", labMatch: /happy-wan.*480p|HappyWan 480p/i, evidence: "EXP-342: 9º no ranking único e Equilibrado (metade do custo do 720p)." },
  { id: "higgsfield-api:seedance-2.5-480p", role: "video", provider: "higgsfield-api", model: "seedance-2.5-480p", label: "Seedance 2.5 480p", usd: 0.1173, per: "segundo", labMatch: /seedance-2\.5.*480p/i, evidence: "EXP-333: empatou com o Seedance com rascunhos a ~28% do custo; EXP-342: 8º." },
  { id: "higgsfield-api:seedance-2.5-720p", role: "video", provider: "higgsfield-api", model: "seedance-2.5-720p", label: "Seedance 2.5 720p", usd: 0.2654, per: "segundo", labMatch: /seedance-2\.5.*720p/i, evidence: "EXP-332/333: venceu dois votos cegos com rascunhos (US$ 15 por 30 s); EXP-342: no bloco empatado." },
  { id: "higgsfield-api:kling-2.5-turbo-pro", role: "video", provider: "higgsfield-api", model: "kling-2.5-turbo-pro", label: "Kling 2.5 Turbo Pro", usd: 0.0477, per: "segundo", labMatch: /kling/i, evidence: "EXP-328: nota 1,67 de 5 (método da rodada depois invalidado); sem áudio." },
  { id: "higgsfield-api:hailuo-2.3", role: "video", provider: "higgsfield-api", model: "hailuo-2.3", label: "Hailuo 2.3", usd: null, per: "segundo", evidence: "Ainda não medido no laboratório." },
  { id: "gemini:veo-3.1-generate-preview", role: "video", provider: "gemini", model: "veo-3.1-generate-preview", label: "Veo 3.1 (prévia)", usd: null, per: "segundo", evidence: "Ainda não medido no laboratório." },
  { id: "codigo:imagens-animadas", role: "video", provider: "codigo", model: "imagens-animadas", label: "Sem vídeo gerado: imagens por plano animadas em código", usd: 0, per: "segundo", labMatch: /previa-imagens|imagens-animadas/i, evidence: "EXP-333/342: a opção mais barata da metade de cima do ranking (Essencial); paga só as imagens." },
];

export const mediaRoute = (id) => MEDIA_ROUTES.find((r) => r.id === id) || null;
// Defaults while the platform has not chosen: the Excelência of the lab (EXP-342) for video, the benchmark image model.
export const MEDIA_DEFAULTS = { image: "openrouter:google/gemini-nano-banana-2.1", video: "higgsfield-api:happy-wan-720p", layer: "anthropic/claude-opus-5.5" };

// A lab profile pick (a candidate label of "Vídeo curto (Reels)") → the policy it means. A camada candidate
// ("<llm> · camada sobre HappyWan 720p") sets both the video route and the layer writer.
export function profileToMedia(label = "") {
  const out = {};
  const route = MEDIA_ROUTES.find((r) => r.role === "video" && r.labMatch?.test(label));
  if (route) out.video = route.id;
  if (/ · camada/.test(label)) out.layer = label.split(" · ")[0];
  return out;
}

// Only known routes for each role and a known LLM for the layer; anything else is refused instead of ignored.
export function sanitizeMedia(input, isKnownModel = () => true) {
  if (input == null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("Política de mídia inválida.");
  const media = {};
  for (const role of ["image", "video"]) {
    const id = input[role];
    if (id == null || id === "") continue;
    const route = mediaRoute(id);
    if (!route || route.role !== role) throw new Error(`Rota de mídia fora do catálogo: ${String(id).slice(0, 80)}`);
    media[role] = id;
  }
  if (input.layer != null && input.layer !== "") {
    if (typeof input.layer !== "string" || !isKnownModel(input.layer)) throw new Error(`Modelo fora do catálogo da plataforma: ${String(input.layer).slice(0, 80)}`);
    media.layer = input.layer;
  }
  return Object.keys(media).length ? media : undefined;
}

// What the platform uses now for each role: the chosen route, or the default.
export function resolvedMedia(policy = {}) {
  const pick = (role) => mediaRoute(policy?.media?.[role] || MEDIA_DEFAULTS[role]);
  const image = pick("image"), video = pick("video");
  return {
    image: image && { id: image.id, provider: image.provider, model: image.model, label: image.label },
    video: video && { id: video.id, provider: video.provider, model: video.model, label: video.label },
    layer: policy?.media?.layer || MEDIA_DEFAULTS.layer,
    chosen: { image: Boolean(policy?.media?.image), video: Boolean(policy?.media?.video), layer: Boolean(policy?.media?.layer) },
  };
}
// The catalog as the screen needs it (regular expressions do not travel as JSON).
export const mediaCatalog = () => ({ roles: MEDIA_ROLES, routes: MEDIA_ROUTES.map(({ labMatch, ...r }) => r), defaults: MEDIA_DEFAULTS });
