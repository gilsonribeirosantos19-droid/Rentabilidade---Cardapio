import { useMemo, useState } from 'react'
import { useToastErr } from '../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePortalLoja } from './portalLoja'
import { NumInput } from '../components/NumInput'
import { QTD_ESTRITA } from '../lib/qtd'

// Portal › Receber Mercadoria — o gerente confere as NF-e que chegaram (status "A receber" =
// status 'pronta' + ainda sem recebimento) e confirma. O lançamento no estoque roda na RPC
// `processar_recebimento_nfe` (atômica, server-side): grava qtd recebida + lança a entrada.
// Só aparece quando o parâmetro estoque.recebimento_portal = 'sim' (a casca decide).

type Nfe = { id: string; numero?: string; serie?: string; cnpj_emitente?: string; nome_emitente?: string; data_emissao?: string; valor_total?: number }
type Item = { id: string; descricao_nfe?: string; codigo_item_fornecedor?: string; quantidade?: number; unidade_nfe?: string; valor_unitario?: number; vinculacao_id?: string | null }
type Insumo = { id: string; nome?: string; unidade_medida?: string }
type IFV = { id: string; insumo_id: string; fornecedor_id?: string | null; codigo_fornecedor?: string; qtd_por_embalagem?: number }
type Forn = { id: string; cnpj?: string }

const fmtData = (d?: string) => (d ? d.split('T')[0].split('-').reverse().join('/') : '—')
const brl = (v?: number) => (v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const fmtQ = (v: number) => (Math.round(v * 1000) / 1000).toLocaleString('pt-BR')
const fmt3 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })   // sempre 3 casas (0,000)
const onlyDigits = (s?: string) => (s || '').replace(/\D/g, '')

