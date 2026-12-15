-- =====================================================================
-- DIÁRIO DE CLASSE — ETAPA 1: bimestres, chamada e conteúdo das aulas
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer o SQL do perfil secretaria (função eh_equipe_ativa) já aplicado.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Regras:
--   * Um diário por vínculo professor + matéria + turma (professor_materia_turmas).
--   * A coordenação cadastra as datas dos 4 bimestres de cada ano letivo
--     e fecha/reabre cada bimestre (vale para todas as turmas).
--   * Uma aula por dia em cada diário, com 1 a 6 aulas no dia.
--   * Presença marcada aula por aula: situacoes = {'P','F'} = presente na
--     1ª e faltou na 2ª. 'J' = falta justificada (só a coordenação marca).
--   * Professor lança e altera enquanto o bimestre está aberto.
--     Coordenação corrige mesmo com o bimestre fechado.
--     Secretaria só consulta.
--   * Ninguém grava direto nas tabelas: tudo passa pelas funções abaixo.
-- =====================================================================

begin;

-- 1. Funções de apoio ---------------------------------------------------
create or replace function public.eh_coordenacao_ativa()
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.perfis
    where id = (select auth.uid())
      and perfil = 'coordenacao'
      and ativo = true
  );
$function$;

-- Verdadeiro se a conta conectada é o professor ativo desse vínculo ativo.
create or replace function public.eh_professor_do_vinculo(p_vinculo_turma_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
    from public.professor_materia_turmas pmt
    join public.professor_materias pm on pm.id = pmt.professor_materia_id
    join public.professores p on p.id = pm.professor_id
    join public.perfis pf on pf.id = p.usuario_id
    join public.materias m on m.id = pm.materia_id
    join public.turmas t on t.id = pmt.turma_id
    where pmt.id = p_vinculo_turma_id
      and p.usuario_id = (select auth.uid())
      and pf.perfil = 'professor'
      and pf.ativo = true
      and p.ativo = true
      and m.ativo = true
      and t.ativo = true
      and pmt.ativo = true
  );
$function$;

-- 2. Tabelas -------------------------------------------------------------
create table public.bimestres (
  id uuid primary key default gen_random_uuid(),
  ano_letivo integer not null check (ano_letivo between 2000 and 2100),
  numero smallint not null check (numero between 1 and 4),
  data_inicio date not null,
  data_fim date not null,
  fechado boolean not null default false,
  fechado_em timestamptz,
  fechado_por uuid,
  atualizado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  constraint bimestres_unico unique (ano_letivo, numero),
  constraint bimestres_datas check (data_fim >= data_inicio),
  constraint bimestres_no_ano check (
    extract(year from data_inicio) = ano_letivo
    and extract(year from data_fim) = ano_letivo
  ),
  constraint bimestres_fechado_por_fkey foreign key (fechado_por) references public.perfis(id),
  constraint bimestres_atualizado_por_fkey foreign key (atualizado_por) references public.perfis(id)
);

create table public.diario_aulas (
  id uuid primary key default gen_random_uuid(),
  vinculo_turma_id uuid not null references public.professor_materia_turmas(id),
  data date not null,
  qtd_aulas smallint not null default 1 check (qtd_aulas between 1 and 6),
  conteudo text check (conteudo is null or char_length(conteudo) between 1 and 5000),
  chamada_feita boolean not null default false,
  criado_por uuid not null default auth.uid(),
  criado_em timestamptz not null default now(),
  atualizado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  constraint diario_aulas_unica unique (vinculo_turma_id, data),
  constraint diario_aulas_criado_por_fkey foreign key (criado_por) references public.perfis(id),
  constraint diario_aulas_atualizado_por_fkey foreign key (atualizado_por) references public.perfis(id)
);

create index diario_aulas_vinculo_data_idx on public.diario_aulas (vinculo_turma_id, data);

create table public.diario_frequencias (
  aula_id uuid not null references public.diario_aulas(id) on delete cascade,
  aluno_id uuid not null references public.alunos(id),
  situacoes text[] not null check (
    cardinality(situacoes) between 1 and 6
    and situacoes <@ array['P', 'F', 'J']::text[]
  ),
  atualizado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  primary key (aula_id, aluno_id),
  constraint diario_frequencias_atualizado_por_fkey foreign key (atualizado_por) references public.perfis(id)
);

