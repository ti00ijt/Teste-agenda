import { supabase } from "./supabase.js";

// Boletim escolar (coordenação e secretaria).
// Regras combinadas com a coordenação:
//   * Uma folha A4 por aluno: matérias nas linhas, 4 bimestres nas colunas.
//   * Só aparecem notas e faltas de bimestres FECHADOS (o resto fica "—").
//   * Média final = soma das médias dos 4 bimestres ÷ 4.
//   * Aprovado na matéria: média final ≥ 5,0 e frequência ≥ 75%.
//   * Resultado final "Aprovado" quando o aluno está aprovado em todas as matérias.

const MEDIA_MINIMA = 5;
const FREQUENCIA_MINIMA = 75;

const ENSINOS = { "fundamental-1": "Fundamental I", "fundamental-2": "Fundamental II", medio: "Ensino Médio" };
const PERIODOS = { manha: "Manhã", tarde: "Tarde", noite: "Noite", integral: "Integral" };

const campoTurma = document.querySelector("#turma");
const campoAluno = document.querySelector("#aluno");
const botaoImprimir = document.querySelector("#imprimir");
const mensagem = document.querySelector("#mensagem");
const folhas = document.querySelector("#folhas");

const formatoNota = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const emitidoEm = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(new Date());

let turmas = [];
let boletins = []; // um por aluno, já calculado
let quartoFechado = false; // assinaturas só no boletim final (4º bimestre fechado)

function criar(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function formatarNota(n) {
  return n === null || n === undefined ? "—" : formatoNota.format(n);
}

// ------------------------------------------------------------------
// Cálculo

function montarBoletins(linhas) {
  const porAluno = new Map();

  for (const l of linhas) {
    if (!porAluno.has(l.aluno_id)) {
      porAluno.set(l.aluno_id, { id: l.aluno_id, nome: l.aluno_nome, ra: l.aluno_ra, materias: new Map() });
    }
    const aluno = porAluno.get(l.aluno_id);
    if (!aluno.materias.has(l.vinculo_id)) {
      aluno.materias.set(l.vinculo_id, { nome: l.materia, professor: l.professor, bimestres: new Map() });
    }
    aluno.materias.get(l.vinculo_id).bimestres.set(l.bimestre_numero, {
      fechado: l.bimestre_fechado,
      media: l.media === null ? null : Number(l.media),
      aulas: l.aulas,
      faltas: l.faltas,
      justificadas: l.justificadas
    });
  }

  return [...porAluno.values()].map((aluno) => {
    let aulasTotal = 0, faltasTotal = 0;

    const materias = [...aluno.materias.values()]
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))
      .map((m) => {
        const colunas = [1, 2, 3, 4].map((n) => {
          const b = m.bimestres.get(n);
          // Bimestre não cadastrado ou ainda aberto: não aparece no boletim.
          if (!b || !b.fechado) return { visivel: false };
          return { visivel: true, ...b };
        });

        const fechados = colunas.filter((c) => c.visivel);
        const aulas = fechados.reduce((s, c) => s + c.aulas, 0);
        const faltas = fechados.reduce((s, c) => s + c.faltas, 0);
        aulasTotal += aulas;
        faltasTotal += faltas;

        const frequencia = aulas ? Math.round((1 - faltas / aulas) * 1000) / 10 : null;

        // Média final só com os 4 bimestres fechados e com média.
        const completo = colunas.every((c) => c.visivel && c.media !== null);
        const mediaFinal = completo
          ? Math.round((colunas.reduce((s, c) => s + c.media, 0) / 4) * 100) / 100
          : null;

        let situacao = "andamento";
        if (mediaFinal !== null) {
          const freqOk = frequencia === null || frequencia >= FREQUENCIA_MINIMA;
          situacao = mediaFinal >= MEDIA_MINIMA && freqOk ? "aprovado" : "reprovado";
        }

        return { ...m, colunas, frequencia, mediaFinal, situacao };
      });

    const situacoes = materias.map((m) => m.situacao);
    const resultado = !materias.length || situacoes.includes("andamento")
      ? "andamento"
      : situacoes.every((s) => s === "aprovado") ? "aprovado" : "reprovado";

    const frequenciaGeral = aulasTotal ? Math.round((1 - faltasTotal / aulasTotal) * 1000) / 10 : null;

    return { ...aluno, materias, resultado, frequenciaGeral };
  });
}

