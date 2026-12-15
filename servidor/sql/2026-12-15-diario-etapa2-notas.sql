-- =====================================================================
-- DIÁRIO DE CLASSE — ETAPA 2: avaliações, notas e médias com pesos
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer a etapa 1 (2026-12-15-diario-etapa1.sql) já aplicada.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Regras:
--   * Cada diário (professor + matéria + turma) tem avaliações por bimestre:
--     nome, data e peso. O bimestre vem da data da avaliação.
--   * Notas de 0 a 10 (até 2 casas). Nota em branco = ainda não lançada.
--   * Média do bimestre = soma(nota × peso) / soma(pesos das notas lançadas).
--     É parcial: avaliação sem nota daquele aluno não entra na conta.
--   * Professor cria, altera e exclui enquanto o bimestre está aberto.
--     Coordenação corrige mesmo com o bimestre fechado. Secretaria só consulta.
-- =====================================================================

begin;

-- 1. Tabelas -------------------------------------------------------------
create table public.diario_avaliacoes (
  id uuid primary key default gen_random_uuid(),
  vinculo_turma_id uuid not null references public.professor_materia_turmas(id),
  bimestre_id uuid not null references public.bimestres(id),
  nome text not null check (char_length(btrim(nome)) between 1 and 80),
  data date not null,
  peso numeric(4, 2) not null check (peso > 0 and peso <= 10),
  criado_por uuid not null default auth.uid(),
  criado_em timestamptz not null default now(),
  atualizado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  constraint diario_avaliacoes_criado_por_fkey foreign key (criado_por) references public.perfis(id),
  constraint diario_avaliacoes_atualizado_por_fkey foreign key (atualizado_por) references public.perfis(id)
);

create index diario_avaliacoes_vinculo_bimestre_idx
  on public.diario_avaliacoes (vinculo_turma_id, bimestre_id);

create table public.diario_notas (
  avaliacao_id uuid not null references public.diario_avaliacoes(id) on delete cascade,
  aluno_id uuid not null references public.alunos(id),
  nota numeric(4, 2) not null check (nota between 0 and 10),
  atualizado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(),
  primary key (avaliacao_id, aluno_id),
  constraint diario_notas_atualizado_por_fkey foreign key (atualizado_por) references public.perfis(id)
);

create index diario_notas_aluno_idx on public.diario_notas (aluno_id);

-- 2. Segurança -----------------------------------------------------------
alter table public.diario_avaliacoes enable row level security;
alter table public.diario_notas enable row level security;

revoke all on public.diario_avaliacoes from anon;
revoke all on public.diario_notas from anon;
revoke insert, update, delete on public.diario_avaliacoes from authenticated;
revoke insert, update, delete on public.diario_notas from authenticated;
grant select on public.diario_avaliacoes to authenticated;
grant select on public.diario_notas to authenticated;

create policy diario_consulta_avaliacoes on public.diario_avaliacoes
  for select to authenticated using (
    (select public.eh_equipe_ativa())
    or public.eh_professor_do_vinculo(vinculo_turma_id)
  );

create policy diario_consulta_notas on public.diario_notas
  for select to authenticated using (
    exists (
      select 1 from public.diario_avaliacoes av
      where av.id = diario_notas.avaliacao_id
        and (
          (select public.eh_equipe_ativa())
          or public.eh_professor_do_vinculo(av.vinculo_turma_id)
        )
    )
  );

-- 3. Validação comum (uso interno) ------------------------------------------------
-- Confere quem pode alterar o diário naquela data e devolve o bimestre.
-- Diferente da chamada, avaliações podem ser marcadas com data futura.
create or replace function public.diario_bimestre_editavel(p_vinculo_turma_id uuid, p_data date)
returns uuid
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_coordenacao boolean := public.eh_coordenacao_ativa();
  v_ano integer;
  v_bimestre public.bimestres%rowtype;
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

  select * into v_bimestre
  from public.bimestres b
  where b.ano_letivo = v_ano
    and p_data between b.data_inicio and b.data_fim;

  if not found then
    raise exception using errcode = '22023',
      message = format('A data %s não está dentro de nenhum bimestre de %s.',
                       to_char(p_data, 'DD/MM/YYYY'), v_ano);
  end if;

  if v_bimestre.fechado and not v_coordenacao then
    raise exception using errcode = '42501',
      message = format('O %sº bimestre está fechado. Só a coordenação pode alterar.', v_bimestre.numero);
  end if;

  return v_bimestre.id;
end;
$function$;

-- 4. Criar ou alterar avaliação ------------------------------------------------
-- p_avaliacao_id nulo = nova avaliação.
create or replace function public.salvar_avaliacao(
  p_avaliacao_id uuid,
  p_vinculo_turma_id uuid,
  p_nome text,
  p_data date,
  p_peso numeric)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_nome text := btrim(p_nome);
  v_bimestre_id uuid;
  v_atual public.diario_avaliacoes%rowtype;
