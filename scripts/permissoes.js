import { supabase } from "./supabase.js";

// Perfil da conta conectada ("coordenacao", "secretaria", ...).
// A consulta é feita uma vez por página e reaproveitada.
let consultaPerfil = null;

export function obterPerfilAtual() {
  if (!consultaPerfil) {
    consultaPerfil = (async () => {
      const { data: { user }, error: erroUsuario } = await supabase.auth.getUser();
      if (erroUsuario || !user) return null;

      const { data, error } = await supabase
        .from("perfis")
        .select("perfil")
        .eq("id", user.id)
        .maybeSingle();

      if (error) throw error;
      return data?.perfil ?? null;
    })().catch((erro) => {
      // Permite tentar de novo numa próxima chamada.
      consultaPerfil = null;
      throw erro;
    });
  }

  return consultaPerfil;
}

// Na dúvida (erro de consulta), trata como secretaria:
// esconde as ações restritas. O banco também bloqueia essas ações.
export async function ehSecretaria() {
  try {
    return (await obterPerfilAtual()) !== "coordenacao";
  } catch {
    return true;
  }
}

// Toda ação da secretaria pede confirmação antes de ser executada.
export async function confirmarAcaoSecretaria(descricao) {
  if (!(await ehSecretaria())) return true;
  return window.confirm(`Você tem certeza?\n\n${descricao}`);
}

// Texto "Cadastrado por: Secretaria (nome)" quando o registro foi feito
// pela secretaria. Para registros da coordenação ou antigos, retorna null.
export function textoAutoria(criador, acao = "Cadastrado") {
  if (criador?.perfil !== "secretaria") return null;
  return `${acao} por: Secretaria (${criador.nome})`;
}

export function criarAutoria(criador, acao = "Cadastrado") {
  const texto = textoAutoria(criador, acao);
  if (!texto) return null;

  const elemento = document.createElement("p");
  elemento.className = "autoria-secretaria";
  elemento.textContent = texto;
  return elemento;
}
