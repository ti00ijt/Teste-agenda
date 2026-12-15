import { supabase } from "./supabase.js";
import { obterPerfilAtual } from "./permissoes.js";

// Diário de classe do professor (etapa 1: chamada e conteúdo).
// Um diário por vínculo professor + matéria + turma (?vinculo_turma=...).
// O banco valida tudo de novo: bimestre fechado, data futura, lista de alunos
// e falta justificada (só a coordenação marca).

const FUSO = "America/Sao_Paulo";
const MEDIA_MINIMA = 5;      // média para aprovação (mesma regra do boletim)
const MINIMO_AVALIACOES = 3; // avaliações por bimestre
const ROTULO = { P: "Presente", F: "Falta", J: "Justificada" };
const CURTO = { P: "✓", F: "✗", J: "J" };
const ENSINOS = { "fundamental-1": "Fundamental I", "fundamental-2": "Fundamental II", medio: "Ensino Médio" };
const PERIODOS = { manha: "Manhã", tarde: "Tarde", noite: "Noite", integral: "Integral" };

const $ = (s) => document.querySelector(s);

const el = {
  titulo: $("#titulo-diario"),
  detalhes: $("#detalhes-diario"),
  mensagem: $("#mensagem-diario"),
  conteudo: $("#conteudo-diario"),
  voltar: $("#voltar-turma"),
  bimestres: $("#bimestres"),
  faixa: $("#faixa-bimestre"),
  abas: document.querySelectorAll(".diario-abas button"),
  chData: $("#ch-data"),
  chQtd: $("#ch-qtd"),
  chSituacao: $("#ch-situacao"),
  chMensagem: $("#ch-mensagem"),
  placar: $("#placar"),
  todosPresentes: $("#todos-presentes"),
  listaChamada: $("#lista-chamada"),
  ctData: $("#ct-data"),
  ctQtd: $("#ct-qtd"),
  ctTexto: $("#ct-texto"),
  ctSituacao: $("#ct-situacao"),
  listaAulas: $("#lista-aulas"),
  qtdAulas: $("#qtd-aulas"),
  aulasMensagem: $("#aulas-mensagem"),
  barra: $("#barra-salvar"),
  barraTexto: $("#barra-texto"),
  salvar: $("#botao-salvar"),
  toast: $("#toast")
};

const estado = {
  vinculoId: null,
  perfil: "professor",
  bimestres: [],
  bimestre: null,
  aulas: [],
  alunosDia: [],
  nomes: new Map(),
  chamada: new Map(),
  data: null,
  avaliacoes: [],
  avaliacaoId: null,
  notasAlunos: [],
  notas: new Map(),
  aba: "chamada",
  sujo: false,
  salvando: false
};

// ------------------------------------------------------------------
// Utilidades

function hoje() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());
}

function dataBR(iso, comAno = true) {
  const [a, m, d] = iso.split("-");
  return comAno ? `${d}/${m}/${a}` : `${d}/${m}`;
}

function diaSemana(iso) {
  return ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(`${iso}T12:00:00`).getDay()];
}

