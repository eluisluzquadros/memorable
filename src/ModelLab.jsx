import React, { useEffect, useMemo, useState } from "react";
import "./lab.css";
import { formatMoney, toDisplay, toUsd, rateNote } from "./currency.mjs";
import { useCurrency } from "./CurrencyControls";
import { QualityCostChart } from "./QualityCostChart";

// Model lab: which model does each job best for what it costs, measured by blind judges, and the
// three profiles that come out of it. Method in docs/BENCHMARK_STRATEGY.md.
const TASKS = { redator: "Redator" };
const PROFILES = [["essencial", "Essencial", "O modelo qualificado mais barato"], ["equilibrado", "Equilibrado", "O mais barato a até 0,25 ponto da melhor nota"], ["excelencia", "Excelência", "A maior nota medida"]];
const STATUS = { done: "Concluída", running: "Em andamento", paused: "Pausada", awaiting_credit: "Aguardando crédito", failed: "Falhou" };
// Numbers in Brazilian Portuguese: comma decimals.
const num = (v, digits = 2) => (Number.isFinite(v) ? v.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—");
// Costs arrive in dollars (what the providers charge) and are shown in the currency the person chose.
const usd = (v, digits = 4) => formatMoney(v, digits);
const short = (model) => model.split("/").pop();

// Video: each candidate is one finished film. Quality is the judges' score (1–5) where the round has one; the
// human blind vote decides, so its winners are ringed. No quality floor: one film per candidate is not a sample.
const minutesOf = (s) => (Number.isFinite(s) && s > 0 ? (s < 60 ? `${Math.round(s)} s` : `${num(s / 60, 1)} min`) : "—");
// Video: each candidate is one finished film with a judge score. Costs per second of film (scenes of 11 s, clips of
// 15 s and Reels of 30 s compare). Profiles wait for one judging on a common scale (EXP-342).
const VIDEO_RULES = { essencial: "O mais barato por segundo entre os qualificados (metade de cima do ranking)", equilibrado: "O mais barato do top 10 que custe no máximo 60% da Excelência por segundo", excelencia: "O 1º do ranking único com custo de geração (juízes normalizados + torneio)" };
function VideoLab({ rows, runs, picks }) {
  const ids = new Set(rows.flatMap((r) => r.runs));
  const spent = (runs || []).filter((r) => ids.has(r.id)).reduce((n, r) => n + (Number(r.spent_usd) || 0), 0);
  const sorted = [...rows].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || (b.mean ?? -1) - (a.mean ?? -1) || (a.perSecond ?? 1e9) - (b.perSecond ?? 1e9));
  return (
    <>
      <section className="r-panel lab-stats" aria-label="Resumo do benchmark de vídeo">
        <h3>Este benchmark · vídeo</h3>
        <div className="lab-stat-grid">
          <div><small className="label">Gasto</small><b>{usd(spent, 2)}</b><span>{ids.size} rodadas: geração, imagens, escrita e juízes</span></div>
          <div><small className="label">Candidatos com nota</small><b>{rows.length}</b><span>filmes avaliados por juízes</span></div>
          <div><small className="label">Escolhidos no voto cego</small><b>{rows.filter((r) => r.voted).length}</b><span>sinal humano, ao lado das notas</span></div>
        </div>
      </section>
      {picks ? (
        <div className="lab-profiles">
          {PROFILES.map(([id, name]) => {
            const row = rows.find((r) => r.model === picks[id]);
            return (
              <section className="r-panel" key={id}>
                <small className="label">{name}</small>
                <h3>{row ? row.model : "—"}</h3>
                {row && <p>{row.rank}º no ranking · nota {num(row.mean)} · {usd(row.perSecond, 3)}/s (≈ {usd(row.perSecond * 30, 2)} por 30 s)</p>}
                <p className="field-help">{VIDEO_RULES[id]}</p>
              </section>
            );
          })}
        </div>
      ) : (
        <section className="r-panel">
          <small className="label">Perfis de vídeo</small>
          <h3>Em definição</h3>
          <p>Os perfis saem do ranking único do EXP-342 (mesma rubrica e juízes para todos os filmes, notas normalizadas por juiz e torneio de comparação direta).</p>
        </section>
      )}
      <section className="r-panel">
        <h3>Nota × custo</h3>
        <p className="field-help">Nota única do EXP-342: mesma rubrica de 1 a 5 e os mesmos juízes para todos os filmes, normalizada por juiz (nenhum modelo é julgado pela própria família). A ordem da tabela segue o ranking, que inclui o torneio de comparação direta entre os 10 melhores. O anel marca o escolhido num voto cego.</p>
        <QualityCostChart rows={rows.map((r) => ({ ...r, cost: r.perSecond }))} unit="segundo de vídeo" qualifyLegend={false} pickLegend="Escolhido no voto cego" labelsFor={(r) => (r.voted ? ["voto cego"] : [])} />
        <div className="lab-table-wrap" tabIndex={0} role="region" aria-label="Tabela dos vídeos avaliados">
          <table className="lab-table">
            <caption className="sr-only">Vídeos avaliados</caption>
            <thead><tr><th scope="col">Posição</th><th scope="col">Modelo</th><th scope="col">Nota</th><th scope="col">Custo por segundo</th><th scope="col">Reels de 30 s</th><th scope="col">Tempo de geração</th><th scope="col">Rodada</th><th scope="col">Voto cego</th></tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.model}>
                  <td>{r.rank ? `${r.rank}º` : "—"}</td>
                  <th scope="row">{r.model}</th>
                  <td>{num(r.mean)}</td>
                  <td>{usd(r.perSecond, 3)}</td>
                  <td>{Number.isFinite(r.perSecond) ? `≈ ${usd(r.perSecond * 30, 2)}` : "—"}</td>
                  <td>{minutesOf(r.p50)}</td>
                  <td>{r.runs.join(", ")}</td>
                  <td>{r.voted ? "✓ Escolhido" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="field-help">Animação em código: o custo é o da escrita do filme pelo modelo (o render é local). Vídeo gerado: o custo da geração; as 12 imagens de referência (≈ {usd(0.69, 2)} por roteiro) ficam à parte. Tempo de geração inclui a fila do provedor.</p>
      </section>
    </>
  );
}

