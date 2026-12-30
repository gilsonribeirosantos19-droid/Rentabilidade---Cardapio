import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useToastTipo } from '../lib/toast'
import { buildQrItems, EtqPrintArea, applyFormato, type LojaFull, type PrintData } from './etqLabel'
import './etiquetas.css'
import { PeriodoSelect } from '../components/PeriodoSelect'

type Row = {
  id: string; codigo: string; nome_snap: string; grupo_snap?: string | null; modo: string
  quantidade?: number | null; unidade?: string | null; loja_id?: string | null
  manipulacao_em: string; validade_em: string; val_original?: string | null
  lote?: string | null; marca_forn?: string | null; sif?: string | null; responsavel_nome?: string | null
  status: string; motivo_descarte?: string | null; baixado_em?: string | null; created_at?: string
}

const MODO_LABEL: Record<string, string> = {
  resfriado: 'Refrigerado', congelado: 'Congelado', ambiente: 'Temp. Ambiente',
  quente: 'Quente', descongelado: 'Descongelado', aberto: 'Aberto',
}
const fmtDT = (iso?: string | null) => iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Manaus', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'

function situacao(e: Row): { label: string; cls: string; bucket: string } {
  if (e.status === 'utilizada') return { label: 'Utilizada', cls: 'baixada', bucket: 'utilizada' }
  if (e.status === 'descartada') return { label: 'Descartada', cls: 'baixada', bucket: 'descartada' }
  if (e.status === 'cancelada') return { label: 'Cancelada', cls: 'baixada', bucket: 'cancelada' }
  const v = new Date(e.validade_em).getTime(), now = Date.now()
  if (v < now) return { label: 'Vencida', cls: 'vd', bucket: 'vd' }
  if (v < now + 24 * 3600_000) return { label: 'Vence em breve', cls: 'venc', bucket: 'venc' }
  return { label: 'OK', cls: 'ok', bucket: 'ok' }
}