function criar(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function avisar(texto) {
  el.toast.textContent = texto;
  el.toast.classList.add("ver");
  clearTimeout(avisar.tempo);
  avisar.tempo = setTimeout(() => el.toast.classList.remove("ver"), 3500);
}

function mensagemDeErro(erro, padrao) {
  return ["42501", "22023"].includes(erro?.code) ? erro.message : padrao;
}

function mostrarErro(texto) {
  el.mensagem.textContent = texto;
  el.mensagem.hidden = false;
  el.conteudo.hidden = true;
  el.barra.hidden = true;
}

function confirmarDescartar() {
  return !estado.sujo || window.confirm("Há alterações não salvas. Deseja descartá-las?");
}

// Datas permitidas no bimestre: do início até o fim, mas nunca depois de hoje.
function limites() {
  const b = estado.bimestre;
  const max = b.data_fim < hoje() ? b.data_fim : hoje();
  return { min: b.data_inicio, max };
}

function bimestreFuturo() {
  return estado.bimestre.data_inicio > hoje();
}

// Secretaria só consulta. Coordenação corrige mesmo com o bimestre fechado.
// Professor lança só com o bimestre aberto. Ninguém lança em bimestre futuro.
function podeEditar() {
  if (estado.perfil === "secretaria" || bimestreFuturo()) return false;
  return estado.perfil === "coordenacao" || !estado.bimestre.fechado;
}

function dataPadrao() {
  const { min, max } = limites();
  return max < min ? min : max;
}

function aulaDoDia(data) {
  return estado.aulas.find((a) => a.data === data);
}

// Notas: avaliações podem ter data futura dentro do bimestre,
// então só o bimestre fechado impede o lançamento.
function podeEditarNotas() {
  if (estado.perfil === "secretaria") return false;
  return estado.perfil === "coordenacao" || !estado.bimestre.fechado;
}

function marcarSujo(sujo = true) {
  estado.sujo = sujo;
  el.barra.hidden =
    estado.aba === "notas" ? !(podeEditarNotas() && estado.avaliacaoId)
    : estado.aba === "chamada" || estado.aba === "conteudo" ? !podeEditar()
    : true; // Observações e Resumo não usam a barra.
  el.barraTexto.textContent = sujo ? "Alterações ainda não salvas" : "Tudo salvo";
  el.salvar.disabled = !sujo || estado.salvando;
}

window.addEventListener("beforeunload", (evento) => {
  if (estado.sujo) evento.preventDefault();
});

// ------------------------------------------------------------------
// Carregamento inicial

async function iniciar() {
  const parametros = new URLSearchParams(window.location.search);
  const vinculoId = parametros.get("vinculo_turma");
  const formatoUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!vinculoId || !formatoUuid.test(vinculoId)) {
    el.titulo.textContent = "Diário indisponível";
    mostrarErro("Volte ao painel, escolha uma matéria e uma turma e abra o diário por lá.");
    return;
  }

  estado.vinculoId = vinculoId;

  try {
    const { data: auth, error: erroAuth } = await supabase.auth.getUser();
    if (erroAuth) throw erroAuth;
    if (!auth.user) return; // verificar-acesso.js leva ao login.

    estado.perfil = await obterPerfilAtual();
    const equipe = estado.perfil === "coordenacao" || estado.perfil === "secretaria";

    $("#categoria-diario").textContent =
      { professor: "ÁREA DO PROFESSOR", coordenacao: "COORDENAÇÃO", secretaria: "SECRETARIA" }[estado.perfil] +
      " • DIÁRIO DE CLASSE";
    $("#ajuda-justificada").hidden = estado.perfil !== "coordenacao";

    let professorConectado = null;
    if (!equipe) {
      const { data, error } = await supabase
        .from("professores")
        .select("id, nome")
        .eq("usuario_id", auth.user.id)
        .eq("ativo", true)
        .maybeSingle();

      if (error) throw error;
      professorConectado = data;
    }

    const { data: vinculo, error: erroVinculo } = await supabase
      .from("professor_materia_turmas")
      .select(`
        id,
        turma:turmas ( id, nome, ensino, periodo, ano_letivo, ativo ),
        professor_materia:professor_materias (
          professor_id,
          professor:professores ( nome ),
          materia:materias ( nome, ativo )
        )
      `)
      .eq("id", vinculoId)
      .eq("ativo", true)
      .maybeSingle();

    if (erroVinculo) throw erroVinculo;

    const turma = vinculo?.turma;
    const materia = vinculo?.professor_materia?.materia;

    el.voltar.href = equipe
      ? `../coordenacao/diarios.html${turma ? `?turma=${encodeURIComponent(turma.id)}` : ""}`
      : `turma-professor.html?vinculo_turma=${encodeURIComponent(vinculoId)}`;

    const donoOk = equipe || (professorConectado &&
      vinculo?.professor_materia?.professor_id === professorConectado.id);

    if (!vinculo || !donoOk || !turma?.ativo || !materia?.ativo) {
      el.titulo.textContent = "Diário indisponível";
      mostrarErro(equipe
        ? "Este diário não está disponível. Volte à lista de diários."
        : "Este diário não está disponível para você. Volte ao painel ou procure a coordenação.");
      return;
    }

    const nomeProfessor = vinculo.professor_materia?.professor?.nome ?? professorConectado?.nome ?? "—";

    el.titulo.textContent = `${turma.nome} — ${materia.nome}`;
    el.detalhes.textContent =
      `Professor(a): ${nomeProfessor} • ${ENSINOS[turma.ensino] ?? turma.ensino} • ` +
      `${PERIODOS[turma.periodo] ?? turma.periodo} • ${turma.ano_letivo}`;

    const { data: bimestres, error: erroBimestres } = await supabase
      .from("bimestres")
      .select("id, numero, data_inicio, data_fim, fechado")
      .eq("ano_letivo", turma.ano_letivo)
      .order("numero");

    if (erroBimestres) throw erroBimestres;

    if (!bimestres.length) {
      mostrarErro(
        `A coordenação ainda não cadastrou as datas dos bimestres de ${turma.ano_letivo}. ` +
        "Assim que cadastrar, o diário fica disponível."
      );
      return;
    }

    estado.bimestres = bimestres;
    const h = hoje();
    estado.bimestre =
      bimestres.find((b) => h >= b.data_inicio && h <= b.data_fim) ??
      [...bimestres].reverse().find((b) => b.data_inicio <= h) ??
      bimestres[0];

    el.conteudo.hidden = false;
    await trocarBimestre(estado.bimestre, true);

  } catch (erro) {
    console.error("Erro ao abrir o diário:", erro);
    mostrarErro("Não foi possível carregar o diário. Confira sua conexão e atualize a página.");
  }
}

// ------------------------------------------------------------------
// Bimestres

function desenharBimestres() {
  el.bimestres.replaceChildren();

  for (const b of estado.bimestres) {
    const botao = criar("button");
    botao.type = "button";
    botao.setAttribute("aria-pressed", String(b.id === estado.bimestre.id));
    botao.append(`${b.numero}º bimestre`);
    botao.append(criar("small", "",
      `${b.fechado ? "🔒 fechado" : "aberto"} • ${dataBR(b.data_inicio, false)}–${dataBR(b.data_fim, false)}`));
    botao.addEventListener("click", () => {
      if (b.id !== estado.bimestre.id && confirmarDescartar()) trocarBimestre(b);
    });
    el.bimestres.append(botao);
  }

  const escolhido = el.bimestres.querySelector('[aria-pressed="true"]');
  requestAnimationFrame(() => {
    el.bimestres.scrollLeft += escolhido.getBoundingClientRect().left -
      el.bimestres.getBoundingClientRect().left - 8;
  });

  const b = estado.bimestre;
  const faixa = criar("p", "diario-faixa");

  if (estado.perfil === "secretaria") {
    faixa.classList.add("fechado");
    faixa.textContent = `👁 Secretaria: somente consulta.${b.fechado ? ` O ${b.numero}º bimestre está fechado.` : ""}`;
  } else if (b.fechado && estado.perfil === "coordenacao") {
    faixa.classList.add("fechado");
    faixa.textContent = `🔒 ${b.numero}º bimestre fechado para o professor. Como coordenação, você ainda pode corrigir.`;
  } else if (b.fechado) {
    faixa.classList.add("fechado");
    faixa.textContent = `🔒 ${b.numero}º bimestre fechado pela coordenação. Você pode consultar, mas não alterar.`;
  } else if (bimestreFuturo()) {
    faixa.classList.add("fechado");
    faixa.textContent = `O ${b.numero}º bimestre começa em ${dataBR(b.data_inicio)}. Ainda não há aulas para lançar.`;
  } else {
    faixa.classList.add("aberto");
    faixa.textContent = `${b.numero}º bimestre aberto: lançamentos de ${dataBR(b.data_inicio)} a ${dataBR(b.data_fim)}.`;
  }

  el.faixa.replaceChildren(faixa);
}

async function trocarBimestre(bimestre, inicial = false) {
  estado.bimestre = bimestre;
  estado.data = dataPadrao();
  estado.avaliacaoId = null;
  estado.sujo = false;
  desenharBimestres();

  const { min, max } = limites();
  for (const campo of [el.chData, el.ctData]) {
    campo.min = min;
    campo.max = max < min ? min : max;
  }

  await carregarAulas();
  mostrarAba(inicial ? "chamada" : estado.aba);
}

