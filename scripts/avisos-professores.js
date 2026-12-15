import { supabase } from "./supabase.js";

// Página da coordenação/secretaria: envia avisos ao mural dos professores
// e mostra quem já assinou cada aviso.

const formulario = document.querySelector("#form-aviso");
const grupoProfessor = document.querySelector("#grupo-professor");
const campoProfessor = document.querySelector("#professor-aviso");
const campoTitulo = document.querySelector("#titulo-aviso");
const campoConteudo = document.querySelector("#conteudo-aviso");
const campoDuracao = document.querySelector("#duracao-aviso");
const grupoData = document.querySelector("#grupo-data");
const campoData = document.querySelector("#data-aviso");
const resumoPrazo = document.querySelector("#resumo-prazo");
const campoDestaque = document.querySelector("#destaque-aviso");
const botaoEnviar = document.querySelector("#enviar-aviso");
const mensagem = document.querySelector("#mensagem-aviso");

const lista = document.querySelector("#lista-avisos");
const contador = document.querySelector("#contador-avisos");
const mensagemLista = document.querySelector("#mensagem-lista-avisos");
const filtro = document.querySelector("#filtro-avisos");

const FUSO = "America/Sao_Paulo";

const formatoDataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: FUSO
});

// Professores ativos: usados no aviso particular e para saber quem falta assinar.
let professoresAtivos = [];

function categoriaEscolhida() {
  return formulario.querySelector('input[name="categoria"]:checked')?.value ?? "geral";
}

// "AAAA-MM-DD" de hoje no fuso do colégio.
function hojeNoFuso(diasAMais = 0) {
  const data = new Date(Date.now() + diasAMais * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(data);
}

// Calcula até quando o aviso fica no mural.
function calcularExpiracao() {
  if (campoDuracao.value === "data") {
    if (!campoData.value) return null;
    // Fica até o fim do dia escolhido (horário de Brasília, UTC-3).
    return new Date(`${campoData.value}T23:59:59-03:00`);
  }

  const dias = Number(campoDuracao.value);
  return new Date(Date.now() + dias * 86400000);
}

function atualizarFormulario() {
  const particular = categoriaEscolhida() === "particular";
  grupoProfessor.hidden = !particular;
  campoProfessor.required = particular;

  const outraData = campoDuracao.value === "data";
  grupoData.hidden = !outraData;
  campoData.required = outraData;
  campoData.min = hojeNoFuso();
  campoData.max = hojeNoFuso(365);

  const expira = calcularExpiracao();
  resumoPrazo.textContent = expira
    ? `Fica no mural até ${formatoDataHora.format(expira)}.`
    : "Escolha a data final.";
}

formulario.addEventListener("change", atualizarFormulario);

async function carregarProfessores() {
  campoProfessor.disabled = true;

  try {
    const { data, error } = await supabase
      .from("professores")
      .select("id, nome, codigo")
      .eq("ativo", true)
      .order("nome", { ascending: true });

    if (error) throw error;

    professoresAtivos = data;
    campoProfessor.replaceChildren(new Option("Selecione o professor", ""));

    for (const professor of data) {
      campoProfessor.add(
        new Option(`${professor.nome} (código ${professor.codigo})`, professor.id)
      );
    }

    campoProfessor.disabled = data.length === 0;

  } catch (erro) {
    console.error("Erro ao carregar professores:", erro);
    campoProfessor.replaceChildren(new Option("Professores indisponíveis", ""));
  }
}

let enviando = false;

formulario.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (enviando) return;

  mensagem.textContent = "";
  campoTitulo.value = campoTitulo.value.trim();
  campoConteudo.value = campoConteudo.value.trim();

  if (!formulario.reportValidity()) return;

  const categoria = categoriaEscolhida();
  const expira = calcularExpiracao();

  if (!expira || expira <= new Date()) {
    mensagem.textContent = "Escolha um prazo no futuro.";
    return;
  }

  const destino = categoria === "geral"
    ? "para GERAL (todos os professores)"
    : `para o professor ${campoProfessor.selectedOptions[0]?.textContent ?? ""}`;

  const confirmou = window.confirm(
    `Tem certeza que deseja enviar a mensagem "${campoTitulo.value}" ${destino}?\n\n` +
    `Fica no mural até ${formatoDataHora.format(expira)}` +
    (campoDestaque.checked ? " ⭐ com destaque." : ".")
  );

  if (!confirmou) return;

  enviando = true;
  botaoEnviar.disabled = true;
  const textoOriginal = botaoEnviar.textContent;
  botaoEnviar.textContent = "Enviando...";

  try {
    const { data, error } = await supabase.rpc("enviar_aviso_professores", {
      p_categoria: categoria,
      p_professor_id: categoria === "particular" ? campoProfessor.value : null,
      p_titulo: campoTitulo.value,
      p_conteudo: campoConteudo.value,
      p_destaque: campoDestaque.checked,
      p_expira_em: expira.toISOString()
    });

    if (error) throw error;
    if (!data) throw new Error("O banco não confirmou o envio.");

    mensagem.textContent = "Aviso enviado para o mural!";
    campoTitulo.value = "";
    campoConteudo.value = "";
    campoDestaque.checked = false;

    filtro.value = "ativos";
    await carregarAvisos();

  } catch (erro) {
    console.error("Erro ao enviar aviso:", erro);
    mensagem.textContent = ["42501", "22023"].includes(erro.code)
      ? erro.message
      : "Não foi possível confirmar o envio. Atualize a lista antes de tentar de novo.";

  } finally {
    enviando = false;
    botaoEnviar.disabled = false;
    botaoEnviar.textContent = textoOriginal;
  }
});

