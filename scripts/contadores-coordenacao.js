import { supabase } from "./supabase.js";

const tipos = ["tarefa", "aviso", "bilhete"];

// Atualiza o número de uma categoria no cabeçalho (se existir na página).
function mostrarNoCabecalho(tipo, texto, temPendencia) {
  const numero = document.querySelector(`#notif-${tipo}`);
  if (!numero) return;
  numero.textContent = texto;
  numero.classList.toggle("tem-pendencia", temPendencia);
}

// Retorna a quantidade da categoria, ou null se a consulta falhar.
async function carregarContador(tipo) {
  const elemento = document.querySelector(`#pendentes-${tipo}`);

  if (!elemento) {
    console.error(`Não foi encontrado o elemento pendentes-${tipo}.`);
    return null;
  }

  elemento.textContent = "Carregando...";

  try {
    const { count, error } = await supabase
      .from("mensagens")
      .select("*", { count: "exact", head: true })
      .eq("status", "aguardando")
      .eq("tipo", tipo);

    if (error) throw error;

    if (count === null) {
      throw new Error("O banco não retornou a quantidade.");
    }

    elemento.textContent =
      count === 0
        ? "Nenhuma aguardando aprovação"
        : `${count} aguardando aprovação`;

    mostrarNoCabecalho(tipo, String(count), count > 0);
    return count;

  } catch (erro) {
    console.error(`Erro ao contar mensagens do tipo ${tipo}:`, erro);

    elemento.textContent = "Não foi possível carregar";
    mostrarNoCabecalho(tipo, "?", false);
    return null;
  }
}

async function carregarContadores() {
  const quantidades = await Promise.all(tipos.map(carregarContador));

  const total = document.querySelector("#notif-total");
  const rotulo = document.querySelector("#notif-total-rotulo");
  if (!total || !rotulo) return;

  // Se alguma categoria falhou, o total não seria confiável.
  if (quantidades.some((quantidade) => quantidade === null)) {
    total.textContent = "?";
    rotulo.textContent = "notificações (erro ao carregar)";
    return;
  }

  const soma = quantidades.reduce((a, b) => a + b, 0);
  total.textContent = String(soma);
  rotulo.textContent = soma === 1 ? "notificação" : "notificações";
  total.closest(".coord-notif-total")
    .classList.toggle("tem-pendencia", soma > 0);
}

carregarContadores();