async function carregarAulas() {
  el.aulasMensagem.textContent = "Carregando aulas...";

  try {
    const { data, error } = await supabase
      .from("diario_aulas")
      .select("id, data, qtd_aulas, conteudo, chamada_feita, frequencias:diario_frequencias ( aluno_id, situacoes )")
      .eq("vinculo_turma_id", estado.vinculoId)
      .gte("data", estado.bimestre.data_inicio)
      .lte("data", estado.bimestre.data_fim)
      .order("data", { ascending: false });

    if (error) throw error;

    estado.aulas = data;
    el.aulasMensagem.textContent = "";

  } catch (erro) {
    console.error("Erro ao carregar aulas:", erro);
    estado.aulas = [];
    el.aulasMensagem.textContent = "Não foi possível carregar as aulas. Atualize a página.";
  }
}

// ------------------------------------------------------------------
// Abas

function mostrarAba(nome) {
  estado.aba = nome;

  for (const botao of el.abas) {
    botao.setAttribute("aria-selected", String(botao.dataset.aba === nome));
  }

  $("#aba-chamada").hidden = nome !== "chamada";
  $("#aba-conteudo").hidden = nome !== "conteudo";
  $("#aba-notas").hidden = nome !== "notas";
  $("#aba-obs").hidden = nome !== "obs";
  $("#aba-resumo").hidden = nome !== "resumo";

  if (nome === "chamada") carregarChamada();
  else if (nome === "conteudo") { carregarConteudo(); desenharAulas(); }
  else if (nome === "notas") abrirNotas();
  else if (nome === "obs") abrirObservacoes();
  else carregarResumo();

  window.scrollTo({ top: 0 });
}

for (const botao of el.abas) {
  botao.addEventListener("click", () => {
    if (botao.dataset.aba !== estado.aba && confirmarDescartar()) mostrarAba(botao.dataset.aba);
  });
}

function aceitarData(campo, recarregar) {
  campo.addEventListener("change", () => {
    const { min, max } = limites();
    const nova = campo.value;

    if (!nova || nova < min || nova > max) {
      avisar(`Escolha uma data entre ${dataBR(min)} e ${dataBR(max < min ? min : max)}.`);
      campo.value = estado.data;
      return;
    }

    if (!confirmarDescartar()) {
      campo.value = estado.data;
      return;
    }

    estado.data = nova;
    recarregar();
  });
}

// ------------------------------------------------------------------
// Chamada

let consultaChamada = 0;

function garantirOpcaoQtd(select, qtd) {
  if (![...select.options].some((o) => Number(o.value) === qtd)) {
    select.add(new Option(String(qtd), String(qtd)));
  }
  select.value = String(qtd);
}

async function carregarChamada() {
  const consulta = ++consultaChamada;
  const data = estado.data;
  const aula = aulaDoDia(data);
  const editar = podeEditar();

  el.chData.value = data;
  garantirOpcaoQtd(el.chQtd, aula?.qtd_aulas ?? 1);
  el.chQtd.disabled = !editar;
  el.todosPresentes.disabled = !editar;
  el.listaChamada.replaceChildren();
  el.placar.textContent = "";
  el.chMensagem.textContent = "Carregando alunos...";

  el.chSituacao.textContent = !aula
    ? "Nenhum registro neste dia. Ao salvar a chamada, a aula é criada; o conteúdo pode ser lançado depois."
    : aula.chamada_feita
      ? "Chamada já lançada neste dia. Ao salvar, ela é substituída."
      : "O conteúdo deste dia já foi lançado; falta a chamada.";

  try {
    const { data: alunos, error } = await supabase.rpc("listar_alunos_diario", {
      p_vinculo_turma_id: estado.vinculoId,
      p_data: data
    });

    if (error) throw error;
    if (consulta !== consultaChamada) return;

    estado.alunosDia = alunos;
    for (const a of alunos) estado.nomes.set(a.aluno_id, a.nome);

    const qtd = aula?.qtd_aulas ?? 1;
    const anteriores = new Map((aula?.frequencias ?? []).map((f) => [f.aluno_id, f.situacoes]));
    estado.chamada = new Map(alunos.map((a) => [
      a.aluno_id,
      Array.from({ length: qtd }, (_, i) => anteriores.get(a.aluno_id)?.[i] ?? "P")
    ]));

    el.chMensagem.textContent = alunos.length ? "" : "Nenhum aluno matriculado nesta turma nesta data.";
    desenharChamada();
    marcarSujo(false);

  } catch (erro) {
    if (consulta !== consultaChamada) return;
    console.error("Erro ao carregar alunos:", erro);
    estado.alunosDia = [];
    el.chMensagem.textContent = mensagemDeErro(erro, "Não foi possível carregar os alunos. Atualize a página.");
    marcarSujo(false);
  }
}

