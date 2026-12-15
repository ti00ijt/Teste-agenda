-- =====================================================================
-- Perfil SECRETARIA
-- Rode no Supabase: SQL Editor -> New query -> cole tudo -> Run.
-- Tudo acontece numa transação: se algo falhar, nada é aplicado.
--
-- A secretaria PODE: cadastrar professor, turma e aluno; transferir aluno;
--   vincular matéria/turma a professor; ver notificações, mensagens
--   (sem aprovar/editar) e o histórico geral com assinaturas.
-- A secretaria NÃO PODE: encerrar matrícula, arquivar turma,
--   arquivar/reativar professor, redefinir senha, aprovar/reprovar/editar
--   mensagens, cadastrar secretaria.
-- Cada registro novo guarda quem o criou (coluna criado_por).
-- =====================================================================

begin;

-- 1. Aceita o novo perfil ---------------------------------------------
alter table public.perfis drop constraint perfis_perfil_check;
alter table public.perfis add constraint perfis_perfil_check
  check (perfil = any (array['coordenacao', 'secretaria', 'professor', 'aluno']));

-- 2. Funções auxiliares -------------------------------------------------
-- Coordenação OU secretaria ativa.
create or replace function public.eh_equipe_ativa()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.perfis
    where id = (select auth.uid())
      and perfil in ('coordenacao', 'secretaria')
      and ativo = true
  );
$$;

-- Somente secretaria ativa.
create or replace function public.eh_secretaria_ativa()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.perfis
    where id = (select auth.uid())
      and perfil = 'secretaria'
      and ativo = true
  );
$$;

revoke execute on function public.eh_equipe_ativa() from public, anon;
revoke execute on function public.eh_secretaria_ativa() from public, anon;
grant execute on function public.eh_equipe_ativa() to authenticated;
grant execute on function public.eh_secretaria_ativa() to authenticated;

-- 3. Quem criou cada registro --------------------------------------------
-- O padrão auth.uid() registra a conta conectada. Registros antigos ficam vazios.
alter table public.alunos
  add column criado_por uuid default auth.uid(),
  add constraint alunos_criado_por_fkey foreign key (criado_por) references public.perfis(id);

alter table public.turmas
  add column criado_por uuid default auth.uid(),
  add constraint turmas_criado_por_fkey foreign key (criado_por) references public.perfis(id);

alter table public.professores
  add column criado_por uuid default auth.uid(),
  add constraint professores_criado_por_fkey foreign key (criado_por) references public.perfis(id);

alter table public.matriculas
  add column criado_por uuid default auth.uid(),
  add constraint matriculas_criado_por_fkey foreign key (criado_por) references public.perfis(id);

alter table public.professor_materias
  add column criado_por uuid default auth.uid(),
  add constraint professor_materias_criado_por_fkey foreign key (criado_por) references public.perfis(id);

alter table public.professor_materia_turmas
  add column criado_por uuid default auth.uid(),
  add constraint professor_materia_turmas_criado_por_fkey foreign key (criado_por) references public.perfis(id);

-- 4. Leitura para a secretaria (novas políticas; as da coordenação não mudam)
create policy secretaria_consulta_alunos on public.alunos
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_materias on public.materias
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_matriculas on public.matriculas
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_mensagens on public.mensagens
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_professor_materia_turmas on public.professor_materia_turmas
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_professor_materias on public.professor_materias
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_professores on public.professores
  for select to authenticated using ((select public.eh_secretaria_ativa()));

create policy secretaria_consulta_turmas on public.turmas
  for select to authenticated using ((select public.eh_secretaria_ativa()));

-- Secretaria cadastra turmas, sempre em nome dela mesma. Não há política de
-- UPDATE para ela: arquivar turma continua só com a coordenação.
create policy secretaria_cadastra_turmas on public.turmas
  for insert to authenticated
  with check ((select public.eh_secretaria_ativa()) and criado_por = (select auth.uid()));

-- Coordenação e secretaria enxergam o nome das contas da secretaria
-- (para mostrar "Cadastrado por: Secretaria (nome)").
create policy equipe_consulta_perfis_secretaria on public.perfis
  for select to authenticated
  using (perfil = 'secretaria' and (select public.eh_equipe_ativa()));

-- 5. Funções liberadas para a secretaria ---------------------------------

-- 5.1 Cadastro com conta de acesso (chamada pela Edge Function cadastrar-usuario).
-- p_coordenacao_id agora é "quem está cadastrando" (coordenação ou secretaria).
create or replace function public.finalizar_cadastro_com_acesso(
  p_coordenacao_id uuid, p_usuario_id uuid, p_tipo text, p_nome text,
  p_identificador text, p_turma_id uuid default null::uuid,
  p_materias uuid[] default null::uuid[])
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_cadastro_id uuid;
  v_materia_id uuid;
  v_responsavel text;