export function EtiquetasLista({ lojaId }: { lojaId: string | null }) {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('etiquetas/lista')
  const canBaixa = podeEditar('etiquetas/baixa')
  const qc = useQueryClient()
  const { toast, showToast } = useToastTipo(2600)
  const [busca, setBusca] = useState('')
  const [fGrupo, setFGrupo] = useState('')
  const [fSit, setFSit] = useState('uso')   // padrão: só as que ainda estão em uso (baixadas ficam no histórico)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [baixando, setBaixando] = useState(false)
  const [fModo, setFModo] = useState('')
  const [fResp, setFResp] = useState('')
  const [printData, setPrintData] = useState<PrintData>(null)
  const [periodo, setPeriodo] = useState('30')   // dias de emissão ('' = todo o período)

  const { data: lista = [], isLoading } = useQuery({
    queryKey: ['etq-lista', tenantId, lojaId, periodo], enabled: !!tenantId,
    queryFn: () => fetchAll<Row>((f, t) => {
      let q = supabase.from('etiquetas').select('*').eq('tenant_id', tenantId)
      if (lojaId) q = q.eq('loja_id', lojaId)
      if (periodo) q = q.gte('created_at', new Date(Date.now() - Number(periodo) * 86400_000).toISOString())
      return q.order('created_at', { ascending: false }).order('id').range(f, t)
    }),
  })
  const { data: lojasFull = [] } = useQuery({ queryKey: ['etq-lojas-full', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('*').eq('tenant_id', tenantId); return (data ?? []) as LojaFull[] } })

  const gruposDistintos = useMemo(() => [...new Set(lista.map((r) => r.grupo_snap).filter(Boolean) as string[])].sort(), [lista])
  const respsDistintos = useMemo(() => [...new Set(lista.map((r) => r.responsavel_nome).filter(Boolean) as string[])].sort(), [lista])
  const modosDistintos = useMemo(() => [...new Set(lista.map((r) => r.modo).filter(Boolean))].sort(), [lista])

  const rows = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return lista.filter((r) => {
      if (lojaId && r.loja_id !== lojaId) return false
      if (q && !(`${r.codigo} ${r.nome_snap}`.toLowerCase().includes(q))) return false
      if (fGrupo && (r.grupo_snap || '') !== fGrupo) return false
      if (fModo && r.modo !== fModo) return false
      if (fResp && (r.responsavel_nome || '') !== fResp) return false
      if (fSit === 'uso' ? r.status !== 'ativa' : fSit && situacao(r).bucket !== fSit) return false
      return true
    })
  }, [lista, busca, fGrupo, fModo, fResp, fSit, lojaId])

  const vencidas = useMemo(() => rows.filter((r) => r.status === 'ativa' && situacao(r).bucket === 'vd'), [rows])
  const selVencidas = useMemo(() => vencidas.filter((r) => sel.has(r.id)), [vencidas, sel])
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const todasMarcadas = vencidas.length > 0 && vencidas.slice(0, 500).every((r) => sel.has(r.id))

  // baixa das vencidas = "Descartada (vencido)": sai da lista, mas fica no histórico e nos Relatórios
  async function baixarVencidas(alvo: Row[]) {
    if (!alvo.length || baixando) return
    if (!confirm(`Dar baixa em ${alvo.length} etiqueta(s) vencida(s)?

Elas saem desta lista como "Descartada – vencido" e continuam no histórico e nos Relatórios.`)) return
    setBaixando(true)
    let ok = 0; const erros: string[] = []
    for (let i = 0; i < alvo.length; i += 8) {
      const lote = alvo.slice(i, i + 8)
      const res = await Promise.all(lote.map((r) => supabase.rpc('baixar_etiqueta', { p_codigo: r.codigo, p_status: 'descartada', p_motivo: 'vencido' })))
      res.forEach((x, k) => { if (x.error) erros.push(`${lote[k].codigo}: ${x.error.message}`); else ok++ })
    }
    setBaixando(false); setSel(new Set())
    qc.invalidateQueries({ queryKey: ['etq-lista'] })
    if (erros.length) showToast(`${ok} baixada(s). ${erros.length} com erro: ${erros[0]}`, 'err')
    else showToast(`${ok} etiqueta(s) vencida(s) baixada(s) como descartadas.`, 'ok')
  }

  async function reimprimir(r: Row) {
    try {
      const loja = lojasFull.find((l) => l.id === r.loja_id) || null
      const items = await buildQrItems([r])
      setPrintData({ loja, items })
      await supabase.rpc('registrar_reimpressao', { p_etiqueta_id: r.id })
      setTimeout(() => { applyFormato(); window.print(); setTimeout(() => setPrintData(null), 500) }, 120)
    } catch (e) { showToast('Erro: ' + (e as Error).message, 'err') }
  }

  return (
    <div className="etq-screen">
      <div className="etq-head">
        <h1>Etiquetas emitidas</h1>
        <span className="sub">Todas as etiquetas geradas — filtre por grupo/situação e reimprima</span>
      </div>

      <div className="etq-toolbar">
        <div className="etq-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          <input placeholder="Buscar código ou produto..." value={busca} onChange={(e) => setBusca(e.target.value)} />
        </div>
        <div style={{ width: 190 }}><PeriodoSelect ariaLabel="Emitidas no período" value={periodo} onChange={setPeriodo} options={[{ value: '7', label: 'Últimos 7 dias' }, { value: '30', label: 'Últimos 30 dias' }, { value: '90', label: 'Últimos 90 dias' }, { value: '', label: 'Todos os períodos' }]} /></div>
        <select className="etq-sel" value={fGrupo} onChange={(e) => setFGrupo(e.target.value)}>
          <option value="">Todos os grupos</option>
          {gruposDistintos.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <select className="etq-sel" value={fModo} onChange={(e) => setFModo(e.target.value)}>
          <option value="">Todos os estados</option>
          {modosDistintos.map((m) => <option key={m} value={m}>{MODO_LABEL[m] || m}</option>)}
        </select>
        <select className="etq-sel" value={fResp} onChange={(e) => setFResp(e.target.value)}>
          <option value="">Todos responsáveis</option>
          {respsDistintos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <select className="etq-sel" value={fSit} onChange={(e) => setFSit(e.target.value)} style={{ minWidth: 160 }}>
          <option value="uso">Em uso (ativas e vencidas)</option>
          <option value="">Todas situações</option>
          <option value="ok">OK</option>
          <option value="venc">Vence em breve</option>
          <option value="vd">Vencida</option>
          <option value="utilizada">Utilizada</option>
          <option value="descartada">Descartada</option>
          <option value="cancelada">Cancelada</option>
        </select>
      </div>

      {canBaixa && vencidas.length > 0 && (
        <div className="etq-bulk">
          <span><b>{vencidas.length}</b> etiqueta(s) vencida(s) sem baixa{selVencidas.length ? <> · <b>{selVencidas.length}</b> marcada(s)</> : ''}</span>
          {selVencidas.length > 0 && <button className="etq-btn" disabled={baixando} onClick={() => baixarVencidas(selVencidas)}>Dar baixa nas marcadas ({selVencidas.length})</button>}
          <button className="etq-btn etq-btn-pri" disabled={baixando} onClick={() => baixarVencidas(vencidas)}>{baixando ? 'Dando baixa…' : `Dar baixa nas vencidas (${vencidas.length})`}</button>
        </div>
      )}

      <div className="etq-card">
        <table className="etq-tbl">
          <thead><tr>{canBaixa && <th style={{ width: 34 }}>{vencidas.length > 0 && <input type="checkbox" checked={todasMarcadas} onChange={() => setSel(todasMarcadas ? new Set() : new Set(vencidas.slice(0, 500).map((r) => r.id)))} title="Marcar todas as vencidas" aria-label="Marcar todas as vencidas" />}</th>}<th>Código</th><th>Produto</th><th>Grupo</th><th>Modo</th><th>Manipulação</th><th>Validade</th><th>Situação</th><th className="r">Ações</th></tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={canBaixa ? 9 : 8} className="etq-empty">Carregando…</td></tr>
              : rows.length === 0 ? <tr><td colSpan={canBaixa ? 9 : 8} className="etq-empty">{fSit === 'uso' ? 'Nenhuma etiqueta em uso. As baixadas estão em “Todas situações”.' : 'Nenhuma etiqueta encontrada.'}</td></tr>
              : rows.slice(0, 500).map((r) => {
                const s = situacao(r)
                return (
                  <tr key={r.id}>
                    {canBaixa && <td>{r.status === 'ativa' && s.bucket === 'vd' && <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Marcar ${r.codigo}`} />}</td>}
                    <td style={{ fontFamily: "'Roboto Condensed', monospace", fontWeight: 600 }}>{r.codigo}</td>
                    <td>{r.nome_snap}</td>
                    <td style={{ color: '#64748b', textTransform: 'lowercase' }}>{r.grupo_snap || '—'}</td>
                    <td style={{ color: '#64748b' }}>{MODO_LABEL[r.modo] || r.modo}</td>
                    <td style={{ color: '#64748b' }}>{fmtDT(r.manipulacao_em)}</td>
                    <td style={{ color: s.cls === 'vd' ? '#be123c' : s.cls === 'venc' ? '#b45309' : '#1e293b' }}>{fmtDT(r.validade_em)}</td>
                    <td><span className={'etq-sit ' + s.cls}>{s.label}</span></td>
                    <td className="r">{canEdit && r.status !== 'cancelada' && <button className="etq-btn etq-btn-sm" onClick={() => reimprimir(r)}>Reimprimir</button>}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
      <div className="etq-hint" style={{ marginTop: 10 }}>{rows.length} etiqueta(s){rows.length > 500 ? ' (mostrando as 500 mais recentes)' : ''}. Baixadas (utilizadas/descartadas) continuam no histórico: escolha “Todas situações” para vê-las.</div>

      <EtqPrintArea data={printData} />
      {toast && <div className={'etq-toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