function criarElemento(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined) elemento.textContent = texto;
  return elemento;
}

function nomeRemetente(criador) {
  return criador?.perfil === "secretaria"
    ? `Secretaria (${criador.nome})`
    : "Coordenação";
}

function criarAssinaturas(aviso) {
  const assinaturas = aviso.assinaturas ?? [];
  const assinaramIds = new Set(assinaturas.map((a) => a.professor_id));

  // Quem deveria assinar: todos os ativos (geral) ou o professor escolhido.
  const esperados = aviso.categoria === "geral"
    ? professoresAtivos
    : [aviso.professor].filter(Boolean);

  const pendentes = esperados.filter((p) => !assinaramIds.has(p.id));

  const painel = criarElemento("details", "avisos-assinaturas");
  painel.append(criarElemento(
    "summary",
    "",
    `Assinaturas: ${assinaturas.length} assinaram • ${pendentes.length} pendente(s)`
  ));

  const listaNomes = document.createElement("ul");

  for (const assinatura of [...assinaturas].sort((a, b) =>
    a.assinado_em.localeCompare(b.assinado_em))) {
    listaNomes.append(criarElemento(
      "li",
      "assinou",
      `✔ ${assinatura.professor?.nome ?? "Professor"} — assinado como ` +
      `"${assinatura.nome_assinatura}" em ${formatoDataHora.format(new Date(assinatura.assinado_em))}`
    ));
  }

  for (const professor of pendentes) {
    listaNomes.append(criarElemento("li", "pendente", `⏳ ${professor.nome} — ainda não assinou`));
  }

  if (!listaNomes.children.length) {
    listaNomes.append(criarElemento("li", "", "Nenhum professor para assinar."));
  }

  painel.append(listaNomes);
  return painel;
}

let consultaAtual = 0;

async function carregarAvisos() {
  const consulta = ++consultaAtual;
  const ativos = filtro.value === "ativos";

  lista.replaceChildren();
  contador.textContent = "—";
  mensagemLista.textContent = "Carregando...";

  try {
    let pedido = supabase
      .from("avisos_professores")
      .select(`
        id, categoria, titulo, conteudo, destaque, expira_em, criado_em,
        criador:perfis!avisos_professores_criado_por_fkey ( nome, perfil ),
        professor:professores ( id, nome ),
        assinaturas:aviso_professor_assinaturas (
          professor_id, nome_assinatura, assinado_em,
          professor:professores ( nome )
        )
      `);

    const agora = new Date().toISOString();

    pedido = ativos
      ? pedido.gt("expira_em", agora)
      : pedido
          .lte("expira_em", agora)
          .gt("expira_em", new Date(Date.now() - 60 * 86400000).toISOString());

    const { data: avisos, error } = await pedido
      .order("destaque", { ascending: false })
      .order("criado_em", { ascending: false })
      .limit(50);

    if (consulta !== consultaAtual) return;
    if (error) throw error;

    contador.textContent = String(avisos.length);

    if (avisos.length === 0) {
      mensagemLista.textContent = ativos
        ? "Nenhum aviso no mural agora."
        : "Nenhum aviso encerrado nos últimos 60 dias.";
      return;
    }

    for (const aviso of avisos) {
      const item = criarElemento("li", "mural-aviso" + (aviso.destaque ? " destaque" : ""));

      const titulo = document.createElement("h4");
      if (aviso.destaque) titulo.append(criarElemento("span", "mural-estrela", "⭐"));
      titulo.append(document.createTextNode(aviso.titulo));

      const destino = aviso.categoria === "geral"
        ? "Geral"
        : `Particular — ${aviso.professor?.nome ?? "professor"}`;

      item.append(
        titulo,
        criarElemento("p", "mural-texto", aviso.conteudo),
        criarElemento(
          "p",
          "mural-meta",
          `${destino} • enviado por ${nomeRemetente(aviso.criador)} em ` +
          `${formatoDataHora.format(new Date(aviso.criado_em))} • ` +
          `${ativos ? "no mural até" : "saiu do mural em"} ` +
          `${formatoDataHora.format(new Date(aviso.expira_em))}`
        ),
        criarAssinaturas(aviso)
      );

      lista.append(item);
    }

    mensagemLista.textContent = "";

  } catch (erro) {
    if (consulta !== consultaAtual) return;
    console.error("Erro ao listar avisos:", erro);
    mensagemLista.textContent =
      "Não foi possível carregar os avisos. Confira se o SQL do mural foi aplicado no Supabase.";
  }
}

filtro.addEventListener("change", carregarAvisos);

atualizarFormulario();

// Os professores ativos são necessários para calcular quem falta assinar.
carregarProfessores().then(carregarAvisos);
