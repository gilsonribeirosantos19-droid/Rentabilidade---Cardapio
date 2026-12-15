import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { SearchSelect } from '../components/SearchSelect'
import { brl } from '../lib/format'
import { isoD } from '../lib/date'
import { marcarPrecoFora, PF_JANELA_DIAS, type EntPreco } from '../lib/precoFora'
import './fiscal.css'

type Insumo = { id: string; nome: string; codigo_interno?: string | number; unidade_medida?: string }
type Ent = { id: string; tipo?: string | null; custo_unitario?: number | null; criado_em?: string; insumo_id: string; loja_id?: string | null; fator_conversao?: number | null; quantidade?: number | null; quantidade_fornecedor?: number | null; unidade_compra?: string | null; fornecedor_nome?: string | null; nfe_numero?: string | null }
type Nota = { id?: string; chave_acesso?: string | null; numero?: string | number | null; serie?: string | number | null; valor_total?: number | null }
type NfeItemCod = { nfe_id: string; codigo_item_fornecedor?: string | null }
// Código do fornecedor por (item + fornecedor) — o vínculo do fornecedor DA LINHA (antes pegava o 1º código de qualquer fornecedor)
type Vinc = { insumo_id?: string; fornecedor_id?: string | null; codigo_fornecedor?: string | null; qtd_por_embalagem?: number | null }
type Forn = { id: string; nome?: string | null }

const fmt3 = (v: number) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const fmtFator = (v: number) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const fmtCod = (c?: string | number | null) => (c != null && c !== '' ? String(c).padStart(6, '0') : '')
const norm = (s?: string) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()
const primeiroDiaMes = () => { const d = new Date(); return isoD(new Date(d.getFullYear(), d.getMonth(), 1)) }
const hoje = () => isoD(new Date())