// ------------------------------------------------------------------
// Desenho da folha

const TEXTO_SITUACAO = { aprovado: "Aprovado", reprovado: "Reprovado", andamento: "Em andamento" };

function criarFolha(aluno, turma) {
  const folha = criar("article", "boletim-folha");

  const topo = criar("header", "boletim-topo");
  const logo = criar("img");
  logo.src = "../imagens/img.png";
  logo.alt = "Colégio Global";
  const titulo = criar("div");
  titulo.append(criar("h2", "", `BOLETIM ESCOLAR — ${turma.ano_letivo}`), criar("p", "", `Emitido em ${emitidoEm}`));
  topo.append(logo, titulo);

  const dados = criar("div", "boletim-dados");
  const campo = (rotulo, valor) => { const d = criar("div"); d.append(criar("span", "", rotulo), criar("b", "", valor)); return d; };
  dados.append(
    campo("Aluno(a)", aluno.nome),
    campo("RA", aluno.ra ?? "—"),
    campo("Turma", turma.nome),
    campo("Ensino", ENSINOS[turma.ensino] ?? turma.ensino),
    campo("Período", PERIODOS[turma.periodo] ?? turma.periodo),
    campo("Frequência geral", aluno.frequenciaGeral === null ? "—" : `${formatoNota.format(aluno.frequenciaGeral)}%`)
  );

  const tabela = criar("table", "boletim-tabela");
  const cabeca = criar("thead");
  const linha1 = criar("tr");
  const thMateria = criar("th", "", "Matéria");
  thMateria.rowSpan = 2;
  linha1.append(thMateria);
  for (const n of [1, 2, 3, 4]) {
    const th = criar("th", "", `${n}º bimestre`);
    th.colSpan = 2;
    linha1.append(th);
  }
  for (const t of ["Média final", "Freq.", "Resultado"]) {
    const th = criar("th", "", t);
    th.rowSpan = 2;
    linha1.append(th);
  }
  const linha2 = criar("tr");
  for (let i = 0; i < 4; i++) linha2.append(criar("th", "", "Média"), criar("th", "", "Faltas"));
  cabeca.append(linha1, linha2);

  const corpo = criar("tbody");
  for (const m of aluno.materias) {
    const tr = criar("tr");
    tr.append(criar("td", "", m.nome));

    for (const c of m.colunas) {
      if (!c.visivel) {
        tr.append(criar("td", "", "—"), criar("td", "", "—"));
        continue;
      }
      tr.append(
        criar("td", c.media !== null && c.media < MEDIA_MINIMA ? "baixa" : "", formatarNota(c.media)),
        criar("td", "", String(c.faltas))
      );
    }

    tr.append(
      criar("td", "final" + (m.mediaFinal !== null && m.mediaFinal < MEDIA_MINIMA ? " baixa" : ""), formatarNota(m.mediaFinal)),
      criar("td", m.frequencia !== null && m.frequencia < FREQUENCIA_MINIMA ? "baixa" : "",
        m.frequencia === null ? "—" : `${formatoNota.format(m.frequencia)}%`),
      criar("td", m.situacao, TEXTO_SITUACAO[m.situacao])
    );
    corpo.append(tr);
  }

  if (!aluno.materias.length) {
    const tr = criar("tr");
    const td = criar("td", "", "Nenhuma matéria com diário nesta turma.");
    td.colSpan = 12;
    tr.append(td);
    corpo.append(tr);
  }

  tabela.append(cabeca, corpo);

  const resultado = criar("p", `boletim-resultado ${aluno.resultado}`);
  resultado.append("Resultado final: ", criar("b", "",
    aluno.resultado === "andamento" ? "EM ANDAMENTO" : TEXTO_SITUACAO[aluno.resultado].toUpperCase()));

  const legenda = criar("p", "boletim-legenda",
    `Média final = soma das médias dos 4 bimestres ÷ 4. Aprovado com média final igual ou maior que ` +
    `${formatoNota.format(MEDIA_MINIMA)} e frequência igual ou maior que ${FREQUENCIA_MINIMA}%. ` +
    `Faltas justificadas não reduzem a frequência. "—" = bimestre ainda não fechado pela coordenação.`);

  folha.append(topo, dados, tabela, resultado, legenda);

  // Espaço para assinaturas só no boletim do 4º bimestre (final do ano).
  if (quartoFechado) {
    const assinaturas = criar("div", "boletim-assinaturas");
    assinaturas.append(criar("div", "", "Coordenação"), criar("div", "", "Responsável"));
    folha.append(assinaturas);
  }

  return folha;
}

