// Medidor de texto para filmes em código (mesmo contrato do render-film.mjs: window.__comp, window.__seek(t) puro em t,
// window.__ready opcional). A cada --every segundos, mede cada texto visível do quadro:
//   1. tamanho efetivo = font-size computado × todas as escalas reais (transform/scale/rotate/zoom dos ancestrais,
//      matriz do canvas, escala CSS do canvas), conferido pela altura da caixa renderizada;
//   2. contraste no pior pixel: renderiza o quadro, renderiza de novo com o texto transparente (sem sombra) e, nos
//      pixels que mudaram (a tinta do texto), compara a cor do texto com o fundo do segundo render (WCAG e APCA Lc);
//      a regra usa o 2º percentil da tinta (um fio que cruza a letra não decide sozinho); o mínimo sai no JSON;
//   3. posição da tinta contra a área segura 9:16 e a faixa de 192 px da direita;
//   4. legendas: tamanho, caracteres por linha e número de linhas;
//   5. texto duplicado (o mesmo texto duas vezes no mesmo instante, ex.: cartão e legenda) e texto sobreposto (dois
//      textos distintos que se cruzam).
// Texto em DOM é lido pelos nós de texto; texto em <canvas> é lido interceptando fillText/strokeText.
// Pisos (KB video-production, quick-reference): obrigatório ≥48 px (piso 40), legenda ≥52 px e ≤26 caracteres por
// linha, área segura x 72–888 / y 288–1248, contraste alvo 7:1 e piso 4,5:1 (APCA Lc 60), batida com texto ≥1,6 s.
// Ideia inspirada no textcheck.mjs da skill higgsfield-motion; código escrito do zero.
//
//   node scripts/textcheck.mjs <pagina.html> [--every 0.5] [--out pasta] [--nome rotulo]
// Saída em <out>/<nome>/: instantes.json (todos os itens por instante), resumo.json (contagem por regra, piores casos,
// métricas do filme) e pior-tamanho.png / pior-contraste.png (quadro com o item marcado).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const valued = ["every", "out", "nome"];
const positional = args.filter((a, i) => !a.startsWith("--") && !valued.includes(args[i - 1]?.slice(2)));
const [page] = positional;
if (!page) throw new Error("Uso: textcheck.mjs <pagina.html> [--every 0.5] [--out pasta] [--nome rotulo]");
const every = Number(opt("every", 0.5));
const outRoot = path.resolve(opt("out", "D:/Memoravel/tests/textcheck"));
const abs = path.resolve(page);
const defaultName = () => {
  const dir = path.basename(path.dirname(abs)), base = path.basename(abs, path.extname(abs));
  return base === "index" ? dir : `${dir}-${base}`;
};
const nome = opt("nome", defaultName());
const outDir = path.join(outRoot, nome);
fs.mkdirSync(outDir, { recursive: true });

// Limites (px no quadro 1080×1920).
const L = {
  pisoTam: 40, alvoTam: 48, legendaTam: 52, legendaCpl: 26, legendaLinhas: 2,
  contrastePiso: 4.5, contrasteAlvo: 7, apcaPiso: 60,
  seguraX0: 72, seguraX1: 888, seguraY0: 288, seguraY1: 1248, tolerancia: 2,
  batida: 1.6, limiarTinta: 8, minTinta: 12,
};
const REGRAS = {
  TAMANHO_PISO: { nivel: "falha", desc: `texto < ${L.pisoTam} px efetivos` },
  TAMANHO_ALVO: { nivel: "alerta", desc: `texto entre ${L.pisoTam} e ${L.alvoTam} px` },
  CONTRASTE_PISO: { nivel: "falha", desc: `pior pixel (2º percentil da tinta) < ${L.contrastePiso}:1` },
  CONTRASTE_ALVO: { nivel: "alerta", desc: `pior pixel entre ${L.contrastePiso}:1 e ${L.contrasteAlvo}:1` },
  APCA_PISO: { nivel: "falha", desc: `pior pixel (2º percentil) com |Lc| < ${L.apcaPiso}` },
  AREA_SEGURA: { nivel: "falha", desc: `tinta fora de x ≥ ${L.seguraX0} / y ${L.seguraY0}–${L.seguraY1}` },
  FAIXA_DIREITA: { nivel: "falha", desc: `tinta além de x = ${L.seguraX1} (192 px da direita)` },
  LEGENDA_TAM: { nivel: "falha", desc: `legenda < ${L.legendaTam} px` },
  LEGENDA_CPL: { nivel: "falha", desc: `linha de legenda > ${L.legendaCpl} caracteres` },
  LEGENDA_LINHAS: { nivel: "alerta", desc: `mais de ${L.legendaLinhas} linhas de legenda ao mesmo tempo` },
  TEMPO_CURTO: { nivel: "alerta", desc: `texto (fora da legenda) certamente < ${L.batida} s na tela` },
  TEXTO_DUPLICADO: { nivel: "falha", desc: "o mesmo texto aparece duas vezes ao mesmo tempo (ex.: cartão e legenda da mesma fala)" },
  TEXTO_SOBREPOSTO: { nivel: "falha", desc: "dois textos distintos se cruzam no mesmo instante" },
};

