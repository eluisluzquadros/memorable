-- Estúdio de Reels: um trabalho por peça de vídeo (roteiro → narração → imagens → vídeo → camada → render).
-- Os arquivos ficam no bucket privado "estudio" e saem só por link assinado, para a conta dona.
create table memoravel.studio_jobs (
  id text primary key,
  user_id text not null references memoravel.users(id) on delete cascade,
  workspace text not null,
  piece_id text not null,
  status text not null,
  state jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index studio_jobs_owner_idx on memoravel.studio_jobs(user_id, piece_id);
create index studio_jobs_status_idx on memoravel.studio_jobs(status);
alter table memoravel.studio_jobs enable row level security;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('estudio', 'estudio', false, 104857600, array['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'audio/wav', 'text/html'])
on conflict (id) do nothing;
