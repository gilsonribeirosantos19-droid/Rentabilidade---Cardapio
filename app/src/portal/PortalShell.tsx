import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronDown, Store, Check, LogOut, Undo2, ClipboardList, ChefHat, Tag, ClipboardCheck, Truck, ShoppingCart, Warehouse, ChartColumn, TriangleAlert, Package, Scale, CookingPot, Printer, Tags, ScanLine, LayoutDashboard, FileText, CalendarClock, Settings, type LucideIcon } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { useEtiquetasAtivo } from '../lib/modulos'
import { PortalInventario } from './PortalInventario'
import { PortalReceber } from './PortalReceber'
import { PortalSolicitacao } from './PortalSolicitacao'
import { PortalPerdas } from './PortalPerdas'
import { PortalEstoque } from './PortalEstoque'
import { PortalPcp } from './PortalPcp'
import { PortalRequisicaoCD } from './PortalRequisicaoCD'
import { PortalIndicadores } from './PortalIndicadores'
import { EtiquetasEmitir } from '../screens/EtiquetasEmitir'
import { EtiquetasBaixa } from '../screens/EtiquetasBaixa'
import { EtiquetasLista } from '../screens/EtiquetasLista'
import { EtiquetasDashboard } from '../screens/EtiquetasDashboard'
import { EtiquetasRelatorios } from '../screens/EtiquetasRelatorios'
import { EtiquetasPrazos } from '../screens/EtiquetasPrazos'
import { EtiquetasConfig } from '../screens/EtiquetasConfig'
import { PortalLojaProvider, usePortalLoja } from './portalLoja'
import '../shell/shell.css'   // mesma estrutura visual do ERP (menu 2 níveis + cabeçalho)
import './portal.css'

// Portal do Gerente — casca (sidebar escura + navegação). Migração fiel do loja.html.
// As abas são preenchidas uma a uma; por enquanto mostram um placeholder.

type TabKey = 'inventario' | 'receber' | 'solicitacao' | 'requisicao-cd' | 'indicadores' | 'perdas' | 'estoque' | 'pcp-porcionamento' | 'pcp-producao' | 'etq-emitir' | 'etq-lista' | 'etq-baixa' | 'etq-dashboard' | 'etq-relatorios' | 'etq-prazos' | 'etq-config'
const LABEL: Record<TabKey, string> = { inventario: 'Inventário', receber: 'Receber Mercadoria', solicitacao: 'Solicitação de Compra', 'requisicao-cd': 'Requisição ao CD', indicadores: 'Indicadores', perdas: 'Perdas', estoque: 'Estoque', 'pcp-porcionamento': 'Ordem de Porcionamento', 'pcp-producao': 'Ordem de Produção', 'etq-emitir': 'Emitir', 'etq-lista': 'Etiquetas', 'etq-baixa': 'Baixa', 'etq-dashboard': 'Dashboard', 'etq-relatorios': 'Relatórios', 'etq-prazos': 'Produtos & Prazos', 'etq-config': 'Configurações' }
// descrição de cada tela — exibida no cabeçalho fixo (no lugar de "Portal do Gerente — loja")
const DESC: Record<TabKey, string> = {
  inventario: 'Consulte os inventários da sua loja e preencha a contagem dos itens.',
  receber: 'Confira as notas que chegaram e dê entrada no estoque da sua loja.',
  solicitacao: 'Selecione os itens por grupo, informe as quantidades e envie para Compras.',
  'requisicao-cd': 'Peça ao Centro de Distribuição o que a sua loja precisa. O CD separa e envia.',
  indicadores: 'Lance os números que aparecem no painel de metas da TV.',
  perdas: 'Registre as perdas reais de insumos e produtos.',
  estoque: 'Consulte a posição, lance entradas/saídas e veja o histórico da sua loja.',
  'pcp-porcionamento': 'Aponte a pesagem do porcionamento da sua loja.',
  'pcp-producao': 'Lance a produção (item com ficha técnica) da sua loja.',
  'etq-emitir': 'Emita e imprima etiquetas de validade dos produtos.',
  'etq-lista': 'Todas as etiquetas emitidas da sua loja — reimprima aqui.',
  'etq-baixa': 'Leia o QR/código e dê baixa (utilizado/descartado).',
  'etq-dashboard': 'Vencidas, vencendo, emitidas hoje e conformidade.',
  'etq-relatorios': 'Emissões por período, com exportação CSV.',
  'etq-prazos': 'Cadastro de produtos e prazos por modo de conservação.',
  'etq-config': 'Operadores (PIN), formato da etiqueta e grupos.',
}