export function PortalReceber() {
  const { tenantId, usuario } = useAuth()
  const { lojaAtual: efLoja, lojaNome: lojaNomeEf } = usePortalLoja()   // loja escolhida no topo do Portal
  const qc = useQueryClient()
  const { toast, setToast, showToast } = useToastErr(3200, 6000)

  const { data: insumos = [] } = useQuery({ queryKey: ['prec-ins', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('insumos').select('id,nome,unidade_medida').eq('tenant_id', tenantId); return (data ?? []) as Insumo[] } })
  const { data: ifv = [] } = useQuery({ queryKey: ['prec-ifv', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<IFV>((f, t) => supabase.from('insumo_fornecedores').select('id,insumo_id,fornecedor_id,codigo_fornecedor,qtd_por_embalagem').eq('tenant_id', tenantId).order('id').range(f, t)) })   // PAGINADO (>1000 vínculos)
  const { data: fornecedores = [] } = useQuery({ queryKey: ['prec-forn', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('fornecedores').select('id,cnpj').eq('tenant_id', tenantId); return (data ?? []) as Forn[] } })
  // parâmetro: só mostra o atalho "Receber sem conferência" se o cliente tiver ligado (padrão = não)
  // opção do recebimento: 'confirma' = a loja só confirma (o Compras lança no Monitor); 'sim' = a loja dá a entrada
  const { data: modoReceb = 'sim' } = useQuery({ queryKey: ['prec-param-modo', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('valor').eq('tenant_id', tenantId).eq('modulo', 'estoque').eq('chave', 'recebimento_portal').limit(1); return ((data?.[0]?.valor as string) === 'confirma' ? 'confirma' : 'sim') as 'confirma' | 'sim' } })
  const soConfirma = modoReceb === 'confirma'
  const { data: semConfOn = false } = useQuery({ queryKey: ['prec-param-semconf', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('valor').eq('tenant_id', tenantId).eq('modulo', 'estoque').eq('chave', 'receb_sem_conferencia').limit(1); return (data?.[0]?.valor as string) === 'sim' } })

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const ifvMap = useMemo(() => Object.fromEntries(ifv.map((v) => [v.id, v])) as Record<string, IFV>, [ifv])
  const fornByCnpj = (cnpj?: string) => fornecedores.find((f) => onlyDigits(f.cnpj) === onlyDigits(cnpj))
  // resolve o vínculo de um item (pelo vinculacao_id, senão por fornecedor+código) → fator + insumo
  const resolve = (it: Item, cnpj?: string): IFV | null => {
    if (it.vinculacao_id && ifvMap[it.vinculacao_id]) return ifvMap[it.vinculacao_id]
    const f = fornByCnpj(cnpj)
    if (f && it.codigo_item_fornecedor) return ifv.find((v) => v.fornecedor_id === f.id && (v.codigo_fornecedor || '') === it.codigo_item_fornecedor) || null
    return null
  }

  // notas "A receber" da loja selecionada: prontas (itens vinculados) e ainda sem recebimento
  const { data: notas = [], isLoading } = useQuery({
    queryKey: ['prec-notas', tenantId, efLoja], enabled: !!tenantId && !!efLoja,
    queryFn: async () => {
      const { data, error } = await supabase.from('nfe_recebidas').select('id,numero,serie,cnpj_emitente,nome_emitente,data_emissao,valor_total')
        .eq('tenant_id', tenantId).eq('loja_id', efLoja).eq('status', 'pronta').is('recebida_em', null).is('excluida_em', null)
        .order('data_emissao', { ascending: false })
      if (error) throw error; return (data ?? []) as Nfe[]
    },
  })

  // ---- conferência ----
  const [sel, setSel] = useState<Nfe | null>(null)
  const [itens, setItens] = useState<Item[]>([])
  const [receb, setReceb] = useState<Record<string, { q: string; m: string }>>({})
  const [probs, setProbs] = useState<Record<string, string | null>>({})   // quantidade ambígua/inválida por item
  const [loadingItens, setLoadingItens] = useState(false)
  // filtros da lista
  const [fForn, setFForn] = useState(''); const [fNum, setFNum] = useState(''); const [fDe, setFDe] = useState(''); const [fAte, setFAte] = useState('')

  const abrir = async (n: Nfe) => {
    setSel(n); setLoadingItens(true); setReceb({})
    const { data } = await supabase.from('nfe_itens').select('id,descricao_nfe,codigo_item_fornecedor,quantidade,unidade_nfe,valor_unitario,vinculacao_id').eq('nfe_id', n.id).order('id')
    setItens((data ?? []) as Item[])
    setLoadingItens(false)
  }
  const voltar = () => { setSel(null); setItens([]); setReceb({}); setProbs({}) }

  const setQ = (id: string, q: string) => setReceb((p) => ({ ...p, [id]: { q, m: p[id]?.m || '' } }))
  const setM = (id: string, m: string) => setReceb((p) => ({ ...p, [id]: { q: p[id]?.q ?? '', m } }))
  const num = (v?: string) => parseFloat(String(v ?? '').replace(',', '.'))

  // dados por item pra exibir (fator, unidades, conversão, diferença)
  const linha = (it: Item) => {
    const v = resolve(it, sel?.cnpj_emitente)
    const fator = v?.qtd_por_embalagem || 1
    const ins = v ? insMap[v.insumo_id] : null
    const unc = (it.unidade_nfe || 'un').toLowerCase()
    const une = (ins?.unidade_medida || unc).toLowerCase()
    const nota = it.quantidade || 0
    const rq = receb[it.id]?.q
    const val = rq !== undefined && rq !== '' && !isNaN(num(rq)) ? num(rq) : nota
    const dif = Math.round((val - nota) * 1000) / 1000
    const est = Math.round(val * fator * 1000) / 1000
    return { v, fator, ins, unc, une, nota, rq, val, dif, est, nome: ins?.nome || it.descricao_nfe || '—' }
  }

  const divergencias = useMemo(() => itens.filter((it) => linha(it).dif !== 0).length, [itens, receb, sel])

  const fornOpts = useMemo(() => [...new Set(notas.map((n) => n.nome_emitente || '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [notas])
  const notasFil = useMemo(() => notas.filter((n) => {
    if (fForn && (n.nome_emitente || '') !== fForn) return false
    if (fNum.trim() && !String(n.numero || '').includes(fNum.trim())) return false
    const d = (n.data_emissao || '').split('T')[0]
    if (fDe && d && d < fDe) return false
    if (fAte && d && d > fAte) return false
    return true
  }), [notas, fForn, fNum, fDe, fAte])
  const temFiltro = !!(fForn || fNum.trim() || fDe || fAte)
  const limparFiltros = () => { setFForn(''); setFNum(''); setFDe(''); setFAte('') }

  const confirmar = useMutation({
    mutationFn: async (semConf: boolean) => {
      if (!sel) return
      if (!efLoja) throw new Error('Selecione uma loja.')
      // quantidade ambígua/inválida: o campo devolve '' e a linha cairia na quantidade da NOTA sem aviso
      const ruim = !semConf && itens.map((it) => probs[it.id]).find(Boolean)
      if (ruim) throw new Error(ruim)
      // diferença entre a nota e o recebido exige OBSERVAÇÃO (texto livre) — o Compras precisa saber o que houve
      const semObs = !semConf && itens.map((it) => ({ it, l: linha(it) })).find(({ it, l }) => l.dif !== 0 && !(receb[it.id]?.m || '').trim())
      if (semObs) throw new Error('Escreva a observação de ' + semObs.l.nome + ' (a quantidade recebida é diferente da nota).')
      const p_recebido: Record<string, { q: number; m: string }> = {}
      if (!semConf) for (const it of itens) { const l = linha(it); p_recebido[it.id] = { q: l.val, m: l.dif !== 0 ? (receb[it.id]?.m || '').trim() : '' } }
      const { data, error } = await supabase.rpc(soConfirma ? 'confirmar_recebimento_nfe' : 'processar_recebimento_nfe', { p_nfe_id: sel.id, p_recebido, p_sem_conf: semConf, p_usuario: usuario?.nome || null })
      if (error) throw error
      return data as { ok?: boolean; encaminhada_compras?: boolean; msg?: string }
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['prec-notas'] })
      showToast(soConfirma ? 'Recebimento confirmado — o Compras vai lançar no estoque. ✅'
        : d?.encaminhada_compras ? 'Recebimento registrado. Um item veio em unidade diferente da última compra — o Compras vai conferir e lançar no estoque.'
        : 'Recebimento confirmado — entrou no estoque! ✅')
      voltar()
    },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })

  // ─────────── LISTA ───────────
  if (!sel) {
    return (
      <div>
        <div className="p-ttl">Receber Mercadoria</div>
        <div className="p-sub">{soConfirma ? 'Confira o que chegou e confirme o recebimento. O Compras lança no estoque.' : 'Confira o que chegou e dê entrada no estoque da sua loja.'}</div>
        {!efLoja ? <div className="p-card"><div className="p-empty">Nenhuma loja disponível para o seu acesso.</div></div>
          : (
            <>
              <div className="pf-bar prec-filtros">
                <div className="pf-fld prec-f-forn"><label>Fornecedor</label>
                  <select className="p-field" value={fForn} onChange={(e) => setFForn(e.target.value)}><option value="">Todos</option>{fornOpts.map((f) => <option key={f} value={f}>{f}</option>)}</select>
                </div>
                <div className="pf-fld"><label>Número</label><input className="p-field" value={fNum} onChange={(e) => setFNum(e.target.value)} placeholder="Nº da NF-e" /></div>
                <div className="pf-fld"><label>De</label><input type="date" className="p-field" value={fDe} onChange={(e) => setFDe(e.target.value)} /></div>
                <div className="pf-fld"><label>Até</label><input type="date" className="p-field" value={fAte} onChange={(e) => setFAte(e.target.value)} /></div>
                {temFiltro && <button className="p-btn" onClick={limparFiltros} style={{ alignSelf: 'flex-end' }}>▽ Limpar</button>}
              </div>
              {isLoading ? <div className="p-card"><div className="p-empty">Carregando…</div></div>
                : notas.length === 0 ? <div className="p-card"><div className="p-empty">Nenhuma mercadoria para receber nesta loja. 👍</div></div>
                  : notasFil.length === 0 ? <div className="p-card"><div className="p-empty">Nenhuma nota com esse filtro.</div></div>
                    : (
                      <div className="p-card prec-lcard" style={{ overflowX: 'auto' }}>
                        <table className="p-tbl prec-ltbl">
                          <thead>
                            <tr>
                              <th className="prec-c-num">Número</th><th className="prec-c-ser">Série</th><th>Fornecedor</th><th className="prec-c-data">Data</th><th className="r prec-c-val">Valor</th><th className="prec-c-loja">Loja</th><th className="prec-c-acao">Ações</th>
                            </tr>
                          </thead>
                          <tbody>
                            {notasFil.map((n) => (
                              <tr key={n.id} style={{ cursor: 'pointer' }} onClick={() => abrir(n)}>
                                <td className="prec-l-num">{n.numero}</td>
                                <td className="prec-l-sec">{n.serie || '1'}</td>
                                <td className="prec-l-forn">{n.nome_emitente || '—'}</td>
                                <td className="prec-l-n">{fmtData(n.data_emissao)}</td>
                                <td className="r prec-l-n">{brl(n.valor_total)}</td>
                                <td className="prec-l-sec">{lojaNomeEf}</td>
                                <td><button className="prec-receber" onClick={(e) => { e.stopPropagation(); abrir(n) }}>Receber<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg></button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
            </>
          )}
        {toast && <div className={'p-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
      </div>
    )
  }

  // ─────────── CONFERÊNCIA ───────────
  return (
    <div className="prec">
      <div className="prec-bar">
        <button className="p-btn prec-btn" onClick={voltar}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>Voltar</button>
        <div className="prec-bar-r">
          {semConfOn && <button className="p-btn prec-btn" disabled={confirmar.isPending || loadingItens} onClick={() => confirmar.mutate(true)}>Receber sem conferência</button>}
          <button className="p-btn p-btn-pri prec-btn" disabled={confirmar.isPending || loadingItens} onClick={() => confirmar.mutate(false)}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>{confirmar.isPending ? 'Confirmando…' : 'Confirmar recebimento'}</button>
        </div>
      </div>
      <div className="prec-nota">
        <div className="prec-forn">{sel.nome_emitente || '—'}</div>
        <div className="prec-meta">NF-e {sel.numero}/{sel.serie} · {fmtData(sel.data_emissao)} · {itens.length} itens · {brl(sel.valor_total)}</div>
      </div>

      {loadingItens ? <div className="p-card"><div className="p-empty">Carregando itens…</div></div>
        : (
          <div className="prec-wrap">
            <table className="p-tbl prec-tbl">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="r">Na nota</th>
                  <th className="c">Recebido</th>
                  <th className="r">Convertido</th>
                  <th className="r">Diferença</th>
                  <th className="prec-obs-h">Observação</th>
                </tr>
              </thead>
              <tbody>
                {itens.map((it) => {
                  const l = linha(it)
                  const unc = l.unc.toUpperCase()
                  const difEst = Math.round(l.dif * l.fator * 1000) / 1000   // diferença na unidade do estoque (só exibição)
                  const obsVazia = l.dif !== 0 && !(receb[it.id]?.m || '').trim()
                  return (
                    <tr key={it.id} className={l.dif !== 0 ? 'div' : undefined}>
                      <td>
                        <div className="prec-nome">{l.nome}</div>
                        <div className="prec-conv">{l.fator !== 1 ? `1 ${unc} da nota = ${fmtQ(l.fator)} ${l.une}` : `Estoque em ${l.une}`}</div>
                      </td>
                      <td className="r prec-num">{fmtQ(l.nota)} {unc}</td>
                      <td className="c">
                        <div className="prec-qtd">
                          <NumInput inputMode="decimal" step="0.001" min="0" aria-label={'Recebido ' + l.nome} eco={false}
                            estrito={QTD_ESTRITA} unidade={unc} onProblema={(m) => setProbs((p) => ({ ...p, [it.id]: m ? `${l.nome}: ${m}` : null }))}
                            value={l.rq !== undefined ? l.rq : String(l.nota)} onChange={(e) => setQ(it.id, e.target.value)} />
                          <span className="prec-un">{unc}</span>
                        </div>
                      </td>
                      <td className="r prec-num prec-est">{fmtQ(l.est)} {l.une}</td>
                      <td className={'r prec-num ' + (l.dif !== 0 ? 'prec-dif-on' : 'prec-dif-0')}>{difEst > 0 ? '+' : ''}{fmtQ(difEst)} {l.une}</td>
                      <td className="prec-obs">
                        <input className={'p-field prec-obs-in' + (obsVazia ? ' falta' : '')} type="text" maxLength={300} aria-label="Observação"
                          disabled={l.dif === 0} placeholder={l.dif !== 0 ? 'Obrigatório: o que aconteceu?' : 'Sem observação'}
                          value={l.dif !== 0 ? (receb[it.id]?.m || '') : ''} onChange={(e) => setM(it.id, e.target.value)} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

      {!loadingItens && <div className={'prec-resumo' + (divergencias ? ' on' : '')}>{divergencias ? `${divergencias} divergência${divergencias > 1 ? 's' : ''}: escreva a observação de cada uma` : 'Tudo conferido'}</div>}

      {toast && <div className={'p-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  )
}
