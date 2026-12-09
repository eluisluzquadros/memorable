// Importa material de marca para o acervo de um workspace, pelo mesmo caminho do upload da tela "Material da marca":
// imagens são lidas por um modelo de visão (texto exato + descrição visual) e guardadas no bucket privado "acervo";
// arquivos de texto entram como documento. Cada item vira uma fonte "Conteúdo oficial da marca" (tag dna).
// Antes de salvar, grava uma cópia da revisão atual em account_state_backups. Idempotente pelo nome do arquivo.
//   node --env-file=.env scripts/acervo-import.mjs <email> "<workspace>" "<origem>" <url> <arquivos ou pastas...>
import fs from "node:fs";
import path from "node:path";
process.env.MEMORAVEL_DB = "postgres";
const { ingestFile, describeImage, isImageFile, IMAGE_TYPES } = await import("../server/ingestion.mjs");
const { createStorage } = await import("../server/deliveries.mjs");
const { createAccounts } = await import("../server/accounts.mjs");
const { serverModel } = await import("../server/ai.mjs");
const { enrichReference } = await import("../server/keywords.mjs");
const { openDb, closePool } = await import("../server/sql.mjs");

const [email, workspaceName, origin, url, ...inputs] = process.argv.slice(2);
if (!email || !workspaceName || !origin || !inputs.length) throw new Error("Uso: acervo-import.mjs <email> <workspace> <origem> <url> <arquivos...>");
const files = inputs.flatMap((p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).sort().map((f) => path.join(p, f)) : [p]))
  .filter((f) => isImageFile(f, "") || /\.(md|txt)$/i.test(f));

const db = openDb(undefined, "");
const user = await db.get("SELECT id, name, email FROM users WHERE email=?", email);
if (!user) throw new Error(`Conta ${email} não encontrada.`);
const accounts = createAccounts();
const acervo = createStorage({ bucket: "acervo" });
let spent = { input: 0, output: 0, cost: 0 };
const observe = (u) => { spent.input += u.inputTokens || 0; spent.output += u.outputTokens || 0; spent.cost += u.cost || 0; };
const base = serverModel();
const model = (system, data) => base(system, data, observe);
const retry = async (fn, label) => { for (let a = 1; ; a++) { try { return await fn(); } catch (e) { if (a >= 4) throw e; console.log(`nova tentativa ${a} (${label}): ${e.message.slice(0, 120)}`); await new Promise((r) => setTimeout(r, 3000 * a)); } } };

let { state } = await accounts.read(user);
const workspace = state.workspaces.find((w) => w.name === workspaceName && !w.archived)?.id;
if (!workspace) throw new Error(`Workspace "${workspaceName}" não encontrado.`);
const already = new Set(state.sources.filter((s) => s.workspace === workspace && s.origin === origin).map((s) => s.extraction?.fileName));

const added = [];
for (const file of files) {
  const name = path.basename(file);
  if (already.has(name)) { console.log(`já no acervo: ${name}`); continue; }
  const data = fs.readFileSync(file);
  const input = { name, mimeType: IMAGE_TYPES[name.split(".").pop().toLowerCase()] || "text/markdown", data: data.toString("base64") };
  const read = await retry(() => ingestFile(input, { describe: (img) => describeImage(img, model) }), name);
  let image;
  if (isImageFile(name, "")) {
    const ext = name.split(".").pop().toLowerCase();
    image = { path: `${user.id}/${crypto.randomUUID()}.${ext}`, mimeType: input.mimeType, bytes: data.length };
    await retry(() => acervo.upload(image.path, data, input.mimeType), `envio ${name}`);
  }
  let enriched = {};
  try { enriched = await enrichReference(read, model); } catch { enriched = { keywordSource: "heuristic" }; }
  added.push({
    ...read, ...enriched, ...(image ? { image } : {}),
    id: crypto.randomUUID(), workspace, origin, url: url || "", citable: true, shared: false, editorialRole: "owned",
    date: new Date().toISOString(), feedback: "", demo: false, tags: ["dna", "instagram"],
  });
  console.log(`lido: ${name} → ${read.title}`);
}

if (added.length) {
  // Save against the latest revision; keep a copy of it first.
  for (let attempt = 1; ; attempt++) {
    const current = await accounts.read(user);
    await db.run("INSERT INTO account_state_backups (user_id, revision, document, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING", user.id, current.revision, JSON.stringify(current.state), new Date().toISOString());
    try {
      await accounts.save(user, { state: { ...current.state, sources: [...added, ...current.state.sources] }, revision: current.revision });
      console.log(`backup da revisão ${current.revision} gravado; ${added.length} fontes salvas (revisão ${current.revision + 1}).`);
      break;
    } catch (e) { if (e.status !== 409 || attempt >= 3) throw e; console.log("a conta mudou durante a importação; tentando de novo sobre a revisão nova"); }
  }
}
console.log(`tokens: entrada ${spent.input}, saída ${spent.output}${spent.cost ? `, US$ ${spent.cost.toFixed(4)}` : ""}`);
await closePool();
