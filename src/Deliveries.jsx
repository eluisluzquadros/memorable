import React, { useContext, useEffect, useState } from "react";
import { Package, Trophy, Download, Eye, EyeOff } from "lucide-react";
import { AppContext } from "./context";
import { useCurrency } from "./CurrencyControls";
import { rateNote } from "./currency.mjs";
import { QualityCostChart } from "./QualityCostChart";
import "./deliveries.css";

const minutes = (s) => (Number.isFinite(s) && s > 0 ? (s < 60 ? `${Math.round(s)} s` : `${(s / 60).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} min`) : "—");
const kindOf = (mime = "") => (mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "image");

function DocView({ file }) {
  return (
    <details className="dl-doc">
      <summary>{file.label}{file.note && <small>{file.note}</small>}</summary>
      <pre tabIndex={0}>{file.text}</pre>
    </details>
  );
}

function FileView({ file, title, detail }) {
  if (file.text != null) return <DocView file={file} />;
  const kind = kindOf(file.mime);
  if (!file.url) return <figure className="dl-file is-missing"><p className="dl-missing">{title}: arquivo indisponível no momento.</p></figure>;
  const media = kind === "video" ? <video src={`${file.url}#t=0.5`} controls preload="metadata" playsInline />
    : kind === "audio" ? <audio src={file.url} controls preload="none" />
    : <img src={file.url} alt={title} />;
  return (
    <figure className={`dl-file is-${kind}${file.vertical === false ? " is-wide" : ""}`}>
      {media}
      <figcaption>
        <span>{title}{detail && <small>{detail}</small>}</span>
        <a href={file.url} download target="_blank" rel="noopener noreferrer" aria-label={`Baixar ${title}`}><Download size={15} /></a>
      </figcaption>
    </figure>
  );
}

function Facts({ facts, money }) {
  if (!facts?.length) return null;
  return (
    <dl className="dl-facts">
      {facts.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>{f.usd != null ? money(f.usd) : f.value}{f.hint && <small>{f.hint}</small>}</dd>
        </div>
      ))}
    </dl>
  );
}

function Steps({ steps }) {
  if (!steps?.length) return null;
  return (
    <details className="dl-steps" open>
      <summary>Etapas</summary>
      <ol>{steps.map((s) => <li key={s.title}><b>{s.title}</b>{s.text && <span> {s.text}</span>}</li>)}</ol>
    </details>
  );
}

const fileDetail = (f, money) => [f.model, f.costUsd != null ? money(f.costUsd) : null, f.note].filter(Boolean).join(" · ") || null;

function BlindTest({ test, files, money }) {
  const [revealed, setRevealed] = useState(false);
  const list = files.filter((f) => f.group === test.group).sort((a, b) => String(a.letter).localeCompare(String(b.letter)));
  return (
    <section className="dl-blind" aria-label={test.title}>
      <header>
        <h3>{test.title}</h3>
        {test.question && <p>{test.question}</p>}
      </header>
      <div className="dl-files">
        {list.map((f) => revealed
          ? <FileView key={f.path} file={f} title={`${f.letter} · ${f.label}`} detail={fileDetail(f, money)} />
          : <FileView key={f.path} file={f} title={`Versão ${f.letter}`} />)}
      </div>
      <button className="button" onClick={() => setRevealed((v) => !v)} aria-pressed={revealed}>
        {revealed ? <><EyeOff size={16} /> Esconder gabarito</> : <><Eye size={16} /> Revelar quem é quem</>}
      </button>
      {revealed && (test.result || test.judge) && (
        <div className="dl-verdict">
          {test.result && <p><Trophy size={15} /> {test.result}</p>}
          {test.judge && <p className="dl-judge">{test.judge}</p>}
        </div>
      )}
    </section>
  );
}

function BenchmarkTable({ table, money }) {
  if (!table.rows.length) return null; // a round with no judge scores shows its blind tests and files only
  const ranked = table.rows.some((r) => r.rank);
  return (
    <section className="dl-bench" aria-label={table.title}>
      <h3>{table.experiment} · {table.title}</h3>
      {table.decision && <p className="dl-decision"><Trophy size={15} /> {table.decision}</p>}
      <div className="dl-table-wrap">
        <table>
          <thead>
            <tr>{ranked && <th scope="col">Posição</th>}<th scope="col">Modelo</th><th scope="col">Qualidade</th><th scope="col">Tempo de geração</th><th scope="col">Custo por segundo</th></tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.model} className={r.winner ? "is-winner" : undefined}>
                {ranked && <td>{r.rank ? `${r.rank}º` : "—"}</td>}
                <th scope="row">{r.model}{(r.note || r.votes) && <small>{[r.votes, r.note].filter(Boolean).join(" · ")}</small>}</th>
                <td>{r.quality}</td>
                <td>{minutes(r.seconds)}</td>
                <td>{r.perSecond != null ? <>{money(r.perSecond)}/s<small>{money(r.costUsd)} por {r.videoSeconds} s{r.videoSeconds !== 30 ? ` · ≈ ${money(r.perSecond * 30)} por 30 s` : ""}</small></> : r.costUsd != null ? money(r.costUsd) : "—"}{r.credits != null && <small>{r.credits} créditos</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.method && <p className="dl-method">Método: {table.method}.</p>}
    </section>
  );
}

