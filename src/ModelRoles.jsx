import React, { useContext, useEffect, useState } from "react";
import { AppContext } from "./context";
import { profileWriters } from "./model-roles.mjs";
import { profileToMedia } from "./media-catalog.mjs";
import { formatMoney } from "./currency.mjs";
import { useCurrency } from "./CurrencyControls";

const ROLES = [
  ["writer", "Redator", "Escreve as versões e aplica as recomendações do refino."],
  ["reviewer", "Revisor", "Aponta o que melhorar, sempre com recomendação, na geração e no refino."],
  ["judge", "Juiz cego", "Compara a versão atual com a refinada sem saber quem escreveu."],
];
const family = (id = "") => id.split("/")[0];
const PROFILES = [["essencial", "Essencial"], ["equilibrado", "Equilibrado"], ["excelencia", "Excelência"]];
const short = (id = "") => id.split("/").pop();
const num = (v) => v.toFixed(2).replace(".", ",");
// Prices arrive in dollars per million tokens; shown in the chosen currency ("R$ 5,40 / 27,00 por 1M tokens").
const price = (m) => (m.input != null && m.output != null ? ` · ${formatMoney(Number(m.input), 2)} / ${formatMoney(Number(m.output), 2).replace(/^[^\d]+/, "")} por 1M tokens` : "");

