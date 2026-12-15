-- =====================================================================
-- DIÁRIO DE CLASSE — ETAPA 3: observações dos alunos
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Requer as etapas 1 e 2 já aplicadas.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- Regras:
--   * Observação = anotação sobre um aluno num diário (professor + matéria
--     + turma), com data. Vale a mesma regra de bimestre da chamada:
--     sem data futura e, com o bimestre fechado, só a coordenação lança.
--   * Professor exclui só as próprias observações (bimestre aberto).
--     Coordenação exclui qualquer uma. Secretaria só consulta.
--   * O resumo do bimestre (frequência + médias) é montado na página com
--     os dados das etapas 1 e 2; não precisa de tabela nova.
-- =====================================================================

begin;

-- 1. Tabela ---------------------------------------------------------------
create table public.diario_observacoes (
  id uuid primary key default gen_random_uuid(),
  vinculo_turma_id uuid not null references public.professor_materia_turmas(id),
  aluno_id uuid not null references public.alunos(id),
  data date not null,
  texto text not null check (char_length(btrim(texto)) between 1 and 2000),
  criado_por uuid not null default auth.uid(),
  criado_em timestamptz not null default now(),
  constraint diario_observacoes_criado_por_fkey foreign key (criado_por) references public.perfis(id)
);

create index diario_observacoes_vinculo_data_idx on public.diario_observacoes (vinculo_turma_id, data);

-- 2. Segurança ------------------------------------------------------------
alter table public.diario_observacoes enable row level security;

revoke all on public.diario_observacoes from anon;
revoke insert, update, delete on public.diario_observacoes from authenticated;
grant select on public.diario_observacoes to authenticated;

create policy diario_consulta_observacoes on public.diario_observacoes
  for select to authenticated using (
    (select public.eh_equipe_ativa())
    or public.eh_professor_do_vinculo(vinculo_turma_id)
  );

-- 3. Salvar observação ----------------------------------------------------------
create or replace function public.salvar_observacao(
  p_vinculo_turma_id uuid,
  p_aluno_id uuid,
  p_data date,
  p_texto text)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_texto text := btrim(p_texto);
  v_id uuid;
begin
  -- Mesmas regras da chamada: permissão, bimestre, sem data futura, fechado.
  perform public.diario_validar_lancamento(p_vinculo_turma_id, p_data);

  if v_texto is null or char_length(v_texto) not between 1 and 2000 then
    raise exception using errcode = '22023',
      message = 'A observação deve ter de 1 a 2000 caracteres.';
  end if;

  if not exists (
    select 1 from public.listar_alunos_diario(p_vinculo_turma_id, p_data) l
    where l.aluno_id = p_aluno_id
  ) then
    raise exception using errcode = '22023',
      message = 'Este aluno não estava na turma nessa data.';
  end if;

  insert into public.diario_observacoes (vinculo_turma_id, aluno_id, data, texto, criado_por)
  values (p_vinculo_turma_id, p_aluno_id, p_data, v_texto, auth.uid())
  returning id into v_id;

  return v_id;
end;
$function$;

-- 4. Excluir observação -----------------------------------------------------------
create or replace function public.excluir_observacao(p_observacao_id uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_obs public.diario_observacoes%rowtype;
begin
  select * into v_obs
  from public.diario_observacoes
  where id = p_observacao_id
  for update;

  if not found then
    raise exception using errcode = '22023', message = 'Observação não encontrada.';
  end if;

  -- Confere permissão e bimestre (professor não mexe em bimestre fechado).
  perform public.diario_validar_lancamento(v_obs.vinculo_turma_id, v_obs.data);

  if not public.eh_coordenacao_ativa() and v_obs.criado_por <> auth.uid() then
    raise exception using errcode = '42501',
      message = 'Você só pode excluir as observações que escreveu.';
  end if;

  delete from public.diario_observacoes where id = v_obs.id;
  return v_obs.id;
end;
$function$;

-- 5. Listar observações do bimestre (com nome do aluno e de quem escreveu) -----------
create or replace function public.listar_observacoes(p_vinculo_turma_id uuid, p_bimestre_id uuid)
returns table(
  id uuid, aluno_id uuid, aluno_nome text, data date, texto text,
  autor_nome text, autor_perfil text, criado_em timestamptz, minha boolean)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_bim public.bimestres%rowtype;
begin
  if not (public.eh_professor_do_vinculo(p_vinculo_turma_id) or public.eh_equipe_ativa()) then
    raise exception using errcode = '42501', message = 'Diário indisponível para sua conta.';
  end if;

  select * into v_bim from public.bimestres where bimestres.id = p_bimestre_id;
  if not found then
    raise exception using errcode = '22023', message = 'Bimestre não encontrado.';
  end if;

  return query
  select o.id, o.aluno_id, a.nome, o.data, o.texto,
         p.nome, p.perfil, o.criado_em, o.criado_por = auth.uid()
  from public.diario_observacoes o
  join public.alunos a on a.id = o.aluno_id
  left join public.perfis p on p.id = o.criado_por
  where o.vinculo_turma_id = p_vinculo_turma_id
    and o.data between v_bim.data_inicio and v_bim.data_fim
  order by o.data desc, o.criado_em desc;
end;
$function$;

-- 6. Permissões das funções -----------------------------------------------------
revoke execute on function public.salvar_observacao(uuid, uuid, date, text) from public, anon;
revoke execute on function public.excluir_observacao(uuid) from public, anon;
revoke execute on function public.listar_observacoes(uuid, uuid) from public, anon;

grant execute on function public.salvar_observacao(uuid, uuid, date, text) to authenticated;
grant execute on function public.excluir_observacao(uuid) to authenticated;
grant execute on function public.listar_observacoes(uuid, uuid) to authenticated;

commit;
