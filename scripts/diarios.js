import { supabase } from "./supabase.js";

// Coordenação/secretaria: escolhe a turma e abre o diário de cada matéria.

const campoTurma = document.querySelector("#turma");
const lista = document.querySelector("#lista-diarios");
const mensagem = document.querySelector("#mensagem-diarios");

const ENSINOS = { "fundamental-1": "Fundamental I", "fundamental-2": "Fundamental II", medio: "Ensino Médio" };
const PERIODOS = { manha: "Manhã", tarde: "Tarde", noite: "Noite", integral: "Integral" };

function criar(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

async function carregarTurmas() {
  try {
    const { data, error } = await supabase
      .from("turmas")
      .select("id, nome, ensino, periodo, ano_letivo")
      .eq("ativo", true)
      .order("ano_letivo", { ascending: false })
      .order("nome");

    if (error) throw error;

    campoTurma.replaceChildren(new Option(data.length ? "Selecione a turma" : "Nenhuma turma ativa", ""));
    for (const t of data) {
      campoTurma.add(new Option(
        `${t.nome} • ${ENSINOS[t.ensino] ?? t.ensino} • ${PERIODOS[t.periodo] ?? t.periodo} • ${t.ano_letivo}`,
        t.id
      ));
    }

    // Volta para a turma de onde veio (link "Voltar" do diário).
    const turmaUrl = new URLSearchParams(location.search).get("turma");
    if (turmaUrl && data.some((t) => t.id === turmaUrl)) {
      campoTurma.value = turmaUrl;
      await carregarDiarios();
    }

  } catch (erro) {
    console.error("Erro ao carregar turmas:", erro);
    campoTurma.replaceChildren(new Option("Turmas indisponíveis", ""));
    mensagem.textContent = "Não foi possível carregar as turmas. Atualize a página.";
  }
}

let consultaAtual = 0;

async function carregarDiarios() {
  const consulta = ++consultaAtual;
  const turmaId = campoTurma.value;
  lista.replaceChildren();

  const url = new URL(location.href);
  if (turmaId) url.searchParams.set("turma", turmaId); else url.searchParams.delete("turma");
  history.replaceState(null, "", url);

  if (!turmaId) { mensagem.textContent = ""; return; }
  mensagem.textContent = "Carregando diários...";

  try {
    const { data, error } = await supabase
      .from("professor_materia_turmas")
      .select(`
        id,
        professor_materia:professor_materias (
          professor:professores ( nome, ativo ),
          materia:materias ( nome, ativo )
        )
      `)
      .eq("turma_id", turmaId)
      .eq("ativo", true);

    if (error) throw error;
    if (consulta !== consultaAtual) return;

    const diarios = data
      .filter((d) => d.professor_materia?.materia?.ativo)
      .sort((a, b) => a.professor_materia.materia.nome.localeCompare(b.professor_materia.materia.nome, "pt-BR"));

    mensagem.textContent = diarios.length
      ? `${diarios.length} diário(s) nesta turma.`
      : "Nenhum professor vinculado a esta turma ainda.";

    for (const d of diarios) {
      const item = criar("li", "diarios-item");
      const texto = criar("div");
      texto.append(criar("h3", "", d.professor_materia.materia.nome));
      const professor = d.professor_materia.professor;
      texto.append(criar("p", "",
        `Professor(a): ${professor?.nome ?? "—"}${professor && !professor.ativo ? " (inativo)" : ""}`));

      const link = criar("a", "diario-botao pequeno", "Abrir diário →");
      link.href = `../Professor/diario.html?vinculo_turma=${encodeURIComponent(d.id)}`;

      item.append(texto, link);
      lista.append(item);
    }

  } catch (erro) {
    if (consulta !== consultaAtual) return;
    console.error("Erro ao carregar diários:", erro);
    mensagem.textContent = "Não foi possível carregar os diários. Atualize a página.";
  }
}

campoTurma.addEventListener("change", carregarDiarios);
carregarTurmas();
