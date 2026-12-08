// Design System AIKO — peças reutilizáveis (começou na Visão Geral, 12/2026).
// Só apresentação: nenhuma regra de negócio aqui. Estilos em ./ds.css (classes .ds-*).
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import './ds.css'

export type Tone = 'ok' | 'warn' | 'info' | 'danger' | 'neutral'

/** Painel branco com cabeçalho (ícone + título + complemento à direita). */
export function Panel({ icon: Icon, title, sub, right, children, className = '', flush = false }: {
  icon?: LucideIcon; title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; flush?: boolean
}) {
  return (
    <section className={'ds-panel ' + className}>
      <header className="ds-panel-h">
        {Icon && <Icon className="ds-ic" size={17} strokeWidth={1.75} aria-hidden />}
        <h2>{title}</h2>
        {sub && <span className="ds-panel-sub">{sub}</span>}
        {right != null && <span className="ds-panel-r">{right}</span>}
      </header>
      <div className={flush ? 'ds-panel-b flush' : 'ds-panel-b'}>{children}</div>
    </section>
  )
}

export type KpiItem = { key: string; icon: LucideIcon; label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; title?: string }

/** Faixa horizontal de indicadores, separados por divisórias discretas. */
export function KpiStrip({ items }: { items: KpiItem[] }) {
  return (
    <div className="ds-kpis">
      {items.map(({ key, icon: Icon, label, value, sub, tone, title }) => (
        <div className="ds-kpi" key={key} title={title}>
          <Icon className="ds-ic" size={18} strokeWidth={1.75} aria-hidden />
          <div className="ds-kpi-t">
            <div className="ds-kpi-l">{label}</div>
            <div className={'ds-kpi-v' + (tone ? ' t-' + tone : '')}>{value}</div>
            {sub != null && <div className="ds-kpi-s">{sub}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Etiqueta de situação (pílula com bolinha). Sempre com texto — nunca só cor. */
export function StatusBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={'ds-badge t-' + tone}><i aria-hidden />{children}</span>
}