create index diario_frequencias_aluno_idx on public.diario_frequencias (aluno_id);

-- 3. Segurança -----------------------------------------------------------
alter table public.bimestres enable row level security;
alter table public.diario_aulas enable row level security;
alter table public.diario_frequencias enable row level security;

revoke all on public.bimestres from anon;
revoke all on public.diario_aulas from anon;
revoke all on public.diario_frequencias from anon;
revoke insert, update, delete on public.bimestres from authenticated;
revoke insert, update, delete on public.diario_aulas from authenticated;
revoke insert, update, delete on public.diario_frequencias from authenticated;
grant select on public.bimestres to authenticated;
grant select on public.diario_aulas to authenticated;
grant select on public.diario_frequencias to authenticated;

-- Qualquer conta ativa consulta as datas dos bimestres.
create policy contas_ativas_consultam_bimestres on public.bimestres
  for select to authenticated using (
    exists (
      select 1 from public.perfis
      where id = (select auth.uid()) and ativo = true
    )
  );

-- Diário: o professor do vínculo, a coordenação e a secretaria consultam.
create policy diario_consulta_aulas on public.diario_aulas
  for select to authenticated using (
    (select public.eh_equipe_ativa())
    or public.eh_professor_do_vinculo(vinculo_turma_id)
  );

create policy diario_consulta_frequencias on public.diario_frequencias
  for select to authenticated using (
    exists (
      select 1 from public.diario_aulas a
      where a.id = diario_frequencias.aula_id
        and (
          (select public.eh_equipe_ativa())
          or public.eh_professor_do_vinculo(a.vinculo_turma_id)
        )
    )
  );

-- 4. Bimestres (somente coordenação) -----------------------------------------
create or replace function public.salvar_bimestre(
  p_ano_letivo integer,
  p_numero integer,
  p_data_inicio date,
  p_data_fim date)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_atual public.bimestres%rowtype;
  v_id uuid;
begin
  if not public.eh_coordenacao_ativa() then
    raise exception using errcode = '42501',
      message = 'Somente a coordenação pode alterar os bimestres.';
  end if;

  if p_numero is null or p_numero not between 1 and 4 then
    raise exception using errcode = '22023', message = 'Bimestre inválido.';
  end if;

  if p_data_inicio is null or p_data_fim is null or p_data_fim < p_data_inicio then
    raise exception using errcode = '22023',
      message = 'A data final precisa ser igual ou depois da data inicial.';
  end if;

  if extract(year from p_data_inicio) <> p_ano_letivo
     or extract(year from p_data_fim) <> p_ano_letivo then
    raise exception using errcode = '22023',
      message = format('As datas precisam estar dentro de %s.', p_ano_letivo);
  end if;

  -- Os bimestres seguem em ordem e não se sobrepõem.
  if exists (
    select 1 from public.bimestres b
    where b.ano_letivo = p_ano_letivo
      and b.numero <> p_numero
      and (
        (b.numero < p_numero and b.data_fim >= p_data_inicio)
        or (b.numero > p_numero and b.data_inicio <= p_data_fim)
      )
  ) then
    raise exception using errcode = '22023',
      message = 'As datas se sobrepõem a outro bimestre ou estão fora de ordem.';
  end if;

  select * into v_atual
  from public.bimestres
  where ano_letivo = p_ano_letivo and numero = p_numero
  for update;

  -- Não deixa aulas já registradas fora de qualquer bimestre.
  if found and exists (
    select 1
    from public.diario_aulas a
    join public.professor_materia_turmas pmt on pmt.id = a.vinculo_turma_id
    join public.turmas t on t.id = pmt.turma_id
    where t.ano_letivo = p_ano_letivo
      and a.data between v_atual.data_inicio and v_atual.data_fim
      and a.data not between p_data_inicio and p_data_fim
  ) then
    raise exception using errcode = '22023',
      message = 'Há aulas registradas em datas que ficariam fora do bimestre.';
  end if;

  insert into public.bimestres (ano_letivo, numero, data_inicio, data_fim, atualizado_por, atualizado_em)
  values (p_ano_letivo, p_numero, p_data_inicio, p_data_fim, auth.uid(), now())
  on conflict (ano_letivo, numero) do update
    set data_inicio = excluded.data_inicio,
        data_fim = excluded.data_fim,
        atualizado_por = excluded.atualizado_por,
        atualizado_em = excluded.atualizado_em
  returning id into v_id;

  return v_id;
