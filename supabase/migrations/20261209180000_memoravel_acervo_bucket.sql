-- Acervo: imagens enviadas como material da marca (posts, cards, fotos). Bucket privado; o servidor entrega cada
-- imagem por link assinado de curta duração, só para a conta dona da fonte.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('acervo', 'acervo', false, 26214400, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do nothing;
