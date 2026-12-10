import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDeliveryStore, createStorage, benchmarkTable, deliveriesView } from "../server/deliveries.mjs";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dl-")), "d.sqlite");

test("a conta só vê as próprias entregas, do workspace pedido, na ordem definida", async () => {
  const store = createDeliveryStore(tmp());
  await store.save({ id: "b", user_id: "u1", workspace: "w1", kind: "benchmark", title: "B", sort: 2 });
  await store.save({ id: "a", user_id: "u1", workspace: "w1", kind: "pieces", title: "A", sort: 1, files: [{ path: "x/1.jpg", mime: "image/jpeg", label: "Card 1" }] });
  await store.save({ id: "c", user_id: "u2", workspace: "w1", kind: "pieces", title: "C" });
  await store.save({ id: "d", user_id: "u1", workspace: "w2", kind: "pieces", title: "D" });
  const list = await store.list("u1", "w1");
  assert.deepEqual(list.map((d) => d.id), ["a", "b"]);
  assert.equal(list[0].files[0].label, "Card 1");
  await store.save({ id: "a", user_id: "u1", workspace: "w1", kind: "pieces", title: "A2", sort: 1 });
  assert.equal((await store.list("u1", "w1"))[0].title, "A2");
});

test("tabela do benchmark põe o vencedor do voto cego primeiro e o resto do mais barato ao mais caro", () => {
  const run = { id: "EXP-337", experiment: "EXP-337", title: "t", config: { decision: "HappyWan 720p" }, spent_usd: 9 };
  const items = [
    { model: "caro", status: "done", cost_usd: 15, seconds: 1362, scores: { gemini_comparativo: { nota_media: 7.65 } } },
    { model: "vencedor", status: "done", cost_usd: 3, seconds: 1619, scores: { usuario: { voto_cego: "preferido (1º)" }, gemini_comparativo: { nota_media: 7.75 } } },
    { model: "barato", status: "done", cost_usd: 1.5, credits: null, scores: {} , mean: 4.2 },
    { model: "falhou", status: "error", cost_usd: 1 },
    { model: "juiz-x", role: "juiz", status: "done", cost_usd: 0.04 },
    { model: "camada · escrita", role: "escrita", status: "done", cost_usd: 0.3 },
    { model: "sem-nota", role: "video", status: "done", cost_usd: 2, mean: null },
  ];
  const t = benchmarkTable(run, items);
  assert.deepEqual(t.rows.map((r) => r.model), ["vencedor", "barato", "caro"]);
  assert.equal(t.rows[0].winner, true);
  assert.match(t.rows[0].quality, /Voto cego: preferido/);
  assert.match(t.rows[1].quality, /Juízes: 4\.2\/5/);
  assert.equal(t.decision, "HappyWan 720p");
});

test("a vista assina os arquivos e monta as tabelas a partir do laboratório", async () => {
  const store = createDeliveryStore(tmp());
  await store.save({ id: "x", user_id: "u1", workspace: "w1", kind: "benchmark", title: "X", runs: ["EXP-1", "nao-existe"], files: [{ path: "p/v.mp4", mime: "video/mp4", label: "Vencedor" }] });
  const lab = { run: async (id) => (id === "EXP-1" ? { id, experiment: "EXP-1", title: "r", config: {} } : null), items: async () => [{ model: "m", status: "done", cost_usd: 2 }] };
  const storage = { ready: true, signMany: async (ps) => Object.fromEntries(ps.map((p) => [p, `https://s/${p}?token=1`])) };
  const v = await deliveriesView({ store, lab, storage }, "u1", "w1");
  assert.equal(v.deliveries[0].files[0].url, "https://s/p/v.mp4?token=1");
  assert.equal(v.deliveries[0].tables.length, 1);
  assert.equal(v.deliveries[0].tables[0].rows[0].costUsd, 2);
});

test("sem Storage configurado os arquivos ficam sem link e o envio recusa", async () => {
  const s = createStorage({ url: "", key: "" });
  assert.equal(s.ready, false);
  assert.equal(await s.sign("a.jpg"), null);
  assert.deepEqual(await s.signMany(["a.jpg"]), {});
  await assert.rejects(() => s.upload("a.jpg", Buffer.from(""), "image/jpeg"), /não configurado/);
});

test("link assinado usa o bucket privado e devolve o endereço completo", async () => {
  let called;
  const fetcher = async (url, opts) => { called = { url, opts }; return { ok: true, json: async () => ({ signedURL: "/object/sign/entregas/a%20b.jpg?token=t" }) }; };
  const s = createStorage({ url: "https://proj.supabase.co/", key: "k", fetcher });
  const url = await s.sign("pasta/a b.jpg", 600);
  assert.equal(called.url, "https://proj.supabase.co/storage/v1/object/sign/entregas/pasta/a%20b.jpg");
  assert.equal(JSON.parse(called.opts.body).expiresIn, 600);
  assert.equal(url, "https://proj.supabase.co/storage/v1/object/sign/entregas/a%20b.jpg?token=t");
});

test("assinatura em lote: uma chamada para todos os arquivos; falha vira arquivo sem link, não erro", async () => {
  let calls = 0;
  const ok = createStorage({ url: "https://p.supabase.co", key: "k", fetcher: async (url, opts) => { calls++; assert.equal(url, "https://p.supabase.co/storage/v1/object/sign/entregas"); assert.deepEqual(JSON.parse(opts.body).paths, ["a.jpg", "b.mp4"]); return { ok: true, json: async () => [{ path: "a.jpg", signedURL: "/object/sign/entregas/a.jpg?token=1" }, { path: "b.mp4", error: "not found", signedURL: null }] }; } });
  assert.deepEqual(await ok.signMany(["a.jpg", "b.mp4"]), { "a.jpg": "https://p.supabase.co/storage/v1/object/sign/entregas/a.jpg?token=1" });
  assert.equal(calls, 1);
  let tries = 0;
  const down = createStorage({ url: "https://p.supabase.co", key: "k", fetcher: async () => { tries++; throw new Error("The operation was aborted due to timeout"); } });
  assert.deepEqual(await down.signMany(["a.jpg"]), {});
  assert.equal(tries, 2);
  let n = 0;
  const flaky = createStorage({ url: "https://p.supabase.co", key: "k", fetcher: async () => { if (n++ === 0) throw new Error("ECONNRESET"); return { ok: true, json: async () => [{ path: "a.jpg", signedURL: "/object/sign/entregas/a.jpg?t=1" }] }; } });
  assert.equal((await flaky.signMany(["a.jpg"]))["a.jpg"], "https://p.supabase.co/storage/v1/object/sign/entregas/a.jpg?t=1");
});
