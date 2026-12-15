import { supabase } from "./supabase.js";
import { cadastrarComAcesso } from "./cadastro-com-acesso.js";

// Página exclusiva da coordenação. O servidor (cadastrar-usuario)
// e o banco também recusam o cadastro feito por outro perfil.

const formulario = document.querySelector("#form-cadastro-secretaria");
const nome = document.querySelector("#nome-secretaria");
const email = document.querySelector("#email-secretaria");
const senha = document.querySelector("#senha-inicial-secretaria");
const botao = document.querySelector("#cadastrar-secretaria");
const mensagem = document.querySelector("#mensagem-secretaria");

const lista = document.querySelector("#lista-secretarias");
const contador = document.querySelector("#contador-secretarias");
const mensagemLista = document.querySelector("#mensagem-lista-secretarias");

const formatoData = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeZone: "America/Sao_Paulo"
});

window.addEventListener("pagehide", () => { senha.value = ""; });

let salvando = false;

formulario.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  if (salvando) return;

  mensagem.textContent = "";
  nome.value = nome.value.trim().replace(/\s+/g, " ");
  email.value = email.value.trim();

  if (!formulario.reportValidity()) return;

  const dados = { nome: nome.value, email: email.value };

  if (!window.confirm(
    `Cadastrar ${dados.nome} como secretaria?\n\n` +
    `Login: ${dados.email}`
  )) return;

  salvando = true;
  botao.disabled = true;
  const textoOriginal = botao.textContent;
  botao.textContent = "Cadastrando...";

  try {
    const cadastro = await cadastrarComAcesso({
      tipo: "secretaria",
      nome: dados.nome,
      identificador: dados.email,
      email: dados.email,
      senha: senha.value
    });

    mensagem.textContent =
      `${dados.nome} cadastrada como secretaria. Login: ${cadastro.login}.`;

    nome.value = "";
    email.value = "";
    await carregarSecretarias();

  } catch (erro) {
    mensagem.textContent =
      erro.message || "Não foi possível confirmar o cadastro.";

  } finally {
    senha.value = "";
    salvando = false;
    botao.disabled = false;
    botao.textContent = textoOriginal;
  }
});

async function carregarSecretarias() {
  lista.replaceChildren();
  contador.textContent = "—";
  mensagemLista.textContent = "Carregando...";

  try {
    const { data: secretarias, error } = await supabase
      .from("perfis")
      .select("id, nome, ativo, criado_em")
      .eq("perfil", "secretaria")
      .order("nome", { ascending: true });

    if (error) throw error;

    contador.textContent = String(secretarias.length);

    if (secretarias.length === 0) {
      mensagemLista.textContent = "Nenhuma conta de secretaria cadastrada.";
      return;
    }

    for (const secretaria of secretarias) {
      const item = document.createElement("li");
      item.className = "cadaluno-item";

      const dados = document.createElement("div");
      dados.className = "cadaluno-dados";

      const titulo = document.createElement("h3");
      titulo.textContent = secretaria.nome;

      const detalhe = document.createElement("p");
      detalhe.textContent =
        `${secretaria.ativo ? "Ativa" : "Inativa"} • ` +
        `cadastrada em ${formatoData.format(new Date(secretaria.criado_em))}`;

      dados.append(titulo, detalhe);
      item.append(dados);
      lista.append(item);
    }

    mensagemLista.textContent = "";

  } catch (erro) {
    console.error("Erro ao listar secretaria:", {
      codigo: erro.code,
      mensagem: erro.message
    });

    mensagemLista.textContent =
      "Não foi possível carregar a lista. Confira se o SQL do perfil secretaria foi aplicado no Supabase.";
  }
}

carregarSecretarias();
