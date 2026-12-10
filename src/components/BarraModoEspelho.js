import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import {
  dadosModoEspelho,
  dadosEdicaoEspelho,
  liberarEdicaoEspelho,
  limparModoEspelho,
} from '../utils/modoEspelho'

/**
 * Tarja do modo espelho.
 *
 * Fica no rodapé, fixa: some do caminho do layout (o app tem telas em 100vh,
 * uma tarja no topo empurraria tudo) mas acompanha qualquer rota, para nunca
 * dar a impressão de que você está na sua própria conta.
 *
 * Dois estados:
 * - espelho (marrom): só leitura. "Liberar edição" tira a trava e continua na
 *   mesma tela, na sessão do cliente.
 * - editando (vermelho): escrita liberada na conta do cliente. "Sair da conta"
 *   encerra a sessão dele.
 */
export default function BarraModoEspelho() {
  const espelho = dadosModoEspelho()
  const editando = !espelho ? dadosEdicaoEspelho() : null
  const [ocupado, setOcupado] = useState(false)
  const [, setLimpo] = useState(0)

  // Saiu pelo menu normal do app (não pela tarja): limpa as marcas do
  // espelho, senão a tarja vermelha ficaria na tela de login.
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((evento) => {
      if (evento === 'SIGNED_OUT') {
        limparModoEspelho()
        setLimpo(n => n + 1) // força a tarja a sumir já
      }
    })
    return () => data?.subscription?.unsubscribe()
  }, [])

  if (!espelho && !editando) return null

  const liberarEdicao = () => {
    setOcupado(true)
    liberarEdicaoEspelho()
    // Recarrega a mesma tela: zera estados que guardaram o erro da trava e
    // deixa o app montar de novo já com a escrita liberada.
    window.location.reload()
  }

  const sairDaConta = async () => {
    setOcupado(true)
    limparModoEspelho()
    await supabase.auth.signOut()
    // Recarrega em vez de navegar: zera todo estado de React que carregou
    // dados do cliente.
    window.location.href = '/login'
  }

  const conta = (espelho || editando).conta || 'cliente'

  return (
    <div style={{
      position: 'fixed',
      bottom: 0,
      left: 0,
      right: 0,
      zIndex: 99999,
      backgroundColor: espelho ? '#8a5a00' : '#b3261e',
      color: '#fff',
      padding: '8px 16px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '12px',
      fontSize: '13px',
      boxShadow: '0 -2px 10px rgba(0,0,0,0.2)',
    }}>
      <Icon icon={espelho ? 'mdi:eye-outline' : 'mdi:pencil-outline'} width="18" height="18" />
      <span style={{ fontWeight: 600 }}>{espelho ? 'MODO ESPELHO' : 'EDITANDO CONTA DO CLIENTE'}</span>
      <span style={{
        opacity: 0.9,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: '40vw',
      }}>
        {espelho
          ? <>vendo como <strong>{conta}</strong> — alterações bloqueadas</>
          : <><strong>{conta}</strong> — o que você salvar vale de verdade</>}
      </span>
      {espelho && (
        <BotaoTarja onClick={liberarEdicao} disabled={ocupado}>
          {ocupado ? 'Liberando…' : 'Sair do espelho'}
        </BotaoTarja>
      )}
      <BotaoTarja onClick={sairDaConta} disabled={ocupado}>
        {ocupado && !espelho ? 'Saindo…' : 'Sair da conta'}
      </BotaoTarja>
    </div>
  )
}

function BotaoTarja({ onClick, disabled, children }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: '4px 12px',
        borderRadius: '6px',
        border: '1px solid rgba(255,255,255,0.5)',
        backgroundColor: 'transparent',
        color: '#fff',
        fontSize: '12px',
        fontWeight: 600,
        cursor: disabled ? 'default' : 'pointer',
        flexShrink: 0,
      }}
      // App.css pinta todo button de azul no hover — sobrescreve na mão.
      onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.15)' }}
      onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent' }}
    >
      {children}
    </button>
  )
}
