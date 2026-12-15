-- =====================================================================
-- BOLETIM ESCOLAR (para imprimir)
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer as 3 etapas do diário de classe já aplicadas.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Uma única função, só de leitura, que devolve para cada aluno da turma,
-- cada matéria (diário) e cada bimestre: média ponderada, aulas com
-- chamada, faltas e faltas justificadas. A página do boletim monta a
-- folha de cada aluno, a média final (soma dos 4 bimestres ÷ 4) e a
-- situação (média final ≥ 5,0 e frequência ≥ 75% => Aprovado).
--
-- Somente coordenação e secretaria podem consultar.
-- =====================================================================

begin;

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
    -- Alunos matriculados hoje na turma.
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
  medias as (
    select av.vinculo_turma_id, av.bimestre_id, n.aluno_id,
           round(sum(n.nota * av.peso) / nullif(sum(av.peso), 0), 2) as media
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
         me.media,
         coalesce(fr.aulas, 0), coalesce(fr.faltas, 0), coalesce(fr.justificadas, 0)
  from alunos_turma alt
  join public.alunos a on a.id = alt.aluno_id
  cross join vinculos v
  cross join bims b
  left join medias me
    on me.vinculo_turma_id = v.id and me.bimestre_id = b.id and me.aluno_id = a.id
  left join freq fr
    on fr.vinculo_turma_id = v.id and fr.bimestre_id = b.id and fr.aluno_id = a.id
  order by a.nome, a.ra, v.materia, b.numero;
end;
$function$;

revoke execute on function public.boletim_turma(uuid) from public, anon;
grant execute on function public.boletim_turma(uuid) to authenticated;

commit;