function desenharChamada() {
  const editar = podeEditar();
  const qtd = Number(el.chQtd.value);
  el.listaChamada.replaceChildren();

  estado.alunosDia.forEach((aluno, posicao) => {
    const item = criar("li", "diario-aluno");
    item.append(criar("span", "num", String(posicao + 1)), criar("span", "nome", aluno.nome));

    const grupo = criar("span", "diario-estados");
    estado.chamada.get(aluno.aluno_id).forEach((situacao, i) => {
      const botao = criar("button", `diario-estado ${situacao}${qtd > 1 ? " mini" : ""}`);
      botao.type = "button";
      botao.disabled = !editar;
      botao.textContent = qtd > 1 ? `${i + 1}ª ${CURTO[situacao]}` : ROTULO[situacao];
      botao.setAttribute("aria-label",
        `${aluno.nome}, ${qtd > 1 ? `${i + 1}ª aula` : "aula"}: ${ROTULO[situacao]}. Toque para trocar.`);

      botao.addEventListener("click", () => {
        const lista = estado.chamada.get(aluno.aluno_id);
        // Coordenação: Presente → Falta → Justificada → Presente.
        if (estado.perfil === "coordenacao") {
          lista[i] = { P: "F", F: "J", J: "P" }[lista[i]];
        } else if (lista[i] === "J") {
          avisar("Falta justificada: só a coordenação pode alterar.");
          return;
        } else {
          lista[i] = lista[i] === "P" ? "F" : "P";
        }
        desenharChamada();
        marcarSujo();
      });

      grupo.append(botao);
    });

    item.append(grupo);
    el.listaChamada.append(item);
  });

  // Placar: presentes em tudo, alunos com alguma falta e total de faltas (em aulas).
  let todas = 0, comFalta = 0, faltas = 0, justificadas = 0;
  for (const lista of estado.chamada.values()) {
    const f = lista.filter((s) => s === "F").length;
    faltas += f;
    justificadas += lista.filter((s) => s === "J").length;
    if (f) comFalta++;
    else if (!lista.includes("J")) todas++;
  }

  el.placar.replaceChildren(
    criar("b", "p", String(todas)), " presentes • ",
    criar("b", "f", String(comFalta)), " com falta" +
      (qtd > 1 ? ` (${faltas} falta${faltas === 1 ? "" : "s"} em aulas)` : "")
  );
  if (justificadas) el.placar.append(" • ", criar("b", "j", String(justificadas)), " justificadas");
}

el.chQtd.addEventListener("change", () => {
  const qtd = Number(el.chQtd.value);
  for (const [id, lista] of estado.chamada) {
    estado.chamada.set(id, Array.from({ length: qtd }, (_, i) => lista[i] ?? "P"));
  }
  desenharChamada();
  marcarSujo();
});

el.todosPresentes.addEventListener("click", () => {
  for (const [id, lista] of estado.chamada) {
    estado.chamada.set(id, lista.map((s) => (s === "J" ? "J" : "P")));
  }
  desenharChamada();
  marcarSujo();
});

aceitarData(el.chData, carregarChamada);

async function salvarChamada() {
  if (!estado.alunosDia.length) {
    avisar("Não há alunos para lançar nesta data.");
    return;
  }

  const qtd = Number(el.chQtd.value);
  const { error } = await supabase.rpc("salvar_chamada", {
    p_vinculo_turma_id: estado.vinculoId,
    p_data: estado.data,
    p_qtd_aulas: qtd,
    p_presencas: estado.alunosDia.map((a) => ({
      aluno_id: a.aluno_id,
      situacoes: estado.chamada.get(a.aluno_id)
    }))
  });

  if (error) throw error;

  avisar(`Chamada de ${dataBR(estado.data)} salva!`);
  estado.sujo = false;
  await carregarAulas();
  await carregarChamada();
}

// ------------------------------------------------------------------
// Conteúdo

function carregarConteudo() {
  const aula = aulaDoDia(estado.data);
  const editar = podeEditar();

  el.ctData.value = estado.data;
  garantirOpcaoQtd(el.ctQtd, aula?.qtd_aulas ?? 1);
  el.ctTexto.value = aula?.conteudo ?? "";
  el.ctQtd.disabled = !editar || Boolean(aula?.chamada_feita);
  el.ctTexto.disabled = !editar;

  el.ctSituacao.textContent = !aula
    ? "Nenhum registro neste dia ainda."
    : aula.chamada_feita
      ? `A chamada deste dia já foi lançada (${aula.qtd_aulas} aula${aula.qtd_aulas > 1 ? "s" : ""}). ` +
        "Para mudar o número de aulas, use a aba Chamada."
      : "A chamada deste dia ainda não foi lançada.";

  marcarSujo(false);
}

el.ctQtd.addEventListener("change", () => marcarSujo());
el.ctTexto.addEventListener("input", () => marcarSujo());
aceitarData(el.ctData, () => { carregarConteudo(); });

async function salvarConteudo() {
  const texto = el.ctTexto.value.trim();
  if (!texto) {
    avisar("Escreva o conteúdo da aula.");
    el.ctTexto.focus();
    return;
  }

  const { error } = await supabase.rpc("salvar_conteudo_aula", {
    p_vinculo_turma_id: estado.vinculoId,
    p_data: estado.data,
    p_qtd_aulas: Number(el.ctQtd.value),
    p_conteudo: texto
  });

  if (error) throw error;

  avisar(`Conteúdo de ${dataBR(estado.data)} salvo!`);
  estado.sujo = false;
  await carregarAulas();
  carregarConteudo();
  desenharAulas();
}

function desenharAulas() {
  el.listaAulas.replaceChildren();
  const totalAulas = estado.aulas.reduce((s, a) => s + a.qtd_aulas, 0);
  el.qtdAulas.textContent = `${estado.aulas.length} dia(s) • ${totalAulas} aula(s)`;

  if (!estado.aulas.length && !el.aulasMensagem.textContent) {
    el.listaAulas.append(criar("li", "", "Nenhuma aula registrada neste bimestre."));
    return;
  }

  for (const aula of estado.aulas) {
    const item = criar("li");

    const data = criar("span", "data", dataBR(aula.data, false));
    data.append(criar("small", "", `${diaSemana(aula.data)} • ${aula.qtd_aulas} aula${aula.qtd_aulas > 1 ? "s" : ""}`));

    const info = criar("span", "info");
    if (aula.conteudo) info.append(aula.conteudo);
    else info.append(criar("span", "diario-selo pend", "Conteúdo pendente"));
    info.append(criar("br"));

    if (!aula.chamada_feita) {
      info.append(criar("span", "diario-selo pend", "Chamada pendente"));
    } else {
      // "Davi (1 de 2)" quando faltou só em parte das aulas do dia.
      const faltas = aula.frequencias
        .map((f) => {
          const n = f.situacoes.filter((s) => s === "F").length;
          if (!n) return null;
          const nome = (estado.nomes.get(f.aluno_id) ?? "Aluno").split(" ")[0];
          return nome + (aula.qtd_aulas > 1 && n < aula.qtd_aulas ? ` (${n} de ${aula.qtd_aulas})` : "");
        })
        .filter(Boolean);
      info.append(criar("span", "faltas", faltas.length ? `Faltas: ${faltas.join(", ")}` : "Sem faltas"));
    }

    const acoes = criar("span", "acoes");
    const botaoConteudo = criar("button", "diario-botao secundario pequeno", "Conteúdo");
    botaoConteudo.type = "button";
    botaoConteudo.addEventListener("click", () => {
      if (!confirmarDescartar()) return;
      estado.data = aula.data;
      carregarConteudo();
      $("#form-conteudo").scrollIntoView({ behavior: "smooth" });
    });

    const botaoChamada = criar("button", "diario-botao secundario pequeno", "Chamada");
    botaoChamada.type = "button";
    botaoChamada.addEventListener("click", () => {
      if (!confirmarDescartar()) return;
      estado.data = aula.data;
      estado.sujo = false;
      mostrarAba("chamada");
    });

    acoes.append(botaoConteudo, botaoChamada);
    item.append(data, info, acoes);
    el.listaAulas.append(item);
  }
}

