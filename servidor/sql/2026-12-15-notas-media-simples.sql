-- =====================================================================
-- NOTAS: MÉDIA SIMPLES E MÍNIMO DE 3 AVALIAÇÕES POR BIMESTRE
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer as etapas do diário e o boletim já aplicados.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Regras novas (combinadas com a coordenação):
--   * Toda avaliação vale de 0 a 10. Não há mais peso (todas valem 1).
--   * Média do bimestre = soma das notas ÷ número de avaliações do
--     bimestre. Avaliação sem nota do aluno conta como zero.
--   * Cada diário tem no mínimo 3 avaliações por bimestre: as 3 são
--     criadas automaticamente ("Avaliação 1, 2 e 3"); o professor pode
--     renomear, mudar a data e criar mais, mas não ficar com menos de 3.
-- =====================================================================

begin;

-- 1. Sem pesos: tudo passa a valer 1 -------------------------------------------
update public.diario_avaliacoes set peso = 1 where peso <> 1;

-- 2. Criar ou alterar avaliação (peso sempre 1; não deixa bimestre com < 3) ----------
-- p_peso continua na assinatura para não quebrar páginas antigas, mas é ignorado.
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

  if p_data is null then
    raise exception using errcode = '22023', message = 'Informe a data da avaliação.';
  end if;

  v_bimestre_id := public.diario_bimestre_editavel(p_vinculo_turma_id, p_data);

  if p_avaliacao_id is null then
    insert into public.diario_avaliacoes
      (vinculo_turma_id, bimestre_id, nome, data, peso, criado_por, atualizado_por)
    values
      (p_vinculo_turma_id, v_bimestre_id, v_nome, p_data, 1, auth.uid(), auth.uid())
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

  -- Mudando de bimestre: o de origem precisa estar liberado e continuar com 3 ou mais.
  if v_atual.bimestre_id <> v_bimestre_id then
    perform public.diario_bimestre_editavel(p_vinculo_turma_id, v_atual.data);

    if (select count(*) from public.diario_avaliacoes a
        where a.vinculo_turma_id = p_vinculo_turma_id and a.bimestre_id = v_atual.bimestre_id) <= 3 then
      raise exception using errcode = '22023',
        message = 'Cada bimestre precisa de pelo menos 3 avaliações. Crie outra antes de mudar esta de bimestre.';
    end if;
  end if;

  update public.diario_avaliacoes
  set nome = v_nome,
      data = p_data,
      peso = 1,
      bimestre_id = v_bimestre_id,
      atualizado_por = auth.uid(),
      atualizado_em = now()
  where id = v_atual.id;

  return v_atual.id;
end;
$function$;

-- 3. Excluir avaliação: nunca deixa o bimestre com menos de 3 ---------------------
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

  if (select count(*) from public.diario_avaliacoes a
      where a.vinculo_turma_id = v_atual.vinculo_turma_id and a.bimestre_id = v_atual.bimestre_id) <= 3 then
    raise exception using errcode = '22023',
      message = 'Cada bimestre precisa de pelo menos 3 avaliações. Esta não pode ser excluída.';
  end if;

  delete from public.diario_avaliacoes where id = v_atual.id;
  return v_atual.id;
end;
$function$;