// ---------- PNG (screenshots do Playwright: 8 bits, RGB/RGBA, sem entrelaçamento) ----------
function decodePng(buf) {
  let pos = 8, w = 0, h = 0, tipo = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), name = buf.toString("ascii", pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); tipo = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error("PNG não suportado (profundidade ≠ 8 ou entrelaçado)");
    } else if (name === "IDAT") idat.push(data);
    else if (name === "IEND") break;
    pos += 12 + len;
  }
  const bpp = tipo === 6 ? 4 : tipo === 2 ? 3 : 0;
  if (!bpp) throw new Error(`PNG tipo de cor ${tipo} não suportado`);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i], a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      cur[i] = v & 255;
    }
    for (let px = 0; px < w; px++) {
      const o = (y * w + px) * 4, s = px * bpp;
      out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = bpp === 4 ? cur[s + 3] : 255;
    }
    [prev, cur] = [cur, prev];
  }
  return { w, h, px: out };
}
function encodePng({ w, h, px }) {
  const stride = w * 4, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (name, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(name, "ascii"), data]), crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}
function markBox(img, box, rgb = [255, 0, 60], t = 4) {
  const { w, h, px } = img;
  const x0 = Math.max(0, Math.floor(box.x) - t), y0 = Math.max(0, Math.floor(box.y) - t);
  const x1 = Math.min(w - 1, Math.ceil(box.x + box.w) + t), y1 = Math.min(h - 1, Math.ceil(box.y + box.h) + t);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (x - x0 >= t && x1 - x >= t && y - y0 >= t && y1 - y >= t) continue;
    const o = (y * w + x) * 4; px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = 255;
  }
}

// ---------- Contraste: WCAG 2 e APCA-W3 0.1.9 ----------
const LIN = new Float64Array(256), POW = new Float64Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; POW[i] = c ** 2.4; }
const lumWcag = (r, g, b) => 0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b];
const wcag = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
const yApca = (r, g, b) => { const y = 0.2126729 * POW[r] + 0.7151522 * POW[g] + 0.072175 * POW[b]; return y < 0.022 ? y + (0.022 - y) ** 1.414 : y; };
function apcaLc(yTxt, yBg) {
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;
  if (yBg > yTxt) { const s = (yBg ** 0.56 - yTxt ** 0.57) * 1.14; return s < 0.1 ? 0 : (s - 0.027) * 100; }
  const s = (yBg ** 0.65 - yTxt ** 0.62) * 1.14; return s > -0.1 ? 0 : (s + 0.027) * 100;
}

// ---------- Lado da página ----------
// Antes de qualquer script: Math.random com semente (os dois renders precisam ser idênticos fora do texto) e
// interceptação do texto em canvas (registrar e, no segundo render, não desenhar).
function initScript() {
  let seed = 1;
  Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  window.__tcSemente = (s) => { seed = s | 0; };
  window.__tcEsconder = false;
  window.__tcLog = null;
  const P = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
  if (!P) return;
  for (const name of ["fillText", "strokeText"]) {
    const orig = P[name];
    P[name] = function (texto, x, y, maxW) {
      if (window.__tcLog && this.canvas && this.canvas.isConnected && /\S/.test(String(texto)) && this.globalCompositeOperation === "source-over") {
        const m = this.getTransform(), mt = this.measureText(String(texto));
        window.__tcLog.push({
          texto: String(texto), x: +x, y: +y, maxW: maxW == null ? null : +maxW, font: this.font,
          estilo: name === "fillText" ? this.fillStyle : this.strokeStyle, alfa: this.globalAlpha, contorno: name === "strokeText",
          m: [m.a, m.b, m.c, m.d, m.e, m.f], L: mt.actualBoundingBoxLeft, R: mt.actualBoundingBoxRight,
          A: mt.actualBoundingBoxAscent, D: mt.actualBoundingBoxDescent, W: mt.width, canvas: this.canvas, filtro: this.filter,
        });
      }
      if (window.__tcEsconder) return;
      return orig.apply(this, arguments);
    };
  }
}

