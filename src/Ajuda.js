import { useState, useEffect, useRef } from 'react'
import { Icon } from '@iconify/react'
import Plyr from 'plyr'
import 'plyr/dist/plyr.css'
import './Ajuda.css'
import Badge from './design-system/components/Badge'
import Button from './design-system/components/Button'
import Card from './design-system/components/Card'
import EmptyState from './design-system/components/EmptyState'
import Modal from './design-system/components/Modal'

// Videos da central de ajuda. videoUrl: null = placeholder "Em breve"
// Aceita link do YouTube (watch?v=, youtu.be/, shorts/) ou URL direta de arquivo .mp4/.webm.

function getYoutubeVideoId(url) {
  if (!url) return null
  const match = url.match(
    /(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
  )
  return match ? match[1] : null
}

const PLYR_CONTROLS = [
  'play-large',
  'play',
  'progress',
  'current-time',
  'duration',
  'mute',
  'volume',
  'settings',
  'fullscreen',
]

function VideoPlayer({ videoUrl }) {
  const containerRef = useRef(null)

  useEffect(() => {
    if (!videoUrl || !containerRef.current) return

    const container = containerRef.current
    container.innerHTML = ''

    const ytId = getYoutubeVideoId(videoUrl)
    let mediaEl

    if (ytId) {
      mediaEl = document.createElement('div')
      mediaEl.setAttribute('data-plyr-provider', 'youtube')
      mediaEl.setAttribute('data-plyr-embed-id', ytId)
    } else {
      mediaEl = document.createElement('video')
      mediaEl.setAttribute('playsinline', '')
      mediaEl.setAttribute('controls', '')
      const source = document.createElement('source')
      source.src = videoUrl
      source.type = 'video/mp4'
      mediaEl.appendChild(source)
    }

    container.appendChild(mediaEl)

    const player = new Plyr(mediaEl, {
      controls: PLYR_CONTROLS,
      settings: ['quality', 'speed'],
      ratio: '16:9',
      autoplay: true,
      quality: {
        default: 1080,
        options: [2160, 1440, 1080, 720, 480, 360, 240],
      },
      youtube: {
        noCookie: true,
        rel: 0,
        showinfo: 0,
        iv_load_policy: 3,
        modestbranding: 1,
      },
    })

    player.on('ready', () => {
      try {
        player.quality = 1080
      } catch (e) {
        // YouTube pode ignorar, sem problemas
      }
      const playPromise = player.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Browser bloqueou autoplay com som, tenta mudo
          player.muted = true
          player.play()
        })
      }
    })

    return () => {
      player.destroy()
    }
  }, [videoUrl])

  return (
    <div
      ref={containerRef}
      className="aj-video__player"
    />
  )
}

