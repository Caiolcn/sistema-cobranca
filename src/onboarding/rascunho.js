/* --------------------------------------------------------------------------
   Rascunho do onboarding: o que a pessoa digitou e ainda não mandou.

   Voltar uma tela, "Pular por agora" ou fechar o app não pode apagar o que
   já foi preenchido. Cada tela lê e escreve aqui a cada tecla.

   - Conta de verdade: localStorage, uma chave por conta (some ao terminar).
   - Modo ensaio (localhost): só na memória da página. Pular e voltar mantém;
     refresh zera, que é o combinado para testar do começo.
-------------------------------------------------------------------------- */

const PREFIXO = 'mensalli_onbj_rascunho_'
let memoriaEnsaio = null // { tela, passo, aluno, chave, campos }

function chaveDa(userId) {
  return PREFIXO + userId
}

export function lerRascunho(userId, ensaio) {
  if (ensaio) return memoriaEnsaio ? { ...memoriaEnsaio } : null
  if (!userId) return null
  try {
    const bruto = window.localStorage.getItem(chaveDa(userId))
    const dados = bruto ? JSON.parse(bruto) : null
    return dados && typeof dados === 'object' ? dados : null
  } catch {
    return null
  }
}

export function gravarRascunho(userId, ensaio, dados) {
  if (ensaio) {
    memoriaEnsaio = { ...dados }
    return
  }
  if (!userId) return
  try {
    window.localStorage.setItem(chaveDa(userId), JSON.stringify(dados))
  } catch {
    // aba anônima ou armazenamento cheio: segue sem rascunho
  }
}

export function apagarRascunho(userId, ensaio) {
  if (ensaio) {
    memoriaEnsaio = null
    return
  }
  try {
    window.localStorage.removeItem(chaveDa(userId))
  } catch {
    // sem armazenamento: nada a apagar
  }
}