begin
  select p.perfil into v_responsavel
  from public.perfis p
  where p.id = p_coordenacao_id
    and p.perfil in ('coordenacao', 'secretaria')
    and p.ativo = true;

  if v_responsavel is null then
    raise exception using
      errcode = '42501',
      message = 'Cadastro permitido somente à coordenação ou secretaria ativa.';
  end if;

  if p_tipo is null
     or p_tipo not in ('aluno', 'professor', 'secretaria') then
    raise exception using
      errcode = '22023',
      message = 'Tipo de cadastro inválido.';
  end if;

  if p_tipo = 'secretaria' and v_responsavel <> 'coordenacao' then
    raise exception using
      errcode = '42501',
      message = 'Somente a coordenação pode cadastrar a secretaria.';
  end if;

  if p_nome is null or trim(p_nome) = ''
     or p_identificador is null
     or trim(p_identificador) = '' then
    raise exception using
      errcode = '22023',
      message = 'Preencha o nome e o RA, código ou e-mail.';
  end if;

  -- A conta precisa ter sido criada pelo servidor no Auth.
  if not exists (
    select 1 from auth.users u
    where u.id = p_usuario_id
  ) then
    raise exception using
      errcode = '22023',
      message = 'Conta de autenticação não encontrada.';
  end if;

  if p_tipo = 'aluno' then
    perform 1
    from public.turmas
    where id = p_turma_id and ativo = true
    for share;

    if not found then
      raise exception using
        errcode = '22023',
        message = 'Selecione uma turma ativa.';
    end if;
  elsif p_tipo = 'professor' then
    if p_materias is null
       or cardinality(p_materias) = 0 then
      raise exception using
        errcode = '22023',
        message = 'Adicione pelo menos uma matéria.';
    end if;

    for v_materia_id in
      select distinct item
      from unnest(p_materias) as lista(item)
      order by item
    loop
      perform 1
      from public.materias
      where id = v_materia_id and ativo = true
      for share;

      if not found then
        raise exception using
          errcode = '22023',
          message = 'Uma das matérias não existe ou está inativa.';
      end if;
    end loop;
  end if;

  insert into public.perfis (id, nome, perfil, ativo)
  values (p_usuario_id, trim(p_nome), p_tipo, true);

  if p_tipo = 'secretaria' then
    -- A secretaria só tem perfil; não há cadastro em outra tabela.
    return p_usuario_id;
  end if;

  if p_tipo = 'aluno' then
    insert into public.alunos (nome, ra, usuario_id, criado_por)
    values (trim(p_nome), trim(p_identificador), p_usuario_id, p_coordenacao_id)
    returning id into v_cadastro_id;

    insert into public.matriculas (aluno_id, turma_id, criado_por)
    values (v_cadastro_id, p_turma_id, p_coordenacao_id);
  else
    insert into public.professores (nome, codigo, usuario_id, ativo, criado_por)
    values (trim(p_nome), trim(p_identificador), p_usuario_id, true, p_coordenacao_id)
    returning id into v_cadastro_id;

    insert into public.professor_materias (professor_id, materia_id, criado_por)
    select v_cadastro_id, item, p_coordenacao_id
    from (
      select distinct item
      from unnest(p_materias) as lista(item)
    ) as selecionadas;
  end if;

  return v_cadastro_id;
end;
$function$;

