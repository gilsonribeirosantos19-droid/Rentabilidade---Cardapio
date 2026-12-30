import { useEffect, useId, useRef, useState } from 'react'
import './periodoselect.css'

// Seletor de PERÍODO padrão (ERP e Portal). Lista curta: sem busca, sem título repetido.
// A tela continua trabalhando com os MESMOS valores internos de antes; aqui só muda o NOME EXIBIDO
// (padrão: Todos os períodos · Mês atual · Mês anterior · Personalizado). Opções extras da tela ficam como estão.
export type PeriodoOpcao = string | { value: string; label: string }

const PADRAO: Record<string, string> = {
  'mês atual': 'Mês atual', 'mes atual': 'Mês atual', 'este mês': 'Mês atual',
  'mês anterior': 'Mês anterior', 'mes anterior': 'Mês anterior', 'mês passado': 'Mês anterior',
  'período': 'Personalizado', 'periodo': 'Personalizado', 'personalizado': 'Personalizado',
  'todos': 'Todos os períodos', 'tudo': 'Todos os períodos', 'todo o período': 'Todos os períodos', 'todos os períodos': 'Todos os períodos',
}
export const rotuloPeriodo = (s: string) => PADRAO[s.trim().toLowerCase()] || s

export function PeriodoSelect({ value, onChange, options, id, ariaLabel, className }: {
  value: string
  onChange: (v: string) => void
  options: PeriodoOpcao[]
  id?: string
  ariaLabel?: string
  className?: string
}) {
  const ops0 = options.map((o) => (typeof o === 'string' ? { value: o, label: rotuloPeriodo(o) } : { value: o.value, label: rotuloPeriodo(o.label) }))
  // Ordem visual padrão: Todos os períodos · Mês atual · Mês anterior · (opções próprias da tela) · Personalizado.
  // Só a ordem de exibição muda; valores e padrão de cada tela ficam iguais.
  const peso = (l: string) => (l === 'Todos os períodos' ? 0 : l === 'Mês atual' ? 1 : l === 'Mês anterior' ? 2 : l === 'Personalizado' ? 9 : 5)
  const padrao = ops0.some((o) => o.label === 'Personalizado' || o.label === 'Todos os períodos')
  const ops = !padrao ? ops0 : ops0.map((o, i) => ({ o, i })).sort((p, q) => peso(p.o.label) - peso(q.o.label) || p.i - q.i).map((p) => p.o)
  const [open, setOpen] = useState(false)
  const [ativo, setAtivo] = useState(0)
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const lid = useId()
  const atual = ops.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const fora = (e: Event) => { const t = e.target; if (wrap.current && (!(t instanceof Node) || !wrap.current.contains(t))) setOpen(false) }
    const rolou = (e: Event) => { const t = e.target; if (list.current && t instanceof Node && list.current.contains(t)) return; setOpen(false) }
    document.addEventListener('mousedown', fora); document.addEventListener('touchstart', fora)
    window.addEventListener('scroll', rolou, true); window.addEventListener('resize', rolou)
    list.current?.focus()
    list.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
    return () => { document.removeEventListener('mousedown', fora); document.removeEventListener('touchstart', fora); window.removeEventListener('scroll', rolou, true); window.removeEventListener('resize', rolou) }
  }, [open])

  function abrir() {
    if (!btn.current) return
    const r = btn.current.getBoundingClientRect()
    const alturaLista = Math.min(320, ops.length * 40 + 12)
    const abaixo = window.innerHeight - r.bottom - 8
    setPos(abaixo < alturaLista && r.top > abaixo ? { bottom: window.innerHeight - r.top + 4, left: r.left, width: r.width } : { top: r.bottom + 4, left: r.left, width: r.width })
    setAtivo(Math.max(0, ops.findIndex((o) => o.value === value)))
    setOpen(true)
  }
  useEffect(() => { if (open) document.getElementById(`${lid}-${ativo}`)?.scrollIntoView({ block: 'nearest' }) }, [open, ativo, lid])
  function escolher(i: number) { const o = ops[i]; if (o) onChange(o.value); setOpen(false); btn.current?.focus() }
  function teclaBotao(e: React.KeyboardEvent) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); abrir() }
  }
  function teclaLista(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAtivo((a) => Math.min(ops.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAtivo((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Home') { e.preventDefault(); setAtivo(0) }
    else if (e.key === 'End') { e.preventDefault(); setAtivo(ops.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); escolher(ativo) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }

  return (
    <div className={'psel' + (className ? ' ' + className : '')} ref={wrap}>
      <button ref={btn} id={id} type="button" className={'psel-btn' + (open ? ' open' : '')} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? lid : undefined} aria-label={ariaLabel} onClick={() => (open ? setOpen(false) : abrir())} onKeyDown={teclaBotao}>
        <span className="psel-txt">{atual ? atual.label : rotuloPeriodo(value || '')}</span>
        <svg className="psel-seta" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {open && pos && (
        <ul ref={list} id={lid} role="listbox" tabIndex={-1} className="psel-pop" aria-activedescendant={`${lid}-${ativo}`} onKeyDown={teclaLista}
          style={{ top: pos.top, bottom: pos.bottom, left: pos.left, minWidth: pos.width }}>
          {ops.map((o, i) => (
            <li key={o.value + i} id={`${lid}-${i}`} role="option" aria-selected={o.value === value}
              className={'psel-opt' + (o.value === value ? ' sel' : '') + (i === ativo ? ' ativo' : '')}
              onMouseEnter={() => setAtivo(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => escolher(i)}>
              <span>{o.label}</span>
              {o.value === value && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