begin
  if v_nome is null or char_length(v_nome) not between 1 and 80 then
    raise exception using errcode = '22023', message = 'O nome da avaliação deve ter de 1 a 80 caracteres.';
  end if;

  if p_peso is null or p_peso <= 0 or p_peso > 10 then
    raise exception using errcode = '22023', message = 'O peso deve ser maior que 0 e no máximo 10.';
  end if;

  if p_data is null then
    raise exception using errcode = '22023', message = 'Informe a data da avaliação.';
  end if;

  v_bimestre_id := public.diario_bimestre_editavel(p_vinculo_turma_id, p_data);

  if p_avaliacao_id is null then
    insert into public.diario_avaliacoes
      (vinculo_turma_id, bimestre_id, nome, data, peso, criado_por, atualizado_por)
    values
      (p_vinculo_turma_id, v_bimestre_id, v_nome, p_data, round(p_peso, 2), auth.uid(), auth.uid())
    returning id into v_atual.id;

    return v_atual.id;
  end if;

  select * into v_atual
  from public.diario_avaliacoes
  where id = p_avaliacao_id and vinculo_turma_id = p_vinculo_turma_id
  for update;

  if not found then
    raise exception using errcode = '22023', message = 'Avaliação não encontrada neste diário.';
  end if;

  -- Mudando de bimestre, o bimestre de origem também precisa estar liberado.
  if v_atual.bimestre_id <> v_bimestre_id then
    perform public.diario_bimestre_editavel(p_vinculo_turma_id, v_atual.data);
  end if;

  update public.diario_avaliacoes
  set nome = v_nome,
      data = p_data,
      peso = round(p_peso, 2),
      bimestre_id = v_bimestre_id,
      atualizado_por = auth.uid(),
      atualizado_em = now()
  where id = v_atual.id;

  return v_atual.id;
end;
$function$;

