// Deliveries: finished work handed to an account (pieces, benchmark results), shown in the "Entregas" page.
// Files live in a private Supabase Storage bucket and are served only through short-lived signed links,
// to the account that owns the delivery. A benchmark delivery points at lab rounds (bench_runs/bench_items)
// and its table is built from them on every read, so the lab stays the single source of the numbers.
// steps: what was done, in order. blind: blind tests; files of the test's group are shown by letter until revealed.
import { openDb } from "./sql.mjs";
import { labSummary } from "./lab.mjs";

export const BUCKET = "entregas";
const SCHEMA = `PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT, experiment TEXT, files TEXT NOT NULL DEFAULT '[]', runs TEXT NOT NULL DEFAULT '[]', facts TEXT NOT NULL DEFAULT '[]', steps TEXT NOT NULL DEFAULT '[]', blind TEXT NOT NULL DEFAULT '[]', sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`;

const parse = (v, fallback) => (v == null ? fallback : typeof v === "string" ? JSON.parse(v) : v);
const json = (v) => JSON.stringify(v ?? []);

export function createDeliveryStore(filename) {
  const db = openDb(filename, SCHEMA);
  const row = (r) => r && { ...r, files: parse(r.files, []), runs: parse(r.runs, []), facts: parse(r.facts, []), steps: parse(r.steps, []), blind: parse(r.blind, []), sort: Number(r.sort || 0) };
  return {
    async list(userId, workspace) {
      return (await db.all("SELECT * FROM deliveries WHERE user_id=? AND workspace=? ORDER BY sort, created_at DESC", userId, workspace)).map(row);
    },
    async save(d) {
      await db.run(
        "INSERT INTO deliveries (id, user_id, workspace, kind, title, summary, experiment, files, runs, facts, steps, blind, sort, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, workspace=excluded.workspace, kind=excluded.kind, title=excluded.title, summary=excluded.summary, experiment=excluded.experiment, files=excluded.files, runs=excluded.runs, facts=excluded.facts, steps=excluded.steps, blind=excluded.blind, sort=excluded.sort",
        d.id, d.user_id, d.workspace, d.kind, d.title, d.summary || null, d.experiment || null, json(d.files), json(d.runs), json(d.facts), json(d.steps), json(d.blind), d.sort || 0, d.created_at || new Date().toISOString(),
      );
    },
    close: () => db.close(),
  };
}

