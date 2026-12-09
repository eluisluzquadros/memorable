-- Entregas: trabalho finalizado entregue a uma conta (peças e resultados de benchmark).
-- Os arquivos ficam no bucket privado "entregas" e só saem por link assinado de curta duração,
-- gerado pelo servidor para a conta dona da entrega.
create table memoravel.deliveries (
  id text primary key,
  user_id text not null references memoravel.users(id) on delete cascade,
  workspace text not null,
  kind text not null,
  title text not null,
  summary text,
  experiment text,
  files jsonb not null default '[]',
  runs jsonb not null default '[]',
  facts jsonb not null default '[]',
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index deliveries_owner_idx on memoravel.deliveries(user_id, workspace, sort);
alter table memoravel.deliveries enable row level security;

insert into storage.buckets (id, name, public, file_size_limit)
values ('entregas', 'entregas', false, 52428800)
on conflict (id) do nothing;