const ico = (d: string) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>{d.split('|').map((p, i) => <path key={i} d={p} />)}</svg>
const ICONS: Record<string, ReactNode> = {
  inventario: ico('M9 11l3 3L22 4|M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'),
  receber: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><rect x="1" y="3" width="15" height="13" /><path d="M16 8h4l3 3v5h-7z" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></svg>,
  solicitacao: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" /></svg>,
  perdas: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>,
  estoque: ico('M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4'),
  pcp: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M18 8h1a4 4 0 0 1 0 8h-1" /><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z" /><line x1="6" y1="1" x2="6" y2="4" /><line x1="10" y1="1" x2="10" y2="4" /><line x1="14" y1="1" x2="14" y2="4" /></svg>,
  'requisicao-cd': <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><rect x="1" y="3" width="15" height="13" /><path d="M16 8h4l3 3v5h-7z" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></svg>,
  indicadores: ico('M3 3v18h18|M18 17V9|M13 17V5|M8 17v-3'),
  etiquetas: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" /></svg>,
}
// ícones no padrão do ERP (lucide, traço 1.75) — módulo e cada tela
const MOD_IC: Record<string, LucideIcon> = { ops: ClipboardList, prod: ChefHat, etq: Tag }
const TAB_IC: Record<TabKey, LucideIcon> = {
  inventario: ClipboardCheck, receber: Truck, solicitacao: ShoppingCart, 'requisicao-cd': Warehouse, indicadores: ChartColumn, perdas: TriangleAlert, estoque: Package,
  'pcp-porcionamento': Scale, 'pcp-producao': CookingPot, 'etq-emitir': Printer, 'etq-lista': Tags, 'etq-baixa': ScanLine, 'etq-dashboard': LayoutDashboard,
  'etq-relatorios': FileText, 'etq-prazos': CalendarClock, 'etq-config': Settings,
}
const ICP = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const
const roleLabel = (r: string) => (r.startsWith('admin') ? 'Administrador' : r === 'supervisor' ? 'Supervisor' : 'Gerente de loja')
const tecla = (fn: () => void) => (e: { key: string; preventDefault: () => void }) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() } }

const PCP_SUB: TabKey[] = ['pcp-porcionamento', 'pcp-producao']
const ETQ_SUB: TabKey[] = ['etq-emitir', 'etq-lista', 'etq-baixa', 'etq-dashboard', 'etq-relatorios', 'etq-prazos', 'etq-config']