// Signed, time-limited link to a private object. Without Storage configured (laptop, tests) files have no link.
export function createStorage({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetcher = fetch, bucket = BUCKET } = {}) {
  const base = url?.trim().replace(/\/$/, "");
  const ready = Boolean(base && key?.trim());
  const headers = () => ({ Authorization: `Bearer ${key.trim()}`, apikey: key.trim() });
  const objectPath = (p) => p.split("/").map(encodeURIComponent).join("/");
  // Até 3 tentativas para erro de rede ou 5xx (Cloudflare 520, gateway); 4xx volta na hora.
  const again = async (send, tries = 3) => {
    for (let n = 1; ; n++) {
      try { const r = await send(); if (r.status < 500 || n >= tries) return r; }
      catch (e) { if (n >= tries) throw e; }
      await new Promise((ok) => setTimeout(ok, 1500 * n));
    }
  };
  return {
    ready,
    // Conexão caída (fetch failed, ETIMEDOUT, 5xx de borda) tenta de novo: o que já foi pago não se perde num envio.
    async sign(path, expiresIn = 3600) {
      if (!ready) return null;
      const r = await fetcher(`${base}/storage/v1/object/sign/${bucket}/${objectPath(path)}`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) return null;
      const d = await r.json();
      return d?.signedURL ? `${base}/storage/v1${d.signedURL}` : null;
    },
    // Every link of a page in one request (POST /object/sign/{bucket} with paths): path → url, null when it failed.
    async signMany(paths, expiresIn = 3600) {
      if (!ready || !paths.length) return {};
      for (let attempt = 1; attempt <= 2; attempt++) try {
        const r = await fetcher(`${base}/storage/v1/object/sign/${bucket}`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn, paths }), signal: AbortSignal.timeout(20000) });
        if (!r.ok) continue;
        const list = await r.json();
        return Object.fromEntries((Array.isArray(list) ? list : []).filter((x) => x?.signedURL && !x.error).map((x) => [x.path, `${base}/storage/v1${x.signedURL}`]));
      } catch { /* one more try: a dropped connection should not leave the page without media */ }
      return {};
    },
    // The bytes of a private object (the local render downloads what the studio produced).
    async download(path) {
      if (!ready) throw new Error("Storage do Supabase não configurado.");
      const r = await again(() => fetcher(`${base}/storage/v1/object/${bucket}/${objectPath(path)}`, { headers: headers(), signal: AbortSignal.timeout(300000) }));
      if (!r.ok) throw new Error(`Falha ao baixar ${path}: HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async upload(path, body, contentType) {
      if (!ready) throw new Error("Storage do Supabase não configurado.");
      // upsert: repetir o envio depois de uma conexão caída não duplica nada
      const r = await again(() => fetcher(`${base}/storage/v1/object/${bucket}/${objectPath(path)}`, { method: "POST", headers: { ...headers(), "Content-Type": contentType, "x-upsert": "true", "cache-control": "3600" }, body }));
      if (!r.ok) throw new Error(`Falha ao enviar ${path}: HTTP ${r.status} ${await r.text()}`);
    },
  };
}

// One line per candidate of a lab round: what the client needs to compare models (quality, speed, cost).
// Quality favours the human blind vote; judge signals come after it. Costs stay in dollars (converted on screen).
export function benchmarkTable(run, items) {
  const quality = (i) => {
    const s = i.scores || {}, parts = [];
    if (s.usuario?.voto_cego) parts.push(`Voto cego: ${s.usuario.voto_cego}`);
    if (Number.isFinite(i.mean)) parts.push(`Juízes: ${Number(i.mean).toFixed(1)}/5`);
    const g = s.gemini_comparativo;
    if (g?.nota_media != null) parts.push(`Gemini: ${g.nota_media}/10`);
    else if (g?.posicao_media != null) parts.push(`Gemini: ${g.posicao_media}º em média`);
    else if (g?.resultado) parts.push(`Gemini: ${g.resultado}`);
    return parts.join(" · ") || "—";
  };
  const winner = (i) => /preferido|1º/.test(i.scores?.usuario?.voto_cego || "");
  // Candidates only: judge calls and plans are costs of the round, not options to compare.
  // Video rows need a judge score: a film nobody scored stays in the blind test and the files, not in the ranking.
  // Candidates only: judge, plan and writing calls are costs of the round, not options to compare.
  const rows = items.filter((i) => i.status === "done" && !["juiz", "plano", "escrita"].includes(i.role) && (i.role !== "video" || Number.isFinite(i.mean))).map((i) => ({
    model: i.model,
    provider: i.provider,
    rank: i.scores?.exp342?.posicao ?? null,
    votes: [i.scores?.usuario?.voto_cego, i.scores?.usuario?.voto_cego_342].filter(Boolean).join(" · ") || null,
    quality: quality(i),
    winner: winner(i),
    seconds: Number.isFinite(i.seconds) ? i.seconds : null,
    costUsd: Number.isFinite(i.cost_usd) ? i.cost_usd : null,
    videoSeconds: (i.output?.videoSeconds ?? i.output?.seconds) || null,
    perSecond: Number.isFinite(i.cost_usd) && (i.output?.videoSeconds ?? i.output?.seconds) > 0 ? i.cost_usd / (i.output?.videoSeconds ?? i.output?.seconds) : null,
    credits: Number.isFinite(i.credits) ? i.credits : null,
    note: [i.checks?.defeitos, i.checks?.notes, i.output?.notes].filter(Boolean).join(" · ") || null,
  }));
  // With the single ranking (EXP-342) the table follows it; otherwise the blind-vote winner first, then cost.
  rows.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || Number(b.winner) - Number(a.winner) || (a.costUsd ?? 1e9) - (b.costUsd ?? 1e9));
  return { id: run.id, experiment: run.experiment, title: run.title, decision: run.config?.decision || null, method: run.config?.method || null, notes: run.notes || null, spentUsd: run.spent_usd, at: run.created_at, rows };
}

// What the Entregas page receives: the account's deliveries, files with signed links, benchmark tables.
export async function deliveriesView({ store, lab, storage }, userId, workspace) {
  const list = await store.list(userId, workspace);
  const links = await storage.signMany(list.flatMap((d) => d.files.map((f) => f.path).filter(Boolean)));
  const out = [];
  for (const d of list) {
    const files = d.files.map((f) => ({ ...f, url: links[f.path] || null }));
    const tables = [], runs = [], items = [];
    for (const id of d.runs) {
      const run = await lab.run(id);
      if (!run) continue;
      const list = await lab.items(id);
      runs.push(run); items.push(...list);
      tables.push(benchmarkTable(run, list));
    }
    // A "ranking" delivery shows one table across its rounds, in the order of the single ranking.
    if (d.kind === "ranking" && runs.length) tables.splice(0, tables.length, { ...benchmarkTable({ id: "ranking", experiment: d.experiment, title: "Ranking único de todos os filmes", config: {} }, items), method: "mesma rubrica de 1 a 5 e os mesmos juízes para todos (Gemini assistindo ao vídeo; Claude Sonnet e GPT Sol nas folhas de contato), nota normalizada por juiz, nenhum modelo julgado pela própria família; torneio de comparação direta entre os 10 melhores, nas duas ordens (só conta a vitória que se repete); desempate por defeitos e legibilidade, checagem automática e custo por segundo" });
    // Quality × cost points of the video candidates in these rounds (same aggregation as the lab panel).
    const chart = runs.length ? labSummary(items, runs.map((r) => ({ ...r, config: { ...r.config, summary: true } }))).models
      .filter((m) => m.task === "video").map(({ model, mean, perSecond, p50, voted, runs: rs }) => ({ model, mean, cost: perSecond, p50, voted, note: rs.join(", ") })) : [];
    out.push({ chart, id: d.id, kind: d.kind, title: d.title, summary: d.summary, experiment: d.experiment, facts: d.facts, steps: d.steps, blind: d.blind, files, tables, created_at: d.created_at });
  }
  return { deliveries: out, storage: storage.ready };
}
