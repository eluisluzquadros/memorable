import React, { useContext, useEffect, useState } from "react";
import { Clapperboard, Check, RefreshCw, Play, Film } from "lucide-react";
import { AppContext } from "./context";
import { longFetch } from "./long-fetch.mjs";
import { STUDIO_STEPS } from "./studio-plan.mjs";
import "./reels-studio.css";

// Estúdio de Reels: produz o vídeo da peça a partir do roteiro aprovado, uma etapa por vez, mostrando o custo em
// créditos antes de gastar. Rotas de mídia e voz vêm do "Quem faz o quê" da plataforma.
const STATUS = { pendente: "A fazer", "em-andamento": "Em andamento", "aguardando-aprovacao": "Aguardando sua aprovação", pronto: "Pronto", erro: "Com erro", dispensado: "Não se aplica", "na-fila": "Na fila de render" };
const credits = (n) => `${Math.round(n || 0).toLocaleString("pt-BR")} créditos`;

async function call(url, body) {
  const response = await longFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Não foi possível concluir esta etapa.");
  return data.job;
}

function brandOf(state) {
  const dna = state.brandDNA?.[state.workspace] || {};
  const name = (state.workspaces || []).find((w) => w.id === state.workspace)?.name;
  // cores e fontes do DNA vêm como { value, origin, ... }; texto solto também vale
  const list = (v) => (Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? x.value || x.name || "" : x)).filter(Boolean).join(", ") : v || "");
  return { name, colors: [dna.primary, dna.secondary, list(dna.colors)].filter(Boolean).join(", "), fonts: [dna.headingFont || list(dna.fonts), dna.bodyFont].filter(Boolean).join(", "), aesthetic: list(dna.aesthetic) };
}

// O que a revisão da camada fez e o que sobrou (da camada ou da filmagem).
function ReviewNote({ review }) {
  const left = [...(review.camada || []), ...(review.filmagem || [])];
  return (
    <div className={`rs-review ${review.aprovado ? "is-ok" : ""}`}>
      <p className="field-help">
        <b>Revisão da camada:</b> {review.aprovado ? "sem texto repetido, sobreposto ou fora da área segura." : `${left.length + (review.medidor?.length || 0)} ponto(s) para olhar.`}
        {review.correcoes > 0 && ` ${review.correcoes} correção(ões) automática(s) na camada.`}
        {review.erro && ` A revisão não terminou (${review.erro}).`}
      </p>
      {left.length > 0 && (
        <ul>{left.map((p, i) => <li key={i}><b>{p.origem === "filmagem" ? "Filmagem" : "Camada"}</b> · {p.instante} · {p.problema}{p.origem === "filmagem" && " Refaça o plano na etapa de vídeo."}</li>)}</ul>
      )}
      {review.medidor?.length > 0 && <ul>{review.medidor.map((m, i) => <li key={`m${i}`}><b>Medidor</b> · {m}</li>)}</ul>}
    </div>
  );
}

