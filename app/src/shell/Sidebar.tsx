import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MODULES, MENU_SECOES, moduleForKey, type Module } from './nav'
import { ICONS, ICONS_SOLID } from './icons'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { supabase } from '../lib/db'
import { useEtiquetasAtivo } from '../lib/modulos'

import { ChevronLeft, ChevronRight, ClipboardList, Search, FileText, ChartColumn, SlidersHorizontal, CalendarRange, ClipboardPen, Database, Folder, type LucideIcon } from 'lucide-react'
import { MODULE_ICON, iconForKey } from './screenIcons'

// ícone de cada CATEGORIA do submenu (mesmo nome em qualquer módulo → mesmo ícone). Sem entrada → pasta.
const GROUP_ICON: Record<string, LucideIcon> = {
  'Lançamentos': ClipboardList, 'Consultas': Search, 'Relatórios': FileText, 'Análises': ChartColumn, 'Ajustes': SlidersHorizontal,
  'DRE de Compras': ChartColumn, 'Planejar': CalendarRange, 'Lançar': ClipboardPen, 'Cadastros': Database,
}
const IC = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const

function moduleHasKey(m: Module, key: string): boolean {
  return (m.sections ?? []).some((s) =>
    'group' in s ? s.items.some((i) => i.key === key) : s.key === key
  )
}

