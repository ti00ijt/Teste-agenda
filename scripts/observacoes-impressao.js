import { supabase } from "./supabase.js";

// Coordenação: escolhe quais observações dos professores vão para a folha
// de cada aluno ("Nome — RA" + observações) e imprime.
// Nada vem marcado: a coordenação marca só o que quer imprimir.

const PERIODOS_TURNO = { manha: "Manhã", tarde: "Tarde", noite: "Noite", integral: "Integral" };

const campoTurma = document.querySelector("#turma");
const campoPeriodo = document.querySelector("#periodo");
const campoAluno = document.querySelector("#aluno");
const botaoMarcar = document.querySelector("#marcar-todas");
const botaoDesmarcar = document.querySelector("#desmarcar-todas");
const umaPorFolha = document.querySelector("#uma-por-folha");
const botaoImprimir = document.querySelector("#imprimir");
const mensagem = document.querySelector("#mensagem");
const selecao = document.querySelector("#selecao");
const previaTitulo = document.querySelector("#previa-titulo");
const folhas = document.querySelector("#folhas");

let turmas = [];
let bimestres = [];
let alunos = [];            // [{ id, nome, ra, observacoes: [...] }]
const marcadas = new Set(); // ids das observações escolhidas

function criar(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function dataBR(iso) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

function autor(o) {
  if (o.autor_perfil === "coordenacao") return "Coordenação";
  return `Prof. ${o.professor}`;
}

function turmaAtual() {
  return turmas.find((t) => t.id === campoTurma.value);
}

// ------------------------------------------------------------------
// Carregamento

async function carregarTurmas() {
  try {
    const { data, error } = await supabase
      .from("turmas")
      .select("id, nome, ensino, periodo, ano_letivo")
      .eq("ativo", true)
      .order("ano_letivo", { ascending: false })
      .order("nome");

    if (error) throw error;
    turmas = data;

    campoTurma.replaceChildren(new Option(data.length ? "Selecione a turma" : "Nenhuma turma ativa", ""));
    for (const t of data) {
      campoTurma.add(new Option(`${t.nome} • ${PERIODOS_TURNO[t.periodo] ?? t.periodo} • ${t.ano_letivo}`, t.id));
    }
  } catch (erro) {
    console.error("Erro ao carregar turmas:", erro);
    campoTurma.replaceChildren(new Option("Turmas indisponíveis", ""));
  }
}

async function carregarPeriodos() {
  const turma = turmaAtual();
  campoPeriodo.replaceChildren(new Option("Todo o ano", ""));
  campoPeriodo.disabled = !turma;
  bimestres = [];
  if (!turma) return;

  const { data, error } = await supabase
    .from("bimestres")
    .select("id, numero, data_inicio, data_fim")
    .eq("ano_letivo", turma.ano_letivo)
    .order("numero");

  if (error) { console.error("Erro ao carregar bimestres:", error); return; }

  bimestres = data;
  for (const b of data) {
    campoPeriodo.add(new Option(`${b.numero}º bimestre (${dataBR(b.data_inicio)} a ${dataBR(b.data_fim)})`, b.id));
  }
}

let consultaAtual = 0;

async function carregarObservacoes() {
  const consulta = ++consultaAtual;
  alunos = [];
  marcadas.clear();
  campoAluno.replaceChildren(new Option("Todos os alunos", ""));
  campoAluno.disabled = true;
  desenhar();

  const turma = turmaAtual();
  if (!turma) { mensagem.textContent = ""; return; }
  mensagem.textContent = "Carregando observações...";

  const bim = bimestres.find((b) => b.id === campoPeriodo.value);
  const inicio = bim?.data_inicio ?? `${turma.ano_letivo}-01-01`;
  const fim = bim?.data_fim ?? `${turma.ano_letivo}-12-31`;

  try {
    const { data, error } = await supabase.rpc("observacoes_turma", {
      p_turma_id: turma.id, p_inicio: inicio, p_fim: fim
    });
    if (error) throw error;
    if (consulta !== consultaAtual) return;

    const porAluno = new Map();
    for (const o of data) {
      if (!porAluno.has(o.aluno_id)) porAluno.set(o.aluno_id, { id: o.aluno_id, nome: o.aluno_nome, ra: o.aluno_ra, observacoes: [] });
      porAluno.get(o.aluno_id).observacoes.push(o);
    }
    alunos = [...porAluno.values()];

    for (const a of alunos) campoAluno.add(new Option(`${a.nome} (${a.observacoes.length})`, a.id));
    campoAluno.disabled = alunos.length === 0;

    mensagem.textContent = alunos.length
      ? `${data.length} observação(ões) de ${alunos.length} aluno(s). Marque o que deve ser impresso.`
      : "Nenhuma observação nesta turma neste período.";

    desenhar();

  } catch (erro) {
    if (consulta !== consultaAtual) return;
    console.error("Erro ao carregar observações:", erro);
    mensagem.textContent = erro?.code === "42501"
      ? erro.message
      : "Não foi possível carregar as observações. Atualize a página.";
  }
}

// ------------------------------------------------------------------
// Seleção

function alunosVisiveis() {
  return campoAluno.value ? alunos.filter((a) => a.id === campoAluno.value) : alunos;
}

function desenharSelecao() {
  selecao.replaceChildren();

  for (const aluno of alunosVisiveis()) {
    const cartao = criar("section", "obsimp-aluno");

    const todos = criar("input");
    todos.type = "checkbox";
    const ids = aluno.observacoes.map((o) => o.id);
    const qtdMarcadas = ids.filter((id) => marcadas.has(id)).length;
    todos.checked = qtdMarcadas === ids.length;
    todos.indeterminate = qtdMarcadas > 0 && qtdMarcadas < ids.length;
    todos.addEventListener("change", () => {
      for (const id of ids) todos.checked ? marcadas.add(id) : marcadas.delete(id);
      desenhar();
    });

    const cabeca = criar("label");
    cabeca.append(todos, `${aluno.nome} — RA: ${aluno.ra ?? "—"} `,
      criar("small", "", `(${qtdMarcadas} de ${ids.length} marcada${ids.length === 1 ? "" : "s"})`));

    const lista = criar("ul", "obsimp-lista");
    for (const o of aluno.observacoes) {
      const item = criar("li");
      const rotulo = criar("label");
      const caixa = criar("input");
      caixa.type = "checkbox";
      caixa.checked = marcadas.has(o.id);
      caixa.addEventListener("change", () => {
        caixa.checked ? marcadas.add(o.id) : marcadas.delete(o.id);
        desenhar();
      });

      const texto = criar("span");
      texto.append(criar("span", "meta", `${dataBR(o.data)} • ${o.materia} • ${autor(o)}`), criar("span", "texto", o.texto));
      rotulo.append(caixa, texto);
      item.append(rotulo);
      lista.append(item);
    }

    cartao.append(cabeca, lista);
    selecao.append(cartao);
  }
}

// ------------------------------------------------------------------
// Folhas (prévia e impressão)

function desenharFolhas() {
  folhas.replaceChildren();
  folhas.classList.toggle("uma-por-folha", umaPorFolha.checked);
  const turma = turmaAtual();
  let totalObs = 0, totalAlunos = 0;

  for (const aluno of alunosVisiveis()) {
    const escolhidas = aluno.observacoes.filter((o) => marcadas.has(o.id));
    if (!escolhidas.length) continue;
    totalObs += escolhidas.length;
    totalAlunos++;

    const folha = criar("article", "obsimp-folha");

    const topo = criar("header", "obsimp-topo");
    const logo = criar("img");
    logo.src = "../imagens/img.png";
    logo.alt = "Colégio Global";
    const titulo = criar("div");
    titulo.append(criar("h2", "", "Observações dos professores"));
    topo.append(logo, titulo);

    const nome = criar("h3", "obsimp-nome", `${aluno.nome} — RA: ${aluno.ra ?? "—"}`);
    const turmaTexto = criar("p", "obsimp-turma",
      `Turma: ${turma.nome} • ${PERIODOS_TURNO[turma.periodo] ?? turma.periodo} • ${turma.ano_letivo}`);

    const itens = criar("ul", "obsimp-itens");
    for (const o of escolhidas) {
      const li = criar("li");
      li.append(criar("span", "quando", `${dataBR(o.data)} — ${o.materia} (${autor(o)}): `), o.texto);
      itens.append(li);
    }

    folha.append(topo, nome, turmaTexto, itens);
    folhas.append(folha);
  }

  previaTitulo.hidden = totalObs === 0;
  botaoImprimir.disabled = totalObs === 0;
  botaoImprimir.textContent = totalObs
    ? `🖨 Imprimir (${totalObs} ${totalObs === 1 ? "observação" : "observações"} de ` +
      `${totalAlunos} aluno${totalAlunos === 1 ? "" : "s"})`
    : "🖨 Imprimir";
}

function desenhar() {
  const temAlgo = alunosVisiveis().length > 0;
  botaoMarcar.disabled = !temAlgo;
  botaoDesmarcar.disabled = !temAlgo;
  desenharSelecao();
  desenharFolhas();
}

// ------------------------------------------------------------------

campoTurma.addEventListener("change", async () => { await carregarPeriodos(); await carregarObservacoes(); });
campoPeriodo.addEventListener("change", carregarObservacoes);
campoAluno.addEventListener("change", desenhar);
umaPorFolha.addEventListener("change", desenharFolhas);

botaoMarcar.addEventListener("click", () => {
  for (const a of alunosVisiveis()) for (const o of a.observacoes) marcadas.add(o.id);
  desenhar();
});

botaoDesmarcar.addEventListener("click", () => {
  for (const a of alunosVisiveis()) for (const o of a.observacoes) marcadas.delete(o.id);
  desenhar();
});

botaoImprimir.addEventListener("click", () => window.print());

carregarTurmas();