// Busca o quadro em t e devolve os "átomos" de texto (palavras do DOM, chamadas de fillText).
async function seekAndScan({ t, seed }) {
  window.__tcSemente(seed);
  window.__tcLog = [];
  await window.__seek(t);
  const log = window.__tcLog;
  window.__tcLog = null;

  const vw = window.innerWidth, vh = window.innerHeight;
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const cx = cv.getContext("2d", { willReadFrequently: true });
  const colorCache = new Map();
  const toRgba = (s) => {
    if (typeof s !== "string") return null;
    if (colorCache.has(s)) return colorCache.get(s);
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = s; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data, v = d[3] ? [d[0], d[1], d[2], d[3] / 255] : [0, 0, 0, 0];
    colorCache.set(s, v); return v;
  };
  const opCache = new Map();
  const opacityOf = (el) => {
    if (!el || el.nodeType !== 1) return 1;
    if (opCache.has(el)) return opCache.get(el);
    const cs = getComputedStyle(el);
    let v = parseFloat(cs.opacity); if (!Number.isFinite(v)) v = 1;
    const f = /opacity\(([\d.]+)(%?)\)/.exec(cs.filter || "");
    if (f) v *= f[2] ? parseFloat(f[1]) / 100 : parseFloat(f[1]);
    v *= opacityOf(el.parentElement);
    opCache.set(el, v); return v;
  };
  const angle = (s) => { const m = /(-?[\d.]+)(deg|rad|turn|grad)/.exec(s || ""); if (!m) return 0; const v = parseFloat(m[1]); return m[2] === "rad" ? (v * 180) / Math.PI : m[2] === "turn" ? v * 360 : m[2] === "grad" ? v * 0.9 : v; };
  const ownLinear = (el) => {
    const cs = getComputedStyle(el);
    let m = new DOMMatrix();
    if (cs.rotate && cs.rotate !== "none") m = m.rotate(angle(cs.rotate));
    if (cs.scale && cs.scale !== "none") { const [sx, sy = sx] = cs.scale.split(/\s+/).map(Number); m = m.scale(sx, sy); }
    if (cs.transform && cs.transform !== "none") { try { m = m.multiply(new DOMMatrix(cs.transform)); } catch {} }
    const z = parseFloat(cs.zoom); if (Number.isFinite(z) && z !== 1) m = m.scale(z, z);
    return m;
  };
  const scaleCache = new Map();
  const chainScale = (el) => {
    if (scaleCache.has(el)) return scaleCache.get(el);
    let total = new DOMMatrix(), rot = false;
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) { const m = ownLinear(a); if (Math.abs(m.b) > 1e-4 || Math.abs(m.c) > 1e-4) rot = true; total = m.multiply(total); }
    const p = total.transformPoint(new DOMPoint(0, 1, 0, 0));
    const v = { s: Math.hypot(p.x, p.y), rot }; scaleCache.set(el, v); return v;
  };
  // Sonda sem transformação: altura da caixa da mesma palavra no tamanho CSS, para conferir a escala medida.
  let probe = document.getElementById("__tc_sonda");
  if (!probe) {
    probe = document.createElement("span"); probe.id = "__tc_sonda";
    probe.style.cssText = "all:initial;position:fixed;left:0;top:0;visibility:hidden;white-space:pre;pointer-events:none";
    document.documentElement.appendChild(probe);
  }
  const range = document.createRange();
  const probeHeight = (cs, word) => {
    probe.style.fontFamily = cs.fontFamily; probe.style.fontSize = cs.fontSize; probe.style.fontWeight = cs.fontWeight;
    probe.style.fontStyle = cs.fontStyle; probe.textContent = word;
    range.selectNodeContents(probe); return range.getBoundingClientRect().height;
  };
  const hintCache = new Map();
  const captionHint = (el) => {
    if (hintCache.has(el)) return hintCache.get(el);
    let v = false;
    for (let a = el, k = 0; a && a.nodeType === 1 && k < 6; a = a.parentElement, k++) {
      const s = `${a.id || ""} ${typeof a.className === "string" ? a.className : a.getAttribute?.("class") || ""}`;
      if (a.hasAttribute?.("data-caption") || /legend|caption|subtit|(^|\s)cap(\s|$)/i.test(s)) { v = true; break; }
    }
    hintCache.set(el, v); return v;
  };

  const atoms = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const styleCache = new Map();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s = n.nodeValue;
    if (!/\S/.test(s)) continue;
    const el = n.parentElement;
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(el.tagName) || el.id === "__tc_sonda") continue;
    let st = styleCache.get(el);
    if (!st) {
      const cs = getComputedStyle(el);
      const fill = cs.webkitTextFillColor || cs.color;
      const clip = (cs.webkitBackgroundClip || cs.backgroundClip || "") === "text";
      if (clip) el.setAttribute("data-tc-clip", "");
      st = { cs, op: opacityOf(el), vis: cs.visibility === "visible", cssPx: parseFloat(cs.fontSize), sc: chainScale(el), cor: clip ? null : toRgba(fill), hint: captionHint(el) };
      styleCache.set(el, st);
    }
    if (!st.vis || !(st.cssPx > 0)) continue;
    const re = /\S+/g;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      if (!rects.length) continue;
      const x0 = Math.min(...rects.map((r) => r.left)), y0 = Math.min(...rects.map((r) => r.top));
      const x1 = Math.max(...rects.map((r) => r.right)), y1 = Math.max(...rects.map((r) => r.bottom));
      const h0 = probeHeight(st.cs, m[0]);
      const measured = h0 > 0 ? (rects.length === 1 ? rects[0].height : y1 - y0) / h0 : null;
      // Escala: cadeia de transformações; se ela não explica a caixa renderizada (ex.: SVG com viewBox) e não há
      // rotação, vale a escala medida pela caixa.
      let scale = st.sc.s, source = "cadeia";
      if (measured && !st.sc.rot && Math.abs(measured / scale - 1) > 0.15) { scale = measured; source = "caixa"; }
      const alpha = st.cor ? st.cor[3] : 1;
      atoms.push({
        tipo: "dom", texto: m[0], x: x0, y: y0, w: x1 - x0, h: y1 - y0, tamanhoCss: st.cssPx, escala: scale, escalaFonte: source,
        escalaCaixa: measured, tamanho: st.cssPx * scale, cor: st.cor, opacidade: st.op * alpha, legendaDica: st.hint,
      });
    }
  }

  for (const r of log || []) {
    const c = r.canvas, rect = c.getBoundingClientRect();
    if (!c.width || !rect.width) continue;
    const sx = rect.width / c.width, sy = rect.height / c.height, cs = getComputedStyle(c);
    if (cs.visibility !== "visible") continue;
    const fm = /(\d*\.?\d+)(px|pt)/.exec(r.font);
    const fontPx = fm ? parseFloat(fm[1]) * (fm[2] === "pt" ? 4 / 3 : 1) : 10;
    const [a, b, cc, d, e, f] = r.m;
    let Lb = r.L, Rb = r.R;
    if (r.maxW != null && r.W > r.maxW && r.W > 0) { const k = r.maxW / r.W; Lb *= k; Rb *= k; }
    const pts = [[r.x - Lb, r.y - r.A], [r.x + Rb, r.y - r.A], [r.x + Rb, r.y + r.D], [r.x - Lb, r.y + r.D]].map(([x, y]) => [rect.left + (a * x + cc * y + e) * sx, rect.top + (b * x + d * y + f) * sy]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const cor = toRgba(r.estilo);
    const vy = Math.hypot(cc * sx, d * sy);
    atoms.push({
      tipo: r.contorno ? "canvas-contorno" : "canvas", texto: r.texto.trim(), x: Math.min(...xs), y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), tamanhoCss: fontPx, escala: vy, escalaFonte: "matriz",
      escalaCaixa: null, tamanho: fontPx * vy, cor, opacidade: opacityOf(c) * r.alfa * (cor ? cor[3] : 1), legendaDica: false,
      filtro: r.filtro && r.filtro !== "none" ? r.filtro : undefined,
    });
  }
  const visible = atoms.filter((at) => {
    if (!(at.opacidade > 0.5) || at.w <= 0 || at.h <= 0) return false;
    const ix = Math.max(0, Math.min(vw, at.x + at.w) - Math.max(0, at.x)), iy = Math.max(0, Math.min(vh, at.y + at.h) - Math.max(0, at.y));
    return (ix * iy) / (at.w * at.h) >= 0.5;
  });
  const hidden = atoms.filter((at) => !visible.includes(at)).map(({ x, y, w, h }) => ({ x, y, w, h }));
  return { atomos: visible, ignorados: hidden };
}

