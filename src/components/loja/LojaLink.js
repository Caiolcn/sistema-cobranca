import { useRef, useState } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import { showToast } from '../../Toast'
import Button from '../../design-system/components/Button'
import { copiar, linkLoja, textoGrupoLoja } from './lojaUtil'

// Link público da loja + QR + texto pronto para o grupo (molde: LinkPortalConta).
// Usado no passo "Publicar" do wizard e na sub-aba Configurar.

export default function LojaLink({ slug, nomeEmpresa, noAr = true }) {
  const qrRef = useRef(null)
  const [copiado, setCopiado] = useState('')
  const link = linkLoja(slug)

  if (!slug) {
    return <p className="bio-texto">Gerando o endereço da loja...</p>
  }

  const marcar = (qual) => { setCopiado(qual); setTimeout(() => setCopiado(''), 1500) }

  const baixarQr = () => {
    const canvas = qrRef.current?.querySelector('canvas')
    if (!canvas) return
    const a = document.createElement('a')
    a.href = canvas.toDataURL('image/png')
    a.download = `qrcode-loja-${slug}.png`
    a.click()
  }

  return (
    <div className="loja-link">
      <div className="bio-link bio-link--caixa" style={{ marginTop: 0 }}>
        <span className="bio-link__url">{link.replace(/^https?:\/\//, '')}</span>
        <div className="bio-link__acoes">
          <Button variant="outline" size="sm" icon={copiado === 'link' ? 'mdi:check' : 'mdi:content-copy'} onClick={async () => { await copiar(link); marcar('link') }}>
            {copiado === 'link' ? 'Copiado' : 'Copiar'}
          </Button>
          <Button as="a" href={link} target="_blank" rel="noopener noreferrer" variant="outline" size="sm" icon="mdi:open-in-new">Abrir</Button>
        </div>
      </div>

      {!noAr && (
        <p className="loja-aviso">A loja está fora do ar: o link abre uma página de "indisponível" até você ligar <strong>Loja no ar</strong>.</p>
      )}

      <div className="loja-link__qr">
        <div ref={qrRef} className="loja-link__qr-img">
          <QRCodeCanvas value={link} size={104} marginSize={1} />
        </div>
        <div className="loja-link__qr-textos">
          <p className="bio-texto">Imprima o QR para a recepção ou mande o texto pronto no grupo de alunos.</p>
          <div className="loja-link__qr-botoes">
            <Button variant="outline" size="sm" icon="mdi:download" onClick={baixarQr}>Baixar QR</Button>
            <Button variant="outline" size="sm" icon={copiado === 'texto' ? 'mdi:check' : 'mdi:whatsapp'}
              onClick={async () => { await copiar(textoGrupoLoja(nomeEmpresa, link)); marcar('texto'); showToast('Texto copiado. É só colar no grupo.', 'success') }}>
              Texto para o grupo
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
