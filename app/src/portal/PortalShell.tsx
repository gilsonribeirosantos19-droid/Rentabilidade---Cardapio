import { useState, type ReactNode } from 'react'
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
  const inicial = (usuario?.nome || '?')[0].toUpperCase()

  const go = (k: TabKey) => { setTab(k); setOpen(false) }

  return (
    <div className="portal">
      {open && <div className="p-backdrop" onClick={() => setOpen(false)} />}
      <aside className={'p-sidebar' + (dived ? ' dived' : '') + (open ? ' open' : '')}>
        {!dived ? (
          <>
            <div className="p-logo"><div className="p-brand"><img className="p-mk" src="/aiko_marca.png" alt="AIKO" /><div className="p-wm"><b>AIKO</b><span className="p-uline" /></div></div><div className="s">Portal do Gerente</div></div>
            <div className="p-loja"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg><span>{lojaNome}</span></div>
            <nav className="p-nav">
              {MODULES.map((m) => (
                <button key={m.id} className="p-navitem" onClick={() => setDived(m.id)}>{m.icon}{m.label}<span className="p-ch">›</span></button>
              ))}
            </nav>
            <div className="p-foot">
              <div className="p-user"><div className="p-avatar">{inicial}</div><div><div className="n">{usuario?.nome || '—'}</div><div className="p">{isAdmin ? 'Administrador' : perfil === 'supervisor' ? 'Supervisor' : 'Gerente'}</div></div></div>
              {isAdmin && <button className="p-sair" style={{ color: '#9fb4d8' }} onClick={() => { window.location.href = '/' }}>⬑ Voltar ao ERP</button>}
              <button className="p-sair" onClick={() => signOut()}>⎋ Sair</button>
            </div>
          </>
        ) : (
          <>
            <div className="p-rail">
              <div className="p-rail-logo"><img className="p-mk" src="/aiko_marca.png" alt="AIKO" /></div>
              {MODULES.map((m) => (
                <button key={m.id} className={'p-rail-item' + (dived === m.id ? ' on' : '')} onClick={() => setDived(m.id)} title={m.label}>{m.icon}</button>
              ))}
              <div style={{ flex: 1 }} />
              <div className="p-avatar" style={{ width: 30, height: 30, fontSize: 12, marginBottom: 6 }}>{inicial}</div>
              <button className="p-rail-item" onClick={() => signOut()} title="Sair">⎋</button>
            </div>
            <div className="p-sec">
              <button className="p-sback" onClick={() => setDived(null)}><span>‹</span><b>{active?.label}</b></button>
              <div className="p-loja" style={{ margin: '0 10px 6px' }}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg><span>{lojaNome}</span></div>
              <nav className="p-sec-nav">
                {active?.items.map((k) => (
                  <button key={k} className={'p-navitem' + (tab === k ? ' on' : '')} onClick={() => go(k)}>{LABEL[k]}</button>
                ))}
              </nav>
            </div>
          </>
        )}
      </aside>

      <div className="p-main">
        <div className="p-topbar">
          <button className="p-hamb" onClick={() => setOpen(true)}>☰</button>
          <div className="p-th">
            <div className="p-title">{LABEL[tab]}</div>
            <div className="p-subtitle">{tab === 'receber' && modoReceb === 'confirma' ? 'Confira as notas que chegaram e confirme o recebimento. O Compras lança no estoque.' : DESC[tab]}</div>
          </div>
          {(!travada && lojas.length > 1) && (
            <select className="p-top-loja" value={lojaAtual} onChange={(e) => setLojaAtual(e.target.value)} aria-label="Loja">
              {lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          )}
          <div className="p-conn"><span className="p-dot" /> conectado</div>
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