function FileGroups({ files, blindGroups, money }) {
  const loose = files.filter((f) => !blindGroups.has(f.group));
  const groups = [...new Set(loose.map((f) => f.group || ""))];
  return groups.map((g) => (
    <section key={g || "arquivos"} className="dl-group" aria-label={g || "Arquivos"}>
      {g && <h3>{g}</h3>}
      <div className={loose.some((f) => (f.group || "") === g && f.text != null) ? "dl-docs" : "dl-files"}>{loose.filter((f) => (f.group || "") === g).map((f) => <FileView key={f.path || f.label} file={f} title={f.label} detail={fileDetail(f, money)} />)}</div>
    </section>
  ));
}

export function Deliveries() {
  const { state } = useContext(AppContext);
  const currency = useCurrency();
  const [data, setData] = useState(null), [error, setError] = useState("");
  useEffect(() => {
    setData(null); setError("");
    fetch(`/api/deliveries?workspace=${encodeURIComponent(state.workspace)}`)
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); })
      .catch(() => setError("Não foi possível carregar as entregas. Tente de novo em instantes."));
  }, [state.workspace]);
  const money = (usd) => currency.money(usd);

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Entregas</h1>
          <p>Peças finalizadas e resultados de benchmark desta marca: o que foi gerado, as etapas, os testes cegos, o modelo usado e o custo de produção.</p>
        </div>
      </div>
      {error && <p className="validation-warning" role="alert">{error}</p>}
      {!data && !error && <p className="dl-loading">Carregando entregas…</p>}
      {data && !data.deliveries.length && (
        <section className="r-panel dl-empty"><Package size={22} /><p>Ainda não há entregas para esta marca.</p></section>
      )}
      {data?.deliveries.length > 1 && (
        <nav className="dl-index" aria-label="Entregas desta marca">
          {data.deliveries.map((d) => <a key={d.id} href={`#dl-${d.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`dl-${d.id}`)?.scrollIntoView({ behavior: "smooth" }); }}>{d.experiment && <b>{d.experiment}</b>} {d.title}</a>)}
        </nav>
      )}
      {data?.deliveries.map((d) => {
        const blindGroups = new Set((d.blind || []).map((b) => b.group));
        return (
          <section key={d.id} className="r-panel dl-card" aria-labelledby={`dl-${d.id}`}>
            <header>
              {d.experiment && <span className="dl-tag">{d.experiment}</span>}
              <h2 id={`dl-${d.id}`}>{d.title}</h2>
              {d.summary && <p>{d.summary}</p>}
            </header>
            <Facts facts={d.facts} money={money} />
            <Steps steps={d.steps} />
            <FileGroups files={d.files} blindGroups={blindGroups} money={money} />
            {(d.blind || []).map((b) => <BlindTest key={b.group} test={b} files={d.files} money={money} />)}
            {d.chart?.filter((r) => r.cost > 0 && Number.isFinite(r.mean)).length > 1 && (
              <section className="dl-bench" aria-label="Nota × custo">
                <h3>Nota × custo{d.kind === "overview" ? " · todas as rodadas" : ""}</h3>
                <p className="dl-method">Nota dos juízes de 1 a 5 (no EXP-337, a nota do juiz Gemini de 0 a 10 dividida por 2) por custo de cada segundo de vídeo gerado. O anel marca o escolhido no voto cego. Só entram filmes com nota de juiz.</p>
                <QualityCostChart rows={d.chart} unit="segundo de vídeo" qualifyLegend={false} pickLegend="Escolhido no voto cego" labelsFor={(r) => (r.voted ? ["voto cego"] : [])} />
              </section>
            )}
            {d.kind !== "overview" && d.tables.map((t) => <BenchmarkTable key={t.id} table={t} money={money} />)}
          </section>
        );
      })}
      {data?.deliveries.length > 0 && <p className="dl-rate">Valores convertidos de dólar: {rateNote(currency)}.</p>}
    </>
  );
}
