import React, { useContext, useEffect, useState } from "react";
import { Package, Trophy, Download } from "lucide-react";
import { AppContext } from "./context";
import { useCurrency } from "./CurrencyControls";
import { rateNote } from "./currency.mjs";
import "./deliveries.css";

const minutes = (s) => (Number.isFinite(s) && s > 0 ? (s < 60 ? `${Math.round(s)} s` : `${(s / 60).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} min`) : "—");

function FileView({ file }) {
  if (!file.url) return <p className="dl-missing">Arquivo indisponível no momento.</p>;
  const media = file.mime?.startsWith("video/")
    ? <video src={file.url} controls preload="metadata" playsInline />
    : <img src={file.url} alt={file.label} />;
  return (
    <figure className={`dl-file ${file.mime?.startsWith("video/") ? "is-video" : "is-image"}`}>
      {media}
      <figcaption>
        <span>{file.label}</span>
        <a href={file.url} download target="_blank" rel="noopener noreferrer" aria-label={`Baixar ${file.label}`}><Download size={15} /></a>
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

function BenchmarkTable({ table, money }) {
  return (
    <section className="dl-bench" aria-label={table.title}>
      <h3>{table.experiment} · {table.title}</h3>
      {table.decision && <p className="dl-decision"><Trophy size={15} /> {table.decision}</p>}
      <div className="dl-table-wrap">
        <table>
          <thead>
            <tr><th scope="col">Modelo</th><th scope="col">Qualidade</th><th scope="col">Velocidade</th><th scope="col">Custo</th></tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.model} className={r.winner ? "is-winner" : undefined}>
                <th scope="row">{r.model}{r.note && <small>{r.note}</small>}</th>
                <td>{r.quality}</td>
                <td>{minutes(r.seconds)}</td>
                <td>{r.costUsd != null ? money(r.costUsd) : "—"}{r.credits != null && <small>{r.credits} créditos</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.method && <p className="dl-method">Método: {table.method}.</p>}
    </section>
  );
}

export function Deliveries() {
  const { state } = useContext(AppContext);
  const currency = useCurrency();
  const [data, setData] = useState(null), [error, setError] = useState("");
  useEffect(() => {
    setData(null); setError("");
    fetch(`/api/deliveries?workspace=${encodeURIComponent(state.workspace)}`)
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); })
      .catch((e) => setError(e.message || "Não foi possível carregar as entregas."));
  }, [state.workspace]);
  const money = (usd) => currency.money(usd);

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Entregas</h1>
          <p>Peças finalizadas e resultados de benchmark desta marca, com o modelo usado e o custo de produção de cada uma.</p>
        </div>
      </div>
      {error && <p className="validation-warning" role="alert">{error}</p>}
      {!data && !error && <p className="dl-loading">Carregando entregas…</p>}
      {data && !data.deliveries.length && (
        <section className="r-panel dl-empty"><Package size={22} /><p>Ainda não há entregas para esta marca.</p></section>
      )}
      {data?.deliveries.map((d) => (
        <section key={d.id} className="r-panel dl-card" aria-labelledby={`dl-${d.id}`}>
          <header>
            {d.experiment && <span className="dl-tag">{d.experiment}</span>}
            <h2 id={`dl-${d.id}`}>{d.title}</h2>
            {d.summary && <p>{d.summary}</p>}
          </header>
          <Facts facts={d.facts} money={money} />
          {d.files.length > 0 && <div className="dl-files">{d.files.map((f) => <FileView key={f.path} file={f} />)}</div>}
          {d.tables.map((t) => <BenchmarkTable key={t.id} table={t} money={money} />)}
        </section>
      ))}
      {data?.deliveries.length > 0 && <p className="dl-rate">Valores convertidos de dólar: {rateNote(currency)}.</p>}
    </>
  );
}