-- 4. Garantir as 3 avaliações do bimestre -------------------------------------------
-- Cria "Avaliação N" (data = último dia do bimestre) até completar 3.
-- Devolve quantas foram criadas. Só quem pode lançar no diário consegue.
create or replace function public.garantir_avaliacoes_minimas(p_vinculo_turma_id uuid, p_bimestre_id uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_bim public.bimestres%rowtype;
  v_existentes integer;
  v_criadas integer := 0;
begin
  select * into v_bim from public.bimestres where id = p_bimestre_id;
  if not found then
    raise exception using errcode = '22023', message = 'Bimestre não encontrado.';
  end if;

  -- Permissão e bimestre aberto (ou coordenação).
  perform public.diario_bimestre_editavel(p_vinculo_turma_id, v_bim.data_fim);

  -- Evita criar em dobro se duas telas abrirem ao mesmo tempo.
  perform pg_advisory_xact_lock(hashtextextended(p_vinculo_turma_id::text || p_bimestre_id::text, 0));

  select count(*) into v_existentes
  from public.diario_avaliacoes
  where vinculo_turma_id = p_vinculo_turma_id and bimestre_id = p_bimestre_id;

  while v_existentes + v_criadas < 3 loop
    insert into public.diario_avaliacoes
      (vinculo_turma_id, bimestre_id, nome, data, peso, criado_por, atualizado_por)
    values
      (p_vinculo_turma_id, p_bimestre_id, format('Avaliação %s', v_existentes + v_criadas + 1),
       v_bim.data_fim, 1, auth.uid(), auth.uid());
    v_criadas := v_criadas + 1;
  end loop;

  return v_criadas;
end;
$function$;

-- 5. Médias do bimestre: soma ÷ número de avaliações (sem nota = 0) ---------------------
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
    select av.id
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
         case when v_total > 0 then round(coalesce(sum(n.nota), 0) / v_total, 2) end,
         count(n.nota)::integer,
         v_total
  from alunos_bim ab
  join public.alunos a on a.id = ab.aluno_id
  left join (public.diario_notas n join avs on avs.id = n.avaliacao_id) on n.aluno_id = a.id
  group by a.id, a.nome, a.ra
  order by a.nome, a.ra;
end;
$function$;

-- 6. Boletim com a mesma regra de média -----------------------------------------------
create or replace function public.boletim_turma(p_turma_id uuid)
returns table(
  aluno_id uuid,
  aluno_nome text,
  aluno_ra text,
  vinculo_id uuid,
  materia text,
  professor text,
  bimestre_numero smallint,
  bimestre_fechado boolean,
  media numeric,
  aulas integer,
  faltas integer,
  justificadas integer)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_ano integer;
begin
  if not public.eh_equipe_ativa() then
    raise exception using errcode = '42501',
      message = 'Somente a coordenação ou a secretaria pode consultar o boletim.';
  end if;

  select t.ano_letivo into v_ano from public.turmas t where t.id = p_turma_id;
  if v_ano is null then
    raise exception using errcode = '22023', message = 'Turma não encontrada.';
  end if;

  return query
  with alunos_turma as (
    select distinct mt.aluno_id
    from public.matriculas mt
    where mt.turma_id = p_turma_id
      and mt.data_fim is null
  ),
  vinculos as (
    select pmt.id, m.nome as materia, p.nome as professor
    from public.professor_materia_turmas pmt
    join public.professor_materias pm on pm.id = pmt.professor_materia_id
    join public.materias m on m.id = pm.materia_id
    join public.professores p on p.id = pm.professor_id
    where pmt.turma_id = p_turma_id
      and (pmt.ativo or exists (select 1 from public.diario_aulas da where da.vinculo_turma_id = pmt.id)
                     or exists (select 1 from public.diario_avaliacoes av where av.vinculo_turma_id = pmt.id))
  ),
  bims as (
    select b.id, b.numero, b.fechado, b.data_inicio, b.data_fim
    from public.bimestres b
    where b.ano_letivo = v_ano
  ),
  total_avs as (
    select av.vinculo_turma_id, av.bimestre_id, count(*) as total
    from public.diario_avaliacoes av
    where av.vinculo_turma_id in (select v.id from vinculos v)
    group by av.vinculo_turma_id, av.bimestre_id
  ),
  somas as (
    select av.vinculo_turma_id, av.bimestre_id, n.aluno_id, sum(n.nota) as soma
    from public.diario_avaliacoes av
    join public.diario_notas n on n.avaliacao_id = av.id
    where av.vinculo_turma_id in (select v.id from vinculos v)
    group by av.vinculo_turma_id, av.bimestre_id, n.aluno_id
  ),
  freq as (
    select da.vinculo_turma_id, b.id as bimestre_id, f.aluno_id,
           sum(cardinality(f.situacoes))::integer as aulas,
           sum((select count(*) from unnest(f.situacoes) s where s = 'F'))::integer as faltas,
           sum((select count(*) from unnest(f.situacoes) s where s = 'J'))::integer as justificadas
    from public.diario_aulas da
    join public.diario_frequencias f on f.aula_id = da.id
    join bims b on da.data between b.data_inicio and b.data_fim
    where da.vinculo_turma_id in (select v.id from vinculos v)
      and da.chamada_feita
    group by da.vinculo_turma_id, b.id, f.aluno_id
  )
  select a.id, a.nome, a.ra, v.id, v.materia, v.professor,
         b.numero, b.fechado,
         case when ta.total > 0 then round(coalesce(so.soma, 0) / ta.total, 2) end,
         coalesce(fr.aulas, 0), coalesce(fr.faltas, 0), coalesce(fr.justificadas, 0)
  from alunos_turma alt
  join public.alunos a on a.id = alt.aluno_id
  cross join vinculos v
  cross join bims b
  left join total_avs ta
    on ta.vinculo_turma_id = v.id and ta.bimestre_id = b.id
  left join somas so
    on so.vinculo_turma_id = v.id and so.bimestre_id = b.id and so.aluno_id = a.id
  left join freq fr
    on fr.vinculo_turma_id = v.id and fr.bimestre_id = b.id and fr.aluno_id = a.id
  order by a.nome, a.ra, v.materia, b.numero;
end;
$function$;

-- 7. Permissões ----------------------------------------------------------------
revoke execute on function public.garantir_avaliacoes_minimas(uuid, uuid) from public, anon;
grant execute on function public.garantir_avaliacoes_minimas(uuid, uuid) to authenticated;

commit;