-- 5. Excluir avaliação (e suas notas) --------------------------------------------
create or replace function public.excluir_avaliacao(p_avaliacao_id uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_atual public.diario_avaliacoes%rowtype;
begin
  select * into v_atual
  from public.diario_avaliacoes
  where id = p_avaliacao_id
  for update;

  if not found then
    raise exception using errcode = '22023', message = 'Avaliação não encontrada.';
  end if;

  perform public.diario_bimestre_editavel(v_atual.vinculo_turma_id, v_atual.data);

  delete from public.diario_avaliacoes where id = v_atual.id;
  return v_atual.id;
end;
$function$;

-- 6. Alunos e notas de uma avaliação -------------------------------------------
-- Matriculados na turma na data da avaliação + quem já tem nota nela.
create or replace function public.listar_notas_avaliacao(p_avaliacao_id uuid)
returns table(aluno_id uuid, nome text, ra text, nota numeric)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_av public.diario_avaliacoes%rowtype;
  v_turma_id uuid;
begin
  select * into v_av from public.diario_avaliacoes where id = p_avaliacao_id;

  if not found
     or not (public.eh_professor_do_vinculo(v_av.vinculo_turma_id) or public.eh_equipe_ativa()) then
    raise exception using errcode = '42501', message = 'Avaliação indisponível para sua conta.';
  end if;

  select pmt.turma_id into v_turma_id
  from public.professor_materia_turmas pmt
  where pmt.id = v_av.vinculo_turma_id;

  return query
  select a.id, a.nome, a.ra, n.nota
  from public.alunos a
  left join public.diario_notas n
    on n.avaliacao_id = v_av.id and n.aluno_id = a.id
  where a.id in (
    select mt.aluno_id
    from public.matriculas mt
    where mt.turma_id = v_turma_id
      and mt.data_inicio <= v_av.data
      and (mt.data_fim is null or mt.data_fim > v_av.data)
    union
    select n2.aluno_id
    from public.diario_notas n2
    where n2.avaliacao_id = v_av.id
  )
  order by a.nome, a.ra;
end;
$function$;

-- 7. Salvar notas ----------------------------------------------------------------
-- p_notas: [{"aluno_id": "...", "nota": 7.5}, {"aluno_id": "...", "nota": null}]
-- nota null apaga a nota daquele aluno. Alunos fora da lista não mudam.
create or replace function public.salvar_notas(p_avaliacao_id uuid, p_notas jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_av public.diario_avaliacoes%rowtype;
  v_permitidos uuid[];
  v_alterados integer := 0;
  v_n integer;
begin
  select * into v_av
  from public.diario_avaliacoes
  where id = p_avaliacao_id
  for update;

  if not found then
    raise exception using errcode = '22023', message = 'Avaliação não encontrada.';
  end if;

  perform public.diario_bimestre_editavel(v_av.vinculo_turma_id, v_av.data);

  if p_notas is null or jsonb_typeof(p_notas) <> 'array' then
    raise exception using errcode = '22023', message = 'Notas inválidas.';
  end if;

  if exists (
       select 1 from jsonb_to_recordset(p_notas) as r(aluno_id uuid, nota numeric)
       where r.aluno_id is null or (r.nota is not null and (r.nota < 0 or r.nota > 10))
     )
     or exists (
       select r.aluno_id from jsonb_to_recordset(p_notas) as r(aluno_id uuid, nota numeric)
       group by r.aluno_id having count(*) > 1
     ) then
    raise exception using errcode = '22023', message = 'As notas devem ser de 0 a 10.';
  end if;

  select coalesce(array_agg(l.aluno_id), '{}') into v_permitidos
  from public.listar_notas_avaliacao(p_avaliacao_id) l;

  if exists (
    select 1 from jsonb_to_recordset(p_notas) as r(aluno_id uuid, nota numeric)
    where r.aluno_id <> all (v_permitidos)
  ) then
    raise exception using errcode = '22023',
      message = 'A lista de alunos mudou. Atualize a página e lance as notas de novo.';
  end if;

  delete from public.diario_notas n
  using jsonb_to_recordset(p_notas) as r(aluno_id uuid, nota numeric)
  where n.avaliacao_id = v_av.id and n.aluno_id = r.aluno_id and r.nota is null;
  get diagnostics v_n = row_count;
  v_alterados := v_alterados + v_n;

  insert into public.diario_notas (avaliacao_id, aluno_id, nota, atualizado_por, atualizado_em)
  select v_av.id, r.aluno_id, round(r.nota, 2), auth.uid(), now()
  from jsonb_to_recordset(p_notas) as r(aluno_id uuid, nota numeric)
  where r.nota is not null
  on conflict (avaliacao_id, aluno_id) do update
    set nota = excluded.nota,
        atualizado_por = excluded.atualizado_por,
        atualizado_em = excluded.atualizado_em
    where public.diario_notas.nota is distinct from excluded.nota;
  get diagnostics v_n = row_count;
  v_alterados := v_alterados + v_n;

  return v_alterados;
end;
$function$;

-- 8. Médias do bimestre ---------------------------------------------------------
-- Alunos matriculados em algum momento do bimestre + quem tem nota nele.
create or replace function public.listar_medias_bimestre(p_vinculo_turma_id uuid, p_bimestre_id uuid)
returns table(aluno_id uuid, nome text, ra text, media numeric, avaliacoes_com_nota integer, total_avaliacoes integer)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_turma_id uuid;
  v_bim public.bimestres%rowtype;
  v_total integer;
begin
  if not (public.eh_professor_do_vinculo(p_vinculo_turma_id) or public.eh_equipe_ativa()) then
    raise exception using errcode = '42501', message = 'Diário indisponível para sua conta.';
  end if;

  select * into v_bim from public.bimestres where id = p_bimestre_id;
  if not found then
    raise exception using errcode = '22023', message = 'Bimestre não encontrado.';
  end if;

  select pmt.turma_id into v_turma_id
  from public.professor_materia_turmas pmt
  where pmt.id = p_vinculo_turma_id;

  select count(*) into v_total
  from public.diario_avaliacoes av
  where av.vinculo_turma_id = p_vinculo_turma_id and av.bimestre_id = p_bimestre_id;

  return query
  with avs as (
    select av.id, av.peso
    from public.diario_avaliacoes av
    where av.vinculo_turma_id = p_vinculo_turma_id and av.bimestre_id = p_bimestre_id
  ),
  alunos_bim as (
    select mt.aluno_id
    from public.matriculas mt
    where mt.turma_id = v_turma_id
      and mt.data_inicio <= v_bim.data_fim
      and (mt.data_fim is null or mt.data_fim > v_bim.data_inicio)
    union
    select n.aluno_id from public.diario_notas n join avs on avs.id = n.avaliacao_id
  )
  select a.id, a.nome, a.ra,
         round(sum(n.nota * avs.peso) / nullif(sum(avs.peso) filter (where n.nota is not null), 0), 2),
         count(n.nota)::integer,
         v_total
  from alunos_bim ab
  join public.alunos a on a.id = ab.aluno_id
  left join (public.diario_notas n join avs on avs.id = n.avaliacao_id) on n.aluno_id = a.id
  group by a.id, a.nome, a.ra
  order by a.nome, a.ra;
end;
$function$;

-- 9. Permissões das funções ----------------------------------------------------
revoke execute on function public.diario_bimestre_editavel(uuid, date) from public, anon, authenticated;
revoke execute on function public.salvar_avaliacao(uuid, uuid, text, date, numeric) from public, anon;
revoke execute on function public.excluir_avaliacao(uuid) from public, anon;
revoke execute on function public.listar_notas_avaliacao(uuid) from public, anon;
revoke execute on function public.salvar_notas(uuid, jsonb) from public, anon;
revoke execute on function public.listar_medias_bimestre(uuid, uuid) from public, anon;

grant execute on function public.salvar_avaliacao(uuid, uuid, text, date, numeric) to authenticated;
grant execute on function public.excluir_avaliacao(uuid) to authenticated;
grant execute on function public.listar_notas_avaliacao(uuid) to authenticated;
grant execute on function public.salvar_notas(uuid, jsonb) to authenticated;
grant execute on function public.listar_medias_bimestre(uuid, uuid) to authenticated;

commit;
