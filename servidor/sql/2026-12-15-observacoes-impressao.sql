-- =====================================================================
-- IMPRESSÃO DAS OBSERVAÇÕES DOS PROFESSORES (coordenação)
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer a etapa 3 do diário (tabela diario_observacoes) já aplicada.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Função só de leitura: devolve as observações de todas as matérias de
-- uma turma, num período, com nome e RA do aluno, matéria, professor e
-- quem escreveu. A coordenação escolhe na página o que vai ser impresso.
-- Somente a coordenação pode consultar.
-- =====================================================================

begin;

create or replace function public.observacoes_turma(p_turma_id uuid, p_inicio date, p_fim date)
returns table(
  id uuid,
  aluno_id uuid,
  aluno_nome text,
  aluno_ra text,
  data date,
  texto text,
  materia text,
  professor text,
  autor_nome text,
  autor_perfil text)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if not public.eh_coordenacao_ativa() then
    raise exception using errcode = '42501',
      message = 'Somente a coordenação pode imprimir as observações.';
  end if;

  return query
  select o.id, a.id, a.nome, a.ra, o.data, o.texto,
         m.nome, p.nome, pf.nome, pf.perfil
  from public.diario_observacoes o
  join public.professor_materia_turmas pmt on pmt.id = o.vinculo_turma_id
  join public.professor_materias pm on pm.id = pmt.professor_materia_id
  join public.materias m on m.id = pm.materia_id
  join public.professores p on p.id = pm.professor_id
  join public.alunos a on a.id = o.aluno_id
  left join public.perfis pf on pf.id = o.criado_por
  where pmt.turma_id = p_turma_id
    and o.data between coalesce(p_inicio, '-infinity'::date) and coalesce(p_fim, 'infinity'::date)
  order by a.nome, a.ra, o.data, o.criado_em;
end;
$function$;

revoke execute on function public.observacoes_turma(uuid, date, date) from public, anon;
grant execute on function public.observacoes_turma(uuid, date, date) to authenticated;

commit;
