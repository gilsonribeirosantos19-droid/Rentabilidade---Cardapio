// Cabeçalho GLOBAL do ERP (padrão oficial — dono 08/12/2026). Um componente só para todas as telas:
// título/subtítulo vêm de headForKey (nav.ts); nenhuma tela cria cabeçalho próprio.
import { useContext, useState } from 'react'
import { VagaCabecalhoCtx } from '../lib/cabecalho'
import { Store, ChevronDown, Search, Check, Layers } from 'lucide-react'
import { headForKey } from './nav'
import { Ajuda } from './Ajuda'
import { Novidades } from './Novidades'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'

// telas com filtro de loja próprio (ou config do tenant) escondem o seletor global de unidade
const SEM_SELETOR_LOJA = ['pdv/importar', 'pdv/faturamento', 'pdv/vendas-dia', 'pdv/engenharia', 'pdv/abc', 'compras/sugestao', 'pcp/setores', 'pcp/itens-porc', 'pcp/calendario', 'pcp/atividades', 'gestao/dre', 'gestao/dre-orcamento', 'gestao/dre-plano', 'gestao/dre-lancamentos', 'gestao/fechamento', 'ajustes/recalcular', 'estoque/inventario',
  // telas sem efeito do seletor global (cadastros globais ou filtro próprio na vaga do cabeçalho) — varredura 15/12
  'fiscal/entradas', 'fiscal/excluidas', 'distribuicao/central', 'distribuicao/nova', 'distribuicao/romaneios', 'distribuicao/nfe',
  'compras/cotacao', 'compras/por-fornecedor', 'gestao/divergencias', 'fornecedores', 'produtos', 'estoque/rel-entradas',
  'etiquetas/prazos', 'etiquetas/baixa', 'etiquetas/config']

function roleLabel(raw: string) {
  const r = raw.toLowerCase()
  if (r.startsWith('admin')) return 'Administrador'
  if (r === 'gerente') return 'Gerente de loja'
  return r ? r[0].toUpperCase() + r.slice(1) : ''
}

export function GlobalHeader({ active, isAdmin, onOpenScreen }: { active: string; isAdmin: boolean; onOpenScreen: (key: string, label: string) => void }) {
  const { usuario, signOut } = useAuth()
  const { lojas, lojaId, setLojaId } = useLoja()
  const [userMenu, setUserMenu] = useState(false)
  const [lojaMenu, setLojaMenu] = useState(false)
  const { setEl: setVagaEl } = useContext(VagaCabecalhoCtx)
  const lojaNome = lojaId ? (lojas.find((l) => l.id === lojaId)?.nome || 'Todas as lojas') : 'Todas as lojas'
  const escolheLoja = (id: string) => { setLojaId(id || null); setLojaMenu(false) }
  const { title, sub } = headForKey(active)
  const roleTxt = roleLabel(usuario?.role || usuario?.perfil || '')
  const userNome = usuario?.nome?.trim().split(/\s+/)[0] || usuario?.email || '—'
  const mostraLoja = !SEM_SELETOR_LOJA.includes(active) && !active.startsWith('config/')

  return (
    <div className="topbar tb2">
      <div className="crumb">
        <div className="tb2-title"><b>{title}</b>{sub && <small>{sub}</small>}</div>
      </div>
      <div className="tr">
        {/* vaga: telas com filtro de loja próprio colocam o filtro aqui (mesma posição do seletor global) */}
        <div ref={setVagaEl} style={{ display: 'contents' }} />
        {mostraLoja && (
          <div style={{ position: 'relative' }}>
            <button className={'tb2-unit' + (lojaMenu ? ' on' : '')} title="Unidade operacional" aria-haspopup="listbox" aria-expanded={lojaMenu} onClick={() => setLojaMenu((o) => !o)}>
              <Store size={17} strokeWidth={1.75} aria-hidden />
              <span className="tb2-unit-t"><small>Unidade operacional</small><b>{lojaNome}</b></span>
              <ChevronDown size={15} strokeWidth={1.75} aria-hidden />
            </button>
            {lojaMenu && (
              <>
                <div onClick={() => setLojaMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
                <ul className="tb2-unit-pop" role="listbox" onKeyDown={(e) => { if (e.key === 'Escape') setLojaMenu(false) }}>
                  {[{ id: '', nome: 'Todas as lojas' }, ...lojas].map((l) => {
                    const sel = (lojaId ?? '') === l.id
                    return (
                      <li key={l.id || 'todas'} role="option" aria-selected={sel} className={sel ? 'sel' : undefined}
                        tabIndex={0} onClick={() => escolheLoja(l.id)} onKeyDown={(e) => { if (e.key === 'Enter') escolheLoja(l.id) }}>
                        {l.id ? <Store size={15} strokeWidth={1.75} aria-hidden /> : <Layers size={15} strokeWidth={1.75} aria-hidden />}
                        <span>{l.nome}</span>
                        {sel && <Check size={15} strokeWidth={2} aria-hidden className="ck" />}
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        )}
        <button className="cmdk-btn" title="Buscar e abrir uma tela (Ctrl+K)" onClick={() => window.dispatchEvent(new Event('aiko:busca-telas'))}>
          <Search size={17} strokeWidth={1.75} aria-hidden />
          <span>Buscar tela, relatório ou módulo…</span><kbd>Ctrl K</kbd>
        </button>
        <span className="tb2-sep" />
        <Ajuda onOpenCentral={() => onOpenScreen('ajuda', 'Central de Ajuda')} />
        <Novidades />
        <span className="tb2-sep" />
        <div style={{ position: 'relative' }}>
          <button className="tb2-user" onClick={() => setUserMenu((o) => !o)}>
            <span className="tb2-av">{userNome.slice(0, 1).toUpperCase()}</span>
            <span className="tb2-ut"><b>{userNome}</b>{roleTxt && <small>{roleTxt}</small>}</span>
            <ChevronDown size={15} strokeWidth={1.75} aria-hidden />
          </button>
          {userMenu && (
            <>
              <div onClick={() => setUserMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
              <div style={{ position: 'absolute', right: 0, top: 38, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 12px 30px rgba(15,39,68,.16)', minWidth: 200, zIndex: 50, overflow: 'hidden', padding: 4 }}>
                {isAdmin && <button onClick={() => { window.location.href = '/portal-lojas' }} onMouseEnter={(e) => (e.currentTarget.style.background = '#f1f5f9')} onMouseLeave={(e) => (e.currentTarget.style.background = 'none')} style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left', background: 'none', border: 'none', borderRadius: 7, padding: '10px 12px', font: 'inherit', fontSize: 13, fontWeight: 600, color: '#334155', cursor: 'pointer' }}>🏬 Portal das Lojas</button>}
                <button onClick={() => signOut()} onMouseEnter={(e) => (e.currentTarget.style.background = '#fef2f2')} onMouseLeave={(e) => (e.currentTarget.style.background = 'none')} style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left', background: 'none', border: 'none', borderRadius: 7, padding: '10px 12px', font: 'inherit', fontSize: 13, fontWeight: 600, color: 'var(--red)', cursor: 'pointer' }}>⎋ Sair</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
