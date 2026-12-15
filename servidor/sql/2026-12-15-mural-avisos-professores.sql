-- =====================================================================
-- MURAL DE AVISOS PARA PROFESSORES
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer o SQL do perfil secretaria (função eh_equipe_ativa) já aplicado.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Coordenação e secretaria enviam avisos:
--   geral      -> todos os professores
--   particular -> um professor
-- Cada aviso tem prazo (expira_em) e pode ser destacado (estrela).
-- O professor vê o mural e assina com o nome para marcar como visto.
-- A coordenação/secretaria vê quem assinou.
-- =====================================================================

begin;

-- 1. Tabelas ---------------------------------------------------------------
create table public.avisos_professores (
  id uuid primary key default gen_random_uuid(),
  categoria text not null
    check (categoria in ('geral', 'particular')),
  professor_id uuid references public.professores(id),
  titulo text not null
    check (char_length(btrim(titulo)) between 1 and 150),
  conteudo text not null
    check (char_length(btrim(conteudo)) between 1 and 5000),
  destaque boolean not null default false,
  expira_em timestamptz not null,
  criado_por uuid not null default auth.uid(),
  criado_em timestamptz not null default now(),
  constraint avisos_professores_criado_por_fkey
    foreign key (criado_por) references public.perfis(id),
  constraint avisos_professores_destino
    check ((categoria = 'geral' and professor_id is null)
        or (categoria = 'particular' and professor_id is not null)),
  constraint avisos_professores_prazo
    check (expira_em > criado_em)
);

create index avisos_professores_ativos_idx
  on public.avisos_professores (expira_em, categoria, professor_id);

create table public.aviso_professor_assinaturas (
  id uuid primary key default gen_random_uuid(),
  aviso_id uuid not null references public.avisos_professores(id),
  professor_id uuid not null references public.professores(id),
  nome_assinatura text not null
    check (char_length(btrim(nome_assinatura)) between 3 and 150),
  assinado_em timestamptz not null default now(),
  constraint aviso_professor_assinatura_unica unique (aviso_id, professor_id)
);

-- 2. Segurança -------------------------------------------------------------
-- Ninguém grava direto nas tabelas: envio e assinatura passam pelas funções.
alter table public.avisos_professores enable row level security;
alter table public.aviso_professor_assinaturas enable row level security;

revoke all on public.avisos_professores from anon;
revoke all on public.aviso_professor_assinaturas from anon;
revoke insert, update, delete on public.avisos_professores from authenticated;
revoke insert, update, delete on public.aviso_professor_assinaturas from authenticated;
grant select on public.avisos_professores to authenticated;
grant select on public.aviso_professor_assinaturas to authenticated;

-- Coordenação e secretaria consultam os avisos e as assinaturas.
create policy equipe_consulta_avisos_professores on public.avisos_professores
  for select to authenticated using ((select public.eh_equipe_ativa()));

create policy equipe_consulta_assinaturas_avisos on public.aviso_professor_assinaturas
  for select to authenticated using ((select public.eh_equipe_ativa()));

-- 3. Enviar aviso (coordenação ou secretaria) -------------------------------
create or replace function public.enviar_aviso_professores(
  p_categoria text,
  p_professor_id uuid,
  p_titulo text,
  p_conteudo text,
  p_destaque boolean,
  p_expira_em timestamptz)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_id uuid;
  v_titulo text := btrim(p_titulo);
  v_conteudo text := btrim(p_conteudo);
begin
  if not public.eh_equipe_ativa() then
    raise exception using
      errcode = '42501',
      message = 'Somente a coordenação ou secretaria ativa pode enviar avisos.';
  end if;

  if p_categoria is null or p_categoria not in ('geral', 'particular') then
    raise exception using errcode = '22023', message = 'Escolha Geral ou Particular.';
  end if;

  if v_titulo is null or char_length(v_titulo) not between 1 and 150 then
    raise exception using errcode = '22023', message = 'O título deve ter entre 1 e 150 caracteres.';
  end if;

  if v_conteudo is null or char_length(v_conteudo) not between 1 and 5000 then
    raise exception using errcode = '22023', message = 'A mensagem deve ter entre 1 e 5000 caracteres.';
  end if;

  if p_expira_em is null
     or p_expira_em <= now()
     or p_expira_em > now() + interval '1 year' then
    raise exception using errcode = '22023', message = 'Escolha um prazo entre agora e 1 ano.';
  end if;

  if p_categoria = 'particular' then
    perform 1 from public.professores
    where id = p_professor_id and ativo = true
    for share;

    if not found then
      raise exception using errcode = '22023', message = 'Selecione um professor ativo.';
    end if;
  elsif p_professor_id is not null then
    raise exception using errcode = '22023', message = 'O aviso geral não tem professor específico.';
  end if;

  insert into public.avisos_professores
    (categoria, professor_id, titulo, conteudo, destaque, expira_em, criado_por)
  values
    (p_categoria,
     case when p_categoria = 'particular' then p_professor_id end,
     v_titulo, v_conteudo, coalesce(p_destaque, false), p_expira_em, auth.uid())
  returning id into v_id;

  return v_id;