function Simulator({ rows, picks }) {
  const current = useCurrency();
  // The budget is kept in dollars and shown in the chosen currency.
  const [budget, setBudget] = useState(20);
  const [period, setPeriod] = useState("mês");
  const [volume, setVolume] = useState(40);
  const options = PROFILES.map(([id, name]) => ({ id, name, row: rows.find((r) => r.model === picks?.[id]) })).filter((o) => o.row);
  const fits = options.filter((o) => o.row.cost * volume <= budget);
  const best = fits.sort((a, b) => b.row.mean - a.row.mean)[0];
  return (
    <section className="r-panel lab-sim">
      <h3>Quanto o seu orçamento compra</h3>
      <div className="field-pair">
        <label>Orçamento ({current.symbol})<input type="number" min="0" step="1" value={Math.round(toDisplay(budget) * 100) / 100} onChange={(e) => setBudget(Math.max(0, toUsd(Number(e.target.value))))} /></label>
        <label>Período<select value={period} onChange={(e) => setPeriod(e.target.value)}><option>semana</option><option>mês</option></select></label>
        <label>Textos no período<input type="number" min="1" step="1" value={volume} onChange={(e) => setVolume(Math.max(1, Number(e.target.value)))} /></label>
      </div>
      {!options.length ? <p className="field-help">Ainda não há modelos qualificados para calcular.</p> : best ? (
        <p><b>{best.name}</b> cabe: {volume} textos por {period} custam cerca de {usd(best.row.cost * volume, 2)} com {short(best.row.model)} como redator (nota {num(best.row.mean)}).</p>
      ) : (
        <p>Nem o perfil Essencial cabe: {volume} textos por {period} custam {usd(options[0].row.cost * volume, 2)}. Reduza o volume ou aumente o orçamento; a plataforma não troca por um modelo abaixo do piso.</p>
      )}
      <p className="field-help">Considera só o custo do Redator, a única função medida até agora. O custo do conteúdo completo (plano, revisão, imagem e vídeo) entra quando essas funções forem medidas.</p>
    </section>
  );
}