export function ReelsStudio({ piece }) {
  const { state, notify } = useContext(AppContext);
  const [job, setJob] = useState(undefined), [busy, setBusy] = useState(""), [error, setError] = useState("");
  useEffect(() => { fetch(`/api/estudio?piece=${encodeURIComponent(piece.id)}`).then((r) => r.json()).then((d) => setJob(d.job || null)).catch(() => setJob(null)); }, [piece.id]);
  const run = async (label, fn) => {
    setBusy(label); setError("");
    try { const next = await fn(); if (next) setJob(next); } catch (e) { setError(e.message); notify?.(e.message, true); } finally { setBusy(""); }
  };
  const step = (etapa, extra = {}) => run(etapa + (extra.shot || ""), () => call("/api/estudio/etapa", { id: job.id, etapa, workspace: state.workspace, ...extra }));
  const create = () => run("criar", () => call("/api/estudio/criar", { workspace: state.workspace, piece: { id: piece.id, title: piece.title, body: piece.body, format: piece.format }, brand: brandOf(state) }));
  const st = (id) => job?.steps?.[id]?.status || "pendente";
  const ready = (id) => st(id) === "pronto" || st(id) === "dispensado";

  if (job === undefined) return null;
  return (
    <section className="r-panel rs-panel" aria-labelledby={`rs-${piece.id}`}>
      <header className="rs-head">
        <Clapperboard size={20} aria-hidden="true" />
        <div>
          <h3 id={`rs-${piece.id}`}>Estúdio de Reels</h3>
          <p className="field-help">Produz o vídeo desta peça a partir do roteiro: narração, imagens por plano, vídeo, camada de texto e render. Cada etapa mostra o custo antes; você aprova as imagens.</p>
        </div>
      </header>
      {error && <p className="validation-warning" role="alert">{error}</p>}
      {!job ? (
        <button className="button primary" onClick={create} disabled={Boolean(busy)}>{busy === "criar" ? "Preparando…" : "Preparar o estúdio"}</button>
      ) : (
        <>
          <p className="rs-estimate">
            {job.shots.length} planos · {Math.round(job.duration || 0)} s · estimativa {credits(job.estimate.credits)} · gasto até agora {credits(job.spent.credits)}
            <small>Vídeo: {job.routes.filmed ? job.routes.video?.split(":")[1] : "imagens animadas em código"} · camada: {job.routes.layer?.split("/").pop()}</small>
          </p>
          <ol className="rs-steps">
            {STUDIO_STEPS.map(([id, name, help]) => (
              <li key={id} className={`rs-step is-${st(id)}`}>
                <div className="rs-step-head">
                  <b>{name}</b>
                  <span className="rs-status">{STATUS[st(id)] || st(id)}</span>
                  {job.estimate[id] > 0 && <small>≈ {credits(job.estimate[id] * 1000)}</small>}
                </div>
                <p className="field-help">{help}</p>
                {job.steps?.[id]?.error && <p className="rs-error">{job.steps[id].error}</p>}

                {id === "narracao" && (
                  <>
                    {job.narration?.url && <audio controls src={job.narration.url} preload="none" />}
                    <button className="button secondary" disabled={Boolean(busy)} onClick={() => step("narracao")}>{busy === "narracao" ? "Narrando…" : job.narration ? "Narrar de novo" : "Gerar narração"}</button>
                  </>
                )}

                {id === "imagens" && (
                  <>
                    {job.shots.some((s) => s.image) && (
                      <div className="rs-shots">
                        {job.shots.map((s) => (
                          <figure key={s.id} className={s.image?.approved ? "is-approved" : ""}>
                            {s.image?.url ? <img src={s.image.url} alt={`Plano ${s.n}: ${s.visual}`} /> : <div className="rs-empty">Sem imagem</div>}
                            <figcaption>
                              <span>Plano {s.n} · {(s.end != null ? s.end - s.start : s.seconds).toFixed(1)} s</span>
                              <span className="rs-actions">
                                <button type="button" className="text-button" disabled={!s.image?.url || Boolean(busy)} onClick={() => step("aprovar", { shot: s.id, approved: !s.image?.approved })} aria-pressed={Boolean(s.image?.approved)}><Check size={14} /> {s.image?.approved ? "Aprovada" : "Aprovar"}</button>
                                <button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => step("imagens", { shot: s.id })}><RefreshCw size={14} /> {busy === `imagens${s.id}` ? "Refazendo…" : "Refazer"}</button>
                              </span>
                              {s.image?.text?.length > 0 && <small className="rs-warn" role="note">A imagem veio com texto escrito ({s.image.text.join(", ")}). O texto entra depois, na camada; refaça esta imagem.</small>}
                            </figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                    <button className="button secondary" disabled={Boolean(busy)} onClick={() => step("imagens")}>{busy === "imagens" ? "Gerando imagens…" : job.shots.some((s) => s.image) ? "Gerar todas de novo" : "Gerar imagens"}</button>
                  </>
                )}

                {id === "video" && job.routes.filmed && (
                  <>
                    {job.shots.some((s) => s.clip) && (
                      <ul className="rs-clips">{job.shots.map((s) => (
                        <li key={s.id}>
                          Plano {s.n}: {s.clip?.status || "—"}{s.clip?.url && <> · <a href={s.clip.url} target="_blank" rel="noopener noreferrer">ver</a></>}{s.clip?.error && <small> · {s.clip.error}</small>}
                          {s.clip?.text?.length > 0 && <small className="rs-warn" role="note">O clipe veio com texto escrito ({s.clip.text.join(", ")}), que vai brigar com a camada.</small>}
                          {s.clip && s.clip.status !== "enviado" && <button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => step("video", { shot: s.id })}><RefreshCw size={14} /> {busy === `video${s.id}` ? "Enviando…" : "Refazer este plano"}</button>}
                        </li>
                      ))}</ul>
                    )}
                    <span className="rs-actions">
                      <button className="button secondary" disabled={Boolean(busy) || !ready("imagens") || !ready("narracao")} onClick={() => step("video")}>{busy === "video" ? "Enviando…" : "Gerar vídeo dos planos"}</button>
                      {job.shots.some((s) => s.clip?.status === "enviado") && <button className="button secondary" disabled={Boolean(busy)} onClick={() => step("atualizar")}><RefreshCw size={14} /> {busy === "atualizar" ? "Conferindo…" : "Atualizar"}</button>}
                    </span>
                  </>
                )}

                {id === "camada" && (
                  <button className="button secondary" disabled={Boolean(busy) || !ready("narracao") || !ready("imagens") || (job.routes.filmed && !ready("video"))} onClick={() => step("camada")}>{busy === "camada" ? "Escrevendo…" : job.layer ? "Escrever de novo" : "Escrever a camada"}</button>
                )}

                {id === "render" && (
                  <>
                    {job.render?.url && <video className="rs-final" src={`${job.render.url}#t=0.5`} controls preload="metadata" playsInline />}
                    {job.render?.qa && <p className="field-help">Checagem: {job.render.qa}</p>}
                    {job.render?.review && <ReviewNote review={job.render.review} />}
                    {st("render") === "na-fila" && <p className="field-help"><Film size={14} /> Na fila: o render roda no computador da equipe e o vídeo aparece aqui quando ficar pronto.</p>}
                    <button className="button primary" disabled={Boolean(busy) || !ready("camada")} onClick={() => step("render")}><Play size={14} /> {job.render ? "Renderizar de novo" : "Enviar para render"}</button>
                  </>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