// ------------------------------------------------------------------
// Notas (etapa 2)

const nt = {
  lista: $("#lista-avaliacoes"),
  mensagem: $("#av-mensagem"),
  nova: $("#av-nova"),
  form: $("#av-form"),
  formTitulo: $("#av-form-titulo"),
  nome: $("#av-nome"),
  data: $("#av-data"),
  salvarAv: $("#av-salvar"),
  cancelar: $("#av-cancelar"),
  cartao: $("#cartao-notas"),
  titulo: $("#notas-titulo"),
  acoes: $("#notas-acoes"),
  editar: $("#av-editar"),
  excluir: $("#av-excluir"),
  notasMensagem: $("#notas-mensagem"),
  listaNotas: $("#lista-notas"),
  medias: $("#tabela-medias"),
  mediasMensagem: $("#medias-mensagem")
};

const formatoNota = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });

let editandoAvaliacao = null; // id da avaliação no formulário (null = nova)

function avaliacaoAtual() {
  return estado.avaliacoes.find((a) => a.id === estado.avaliacaoId) ?? null;
}

// "7,5" -> 7.5 | "" -> null | inválido -> NaN
function lerNota(texto) {
  const t = texto.trim().replace(",", ".");
  if (t === "") return null;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return NaN;
  const n = Number(t);
  return n >= 0 && n <= 10 ? n : NaN;
}

async function abrirNotas() {
  const editar = podeEditarNotas();
  nt.nova.hidden = !editar;
  nt.form.hidden = true;

  // Todo bimestre começa com 3 avaliações ("Avaliação 1, 2 e 3").
  if (editar) {
    const { error } = await supabase.rpc("garantir_avaliacoes_minimas", {
      p_vinculo_turma_id: estado.vinculoId,
      p_bimestre_id: estado.bimestre.id
    });
    if (error) console.error("Erro ao criar as avaliações mínimas:", error);
  }

  await carregarAvaliacoes();

  if (estado.avaliacaoId && avaliacaoAtual()) await abrirAvaliacao(estado.avaliacaoId);
  else { estado.avaliacaoId = null; nt.cartao.hidden = true; marcarSujo(false); }

  carregarMedias();
}

async function carregarAvaliacoes() {
  nt.mensagem.textContent = "Carregando avaliações...";

  try {
    const { data, error } = await supabase
      .from("diario_avaliacoes")
      .select("id, nome, data, notas:diario_notas ( aluno_id )")
      .eq("vinculo_turma_id", estado.vinculoId)
      .eq("bimestre_id", estado.bimestre.id)
      .order("data")
      .order("criado_em");

    if (error) throw error;
    estado.avaliacoes = data;
    nt.mensagem.textContent = data.length ? "" : "Nenhuma avaliação neste bimestre ainda.";

  } catch (erro) {
    console.error("Erro ao carregar avaliações:", erro);
    estado.avaliacoes = [];
    nt.mensagem.textContent = "Não foi possível carregar as avaliações. Atualize a página.";
  }

  desenharAvaliacoes();
}

function desenharAvaliacoes() {
  nt.lista.replaceChildren();

  for (const av of estado.avaliacoes) {
    const botao = criar("button", "diario-avaliacao");
    botao.type = "button";
    botao.setAttribute("aria-pressed", String(av.id === estado.avaliacaoId));

    const texto = criar("span");
    texto.append(criar("b", "", av.nome));
    texto.append(criar("small", "", dataBR(av.data)));

    const lancadas = av.notas?.length ?? 0;
    botao.append(texto, criar("span", "diario-selo" + (lancadas ? " ok" : " pend"),
      `${lancadas} nota${lancadas === 1 ? "" : "s"}`));

    botao.addEventListener("click", () => {
      if (av.id !== estado.avaliacaoId && confirmarDescartar()) abrirAvaliacao(av.id);
    });

    nt.lista.append(botao);
  }
}

let consultaNotas = 0;

async function abrirAvaliacao(id) {
  const consulta = ++consultaNotas;
  estado.avaliacaoId = id;
  estado.sujo = false;
  desenharAvaliacoes();

  const av = avaliacaoAtual();
  if (!av) { nt.cartao.hidden = true; marcarSujo(false); return; }

  const editar = podeEditarNotas();
  nt.cartao.hidden = false;
  nt.titulo.textContent = av.nome;
  nt.acoes.hidden = !editar;
  // Não deixa o bimestre ficar com menos de 3 avaliações.
  const minimo = estado.avaliacoes.length <= MINIMO_AVALIACOES;
  nt.excluir.disabled = minimo;
  nt.excluir.title = minimo ? `O bimestre precisa de pelo menos ${MINIMO_AVALIACOES} avaliações.` : "";
  nt.listaNotas.replaceChildren();
  nt.notasMensagem.textContent = "Carregando alunos...";
  marcarSujo(false);

  try {
    const { data, error } = await supabase.rpc("listar_notas_avaliacao", { p_avaliacao_id: id });
    if (error) throw error;
    if (consulta !== consultaNotas) return;

    estado.notasAlunos = data;
    estado.notas = new Map(data.map((a) => [a.aluno_id, a.nota === null ? null : Number(a.nota)]));
    nt.notasMensagem.textContent = data.length ? "" : "Nenhum aluno matriculado na data desta avaliação.";
    desenharNotas();
    marcarSujo(false);

  } catch (erro) {
    if (consulta !== consultaNotas) return;
    console.error("Erro ao carregar notas:", erro);
    estado.notasAlunos = [];
    nt.notasMensagem.textContent = mensagemDeErro(erro, "Não foi possível carregar as notas. Atualize a página.");
  }
}