// Segundo render: o mesmo quadro com o texto transparente e sem sombra.
async function hideText({ t, seed }) {
  const st = document.createElement("style");
  st.id = "__tc_esconde";
  st.textContent = "*,*::before,*::after{-webkit-text-fill-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;caret-color:transparent!important}[data-tc-clip]{background-image:none!important}";
  document.head.appendChild(st);
  window.__tcEsconder = true;
  window.__tcSemente(seed);
  await window.__seek(t);
}
async function restoreText() {
  document.getElementById("__tc_esconde")?.remove();
  window.__tcEsconder = false;
  for (const el of document.querySelectorAll("[data-tc-clip]")) el.removeAttribute("data-tc-clip");
}

// ---------- Agrupamento em linhas ----------
const colorKey = (c) => (c ? c.map((v, i) => (i < 3 ? Math.round(v / 8) : Math.round(v * 10))).join(",") : "medida");
function joinAtoms(atoms, { sameColor }) {
  const sorted = [...atoms].sort((p, q) => p.x - q.x), lines = [];
  for (const a of sorted) {
    const cy = a.y + a.h / 2;
    let best = null;
    for (const l of lines) {
      if (l.tipo !== a.tipo) continue;
      if (sameColor && l.corChave !== colorKey(a.cor)) continue;
      if (Math.abs(l.tamanho - a.tamanho) > 0.2 * Math.max(l.tamanho, a.tamanho)) continue;
      if (Math.abs(l.y + l.h / 2 - cy) > 0.35 * Math.min(l.h, a.h)) continue;
      const gap = a.x - (l.x + l.w);
      if (gap < -0.3 * a.tamanho || gap > 0.9 * a.tamanho) continue;
      best = l; break;
    }
    if (!best) { lines.push({ ...a, atomos: [a], corChave: colorKey(a.cor) }); continue; }
    const gap = a.x - (best.x + best.w);
    best.texto += (gap > 0.15 * a.tamanho ? " " : "") + a.texto;
    const x0 = Math.min(best.x, a.x), y0 = Math.min(best.y, a.y), x1 = Math.max(best.x + best.w, a.x + a.w), y1 = Math.max(best.y + best.h, a.y + a.h);
    Object.assign(best, { x: x0, y: y0, w: x1 - x0, h: y1 - y0, opacidade: Math.min(best.opacidade, a.opacidade), legendaDica: best.legendaDica || a.legendaDica });
    best.atomos.push(a);
  }
  for (const l of lines) {
    // tamanho da linha = tamanho ponderado pelos caracteres dos átomos
    const n = l.atomos.reduce((s, a) => s + a.texto.length, 0) || 1;
    l.tamanho = l.atomos.reduce((s, a) => s + a.tamanho * a.texto.length, 0) / n;
  }
  return lines;
}

