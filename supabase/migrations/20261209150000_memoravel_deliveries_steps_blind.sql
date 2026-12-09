-- Entregas com etapas do trabalho e testes cegos (vídeos por letra, gabarito revelado na tela).
alter table memoravel.deliveries add column if not exists steps jsonb not null default '[]';
alter table memoravel.deliveries add column if not exists blind jsonb not null default '[]';
