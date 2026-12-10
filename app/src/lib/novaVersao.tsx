import { lazy, useEffect, useState, type ComponentType } from 'react'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// NOVA VERSÃO PUBLICADA com o sistema aberto.
// Depois de cada publicação os arquivos das telas ganham nome novo e os antigos somem. Quem estava
// com o Aiko ABERTO, ao abrir outra tela, pedia o arquivo velho → "Failed to fetch dynamically
// imported module" (derrubava o app inteiro e mandava e-mail do Sentry).
//
// Regras (aprovadas pelo dono):
//  • NUNCA recarrega sozinho enquanto o usuário pode ter algo preenchido (ERP tem várias abas abertas).
//    A tela que falhou mostra um aviso + botão "Atualizar"; as outras abas continuam intactas.
//  • Recarrega sozinho SÓ na entrada do sistema (antes de qualquer tela abrir = nada preenchido),
//    e no máximo 1 vez a cada 30s → impossível ficar em ciclo de recarregamento.
//  • Uma faixa discreta avisa "nova versão" — o usuário salva o que está fazendo e clica quando quiser.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const CHAVE = 'aiko_recarga_versao'
const JANELA_MS = 30_000
const EVENTO = 'aiko:nova-versao'

function recarregouAgoraHaPouco() {
  return Date.now() - Number(sessionStorage.getItem(CHAVE) || 0) < JANELA_MS
}

export function recarregarVersao() {
  sessionStorage.setItem(CHAVE, String(Date.now()))
  window.location.reload()
}

function AvisoNovaVersao() {
  return (
    <div style={{ padding: 32, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center', color: '#334155' }}>
      <div style={{ fontSize: 16, fontWeight: 700 }}>O Aiko foi atualizado</div>
      <div style={{ fontSize: 13, color: '#64748b', maxWidth: 440 }}>
        Esta tela precisa da versão nova. Se você tiver algo sendo preenchido em outra aba, salve antes de atualizar.
      </div>
      <button className="btn btn-primary" onClick={recarregarVersao}>Atualizar agora</button>
    </div>
  )
}

/**
 * Tela carregada sob demanda, à prova de publicação nova.
 * `recarregarSozinho` = true só onde nada pode estar preenchido (entrada do sistema).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function telaSobDemanda(f: () => Promise<Record<string, any>>, nome: string, opts: { recarregarSozinho?: boolean } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return lazy<ComponentType<any>>(async () => {
    try {
      const m = await f()
      const C = m?.[nome]
      if (!C) throw new Error(`tela ${nome} não encontrada no arquivo`)
      return { default: C }
    } catch {
      window.dispatchEvent(new Event(EVENTO))
      if (opts.recarregarSozinho && !recarregouAgoraHaPouco()) {
        recarregarVersao()
        return { default: () => null }
      }
      return { default: AvisoNovaVersao }
    }
  })
}

/** Faixa discreta no rodapé: aparece quando o sistema percebe que há versão nova. Nunca recarrega sozinha. */
export function FaixaNovaVersao() {
  const [ver, setVer] = useState(false)
  useEffect(() => {
    const h = () => setVer(true)
    window.addEventListener(EVENTO, h)
    window.addEventListener('vite:preloadError', h)   // ex.: exportar Excel pedindo arquivo velho
    return () => { window.removeEventListener(EVENTO, h); window.removeEventListener('vite:preloadError', h) }
  }, [])
  if (!ver) return null
  return (
    <div role="status" style={{ position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 9999, background: '#14315F', color: '#fff', padding: '10px 14px', borderRadius: 8, boxShadow: '0 6px 20px rgba(0,0,0,.25)', display: 'flex', gap: 12, alignItems: 'center', fontSize: 13 }}>
      <span>Uma nova versão do Aiko foi publicada. Salve o que estiver preenchendo e clique em Atualizar.</span>
      <button onClick={recarregarVersao} style={{ background: '#fff', color: '#14315F', border: 0, borderRadius: 6, padding: '6px 12px', fontWeight: 600, cursor: 'pointer' }}>Atualizar</button>
      <button onClick={() => setVer(false)} aria-label="Fechar" style={{ background: 'transparent', color: '#fff', border: 0, fontSize: 16, cursor: 'pointer' }}>×</button>
    </div>
  )
}
