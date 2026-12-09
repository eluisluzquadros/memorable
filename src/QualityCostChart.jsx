import React, { useState } from "react";
import "./lab.css";
import { formatMoney, toDisplay } from "./currency.mjs";

// Quality × cost, one dot per model: score (1–5) up, cost on a log scale across. Used by the model lab
// (texts, with profiles and the quality floor) and by video benchmarks (blind-vote winners, no floor).
const num = (v, digits = 2) => (Number.isFinite(v) ? v.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—");
const short = (model) => model.split("/").pop();

export function QualityCostChart({ rows, labelsFor = () => [], floor = null, unit = "texto", pickLegend = "Escolhido por um perfil", qualifyLegend = true }) {
  const [hover, setHover] = useState(null);
  const W = 900, H = 340, pad = { l: 44, r: 16, t: 14, b: 40 };
  const plotted = rows.filter((r) => r.cost > 0 && Number.isFinite(r.mean));
  if (!plotted.length) return null;
  const costs = plotted.map((r) => r.cost);
  const lo = Math.log10(Math.min(...costs) / 1.6), hi = Math.log10(Math.max(...costs) * 1.6);
  const x = (c) => pad.l + ((Math.log10(c) - lo) / (hi - lo)) * (W - pad.l - pad.r);
  const y = (m) => pad.t + ((5 - m) / 4) * (H - pad.t - pad.b);
  const ticks = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30].filter((t) => Math.log10(t) >= lo && Math.log10(t) <= hi);
  const money = (v, d = 4) => formatMoney(v, d);
  return (
    <figure className="lab-chart">
      <div className="lab-chart-scroll" tabIndex={0} role="region" aria-label="Gráfico de nota por custo; role para o lado no celular">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`Nota média por custo por ${unit}, um ponto por modelo`}>
        {[1, 2, 3, 4, 5].map((m) => (
          <g key={m}>
            <line className="lab-grid" x1={pad.l} x2={W - pad.r} y1={y(m)} y2={y(m)} />
            <text className="lab-axis" x={pad.l - 8} y={y(m) + 4} textAnchor="end">{m}</text>
          </g>
        ))}
        {floor != null && <>
          <line className="lab-floor" x1={pad.l} x2={W - pad.r} y1={y(floor)} y2={y(floor)} />
          <text className="lab-axis lab-floor-label" x={W - pad.r} y={y(floor) - 6} textAnchor="end">piso {num(floor, 1)}</text>
        </>}
        {ticks.map((t) => (
          <text key={t} className="lab-axis" x={x(t)} y={H - pad.b + 18} textAnchor="middle">{formatMoney(t, toDisplay(t) < 0.01 ? 3 : toDisplay(t) < 1 ? 2 : toDisplay(t) < 10 ? 1 : 0)}</text>
        ))}
        <text className="lab-axis" x={(W + pad.l) / 2} y={H - 6} textAnchor="middle">custo por {unit} (escala logarítmica)</text>
        {plotted.map((r) => {
          const names = labelsFor(r);
          return (
            <g key={r.model} className="lab-dot" role="img" tabIndex={0} onMouseEnter={() => setHover(r)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(r)} onBlur={() => setHover(null)} aria-label={`${short(r.model)}: nota ${num(r.mean)}, ${money(r.cost)} por ${unit}${qualifyLegend && r.qualified ? ", qualificado" : ""}${names.length ? `, ${names.join(" e ")}` : ""}`}>
              <circle cx={x(r.cost)} cy={y(r.mean)} r="14" fill="transparent" />
              {names.length > 0 && <circle className="lab-pick" cx={x(r.cost)} cy={y(r.mean)} r="9" />}
              <circle className={qualifyLegend ? (r.qualified ? "lab-mark ok" : "lab-mark no") : "lab-mark ok"} cx={x(r.cost)} cy={y(r.mean)} r="5" />
              {names.length > 0 && (x(r.cost) > W * 0.62
                ? <text className="lab-label" x={x(r.cost) - 14} y={y(r.mean) + 4} textAnchor="end">{short(r.model)} · {names.join(", ")}</text>
                : <text className="lab-label" x={x(r.cost) + 14} y={y(r.mean) + 4}>{short(r.model)} · {names.join(", ")}</text>)}
            </g>
          );
        })}
      </svg>
      </div>
      {hover && (
        <div className="lab-tip" role="status">
          <b>{short(hover.model)}</b>
          <span>Nota {num(hover.mean)} · {money(hover.cost)} por {unit}{Number.isFinite(hover.p50) ? ` · ${hover.p50 < 60 ? `${Math.round(hover.p50)} s` : `${num(hover.p50 / 60, 1)} min`}` : ""}</span>
          {qualifyLegend ? <span>{hover.judged} peças avaliadas · {hover.qualified ? "qualificado" : hover.why}</span> : hover.note && <span>{hover.note}</span>}
        </div>
      )}
      <figcaption className="lab-legend">
        {qualifyLegend ? <>
          <span><i className="lab-key ok" /> Qualificado</span>
          <span><i className="lab-key no" /> Não qualificado</span>
        </> : <span><i className="lab-key ok" /> Modelo com nota de juiz</span>}
        <span><i className="lab-key pick" /> {pickLegend}</span>
      </figcaption>
    </figure>
  );
}