const CATEGORIAS = [
  {
    titulo: 'GESTÃO',
    videos: [
      {
        id: 'dashboard',
        titulo: 'Dashboard',
        descricao: 'Visão geral do sistema com métricas, recebimentos e resumo do dia',
        icon: 'material-symbols-light:home-outline-rounded',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Dashboard%20-%201.mp4'
      },
      {
        id: 'alunos',
        titulo: 'Alunos',
        descricao: 'Cadastrar, editar e gerenciar alunos e mensalidades',
        icon: 'fluent:people-24-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Cadastro%20-%201.mp4'
      },
      {
        id: 'radar',
        titulo: 'Radar de Evasão',
        descricao: 'Identificar alunos em risco de cancelamento antes que saiam',
        icon: 'mdi:shield-alert-outline',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Radar-De-Evasao%20-%201.mp4'
      },
      {
        id: 'horarios',
        titulo: 'Grade de Horários',
        descricao: 'Organizar turmas, vincular alunos e controlar presença',
        icon: 'fluent:calendar-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Grade-Horarios-1.mp4'
      },
      {
        id: 'financeiro',
        titulo: 'Financeiro',
        descricao: 'Acompanhar mensalidades, cobranças avulsas e recebimentos',
        icon: 'fluent:money-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Financeiro%20-%201.mp4'
      },
      {
        id: 'despesas',
        titulo: 'Despesas',
        descricao: 'Cadastrar categorias, despesas recorrentes e controle de gastos',
        icon: 'mdi:wallet-outline',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Despesas%20-%201.mp4'
      },
      {
        id: 'relatorios',
        titulo: 'Relatórios',
        descricao: 'Analisar faturamento, inadimplência e desempenho do mês',
        icon: 'fluent:chart-multiple-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Relatorios%20-%201.mp4'
      }
    ]
  },
  {
    titulo: 'COMUNICAÇÃO',
    videos: [
      {
        id: 'whatsapp',
        titulo: 'Conectar WhatsApp',
        descricao: 'Como conectar seu WhatsApp via QR Code ou código de pareamento',
        icon: 'mdi:whatsapp',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/ConectaWhatsapp%20-%201.mp4'
      },
      {
        id: 'templates',
        titulo: 'Templates de Mensagens',
        descricao: 'Personalizar mensagens automáticas de cobrança e lembretes',
        icon: 'fluent:chat-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/TemplatesMensagem%20-%201.mp4'
      },
      {
        id: 'bot',
        titulo: 'Bot & CRM de Leads',
        descricao: 'Atendimento automático via WhatsApp e captura de leads',
        icon: 'fluent:bot-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Bot-CRM%20-%201.mp4'
      },
      {
        id: 'avisos',
        titulo: 'Avisos em Massa',
        descricao: 'Enviar comunicados para grupos de alunos de uma só vez',
        icon: 'fluent:megaphone-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Campanha%20-%201.mp4'
      }
    ]
  },
  {
    titulo: 'CONFIGURAÇÕES',
    videos: [
      {
        id: 'empresa',
        titulo: 'Dados da Empresa',
        descricao: 'Configurar nome, logo, endereço e chave PIX',
        icon: 'fluent:building-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Dados-Empresa%20-%201.mp4'
      },
      {
        id: 'planos',
        titulo: 'Planos e Preços',
        descricao: 'Criar planos mensais, trimestrais, semestrais e por aulas',
        icon: 'fluent:tag-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Planos%20-%201.mp4'
      },
      // {
      //   id: 'automacoes',
      //   titulo: 'Automações',
      //   descricao: 'Configurar lembretes automáticos de cobrança e aulas',
      //   icon: 'fluent:flash-20-regular',
      //   cor: '#f59e0b',
      //   bg: '#fffbeb',
      //   videoUrl: null
      // },
      // Coberto pelo card "Templates de Mensagens" — mesma tela.
      {
        id: 'agendamento',
        titulo: 'Agendamento Online',
        descricao: 'Link público para alunos marcarem aulas sozinhos',
        icon: 'fluent:calendar-checkmark-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Link-Agendamento-1.mp4'
      },
      {
        id: 'anamnese',
        titulo: 'Anamnese',
        descricao: 'Personalizar perguntas de anamnese para os alunos',
        icon: 'fluent:clipboard-text-ltr-20-regular',
        videoUrl: 'https://zvlnkkmcytjtridiojxx.supabase.co/storage/v1/object/public/CentralDeAjuda/Anamnese%20-%201.mp4'
      },
      {
        id: 'site',
        titulo: 'Site',
        descricao: 'Criar o site público da sua empresa para captar alunos',
        icon: 'fluent:globe-20-regular',
        videoUrl: null
      }
    ]
  }
]

export default function Ajuda() {
  const [videoAberto, setVideoAberto] = useState(null)

  const abrirWhatsApp = () => {
    window.open('https://wa.me/5562981618862?text=Olá! Preciso de ajuda com o Mensalli', '_blank')
  }

  return (
    <div className="aj">
      <div className="aj-topo">
        <div>
          <h2>Central de Ajuda</h2>
          <p>Assista aos tutoriais para aprender a usar cada parte do sistema</p>
        </div>
        <Button variant="whatsapp" icon="mdi:whatsapp" onClick={abrirWhatsApp}>
          Falar com o suporte
        </Button>
      </div>

      {CATEGORIAS.map((categoria) => (
        <section key={categoria.titulo} className="aj-secao">
          <h3 className="aj-secao__titulo">{categoria.titulo}</h3>
          <div className="aj-grade">
            {categoria.videos.map((video) => (
              <Card key={video.id} padding="default" className="aj-cartao">
                <div className="aj-cartao__topo">
                  <span className="aj-cartao__icone" aria-hidden="true">
                    <Icon icon={video.icon} width="24" height="24" />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="aj-cartao__titulo">
                      {video.titulo}
                      {!video.videoUrl && <Badge variant="default" size="xs">Em breve</Badge>}
                    </div>
                    <div className="aj-cartao__desc">{video.descricao}</div>
                  </div>
                </div>
                <div className="aj-cartao__acao">
                  <Button
                    variant="outline"
                    size="sm"
                    icon="fluent:play-20-regular"
                    fullWidth
                    onClick={() => setVideoAberto(video)}
                    aria-label={`Assistir: ${video.titulo}`}
                  >
                    Assistir
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </section>
      ))}

      {/* Vídeo */}
      <Modal
        isOpen={!!videoAberto}
        onClose={() => setVideoAberto(null)}
        title={videoAberto?.titulo}
        subtitle={videoAberto?.descricao}
        size="lg"
      >
        <Modal.Body style={{ padding: 0 }}>
          {videoAberto && (
            <div className="aj-video">
              {videoAberto.videoUrl ? (
                <VideoPlayer videoUrl={videoAberto.videoUrl} />
              ) : (
                <EmptyState
                  variant="requires-setup"
                  icon="fluent:video-clip-20-regular"
                  title="Vídeo em breve"
                  description="Esse tutorial ainda está sendo gravado."
                  style={{ background: 'var(--color-bg-surface, #fff)', width: '100%', height: '100%', justifyContent: 'center' }}
                />
              )}
            </div>
          )}
        </Modal.Body>
      </Modal>
    </div>
  )
}
