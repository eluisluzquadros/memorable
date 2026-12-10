import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseScript, planStudio, wordTimings, captionsFrom, timeline } from "../src/studio-plan.mjs";
import { resolvedMedia } from "../src/media-catalog.mjs";
import { createStudioStore, createStudio } from "../server/studio.mjs";

const SCRIPT = "CENA 1 · 4s\nFala: Crescer não é só ter mais processos.\nDireção: Corredor de pastas de processos, câmera avançando.\n\nCENA 2 · 6s\nFala: A Esfera.Legal cuida da operação, do capital e da tecnologia.\nDireção: Mesa limpa com uma caneta e papel, luz de janela.";

test("roteiro vira planos e estimativa pela rota de mídia; imagens animadas dispensam o vídeo", () => {
  const scenes = parseScript(SCRIPT);
  assert.deepEqual(scenes.map((s) => [s.n, s.seconds]), [[1, 4], [2, 6]]);
  assert.match(scenes[1].speech, /Esfera\.Legal cuida/);
  const plan = planStudio(scenes, resolvedMedia({}));
  assert.equal(plan.routes.video, "higgsfield-api:happy-wan-720p");
  assert.equal(plan.cost.video, 1); // 10 s × US$ 0,10
  assert.equal(plan.cost.imagens, 0.11); // 2 × US$ 0,055
  assert.equal(plan.steps.video.status, "pendente");
  const cheap = planStudio(scenes, resolvedMedia({ media: { video: "codigo:imagens-animadas" } }));
  assert.equal(cheap.cost.video, 0);
  assert.equal(cheap.steps.video.status, "dispensado");
  assert.throws(() => planStudio([], {}), /não tem cenas/);
});

test("tempos das palavras cobrem a fala, legendas de até 32 caracteres, plano nunca menor que o roteiro", () => {
  const w = wordTimings("Crescer não é só ter mais processos.", 1, 3);
  assert.equal(w[0].s, 1); assert.ok(Math.abs(w.at(-1).e - 3) < 0.01);
  assert.ok(captionsFrom(wordTimings("A Esfera.Legal cuida da operação, do capital e da tecnologia, sem mexer na sua sociedade.", 0, 5)).every((c) => c.text.length <= 32 || !c.text.includes(" ")));
  const shots = planStudio(parseScript(SCRIPT), {}).shots;
  const t = timeline(shots, [{ seconds: 2.5 }, { seconds: 7 }]);
  assert.equal(t.shots[0].end - t.shots[0].start, 4); // a fala cabe nos 4 s do roteiro
  assert.ok(t.shots[1].end - t.shots[1].start >= 7.35); // a fala de 7 s alonga o plano
  assert.equal(t.duration, t.shots.at(-1).end);
});

test("estúdio: narração, imagens com aprovação, vídeo só depois de aprovar tudo, camada e fila de render", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-"));
  const store = createStudioStore(path.join(dir, "s.sqlite"));
  const files = new Map();
  const storage = { ready: true, upload: async (p, b) => files.set(p, b), download: async (p) => files.get(p), signMany: async (ps) => Object.fromEntries(ps.map((p) => [p, `https://s/${p}`])) };
  const calls = [];
  const observability = { instrument: (fn, meta) => async (s, d, o) => { const r = await fn(s, d, (u) => { calls.push({ meta, u, s }); o?.(u); }); return r; } };
  const platform = { modelPolicy: async () => ({ media: { video: "codigo:imagens-animadas" } }) };
  const tts = async (text) => ({ pcm: Buffer.alloc(24000 * 2 * 2), rate: 24000, seconds: 2, usage: { cost: 0.001 } }); // 2 s de silêncio
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const fetchImpl = async (url, options) => { const body = JSON.parse(options.body); assert.deepEqual(body.modalities, ["image", "text"]); assert.equal(body.image_config.aspect_ratio, "9:16"); return new Response(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${png}` } }] } }], usage: { cost: 0.05 } }), { headers: { "Content-Type": "application/json" } }); };
  const model = () => async (system, data, observe) => { observe?.({ cost: 0.3 }); return { html: '<!doctype html><script src="events.js"></script><script src="footage.js"></script><script>window.__comp={};window.__seek=async(t)=>{await footage(t)}</script>' }; };
  process.env.MEMORABLE_AI_KEY ||= "chave-de-teste";
  const studio = createStudio({ store, storage, platform, observability, model, tts, fetchImpl });
  const user = { id: "u1" };
  await assert.rejects(() => studio.create(user, { workspace: "w", piece: { id: "p", format: "Artigo", body: SCRIPT } }), /peças de vídeo/);
  let job = await studio.create(user, { workspace: "w", piece: { id: "p", title: "Reels", format: "Reels", body: SCRIPT }, brand: { name: "Esfera.Legal" } });
  assert.equal(job.steps.video.status, "dispensado");
  job = await studio.narrate(user, job.id);
  assert.equal(job.steps.narracao.status, "pronto");
  assert.ok(job.narration.url);
  assert.ok(calls.some((c) => c.s.startsWith("Estúdio de Reels · narração")));
  job = await studio.images(user, job.id);
  assert.equal(job.steps.imagens.status, "aguardando-aprovacao");
  assert.ok(job.shots.every((s) => s.image?.url && !s.image.approved));
  await assert.rejects(() => studio.layer(user, job.id), /planos precisam estar prontos/);
  job = await studio.approve(user, job.id, { shot: "plano-1" });
  assert.equal(job.steps.imagens.status, "aguardando-aprovacao");
  job = await studio.approve(user, job.id, { shot: "plano-2" });
  assert.equal(job.steps.imagens.status, "pronto");
  job = await studio.layer(user, job.id);
  assert.equal(job.steps.camada.status, "pronto");
  job = await studio.queueRender(user, job.id);
  assert.equal(job.status, "na-fila-render");
  assert.equal((await store.queued()).length, 1);
  assert.ok(job.spent.credits > 0);
  await assert.rejects(() => studio.narrate({ id: "outra" }, job.id), /não encontrado/);
});
