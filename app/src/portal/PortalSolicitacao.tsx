import { useMemo, useState, useEffect } from 'react'
import { useToastErr } from '../lib/toast'
import type { CSSProperties } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { usePortalLoja } from './portalLoja'
import { num } from '../lib/format'
import { NumInput } from '../components/NumInput'
import { QTD_ESTRITA } from '../lib/qtd'
import { hojeStr, inicioDiaUtc, inicioDiaSeguinteUtc, diaLocal } from '../lib/date'
import { PeriodoSelect } from '../components/PeriodoSelect'

// Portal › Solicitação de Compra — o gerente seleciona insumos por grupo,
// informa quantidades e envia a solicitação para Compras. Fiel ao loja.html.

type Embalagem = { nome: string; un?: string; qtd?: number; ver?: boolean; padrao?: boolean; base?: boolean }
type Insumo = { id: string; nome?: string; categoria?: string; codigo_interno?: number; preco_compra?: number; unidade_medida?: string; unidade_compra?: string; embalagens?: Embalagem[] }
type Grupo = { id: string; nome?: string; ativo?: boolean }
type GI = { grupo_id: string; insumo_id: string }
type Saldo = { insumo_id: string; quantidade?: number }
type PedidoMin = { id: string; status?: string; data_pedido?: string; created_at?: string; observacao?: string | null; data_entrega_prevista?: string | null; itens_pedido?: { count: number }[] }
type ItemPed = { id: string; insumo_id: string; quantidade?: number; unidade?: string }
type LojaFull = { nome?: string; razao_social?: string; cnpj?: string; endereco?: string }
const esc = (s: string) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string))

// embalagens de compra que a gerente escolhe — POR EXTENSO. Sem grama/ml (não se compra assim).
const UNID_LABEL: Record<string, string> = { un: 'Unidade', kg: 'Quilograma', litro: 'Litro', l: 'Litro', pct: 'Pacote', cx: 'Caixa', fardo: 'Fardo', fd: 'Fardo', bd: 'Bandeja', sc: 'Saco', g: 'Grama', ml: 'Mililitro' }
const UNID_OPTS = ['un', 'kg', 'litro', 'pct', 'cx', 'fardo', 'bd', 'sc']
const unidLabel = (u?: string) => UNID_LABEL[(u || '').toLowerCase()] || (u || '')
// inclui o valor atual mesmo que não esteja na lista (ex.: item antigo salvo em 'g') pra não sumir
const unidOpts = (cur?: string) => (cur && !UNID_OPTS.includes(cur) ? [cur, ...UNID_OPTS] : UNID_OPTS)
// embalagens que a gerente pode pedir NESTE item (as marcadas "aparece pro gerente")
const embList = (i?: Insumo) => (i?.embalagens || []).filter((e) => e.ver && (e.nome || '').trim())
// padrão do item: a embalagem ⭐ (ou a 1ª visível); se não configurou, a unidade de estoque
const defUn = (i?: Insumo) => { const embs = embList(i); if (embs.length) return (embs.find((e) => e.padrao) || embs[0]).nome; return i?.unidade_medida || i?.unidade_compra || 'un' }
// opções do seletor: as embalagens do item (por nome) OU a lista genérica por extenso
const optsDe = (i: Insumo | undefined, cur?: string): { value: string; label: string }[] => {
  const embs = embList(i)
  if (embs.length) {
    const list = embs.map((e) => ({ value: e.nome, label: e.nome }))
    if (cur && !list.some((o) => o.value === cur)) list.unshift({ value: cur, label: unidLabel(cur) }) // item antigo salvo em outra unidade — não some
    return list
  }
  return unidOpts(cur).map((x) => ({ value: x, label: unidLabel(x) }))
}
const brl = (v: number) => 'R$ ' + v.toFixed(2).replace('.', ',')
// arruma o texto digitado pra 3 casas ao sair do campo (1 -> 1,000); vazio/zero fica como está
const hoje7 = () => new Date(Date.now() + 7 * 86400000).toLocaleDateString('en-CA')
const pad2 = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
// range de um mês: offset 0 = mês atual, -1 = mês anterior
const mesRange = (offset: number) => { const n = new Date(); return { de: ymd(new Date(n.getFullYear(), n.getMonth() + offset, 1)), ate: ymd(new Date(n.getFullYear(), n.getMonth() + offset + 1, 0)) } }
const fmtCod = (c?: number) => (c != null ? String(c).padStart(6, '0') : '—')
const EMB: Record<string, string> = { kg: 'QUILOGRAMA', g: 'GRAMA', l: 'LITRO', litro: 'LITRO', ml: 'MILILITRO', un: 'UNIDADE', unid: 'UNIDADE', cx: 'CAIXA', pct: 'PACOTE', fd: 'FARDO', fardo: 'FARDO' }
const embalagem = (i?: { unidade_compra?: string; unidade_medida?: string }) => { const u = (i?.unidade_compra || i?.unidade_medida || '').toLowerCase().trim(); return EMB[u] || (u ? u.toUpperCase() : '—') }