function desenharNotas() {
  const editar = podeEditarNotas();
  nt.listaNotas.replaceChildren();

  estado.notasAlunos.forEach((aluno, posicao) => {
    const item = criar("li", "diario-aluno");
    item.append(criar("span", "num", String(posicao + 1)), criar("span", "nome", aluno.nome));

    const campo = criar("input", "diario-nota");
    campo.inputMode = "decimal";
    campo.autocomplete = "off";
    campo.placeholder = "—";
    campo.disabled = !editar;
    const valor = estado.notas.get(aluno.aluno_id);
    campo.value = valor === null ? "" : formatoNota.format(valor);
    campo.setAttribute("aria-label", `Nota de ${aluno.nome}`);

    campo.addEventListener("input", () => {
      const n = lerNota(campo.value);
      campo.classList.toggle("invalida", Number.isNaN(n));
      if (!Number.isNaN(n)) estado.notas.set(aluno.aluno_id, n);
      marcarSujo();
    });

    campo.addEventListener("keydown", (evento) => {
      if (evento.key !== "Enter") return;
      evento.preventDefault();
      const proximo = item.nextElementSibling?.querySelector("input");
      if (proximo) proximo.focus(); else campo.blur();
    });

    item.append(campo);
    nt.listaNotas.append(item);
  });
}

async function salvarNotas() {
  if (nt.listaNotas.querySelector(".invalida")) {
    avisar("Há notas inválidas. Use números de 0 a 10 (ex.: 7,5).");
    nt.listaNotas.querySelector(".invalida").focus();
    return;
  }

  const { error } = await supabase.rpc("salvar_notas", {
    p_avaliacao_id: estado.avaliacaoId,
    p_notas: estado.notasAlunos.map((a) => ({ aluno_id: a.aluno_id, nota: estado.notas.get(a.aluno_id) }))
  });

  if (error) throw error;

  avisar("Notas salvas!");
  estado.sujo = false;
  await carregarAvaliacoes();
  await abrirAvaliacao(estado.avaliacaoId);
  carregarMedias();
}

// Formulário de avaliação (nova ou edição)
function abrirFormulario(av = null) {
  editandoAvaliacao = av?.id ?? null;
  nt.formTitulo.textContent = av ? "Editar avaliação" : "Nova avaliação";
  nt.salvarAv.textContent = av ? "Salvar alterações" : "Criar avaliação";
  nt.nome.value = av?.nome ?? "";
  nt.data.min = estado.bimestre.data_inicio;
  nt.data.max = estado.bimestre.data_fim;
  const h = hoje();
  nt.data.value = av?.data ??
    (h >= estado.bimestre.data_inicio && h <= estado.bimestre.data_fim ? h : estado.bimestre.data_inicio);
  nt.form.hidden = false;
  nt.nova.hidden = true;
  nt.nome.focus();
}

function fecharFormulario() {
  nt.form.hidden = true;
  nt.nova.hidden = !podeEditarNotas();
  editandoAvaliacao = null;
}

nt.nova.addEventListener("click", () => abrirFormulario());
nt.cancelar.addEventListener("click", fecharFormulario);
nt.editar.addEventListener("click", () => { const av = avaliacaoAtual(); if (av) abrirFormulario(av); });

nt.form.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (estado.salvando) return;

  nt.nome.value = nt.nome.value.trim();
  if (!nt.form.reportValidity()) return;

  estado.salvando = true;
  nt.salvarAv.disabled = true;

  try {
    const { data: id, error } = await supabase.rpc("salvar_avaliacao", {
      p_avaliacao_id: editandoAvaliacao,
      p_vinculo_turma_id: estado.vinculoId,
      p_nome: nt.nome.value,
      p_data: nt.data.value,
      p_peso: 1 // toda avaliação vale igual (o banco também força 1)
    });

    if (error) throw error;

    avisar(editandoAvaliacao ? "Avaliação atualizada." : "Avaliação criada. Lance as notas abaixo.");
    fecharFormulario();
    await carregarAvaliacoes();
    await abrirAvaliacao(id);
    carregarMedias();

  } catch (erro) {
    console.error("Erro ao salvar avaliação:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível salvar a avaliação. Tente de novo."));
  } finally {
    estado.salvando = false;
    nt.salvarAv.disabled = false;
  }
});

nt.excluir.addEventListener("click", async () => {
  const av = avaliacaoAtual();
  if (!av || estado.salvando) return;

  const lancadas = av.notas?.length ?? 0;
  if (!window.confirm(
    `Tem certeza que deseja EXCLUIR a avaliação "${av.nome}"?` +
    (lancadas ? `\n\nAs ${lancadas} nota(s) lançada(s) também serão apagadas.` : "")
  )) return;

  estado.salvando = true;

  try {
    const { error } = await supabase.rpc("excluir_avaliacao", { p_avaliacao_id: av.id });
    if (error) throw error;

    avisar(`Avaliação "${av.nome}" excluída.`);
    estado.avaliacaoId = null;
    estado.sujo = false;
    nt.cartao.hidden = true;
    await carregarAvaliacoes();
    marcarSujo(false);
    carregarMedias();

  } catch (erro) {
    console.error("Erro ao excluir avaliação:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível excluir. Tente de novo."));
  } finally {
    estado.salvando = false;
  }
});

let consultaMedias = 0;

