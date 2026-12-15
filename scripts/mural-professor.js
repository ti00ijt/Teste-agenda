import { supabase } from "./supabase.js";

// Mural de avisos no painel do professor.
// - Duas partes: Geral e Particular, cada uma com até 5 avisos.
// - Avisos com estrela primeiro, depois os mais recentes.
// - Avisos fora do prazo não vêm do banco (somem sozinhos).
// - Para marcar como visto, o professor assina com o nome.

const LIMITE_POR_PARTE = 5;

const contadorGeral = document.querySelector("#mural-nao-vistos");
const mensagem = document.querySelector("#mensagem-mural");

const partes = {
  geral: {
    lista: document.querySelector("#mural-lista-geral"),
    badge: document.querySelector("#mural-badge-geral"),
    vazio: "Nenhum aviso geral no momento."
  },
  particular: {
    lista: document.querySelector("#mural-lista-particular"),
    badge: document.querySelector("#mural-badge-particular"),
    vazio: "Nenhum aviso particular para você no momento."
  }
};

const dialogo = document.querySelector("#mural-dialogo");
const dialogoAviso = document.querySelector("#mural-dialogo-aviso");
const formAssinatura = document.querySelector("#mural-form-assinatura");
const campoNome = document.querySelector("#mural-nome-assinatura");
const resultadoAssinatura = document.querySelector("#mural-resultado-assinatura");
const botaoCancelar = document.querySelector("#mural-cancelar-assinatura");
const botaoConfirmar = document.querySelector("#mural-confirmar-assinatura");

const formatoDataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo"
});

function criarElemento(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined) elemento.textContent = texto;
  return elemento;
}

function criarAviso(aviso) {
  const visto = Boolean(aviso.assinado_em);

  const item = criarElemento(
    "li",
    "mural-aviso" +
      (aviso.destaque ? " destaque" : "") +
      (visto ? "" : " nao-visto")
  );

  const titulo = document.createElement("h4");
  if (aviso.destaque) {
    const estrela = criarElemento("span", "mural-estrela", "⭐");
    estrela.setAttribute("aria-label", "Destaque");
    titulo.append(estrela);
  }
  titulo.append(document.createTextNode(aviso.titulo));

  const rodape = criarElemento("div", "mural-rodape-aviso");

  if (visto) {
    rodape.append(criarElemento(
      "span",
      "mural-assinado",
      `✔ Assinado por ${aviso.nome_assinatura} em ${formatoDataHora.format(new Date(aviso.assinado_em))}`
    ));
  } else {
    const botao = criarElemento("button", "mural-botao", "Assinar como visto");
    botao.type = "button";
    botao.setAttribute("aria-label", `Assinar o aviso ${aviso.titulo}`);
    botao.addEventListener("click", () => abrirAssinatura(aviso));
    rodape.append(botao);
  }

  item.append(
    titulo,
    criarElemento("p", "mural-texto", aviso.conteudo),
    criarElemento(
      "p",
      "mural-meta",
      `${aviso.remetente} • ${formatoDataHora.format(new Date(aviso.criado_em))} • ` +
      `no mural até ${formatoDataHora.format(new Date(aviso.expira_em))}`
    ),
    rodape
  );

  return item;
}

function mostrarContador(elemento, quantidade, textoCompleto) {
  elemento.textContent = textoCompleto
    ? (quantidade === 0
        ? "🔔 Nenhum aviso novo"
        : `🔔 ${quantidade} ${quantidade === 1 ? "aviso não visto" : "avisos não vistos"}`)
    : String(quantidade);
  elemento.classList.toggle("tem-pendencia", quantidade > 0);
}

async function carregarMural() {
  mensagem.textContent = "";

  try {
    const { data, error } = await supabase.rpc("listar_avisos_professor");
    if (error) throw error;

    const agora = Date.now();
    let naoVistosTotal = 0;

    for (const [categoria, parte] of Object.entries(partes)) {
      // O banco já ordena: estrela primeiro, depois os mais recentes.
      // O filtro de prazo também protege uma página aberta há muito tempo.
      const avisos = (data ?? [])
        .filter((aviso) => aviso.categoria === categoria)
        .filter((aviso) => new Date(aviso.expira_em).getTime() > agora)
        .slice(0, LIMITE_POR_PARTE);

      const naoVistos = avisos.filter((aviso) => !aviso.assinado_em).length;
      naoVistosTotal += naoVistos;
      mostrarContador(parte.badge, naoVistos, false);

      parte.lista.replaceChildren();

      if (avisos.length === 0) {
        parte.lista.append(criarElemento("li", "mural-vazio", parte.vazio));
        continue;
      }

      for (const aviso of avisos) {
        parte.lista.append(criarAviso(aviso));
      }
    }

    mostrarContador(contadorGeral, naoVistosTotal, true);

  } catch (erro) {
    console.error("Erro ao carregar o mural:", erro);
    contadorGeral.textContent = "🔔 —";
    mensagem.textContent =
      "Não foi possível carregar o mural de avisos. Atualize a página.";
  }
}

// ---------------------------------------------------------------------
// Assinatura

let avisoEmAssinatura = null;
let assinando = false;

function abrirAssinatura(aviso) {
  if (assinando) return;

  avisoEmAssinatura = aviso;
  dialogoAviso.textContent = `Aviso: "${aviso.titulo}"`;
  resultadoAssinatura.textContent =
    "Digite seu nome para confirmar que você viu este aviso.";
  formAssinatura.reset();
  botaoConfirmar.disabled = false;
  dialogo.showModal();
  campoNome.focus();
}

botaoCancelar.addEventListener("click", () => {
  if (!assinando) dialogo.close();
});

dialogo.addEventListener("cancel", (evento) => {
  if (assinando) evento.preventDefault();
});

dialogo.addEventListener("close", () => {
  avisoEmAssinatura = null;
});

formAssinatura.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (assinando || !avisoEmAssinatura) return;

  campoNome.value = campoNome.value.trim().replace(/\s+/g, " ");
  if (!formAssinatura.reportValidity()) return;

  assinando = true;
  botaoConfirmar.disabled = true;
  botaoCancelar.disabled = true;
  resultadoAssinatura.textContent = "Registrando assinatura...";

  try {
    const { data, error } = await supabase.rpc("assinar_aviso_professor", {
      p_aviso_id: avisoEmAssinatura.id,
      p_nome: campoNome.value
    });

    if (error) throw error;
    if (!data) throw new Error("O banco não confirmou a assinatura.");

    assinando = false;
    dialogo.close();
    await carregarMural();

  } catch (erro) {
    console.error("Erro ao assinar aviso:", erro);
    resultadoAssinatura.textContent = ["42501", "22023"].includes(erro.code)
      ? erro.message
      : "Não foi possível confirmar a assinatura. Atualize a página e confira antes de repetir.";

    if (erro.code === "22023") await carregarMural();

  } finally {
    assinando = false;
    botaoConfirmar.disabled = false;
    botaoCancelar.disabled = false;
  }
});

carregarMural();

// Atualiza a cada 5 minutos: novos avisos aparecem e os vencidos somem.
setInterval(() => {
  if (!dialogo.open && document.visibilityState === "visible") carregarMural();
}, 5 * 60 * 1000);