function desenhar() {
  folhas.replaceChildren();
  const turma = turmas.find((t) => t.id === campoTurma.value);
  if (!turma) return;

  const lista = campoAluno.value ? boletins.filter((b) => b.id === campoAluno.value) : boletins;
  for (const aluno of lista) folhas.append(criarFolha(aluno, turma));

  botaoImprimir.disabled = lista.length === 0;
  botaoImprimir.textContent = lista.length > 1 ? `🖨 Imprimir ${lista.length} boletins` : "🖨 Imprimir";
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
      campoTurma.add(new Option(`${t.nome} • ${PERIODOS[t.periodo] ?? t.periodo} • ${t.ano_letivo}`, t.id));
    }
  } catch (erro) {
    console.error("Erro ao carregar turmas:", erro);
    campoTurma.replaceChildren(new Option("Turmas indisponíveis", ""));
    mensagem.textContent = "Não foi possível carregar as turmas. Atualize a página.";
  }
}

let consultaAtual = 0;

async function carregarBoletins() {
  const consulta = ++consultaAtual;
  boletins = [];
  folhas.replaceChildren();
  campoAluno.replaceChildren(new Option("Todos os alunos da turma", ""));
  campoAluno.disabled = true;
  botaoImprimir.disabled = true;

  if (!campoTurma.value) { mensagem.textContent = ""; return; }
  mensagem.textContent = "Montando os boletins...";

  try {
    const { data, error } = await supabase.rpc("boletim_turma", { p_turma_id: campoTurma.value });
    if (error) throw error;
    if (consulta !== consultaAtual) return;

    boletins = montarBoletins(data);
    quartoFechado = data.some((l) => l.bimestre_numero === 4 && l.bimestre_fechado);

    for (const b of boletins) campoAluno.add(new Option(b.nome, b.id));
    campoAluno.disabled = boletins.length === 0;

    const fechados = new Set(data.filter((l) => l.bimestre_fechado).map((l) => l.bimestre_numero));
    mensagem.textContent = !boletins.length
      ? "Nenhum aluno matriculado nesta turma."
      : `${boletins.length} aluno(s). Bimestres fechados: ` +
        (fechados.size ? [...fechados].sort().map((n) => `${n}º`).join(", ") : "nenhum ainda") +
        ". Bimestres abertos aparecem como \"—\".";

    desenhar();

  } catch (erro) {
    if (consulta !== consultaAtual) return;
    console.error("Erro ao montar boletins:", erro);
    mensagem.textContent = ["42501", "22023"].includes(erro?.code)
      ? erro.message
      : "Não foi possível montar os boletins. Atualize a página.";
  }
}

campoTurma.addEventListener("change", carregarBoletins);
campoAluno.addEventListener("change", desenhar);
botaoImprimir.addEventListener("click", () => window.print());

carregarTurmas();