// ---------- Legendas ----------
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
function activeCaptions(caps, t) {
  return caps.filter((c) => t >= c.s - 0.15 && t <= c.e + 0.15).map((c) => norm(c.texto)).filter(Boolean);
}
// Se a página marca a legenda (classe/id com caption/legend/subtit ou data-caption), vale só a marca. Sem marca: itens
// que são trecho da fala ativa, em corpo de legenda (≤90 px), embaixo ou cobrindo quase todo o trecho; entre eles fica
// só o grupo de mesmo tamanho com mais caracteres (rótulos de diagrama que repetem a fala ficam de fora).
function markCaptions(items, active, hintMode) {
  if (hintMode) return new Set(items.filter((i) => i.legendaDica));
  const cands = items.filter((item) => {
    const k = norm(item.texto);
    return k.length >= 2 && item.tamanho <= 90 && active.some((c) => c.includes(k) && (item.y + item.h / 2 >= 960 || k.length >= 0.8 * c.length));
  });
  if (!cands.length) return new Set();
  const groups = [];
  for (const c of [...cands].sort((a, b) => a.tamanho - b.tamanho)) {
    const g = groups.at(-1);
    if (g && c.tamanho / g[0].tamanho < 1.1) g.push(c); else groups.push([c]);
  }
  const size = (g) => g.reduce((s, i) => s + norm(i.texto).length, 0);
  const best = groups.sort((a, b) => size(b) - size(a))[0];
  const shortest = Math.min(...active.map((c) => c.length));
  return size(best) >= 0.4 * shortest ? new Set(best) : new Set();
}

// ---------- Duplicado e sobreposto ----------
// Duplicado: dois itens fora da legenda com o mesmo texto, ou um item fora da legenda cujo texto está na linha de
// legenda do mesmo instante (ou a contém). Sobreposto: caixas de dois itens distintos (fora a legenda entre si) que se
// cruzam em ≥30% da menor e em ≥40% da altura da menor; linhas empilhadas de um mesmo bloco não chegam a isso.
function overlapsAndRepeats(items, captionLines) {
  const out = [], body = items.filter((v) => !v.legenda);
  for (let i = 0; i < body.length; i++) for (let j = i + 1; j < body.length; j++) {
    const a = norm(body[i].texto), b = norm(body[j].texto);
    if (a.length >= 4 && a === b) out.push({ regra: "TEXTO_DUPLICADO", texto: `${body[i].texto} | ${body[j].texto}`, valor: 1 });
  }
  for (const v of body) {
    const k = norm(v.texto);
    if (k.length < 5) continue;
    const line = captionLines.find((l) => { const c = norm(l.texto); return c.length >= 5 && (c.includes(k) || k.includes(c)); });
    if (line) out.push({ regra: "TEXTO_DUPLICADO", texto: `${v.texto} | legenda: ${line.texto}`, valor: 1 });
  }
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const p = items[i], q = items[j];
    if (p.legenda && q.legenda) continue;
    const A = p.caixa, B = q.caixa;
    const ix = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), iy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
    if (ix <= 0 || iy <= 0) continue;
    const small = Math.min(A.w * A.h, B.w * B.h), ratio = (ix * iy) / small;
    if (ratio >= 0.3 && iy >= 0.4 * Math.min(A.h, B.h)) out.push({ regra: "TEXTO_SOBREPOSTO", texto: `${p.texto} | ${q.texto}`, valor: +ratio.toFixed(2) });
  }
  return out;
}

// ---------- Pixels ----------
function measureInk(A, B, W, H, item) {
  const x0 = Math.max(0, Math.floor(item.x) - 3), y0 = Math.max(0, Math.floor(item.y) - 3);
  const x1 = Math.min(W - 1, Math.ceil(item.x + item.w) + 3), y1 = Math.min(H - 1, Math.ceil(item.y + item.h) + 3);
  let n = 0, dmax = 0, bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = (y * W + x) * 4, d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]));
    if (d < L.limiarTinta) continue;
    n++; if (d > dmax) dmax = d;
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  if (n < L.minTinta) return { pixels: n };
  const cor = item.cor, a = cor ? Math.min(1, item.opacidade) : 0;
  const cutoff = cor ? L.limiarTinta : Math.max(L.limiarTinta, dmax * 0.5);
  const ratios = [], lcs = [];
  let worst = Infinity, worstBg = null;
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
    const i = (y * W + x) * 4, d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]));
    if (d < cutoff) continue;
    const br = B[i], bg = B[i + 1], bb = B[i + 2];
    // cor do texto: a declarada, composta sobre o fundo com a opacidade efetiva; sem cor declarada, o pixel do quadro
    const tr = cor ? Math.round(a * cor[0] + (1 - a) * br) : A[i], tg = cor ? Math.round(a * cor[1] + (1 - a) * bg) : A[i + 1], tb = cor ? Math.round(a * cor[2] + (1 - a) * bb) : A[i + 2];
    const r = wcag(lumWcag(tr, tg, tb), lumWcag(br, bg, bb));
    ratios.push(r);
    if (r < worst) { worst = r; worstBg = [br, bg, bb]; }
    lcs.push(Math.abs(apcaLc(yApca(tr, tg, tb), yApca(br, bg, bb))));
  }
  ratios.sort((p, q) => p - q); lcs.sort((p, q) => p - q);
  const q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  return {
    pixels: n, tinta: { x0: bx0, y0: by0, x1: bx1, y1: by1 },
    // "pior" = 2º percentil dos pixels de tinta (um fio de 1 px que cruza a letra não decide sozinho); "minimo" = o
    // pixel absoluto. As regras usam "pior".
    contraste: {
      pior: +q(ratios, 0.02).toFixed(2), minimo: +worst.toFixed(2), mediana: +q(ratios, 0.5).toFixed(2),
      apcaPior: +q(lcs, 0.02).toFixed(1), apcaMinimo: +lcs[0].toFixed(1), fundoDoMinimo: worstBg, corMedida: !cor,
    },
  };
}