function PortalShellInner() {
  const { usuario, signOut, tenantId } = useAuth()
  const { lojas, lojaAtual, setLojaAtual, travada, lojaNome } = usePortalLoja()
  const perfil = (usuario?.role || usuario?.perfil || '').toLowerCase()
  const isAdmin = perfil === 'admin' || perfil === 'administrador'
  const [tab, setTab] = useState<TabKey>('inventario')
  const [open, setOpen] = useState(false)
  const [dived, setDived] = useState<string | null>(null)   // null = lista de módulos; senão o módulo "mergulhado"
  // O módulo Distribuição só aparece p/ tenants que têm um CD configurado (opcional por cliente)
  const { data: temCd = false } = useQuery({ queryKey: ['portal-tem-cd', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id').eq('tenant_id', tenantId).eq('is_cd', true).limit(1); return (data?.length ?? 0) > 0 } })
  // "Receber Mercadoria" só aparece se o cliente ligou o recebimento pela loja (Config › Parâmetros › Estoque)
  const { data: modoReceb = '' } = useQuery({ queryKey: ['portal-param-receb', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('valor').eq('tenant_id', tenantId).eq('modulo', 'estoque').eq('chave', 'recebimento_portal').limit(1); return (data?.[0]?.valor as string) || '' } })
  const recebimentoOn = ['sim', 'confirma'].includes(modoReceb)
  const etqAtivo = useEtiquetasAtivo(tenantId)   // Etiquetas: ligado por cliente (Config › Parâmetros)
  const opsList: TabKey[] = [
    'inventario',
    ...(recebimentoOn ? ['receber' as TabKey] : []),
    'solicitacao',
    ...(temCd ? ['requisicao-cd' as TabKey] : []),
    'indicadores', 'perdas', 'estoque',
  ]
  const MODULES = [
    { id: 'ops', label: 'Operações', icon: ICONS.inventario, items: opsList },
    { id: 'prod', label: 'Produção', icon: ICONS.pcp, items: PCP_SUB },
    ...(etqAtivo ? [{ id: 'etq', label: 'Etiquetas', icon: ICONS.etiquetas, items: ETQ_SUB }] : []),
  ]
  const active = MODULES.find((m) => m.id === dived)
  const nomeU = usuario?.nome || usuario?.email || '—'
  const inicial = (nomeU[0] || '?').toUpperCase()
  const roleTxt = roleLabel(perfil)
  const [userMenu, setUserMenu] = useState(false)
  const [lojaMenu, setLojaMenu] = useState(false)
  const podeTrocarLoja = !travada && lojas.length > 1
  // SÓ 1 módulo destacado: o aberto no menu (dived) ou, sem ele, o dono da tela atual (igual ao ERP)
  const modAtual = dived ?? MODULES.find((m) => m.items.includes(tab))?.id
  const sair = () => signOut()
  const voltarErp = () => { window.location.href = '/' }

  const go = (k: TabKey) => { setTab(k); setOpen(false) }

  return (
    <div className={'portal shell' + (dived ? ' dived' : '') + (open ? ' p-open' : '')}>
      {open && <div className="p-backdrop" onClick={() => setOpen(false)} />}
      <aside className="p-side">
        {/* coluna de módulos — mesma estrutura/classes do ERP (shell.css) */}
        <nav className="modbar" aria-label="Módulos">
          <div className="mlogo">
            <img className="mk-img" src="/aiko_marca.png" alt="AIKO" />
            <div className="txt"><b>AIKO</b><span className="m-uline" /></div>
          </div>
          <div className="mgrp"><span>Portal do Gerente</span></div>
          {MODULES.map((m) => {
            const Mi = MOD_IC[m.id] ?? ClipboardList
            return (
              <div key={m.id} className={'mod p-mod' + (m.id === modAtual ? ' on' : '')} role="button" tabIndex={0} title={m.label}
                onClick={() => setDived(m.id)} onKeyDown={tecla(() => setDived(m.id))}>
                <Mi size={17} strokeWidth={1.75} aria-hidden /><span className="l">{m.label}</span>
              </div>
            )
          })}
          <div className="mgrow" />
          <div className="muser">
            <div className="mavatar">{inicial}</div>
            <div className="muinfo"><div className="muname">{nomeU}</div><div className="murole">{roleTxt}</div></div>
            <button className="p-msair" title="Sair" aria-label="Sair" onClick={sair}><LogOut size={16} strokeWidth={1.75} aria-hidden /></button>
          </div>
        </nav>
        {/* coluna de seções (dentro do módulo) */}
        {active && (
          <nav className="secbar" aria-label={active.label}>
            <div className="sback">
              <button className="sbk" title="Voltar aos módulos" aria-label="Voltar aos módulos" onClick={() => setDived(null)}><ChevronLeft size={15} strokeWidth={2} aria-hidden /></button>
              {(() => { const Mi = MOD_IC[active.id] ?? ClipboardList; return <Mi className="smod-ic" size={17} strokeWidth={1.75} aria-hidden /> })()}
              <b>{active.label}</b>
            </div>
            {active.items.map((k) => {
              const Ti = TAB_IC[k]
              return (
                <div key={k} className={'sitem stop' + (tab === k ? ' on' : '')} role="button" tabIndex={0} title={LABEL[k]}
                  aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)} onKeyDown={tecla(() => go(k))}>
                  <Ti {...ICP} className="sg-ic" /><span className="sg-l">{LABEL[k]}</span>
                </div>
              )
            })}
          </nav>
        )}
      </aside>

      <div className="p-main">
        {/* cabeçalho no padrão do ERP (GlobalHeader): título + traço laranja · unidade · usuário */}
        <div className="topbar tb2 p-tb">
          <button className="p-hamb" aria-label="Abrir menu" onClick={() => setOpen(true)}>☰</button>
          <div className="crumb">
            <div className="tb2-title"><b>{LABEL[tab]}</b><small>{tab === 'receber' && modoReceb === 'confirma' ? 'Confira as notas que chegaram e confirme o recebimento. O Compras lança no estoque.' : DESC[tab]}</small></div>
          </div>
          <div className="tr">
            <div style={{ position: 'relative' }}>
              {podeTrocarLoja ? (
                <button className={'tb2-unit' + (lojaMenu ? ' on' : '')} title="Unidade operacional" aria-label="Loja" aria-haspopup="listbox" aria-expanded={lojaMenu} onClick={() => setLojaMenu((o) => !o)}>
                  <Store size={17} strokeWidth={1.75} aria-hidden />
                  <span className="tb2-unit-t"><small>Unidade operacional</small><b>{lojaNome || '—'}</b></span>
                  <ChevronDown size={15} strokeWidth={1.75} aria-hidden />
                </button>
              ) : (
                <div className="tb2-unit p-unit-fixa" title="Unidade operacional" aria-label="Loja">
                  <Store size={17} strokeWidth={1.75} aria-hidden />
                  <span className="tb2-unit-t"><small>Unidade operacional</small><b>{lojaNome || '—'}</b></span>
                </div>
              )}
              {lojaMenu && podeTrocarLoja && (
                <>
                  <div onClick={() => setLojaMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                  <ul className="tb2-unit-pop p-unit-pop" role="listbox" aria-label="Loja" onKeyDown={(e) => { if (e.key === 'Escape') setLojaMenu(false) }}>
                    {lojas.map((l) => {
                      const sel = lojaAtual === l.id
                      const escolhe = () => { setLojaAtual(l.id); setLojaMenu(false) }
                      return (
                        <li key={l.id} role="option" aria-selected={sel} className={sel ? 'sel' : undefined} tabIndex={0} onClick={escolhe} onKeyDown={tecla(escolhe)}>
                          <Store size={15} strokeWidth={1.75} aria-hidden /><span>{l.nome}</span>{sel && <Check size={15} strokeWidth={2} aria-hidden className="ck" />}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </div>
            <div className="p-conn"><span className="p-dot" /> <span className="p-conn-t">conectado</span></div>
            <span className="tb2-sep" />
            <div style={{ position: 'relative' }}>
              <button className="tb2-user" aria-haspopup="menu" aria-expanded={userMenu} onClick={() => setUserMenu((o) => !o)}>
                <span className="tb2-av">{inicial}</span>
                <span className="tb2-ut"><b>{nomeU.trim().split(/\s+/)[0]}</b><small>{roleTxt}</small></span>
                <ChevronDown size={15} strokeWidth={1.75} aria-hidden />
              </button>
              {userMenu && (
                <>
                  <div onClick={() => setUserMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                  <div className="p-umenu" role="menu">
                    {isAdmin && <button role="menuitem" onClick={voltarErp}><Undo2 size={15} strokeWidth={1.75} aria-hidden /> Voltar ao ERP</button>}
                    <button role="menuitem" className="sair" onClick={sair}><LogOut size={15} strokeWidth={1.75} aria-hidden /> Sair</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="p-content">
          {tab === 'inventario' ? <PortalInventario /> : tab === 'receber' ? <PortalReceber /> : tab === 'solicitacao' ? <PortalSolicitacao /> : tab === 'requisicao-cd' ? <PortalRequisicaoCD /> : tab === 'indicadores' ? <PortalIndicadores /> : tab === 'perdas' ? <PortalPerdas /> : tab === 'estoque' ? <PortalEstoque /> : tab === 'pcp-porcionamento' ? <PortalPcp view="porcionamento" /> : tab === 'pcp-producao' ? <PortalPcp view="producao" /> : tab === 'etq-emitir' ? <EtiquetasEmitir lojaId={lojaAtual || null} /> : tab === 'etq-lista' ? <EtiquetasLista lojaId={lojaAtual || null} /> : tab === 'etq-baixa' ? <EtiquetasBaixa /> : tab === 'etq-dashboard' ? <EtiquetasDashboard lojaId={lojaAtual || null} /> : tab === 'etq-relatorios' ? <EtiquetasRelatorios lojaId={lojaAtual || null} lojas={lojas} /> : tab === 'etq-prazos' ? <EtiquetasPrazos /> : tab === 'etq-config' ? <EtiquetasConfig lojas={lojas} /> : (
            <div className="p-holder">
              <div className="t">{LABEL[tab]}</div>
              <div>Esta área será migrada em seguida (fiel ao portal atual).</div>
            </div>
          )}
        </div>
      </div>

      <nav className="p-mobnav">
        {(['inventario', 'solicitacao', 'perdas', 'estoque'] as TabKey[]).map((k) => (
          <button key={k} className={'p-mobitem' + (tab === k ? ' on' : '')} onClick={() => go(k)}>{ICONS[k]}<span>{k === 'solicitacao' ? 'Compras' : LABEL[k]}</span></button>
        ))}
      </nav>
    </div>
  )
}

// Portal do Gerente — envolve tudo no provider da "loja atual" (gerente travado na dele; admin/supervisor escolhem)
export function PortalShell() {
  return <PortalLojaProvider><PortalShellInner /></PortalLojaProvider>
}