end;
$function$;

create or replace function public.definir_bimestre_fechado(p_bimestre_id uuid, p_fechado boolean)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_id uuid;
begin
  if not public.eh_coordenacao_ativa() then
    raise exception using errcode = '42501',
      message = 'Somente a coordenação pode fechar ou reabrir bimestres.';
  end if;

  update public.bimestres
  set fechado = coalesce(p_fechado, false),
      fechado_em = case when p_fechado then now() end,
      fechado_por = case when p_fechado then auth.uid() end,
      atualizado_por = auth.uid(),
      atualizado_em = now()
  where id = p_bimestre_id
  returning id into v_id;

  if v_id is null then
    raise exception using errcode = '22023', message = 'Bimestre não encontrado.';
  end if;

  return v_id;
end;
$function$;

-- 5. Alunos do diário numa data ---------------------------------------------
-- Matriculados na turma naquele dia (transferido no dia D já está na turma nova)
-- e também quem já tem presença registrada naquela aula.
create or replace function public.listar_alunos_diario(p_vinculo_turma_id uuid, p_data date)
returns table(aluno_id uuid, nome text, ra text)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_turma_id uuid;
begin
  if not (public.eh_professor_do_vinculo(p_vinculo_turma_id) or public.eh_equipe_ativa()) then
    raise exception using errcode = '42501',
      message = 'Diário indisponível para sua conta.';
  end if;

  select pmt.turma_id into v_turma_id
  from public.professor_materia_turmas pmt
  where pmt.id = p_vinculo_turma_id;

  return query
  select a.id, a.nome, a.ra
  from public.alunos a
  where a.id in (
    select mt.aluno_id
    from public.matriculas mt
    where mt.turma_id = v_turma_id
      and mt.data_inicio <= p_data
      and (mt.data_fim is null or mt.data_fim > p_data)
    union
    select f.aluno_id
    from public.diario_frequencias f
    join public.diario_aulas da on da.id = f.aula_id
    where da.vinculo_turma_id = p_vinculo_turma_id
      and da.data = p_data
  )
  order by a.nome, a.ra;
end;
$function$;

-- 6. Validação comum de lançamento (uso interno) ---------------------------------
-- Retorna true se quem lança é a coordenação.
create or replace function public.diario_validar_lancamento(p_vinculo_turma_id uuid, p_data date)
returns boolean
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_coordenacao boolean := public.eh_coordenacao_ativa();
  v_ano integer;
  v_bimestre public.bimestres%rowtype;
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not v_coordenacao and not public.eh_professor_do_vinculo(p_vinculo_turma_id) then
    raise exception using errcode = '42501',
      message = 'Você não pode lançar neste diário.';
  end if;

  select t.ano_letivo into v_ano
  from public.professor_materia_turmas pmt
  join public.turmas t on t.id = pmt.turma_id
  where pmt.id = p_vinculo_turma_id;

  if v_ano is null then
    raise exception using errcode = '22023', message = 'Diário não encontrado.';
  end if;

  if p_data is null or p_data > v_hoje then
    raise exception using errcode = '22023',
      message = 'Não é possível lançar aula em data futura.';
  end if;

  select * into v_bimestre
  from public.bimestres b
  where b.ano_letivo = v_ano
    and p_data between b.data_inicio and b.data_fim;

  if not found then
    raise exception using errcode = '22023',
      message = format('A data %s não está dentro de nenhum bimestre de %s. Confira com a coordenação.',
                       to_char(p_data, 'DD/MM/YYYY'), v_ano);
  end if;

  if v_bimestre.fechado and not v_coordenacao then
    raise exception using errcode = '42501',
      message = format('O %sº bimestre está fechado. Só a coordenação pode alterar.', v_bimestre.numero);
  end if;

  return v_coordenacao;
