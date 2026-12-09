// Publica na área "Entregas" da conta demo mktmemoravel (workspace "Escritório de advocacia") o resultado do
// benchmark de modelos de vídeo (EXP-332 → EXP-337) e as peças do teste cego (EXP-339). Os arquivos vão para o
// bucket privado "entregas"; as tabelas do benchmark são lidas do laboratório (scripts/lab-import-video.mjs).
// Idempotente: reenviar sobrescreve os mesmos caminhos e as mesmas entregas.
//   node --env-file=.env scripts/deliveries-publish.mjs
import fs from "node:fs";
process.env.MEMORAVEL_DB = "postgres";
const { createDeliveryStore, createStorage } = await import("../server/deliveries.mjs");
const { openDb, closePool } = await import("../server/sql.mjs");

const EMAIL = "mktmemoravel@gmail.com", WORKSPACE_NAME = "Escritório de advocacia";
const db = openDb(undefined, "");
const user = await db.get("SELECT id FROM users WHERE email=?", EMAIL);
if (!user) throw new Error(`Conta ${EMAIL} não encontrada.`);
const state = await db.get("SELECT document FROM account_state WHERE user_id=?", user.id);
const doc = typeof state.document === "string" ? JSON.parse(state.document) : state.document;
const workspace = doc.workspaces.find((w) => w.name === WORKSPACE_NAME && !w.archived)?.id;
if (!workspace) throw new Error(`Workspace "${WORKSPACE_NAME}" não encontrado.`);

const storage = createStorage(), store = createDeliveryStore();
const MIME = { ".jpg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4" };
async function send(local, key, label) {
  const ext = local.slice(local.lastIndexOf(".")).toLowerCase(), mime = MIME[ext];
  const path = `${user.id}/${key}${ext}`;
  await storage.upload(path, fs.readFileSync(local), mime);
  console.log(`enviado ${path} (${(fs.statSync(local).size / 1e6).toFixed(1)} MB)`);
  return { path, mime, label };
}

// 1 · Benchmark de modelos de vídeo
await store.save({
  id: "bench-video-337", user_id: user.id, workspace, kind: "benchmark", sort: 1, experiment: "EXP-332 → EXP-337",
  title: "Benchmark de modelos de vídeo: qualidade × velocidade × custo",
  summary: "O mesmo Reels de 30 s (Esfera Conecta) feito por 7 LLMs em código e por 3 modelos de vídeo (Seedance 2.5, HappyWan, MAGI-2), sempre com a mesma narração, trilha e camada de texto. Quem decide a qualidade é o voto cego no celular; os juízes automáticos entram como sinal. Vencedor: HappyWan 720p, a um quinto do custo do vencedor anterior.",
  facts: [
    { label: "Modelo vencedor", value: "HappyWan 720p", hint: "Alibaba Wan 4.0, pela API da Higgsfield" },
    { label: "Geração por Reels de 30 s", usd: 3.0, hint: "o vencedor anterior (Seedance com rascunhos) custava US$ 15" },
    { label: "Imagens de referência (12 planos)", usd: 0.69, hint: "Nano Banana via OpenRouter, uma vez por roteiro" },
    { label: "Texto, marca e legendas", value: "Em código", hint: "sem custo de geração; nunca pelo modelo de vídeo" },
  ],
  runs: ["EXP-337", "EXP-333", "EXP-332"],
  files: [await send("D:/Memoravel/runtime-video/bench/happywan-30s-720p-final/video.mp4", "exp-337/vencedor-happywan-720p", "Vencedor: HappyWan 720p")],
});

// 2 · Teste cego contra o time humano
const exp339 = [];
for (let i = 1; i <= 4; i++) exp339.push(await send(`D:/Memoravel/exp-339/carrossel/final/carrossel-${i}.jpg`, `exp-339/carrossel-${i}`, `Carrossel · card ${i}`));
exp339.push(await send("D:/Memoravel/exp-339/reels-nosso/reels-esfera-v4.mp4", "exp-339/reels", "Reels · 21,5 s"));
await store.save({
  id: "exp-339-pecas", user_id: user.id, workspace, kind: "pieces", sort: 2, experiment: "EXP-339",
  title: "Teste cego × time humano: carrossel e Reels da Esfera.Legal",
  summary: "Mesmo briefing do carrossel de lançamento da @aesferalegal (200 mil novas ações por mês; Capital, Geração de oportunidade, CRM e gestão), na identidade da marca. Tudo feito em código: nenhum modelo de imagem ou vídeo pago. Serão mostradas aos CEOs sem identificação, ao lado das peças do time humano.",
  facts: [
    { label: "Modelo", value: "Claude Opus 5.5", hint: "texto, layout, esfera, animação e trilha escritos em código" },
    { label: "Custo de geração", usd: 0, hint: "sem modelo de imagem ou vídeo pago" },
    { label: "Se feito pela API da plataforma", usd: 1.02, hint: "custo de escrever um filme em código com Opus 5.5 (EXP-332)" },
    { label: "Render", value: "≈ 4 min", hint: "Reels no computador local; carrossel em segundos" },
  ],
  runs: [],
  files: exp339,
});

console.log(`2 entregas publicadas para ${EMAIL} · ${WORKSPACE_NAME}`);
await closePool();