// What the benchmark itself cost and reached in the current view, and what the platform delivers with the
// Equilibrado profile of each content type.
function BenchmarkStats({ stat, delivered, view }) {
  if (!stat) return null;
  return (
    <section className="r-panel lab-stats" aria-label="Resumo deste benchmark">
      <h3>{view === "Geral" ? "Este benchmark" : `Este benchmark · ${view}`}</h3>
      <div className="lab-stat-grid">
        <div><small className="label">Gasto</small><b>{usd(stat.spent, 2)}</b><span>{stat.calls} chamadas pagas: planos, redatores e juízes{stat.unassigned >= 0.005 ? ` · inclui ${usd(stat.unassigned, 2)} de planos e tentativas repetidas` : ""}</span></div>
        <div><small className="label">Textos avaliados</small><b>{stat.judged}</b><span>{stat.writers} modelos, 2 juízes cegos por texto{stat.failures ? ` · ${stat.failures} falha${stat.failures > 1 ? "s" : ""}` : ""}</span></div>
        <div><small className="label">Qualidade média</small><b>{num(stat.mean)}</b><span>de 5, todos os modelos avaliados</span></div>
        <div><small className="label">Custo médio por texto</small><b>{usd(stat.costPerText)}</b><span>só o redator</span></div>
        <div><small className="label">Velocidade</small><b>{Number.isFinite(stat.p50) ? `${Math.round(stat.p50)} s` : "—"}</b><span>tempo mediano por texto</span></div>
      </div>
      {delivered && <p className="lab-delivered">Na etapa de redação, o perfil Equilibrado{view === "Geral" ? " de cada tipo de conteúdo" : ` (${short(delivered.model)})`} entrega <b>nota {num(delivered.mean)}</b> a <b>{usd(delivered.cost)} por texto</b>{Number.isFinite(delivered.p50) ? <> em <b>{Math.round(delivered.p50)} s</b></> : null}{view === "Geral" ? `, média de ${delivered.formats} tipos` : ""}. A geração completa de um conteúdo custa mais: veja abaixo.</p>}
    </section>
  );
}

function RunDetail({ id }) {
  const [data, setData] = useState(null);
  const [reveal, setReveal] = useState(false);
  useEffect(() => { fetch(`/api/lab/run?id=${encodeURIComponent(id)}`).then((r) => r.json()).then(setData).catch(() => setData({ error: "Não foi possível abrir a rodada." })); }, [id]);
  if (!data) return <p className="field-help">Abrindo…</p>;
  if (data.error) return <p className="form-error">{data.error}</p>;
  const briefs = data.run.config?.briefs || [];
  const texts = data.items.filter((i) => i.role === "redator");
  return (
    <div className="lab-run-detail">
      <label className="checkbox-label"><input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Mostrar qual modelo escreveu cada texto</label>
      {briefs.map((b) => (
        <details key={b.id}>
          <summary>{b.title} <small>· {b.format}</small></summary>
          {texts.filter((t) => t.brief_id === b.id).sort((a, c) => (c.mean ?? -1) - (a.mean ?? -1)).map((t, n) => (
            <article key={t.key} className="lab-text">
              <header>
                <b>{reveal ? short(t.model) : `Texto ${String.fromCharCode(65 + n)}`}</b>
                <span>{t.status === "failed" ? `falhou: ${t.error}` : `nota ${num(t.mean)}${reveal ? ` · ${usd(t.cost_usd)} · ${t.seconds ?? "—"} s` : ""}`}</span>
                {t.checks && !t.checks.ok && <span className="r-pill">Checagem: {(t.checks.issues || []).join("; ") || "fontes ou citações"}</span>}
              </header>
              {t.output?.body && <p className="lab-body">{t.output.body}</p>}
            </article>
          ))}
        </details>
      ))}
    </div>
  );
}