// ---------- Execução ----------
const started = performance.now();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--allow-file-access-from-files"] });
const tab = await browser.newPage();
const pageErrors = [];
tab.on("pageerror", (e) => { pageErrors.push(e.message); console.error("erro na página:", e.message); });
await tab.addInitScript(initScript);
await tab.goto("file:///" + abs.replace(/\\/g, "/"));
const comp = await tab.evaluate(async () => { await window.__ready; await document.fonts.ready; return window.__comp; });
if (!comp?.width || (await tab.evaluate(() => typeof window.__seek)) !== "function") throw new Error("A página precisa expor window.__comp e window.__seek(t).");
await tab.setViewportSize({ width: comp.width, height: comp.height });
const captions = await tab.evaluate(() => {
  const out = [];
  for (const c of window.CAPTIONS || []) out.push({ s: +(c.start ?? c.s), e: +(c.end ?? c.e), texto: String(c.text ?? "") });
  for (const c of window.SEG || []) out.push({ s: +c.s, e: +c.e, texto: String(c.text ?? "") });
  return out.filter((c) => Number.isFinite(c.s) && Number.isFinite(c.e) && c.texto);
});

let hintMode = await tab.evaluate(() => !!document.querySelector("[data-caption],[class*=caption i],[id*=caption i],[class*=legend i],[id*=legend i],[class*=subtit i],#cap,.cap"));
const instants = [];
const steps = Math.floor((comp.duration - 1e-6) / every) + 1;
const worst = { tamanho: null, contraste: null };
let nondeterministic = 0;
for (let k = 0; k < steps; k++) {
  const t = +(k * every).toFixed(3), seed = Math.round(t * 1000) + 1;
  const { atomos, ignorados } = await tab.evaluate(seekAndScan, { t, seed });
  const shotA = await tab.screenshot({ type: "png" });
  await tab.evaluate(hideText, { t, seed });
  const shotB = await tab.screenshot({ type: "png" });
  await tab.evaluate(restoreText);
  const A = decodePng(shotA), B = decodePng(shotB);

  const items = joinAtoms(atomos, { sameColor: true });
  if (items.some((i) => i.legendaDica)) hintMode = true;
  const captionSet = markCaptions(items, activeCaptions(captions, t), hintMode);
  const visibleItems = [];
  for (const it of items) {
    const ink = measureInk(A.px, B.px, A.w, A.h, it);
    if (!ink.tinta) continue; // nenhum pixel mudou: texto coberto, recortado ou da mesma cor do fundo
    const legenda = captionSet.has(it);
    const falhas = [];
    if (it.tamanho < L.pisoTam) falhas.push("TAMANHO_PISO");
    else if (it.tamanho < L.alvoTam) falhas.push("TAMANHO_ALVO");
    if (ink.contraste.pior < L.contrastePiso) falhas.push("CONTRASTE_PISO");
    else if (ink.contraste.pior < L.contrasteAlvo) falhas.push("CONTRASTE_ALVO");
    if (ink.contraste.apcaPior < L.apcaPiso) falhas.push("APCA_PISO");
    const tol = L.tolerancia, tq = ink.tinta;
    const areaExcesso = Math.max(L.seguraX0 - tq.x0, L.seguraY0 - tq.y0, tq.y1 - L.seguraY1, 0);
    const direitaExcesso = Math.max(tq.x1 - L.seguraX1, 0);
    if (areaExcesso > tol) falhas.push("AREA_SEGURA");
    if (direitaExcesso > tol) falhas.push("FAIXA_DIREITA");
    if (legenda && it.tamanho < L.legendaTam) falhas.push("LEGENDA_TAM");
    visibleItems.push({
      texto: it.texto, tipo: it.tipo, legenda, tamanho: +it.tamanho.toFixed(1), tamanhoCss: +it.tamanhoCss.toFixed(1),
      escala: +it.escala.toFixed(3), escalaFonte: it.escalaFonte, opacidade: +it.opacidade.toFixed(2),
      cor: it.cor ? it.cor.map((v, i) => (i < 3 ? v : +v.toFixed(2))) : null,
      caixa: { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w), h: Math.round(it.h) },
      tinta: ink.tinta, pixelsTinta: ink.pixels, contraste: ink.contraste, excessoArea: areaExcesso, excessoDireita: direitaExcesso,
      ...(it.filtro ? { filtro: it.filtro } : {}), falhas,
    });
    if (!worst.tamanho || it.tamanho < worst.tamanho.valor) worst.tamanho = { valor: it.tamanho, t, texto: it.texto, caixa: it, png: shotA };
    if (!worst.contraste || ink.contraste.pior < worst.contraste.valor) worst.contraste = { valor: ink.contraste.pior, t, texto: it.texto, caixa: it, png: shotA };
  }

  // Linhas de legenda: junta os segmentos (ignora a cor, para destaque palavra a palavra) e conta caracteres.
  const captionLines = joinAtoms(visibleItems.filter((v) => v.legenda).map((v) => ({ ...v, x: v.caixa.x, y: v.caixa.y, w: v.caixa.w, h: v.caixa.h })), { sameColor: false })
    .map((l) => ({ texto: l.texto, caracteres: [...l.texto].length, y: Math.round(l.y) }));
  const instantFailures = [];
  for (const l of captionLines) if (l.caracteres > L.legendaCpl) instantFailures.push({ regra: "LEGENDA_CPL", texto: l.texto, valor: l.caracteres });
  if (captionLines.length > L.legendaLinhas) instantFailures.push({ regra: "LEGENDA_LINHAS", texto: captionLines.map((l) => l.texto).join(" / "), valor: captionLines.length });
  instantFailures.push(...overlapsAndRepeats(visibleItems, captionLines));

  // Pixels que mudaram fora das caixas medidas: texto não lido (pseudo-elemento, canvas fora da tela) ou render
  // não determinístico.
  const mask = new Uint8Array(A.w * A.h);
  for (const v of visibleItems) for (let y = Math.max(0, v.caixa.y - 6); y < Math.min(A.h, v.caixa.y + v.caixa.h + 6); y++) mask.fill(1, y * A.w + Math.max(0, v.caixa.x - 6), y * A.w + Math.min(A.w, v.caixa.x + v.caixa.w + 6));
  for (const at of [...items, ...ignorados]) for (let y = Math.max(0, Math.floor(at.y) - 6); y < Math.min(A.h, at.y + at.h + 6); y++) mask.fill(1, y * A.w + Math.max(0, Math.floor(at.x) - 6), y * A.w + Math.min(A.w, Math.ceil(at.x + at.w) + 6));
  let outside = 0;
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) if (!mask[p] && Math.max(Math.abs(A.px[i] - B.px[i]), Math.abs(A.px[i + 1] - B.px[i + 1]), Math.abs(A.px[i + 2] - B.px[i + 2])) >= L.limiarTinta) outside++;
  if (outside > 0.002 * mask.length) nondeterministic++;

  instants.push({ t, itens: visibleItems, linhasLegenda: captionLines, falhasDoInstante: instantFailures, ignorados: ignorados.length, pixelsForaDasCaixas: outside });
  if (k % 10 === 0) process.stdout.write(`${t.toFixed(1)}s `);
}
await browser.close();

