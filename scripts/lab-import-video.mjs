// Registra no laboratório (bench_runs/bench_items, Supabase) os benchmarks de vídeo rodados fora dele:
// EXP-332 (filme em código por 7 LLMs × Higgsfield × híbrido), EXP-333 (redução de custo do Seedance),
// EXP-337 (HappyWan × MAGI-2 × Seedance) e EXP-339 (peças do teste cego, só código).
// Fonte dos números: EXPERIMENT_LEDGER.md (skyvidya-home), .runtime/video/bench/resultado.json e ranking-gemini.json,
// logs da API Higgsfield em reels-v2/hf/*.log. Idempotente (upsert por chave): pode rodar de novo.
// Eixos: qualidade (voto cego do usuário = decisivo; juízes como sinal), velocidade (seconds = tempo de geração ou de
// escrita do modelo, sem render), custo (cost_usd real; credits quando pago em créditos do MCP).
// config.openrouter_usd = parte do gasto paga ao OpenRouter (o resto foi Higgsfield), para o billCheck do painel.
//   node --env-file=.env scripts/lab-import-video.mjs
import fs from "node:fs";
process.env.MEMORAVEL_DB = "postgres";
const { createLabStore } = await import("../server/lab.mjs");
const { closePool } = await import("../server/sql.mjs");
const store = createLabStore();

const CREDIT_USD = 2.4 / 75; // MAGI-2: 75 créditos ≈ US$ 2,40 no plano do MCP (EXP-337)
const BRIEF = { id: "reels-esfera-conecta-30s", title: "Reels Esfera Conecta, 30 s, 9:16 (cenário reels-v2)", format: "Vídeo curto (Reels)" };
let total = 0;

async function put(run, items) {
  await store.saveRun({ task: "video", status: "done", ...run, config: { briefs: [BRIEF], ...(run.config || {}) } });
  for (const i of items) {
    // output.videoSeconds: length of the film this cost bought, so costs compare per second of video.
    const { videoSeconds, ...item } = i;
    // Never undo the single ranking: an item judged in EXP-342 keeps its score, its ranking and the user's votes.
    const key = `${run.id}|${run.brief_id || BRIEF.id}|video|${i.model}`;
    const prev = await store.item(key);
    if (prev?.scores?.exp342) { item.mean = prev.mean; item.scores = { ...(item.scores || {}), ...prev.scores }; }
    await store.saveItem({ run_id: run.id, brief_id: run.brief_id || BRIEF.id, role: "video", status: "done", created_at: run.created_at, ...item, output: { ...(item.output || {}), videoSeconds: videoSeconds ?? run.videoSeconds }, key: `${run.id}|${run.brief_id || BRIEF.id}|video|${i.model}` });
    total++;
  }
  console.log(`${run.id}: ${items.length} candidatos`);
}

// ---------- EXP-332 ----------
{
  const res = JSON.parse(fs.readFileSync(".runtime/video/bench/resultado.json", "utf8"));
  const rank = JSON.parse(fs.readFileSync(".runtime/video/bench/ranking-gemini.json", "utf8")).results || [];
  const pos = (m) => { const p = rank.map((r) => (r.ranking || []).indexOf(m) + 1).filter((x) => x > 0); return p.length ? +(p.reduce((a, b) => a + b, 0) / p.length).toFixed(2) : null; };
  const special = {
    "higgsfield/seedance-2.5": { provider: "higgsfield", cost_usd: 15.0, seconds: (7.5 + 4.5 + 10.7) * 60, output: { path: ".runtime/video/bench/higgsfield-seedance-2-5/video.mp4", notes: "2 rascunhos 480p + final 720p de 30 s pela API; custo real pelo painel" } },
    "hibrido/codigo+seedance-2.5": { provider: "higgsfield", cost_usd: 0, seconds: 0, output: { notes: "reaproveita o take do Seedance: custo marginal zero" } },
    "anthropic/claude-opus-5.5-direto": { provider: "claude-code", cost_usd: 0, output: { notes: "referência escrita na sessão do Claude Code (assinatura), sem custo por chamada medido" } },
  };
  const items = res.map((x) => ({
    model: x.model,
    provider: special[x.model]?.provider || "openrouter",
    output: { path: `.runtime/video/bench/${x.model.replace(/[/.+]/g, "-").replace(/-+/g, "-")}/video.mp4`, writeSeconds: x.writeSeconds ?? null, renderSeconds: x.renderSeconds ?? null, ...(special[x.model]?.output || {}) },
    checks: { qaProblems: x.qaProblems ?? null },
    scores: { ...x.scores, gemini_comparativo: { posicao_media: pos(x.model), rodadas: rank.length }, ...(x.model === "higgsfield/seedance-2.5" ? { usuario: { voto_cego: "preferido (1º)" } } : {}) },
    mean: x.mean,
    cost_usd: special[x.model]?.cost_usd ?? x.cost_usd,
    seconds: special[x.model]?.seconds ?? x.writeSeconds ?? null,
  }));
  await put({
    id: "EXP-332", experiment: "EXP-332", videoSeconds: 30, title: "Vídeo · Reels 30 s: filme em código (7 LLMs) × Higgsfield Seedance 2.5 × híbrido", created_at: "2026-11-24T23:00:00.000Z",
    budget_usd: 30, spent_usd: 26.05,
    config: { openrouter_usd: 11.05, method: "mesmo cenário, narração e trilha; juízes de folha de contato (1–5), juiz Gemini que assiste ao MP4 (2 ordens), voto cego do usuário no celular (decisivo)", decision: "preferido do usuário: Higgsfield Seedance 2.5 (I)" },
    notes: "Gasto: US$ 4,33 de escrita dos 7 LLMs + US$ 6,72 de tentativas perdidas (Fable 5.2 e Neon esgotaram tokens) + US$ 15 do Seedance. Fable 5.2 entregou só com raciocínio baixo. 5 dos 7 LLMs inventaram um símbolo para a marca.",
  }, items);
}

