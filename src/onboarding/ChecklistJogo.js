import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import Button from '../design-system/components/Button'
import Modal from '../design-system/components/Modal'
import { useUser } from '../contexts/UserContext'
import { ehLocalhostDev } from './ensaio'
import { lerRascunho } from './rascunho'
import './OnboardingJogo.css'

/* --------------------------------------------------------------------------
   Presente flutuante da Home (pedido do dono em 16/12) para quem saiu do
   onboarding novo antes de terminar. Os 4 passos são as 4 condições do prêmio
   (onboarding_condicoes no banco); some quando os 4 estão feitos.

   Só aparece para conta do onboarding novo (onboarding_status.novo) que ainda
   pode ganhar o prêmio. No ensaio (localhost) lê o rascunho em memória.
-------------------------------------------------------------------------- */

// As 4 condições do prêmio (onboarding_condicoes no banco)
const PASSOS = [{ chave: 'aluno' }, { chave: 'pix' }, { chave: 'teste' }, { chave: 'whatsapp' }]

function statusDoEnsaio() {
  const r = lerRascunho(null, true)
  if (!r) return null
  const salvo = r.salvo || {}
  return {
    ok: true,
    novo: true,
    passo: Number(r.passo) || 0,
    pulou_em: 'ensaio',
    faixa: salvo.faixa || null,
    premio_em: salvo.premio_em || null,
    pode_premio: !salvo.premio_em,
    condicoes: {
      aluno: !!r.aluno,
      pix: !!r.chave,
      teste: !!salvo.condicoes?.teste,
      whatsapp: !!salvo.condicoes?.whatsapp,
    },
  }
}

// Gastou as 3 tentativas sem o teste sair: esse passo não tem mais como fazer
const testeImpossivel = (status) =>
  !status?.condicoes?.teste && Number(status?.teste_restantes ?? 3) <= 0

// Lê o status uma vez e diz o que a Home faz com a conta:
//  - fluxoNovo: conta do onboarding novo (o passo a passo antigo não aparece)
//  - irParaOnboarding: ainda não terminou nem pulou -> volta para o onboarding
//  - checklist: o status para o ChecklistJogo, ou null quando não se aplica
export function useChecklistJogo(ativo) {
  const [status, setStatus] = useState(null)
  useEffect(() => {
    if (!ativo) { setStatus(null); return }
    if (ehLocalhostDev()) {
      const s = statusDoEnsaio()
      if (s) { setStatus(s); return }
    }
    let cancelado = false
    supabase.rpc('onboarding_status').then(({ data, error }) => {
      if (cancelado) return
      if (error || !data?.ok) { setStatus(null); return }
      setStatus(data)
    })
    return () => { cancelado = true }
  }, [ativo])

  return {
    carregado: status !== null || !ativo,
    fluxoNovo: !!status?.novo,
    irParaOnboarding: deveIrParaOnboarding(status),
    checklist: checklistVisivel(status) ? status : null,
  }
}

// A Home manda para o onboarding só uma vez por carga da página (por conta)
let jaFoiAoOnboarding = null
export function marcarIdaAoOnboarding(userId) {
  if (jaFoiAoOnboarding === userId) return false
  jaFoiAoOnboarding = userId
  return true
}

// Conta nova que ainda pode ganhar o prêmio e não chegou ao fim (tela 6) nem
// pulou: a Home manda de volta para o onboarding, de onde parou.
export function deveIrParaOnboarding(status) {
  if (!status?.novo || !status.pode_premio || status.pulou_em) return false
  return Number(status.passo) < 6
}

export function checklistVisivel(status) {
  // Conta nova vê o presente mesmo parada na tela 0 (na volta à Home)
  if (!status?.novo) return false
  // Já pagou, cancelou ou ganhou o prêmio: não há mais o que ganhar
  if (!status.pode_premio) return false
  // Gastou as 3 tentativas do teste sem ele sair: o prêmio não tem como vir
  if (testeImpossivel(status)) return false
  const c = status.condicoes || {}
  return !PASSOS.every((p) => c[p.chave])
}

// O aviso abre sozinho só na 1ª vez; fechado, fica o presente no canto.
// Conta de verdade: localStorage por conta. Ensaio: memória da página.
const CHAVE_FECHADO = 'mensalli_onbj_presente_fechado_'
let fechadoNoEnsaio = false
function jaFechou(userId, ensaio) {
  if (ensaio) return fechadoNoEnsaio
  try { return window.localStorage.getItem(CHAVE_FECHADO + userId) === '1' } catch { return false }
}
export function marcarFechado(userId, ensaio) {
  if (ensaio) { fechadoNoEnsaio = true; return }
  try { window.localStorage.setItem(CHAVE_FECHADO + userId, '1') } catch { /* segue */ }
}

// Presente flutuante da Home: quem pulou o onboarding e ainda pode ganhar os
// 4 dias. Abre o aviso na 1ª vez; fechou, vira o botão com presente no canto.
export default function ChecklistJogo({ status }) {
  const navigate = useNavigate()
  const { userId } = useUser()
  const ensaio = status?.pulou_em === 'ensaio'
  const [aberto, setAberto] = useState(() => !jaFechou(userId, ensaio))

  const fechar = () => {
    marcarFechado(userId, ensaio)
    setAberto(false)
  }

  return (
    <>
      <Modal isOpen={aberto} onClose={fechar} size="sm" hideHeader centered aria-labelledby="chkj-presente-titulo">
        <Modal.Body>
          <div className="onbj-modal-pular">
            <Icon icon="mdi:gift-outline" width="40" className="onbj-modal-pular-icone" />
            <h2 id="chkj-presente-titulo" className="onbj-titulo">Ganhe mais 4 dias de teste</h2>
            <p className="onbj-texto">
              Termine a configuração da sua cobrança automática e seu teste ganha <strong>mais 4 dias</strong>.
              Leva poucos minutos.
            </p>
            <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
                    onClick={() => { marcarFechado(userId, ensaio); navigate('/app/onboarding') }}>
              Fazer agora
            </Button>
            <button type="button" className="onbj-pular onbj-pular--centro" onClick={fechar}>
              Agora não
            </button>
          </div>
        </Modal.Body>
      </Modal>
      {!aberto && (
        <button type="button" className="chkj-presente" onClick={() => setAberto(true)}
                aria-label="Ganhe mais 4 dias de teste">
          <Icon icon="mdi:gift" width="28" />
        </button>
      )}
    </>
  )
}