// ---------- Tempo na tela (fora da legenda) ----------
const tracks = new Map();
instants.forEach((ins, i) => {
  const lines = joinAtoms(ins.itens.filter((v) => !v.legenda).map((v) => ({ ...v, x: v.caixa.x, y: v.caixa.y, w: v.caixa.w, h: v.caixa.h })), { sameColor: false });
  for (const l of lines) { const key = norm(l.texto); if (key.length >= 3) { if (!tracks.has(key)) tracks.set(key, { texto: l.texto, idx: new Set() }); tracks.get(key).idx.add(i); } }
});
// Digitação e revelação: um texto que é prefixo de outro presente no mesmo instante conta como presente.
const keys = [...tracks.keys()];
for (const kA of keys) for (const kB of keys) if (kA !== kB && kB.startsWith(kA)) for (const i of tracks.get(kB).idx) tracks.get(kA).idx.add(i);
const shortTexts = [];
for (const { texto, idx } of tracks.values()) {
  const sorted = [...idx].sort((a, b) => a - b);
  let best = 0, run = 0, prev = -2;
  for (const i of sorted) { run = i === prev + 1 ? run + 1 : 1; prev = i; best = Math.max(best, run); }
  const touchesEdge = sorted[0] === 0 || sorted.at(-1) === instants.length - 1;
  if (!touchesEdge && (best + 1) * every < L.batida) shortTexts.push({ regra: "TEMPO_CURTO", texto, valor: +(best * every).toFixed(2), t: instants[sorted[0]].t });
}

// ---------- Resumo ----------
const counts = Object.fromEntries(Object.keys(REGRAS).map((r) => [r, { nivel: REGRAS[r].nivel, descricao: REGRAS[r].desc, ocorrencias: 0, textos: new Set(), pior: null }]));
const worse = { TAMANHO_PISO: "min", TAMANHO_ALVO: "min", CONTRASTE_PISO: "min", CONTRASTE_ALVO: "min", APCA_PISO: "min", AREA_SEGURA: "max", FAIXA_DIREITA: "max", LEGENDA_TAM: "min", LEGENDA_CPL: "max", LEGENDA_LINHAS: "max", TEMPO_CURTO: "min", TEXTO_DUPLICADO: "max", TEXTO_SOBREPOSTO: "max" };
const note = (rule, t, texto, valor) => {
  const c = counts[rule]; c.ocorrencias++;
  if (!c.textos.has(norm(texto)) && c.textos.size < 6) (c.exemplos ||= []).push({ t, texto });
  c.textos.add(norm(texto));
  if (!c.pior || (worse[rule] === "min" ? valor < c.pior.valor : valor > c.pior.valor)) c.pior = { t, texto, valor: +(+valor).toFixed(2) };
};
const value = (rule, v) => rule.startsWith("TAMANHO") || rule === "LEGENDA_TAM" ? v.tamanho : rule === "APCA_PISO" ? v.contraste.apcaPior : rule.startsWith("CONTRASTE") ? v.contraste.pior : rule === "AREA_SEGURA" ? v.excessoArea : v.excessoDireita;
for (const ins of instants) {
  for (const v of ins.itens) for (const r of v.falhas) note(r, ins.t, v.texto, value(r, v));
  for (const f of ins.falhasDoInstante) note(f.regra, ins.t, f.texto, f.valor);
}
for (const s of shortTexts) note(s.regra, s.t, s.texto, s.valor);

