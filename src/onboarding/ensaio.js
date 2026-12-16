/* --------------------------------------------------------------------------
   Modo ensaio do onboarding — SÓ no localhost, SÓ no `npm start`.

   Para o dono testar as telas sem criar conta nova:
   - toda vez que o app carrega no localhost, a Home manda uma vez para
     /app/onboarding (depois de "Pular" não volta, até dar refresh);
   - o onboarding NÃO grava nada no banco: aluno, Pix, passo e eventos ficam
     só na memória da página (src/onboarding/rascunho.js). Voltar e pular
     mantêm o que foi preenchido; refresh = começa do zero.
   - /app/onboarding?gravar=1 desliga o ensaio e grava de verdade.

   No build de produção (NODE_ENV = 'production') nada disto liga, mesmo
   que alguém abra o site por um endereço "localhost".
-------------------------------------------------------------------------- */

const HOSTS_LOCAIS = ['localhost', '127.0.0.1', '[::1]']

export function ehLocalhostDev() {
  if (process.env.NODE_ENV !== 'development') return false
  if (typeof window === 'undefined') return false
  return HOSTS_LOCAIS.includes(window.location.hostname)
}

export function modoEnsaio(searchParams) {
  if (!ehLocalhostDev()) return false
  return searchParams?.get?.('gravar') !== '1'
}

// Variável do módulo: zera a cada refresh da página, não a cada troca de tela.
let jaAbriuNestaCarga = false

export function deveAbrirEnsaio() {
  if (!ehLocalhostDev() || jaAbriuNestaCarga) return false
  jaAbriuNestaCarga = true
  return true
}

export function marcarEnsaioAberto() {
  jaAbriuNestaCarga = true
}