async function carregarMedias() {
  const consulta = ++consultaMedias;
  nt.mediasMensagem.textContent = "Calculando médias...";

  try {
    const { data, error } = await supabase.rpc("listar_medias_bimestre", {
      p_vinculo_turma_id: estado.vinculoId,
      p_bimestre_id: estado.bimestre.id
    });

    if (error) throw error;
    if (consulta !== consultaMedias) return;

    nt.medias.replaceChildren();
    nt.mediasMensagem.textContent = data.length ? "" : "Nenhum aluno neste bimestre.";
    if (!data.length) return;

    const cabeca = criar("thead");
    const linhaCabeca = criar("tr");
    for (const t of ["Aluno", "Média", "Avaliações"]) linhaCabeca.append(criar("th", "", t));
    cabeca.append(linhaCabeca);

    const corpo = criar("tbody");
    data.forEach((a, i) => {
      const linha = criar("tr");
      const media = a.media === null ? null : Number(a.media);
      linha.append(
        criar("td", "", `${i + 1}. ${a.nome}`),
        criar("td", media !== null && media < MEDIA_MINIMA ? "baixa" : "", media === null ? "—" : formatoNota.format(media)),
        criar("td", "", `${a.avaliacoes_com_nota} de ${a.total_avaliacoes}`)
      );
      corpo.append(linha);
    });

    nt.medias.append(cabeca, corpo);

  } catch (erro) {
    if (consulta !== consultaMedias) return;
    console.error("Erro ao calcular médias:", erro);
    nt.mediasMensagem.textContent = mensagemDeErro(erro, "Não foi possível calcular as médias.");
  }
}

// ------------------------------------------------------------------
// Observações (etapa 3)

const ob = {
  form: $("#obs-form"),
  data: $("#obs-data"),
  aluno: $("#obs-aluno"),
  texto: $("#obs-texto"),
  salvar: $("#obs-salvar"),
  filtro: $("#obs-filtro"),
  lista: $("#lista-obs"),
  mensagem: $("#obs-mensagem")
};

let observacoes = [];
const ROTULO_AUTOR = { professor: "Professor(a)", coordenacao: "Coordenação", secretaria: "Secretaria" };

async function abrirObservacoes() {
  marcarSujo(false);
  const editar = podeEditar();
  ob.form.hidden = !editar;

  if (editar) {
    const { min, max } = limites();
    ob.data.min = min;
    ob.data.max = max < min ? min : max;
    ob.data.value = estado.data;
    await carregarAlunosObs();
  }

  await carregarObservacoes();
}

async function carregarAlunosObs() {
  ob.aluno.replaceChildren(new Option("Carregando...", ""));

  try {
    const { data, error } = await supabase.rpc("listar_alunos_diario", {
      p_vinculo_turma_id: estado.vinculoId,
      p_data: ob.data.value
    });
    if (error) throw error;

    ob.aluno.replaceChildren(new Option(data.length ? "Selecione o aluno" : "Nenhum aluno nesta data", ""));
    for (const a of data) {
      estado.nomes.set(a.aluno_id, a.nome);
      ob.aluno.add(new Option(a.nome, a.aluno_id));
    }
  } catch (erro) {
    console.error("Erro ao carregar alunos:", erro);
    ob.aluno.replaceChildren(new Option("Alunos indisponíveis", ""));
  }
}

ob.data.addEventListener("change", () => {
  const { min, max } = limites();
  if (!ob.data.value || ob.data.value < min || ob.data.value > max) {
    avisar(`Escolha uma data entre ${dataBR(min)} e ${dataBR(max < min ? min : max)}.`);
    ob.data.value = estado.data;
  }
  carregarAlunosObs();
});

async function carregarObservacoes() {
  ob.mensagem.textContent = "Carregando observações...";

  try {
    const { data, error } = await supabase.rpc("listar_observacoes", {
      p_vinculo_turma_id: estado.vinculoId,
      p_bimestre_id: estado.bimestre.id
    });
    if (error) throw error;
    observacoes = data;
    ob.mensagem.textContent = "";
  } catch (erro) {
    console.error("Erro ao carregar observações:", erro);
    observacoes = [];
    ob.mensagem.textContent = mensagemDeErro(erro, "Não foi possível carregar as observações.");
  }

  // Filtro com os alunos que têm observação, sem perder a escolha atual.
  const escolhido = ob.filtro.value;
  const alunos = new Map(observacoes.map((o) => [o.aluno_id, o.aluno_nome]));
  ob.filtro.replaceChildren(new Option("Todos os alunos", ""));
  [...alunos].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"))
    .forEach(([id, nome]) => ob.filtro.add(new Option(nome, id)));
  ob.filtro.value = alunos.has(escolhido) ? escolhido : "";

  desenharObservacoes();
}

function desenharObservacoes() {
  ob.lista.replaceChildren();
  const lista = observacoes.filter((o) => !ob.filtro.value || o.aluno_id === ob.filtro.value);

  if (!lista.length && !ob.mensagem.textContent) {
    ob.lista.append(criar("li", "", "Nenhuma observação neste bimestre."));
    return;
  }

  for (const o of lista) {
    const item = criar("li");
    const texto = criar("span", "texto");
    texto.append(criar("b", "", o.aluno_nome), ` — ${o.texto}`);
    const autor = o.autor_perfil === "professor"
      ? `Professor(a) ${o.autor_nome ?? ""}`.trim()
      : ROTULO_AUTOR[o.autor_perfil] ?? "—";
    texto.append(criar("span", "quem", `${dataBR(o.data)} • por ${autor}`));
    item.append(texto);

    // Coordenação exclui qualquer uma; professor só as próprias (bimestre aberto).
    const podeExcluir = estado.perfil === "coordenacao" || (o.minha && podeEditar());
    if (podeExcluir) {
      const botao = criar("button", "diario-botao secundario pequeno", "Excluir");
      botao.type = "button";
      botao.addEventListener("click", () => excluirObservacao(o));
      item.append(botao);
    }

    ob.lista.append(item);
  }
}

ob.filtro.addEventListener("change", desenharObservacoes);

ob.form.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (estado.salvando) return;

  ob.texto.value = ob.texto.value.trim();
  if (!ob.form.reportValidity()) return;

  estado.salvando = true;
  ob.salvar.disabled = true;

  try {
    const { error } = await supabase.rpc("salvar_observacao", {
      p_vinculo_turma_id: estado.vinculoId,
      p_aluno_id: ob.aluno.value,
      p_data: ob.data.value,
      p_texto: ob.texto.value
    });
    if (error) throw error;

    avisar("Observação salva!");
    ob.texto.value = "";
    await carregarObservacoes();

  } catch (erro) {
    console.error("Erro ao salvar observação:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível salvar. Tente de novo."));
  } finally {
    estado.salvando = false;
    ob.salvar.disabled = false;
  }
});

