import { supabase } from "./supabase.js";
import { ehSecretaria } from "./permissoes.js";

// Página de bimestres: a coordenação define as datas dos 4 bimestres de
// cada ano letivo e fecha/reabre cada um. A secretaria só consulta.

const campoAno = document.querySelector("#ano-letivo");
const lista = document.querySelector("#lista-bimestres");
const mensagem = document.querySelector("#mensagem-bimestres");
const toast = document.querySelector("#toast");

const FUSO = "America/Sao_Paulo";
const anoAtual = Number(new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric" }).format(new Date()));

const formatoData = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, dateStyle: "short", timeStyle: "short" });

let somenteLeitura = true;
let ocupado = false;

function avisar(texto) {
  toast.textContent = texto;
  toast.classList.add("ver");
  clearTimeout(avisar.tempo);
  avisar.tempo = setTimeout(() => toast.classList.remove("ver"), 3000);
}

function mensagemDeErro(erro, padrao) {
  return ["42501", "22023"].includes(erro?.code) ? erro.message : padrao;
}

function criar(tag, classe, texto) {
  const el = document.createElement(tag);
  if (classe) el.className = classe;
  if (texto !== undefined) el.textContent = texto;
  return el;
}

function criarCampoData(rotulo, valor, ano) {
  const label = criar("label", "diario-campo", rotulo);
  const input = document.createElement("input");
  input.type = "date";
  input.value = valor ?? "";
  input.min = `${ano}-01-01`;
  input.max = `${ano}-12-31`;
  input.disabled = somenteLeitura;
  label.append(input);
  return { label, input };
}

async function carregar() {
  const ano = Number(campoAno.value);
  lista.replaceChildren();
  mensagem.textContent = "Carregando...";

  try {
    const { data, error } = await supabase
      .from("bimestres")
      .select("id, numero, data_inicio, data_fim, fechado, fechado_em")
      .eq("ano_letivo", ano)
      .order("numero");

    if (error) throw error;
    if (Number(campoAno.value) !== ano) return;

    const porNumero = new Map(data.map((b) => [b.numero, b]));
    const faltam = [1, 2, 3, 4].filter((n) => !porNumero.has(n)).length;

    mensagem.textContent = faltam
      ? `${faltam} bimestre(s) de ${ano} ainda sem datas. ` +
        (somenteLeitura ? "A coordenação precisa cadastrar." : "Preencha e salve cada um.")
      : "";

    for (const numero of [1, 2, 3, 4]) {
      lista.append(criarItem(ano, numero, porNumero.get(numero)));
    }

  } catch (erro) {
    console.error("Erro ao carregar bimestres:", erro);
    mensagem.textContent = "Não foi possível carregar os bimestres. Atualize a página.";
  }
}

function criarItem(ano, numero, bimestre) {
  const item = criar("div", "bim-item");

  const titulo = criar("div");
  titulo.append(criar("h3", "", `${numero}º bimestre`));
  titulo.append(criar(
    "span",
    "diario-selo " + (!bimestre ? "pend" : bimestre.fechado ? "" : "ok"),
    !bimestre ? "Sem datas" : bimestre.fechado ? "🔒 Fechado" : "Aberto"
  ));
  if (bimestre?.fechado && bimestre.fechado_em) {
    titulo.append(criar("small", "diario-ajuda", ` desde ${formatoData.format(new Date(bimestre.fechado_em))}`));
  }

  const inicio = criarCampoData("Início", bimestre?.data_inicio, ano);
  const fim = criarCampoData("Fim", bimestre?.data_fim, ano);

  const acoes = criar("div", "bim-acoes");

  if (!somenteLeitura) {
    const salvar = criar("button", "diario-botao pequeno", "Salvar datas");
    salvar.type = "button";
    salvar.addEventListener("click", () => salvarDatas(ano, numero, inicio.input, fim.input, salvar));
    acoes.append(salvar);

    if (bimestre) {
      const alternar = criar(
        "button",
        "diario-botao pequeno" + (bimestre.fechado ? " secundario" : ""),
        bimestre.fechado ? "Reabrir" : "Fechar"
      );
      alternar.type = "button";
      alternar.addEventListener("click", () => alternarFechado(ano, bimestre, alternar));
      acoes.append(alternar);
    }
  }

  item.append(titulo, inicio.label, fim.label, acoes);
  return item;
}

async function salvarDatas(ano, numero, campoInicio, campoFim, botao) {
  if (ocupado) return;

  if (!campoInicio.value || !campoFim.value) {
    avisar("Preencha a data de início e a de fim.");
    return;
  }

  if (campoFim.value < campoInicio.value) {
    avisar("A data final precisa ser igual ou depois da inicial.");
    return;
  }

  ocupado = true;
  botao.disabled = true;

  try {
    const { error } = await supabase.rpc("salvar_bimestre", {
      p_ano_letivo: ano,
      p_numero: numero,
      p_data_inicio: campoInicio.value,
      p_data_fim: campoFim.value
    });

    if (error) throw error;

    avisar(`${numero}º bimestre de ${ano} salvo.`);
    await carregar();

  } catch (erro) {
    console.error("Erro ao salvar bimestre:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível salvar. Tente de novo."));
    botao.disabled = false;
  } finally {
    ocupado = false;
  }
}

async function alternarFechado(ano, bimestre, botao) {
  if (ocupado) return;

  const fechar = !bimestre.fechado;
  const confirmou = window.confirm(fechar
    ? `Tem certeza que deseja FECHAR o ${bimestre.numero}º bimestre de ${ano}?\n\n` +
      "Os professores não poderão mais alterar chamadas e conteúdos desse período. " +
      "A coordenação ainda poderá corrigir."
    : `Tem certeza que deseja REABRIR o ${bimestre.numero}º bimestre de ${ano}?\n\n` +
      "Os professores voltarão a poder alterar chamadas e conteúdos desse período.");

  if (!confirmou) return;

  ocupado = true;
  botao.disabled = true;

  try {
    const { error } = await supabase.rpc("definir_bimestre_fechado", {
      p_bimestre_id: bimestre.id,
      p_fechado: fechar
    });

    if (error) throw error;

    avisar(`${bimestre.numero}º bimestre ${fechar ? "fechado" : "reaberto"}.`);
    await carregar();

  } catch (erro) {
    console.error("Erro ao fechar/reabrir bimestre:", erro);
    avisar(mensagemDeErro(erro, "Não foi possível concluir. Tente de novo."));
    botao.disabled = false;
  } finally {
    ocupado = false;
  }
}

async function iniciar() {
  for (const ano of [anoAtual - 1, anoAtual, anoAtual + 1]) {
    campoAno.add(new Option(String(ano), String(ano), false, ano === anoAtual));
  }

  somenteLeitura = await ehSecretaria();
  campoAno.addEventListener("change", carregar);
  await carregar();
}

iniciar();