// Which model plays each role. The account's choice wins over the service defaults.
export function ModelRoles() {
  const { notify } = useContext(AppContext);
  useCurrency();
  // The policy is the platform's: one for every account, saved on the server (only administrators reach it).
  const [policy, setPolicy] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  const [lab, setLab] = useState(null);
  useEffect(() => {
    // Profiles measured by the model lab (Time de agentes > Laboratório); absent without an account.
    fetch("/api/lab").then((r) => (r.ok ? r.json() : null)).then((d) => setLab(d?.summary || null)).catch(() => {});
  }, []);
  useEffect(() => {
    fetch("/api/platform/models").then((r) => r.json()).then((d) => setPolicy(d.policy || {})).catch(() => setError("Serviço local indisponível."));
  }, []);
  useEffect(() => {
    fetch("/api/models")
      .then((r) => r.json())
      .then(setCatalog)
      .catch(() => setError("Serviço local indisponível."));
  }, []);
  const roles = policy || {};
  const admin = policy !== null;
  const chosen = (role) => roles[role] || catalog?.roleDefaults?.[role] || catalog?.defaultModel;
  const sameFamily = catalog?.roleDefaults && family(chosen("judge")) === family(chosen("writer"));
  const save = async (next, message) => {
    try {
      const response = await fetch("/api/platform/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ policy: next }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setPolicy(data.policy);
      notify(message);
    } catch (e) {
      notify(e.message || "Não foi possível salvar.", true);
    }
  };
  const change = (role, value) => save({ ...roles, [role]: value || undefined }, "Modelo da função atualizado para todas as contas. Vale para as próximas gerações e refinos.");
  const inCatalog = (model) => catalog?.models?.some((m) => m.id === model && m.available !== false);
  const setWriters = (writerByFormat, message) => save({ ...roles, writerByFormat }, message);
  const setFormatWriter = (format, model) => {
    const next = { ...(roles.writerByFormat || {}) };
    if (model) next[format] = model; else delete next[format];
    setWriters(next, `Redator de ${format} atualizado. Vale para as próximas gerações.`);
  };
  // Imagem e vídeo: a rota de cada função e os perfis de vídeo medidos no laboratório (EXP-342).
  const media = roles.media || {};
  const mediaCat = catalog?.media;
  const routeOf = (id) => mediaCat?.routes.find((r) => r.id === id);
  const currentMedia = (role) => media[role] || mediaCat?.defaults?.[role];
  const videoLab = lab?.byFormat?.["Vídeo curto (Reels)"];
  const videoPicks = videoLab?.profiles?.video;
  const setMedia = (next, message) => save({ ...roles, media: { ...media, ...next } }, message);
  const routePrice = (r) => (r.usd == null ? "custo não medido" : r.per === "segundo" ? (r.usd === 0 ? "sem custo de geração" : `${formatMoney(r.usd, 3)}/s · ≈ ${formatMoney(r.usd * 30, 2)} por 30 s`) : `${formatMoney(r.usd, 3)} por imagem`);
  const applyVideoProfile = (id, name) => {
    const next = profileToMedia(videoPicks?.[id] || "");
    if (!next.video) return notify(`O perfil ${name} não corresponde a uma rota de vídeo do catálogo.`, true);
    setMedia(next, `Perfil ${name} aplicado a vídeo: ${routeOf(next.video)?.label}${next.layer ? ` com a camada de ${short(next.layer)}` : ""}.`);
  };
  const applyProfile = (id, name) => {
    const next = profileWriters(lab.byFormat, id, inCatalog);
    setWriters(next, `Perfil ${name} aplicado em ${Object.keys(next).length} formatos. Os demais usam o Redator geral.`);
  };
  return (
    <section className="r-panel mr-panel">
      <h2>Quem faz o quê</h2>
      <p>Cada função do time pode usar um modelo diferente, e a escolha vale para todas as contas: os clientes não escolhem modelo. Quem escreve não deve ser quem avalia: compare qualidade, tempo e preço antes de trocar.</p>
      {error && <p className="form-error">{error}</p>}
      {catalog && !catalog.roleDefaults && <p className="field-help">Configure um provedor de IA no serviço para escolher modelos.</p>}
      {catalog?.roleDefaults && (
        <div className="mr-grid">
          {ROLES.map(([role, label, help]) => (
            <label key={role}>
              {label}
              <select value={roles[role] || ""} disabled={!admin || !catalog.modelChoice} onChange={(e) => change(role, e.target.value)}>
                <option value="">Padrão do serviço · {catalog.roleDefaults[role]}</option>
                {catalog.models
                  .filter((m) => m.available !== false)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}{price(m)}
                    </option>
                  ))}
              </select>
              <small className="field-help">{help}</small>
            </label>
          ))}
        </div>
      )}
      {lab?.byFormat && catalog?.modelChoice && (
        <div className="mr-profiles">
          <h3>Redator por tipo de conteúdo</h3>
          <p className="field-help">Do Laboratório: o melhor redator muda com o formato, por isso cada tipo é medido e escolhido separado. Formato sem escolha usa o Redator acima. Só entram modelos acima do piso de qualidade.</p>
          <div className="mr-apply">
            {PROFILES.map(([id, name]) => (
              <button key={id} type="button" className="button secondary" disabled={!admin} onClick={() => applyProfile(id, name)}>Aplicar {name} a todos</button>
            ))}
          </div>
          <ul>
            {(lab.formats || []).map((format) => {
              const picks = lab.byFormat[format]?.profiles?.redator;
              const current = roles.writerByFormat?.[format] || "";
              const options = picks ? [...new Set(PROFILES.map(([id]) => picks[id]))].filter(inCatalog) : [];
              const row = (model) => lab.byFormat[format].models.find((m) => m.task === "redator" && m.model === model);
              const label = (model) => {
                const names = PROFILES.filter(([id]) => picks?.[id] === model).map(([, n]) => n).join(" e ");
                const r = row(model);
                return `${names} · ${short(model)}${r ? ` · nota ${num(r.mean)} · ${formatMoney(r.cost, 4)} por texto` : ""}`;
              };
              return (
                <li key={format}>
                  <span><b>{format}</b></span>
                  {options.length ? (
                    <select aria-label={`Redator de ${format}`} value={current} disabled={!admin} onChange={(e) => setFormatWriter(format, e.target.value)}>
                      <option value="">Redator geral · {short(chosen("writer"))}</option>
                      {current && !options.includes(current) && <option value={current}>{short(current)} (escolhido antes)</option>}
                      {options.map((model) => <option key={model} value={model}>{label(model)}</option>)}
                    </select>
                  ) : (
                    <small className="field-help">Nenhum modelo passou no piso ainda; usa o Redator geral.</small>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {mediaCat && (
        <div className="mr-profiles mr-media">
          <h3>Imagem e vídeo</h3>
          <p className="field-help">Do Laboratório (EXP-328 a EXP-343): texto, marca e legendas são sempre escritos em código pela camada; o modelo de vídeo só faz os planos filmados. A escolha vale para todas as contas e é o ponto de partida do painel Mídia.</p>
          {videoPicks && (
            <div className="mr-apply">
              {PROFILES.map(([id, name]) => {
                const m = profileToMedia(videoPicks[id] || "");
                return <button key={id} type="button" className="button secondary" disabled={!admin || !m.video} onClick={() => applyVideoProfile(id, name)} title={videoPicks[id]}>Vídeo {name}: {routeOf(m.video)?.label || "—"}{m.layer ? ` + ${short(m.layer)}` : ""}</button>;
              })}
            </div>
          )}
          <div className="mr-grid">
            {mediaCat.roles.filter(([role]) => role !== "layer").map(([role, label, help]) => (
              <label key={role}>
                {label}
                <select value={media[role] || ""} disabled={!admin} onChange={(e) => setMedia({ [role]: e.target.value || undefined }, `${label}: ${routeOf(e.target.value)?.label || "padrão do serviço"}. Vale para as próximas gerações.`)}>
                  <option value="">Padrão · {routeOf(mediaCat.defaults[role])?.label}</option>
                  {mediaCat.routes.filter((r) => r.role === role).map((r) => <option key={r.id} value={r.id}>{r.label} · {routePrice(r)}</option>)}
                </select>
                <small className="field-help">{help} {routeOf(currentMedia(role))?.evidence}</small>
              </label>
            ))}
            <label>
              Camada de texto e animação
              <select value={media.layer || ""} disabled={!admin || !catalog.modelChoice} onChange={(e) => setMedia({ layer: e.target.value || undefined }, `Camada de texto: ${short(e.target.value || mediaCat.defaults.layer)}. Vale para as próximas gerações.`)}>
                <option value="">Padrão · {short(mediaCat.defaults.layer)}</option>
                {(catalog.models || []).filter((m) => m.available !== false).map((m) => <option key={m.id} value={m.id}>{m.label}{price(m)}</option>)}
              </select>
              <small className="field-help">{mediaCat.roles.find(([r]) => r === "layer")?.[2]} EXP-343: Claude Opus 5.5 escreveu a melhor camada no torneio e no voto cego (Opus &gt; Gemini Neon &gt; Claude Sonnet).</small>
            </label>
          </div>
          <p className="field-help">Narração (Gemini TTS, voz Charon, escolhida no EXP-328) e trilha (sintetizada em código) entram com o estúdio de Reels.</p>
        </div>
      )}
      {catalog?.roleDefaults && !catalog.modelChoice && <p className="field-help">O serviço usa Claude direto na Anthropic; a escolha por função exige o OpenRouter.</p>}
      {sameFamily && <p className="mr-warning">O juiz cego é da mesma família do redator ({family(chosen("writer"))}). Prefira outra família para que ele não favoreça o próprio estilo.</p>}
    </section>
  );
}
