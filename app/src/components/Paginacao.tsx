// Paginação padrão do AIKO — rodapé integrado à tabela (só apresentação; a lógica de página fica na tela).
// Esquerda: registros exibidos · Centro: navegação · Direita: registros por página.
// Com uma página só, a navegação some (ficam a informação e o seletor).
import type { ReactNode } from 'react'
import './paginacao.css'

type Props = {
  total: number
  pag: number                 // página atual (1..totalPags)
  porPag: number
  onPag: (p: number) => void
  onPorPag?: (n: number) => void   // sem ele, a tela tem tamanho fixo e o seletor não aparece
  opcoes?: number[]
  extra?: ReactNode              // complemento da informação (ex.: " · Total geral R$ …")
}

// páginas visíveis: 1 · … · vizinhas da atual · … · última
function paginasVisiveis(atual: number, totalPags: number): (number | '…')[] {
  if (totalPags <= 7) return Array.from({ length: totalPags }, (_, i) => i + 1)
  const set = new Set([1, totalPags, atual - 1, atual, atual + 1])
  if (atual <= 3) [2, 3, 4].forEach((n) => set.add(n))
  if (atual >= totalPags - 2) [totalPags - 3, totalPags - 2, totalPags - 1].forEach((n) => set.add(n))
  const nums = [...set].filter((n) => n >= 1 && n <= totalPags).sort((a, b) => a - b)
  const out: (number | '…')[] = []
  nums.forEach((n, i) => { if (i && n - nums[i - 1] > 1) out.push('…'); out.push(n) })
  return out
}

export default function Paginacao({ total, pag, porPag, onPag, onPorPag, opcoes = [10, 20, 50, 100], extra }: Props) {
  const totalPags = Math.max(1, Math.ceil(total / porPag))
  const atual = Math.min(Math.max(1, pag), totalPags)
  const ini = total ? (atual - 1) * porPag + 1 : 0
  const fim = Math.min(atual * porPag, total)
  const fmt = (n: number) => n.toLocaleString('pt-BR')
  const ops = opcoes.includes(porPag) ? opcoes : [...opcoes, porPag].sort((a, b) => a - b)
  return (
    <div className="pgn">
      <div className="pgn-info">{total ? <>Exibindo <b>{fmt(ini)}–{fmt(fim)}</b> de <b>{fmt(total)}</b> registros{extra}</> : 'Nenhum registro'}</div>
      <div className="pgn-nav">
        {totalPags > 1 && <>
          <button className="pgn-btn" aria-label="Página anterior" disabled={atual === 1} onClick={() => onPag(atual - 1)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          {paginasVisiveis(atual, totalPags).map((p, i) => p === '…'
            ? <span key={'e' + i} className="pgn-gap">…</span>
            : <button key={p} className={'pgn-btn' + (p === atual ? ' on' : '')} aria-current={p === atual ? 'page' : undefined} onClick={() => p !== atual && onPag(p)}>{p}</button>)}
          <button className="pgn-btn" aria-label="Próxima página" disabled={atual === totalPags} onClick={() => onPag(atual + 1)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}><polyline points="9 18 15 12 9 6" /></svg>
          </button>
        </>}
      </div>
      <div className="pgn-size">
        {onPorPag && <>
          <span>Por página</span>
          <select value={porPag} onChange={(e) => onPorPag(Number(e.target.value))}>{ops.map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </>}
      </div>
    </div>
  )
}
