// Filtro de loja PADRÃO (dono 15/12/2026): mesma aparência do seletor "Unidade operacional" do topo
// (classes .tb2-unit / .tb2-unit-pop do shell.css). Toda tela com filtro de loja próprio usa este componente.
//  · modo único  (value/onChange): '' = todas as lojas
//  · modo vários (selected/onChange): conjunto de lojas marcadas; o menu fica aberto para marcar várias
import { useState } from 'react'
import { Store, ChevronDown, Check, Layers } from 'lucide-react'

type Loja = { id: string; nome: string | null }

type Base = { lojas: Loja[]; titulo?: string; todasLabel?: string; style?: React.CSSProperties }
type Unico = Base & { value: string | null; onChange: (id: string) => void; selected?: never }
type Varios = Base & { selected: Set<string>; onChange: (s: Set<string>) => void; vazioLabel?: string; value?: never }

export function LojaFiltro(props: Unico | Varios) {
  const { lojas, titulo = 'Unidade operacional', todasLabel = 'Todas as lojas', style } = props
  const [open, setOpen] = useState(false)
  const multi = props.selected !== undefined
  const sel = multi ? props.selected! : null
  const allSel = multi && lojas.length > 0 && sel!.size === lojas.length

  const nomeDe = (id: string) => lojas.find((l) => l.id === id)?.nome || ''
  const rotulo = multi
    ? (allSel ? todasLabel : sel!.size === 0 ? ((props as Varios).vazioLabel || 'Nenhuma loja') : sel!.size === 1 ? (nomeDe([...sel!][0]) || '1 loja') : `${sel!.size} lojas`)
    : ((props as Unico).value ? (nomeDe((props as Unico).value!) || todasLabel) : todasLabel)

  const escolhe = (id: string) => {
    if (multi) {
      const onChange = (props as Varios).onChange
      if (!id) { onChange(allSel ? new Set() : new Set(lojas.map((l) => l.id))); return }
      const s = new Set(sel!); s.has(id) ? s.delete(id) : s.add(id); onChange(s)
    } else { (props as Unico).onChange(id); setOpen(false) }
  }
  const marcado = (id: string) => multi ? (id ? sel!.has(id) : allSel) : (((props as Unico).value ?? '') === id)

  return (
    <div className="loja-filtro" style={{ position: 'relative', ...style }}>
      <button type="button" className={'tb2-unit' + (open ? ' on' : '')} title={titulo} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Store size={17} strokeWidth={1.75} aria-hidden />
        <span className="tb2-unit-t"><small>{titulo}</small><b>{rotulo}</b></span>
        <ChevronDown size={15} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
          <ul className="tb2-unit-pop" role="listbox" aria-multiselectable={multi || undefined} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
            {[{ id: '', nome: todasLabel }, ...lojas].map((l) => {
              const on = marcado(l.id)
              return (
                <li key={l.id || 'todas'} role="option" aria-selected={on} className={on ? 'sel' : undefined}
                  tabIndex={0} onClick={() => escolhe(l.id)} onKeyDown={(e) => { if (e.key === 'Enter') escolhe(l.id) }}>
                  {l.id ? <Store size={15} strokeWidth={1.75} aria-hidden /> : <Layers size={15} strokeWidth={1.75} aria-hidden />}
                  <span>{l.nome}</span>
                  {on && <Check size={15} strokeWidth={2} aria-hidden className="ck" />}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
