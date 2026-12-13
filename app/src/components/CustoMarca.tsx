// E2.6b — marca DISCRETA da situação do custo (ao lado do valor). Só aparece quando há algo a dizer.
// Passar o mouse = resumo; clicar = detalhes (ingrediente, loja, origem). Sem cards, sem cores novas.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CircleDashed } from 'lucide-react'
import { COND_LABEL, notasVisiveis, type CustoRes } from '../lib/custoSituacao'

export const AVISO_SEM_MARCA = 'Custos sem marca: nenhuma condição foi detectada pelas regras atuais — isso não é garantia de que o custo está correto.'

export function CustoMarca({ res, titulo }: { res?: CustoRes | null; titulo?: string }) {
  const [aberto, setAberto] = useState(false)
  if (!res || !res.conds.length) return null
  const vis = notasVisiveis(res)
  if (!vis.length) return null   // só a limitação do histórico (antes de 10/12) → aviso no rodapé, sem ícone
  const visConds = new Set(vis.map((n) => n.cond))
  const alerta = visConds.has('alerta_elevado') ? 'elevado' : visConds.has('alerta_moderado') ? 'moderado' : null
  const cor = alerta === 'elevado' ? 'var(--red, #ef4444)' : alerta === 'moderado' ? 'var(--amber, #f59e0b)' : '#94a3b8'
  const Ico = alerta ? AlertTriangle : CircleDashed
  // mesma observação com várias condições (ex.: incompleto + ingrediente sem custo) = UMA linha, condições juntas
  const porTexto = new Map<string, string[]>()
  for (const n of res.notas) { if (n.historica) continue; const l = porTexto.get(n.texto) || []; if (!l.includes(COND_LABEL[n.cond])) l.push(COND_LABEL[n.cond]); porTexto.set(n.texto, l) }
  const agrupadas: [string, string][] = [...porTexto].map(([texto, labels]) => [labels.join(' · '), texto])
  const rows: [string, string][] = [
    ...agrupadas.slice(0, 40),
    ...(agrupadas.length > 40 ? [['…', `mais ${agrupadas.length - 40} observação(ões)`] as [string, string]] : []),
    ...(res.notas.some((n) => n.historica) ? [['Período anterior a 10/12/2026', 'Parte dos dias usa receita atual / custo estimado por falta de histórico (ver rodapé)'] as [string, string]] : []),
    ['Observação', 'As condições são informativas e não alteram o custo do estoque. Correções seguem pela origem (Frente 4).'],
  ]
  return (
    <>
      <button type="button" className="custo-marca" title={[...new Set(vis.map((n) => COND_LABEL[n.cond]))].join(' · ') + ' — clique para ver os detalhes'}
        onClick={(e) => { e.stopPropagation(); setAberto(true) }}
        style={{ background: 'none', border: 0, padding: 0, marginRight: 5, cursor: 'pointer', verticalAlign: '-2px', lineHeight: 0 }}>
        <Ico size={13} strokeWidth={1.9} color={cor} aria-hidden />
      </button>
      {aberto && createPortal(
        // estilos inline: o portal vai para o <body>, fora do escopo CSS da tela (.ov/.modal são escopados por tela)
        <div onClick={(e) => { e.stopPropagation(); setAberto(false) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, whiteSpace: 'normal', fontStyle: 'normal', textAlign: 'left' }}>
          <div onClick={(e) => e.stopPropagation()} role="dialog"
            style={{ background: '#fff', borderRadius: 10, boxShadow: '0 12px 40px rgba(15,23,42,.25)', width: 'min(480px, 95vw)', maxHeight: '85vh', overflow: 'auto', padding: '18px 20px' }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#1e293b', marginBottom: 12 }}>{titulo || 'Situação do custo'}</div>
            {rows.map(([k, v], i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '7px 2px', borderBottom: '1px solid #eef1f6', fontSize: 13 }}>
                <span style={{ color: '#64748b', flexShrink: 0 }}>{k}</span>
                <span style={{ fontWeight: 500, color: '#1e293b', textAlign: 'right' }}>{v}</span>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
              <button type="button" className="btn-pri" onClick={() => setAberto(false)}
                style={{ padding: '6px 14px', borderRadius: 6, border: 0, background: 'var(--nav, #1d4ed8)', color: '#fff', cursor: 'pointer', fontSize: 13 }}>Fechar</button>
            </div>
          </div>
        </div>, document.body
      )}
    </>
  )
}

// indicadores (CMV, margem, markup) sobre custo parcial/estimado: SEM destaque visual (o ícone ao lado do custo já
// sinaliza — pedido do dono 13/12); a condição fica no texto ao passar o mouse (title).
export const INCERTO_STYLE = {}