export function AuditoriaConversao() {
  const { tenantId } = useAuth()
  const { lojas, lojaId, setLojaId } = useLoja()   // loja = seletor GLOBAL (mesma do resto do sistema), no cabeçalho da tela
  const [de, setDe] = useState(primeiroDiaMes())
  const [ate, setAte] = useState(hoje())
  const [insId, setInsId] = useState('')
  const [applied, setApplied] = useState({ de: primeiroDiaMes(), ate: hoje(), insId: '' })
  const [fForn, setFForn] = useState('')
  const [busca, setBusca] = useState('')
  const [statusFil, setStatusFil] = useState('')

  const { data: insumos = [] } = useQuery({ queryKey: ['aud-ins', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,codigo_interno,unidade_medida').eq('tenant_id', tenantId).order('nome').order('id').range(f, t)) })
  const { data: notas = [] } = useQuery({ queryKey: ['aud-notas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Nota>((f, t) => supabase.from('nfe_recebidas').select('id,chave_acesso,numero,serie,valor_total').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: vincs = [] } = useQuery({ queryKey: ['aud-vincs', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Vinc>((f, t) => supabase.from('insumo_fornecedores').select('insumo_id,fornecedor_id,codigo_fornecedor,qtd_por_embalagem').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: forns = [] } = useQuery({ queryKey: ['aud-forns', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Forn>((f, t) => supabase.from('fornecedores').select('id,nome').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: ents = [], isLoading, isFetching } = useQuery({
    queryKey: ['aud-ents', tenantId, applied.de, applied.ate, applied.insId, lojaId], enabled: !!tenantId,
    queryFn: () => fetchAll<Ent>((f, t) => {
      let q = supabase.from('entradas_estoque').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false })
      if (lojaId) q = q.eq('loja_id', lojaId)
      if (applied.insId) q = q.eq('insumo_id', applied.insId)
      if (applied.de) q = q.gte('criado_em', applied.de + 'T00:00:00')
      if (applied.ate) q = q.lte('criado_em', applied.ate + 'T23:59:59')
      return q.order('id').range(f, t)
    }),
  })

  // histórico de COMPRAS da rede (90 dias antes do período → fim), p/ o alerta "preço fora do padrão"
  const histDe = useMemo(() => { if (!applied.de) return ''; const d = new Date(applied.de + 'T12:00:00'); d.setDate(d.getDate() - PF_JANELA_DIAS); return isoD(d) }, [applied.de])
  const { data: hist = [] } = useQuery({
    queryKey: ['aud-hist', tenantId, histDe, applied.ate, applied.insId], enabled: !!tenantId && !!histDe,
    queryFn: () => fetchAll<EntPreco>((f, t) => {
      let q = supabase.from('entradas_estoque').select('id,insumo_id,custo_unitario,quantidade,criado_em,tipo').eq('tenant_id', tenantId).gte('criado_em', histDe + 'T00:00:00')
      if (applied.ate) q = q.lte('criado_em', applied.ate + 'T23:59:59')
      if (applied.insId) q = q.eq('insumo_id', applied.insId)
      return q.order('id').range(f, t)
    }),
  })
  const pfMap = useMemo(() => marcarPrecoFora(ents as EntPreco[], hist), [ents, hist])

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const lojaMap = useMemo(() => Object.fromEntries(lojas.map((l) => [l.id, l.nome])) as Record<string, string>, [lojas])
  const insOpts = useMemo(() => insumos.map((i) => i.nome), [insumos])
  const insByNome = useMemo(() => { const m: Record<string, string> = {}; insumos.forEach((i) => { m[i.nome] = i.id }); return m }, [insumos])
  const notaMap = useMemo(() => { const m: Record<string, number> = {}; notas.forEach((n) => { if (n.numero == null) return; m[`${n.numero}/${n.serie}`] = Number(n.valor_total) || 0; if (m[`${n.numero}`] == null) m[`${n.numero}`] = Number(n.valor_total) || 0 }); return m }, [notas])
  const fornIdPorNome = useMemo(() => { const m: Record<string, string> = {}; forns.forEach((x) => { const k = norm(x.nome || ''); if (k && !m[k]) m[k] = x.id }); return m }, [forns])
  const codFornMap = useMemo(() => { const m: Record<string, { cod: string; fator: number }[]> = {}; vincs.forEach((v) => { if (!v.insumo_id || !v.fornecedor_id || !v.codigo_fornecedor) return; const k = v.insumo_id + '|' + v.fornecedor_id; const arr = (m[k] ||= []); if (!arr.some((a) => a.cod === v.codigo_fornecedor)) arr.push({ cod: v.codigo_fornecedor, fator: Number(v.qtd_por_embalagem) || 1 }) }); return m }, [vincs])
  // Códigos que vieram EM CADA NOTA (nfe_itens) — define qual vínculo foi usado quando o fornecedor tem mais de 1 código p/ o item
  const nfeIdPorChave = useMemo(() => { const m: Record<string, string> = {}; notas.forEach((n) => { if (!n.id) return; if (n.chave_acesso) m[n.chave_acesso] = n.id; if (n.numero != null) { const k = `nr:${n.numero}/${n.serie ?? ''}`; if (!m[k]) m[k] = n.id } }); return m }, [notas])
  // entrada antiga pode não ter a chave gravada → acha a nota pelo número/série
  const nfeIdDaEntrada = (e: Ent) => nfeIdPorChave[(e as Ent & { chave_acesso?: string | null }).chave_acesso || ''] || (e.nfe_numero ? nfeIdPorChave[`nr:${e.nfe_numero}`] : '') || ''
  const nfeIdsTela = useMemo(() => Array.from(new Set(ents.map((e) => nfeIdDaEntrada(e)).filter(Boolean))).sort(), [ents, nfeIdPorChave])
  const { data: codsNota = {} } = useQuery({
    queryKey: ['aud-nfe-cods', tenantId, nfeIdsTela.join(',')], enabled: !!tenantId && nfeIdsTela.length > 0,
    queryFn: async () => {
      const m: Record<string, Set<string>> = {}
      for (let i = 0; i < nfeIdsTela.length; i += 150) {
        const lote = nfeIdsTela.slice(i, i + 150)
        const rows = await fetchAll<NfeItemCod>((f, t) => supabase.from('nfe_itens').select('nfe_id,codigo_item_fornecedor').eq('tenant_id', tenantId).in('nfe_id', lote).order('id').range(f, t))
        rows.forEach((r) => { if (r.codigo_item_fornecedor) (m[r.nfe_id] ||= new Set()).add(String(r.codigo_item_fornecedor).trim()) })
      }
      return m
    },
  })

  const rows = useMemo(() => ents.map((e) => {
    const ins = insMap[e.insumo_id]
    const fator = Number(e.fator_conversao) || 1
    const qtdForn = Number(e.quantidade_fornecedor) || parseFloat((Number(e.quantidade) / fator).toFixed(4))
    const qtdEst = Number(e.quantidade) || 0
    const esperado = parseFloat((qtdForn * fator).toFixed(4))
    const dif = parseFloat((qtdEst - esperado).toFixed(4))
    const suspeito = fator === 1 && !!e.unidade_compra && (e.unidade_compra || '').toLowerCase() !== (ins?.unidade_medida || '').toLowerCase()
    const erro = Math.abs(dif) > 0.001
    const pf = pfMap.get(e.id)
    const nrDanfe = e.nfe_numero || ''
    const valorNota = notaMap[nrDanfe] != null ? notaMap[nrDanfe] : notaMap[`${nrDanfe.split('/')[0]}`]
    const codItem = fmtCod(ins?.codigo_interno)
    const fId = (e as Ent & { fornecedor_id?: string | null }).fornecedor_id || fornIdPorNome[norm(e.fornecedor_nome || '')] || ''
    let cands = fId ? (codFornMap[e.insumo_id + '|' + fId] || []) : []
    if (cands.length > 1) {   // 1º: o código que está NA NOTA; 2º: o vínculo com o mesmo fator da linha
      const nid = nfeIdDaEntrada(e)
      const naNota = nid ? codsNota[nid] : undefined
      const pelaNota = naNota ? cands.filter((c) => naNota.has(c.cod.trim())) : []
      if (pelaNota.length >= 1) cands = pelaNota
      if (cands.length > 1) { const pf = cands.filter((c) => Math.abs(c.fator - fator) < 0.0001); if (pf.length >= 1) cands = pf }   // nota com os 2 produtos: desempata pelo fator
    }
    const codForn = cands.map((c) => c.cod).join(' · ')
    const unidMed = ins?.unidade_medida || ''
    const busca = [ins?.nome, e.fornecedor_nome, nrDanfe, codItem, codForn].join(' ').toLowerCase()
    return { e, ins, fator, qtdForn, qtdEst, esperado, dif, suspeito, erro, pf, nrDanfe, valorNota, codItem, codForn, unidMed, busca, lojaNome: lojaMap[e.loja_id || ''] || '' }
  }), [ents, insMap, notaMap, codFornMap, fornIdPorNome, nfeIdPorChave, codsNota, lojaMap, pfMap])

  const fornOpts = useMemo(() => Array.from(new Set(rows.map((r) => r.e.fornecedor_nome).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b, 'pt-BR')), [rows])

  const filtradas = useMemo(() => {
    const termo = norm(busca)
    return rows.filter((r) => {
      if (statusFil === 'Erro' && !r.erro) return false
      if (statusFil === 'Preço' && !(r.pf && !r.erro)) return false
      if (statusFil === 'Suspeito' && !(r.suspeito && !r.erro && !r.pf)) return false
      if (statusFil === 'OK' && !(!r.suspeito && !r.erro && !r.pf)) return false
      if (fForn && r.e.fornecedor_nome !== fForn) return false
      if (termo && !r.busca.includes(termo)) return false
      return true
    })
  }, [rows, statusFil, fForn, busca])

  const consultar = () => { setApplied({ de, ate, insId }) }

  const statusCell = (suspeito: boolean, erro: boolean, pf?: { ref: number; ratio: number }) => {
    if (erro) return <span style={{ color: '#e11d48', fontWeight: 700, fontSize: 12 }}>Erro</span>
    if (pf) return <span style={{ color: '#7c3aed', fontWeight: 700, fontSize: 12, whiteSpace: 'nowrap' }} title={`Custo ${pf.ratio > 1 ? pf.ratio.toFixed(1) + '× acima' : (1 / pf.ratio).toFixed(1) + '× abaixo'} da mediana das compras dos ${PF_JANELA_DIAS} dias anteriores (${brl(pf.ref)}). Confira o fator de conversão.`}>Preço fora</span>
    if (suspeito) return <span style={{ color: '#f97316', fontWeight: 700, fontSize: 12 }}>Suspeito</span>
    return <span style={{ color: '#16a34a', fontWeight: 700, fontSize: 12 }}>OK</span>
  }
  const difCell = (dif: number, esperado: number) => {
    if (Math.abs(dif) < 0.001) return <span style={{ color: '#94a3b8' }}>{fmt3(0)} (0%)</span>
    const pct = esperado > 0 ? dif / esperado * 100 : 0
    const sign = dif > 0 ? '+' : ''
    const pctStr = (pct > 0 ? '+' : '') + pct.toFixed(0)
    return <span style={{ color: dif < 0 ? '#e11d48' : '#16a34a', fontSize: 12, fontWeight: 600 }}>{sign}{fmt3(dif)} ({pctStr}%)</span>
  }

  return (
    <div className="fiscal-screen aud-screen">
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div className="fh-title">Auditoria de Conversão</div>
          <div className="fh-sub">Auditoria de fator de conversão nas entradas de NF-e.</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
          <label style={{ fontSize: 12, color: '#64748b' }}>Loja</label>
          <select className="field" style={{ width: 180, height: 34 }} value={lojaId ?? ''} onChange={(e) => setLojaId(e.target.value || null)}>
            <option value="">Todas as lojas</option>
            {lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
          </select>
        </div>
      </div>
      <div className="ds-filterbar">
        <div className="ds-field"><label>De</label><input type="date" className="field" style={{ width: 150 }} value={de} onChange={(e) => setDe(e.target.value)} /></div>
        <div className="ds-field"><label>Até</label><input type="date" className="field" style={{ width: 150 }} value={ate} onChange={(e) => setAte(e.target.value)} /></div>
        <div className="ds-field" style={{ minWidth: 190 }}><label>Insumo</label>
          <SearchSelect value={insId ? (insMap[insId]?.nome || '') : ''} options={insOpts} placeholder="Todos" onChange={(nm) => setInsId(nm === 'Todos' ? '' : (insByNome[nm] || ''))} />
        </div>
        <div className="ds-field" style={{ minWidth: 190 }}><label>Fornecedor</label>
          <SearchSelect value={fForn} options={fornOpts} placeholder="Todos" onChange={(nm) => { setFForn(nm === 'Todos' ? '' : nm) }} />
        </div>
        <div className="ds-field ds-grow"><label>Buscar insumo</label><input type="text" className="field" style={{ width: '100%', minWidth: 180 }} placeholder="Descrição, nº DANFE, código…" value={busca} onChange={(e) => { setBusca(e.target.value) }} /></div>
        <div className="ds-actions">
          <button className="btn-xml" onClick={consultar} style={{ background: '#f97316' }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            Consultar
          </button>
        </div>
      </div>

      <div style={{ fontSize: 12, color: '#64748b', margin: '4px 0 14px', display: 'flex', gap: 20, flexWrap: 'wrap' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }} onClick={() => { setStatusFil(statusFil === 'Suspeito' ? '' : 'Suspeito') }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: '#f97316', display: 'inline-block' }} />Suspeito — fator de conversão igual a 1 com embalagem declarada</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }} onClick={() => { setStatusFil(statusFil === 'Erro' ? '' : 'Erro') }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: '#e11d48', display: 'inline-block' }} />Erro — diferença entre esperado e lançado</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }} onClick={() => { setStatusFil(statusFil === 'Preço' ? '' : 'Preço') }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: '#7c3aed', display: 'inline-block' }} />Preço fora do padrão — custo mais que o dobro ou menos da metade do normal ({PF_JANELA_DIAS} dias anteriores){(() => { const n = rows.filter((r) => r.pf && !r.erro).length; return n ? <b style={{ color: '#7c3aed' }}>&nbsp;({n})</b> : null })()}</span>
        {statusFil && <span style={{ color: '#f97316', cursor: 'pointer', fontWeight: 600 }} onClick={() => { setStatusFil('') }}>✕ limpar filtro ({statusFil})</span>}
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll aud-scroll">
        <table className="tbl">
          <thead><tr>
            <th style={{ whiteSpace: 'nowrap' }}>DATA EMISSÃO</th>
            <th>DESCRIÇÃO DO ITEM</th>
            <th>CÓD. ITEM</th>
            <th>CÓD. FORNECEDOR</th>
            <th>LOJA</th>
            <th>FORNECEDOR</th>
            <th>NR DANFE</th>
            <th className="r">VALOR DANF</th>
            <th className="r">QTD FORNECEDOR</th>
            <th>UNIDADE MEDIDA</th>
            <th className="r">FATOR</th>
            <th className="r">QTD ESTOQUE</th>
            <th className="r">ESPERADO</th>
            <th className="r">DIFERENÇA</th>
            <th className="r">CUSTO UN.</th>
            <th>STATUS</th>
          </tr></thead>
          <tbody>
            {(isLoading || isFetching) ? <tr><td colSpan={16} className="empty">Carregando…</td></tr>
              : filtradas.length === 0 ? <tr><td colSpan={16} className="empty">Nenhum lançamento encontrado.</td></tr>
              : filtradas.map((r) => {
                const dataHora = r.e.criado_em ? new Date(r.e.criado_em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'
                return (
                  <tr key={r.e.id}>
                    <td className="mono" style={{ fontSize: 11, color: '#334155', whiteSpace: 'nowrap' }}>{dataHora}</td>
                    <td style={{ color: '#334155' }}>{r.ins?.nome || '—'}</td>
                    <td className="mono" style={{ fontSize: 12, color: '#64748b' }}>{r.codItem || '—'}</td>
                    <td className="mono" style={{ fontSize: 12, color: '#64748b' }}>{r.codForn || '—'}</td>
                    <td style={{ fontSize: 12, color: '#64748b' }}>{r.lojaNome || '—'}</td>
                    <td className="fornec" style={{ fontSize: 12, color: '#334155' }}>{r.e.fornecedor_nome || '—'}</td>
                    <td className="mono" style={{ fontSize: 12, color: '#334155' }}>{r.nrDanfe || '—'}</td>
                    <td className="r mono" style={{ color: '#334155' }}>{r.valorNota != null ? brl(r.valorNota) : '—'}</td>
                    <td className="r mono" style={{ color: '#334155' }}>{fmt3(r.qtdForn)}</td>
                    <td style={{ fontSize: 12, color: '#64748b' }}>{r.unidMed || '—'}</td>
                    <td className="r mono" style={{ color: '#334155' }}>{fmtFator(r.fator)}</td>
                    <td className="r mono" style={{ color: '#334155' }}>{fmt3(r.qtdEst)}</td>
                    <td className="r mono" style={{ color: '#64748b' }}>{fmt3(r.esperado)}</td>
                    <td className="r">{difCell(r.dif, r.esperado)}</td>
                    <td className="r mono" style={{ color: r.pf ? '#7c3aed' : '#334155', whiteSpace: 'nowrap' }}>{r.e.custo_unitario != null ? brl(Number(r.e.custo_unitario)) : '—'}{r.pf && <div style={{ fontSize: 10.5, color: '#94a3b8' }}>normal {brl(r.pf.ref)}</div>}</td>
                    <td>{statusCell(r.suspeito, r.erro, r.pf)}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>

      <div className="pag-row">
        <span>{filtradas.length ? `${filtradas.length.toLocaleString('pt-BR')} registro${filtradas.length !== 1 ? 's' : ''}` : 'Nenhum registro'}</span>
      </div>
    </div>
  )
}