// ---------- EXP-333 ----------
await put({
  id: "EXP-333", experiment: "EXP-333", videoSeconds: 30, title: "Vídeo · redução de custo do Seedance 2.5 (sem rascunho, 15 s × 30 s, 480p × 720p)", created_at: "2026-11-24T23:30:00.000Z",
  budget_usd: 6, spent_usd: 9.96,
  config: { openrouter_usd: 0.69, method: "imagens por plano aprovadas pelo agente + uma geração Seedance; mesma camada de texto e áudio do I; juiz Gemini (4 rodadas) e voto cego do usuário", decision: "Seedance 30 s 480p sem rascunho empata com o I a ~28 % do custo (regra no VIDEO_PLAYBOOK §2)" },
  notes: "Inclui US$ 0,69 de 12 imagens de referência (Nano Banana via OpenRouter), compartilhadas por todos os candidatos.",
}, [
  { model: "higgsfield/seedance-2.5 · 30s · rascunhos+720p (I)", provider: "higgsfield", cost_usd: 15.0, seconds: (7.5 + 4.5 + 10.7) * 60, scores: { gemini_comparativo: { posicao_media: 1.75, rodadas: 4 }, usuario: { voto_cego: "preferido contra W/X/Y; empate com Q" } } },
  { model: "higgsfield/seedance-2.5 · 15s · 480p (X)", videoSeconds: 15, provider: "higgsfield", cost_usd: 1.76 + 0.69, seconds: 236, scores: { gemini_comparativo: { posicao_media: 1.75, rodadas: 4 }, usuario: { voto_cego: "abaixo do I" } } },
  { model: "higgsfield/seedance-2.5 · 15s · 720p (Y)", videoSeconds: 15, provider: "higgsfield", cost_usd: 3.98 + 0.69, seconds: 445, scores: { gemini_comparativo: { posicao_media: 3.5, rodadas: 4 }, usuario: { voto_cego: "abaixo do I" } } },
  { model: "codigo/previa-imagens-animadas (W)", provider: "openrouter", cost_usd: 0.69, seconds: null, scores: { gemini_comparativo: { posicao_media: 3.0, rodadas: 4 }, usuario: { voto_cego: "abaixo do I" } } },
  { model: "higgsfield/seedance-2.5 · 30s · 480p sem rascunho (Q)", provider: "higgsfield", cost_usd: 3.53 + 0.69, seconds: null, checks: { notes: "caneta não traçou (linha pronta desde o 1º quadro)" }, scores: { gemini_comparativo: { resultado: "1 a 1 contra o I, decidido pela ordem" }, usuario: { voto_cego: "empate com o I" } } },
]);