export function ModelLab() {
  const current = useCurrency();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const task = "redator";
  // "Geral" ranks every content type together; each format has its own ranking and profiles.
  const [view, setView] = useState("Geral");
  const [open, setOpen] = useState(null);
  useEffect(() => {
    fetch("/api/lab").then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); }).catch((e) => setError(e.message || "Laboratório indisponível."));
  }, []);
  const scope = view === "Geral" ? data?.summary : data?.summary.byFormat?.[view];
  const rows = useMemo(() => (scope?.models || []).filter((m) => m.task === task).sort((a, b) => (b.mean ?? -1) - (a.mean ?? -1)), [scope]);
  if (error) return <p className="form-error">{error}</p>;
  if (!data) return <p className="field-help">Carregando o laboratório…</p>;
  const { floor } = data.summary;
  const picks = scope?.profiles?.[task];
  const formats = data.summary.formats || [];
  const maxCost = Math.max(...rows.map((r) => r.cost || 0));
  const balancedOf = (fmt) => { const sum = data.summary.byFormat?.[fmt]; const m = sum?.profiles?.[task]?.equilibrado; return m ? sum.models.find((r) => r.task === task && r.model === m) : null; };
  const avgOf = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const delivered = view === "Geral"
    ? (() => { const list = formats.map(balancedOf).filter(Boolean); return list.length ? { mean: avgOf(list.map((r) => r.mean)), cost: avgOf(list.map((r) => r.cost)), p50: Math.round(avgOf(list.map((r) => r.p50).filter(Number.isFinite))), formats: list.length } : null; })()
    : balancedOf(view);
  const stat = view === "Geral" ? data.stats?.overall : data.stats?.byFormat?.[view];
  const videoRows = (scope?.models || []).filter((m) => m.task === "video");
  return (
    <div className="lab">
      <section className="r-panel">
        <h2>Laboratório de modelos</h2>
        <p>Cada modelo escreve o mesmo texto, com as mesmas fontes e instruções. Juízes cegos de outras famílias dão notas de 1 a 5 em clareza, evidência, voz e utilidade, sem saber quem escreveu. Um modelo é qualificado com nota média ≥ {num(floor.mean, 1)}, nenhuma evidência abaixo de {floor.evidence} e pelo menos {floor.minItems} textos avaliados.</p>
        <p className="field-help">{view !== "Geral" && !rows.length && videoRows.length ? `Vídeo: ${view}. Cada candidato é um filme pronto (escrito em código por um LLM ou gerado por um modelo de vídeo), com a mesma narração, trilha e camada de texto.` : <>Redator: {view === "Geral" ? "todos os tipos de conteúdo juntos, só como referência" : `só ${view}`}. O melhor modelo muda com o formato, por isso os perfis que valem na plataforma são os de cada tipo de conteúdo.</>}</p>
        <div className="r-tabs lab-formats" role="tablist" aria-label="Tipo de conteúdo">
          {["Geral", ...formats].map((name) => <button key={name} type="button" role="tab" aria-selected={view === name} onClick={() => setView(name)}>{name}</button>)}
        </div>
        <p className="field-help">Valores em {current.currency === "BRL" ? "reais" : "dólares"}; os provedores cobram em dólar. {rateNote(current)}.</p>
      </section>
      {view !== "Geral" && !rows.length && videoRows.length > 0 ? <VideoLab rows={videoRows} runs={data.runs} picks={scope?.profiles?.video} /> : <>
      <BenchmarkStats stat={stat} delivered={delivered} view={view} />
      {rows.length ? (
        <>
          {view === "Geral" ? (
            <section className="r-panel">
              <h3>Perfis por tipo de conteúdo</h3>
              <p className="field-help">São estes que a plataforma usa (Configurações › Quem faz o quê). A visão geral junta formatos diferentes e endurece o piso: uma única nota baixa em qualquer formato desqualifica o modelo em todos.</p>
              <div className="lab-table-wrap">
                <table className="lab-table">
                  <thead><tr><th>Tipo de conteúdo</th>{PROFILES.map(([id, name]) => <th key={id}>{name}</th>)}</tr></thead>
                  <tbody>
                    {formats.map((fmt) => {
                      const p = data.summary.byFormat[fmt]?.profiles?.[task] || data.summary.byFormat[fmt]?.profiles?.video;
                      return (
                        <tr key={fmt}>
                          <th scope="row"><button type="button" className="text-button" onClick={() => setView(fmt)}>{fmt}</button></th>
                          {p ? PROFILES.map(([id]) => <td key={id}>{short(p[id])}</td>) : <td colSpan={PROFILES.length}>{data.summary.byFormat[fmt]?.models?.some((m) => m.task === "video") ? "Em definição: notas de vídeo ainda não se comparam entre rodadas (EXP-342)" : "Nenhum modelo passou no piso ainda"}</td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
          <div className="lab-profiles">
            {PROFILES.map(([id, name, rule]) => {
              const row = rows.find((r) => r.model === picks?.[id]);
              return (
                <section className="r-panel" key={id}>
                  <small className="label">{name}</small>
                  <h3>{row ? short(row.model) : "Nenhum qualificado ainda"}</h3>
                  {row && <p>Nota {num(row.mean)} · {usd(row.cost)} por texto · {row.p50 ?? "—"} s</p>}
                  <p className="field-help">{rule}</p>
                </section>
              );
            })}
          </div>
          )}
          <section className="r-panel">
            <h3>Nota × custo</h3>
            <details className="lab-howto">
              <summary>Como ler as notas</summary>
              <dl>
                <div><dt>Clareza</dt><dd>Dá para entender na primeira leitura, sem frase confusa nem jargão.</dd></div>
                <div><dt>Evidência</dt><dd>Tudo o que o texto afirma está na fonte. Nota baixa quer dizer que ele inventou ou exagerou um fato. É a nota que mais pesa para clientes jurídicos: uma única nota abaixo de {floor.evidence} desqualifica o modelo.</dd></div>
                <div><dt>Voz</dt><dd>Soa como a marca descrita no DNA, e não como um texto genérico.</dd></div>
                <div><dt>Utilidade</dt><dd>Vale o tempo de quem lê: traz algo concreto para fazer ou entender.</dd></div>
              </dl>
              <p className="field-help">Cada texto recebe notas de 1 a 5 de dois juízes, que não sabem qual modelo escreveu. A nota do modelo é a média de todos os textos. A checagem automática confere se as fontes citadas existem, se as citações estão literalmente na fonte e se o texto liga o tema à marca.</p>
            </details>
            <QualityCostChart rows={rows} floor={floor.mean} labelsFor={(r) => Object.entries(picks || {}).filter(([, m]) => m === r.model).map(([k]) => PROFILES.find((p) => p[0] === k)[1])} />
            <div className="lab-table-wrap" tabIndex={0} role="region" aria-label="Tabela dos modelos avaliados">
              <table className="lab-table">
                <caption className="sr-only">Redatores avaliados · {view}</caption>
                <thead><tr><th scope="col">Modelo</th><th scope="col">Nota</th><th scope="col">Custo por texto</th><th scope="col">vs. mais caro</th><th scope="col">Tempo (p50)</th><th scope="col">Avaliados</th><th scope="col">Situação</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.model}>
                      <th scope="row">{short(r.model)}</th>
                      <td>{num(r.mean)}</td>
                      <td>{usd(r.cost)}</td>
                      <td>{maxCost && r.cost ? `${Math.round((r.cost / maxCost) * 100)}%` : "—"}</td>
                      <td>{r.p50 ?? "—"} s</td>
                      <td>{r.judged}{r.failures ? ` · ${r.failures} falha${r.failures > 1 ? "s" : ""}` : ""}</td>
                      <td className="lab-why">{r.qualified ? "✓ Qualificado" : r.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <Simulator rows={rows} picks={picks} />
        </>
      ) : (
        <section className="r-panel"><p>Nenhuma rodada desta função entrou nos totais ainda. As rodadas abaixo ficam no histórico.</p></section>
      )}
      </>}
      <section className="r-panel">
        <h3>Rodadas</h3>
        <ul className="lab-runs">
          {data.runs.map((r) => (
            <li key={r.id}>
              {r.open ? (
                <button type="button" className="text-button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <b>{r.id}</b> · {r.title}
                </button>
              ) : <span><b>{r.id}</b> · {r.title}</span>}
              <span>{STATUS[r.status] || r.status} · {usd(r.spent_usd, 2)}{r.budget_usd != null ? ` de ${usd(r.budget_usd, 2)}` : ""} · {r.outputs} saídas{r.config?.summary === false ? " · fora dos totais" : ""}</span>
              {r.notes && <small>{r.notes}</small>}
              {(r.config?.excludedBriefs || []).map((e) => <small key={e.id}>Fora dos totais: {(r.config.briefs || []).find((b) => b.id === e.id)?.title || e.id}. {e.reason}</small>)}
              {open === r.id && <RunDetail id={r.id} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