end;
$function$;

-- 7. Salvar chamada ---------------------------------------------------------
-- p_presencas: [{"aluno_id": "...", "situacoes": ["P","F"]}, ...]
-- Precisa trazer todos os alunos do dia, cada um com p_qtd_aulas marcações.
create or replace function public.salvar_chamada(
  p_vinculo_turma_id uuid,
  p_data date,
  p_qtd_aulas integer,
  p_presencas jsonb)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_coordenacao boolean;
  v_aula_id uuid;
  v_esperados uuid[];
  v_recebidos uuid[];
  v_problema text;
begin
  v_coordenacao := public.diario_validar_lancamento(p_vinculo_turma_id, p_data);

  if p_qtd_aulas is null or p_qtd_aulas not between 1 and 6 then
    raise exception using errcode = '22023', message = 'Número de aulas inválido (1 a 6).';
  end if;

  if p_presencas is null or jsonb_typeof(p_presencas) <> 'array' then
    raise exception using errcode = '22023', message = 'Chamada inválida.';
  end if;

  -- Cada aluno uma vez, com uma marcação válida por aula.
  if exists (
       select 1 from jsonb_to_recordset(p_presencas) as r(aluno_id uuid, situacoes text[])
       where r.aluno_id is null
          or r.situacoes is null
          or cardinality(r.situacoes) <> p_qtd_aulas
          or not r.situacoes <@ array['P', 'F', 'J']::text[]
          or array_position(r.situacoes, null) is not null
     )
     or exists (
       select r.aluno_id
       from jsonb_to_recordset(p_presencas) as r(aluno_id uuid, situacoes text[])
       group by r.aluno_id having count(*) > 1
     ) then
    raise exception using errcode = '22023',
      message = 'Chamada incompleta ou inválida. Atualize a página e tente de novo.';
  end if;

  -- A lista precisa bater com os alunos do dia.
  select coalesce(array_agg(l.aluno_id order by l.aluno_id), '{}')
  into v_esperados
  from public.listar_alunos_diario(p_vinculo_turma_id, p_data) l;

  select coalesce(array_agg(r.aluno_id order by r.aluno_id), '{}')
  into v_recebidos
  from jsonb_to_recordset(p_presencas) as r(aluno_id uuid, situacoes text[]);

  if v_esperados <> v_recebidos then
    raise exception using errcode = '22023',
      message = 'A lista de alunos mudou. Atualize a página e faça a chamada de novo.';
  end if;

  select id into v_aula_id
  from public.diario_aulas
  where vinculo_turma_id = p_vinculo_turma_id and data = p_data
  for update;

  -- Professor não cria nem remove falta justificada.
  if not v_coordenacao then
    select format('Falta justificada não pode ser alterada pelo professor (%s).', a.nome)
    into v_problema
    from jsonb_to_recordset(p_presencas) as r(aluno_id uuid, situacoes text[])
    join public.alunos a on a.id = r.aluno_id
    left join public.diario_frequencias f
      on f.aula_id = v_aula_id and f.aluno_id = r.aluno_id
    cross join lateral generate_series(1, greatest(cardinality(r.situacoes), coalesce(cardinality(f.situacoes), 0))) as i
    where (r.situacoes[i] = 'J' or f.situacoes[i] = 'J')
      and r.situacoes[i] is distinct from f.situacoes[i]
    limit 1;

    if v_problema is not null then
      raise exception using errcode = '42501', message = v_problema;
    end if;
  end if;

  if v_aula_id is null then
    insert into public.diario_aulas
      (vinculo_turma_id, data, qtd_aulas, chamada_feita, criado_por, atualizado_por)
    values
      (p_vinculo_turma_id, p_data, p_qtd_aulas, true, auth.uid(), auth.uid())
    returning id into v_aula_id;
  else
    update public.diario_aulas
    set qtd_aulas = p_qtd_aulas,
        chamada_feita = true,
        atualizado_por = auth.uid(),
        atualizado_em = now()
    where id = v_aula_id;
  end if;

  delete from public.diario_frequencias f
  where f.aula_id = v_aula_id
    and f.aluno_id <> all (v_recebidos);

  insert into public.diario_frequencias (aula_id, aluno_id, situacoes, atualizado_por, atualizado_em)
  select v_aula_id, r.aluno_id, r.situacoes, auth.uid(), now()
  from jsonb_to_recordset(p_presencas) as r(aluno_id uuid, situacoes text[])
  on conflict (aula_id, aluno_id) do update
    set situacoes = excluded.situacoes,
        atualizado_por = excluded.atualizado_por,
        atualizado_em = excluded.atualizado_em
    where public.diario_frequencias.situacoes is distinct from excluded.situacoes;

  return v_aula_id;