-- 5.2 Transferir aluno (a nova matrícula registra quem transferiu).
create or replace function public.transferir_aluno(p_matricula_id uuid, p_turma_destino_id uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_matricula public.matriculas%rowtype;
  v_nova_matricula_id uuid;
begin
  if not public.eh_equipe_ativa() then
    raise exception 'Somente a coordenação ou secretaria ativa pode transferir alunos.'
      using errcode = '42501';
  end if;

  select *
  into v_matricula
  from public.matriculas
  where id = p_matricula_id
  for update;

  if not found then
    raise exception 'Matricula nao encontrada.'
      using errcode = '22023';
  end if;

  if v_matricula.data_fim is not null then
    raise exception 'Essa matricula ja foi encerrada.'
      using errcode = '22023';
  end if;

  if v_matricula.data_inicio > current_date then
    raise exception 'A matricula possui uma data de inicio futura.'
      using errcode = '22023';
  end if;

  if v_matricula.turma_id = p_turma_destino_id then
    raise exception 'Selecione uma turma diferente da atual.'
      using errcode = '22023';
  end if;

  perform 1
  from public.turmas
  where id = p_turma_destino_id
    and ativo = true
  for share;

  if not found then
    raise exception 'Selecione uma turma de destino ativa.'
      using errcode = '22023';
  end if;

  update public.matriculas
  set data_fim = current_date
  where id = p_matricula_id;

  insert into public.matriculas (aluno_id, turma_id, data_inicio, criado_por)
  values (v_matricula.aluno_id, p_turma_destino_id, current_date, auth.uid())
  returning id into v_nova_matricula_id;

  return v_nova_matricula_id;
end;
$function$;

-- 5.3 Vincular matéria ao professor.
create or replace function public.vincular_materia_professor(p_professor_id uuid, p_materia_id uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_vinculo_id uuid;
begin
  if not public.eh_equipe_ativa() then
    raise exception 'Operação permitida somente à coordenação ou secretaria ativa.'
      using errcode = '42501';
  end if;

  perform 1
  from public.professores
  where id = p_professor_id
    and ativo = true
  for share;

  if not found then
    raise exception 'Professor não encontrado ou inativo.'
      using errcode = '22023';
  end if;

  perform 1
  from public.materias
  where id = p_materia_id
    and ativo = true
  for share;

  if not found then
    raise exception 'Matéria não encontrada ou inativa.'
      using errcode = '22023';
  end if;

  insert into public.professor_materias (professor_id, materia_id, criado_por)
  values (p_professor_id, p_materia_id, auth.uid())
  on conflict (professor_id, materia_id) do nothing
  returning id into v_vinculo_id;

  if v_vinculo_id is null then
    select id into v_vinculo_id
    from public.professor_materias
    where professor_id = p_professor_id
      and materia_id = p_materia_id;
  end if;

  return v_vinculo_id;
end;
$function$;

-- 5.4 Vincular turma ao professor (ao reativar um vínculo, registra quem reativou).
create or replace function public.vincular_turma_professor(p_professor_materia_id uuid, p_turma_id uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_vinculo_id uuid;
begin
  if not public.eh_equipe_ativa() then
    raise exception 'Operação permitida somente à coordenação ou secretaria ativa.'
      using errcode = '42501';
  end if;

  perform 1
  from public.professor_materias pm
  join public.professores p on p.id = pm.professor_id
  join public.materias m on m.id = pm.materia_id
  where pm.id = p_professor_materia_id
    and p.ativo = true
    and m.ativo = true
  for share of pm, p, m;

  if not found then
    raise exception 'Vínculo inválido, professor ou matéria inativa.'
      using errcode = '22023';
  end if;

  perform 1
  from public.turmas
  where id = p_turma_id
    and ativo = true
  for share;

  if not found then
    raise exception 'Turma não encontrada ou inativa.'
      using errcode = '22023';
  end if;

  insert into public.professor_materia_turmas (professor_materia_id, turma_id, ativo, criado_por)
  values (p_professor_materia_id, p_turma_id, true, auth.uid())
  on conflict (professor_materia_id, turma_id)
  do update set
    ativo = true,
    criado_por = case
      when public.professor_materia_turmas.ativo then public.professor_materia_turmas.criado_por
      else excluded.criado_por
    end
  returning id into v_vinculo_id;

  return v_vinculo_id;
end;
$function$;

-- 5.5 Consultar assinaturas no histórico geral (somente leitura).
create or replace function public.consultar_assinaturas_coordenacao(p_mensagem_id uuid)
returns table(aluno_id uuid, nome_aluno text, ra text, nome_responsavel text, assinado_em timestamp with time zone)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if not public.eh_equipe_ativa() then
    raise exception using
      errcode = '42501',
      message = 'Acesso restrito à coordenação ou secretaria ativa.';
  end if;

  return query
  select a.id, a.nome, a.ra,
         s.nome_responsavel, s.assinado_em
  from public.mensagem_destinatarios d
  join public.alunos a on a.id = d.aluno_id
  join public.mensagens m on m.id = d.mensagem_id
  left join public.mensagem_assinaturas s
    on s.mensagem_id = d.mensagem_id
    and s.aluno_id = d.aluno_id
  where d.mensagem_id = p_mensagem_id
    and m.tipo in ('bilhete', 'tarefa')
    and m.status = 'aprovado'
  order by a.nome, a.id;
end;
$function$;

-- Não mudam (continuam só para a coordenação): encerrar_matricula,
-- alterar_estado_professor, analisar_mensagem_coordenacao,
-- editar_mensagem_coordenacao, política de UPDATE em turmas e a
-- Edge Function redefinir-senha.

commit;
