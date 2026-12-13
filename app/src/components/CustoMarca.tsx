// E2.6b — marca DISCRETA da situação do custo (ao lado do valor). Só aparece quando há algo a dizer.
// Passar o mouse = resumo; clicar = detalhes (ingrediente, loja, origem). Sem cards, sem cores novas.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CircleDashed } from 'lucide-react'
import { DetailModal } from './DetailModal'
import { COND_LABEL, textoCondicoes, type CustoRes } from '../lib/custoSituacao'

export const AVISO_SEM_MARCA = 'Custos sem marca: nenhuma condição foi detectada pelas regras atuais — isso não é garantia de que o custo está correto.'

export function CustoMarca({ res, titulo }: { res?: CustoRes | null; titulo?: string }) {
  const [aberto, setAberto] = useState(false)
  if (!res || !res.conds.length) return null
  const alerta = res.conds.includes('alerta_elevado') ? 'elevado' : res.conds.includes('alerta_moderado') ? 'moderado' : null
  const cor = alerta === 'elevado' ? 'var(--red, #ef4444)' : alerta === 'moderado' ? 'var(--amber, #f59e0b)' : '#94a3b8'
  const Ico = alerta ? AlertTriangle : CircleDashed
  return (
    <>
      <button type="button" className="custo-marca" title={textoCondicoes(res) + ' — clique para ver os detalhes'}
        onClick={(e) => { e.stopPropagation(); setAberto(true) }}
        style={{ background: 'none', border: 0, padding: 0, marginLeft: 4, cursor: 'pointer', verticalAlign: '-2px', lineHeight: 0 }}>
        <Ico size={13} strokeWidth={1.9} color={cor} aria-hidden />
      </button>
      {aberto && createPortal(
        <span onClick={(e) => e.stopPropagation()} style={{ whiteSpace: 'normal', fontStyle: 'normal', textAlign: 'left' }}>
          <DetailModal title={titulo || 'Situação do custo'} onClose={() => setAberto(false)}
            rows={[
              ...res.notas.slice(0, 40).map((n) => [COND_LABEL[n.cond], n.texto] as [string, string]),
              ...(res.notas.length > 40 ? [['…', `mais ${res.notas.length - 40} observação(ões)`] as [string, string]] : []),
              ['Observação', 'As condições são informativas e não alteram o custo do estoque. Correções seguem pela origem (Frente 4).'],
            ]} />
        </span>, document.body
      )}
    </>
  )
}

// indicadores (CMV, margem, markup) sobre custo parcial/estimado: SEM destaque visual (o ícone ao lado do custo já
// sinaliza — pedido do dono 13/12); a condição fica no texto ao passar o mouse (title).
export const INCERTO_STYLE = {}