async function excluirObservacao(o) {
  if (estado.salvando) return;
  if (!window.confirm(`Tem certeza que deseja EXCLUIR esta observação sobre ${o.aluno_nome}?\n\n"${o.texto}"`)) return;

  estado.salvando = true;
  try {
    const { error } = await supabase.rpc("excluir_observacao", { p_observacao_id: o.id });
    if (error) throw error;
    avisar("Observação excluída.");
    await carregarObservacoes();
  } catch (erro) {
    console.error("Erro ao excluir observação:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível excluir. Tente de novo."));
  } finally {
    estado.salvando = false;
  }
}

// ------------------------------------------------------------------
// Resumo do bimestre (frequência + notas + média)

let consultaResumo = 0;

async function carregarResumo() {
  marcarSujo(false);
  const consulta = ++consultaResumo;
  const tabela = $("#tabela-resumo");
  const mensagem = $("#resumo-mensagem");
  tabela.replaceChildren();
  mensagem.textContent = "Montando o resumo...";

  try {
    const [medias, avaliacoes] = await Promise.all([
      supabase.rpc("listar_medias_bimestre", {
        p_vinculo_turma_id: estado.vinculoId,
        p_bimestre_id: estado.bimestre.id
      }),
      supabase
        .from("diario_avaliacoes")
        .select("id, nome, data, notas:diario_notas ( aluno_id, nota )")
        .eq("vinculo_turma_id", estado.vinculoId)
        .eq("bimestre_id", estado.bimestre.id)
        .order("data")
        .order("criado_em")
    ]);

    if (medias.error) throw medias.error;
    if (avaliacoes.error) throw avaliacoes.error;
    await carregarAulas();
    if (consulta !== consultaResumo) return;

    const aulasComChamada = estado.aulas.filter((a) => a.chamada_feita);
    const totalAulas = aulasComChamada.reduce((s, a) => s + a.qtd_aulas, 0);
    $("#resumo-info").textContent =
      `${aulasComChamada.length} dia(s) com chamada • ${totalAulas} aula(s) • ` +
      `${avaliacoes.data.length} avaliação(ões)`;

    if (!medias.data.length) {
      mensagem.textContent = "Nenhum aluno neste bimestre.";
      return;
    }

    // Notas por avaliação e aluno.
    const notas = new Map(avaliacoes.data.map((av) => [
      av.id, new Map(av.notas.map((n) => [n.aluno_id, Number(n.nota)]))
    ]));

    const cabeca = criar("thead");
    const linhaCabeca = criar("tr");
    linhaCabeca.append(criar("th", "", "Aluno"), criar("th", "", "Faltas"),
      criar("th", "", "Just."), criar("th", "", "Freq."));
    for (const av of avaliacoes.data) linhaCabeca.append(criar("th", "", av.nome));
    linhaCabeca.append(criar("th", "", "Média"));
    cabeca.append(linhaCabeca);

    const corpo = criar("tbody");
    medias.data.forEach((aluno, i) => {
      // Frequência: só as aulas em que o aluno estava na chamada.
      let aulas = 0, faltas = 0, justificadas = 0;
      for (const aula of aulasComChamada) {
        const f = aula.frequencias.find((x) => x.aluno_id === aluno.aluno_id);
        if (!f) continue;
        aulas += f.situacoes.length;
        faltas += f.situacoes.filter((s) => s === "F").length;
        justificadas += f.situacoes.filter((s) => s === "J").length;
      }
      const freq = aulas ? Math.round((1 - faltas / aulas) * 100) : null;
      const media = aluno.media === null ? null : Number(aluno.media);

      const linha = criar("tr");
      linha.append(
        criar("td", "", `${i + 1}. ${aluno.nome}`),
        criar("td", "", aulas ? String(faltas) : "—"),
        criar("td", "", aulas ? String(justificadas) : "—"),
        criar("td", freq !== null && freq < 75 ? "baixa" : "", freq === null ? "—" : `${freq}%`)
      );

      for (const av of avaliacoes.data) {
        const nota = notas.get(av.id).get(aluno.aluno_id);
        linha.append(criar("td", nota !== undefined && nota < MEDIA_MINIMA ? "baixa" : "",
          nota === undefined ? "—" : formatoNota.format(nota)));
      }

      const celulaMedia = criar("td", media !== null && media < MEDIA_MINIMA ? "baixa" : "");
      celulaMedia.append(criar("b", "", media === null ? "—" : formatoNota.format(media)));
      linha.append(celulaMedia);
      corpo.append(linha);
    });

    tabela.append(cabeca, corpo);
    mensagem.textContent = "";

  } catch (erro) {
    if (consulta !== consultaResumo) return;
    console.error("Erro ao montar o resumo:", erro);
    mensagem.textContent = mensagemDeErro(erro, "Não foi possível montar o resumo. Atualize a página.");
  }
}

// ------------------------------------------------------------------
// Salvar

el.salvar.addEventListener("click", async () => {
  if (estado.salvando) return;
  if (estado.aba === "notas" ? !podeEditarNotas() : !podeEditar()) return;

  estado.salvando = true;
  el.salvar.disabled = true;
  el.salvar.textContent = "Salvando...";

  try {
    if (estado.aba === "chamada") await salvarChamada();
    else if (estado.aba === "conteudo") await salvarConteudo();
    else await salvarNotas();

  } catch (erro) {
    console.error("Erro ao salvar:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível salvar. Confira sua conexão e tente de novo."));

    // Lista de alunos mudou no servidor: recarrega para refazer o lançamento.
    if (erro?.code === "22023" && /lista de alunos mudou/i.test(erro.message)) {
      estado.sujo = false;
      if (estado.aba === "notas") {
        await abrirAvaliacao(estado.avaliacaoId);
      } else {
        await carregarAulas();
        await carregarChamada();
      }
    }

  } finally {
    estado.salvando = false;
    el.salvar.textContent = "Salvar";
    marcarSujo(estado.sujo);
  }
});

iniciar();
