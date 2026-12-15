import { supabase } from "./supabase.js";

// Diário de classe do professor (etapa 1: chamada e conteúdo).
// Um diário por vínculo professor + matéria + turma (?vinculo_turma=...).
// O banco valida tudo de novo: bimestre fechado, data futura, lista de alunos
// e falta justificada (só a coordenação marca).

const FUSO = "America/Sao_Paulo";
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
  bimestres: [],
  bimestre: null,
  aulas: [],
  alunosDia: [],
  nomes: new Map(),
  chamada: new Map(),
  data: null,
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

function podeEditar() {
  return !estado.bimestre.fechado && !bimestreFuturo();
}

function dataPadrao() {
  const { min, max } = limites();
  return max < min ? min : max;
}

function aulaDoDia(data) {
  return estado.aulas.find((a) => a.data === data);
}

function marcarSujo(sujo = true) {
  estado.sujo = sujo;
  el.barra.hidden = !podeEditar();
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
  el.voltar.href = `turma-professor.html?vinculo_turma=${encodeURIComponent(vinculoId)}`;

  try {
    const { data: auth, error: erroAuth } = await supabase.auth.getUser();
    if (erroAuth) throw erroAuth;
    if (!auth.user) return; // verificar-acesso.js leva ao login.

    const { data: professor, error: erroProfessor } = await supabase
      .from("professores")
      .select("id, nome")
      .eq("usuario_id", auth.user.id)
      .eq("ativo", true)
      .maybeSingle();

    if (erroProfessor) throw erroProfessor;

    const { data: vinculo, error: erroVinculo } = await supabase
      .from("professor_materia_turmas")
      .select(`
        id,
        turma:turmas ( id, nome, ensino, periodo, ano_letivo, ativo ),
        professor_materia:professor_materias (
          professor_id,
          materia:materias ( nome, ativo )
        )
      `)
      .eq("id", vinculoId)
      .eq("ativo", true)
      .maybeSingle();

    if (erroVinculo) throw erroVinculo;

    const turma = vinculo?.turma;
    const materia = vinculo?.professor_materia?.materia;

    if (!professor || !vinculo || vinculo.professor_materia?.professor_id !== professor.id ||
        !turma?.ativo || !materia?.ativo) {
      el.titulo.textContent = "Diário indisponível";
      mostrarErro("Este diário não está disponível para você. Volte ao painel ou procure a coordenação.");
      return;
    }

    el.titulo.textContent = `${turma.nome} — ${materia.nome}`;
    el.detalhes.textContent =
      `Professor(a): ${professor.nome} • ${ENSINOS[turma.ensino] ?? turma.ensino} • ` +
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

  if (b.fechado) {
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

  if (nome === "chamada") carregarChamada();
  else { carregarConteudo(); desenharAulas(); }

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
        if (lista[i] === "J") {
          avisar("Falta justificada: só a coordenação pode alterar.");
          return;
        }
        lista[i] = lista[i] === "P" ? "F" : "P";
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
// Salvar

el.salvar.addEventListener("click", async () => {
  if (estado.salvando || !podeEditar()) return;

  estado.salvando = true;
  el.salvar.disabled = true;
  el.salvar.textContent = "Salvando...";

  try {
    if (estado.aba === "chamada") await salvarChamada();
    else await salvarConteudo();

  } catch (erro) {
    console.error("Erro ao salvar:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível salvar. Confira sua conexão e tente de novo."));

    // Lista de alunos mudou no servidor: recarrega para refazer a chamada.
    if (erro?.code === "22023" && /lista de alunos mudou/i.test(erro.message)) {
      estado.sujo = false;
      await carregarAulas();
      await carregarChamada();
    }

  } finally {
    estado.salvando = false;
    el.salvar.textContent = "Salvar";
    marcarSujo(estado.sujo);
  }
});

iniciar();