end;
$function$;

-- 4. Mural do professor (somente avisos dentro do prazo) --------------------
create or replace function public.listar_avisos_professor()
returns table(
  id uuid, categoria text, titulo text, conteudo text, destaque boolean,
  expira_em timestamptz, criado_em timestamptz,
  remetente text, assinado_em timestamptz, nome_assinatura text)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_professor_id uuid;
begin
  select p.id into v_professor_id
  from public.professores p
  join public.perfis pf on pf.id = p.usuario_id
  where p.usuario_id = auth.uid()
    and p.ativo = true
    and pf.perfil = 'professor'
    and pf.ativo = true;

  if v_professor_id is null then
    raise exception using errcode = '42501', message = 'Conta de professor ativa não encontrada.';
  end if;

  return query
  select a.id, a.categoria, a.titulo, a.conteudo, a.destaque,
         a.expira_em, a.criado_em,
         case when r.perfil = 'secretaria' then 'Secretaria' else 'Coordenação' end,
         s.assinado_em, s.nome_assinatura
  from public.avisos_professores a
  left join public.perfis r on r.id = a.criado_por
  left join public.aviso_professor_assinaturas s
    on s.aviso_id = a.id and s.professor_id = v_professor_id
  where a.expira_em > now()
    and (a.categoria = 'geral' or a.professor_id = v_professor_id)
  order by a.destaque desc, a.criado_em desc;
end;
$function$;

-- 5. Assinar (marcar como visto) ---------------------------------------------
create or replace function public.assinar_aviso_professor(p_aviso_id uuid, p_nome text)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_professor_id uuid;
  v_id uuid;
  v_nome text := btrim(p_nome);
begin
  select p.id into v_professor_id
  from public.professores p
  join public.perfis pf on pf.id = p.usuario_id
  where p.usuario_id = auth.uid()
    and p.ativo = true
    and pf.perfil = 'professor'
    and pf.ativo = true;

  if v_professor_id is null then
    raise exception using errcode = '42501', message = 'Conta de professor ativa não encontrada.';
  end if;

  if v_nome is null or char_length(v_nome) not between 3 and 150 then
    raise exception using errcode = '22023', message = 'Digite seu nome (3 a 150 caracteres).';
  end if;

  perform 1 from public.avisos_professores a
  where a.id = p_aviso_id
    and a.expira_em > now()
    and (a.categoria = 'geral' or a.professor_id = v_professor_id);

  if not found then
    raise exception using errcode = '22023', message = 'Aviso indisponível ou fora do prazo.';
  end if;

  insert into public.aviso_professor_assinaturas (aviso_id, professor_id, nome_assinatura)
  values (p_aviso_id, v_professor_id, v_nome)
  on conflict (aviso_id, professor_id) do nothing
  returning id into v_id;

  if v_id is null then
    raise exception using errcode = '22023', message = 'Você já assinou este aviso.';
  end if;

  return v_id;
end;
$function$;

revoke execute on function public.enviar_aviso_professores(text, uuid, text, text, boolean, timestamptz) from public, anon;
revoke execute on function public.listar_avisos_professor() from public, anon;
revoke execute on function public.assinar_aviso_professor(uuid, text) from public, anon;
grant execute on function public.enviar_aviso_professores(text, uuid, text, text, boolean, timestamptz) to authenticated;
grant execute on function public.listar_avisos_professor() to authenticated;
grant execute on function public.assinar_aviso_professor(uuid, text) to authenticated;

commit;
