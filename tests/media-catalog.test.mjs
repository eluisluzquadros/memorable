import test from "node:test";
import assert from "node:assert/strict";
import { profileToMedia, sanitizeMedia, resolvedMedia, MEDIA_ROUTES, mediaCatalog } from "../src/media-catalog.mjs";
import { sanitizePolicy } from "../server/platform.mjs";

test("perfis do laboratório viram rotas de mídia: camada define vídeo e redator; rota de vídeo sozinha não mexe no redator", () => {
  assert.deepEqual(profileToMedia("anthropic/claude-opus-5.5 · camada sobre HappyWan 720p"), { video: "higgsfield-api:happy-wan-720p", layer: "anthropic/claude-opus-5.5" });
  assert.deepEqual(profileToMedia("alibaba/happy-wan · 30s · 480p (R)"), { video: "higgsfield-api:happy-wan-480p" });
  assert.deepEqual(profileToMedia("codigo/previa-imagens-animadas (W)"), { video: "codigo:imagens-animadas" });
  assert.deepEqual(profileToMedia("higgsfield/seedance-2.5 · 30s · 480p (N = Q)"), { video: "higgsfield-api:seedance-2.5-480p" });
  assert.deepEqual(profileToMedia("nada a ver"), {});
});

test("política de mídia: só rotas do catálogo na função certa e LLM conhecido na camada", () => {
  assert.deepEqual(sanitizeMedia({ image: "openrouter:google/gemini-nano-banana-2.1", video: "higgsfield-api:happy-wan-480p", layer: "anthropic/claude-opus-5.5" }), { image: "openrouter:google/gemini-nano-banana-2.1", video: "higgsfield-api:happy-wan-480p", layer: "anthropic/claude-opus-5.5" });
  assert.throws(() => sanitizeMedia({ video: "gemini:gemini-3.1-flash-image" }), /fora do catálogo/);
  assert.throws(() => sanitizeMedia({ image: "x:y" }), /fora do catálogo/);
  assert.throws(() => sanitizeMedia({ layer: "inventado/modelo" }, (m) => m === "anthropic/claude-opus-5.5"), /fora do catálogo/);
  assert.equal(sanitizeMedia({ image: "", video: null }), undefined);
  const p = sanitizePolicy({ writer: "a/b", media: { video: "codigo:imagens-animadas" } });
  assert.deepEqual(p, { writer: "a/b", media: { video: "codigo:imagens-animadas" } });
});

test("o que vale agora: a escolha da plataforma ou, sem escolha, a Excelência do laboratório", () => {
  const def = resolvedMedia({});
  assert.equal(def.video.model, "happy-wan-720p"); assert.equal(def.image.provider, "openrouter"); assert.equal(def.layer, "anthropic/claude-opus-5.5");
  assert.deepEqual(def.chosen, { image: false, video: false, layer: false });
  const chosen = resolvedMedia({ media: { video: "higgsfield-api:happy-wan-480p" } });
  assert.equal(chosen.video.model, "happy-wan-480p"); assert.equal(chosen.chosen.video, true);
  assert.ok(MEDIA_ROUTES.every((r) => ["image", "video"].includes(r.role)));
  assert.ok(mediaCatalog().routes.every((r) => !("labMatch" in r))); // o catálogo da tela é JSON puro
});