export function PortalSolicitacao() {
  const { tenantId, usuario } = useAuth()
  const { lojaAtual: lojaId } = usePortalLoja()
  const qc = useQueryClient()

  const [busca, setBusca] = useState(''); const [filGrupo, setFilGrupo] = useState('')
  const [qty, setQty] = useState<Record<string, string>>({})
  const [probQ, setProbQ] = useState<Record<string, string | null>>({})   // qtd ambígua/inválida (números estritos) → bloqueia o envio
  const [un, setUn] = useState<Record<string, string>>({})
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [colapso, setColapso] = useState<Set<string>>(new Set())
  const [sheet, setSheet] = useState(false)
  const [aba, setAba] = useState<'nova' | 'minhas'>('nova')
  const [verPed, setVerPed] = useState<PedidoMin | null>(null)
  // filtro da lista "Minhas solicitações" — vai pro SERVIDOR (acha qualquer data, não só as carregadas)
  // abre já em "Aguardando" + "mês atual" (evita lista gigante); presets de período trocam De/Até
  const [fStatus, setFStatus] = useState('solicitado')
  const [fPeriodo, setFPeriodo] = useState('atual')
  const [fDe, setFDe] = useState(() => mesRange(0).de)
  const [fAte, setFAte] = useState(() => mesRange(0).ate)
  const aplicarPeriodo = (p: string) => {
    setFPeriodo(p)
    if (p === 'atual') { const r = mesRange(0); setFDe(r.de); setFAte(r.ate) }
    else if (p === 'anterior') { const r = mesRange(-1); setFDe(r.de); setFAte(r.ate) }
    else if (p === 'tudo') { setFDe(''); setFAte('') }
    // 'custom' mantém o que o usuário digitar em De/Até
  }
  const [entrega, setEntrega] = useState(hoje7()); const [obs, setObs] = useState('')
  const { toast, setToast, showToast } = useToastErr(3000, 6000)

  const { data: insumos = [] } = useQuery({ queryKey: ['psol-insumos', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('insumos').select('id,nome,categoria,codigo_interno,preco_compra,unidade_medida,unidade_compra,embalagens').eq('tenant_id', tenantId).eq('ativo', true); return (data ?? []) as Insumo[] } })
  const { data: grupos = [] } = useQuery({ queryKey: ['psol-grupos', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('grupos_compra').select('id,nome,ativo').eq('tenant_id', tenantId).eq('ativo', true).order('nome'); return (data ?? []) as Grupo[] } })
  const { data: gci = [] } = useQuery({ queryKey: ['psol-gci', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('grupos_compra_itens').select('grupo_id,insumo_id').eq('tenant_id', tenantId); return (data ?? []) as GI[] } })
  const { data: saldos = [] } = useQuery({ queryKey: ['psol-saldos', tenantId, lojaId], enabled: !!tenantId && !!lojaId, queryFn: async () => { const { data } = await supabase.from('saldo_estoque').select('insumo_id,quantidade').eq('tenant_id', tenantId).eq('loja_id', lojaId!); return (data ?? []) as Saldo[] } })
  // solicitações já enviadas por esta loja (histórico) — filtro Status/período aplicado NO SERVIDOR
  const { data: minhas = [] } = useQuery({
    queryKey: ['psol-minhas', tenantId, lojaId, fStatus, fDe, fAte], enabled: !!tenantId && !!lojaId,
    queryFn: async () => {
      let q = supabase.from('pedidos_compra').select('id,status,data_pedido,created_at,observacao,data_entrega_prevista,itens_pedido(count)').eq('tenant_id', tenantId).eq('loja_id', lojaId!)
      if (fStatus) q = q.eq('status', fStatus)
      if (fDe) q = q.gte('created_at', inicioDiaUtc(fDe))
      if (fAte) q = q.lt('created_at', inicioDiaSeguinteUtc(fAte))
      const { data } = await q.order('created_at', { ascending: false }).limit(200)
      return (data ?? []) as PedidoMin[]
    },
  })
  // total real (sem filtro) — mantém o número certo na aba mesmo com filtro ativo
  const { data: minhasTotal = 0 } = useQuery({ queryKey: ['psol-minhas-total', tenantId, lojaId], enabled: !!tenantId && !!lojaId, queryFn: async () => { const { count } = await supabase.from('pedidos_compra').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('loja_id', lojaId!); return count ?? 0 } })
  const { data: loja = null } = useQuery({ queryKey: ['psol-loja', tenantId, lojaId], enabled: !!tenantId && !!lojaId, queryFn: async () => { const { data } = await supabase.from('lojas').select('*').eq('id', lojaId!).single(); return (data ?? null) as LojaFull | null } })

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const saldoMap = useMemo(() => Object.fromEntries(saldos.map((s) => [s.insumo_id, s.quantidade])) as Record<string, number>, [saldos])
  const gruposItens = useMemo(() => { const m: Record<string, string[]> = {}; gci.forEach((g) => { if (insMap[g.insumo_id]) (m[g.grupo_id] ||= []).push(g.insumo_id) }); return m }, [gci, insMap])

  const [buscado, setBuscado] = useState<{ grupo: string; busca: string } | null>(null)
  const buscar = () => setBuscado({ grupo: filGrupo, busca })
  const resultado = useMemo(() => {
    if (!buscado) return []
    const b = buscado.busca.toLowerCase().trim()
    const gs = grupos.filter((g) => (gruposItens[g.id] || []).length && (!buscado.grupo || g.id === buscado.grupo))
    return gs.map((g) => { let itens = (gruposItens[g.id] || []).map((id) => insMap[id]).filter(Boolean) as Insumo[]; if (b) itens = itens.filter((i) => (i.nome || '').toLowerCase().includes(b) || (i.categoria || '').toLowerCase().includes(b)); return { g, itens } }).filter((x) => x.itens.length)
  }, [buscado, grupos, gruposItens, insMap])

  const toggle = (id: string, on: boolean) => {
    setSel((s) => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n })
    setProbQ((p) => (p[id] ? { ...p, [id]: null } : p))   // campo remonta limpo: descarta problema antigo
    if (on) { setQty((q) => (q[id] ? q : { ...q, [id]: '1' })); setUn((u) => (u[id] ? u : { ...u, [id]: defUn(insMap[id]) })) }
  }
  // NÃO mexer na seleção ao editar a quantidade — senão limpar o campo remove a linha.
  // Quantidade vazia/zero é barrada no envio (ver enviarMut).
  const onQty = (id: string, v: string) => { setQty((q) => ({ ...q, [id]: v })); setUn((u) => (u[id] ? u : { ...u, [id]: defUn(insMap[id]) })) }

  const selIds = [...sel]
  const nSel = selIds.length
  const totalEst = selIds.reduce((a, id) => a + (insMap[id]?.preco_compra || 0) * num(qty[id]), 0)
  const kgTotal = selIds.reduce((a, id) => a + num(qty[id]), 0)

  const enviarMut = useMutation({
    mutationFn: async () => {
      if (!lojaId) throw new Error('Loja não associada ao seu perfil.')
      for (const id of selIds) if (probQ[id]) throw new Error(`${insMap[id]?.nome || 'Item'}: ${probQ[id]}`)
      for (const id of selIds) if (num(qty[id]) <= 0) throw new Error('Informe a quantidade de todos os itens.')
      if (!selIds.length) throw new Error('Selecione ao menos um item.')
      const { data: ped, error } = await supabase.from('pedidos_compra').insert({ tenant_id: tenantId, loja_id: lojaId, fornecedor_id: null, status: 'solicitado', data_pedido: hojeStr(), data_entrega_prevista: entrega || null, observacao: obs.trim() || null, solicitante_id: usuario?.id || null }).select('id').single()
      if (error) throw error
      const pedId = (ped as { id: string }).id
      const rows = selIds.map((id) => ({ pedido_id: pedId, insumo_id: id, quantidade: num(qty[id]), unidade: un[id] || defUn(insMap[id]), preco_unitario: null }))
      const { error: e2 } = await supabase.from('itens_pedido').insert(rows); if (e2) throw e2
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['psol-minhas'] }); qc.invalidateQueries({ queryKey: ['psol-minhas-total'] }); setSel(new Set()); setQty({}); setUn({}); setSheet(false); setAba('minhas'); showToast('Solicitação enviada com sucesso!') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })

  const fmtV = (v?: number) => (v != null ? v.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : '0,000')

  return (
    <div style={{ paddingBottom: nSel > 0 ? 70 : 0 }}>
      <div className="p-ttl">Solicitação de Compra</div>
      <div className="p-sub">Selecione os itens por grupo, informe as quantidades e envie para Compras.</div>

      <div className="p-subtabs">
        <button className={'p-subtab' + (aba === 'nova' ? ' on' : '')} onClick={() => setAba('nova')}>Nova solicitação</button>
        <button className={'p-subtab' + (aba === 'minhas' ? ' on' : '')} onClick={() => setAba('minhas')}>Minhas solicitações{minhasTotal ? ` (${minhasTotal})` : ''}</button>
      </div>

      {aba === 'minhas' && <MinhasSolicitacoes lista={minhas} total={minhasTotal} onVer={setVerPed} fStatus={fStatus} setFStatus={setFStatus} fPeriodo={fPeriodo} aplicarPeriodo={aplicarPeriodo} setFPeriodo={setFPeriodo} fDe={fDe} setFDe={setFDe} fAte={fAte} setFAte={setFAte} />}

      {aba === 'nova' && <>
      <div className="pf-bar" style={{ position: 'sticky', top: 0, zIndex: 5 }}>
        <input className="p-field" style={{ flex: 1, minWidth: 200 }} placeholder="Buscar item, categoria ou código…" value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') buscar() }} />
        <select className="p-field" value={filGrupo} onChange={(e) => setFilGrupo(e.target.value)}><option value="">Todos os grupos</option>{grupos.filter((g) => (gruposItens[g.id] || []).length).map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select>
        <button className="p-btn p-btn-pri" onClick={buscar}>Buscar</button>
      </div>

      {!buscado ? <div className="p-card"><div className="p-empty">Selecione um grupo e clique em <b>Buscar</b> para ver os itens.</div></div>
        : resultado.length === 0 ? <div className="p-card"><div className="p-empty">Nenhum item encontrado.</div></div>
        : resultado.map(({ g, itens }) => {
          const aberto = !colapso.has(g.id)
          return (
            <div className="p-card" key={g.id} style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 14px', cursor: 'pointer', background: '#f8fafc' }} onClick={() => setColapso((c) => { const n = new Set(c); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n })}>
                <span style={{ fontWeight: 700, fontSize: 13.5 }}>{g.nome}</span>
                <span style={{ color: '#94a3b8', fontSize: 12 }}>{itens.length} itens</span>
                <span style={{ marginLeft: 'auto', color: '#94a3b8', transform: aberto ? 'none' : 'rotate(-90deg)', transition: '.15s' }}>▾</span>
              </div>
              {aberto && (
                <table className="p-tbl psol-grade">
                  <thead><tr><th style={{ width: 36 }}></th><th className="col-hide-mob">Código</th><th>Item</th><th>Embalagem</th><th className="col-hide-mob">Estoque atual</th><th className="col-hide-mob">Estoque mínimo</th></tr></thead>
                  <tbody>
                    {itens.map((ins) => {
                      const atual = saldoMap[ins.id]
                      return (
                        <tr key={ins.id} style={{ background: sel.has(ins.id) ? '#fff7ed' : undefined }}>
                          <td className="c"><input type="checkbox" style={{ width: 16, height: 16, accentColor: '#f97316' }} checked={sel.has(ins.id)} onChange={(e) => toggle(ins.id, e.target.checked)} /></td>
                          <td className="mono col-hide-mob" style={{ fontSize: 11, color: '#64748b' }}>{fmtCod(ins.codigo_interno)}</td>
                          <td>{ins.nome}</td>
                          <td style={{ fontSize: 12, color: '#475569' }}>{embalagem(ins)}</td>
                          <td className="col-hide-mob" style={{ color: '#64748b' }}>{fmtV(atual)}</td>
                          <td className="col-hide-mob" style={{ color: '#64748b' }}>0,000</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )
        })}
      </>}

      {/* barra inferior */}
      {nSel > 0 && aba === 'nova' && (
        <div className="psol-selbar" style={{ position: 'fixed', bottom: 0, left: 220, right: 0, background: '#fff', borderTop: '1px solid #e2e8f0', padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 16, zIndex: 40, boxShadow: '0 -4px 16px rgba(0,0,0,.06)' }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>🛒 {nSel} {nSel === 1 ? 'item selecionado' : 'itens selecionados'}</span>
          <span className="col-hide-mob" style={{ fontSize: 12.5, color: '#64748b' }}>{kgTotal.toFixed(1)} kg no total</span>
          <span className="col-hide-mob" style={{ fontSize: 13, color: '#64748b' }}>Total estimado: <b style={{ color: '#0f172a' }}>{brl(totalEst)}</b></span>
          <button className="p-btn p-btn-pri" style={{ marginLeft: 'auto' }} onClick={() => { setEntrega(hoje7()); setObs(''); setSheet(true) }}>Continuar →</button>
        </div>
      )}

      {/* sheet finalizar */}
      {sheet && (
        <div className="p-ov" onClick={(e) => { if (e.target === e.currentTarget) setSheet(false) }}>
          <div className="p-modal">
            <div className="mh"><h2>Finalizar solicitação</h2><button className="p-mx" onClick={() => setSheet(false)}>✕</button></div>
            <div className="mb">
              <table className="p-tbl">
                <thead><tr><th>Item</th><th>Atual</th><th className="col-hide-mob">Mínimo</th><th>Sugestão</th><th className="r">Quantidade *</th><th>Embalagem</th></tr></thead>
                <tbody>
                  {selIds.map((id) => { const ins = insMap[id]; const u = defUn(ins); return (
                    <tr key={id}>
                      <td>{ins?.nome || id}</td>
                      <td style={{ color: '#64748b' }}>{fmtV(saldoMap[id])}</td>
                      <td className="col-hide-mob" style={{ color: '#64748b' }}>—</td>
                      <td style={{ color: '#64748b' }}>—</td>
                      <td className="r"><NumInput step="0.001" estrito={QTD_ESTRITA} eco={false} onProblema={(m) => setProbQ((p) => ({ ...p, [id]: m }))} value={qty[id] ?? ''} onChange={(e) => onQty(id, e.target.value)} style={{ width: 96, height: 30, border: '1px solid #cbd5e1', borderRadius: 6, textAlign: 'right', padding: '0 10px', fontFamily: 'var(--font-num)', fontSize: 13.5, color: '#0f172a', background: '#fff' }} /></td>
                      <td><select value={un[id] || u} onChange={(e) => setUn((uu) => ({ ...uu, [id]: e.target.value }))} style={{ height: 24, border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12 }}>{optsDe(ins, un[id] || u).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></td>
                    </tr>
                  ) })}
                </tbody>
              </table>
              <div style={{ display: 'flex', gap: 14, marginTop: 14, flexWrap: 'wrap' }}>
                <div className="pf-fld"><label>Entrega prevista</label><input type="date" className="p-field" value={entrega} onChange={(e) => setEntrega(e.target.value)} /></div>
                <div className="pf-fld" style={{ flex: 1, minWidth: 220 }}><label>Observação</label><input className="p-field" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="(opcional)" /></div>
              </div>
            </div>
            <div className="mf" style={{ justifyContent: 'flex-end' }}>
              <button className="p-btn" onClick={() => setSheet(false)}>Voltar</button>
              <button className="p-btn p-btn-pri" disabled={enviarMut.isPending} onClick={() => enviarMut.mutate()}>{enviarMut.isPending ? 'Enviando…' : 'Enviar Solicitação'}</button>
            </div>
          </div>
        </div>
      )}

      {verPed && <VerEditarSolic pedido={verPed} insMap={insMap} loja={loja} onClose={() => setVerPed(null)} onSaved={() => { qc.invalidateQueries({ queryKey: ['psol-minhas'] }); setVerPed(null); showToast('Solicitação atualizada!') }} />}

      {toast && <div className={'p-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  )
}

// ── Lista "Minhas solicitações" ──
function MinhasSolicitacoes({ lista, total, onVer, fStatus, setFStatus, fPeriodo, aplicarPeriodo, setFPeriodo, fDe, setFDe, fAte, setFAte }: { lista: PedidoMin[]; total: number; onVer: (p: PedidoMin) => void; fStatus: string; setFStatus: (v: string) => void; fPeriodo: string; aplicarPeriodo: (v: string) => void; setFPeriodo: (v: string) => void; fDe: string; setFDe: (v: string) => void; fAte: string; setFAte: (v: string) => void }) {
  const ST: Record<string, { l: string; c: string; b: string }> = { solicitado: { l: 'Aguardando', c: '#92400e', b: '#fef3c7' }, processado: { l: 'Processado', c: '#166534', b: '#dcfce7' }, cancelado: { l: 'Cancelado', c: '#991b1b', b: '#fee2e2' } }
  const lblSt: CSSProperties = { fontSize: 11, fontWeight: 600, color: '#64748b', marginLeft: 2, marginBottom: 2 }
  const fieldSt: CSSProperties = { height: 38, minWidth: 150, border: '1px solid #cbd5e1', borderRadius: 8, padding: '0 12px', fontSize: 13, fontFamily: 'inherit', background: '#fff', color: '#0f172a' }
  if (!total) return <div className="p-card"><div className="p-empty">Você ainda não enviou nenhuma solicitação.</div></div>
  return (
    <div className="p-card">
      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-end', flexWrap: 'wrap', margin: '8px 0 22px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}><label style={lblSt}>Status</label>
          <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} style={fieldSt}><option value="">Todas</option><option value="solicitado">Aguardando</option><option value="processado">Processado</option><option value="cancelado">Cancelado</option></select>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}><label style={lblSt}>Período</label>
          <PeriodoSelect className="psel-portal" value={fPeriodo} onChange={aplicarPeriodo} options={[{ value: 'atual', label: 'Mês atual' }, { value: 'anterior', label: 'Mês anterior' }, { value: 'custom', label: 'Personalizado' }, { value: 'tudo', label: 'Todos os períodos' }]} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}><label style={lblSt}>De</label><input type="date" value={fDe} onChange={(e) => { setFDe(e.target.value); setFPeriodo('custom') }} style={fieldSt} /></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}><label style={lblSt}>Até</label><input type="date" value={fAte} onChange={(e) => { setFAte(e.target.value); setFPeriodo('custom') }} style={fieldSt} /></div>
        <span style={{ marginLeft: 'auto', alignSelf: 'center', color: '#94a3b8', fontSize: 12 }}>{lista.length} de {total}</span>
      </div>
      {!lista.length ? <div className="p-empty">Nenhuma solicitação com esse filtro.</div> : (
      <table className="p-tbl">
        <thead><tr><th>Data</th><th>Itens</th><th>Status</th><th>Observação</th><th></th></tr></thead>
        <tbody>
          {lista.map((p) => {
            const st = ST[p.status || ''] || { l: p.status || '—', c: '#475569', b: '#f1f5f9' }
            const n = p.itens_pedido?.[0]?.count ?? 0
            const dt = diaLocal(p.created_at || p.data_pedido || '')
            return (
              <tr key={p.id}>
                <td className="mono" style={{ fontSize: 12 }}>{dt ? new Date(dt + 'T12:00:00').toLocaleDateString('pt-BR') : '—'}</td>
                <td>{n}</td>
                <td><span style={{ background: st.b, color: st.c, fontWeight: 700, fontSize: 11, padding: '2px 8px', borderRadius: 20 }}>{st.l}</span></td>
                <td style={{ color: '#64748b', fontSize: 12 }}>{p.observacao || '—'}</td>
                <td className="r"><button className="p-btn" onClick={() => onVer(p)}>{p.status === 'solicitado' ? 'Ver / Editar' : 'Ver'}</button></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      )}
    </div>
  )
}

// ── Modal Ver / Editar uma solicitação (edita só se status = solicitado/Aguardando) ──
function VerEditarSolic({ pedido, insMap, loja, onClose, onSaved }: { pedido: PedidoMin; insMap: Record<string, Insumo>; loja: LojaFull | null; onClose: () => void; onSaved: () => void }) {
  const editavel = pedido.status === 'solicitado'
  const [itens, setItens] = useState<{ id: string; insumo_id: string; qtd: string; un: string }[]>([])
  const [orig, setOrig] = useState<string[]>([])
  const [obs, setObs] = useState(pedido.observacao || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [probQ, setProbQ] = useState<Record<string, string | null>>({})   // qtd ambígua/inválida → bloqueia (vazio por engano apagaria o item)
  useEffect(() => {
    let alive = true
    ;(async () => {
      const { data } = await supabase.from('itens_pedido').select('id,insumo_id,quantidade,unidade').eq('pedido_id', pedido.id)
      if (!alive) return
      const rows = (data ?? []) as ItemPed[]
      setItens(rows.map((r) => ({ id: r.id, insumo_id: r.insumo_id, qtd: String(r.quantidade ?? 0), un: r.unidade || 'un' })))
      setOrig(rows.map((r) => r.id))
    })()
    return () => { alive = false }
  }, [pedido.id])

  // preço da ÚLTIMA COMPRA (nota): custo_unitario da entrada mais recente com quantidade>0 (exclui ajuste de custo médio)
  const { tenantId } = useAuth()
  const insIds = useMemo(() => [...new Set(itens.map((x) => x.insumo_id))], [itens])
  const { data: lastPreco = {} } = useQuery({
    queryKey: ['psol-lastpreco', tenantId, insIds.join(',')], enabled: !!tenantId && insIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('entradas_estoque_vivas').select('insumo_id,custo_unitario,criado_em').eq('tenant_id', tenantId).in('insumo_id', insIds).gt('quantidade', 0).gt('custo_unitario', 0).order('criado_em', { ascending: false })
      const m: Record<string, number> = {}
      ;(data ?? []).forEach((r) => { const row = r as { insumo_id: string; custo_unitario: number }; if (m[row.insumo_id] == null) m[row.insumo_id] = row.custo_unitario })
      return m
    },
  })

  const salvar = async () => {
    setErr('')
    const ruim = itens.find((x) => probQ[x.id])
    if (ruim) { setErr(`${insMap[ruim.insumo_id]?.nome || 'Item'}: ${probQ[ruim.id]}`); return }
    const val = itens.filter((x) => num(x.qtd) > 0)
    if (!val.length) { setErr('Deixe ao menos 1 item com quantidade maior que zero.'); return }
    setBusy(true)
    try {
      // apaga o que saiu da lista OU teve a quantidade zerada (val = só itens com qtd > 0)
      const removed = orig.filter((id) => !val.some((x) => x.id === id))
      if (removed.length) { const { error } = await supabase.from('itens_pedido').delete().in('id', removed); if (error) throw error }
      for (const it of val) { const { error } = await supabase.from('itens_pedido').update({ quantidade: num(it.qtd), unidade: it.un }).eq('id', it.id); if (error) throw error }
      const { error: e2 } = await supabase.from('pedidos_compra').update({ observacao: obs.trim() || null }).eq('id', pedido.id); if (e2) throw e2
      onSaved()
    } catch (e) { setErr('Erro: ' + (e as Error).message) } finally { setBusy(false) }
  }
  const pdf = () => imprimirSolicitacao(pedido, itens.filter((x) => num(x.qtd) > 0).map((x) => ({ cod: fmtCod(insMap[x.insumo_id]?.codigo_interno), nome: insMap[x.insumo_id]?.nome || x.insumo_id, emb: unidLabel(x.un), qtd: num(x.qtd), preco: lastPreco[x.insumo_id] ?? insMap[x.insumo_id]?.preco_compra, precoUn: insMap[x.insumo_id]?.unidade_medida })), loja, obs)

  return (
    <div className="p-ov" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="p-modal">
        <div className="mh"><h2>Solicitação {editavel ? '— editar' : '(processada)'}</h2><button className="p-mx" onClick={onClose}>✕</button></div>
        <div className="mb">
          {!editavel && <div style={{ background: '#fef3c7', color: '#92400e', padding: '8px 12px', borderRadius: 8, fontSize: 12.5, marginBottom: 10 }}>Este pedido já foi <b>processado</b> por Compras — só pode ser visualizado.</div>}
          <table className="p-tbl p-tbl-doc">
            <thead><tr><th>Código</th><th>Item</th><th>Embalagem</th><th className="r">Quantidade</th><th className="r">Último Preço</th>{editavel && <th></th>}</tr></thead>
            <tbody>
              {itens.map((it) => {
                const p = lastPreco[it.insumo_id] ?? insMap[it.insumo_id]?.preco_compra
                return (
                <tr key={it.id}>
                  <td className="mono" style={{ fontSize: 11, color: '#64748b' }}>{fmtCod(insMap[it.insumo_id]?.codigo_interno)}</td>
                  <td>{insMap[it.insumo_id]?.nome || it.insumo_id}</td>
                  <td>{editavel
                    ? <select value={it.un} onChange={(e) => setItens((a) => a.map((x) => x.id === it.id ? { ...x, un: e.target.value } : x))} style={{ height: 26, border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12 }}>{optsDe(insMap[it.insumo_id], it.un).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                    : unidLabel(it.un)}</td>
                  <td className="r">{editavel
                    ? <NumInput step="0.001" estrito={QTD_ESTRITA} eco={false} onProblema={(m) => setProbQ((p) => ({ ...p, [it.id]: m }))} value={it.qtd} onChange={(e) => setItens((a) => a.map((x) => x.id === it.id ? { ...x, qtd: e.target.value } : x))} style={{ width: 90, height: 30, border: '1px solid #cbd5e1', borderRadius: 6, textAlign: 'right', padding: '0 10px', fontFamily: 'var(--font-num)', fontSize: 13.5 }} />
                    : <span className="mono">{num(it.qtd).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</span>}</td>
                  <td className="r">{p != null && p > 0 ? <span className="mono">{brl(p)} <span style={{ color: '#94a3b8', fontSize: 11 }}>/{shortUn(insMap[it.insumo_id]?.unidade_medida)}</span></span> : <span style={{ color: '#94a3b8' }}>—</span>}</td>
                  {editavel && <td className="r"><button className="p-btn" title="Remover item" onClick={() => setItens((a) => a.filter((x) => x.id !== it.id))}>🗑</button></td>}
                </tr>
              )})}
              {!itens.length && <tr><td colSpan={editavel ? 6 : 5} className="p-empty">Sem itens.</td></tr>}
            </tbody>
          </table>
          <div className="pf-fld" style={{ marginTop: 12 }}><label>Observação</label><input className="p-field" value={obs} disabled={!editavel} onChange={(e) => setObs(e.target.value)} placeholder="(opcional)" /></div>
          {err && <div style={{ color: '#b91c1c', fontSize: 12.5, marginTop: 8 }}>{err}</div>}
        </div>
        <div className="mf" style={{ justifyContent: 'space-between' }}>
          <button className="p-btn" onClick={pdf}>🖨️ PDF / Imprimir</button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="p-btn" onClick={onClose}>Fechar</button>
            {editavel && <button className="p-btn p-btn-pri" disabled={busy} onClick={salvar}>{busy ? 'Salvando…' : 'Salvar alterações'}</button>}
          </div>
        </div>
      </div>
    </div>
  )
}

// PDF/impressão de UMA solicitação — abre a folha com botão manual (não trava)
// unidade curta pro preço (R$/kg, R$/L…) — deixa claro que o preço é por unidade de estoque, não por embalagem
const shortUn = (u?: string) => { const k = (u || '').toLowerCase().trim(); const m: Record<string, string> = { kg: 'kg', quilograma: 'kg', kilograma: 'kg', g: 'g', grama: 'g', litro: 'L', l: 'L', lt: 'L', ml: 'ml', un: 'un', unidade: 'un', und: 'un' }; return m[k] || k || 'un' }
function imprimirSolicitacao(pedido: PedidoMin, itens: { cod: string; nome: string; emb: string; qtd: number; preco?: number; precoUn?: string }[], loja: LojaFull | null, obs: string) {
  const dt = diaLocal(pedido.created_at || pedido.data_pedido || '') || hojeStr()
  const data = new Date(dt + 'T12:00:00').toLocaleDateString('pt-BR')
  const stLbl: Record<string, string> = { solicitado: 'Aguardando', processado: 'Processado', cancelado: 'Cancelado' }
  const nomeLoja = loja?.nome || '—', razao = loja?.razao_social || '', cnpj = loja?.cnpj || '', ende = loja?.endereco || ''
  const situacao = pedido.status ? (stLbl[pedido.status] || pedido.status) : ''
  const linhas = itens.map((it) => `<tr><td class="c">${esc(it.cod)}</td><td>${esc(it.nome)}</td><td>${esc(it.emb)}</td><td class="q">${it.qtd.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</td><td class="p">${it.preco != null && it.preco > 0 ? brl(it.preco) + ' <span class="pu">/' + esc(shortUn(it.precoUn)) + '</span>' : '—'}</td></tr>`).join('')
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Solicitação — ${esc(nomeLoja)} — ${data}</title><style>
    @page{size:A4 landscape;margin:10mm}
    *{box-sizing:border-box;margin:0;padding:0;font-family:Arial,Helvetica,sans-serif}body{background:#fff;color:#0f172a;padding:24px;max-width:1000px;margin:0 auto}
    .toolbar{position:sticky;top:0;background:#0f2a52;padding:12px;text-align:center;margin:-24px -24px 16px}
    .toolbar button{background:#f97316;color:#fff;border:0;border-radius:8px;padding:10px 22px;font-size:14px;font-weight:700;cursor:pointer}
    .brand{font-weight:800;font-size:16px;color:#00b890;padding-bottom:6px;border-bottom:2px solid #00d4aa;margin-bottom:8px}.brand span{color:#94a3b8;font-weight:600;font-size:12px}
    .head{width:100%;border-collapse:collapse;font-size:13px}.head td{border:1px solid #cbd5e1;padding:7px 10px;vertical-align:middle}
    .cel-loja{font-weight:800;font-size:15px;width:55%;color:#1e2030}.cel-dl{font-weight:600;color:#64748b;font-size:10px;letter-spacing:.05em;width:15%;text-align:center}.cel-d{font-weight:700;font-size:13px;width:30%;text-align:right}
    .cel-info{background:#f1f5f9;color:#334155;font-size:11.5px;line-height:1.5}
    .items{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}.items td,.items th{border:1px solid #cbd5e1;padding:7px 10px;text-align:left}.items th{background:#1e2030;color:#fff}
    .q{text-align:right;font-weight:700;white-space:nowrap}.c{font-family:'Courier New',monospace;color:#64748b;font-size:11px;white-space:nowrap}.p{text-align:right;white-space:nowrap;color:#334155}.pu{color:#94a3b8;font-size:11px;font-weight:400}
    .obs{margin-top:12px;font-size:12.5px;color:#334155}
    @media print{.toolbar{display:none}body{padding:0}}
  </style></head><body>
    <div class="toolbar"><button onclick="window.print()">🖨️ Imprimir / Salvar PDF</button></div>
    <div class="brand">Aiko <span>· solicitação de compra</span></div>
    <table class="head">
      <tr><td class="cel-loja">${esc(nomeLoja.toUpperCase())}</td><td class="cel-dl">DATA</td><td class="cel-d">${data}</td></tr>
      <tr><td colspan="3" class="cel-info"><b>RAZÃO SOCIAL:</b> ${esc(razao)}${cnpj ? ' &nbsp;·&nbsp; <b>CNPJ:</b> ' + esc(cnpj) : ''}</td></tr>
      <tr><td colspan="3" class="cel-info"><b>ENDEREÇO:</b> ${esc(ende)}</td></tr>
      ${situacao ? `<tr><td colspan="3" class="cel-info"><b>SITUAÇÃO:</b> ${esc(situacao)}</td></tr>` : ''}
    </table>
    <table class="items"><thead><tr><th>Código</th><th>Item</th><th>Embalagem</th><th class="q">Quantidade</th><th class="p">Último Preço</th></tr></thead><tbody>${linhas}</tbody></table>
    ${obs ? `<div class="obs"><b>Observação:</b> ${esc(obs)}</div>` : ''}
  </body></html>`
  const win = window.open('', '_blank')
  if (!win) { alert('O navegador bloqueou a janela do PDF. Libere os pop-ups deste site e tente de novo.'); return }
  win.document.write(html); win.document.close()
}
