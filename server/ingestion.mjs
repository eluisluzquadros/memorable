import { fetchPublic, extractPage } from './collector.mjs';
import { safeUrl } from '../src/operations.mjs';
import {articleText} from './article-text.mjs';
import { keywordsOf } from './keywords.mjs';
const SOCIAL_HOSTS = /(^|\.)(instagram\.com|facebook\.com|linkedin\.com|tiktok\.com|x\.com|twitter\.com)$/i;
const TEXT_EXTENSIONS = new Set(['txt','md','csv','json','html','htm','xml']);
const AUDIO_VIDEO_EXTENSIONS = new Set(['mp3','mp4','mpeg','mpga','m4a','ogg','wav','webm','flac']);

export const sourceKind = raw => {
  const url = new URL(safeUrl(raw));
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(url.hostname)) return 'youtube';
  if (SOCIAL_HOSTS.test(url.hostname)) return 'social';
  return 'web';
};
export function analyseText(text) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length < 80) throw new Error('A fonte não trouxe texto suficiente para virar referência.');
  // `Intl.Segmenter` preserves names and domains such as "Esfera.Legal". A
  // punctuation-only split treated their internal dot as the end of a sentence.
  const sentences = typeof Intl?.Segmenter === 'function'
    ? [...new Intl.Segmenter('pt-BR', { granularity: 'sentence' }).segment(normalized)].map(({ segment }) => segment)
    : (normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [normalized]);
  const summary = sentences.filter(sentence => sentence.trim().length > 25).slice(0, 3).join(' ').trim().slice(0, 750);
  const keywords = keywordsOf(normalized);
  return { text: normalized.slice(0, 100000), transcript: normalized.slice(0, 100000), summary, keywords };
}
function metadata(html, name) {
  const find = property => html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${property}["'][^>]+content=["']([^"']+)`, 'i'))?.[1] || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${property}["']`, 'i'))?.[1];
  const title = extractPage(html.match(/<title[^>]*>([^]*?)<\/title>/i)?.[1] || find('og:title') || name || 'Fonte web');
  const description = extractPage(find('description') || find('og:description') || '');
  return { title: title.slice(0,160), description };
}
export function youtubeId(raw) {
  const url = new URL(safeUrl(raw));
  const id = url.hostname.endsWith('youtu.be') ? url.pathname.slice(1) : url.searchParams.get('v') || url.pathname.match(/\/(?:shorts|embed)\/([^/?]+)/)?.[1];
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) throw new Error('Link do YouTube inválido.');
  return id;
}
async function youtubeTranscript(url, getPublic) {
  const id = youtubeId(url);
  for (const lang of ['pt-BR','pt','en']) {
    try {
      const page = await getPublic(`https://www.youtube.com/api/timedtext?v=${id}&lang=${lang}`);
      const text = extractPage(page.html);
      if (text.length >= 80) return { text, lang };
    } catch { /* Try the next public caption language. */ }
  }
  throw new Error('Este vídeo não possui legenda pública acessível. Conecte um provedor de transcrição ou envie o arquivo de áudio/vídeo.');
}
export async function ingestUrl(input, { getPublic = fetchPublic, instagram } = {}) {
  const url = safeUrl(input?.url || '');
  if (!url) throw new Error('Use uma URL pública com http:// ou https://.');
  const kind = sourceKind(url);
  if (kind === 'social') {
    if (!/instagram\.com$/i.test(new URL(url).hostname) || !instagram)
      throw new Error('Esta conta social exige uma conexão autorizada. Configure o conector social em Configurações ou importe um arquivo exportado da conta.');
    const profile = await instagram(url);
    const analysed = analyseText(profile.text);
    return { ...analysed, title: profile.title, type:'Social', origin:profile.origin, url:profile.url || url, sourceKind:kind, extraction:{ status:'ready', method:'API oficial do Instagram', extractedAt:new Date().toISOString(), importedPosts:profile.posts } };
  }
  if (kind === 'youtube') {
    const result = await youtubeTranscript(url, getPublic);
    const analysed = analyseText(result.text);
    return { ...analysed, title: input.title?.trim() || `Vídeo do YouTube · ${youtubeId(url)}`, type:'Vídeo', origin:'YouTube · legenda pública', url, sourceKind:kind, extraction:{ status:'ready', method:`legenda pública (${result.lang})`, extractedAt:new Date().toISOString() } };
  }
  const page = await getPublic(url);
  const text = await articleText(page.html);
  const info = metadata(page.html, input.title);
  const analysed = analyseText(text);
  return {
    ...analysed,
    // A página pode começar com navegação e CTAs. Quando houver uma descrição
    // editorial declarada pelo autor, ela é a síntese mais fiel para a ficha.
    summary: info.description?.trim() && !/^(por\s|autor|assessoria)/i.test(info.description.trim()) ? info.description.trim() : analysed.summary,
    title: input.title?.trim() || info.title,
    type:'Web', origin: input.origin?.trim() || new URL(url).hostname, url:page.url, sourceKind:kind,
    extraction:{ status:'ready', method:'leitura da página pública', extractedAt:new Date().toISOString(), description:info.description || undefined }
  };
}
function extension(name) { return String(name || '').split('.').pop().toLowerCase(); }
export const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
export const isImageFile = (name, mimeType) => Boolean(IMAGE_TYPES[extension(name)]) || /^image\/(png|jpeg|webp|gif)$/i.test(String(mimeType || ''));
// A brand image (Instagram post, card, photo) is read by a vision model: the text exactly as it appears, in reading
// order, and what the image shows (composition, colours, type, people, objects). Both go into the source text, so
// search, the brand DNA and the writers can use them; the image itself is kept next to the source.
export async function describeImage({ name, mimeType, data }, model) {
  const result = await model(
    'Você lê uma peça visual de uma marca (post de Instagram, card de carrossel, anúncio, foto). Transcreva todo o texto visível exatamente como aparece, na ordem de leitura, mantendo quebras de linha e indicando o que está em destaque (cor ou peso diferentes). Depois descreva a peça para um designer: formato, composição, paleta (cores aproximadas em hexadecimal), tipografia, pessoas ou objetos, elementos gráficos e o tom. Não identifique pessoas reais pelo rosto: use só nomes que aparecem escritos na imagem. Responda em JSON: {"titulo": "até 80 caracteres, o assunto da peça", "texto_na_imagem": "...", "descricao_visual": "...", "formato": "ex.: post 4:5, story 9:16, card 1:1"}.',
    { arquivo: name, __images: [{ mimeType, data: data.toString('base64') }] },
  );
  const transcript = String(result?.texto_na_imagem || '').trim(), visual = String(result?.descricao_visual || '').trim();
  if (!transcript && !visual) throw new Error('O modelo não conseguiu ler esta imagem. Tente outra imagem ou um arquivo de texto.');
  return {
    title: String(result?.titulo || '').trim().slice(0, 160),
    text: [transcript && `Texto na imagem:\n${transcript}`, visual && `Descrição visual${result?.formato ? ` (${result.formato})` : ''}:\n${visual}`].filter(Boolean).join('\n\n'),
  };
}
export async function ingestFile(input, { transcribe, describe } = {}) {
  const name = String(input?.name || '').trim();
  const mimeType = String(input?.mimeType || '').toLowerCase();
  if (!name || name.length > 200 || typeof input?.data !== 'string' || !/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(input.data)) throw new Error('Arquivo inválido.');
  const data = Buffer.from(input.data, 'base64');
  if (!data.length || data.length > 25 * 1024 * 1024) throw new Error('Envie um arquivo de até 25 MB.');
  const ext = extension(name);
  let text, type, method, title;
  if (isImageFile(name, mimeType)) { if (!describe) throw new Error('Para ler imagens, entre na sua conta.'); const read = await describe({ name, mimeType: IMAGE_TYPES[ext] || mimeType, data }); text = read.text; title = read.title; type = 'Imagem'; method = 'leitura da imagem por IA (texto e descrição visual)'; }
  else if (TEXT_EXTENSIONS.has(ext) || /^text\//.test(mimeType)) { text=data.toString('utf8'); type=ext==='html'||ext==='htm'?'Web':'Documento'; method='texto do arquivo'; }
  else if (ext === 'pdf' || mimeType === 'application/pdf') { const { PDFParse } = await import('pdf-parse'); const parser = new PDFParse({ data }); try { text=(await parser.getText()).text; } finally { await parser.destroy?.(); } type='Documento'; method='texto extraído do PDF'; }
  else if (ext === 'docx' || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') { const {default:mammoth} = await import('mammoth'); text=(await mammoth.extractRawText({ buffer:data })).value; type='Documento'; method='texto extraído do DOCX'; }
  else if (AUDIO_VIDEO_EXTENSIONS.has(ext) || /^(audio|video)\//.test(mimeType)) { if (!transcribe) throw new Error('Para transcrever áudio ou vídeo, entre na sua conta e conecte a OpenAI em Configurações.'); text=await transcribe({ name, mimeType, data }); type='Vídeo'; method='transcrição automática'; }
  else throw new Error('Formato ainda não suportado. Use PDF, DOCX, TXT, Markdown, CSV, JSON, imagem (PNG, JPG, WEBP), áudio ou vídeo.');
  const analysed=analyseText(text);
  // An image transcript keeps its line breaks: in a card, where a line breaks is part of the design.
  if (type === 'Imagem') { analysed.text = text.trim(); analysed.transcript = text.trim(); }
  return { ...analysed, title:title || name.replace(/\.[^.]+$/, '').slice(0,160), type, origin:'Arquivo enviado', sourceKind:'file', extraction:{ status:'ready', method, extractedAt:new Date().toISOString(), fileName:name, mimeType } };
}
