import { supabase } from "./supabase.js";

// Estes caminhos partem da localização deste arquivo,
// que está dentro da pasta scripts.
const paginaLogin = new URL("../index.html", import.meta.url);

const paineis = new Map([
  ["coordenacao", "../coordenacao/coordenacao.html"],
  ["secretaria", "../coordenacao/coordenacao.html"],
  ["professor", "../Professor/painel.professor.html"],
  ["aluno", "../aluno/painelAluno.html"]
]);

let verificacaoAtual = 0;

async function verificarAcesso() {
  const verificacao = ++verificacaoAtual;
  document.body.removeAttribute("data-acesso");

  try {
    // 1. Confirma a conta conectada com o Supabase Auth.
    const {
      data: { user },
      error: erroUsuario
    } = await supabase.auth.getUser();
    if (verificacao !== verificacaoAtual) return;

    if (erroUsuario || !user) {
      window.location.replace(paginaLogin.href);
      return;
    }

    // 2. Consulta o perfil dessa conta.
    const { data: perfil, error: erroPerfil } = await supabase
      .from("perfis")
      .select("perfil, ativo")
      .eq("id", user.id)
      .maybeSingle();
    if (verificacao !== verificacaoAtual) return;

    if (erroPerfil) {
      throw new Error("Não foi possível consultar seu perfil.");
    }

    if (!perfil || !perfil.ativo) {
      alert("Sua conta não possui um perfil ativo.");
      window.location.replace(paginaLogin.href);
      return;
    }

    // 3. Compara o perfil da conta com os permitidos na página.
    // data-perfil pode listar mais de um, separados por espaço
    // (ex.: "coordenacao secretaria").
    const perfisPermitidos = (document.body.dataset.perfil ?? "")
      .split(/\s+/)
      .filter(Boolean);

    if (!perfisPermitidos.includes(perfil.perfil)) {
      const caminho = paineis.get(perfil.perfil);

      const destino = caminho
        ? new URL(caminho, import.meta.url)
        : paginaLogin;

      window.location.replace(destino.href);
      return;
    }

    // 4. Mostra o conteúdo apenas após a verificação.
    // data-perfil-atual permite ao CSS esconder itens por perfil.
    document.body.dataset.perfilAtual = perfil.perfil;
    document.body.dataset.acesso = "liberado";

  } catch {
    if (verificacao !== verificacaoAtual) return;
    alert(
      "Não foi possível verificar seu acesso. " +
      "Confira sua conexão e tente novamente."
    );

    window.location.replace(paginaLogin.href);
  }
}

// Esconde o conteúdo antes de a página ficar no histórico.
window.addEventListener("pagehide", () => {
  verificacaoAtual++;
  document.body.removeAttribute("data-acesso");
});

// Verifica novamente se o navegador restaurar a página pelo Voltar.
window.addEventListener("pageshow", (evento) => {
  if (evento.persisted) {
    verificarAcesso();
  }
});

// Se a sessão for encerrada, retorna ao login.
supabase.auth.onAuthStateChange((evento) => {
  if (evento === "SIGNED_OUT") {
    verificacaoAtual++;
    document.body.removeAttribute("data-acesso");
    window.location.replace(paginaLogin.href);
  }
});

verificarAcesso();