const all = instants.flatMap((ins) => ins.itens.map((v) => ({ ...v, t: ins.t })));
const weightedQuantile = (list, p) => {
  const arr = list.map((v) => [v.tamanho, [...v.texto].length]).sort((a, b) => a[0] - b[0]);
  const total = arr.reduce((s, a) => s + a[1], 0); let acc = 0;
  for (const [x, w] of arr) { acc += w; if (acc >= p * total) return +x.toFixed(1); }
  return null;
};
const chars = (list) => list.reduce((s, v) => s + [...v.texto].length, 0);
const frac = (list, f) => { const n = chars(list); return n ? +(chars(list.filter(f)) / n).toFixed(3) : null; };
const body = all.filter((v) => !v.legenda), caps = all.filter((v) => v.legenda);
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const withText = instants.filter((i) => i.itens.length).length;
const failures = Object.values(counts).filter((c) => c.nivel === "falha").reduce((s, c) => s + c.ocorrencias, 0);
const summary = {
  filme: nome, pagina: abs, quando: new Date().toISOString(), intervalo: every, duracao: comp.duration, instantes: instants.length,
  instantesComTexto: withText, errosDaPagina: pageErrors.length, instantesComDiferencaForaDasCaixas: nondeterministic, limites: L,
  metricas: {
    itensMedidos: all.length, caracteresMedidos: chars(all),
    tamanhoMedianoPorCaractere: weightedQuantile(all, 0.5), tamanhoP10PorCaractere: weightedQuantile(all, 0.1),
    tamanhoMedianoForaLegenda: weightedQuantile(body, 0.5), tamanhoP10ForaLegenda: weightedQuantile(body, 0.1),
    tamanhoMedianoLegenda: weightedQuantile(caps, 0.5),
    fracCaracteresAbaixo40: frac(all, (v) => v.tamanho < L.pisoTam), fracCaracteresAbaixo48: frac(all, (v) => v.tamanho < L.alvoTam),
    contrastePiorMediano: median(all.map((v) => v.contraste.pior)), apcaPiorMediano: median(all.map((v) => v.contraste.apcaPior)),
    fracItensContrasteAbaixo4_5: all.length ? +(all.filter((v) => v.contraste.pior < L.contrastePiso).length / all.length).toFixed(3) : null,
    fracItensContrasteAbaixo7: all.length ? +(all.filter((v) => v.contraste.pior < L.contrasteAlvo).length / all.length).toFixed(3) : null,
    fracItensForaDaAreaSegura: all.length ? +(all.filter((v) => v.falhas.includes("AREA_SEGURA") || v.falhas.includes("FAIXA_DIREITA")).length / all.length).toFixed(3) : null,
    falhasPorInstanteComTexto: withText ? +(failures / withText).toFixed(2) : null,
    linhasDeLegendaMedidas: instants.reduce((s, i) => s + i.linhasLegenda.length, 0),
  },
  regras: Object.fromEntries(Object.entries(counts).map(([r, c]) => [r, { nivel: c.nivel, descricao: c.descricao, ocorrencias: c.ocorrencias, textosDistintos: c.textos.size, pior: c.pior, exemplos: c.exemplos || [] }])),
  piorTamanho: worst.tamanho && { t: worst.tamanho.t, texto: worst.tamanho.texto, px: +worst.tamanho.valor.toFixed(1) },
  piorContraste: worst.contraste && { t: worst.contraste.t, texto: worst.contraste.texto, razao: worst.contraste.valor },
  textosCurtos: shortTexts,
  segundos: Math.round((performance.now() - started) / 1000),
};
fs.writeFileSync(path.join(outDir, "instantes.json"), JSON.stringify(instants, null, 1));
fs.writeFileSync(path.join(outDir, "resumo.json"), JSON.stringify(summary, null, 2));
for (const [key, file] of [["tamanho", "pior-tamanho.png"], ["contraste", "pior-contraste.png"]]) {
  const w = worst[key];
  if (!w) continue;
  const img = decodePng(w.png);
  markBox(img, w.caixa);
  fs.writeFileSync(path.join(outDir, file), encodePng(img));
}

const m = summary.metricas;
console.log(`\n${nome}: ${instants.length} instantes (${withText} com texto), ${all.length} itens medidos · ${summary.segundos} s`);
console.log(`tamanho por caractere: mediana ${m.tamanhoMedianoPorCaractere} px, p10 ${m.tamanhoP10PorCaractere} px · <40 px: ${(m.fracCaracteresAbaixo40 * 100).toFixed(1)}% · <48 px: ${(m.fracCaracteresAbaixo48 * 100).toFixed(1)}%`);
console.log(`contraste (pior pixel por item): mediana ${m.contrastePiorMediano}:1 · itens <4,5:1: ${(m.fracItensContrasteAbaixo4_5 * 100).toFixed(1)}% · APCA mediano ${m.apcaPiorMediano}`);
for (const [r, c] of Object.entries(summary.regras)) if (c.ocorrencias) console.log(`  ${c.nivel === "falha" ? "FALHA " : "alerta"} ${r.padEnd(15)} ${String(c.ocorrencias).padStart(4)} ocorr. · ${c.textosDistintos} textos · pior ${c.pior.valor} em ${c.pior.t}s: "${c.pior.texto.slice(0, 50)}"`);
if (nondeterministic) console.log(`aviso: ${nondeterministic} instantes com pixels mudando fora das caixas medidas (texto não lido ou render não determinístico)`);
console.log(`saída: ${outDir}`);