end;
$function$;

-- 8. Salvar conteúdo da aula ------------------------------------------------
create or replace function public.salvar_conteudo_aula(
  p_vinculo_turma_id uuid,
  p_data date,
  p_qtd_aulas integer,
  p_conteudo text)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_aula public.diario_aulas%rowtype;
  v_conteudo text := btrim(p_conteudo);
begin
  perform public.diario_validar_lancamento(p_vinculo_turma_id, p_data);

  if p_qtd_aulas is null or p_qtd_aulas not between 1 and 6 then
    raise exception using errcode = '22023', message = 'Número de aulas inválido (1 a 6).';
  end if;

  if v_conteudo is null or char_length(v_conteudo) not between 1 and 5000 then
    raise exception using errcode = '22023',
      message = 'O conteúdo deve ter entre 1 e 5000 caracteres.';
  end if;

  select * into v_aula
  from public.diario_aulas
  where vinculo_turma_id = p_vinculo_turma_id and data = p_data
  for update;

  if not found then
    insert into public.diario_aulas
      (vinculo_turma_id, data, qtd_aulas, conteudo, criado_por, atualizado_por)
    values
      (p_vinculo_turma_id, p_data, p_qtd_aulas, v_conteudo, auth.uid(), auth.uid())
    returning id into v_aula.id;

    return v_aula.id;
  end if;

  -- O número de aulas de uma chamada já lançada muda pela aba Chamada.
  if v_aula.chamada_feita and v_aula.qtd_aulas <> p_qtd_aulas then
    raise exception using errcode = '22023',
      message = format('A chamada deste dia foi lançada com %s aula(s). Para mudar o número de aulas, use a aba Chamada.', v_aula.qtd_aulas);
  end if;

  update public.diario_aulas
  set qtd_aulas = p_qtd_aulas,
      conteudo = v_conteudo,
      atualizado_por = auth.uid(),
      atualizado_em = now()
  where id = v_aula.id;

  return v_aula.id;
end;
$function$;

-- 9. Permissões das funções ----------------------------------------------------
revoke execute on function public.eh_coordenacao_ativa() from public, anon;
revoke execute on function public.eh_professor_do_vinculo(uuid) from public, anon;
revoke execute on function public.salvar_bimestre(integer, integer, date, date) from public, anon;
revoke execute on function public.definir_bimestre_fechado(uuid, boolean) from public, anon;
revoke execute on function public.listar_alunos_diario(uuid, date) from public, anon;
revoke execute on function public.diario_validar_lancamento(uuid, date) from public, anon, authenticated;
revoke execute on function public.salvar_chamada(uuid, date, integer, jsonb) from public, anon;
revoke execute on function public.salvar_conteudo_aula(uuid, date, integer, text) from public, anon;

grant execute on function public.eh_coordenacao_ativa() to authenticated;
grant execute on function public.eh_professor_do_vinculo(uuid) to authenticated;
grant execute on function public.salvar_bimestre(integer, integer, date, date) to authenticated;
grant execute on function public.definir_bimestre_fechado(uuid, boolean) to authenticated;
grant execute on function public.listar_alunos_diario(uuid, date) to authenticated;
grant execute on function public.salvar_chamada(uuid, date, integer, jsonb) to authenticated;
grant execute on function public.salvar_conteudo_aula(uuid, date, integer, text) to authenticated;

commit;