export function Sidebar({
  activeKey,
  onOpen,
  dived,
  setDived,
}: {
  activeKey: string
  onOpen: (key: string, label: string) => void
  dived: string | null
  setDived: (id: string | null) => void
}) {
  const { usuario, signOut, tenantId } = useAuth()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const isAdmin = (usuario?.role || usuario?.perfil || '').toLowerCase().startsWith('admin')
  const { podeVer: podeModulo } = usePerms()   // RBAC: permissão por módulo (grupo configurado)
  // item visível = não é admin-only (ou é admin) E o grupo pode ver o módulo daquela tela
  const podeVer = (it: { admin?: boolean; key?: string }) => (!it.admin || isAdmin) && (!it.key || podeModulo(it.key))

  // Módulos com requiresCd (ex.: Distribuição) só aparecem se o tenant tiver um CD configurado
  const { data: temCd = false } = useQuery({ queryKey: ['sidebar-tem-cd', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id').eq('tenant_id', tenantId).eq('is_cd', true).limit(1); return (data?.length ?? 0) > 0 } })
  const etqAtivo = useEtiquetasAtivo(tenantId)   // Etiquetas: ligado por cliente (Config › Parâmetros)
  const modules = MODULES.filter((m) => {
    if (m.requiresCd && !temCd) return false
    if (m.requiresEtiquetas && !etqAtivo) return false
    if (m.home) return true   // "Visão geral" sempre visível
    // esconde o módulo inteiro se o grupo não pode ver nenhuma tela dele
    const leaves = (m.sections ?? []).flatMap((s) => ('group' in s ? s.items : [s]))
    return leaves.some((it) => podeVer(it))
  })

  const active = MODULES.find((m) => m.id === dived)
  const nome = usuario?.nome || usuario?.email || '—'

  return (
    <>
      {/* coluna de módulos */}
      <nav className="modbar">
        <div className="mlogo">
          <img className="mk-img" src="/aiko_marca.png" alt="AIKO" />
          <div className="txt">
            <b>AIKO</b>
            <span className="m-uline" />
          </div>
        </div>

        {/* módulos agrupados em seções (nav.ts MENU_SECOES); seção sem módulo visível não mostra título.
            Módulo que não estiver em nenhuma seção cai no fim, sem título (não some). */}
        {[...MENU_SECOES, { titulo: null, modulos: modules.map((m) => m.id).filter((id) => !MENU_SECOES.some((s) => s.modulos.includes(id))) }].flatMap((sec, si) => {
          const doGrupo = sec.modulos.map((id) => modules.find((m) => m.id === id)).filter((m): m is Module => !!m)
          if (!doGrupo.length) return []
          return [
            sec.titulo ? <div key={'sec' + si} className="mgrp"><span>{sec.titulo}</span></div> : null,
            ...doGrupo.map((m) => renderMod(m)),
          ]
        })}

        <div className="mgrow" />
        <div className="muser">
          <div className="mavatar">{(nome[0] || 'U').toUpperCase()}</div>
          <div className="muinfo">
            <div className="muname">{nome}</div>
            <div className="murole">{usuario?.role || usuario?.perfil || 'Usuário'}</div>
          </div>
          <button title="Sair" onClick={() => signOut()} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: 17, padding: '4px 6px', borderRadius: 6, flexShrink: 0 }}>⎋</button>
        </div>
      </nav>
      {renderSecbar()}
    </>
  )

  function renderMod(m: Module) {
          // SÓ 1 módulo destacado: o que está aberto no menu (dived) ou, sem ele, o dono da tela ativa
          const curMod = dived ?? (activeKey === '__home' ? MODULES.find((x) => x.home)?.id : moduleForKey(activeKey)?.id)
          const on = m.id === curMod
          return (
            <div
              key={m.id}
              className={'mod' + (on ? ' on' : '')}
              onClick={() => {
                if (m.home) {
                  setDived(null)
                  onOpen('__home', 'Início')
                } else {
                  setDived(m.id)
                }
              }}
            >
              {ICONS_SOLID[m.icon] ?? ICONS[m.icon]}
              <span className="l">{m.label}</span>
            </div>
          )
  }

  function renderSecbar() {
    return (
      <>
      {/* coluna de seções */}
      {active && (
        <nav className="secbar">
          <div className="sback">
            <button className="sbk" title="Voltar aos módulos" onClick={() => setDived(null)}><ChevronLeft size={15} strokeWidth={2} aria-hidden /></button>
            {(() => { const Mi = MODULE_ICON[active.id] ?? Folder; return <Mi className="smod-ic" size={17} strokeWidth={1.75} aria-hidden /> })()}
            <b>{active.label}</b>
          </div>

          {(active.sections ?? []).map((s, i) => {
            if ('group' in s) {
              const items = s.items.filter(podeVer)
              if (!items.length) return null   // grupo sem item visível some
              const isCol = collapsed[active.id + i] ?? !items.some((it) => it.key === activeKey)
              const Gi = GROUP_ICON[s.group] ?? Folder
              return (
                <div key={i} className={'sgrp' + (isCol ? ' col' : ' open')}>
                  <div
                    className="sgrp-h"
                    role="button" tabIndex={0} aria-expanded={!isCol}
                    onClick={() => setCollapsed((c) => ({ ...c, [active.id + i]: !isCol }))}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCollapsed((c) => ({ ...c, [active.id + i]: !isCol })) } }}
                  >
                    <Gi {...IC} className="sg-ic" />
                    <span className="sg-l">{s.group}</span>
                    <ChevronRight size={15} strokeWidth={2} aria-hidden className="sg-ch" />
                  </div>
                  <div className="sgrp-items">
                    {items.map((it) => (
                      <div
                        key={it.key}
                        className={'sitem' + (it.key === activeKey ? ' on' : '')}
                        onClick={() => onOpen(it.key, it.label)}
                        title={it.label}
                      >
                        <span className="sit-l">{it.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )
            }
            if (!podeVer(s)) return null   // tela admin-only escondida de quem não é admin
            return (
              <div
                key={s.key}
                className={'sitem stop' + (s.key === activeKey ? ' on' : '')}
                title={s.label}
                onClick={() => onOpen(s.key, s.label)}
              >
                {(() => { const Si = iconForKey(s.key); return <Si {...IC} className="sg-ic" /> })()}
                <span className="sg-l">{s.label}</span>
              </div>
            )
          })}
        </nav>
      )}
      </>
    )
  }
}