// ---------- EXP-337 ----------
const pen = "plano 2 (caneta) refeito com a referência de círculo fino";
await put({
  id: "EXP-337", experiment: "EXP-337", videoSeconds: 30, title: "Vídeo · HappyWan × MAGI-2 × Seedance 2.5 (mesmo roteiro, mesma camada de texto)", created_at: "2026-12-08T23:30:00.000Z",
  budget_usd: 10, spent_usd: 9.34,
  config: { openrouter_usd: 0.0537, method: "mesmas 12 imagens e prompt, 30 s 9:16 sem áudio, uma geração cada; re-edição pelos cortes; juiz Gemini às cegas; voto cego do usuário (decisivo)", decision: "padrão de vídeo filmado: HappyWan 720p (US$ 3,00/30 s); 480p para rascunho", usdPerCredit: CREDIT_USD },
  notes: "Juiz Gemini não discrimina (posição média 3,0 para todos). Custo do plano 2 refeito: HappyWan 6/11 créditos, MAGI-2 10 créditos, Seedance ~US$ 1,53 pela API. Velocidade: tempo da fila até o vídeo pronto, no dia de lançamento do HappyWan (fila longa).",
}, [
  { model: "alibaba/happy-wan · 30s · 720p (U)", mean: +(7.75 / 2).toFixed(2), provider: "higgsfield", cost_usd: 3.0, seconds: 1619, output: { path: "D:/Memoravel/runtime-video/bench/happywan-30s-720p-final/video.mp4" }, checks: { cortes: "±0,05 s", pen }, scores: { gemini_comparativo: { posicao_media: 3.0, nota_media: 7.75 }, usuario: { voto_cego: "preferido (1º)" } } },
  { model: "alibaba/happy-wan · 30s · 480p (R)", mean: +(7.9 / 2).toFixed(2), provider: "higgsfield", cost_usd: 1.5, seconds: 1680, checks: { cortes: "±0,05 s", pen, notes: "tempo aproximado (a consulta caiu; arquivo baixado depois)" }, scores: { gemini_comparativo: { posicao_media: 3.0, nota_media: 7.9 } } },
  { model: "sand-ai/magi-2 · 30s · 1080p (L)", mean: +(7.55 / 2).toFixed(2), provider: "higgsfield-mcp", cost_usd: +(75 * CREDIT_USD).toFixed(2), credits: 75, seconds: 1207, checks: { cortes: "12/12 planos, ≤0,12 s (plano 8 +1,4 s)", defeitos: "volta extra no círculo; caneta pula", pen, notes: "tempo é limite superior (11–20 min)" }, scores: { gemini_comparativo: { posicao_media: 3.0, nota_media: 7.55 } } },
  { model: "higgsfield/seedance-2.5 · 30s · 480p (N = Q)", mean: +(7.7 / 2).toFixed(2), provider: "higgsfield", cost_usd: 3.53, seconds: null, checks: { defeitos: "círculo surge sem traçar", pen }, scores: { gemini_comparativo: { posicao_media: 3.0, nota_media: 7.7 } } },
  { model: "higgsfield/seedance-2.5 · 30s · rascunhos+720p (K = I)", mean: +(7.65 / 2).toFixed(2), provider: "higgsfield", cost_usd: 15.0, seconds: (7.5 + 4.5 + 10.7) * 60, checks: { pen }, scores: { gemini_comparativo: { posicao_media: 3.0, nota_media: 7.65 } } },
]);

// ---------- EXP-339 ----------
await put({
  id: "EXP-339", experiment: "EXP-339", videoSeconds: 21.5, title: "Teste cego × time humano da Esfera.Legal: carrossel + Reels feitos só em código", created_at: "2026-12-09T12:00:00.000Z",
  task: "video", status: "running", budget_usd: 5, spent_usd: 0, brief_id: "esfera-lancamento",
  config: { summary: false, openrouter_usd: 0, briefs: [{ id: "esfera-lancamento", title: "Mesmo briefing do carrossel de lançamento @aesferalegal (200 mil ações/mês; Capital, Geração de oportunidade, CRM e gestão)", format: "Carrossel 4:5 + Reels 21,5 s" }], method: "diretor de marketing mostra aos CEOs, sem rótulo, junto com peças do time humano", criterio: "acerto 'qual é IA' ≤ 60 % e preferência pela nossa ≥ 40 %" },
  notes: "Aguardando a apresentação aos CEOs. Nenhum modelo de imagem ou vídeo pago: texto, layout, esfera, animação e trilha em código.",
}, [
  { model: "codigo/carrossel-4-cards (Claude Opus 5.5 na sessão)", provider: "claude-code", cost_usd: 0, seconds: null, output: { path: "D:/Memoravel/exp-339/carrossel/final/" } },
  { model: "codigo/reels-21s (Claude Opus 5.5 na sessão)", provider: "claude-code", cost_usd: 0, seconds: 220, output: { path: "D:/Memoravel/exp-339/reels-nosso/reels-esfera-v4.mp4", notes: "seconds = render local" }, checks: { qa: "1080×1920 24 fps CFR, BT.709, −14,7 LUFS, sem tempo morto" } },
]);

console.log(`${total} candidatos registrados.`);
await closePool();
