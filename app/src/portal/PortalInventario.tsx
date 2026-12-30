import { useMemo, useRef, useState } from 'react'
import { useToastErr } from '../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { usePortalLoja } from './portalLoja'
import { useAutoSalvarContagem, textoStatus } from '../lib/invRascunho'
import { leitorQtd, msgAmbiguo, analisarQtd, QTD_ESTRITA } from '../lib/qtd'
import { PeriodoSelect } from '../components/PeriodoSelect'

// Portal › Inventário — consulta inventários da loja e preenche a contagem.
// Fiel ao loja.html: salvar só GRAVA a contagem (o estoque só ajusta ao FECHAR o inventário).

type Inv = { id: string; numero?: number; descricao?: string; status?: string; data_inicial?: string; data_final?: string; contagem_concluida?: boolean; concluida_em?: string | null; concluida_por?: string | null }
type Insumo = { id: string; nome?: string; categoria?: string; codigo_interno?: number; unidade_medida?: string; unidade_compra?: string }
type InvItem = { id: string; inventario_id: string; insumo_id: string; qtd_contada?: number | null }
type Linha = { id: string; insumo_id: string; codigo: string; nome: string; categoria: string; embalagem: string; unidade: string; qtd: string }

const pad2 = (n: number) => String(n).padStart(2, '0')
const fmtData = (d?: string) => (d ? d.split('T')[0].split('-').reverse().join('/') : '—')
const fmtCod = (c?: number) => (c != null ? String(c).padStart(6, '0') : '—')
const EMB: Record<string, string> = { kg: 'QUILOGRAMA', g: 'GRAMA', l: 'LITRO', litro: 'LITRO', ml: 'MILILITRO', un: 'UNIDADE', unid: 'UNIDADE', cx: 'CAIXA', pct: 'PACOTE', fd: 'FARDO', fardo: 'FARDO' }
const embalagem = (i?: Insumo) => { const u = (i?.unidade_compra || i?.unidade_medida || '').toLowerCase().trim(); return EMB[u] || (u ? u.toUpperCase() : '—') }
const unidade = (i?: Insumo) => { const u = (i?.unidade_medida || i?.unidade_compra || 'un').toLowerCase().trim(); return u === 'un' ? 'unid' : u }
const ST: Record<string, { bg: string; c: string; l: string }> = { ativo: { bg: '#f0fdf4', c: '#16a34a', l: 'Ativo' }, encerrado: { bg: '#eff6ff', c: '#2563eb', l: 'Encerrado' }, cancelado: { bg: '#fff1f2', c: '#e11d48', l: 'Cancelado' } }

export function PortalInventario() {
  const { tenantId, usuario } = useAuth()
  const { lojaAtual: lojaId } = usePortalLoja()
  const qc = useQueryClient()

  const hoje = new Date()
  const [dataIni, setDataIni] = useState(`${hoje.getFullYear()}-${pad2(hoje.getMonth() + 1)}-01`)
  const [dataFim, setDataFim] = useState(new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toLocaleDateString('en-CA'))
  const [sit, setSit] = useState({ ativo: true, encerrado: true, cancelado: false })
  const [applied, setApplied] = useState({ dataIni, dataFim, sit } as { dataIni: string; dataFim: string; sit: typeof sit })

  const { toast, setToast, showToast } = useToastErr(3200, 6000)
  const [perSel, setPerSel] = useState('mes_atual')   // só o que o seletor mostra (antes: select não controlado)
  const setPeriodo = (t: string) => {
    const d = new Date()
    if (t === 'mes_atual') { setDataIni(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`); setDataFim(new Date(d.getFullYear(), d.getMonth() + 1, 0).toLocaleDateString('en-CA')) }
    else if (t === 'mes_anterior') { const p = new Date(d.getFullYear(), d.getMonth() - 1, 1); setDataIni(`${p.getFullYear()}-${pad2(p.getMonth() + 1)}-01`); setDataFim(new Date(d.getFullYear(), d.getMonth(), 0).toLocaleDateString('en-CA')) }
    else { setDataIni(''); setDataFim('') }
  }

  const { data: insumos = [] } = useQuery({ queryKey: ['pinv-insumos', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('insumos').select('id,nome,categoria,codigo_interno,unidade_medida,unidade_compra').eq('tenant_id', tenantId); return (data ?? []) as Insumo[] } })
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])

  const sitList = useMemo(() => { const s: string[] = []; if (applied.sit.ativo) s.push('ativo'); if (applied.sit.encerrado) s.push('encerrado'); if (applied.sit.cancelado) s.push('cancelado'); return s }, [applied])
  const { data: invs = [], isLoading, error: qErr } = useQuery({
    queryKey: ['pinv-list', tenantId, lojaId, applied], enabled: !!tenantId && !!lojaId && sitList.length > 0,
    queryFn: async () => {
      let q = supabase.from('inventarios').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false })
      if (lojaId) q = q.eq('loja_id', lojaId)
      q = sitList.length === 1 ? q.eq('status', sitList[0]) : q.in('status', sitList)
      if (applied.dataIni) q = q.gte('data_inicial', applied.dataIni)
      if (applied.dataFim) q = q.lte('data_final', applied.dataFim)
      const { data, error } = await q; if (error) throw error; return (data ?? []) as Inv[]
    },
  })

  // ---- modal de preenchimento ----
  const [inv, setInv] = useState<Inv | null>(null)
  const [linhas, setLinhas] = useState<Linha[]>([])
  const [wide, setWide] = useState(false)
  const [fCat, setFCat] = useState(''); const [fBusca, setFBusca] = useState(''); const [fMostrar, setFMostrar] = useState<'todos' | 'sim' | 'nao'>('todos')

  // salvamento automático: cada número digitado vai pro rascunho do aparelho e pro banco ~1 s depois
  const insumoDe = useRef<Record<string, string>>({})
  // Contagem: leitura estrita ("4.800" ambíguo não é aceito) vale em TODAS as lojas (decisão 09/12).
  const estrito = QTD_ESTRITA
  const leitor = useRef(leitorQtd(estrito)); leitor.current = leitorQtd(estrito)
  const parseQ = (v?: string | null) => leitor.current.parse(v)
  const fmtQ = (n?: number | null) => leitor.current.fmt(n)
  const auto = useAutoSalvarContagem(async (invId, vals) => {
    const rows = Object.entries(vals)
      .filter(([, v]) => !String(v || '').trim() || parseQ(v) != null)   // texto inválido (vermelho) não vai pro banco
      .map(([id, v]) => ({ id, inventario_id: invId, insumo_id: insumoDe.current[id], qtd_contada: String(v || '').trim() ? parseQ(v) : null, tenant_id: tenantId }))
    if (!rows.length) return
    const { error } = await supabase.from('inventario_itens').upsert(rows, { onConflict: 'id' }); if (error) throw error
  })
  const stSalvo = textoStatus(auto.status)

  const abrir = async (i: Inv) => {
    const { data } = await supabase.from('inventario_itens').select('id,inventario_id,insumo_id,qtd_contada').eq('inventario_id', i.id)
    const its = (data ?? []) as InvItem[]
    insumoDe.current = Object.fromEntries(its.map((it) => [it.id, it.insumo_id]))
    const ls = its.map((it) => { const ins = insMap[it.insumo_id]; return { id: it.id, insumo_id: it.insumo_id, codigo: fmtCod(ins?.codigo_interno), nome: ins?.nome || it.insumo_id, categoria: ins?.categoria || '', embalagem: embalagem(ins), unidade: unidade(ins), qtd: it.qtd_contada == null ? '' : fmtQ(Number(it.qtd_contada)) } })   // padrão BR no campo (String(2.125) seria lido como 2125)
    // contagem que ficou só no aparelho (ex.: caiu o login antes de salvar) volta pra tela e é gravada
    const rec = i.contagem_concluida ? {} : auto.recuperar(i.id, Object.fromEntries(ls.map((l) => [l.id, l.qtd])))
    const nRec = Object.keys(rec).length
    setLinhas(nRec ? ls.map((l) => (l.id in rec ? { ...l, qtd: rec[l.id] } : l)) : ls)
    if (nRec) showToast(`${nRec} contagem(ns) que não tinham sido salvas foram recuperadas deste aparelho.`)
    setFCat(''); setFBusca(''); setFMostrar('todos'); setWide(false); setInv(i)
  }
  const cats = useMemo(() => [...new Set(linhas.map((l) => l.categoria).filter(Boolean))].sort(), [linhas])
  const setQtd = (id: string, v: string) => {
    setLinhas((ls) => ls.map((l) => (l.id === id ? { ...l, qtd: v } : l)))
    if (inv && !inv.contagem_concluida) auto.marcar(inv.id, id, v)
  }
  const fechar = () => { void auto.flush(); setInv(null) }
  const lancado = (l: Linha) => l.qtd !== '' && l.qtd != null
  // campo no padrão BR: vírgula = decimal, ponto = milhar ("1.550" = 1550 · "1,55" = 1,55)
  const num = (v: string) => parseQ(v) ?? 0
  const filtradas = useMemo(() => linhas.filter((l) => { if (fCat && l.categoria !== fCat) return false; const b = fBusca.toLowerCase().trim(); if (b && !l.nome.toLowerCase().includes(b) && !l.codigo.includes(b)) return false; if (fMostrar === 'sim' && !lancado(l)) return false; if (fMostrar === 'nao' && lancado(l)) return false; return true }), [linhas, fCat, fBusca, fMostrar])
  // regra ligada: só conta como lançado o número VÁLIDO; inválido/ambíguo não salva (avisado no rodapé)
  const nInval = estrito ? linhas.filter((l) => lancado(l) && parseQ(l.qtd) == null).length : 0
  const total = linhas.length, nLanc = linhas.filter(lancado).length - nInval, pct = total ? Math.round((nLanc / total) * 100) : 0

  const salvarMut = useMutation({
    mutationFn: async () => {
      if (!inv) return
      if (!lojaId) throw new Error('Sua conta não está ligada a uma loja.')
      if (estrito && linhas.some((l) => lancado(l) && parseQ(l.qtd) == null)) throw new Error('Há contagens ambíguas ou inválidas (em vermelho). Ex.: digite 4800 ou 4,8 — nunca "4.800".')
      // parseQ (padrão BR): num() lia "1.550,5" como 1,55
      const rows = linhas.map((l) => ({ id: l.id, inventario_id: inv.id, qtd_contada: lancado(l) ? parseQ(l.qtd) : null, tenant_id: tenantId }))
      const { error } = await supabase.from('inventario_itens').upsert(rows, { onConflict: 'id' }); if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pinv-list'] }); setInv(null); showToast('Contagem salva! O estoque só será ajustado quando o inventário for fechado.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })

  // Concluir = salva a contagem atual E marca que o gerente terminou (vira "Contagem concluída" pro admin).
  const concluirMut = useMutation({
    mutationFn: async () => {
      if (!inv) return
      if (!lojaId) throw new Error('Sua conta não está ligada a uma loja.')
      if (estrito && linhas.some((l) => lancado(l) && parseQ(l.qtd) == null)) throw new Error('Há contagens ambíguas ou inválidas (em vermelho). Ex.: digite 4800 ou 4,8 — nunca "4.800".')
      const rows = linhas.map((l) => ({ id: l.id, inventario_id: inv.id, qtd_contada: lancado(l) ? parseQ(l.qtd) : null, tenant_id: tenantId }))
      const { error: e1 } = await supabase.from('inventario_itens').upsert(rows, { onConflict: 'id' }); if (e1) throw e1
      const { error: e2 } = await supabase.from('inventarios').update({ contagem_concluida: true, concluida_em: new Date().toISOString(), concluida_por: usuario?.nome || null }).eq('id', inv.id); if (e2) throw e2
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pinv-list'] }); setInv((v) => (v ? { ...v, contagem_concluida: true, concluida_em: new Date().toISOString() } : v)); showToast('Contagem concluída! O administrador já vê que está pronta pra encerrar.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })
  const reabrirMut = useMutation({
    mutationFn: async () => { if (!inv) return; const { error } = await supabase.from('inventarios').update({ contagem_concluida: false, concluida_em: null, concluida_por: null }).eq('id', inv.id); if (error) throw error },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pinv-list'] }); setInv((v) => (v ? { ...v, contagem_concluida: false } : v)); showToast('Contagem reaberta — você pode editar e concluir de novo.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })
  const travada = !!inv?.contagem_concluida

  return (
    <div>
      <div className="p-ttl">Inventário</div>
      <div className="p-sub">Consulte os inventários da sua loja e preencha a contagem dos itens.</div>

      <div className="pf-bar">
        <div className="pf-fld"><label>Período</label><PeriodoSelect className="psel-portal" value={perSel} onChange={(v) => { setPerSel(v); setPeriodo(v) }} options={[{ value: 'personalizado', label: 'Personalizado' }, { value: 'mes_atual', label: 'Mês atual' }, { value: 'mes_anterior', label: 'Mês anterior' }]} /></div>
        <div className="pf-fld"><label>De *</label><input type="date" className="p-field" value={dataIni} onChange={(e) => setDataIni(e.target.value)} /></div>
        <div className="pf-fld"><label>Até *</label><input type="date" className="p-field" value={dataFim} onChange={(e) => setDataFim(e.target.value)} /></div>
        <div className="pf-fld"><label>Situação</label>
          <div style={{ display: 'flex', gap: 12 }}>
            <label className="pf-chk"><input type="checkbox" checked={sit.ativo} onChange={(e) => setSit({ ...sit, ativo: e.target.checked })} />Ativo</label>
            <label className="pf-chk"><input type="checkbox" checked={sit.encerrado} onChange={(e) => setSit({ ...sit, encerrado: e.target.checked })} />Encerrado</label>
            <label className="pf-chk"><input type="checkbox" checked={sit.cancelado} onChange={(e) => setSit({ ...sit, cancelado: e.target.checked })} />Cancelado</label>
          </div>
        </div>
        <button className="p-btn p-btn-pri" onClick={() => setApplied({ dataIni, dataFim, sit })}>Consultar</button>
      </div>

      <div className="p-card">
        {sitList.length === 0 ? <div className="p-empty">Selecione ao menos uma situação.</div>
          : isLoading ? <div className="p-empty">Carregando…</div>
            : qErr ? <div className="p-empty" style={{ color: '#b91c1c' }}>Erro: {(qErr as Error).message}</div>
              : invs.length === 0 ? <div className="p-empty">Nenhum inventário encontrado.</div>
                : (
                  <table className="p-tbl">
                    <thead><tr><th>N. Inventário</th><th>Descrição</th><th>D. Inicial</th><th>D. Final</th><th>Situação</th><th className="c">Ações</th></tr></thead>
                    <tbody>
                      {invs.map((i) => { const sc = i.status === 'ativo' ? (i.contagem_concluida ? { bg: '#ecfdf5', c: '#059669', l: 'Contagem concluída' } : { bg: '#fffbeb', c: '#d97706', l: 'Em contagem' }) : (ST[i.status || ''] || { bg: '#f1f5f9', c: '#64748b', l: i.status || '—' }); return (
                        <tr key={i.id} className="clik" onClick={() => abrir(i)}>
                          <td className="mono" style={{ color: '#64748b', fontSize: 12 }}>{i.numero ? `Nº ${i.numero}` : '—'}</td>
                          <td>{i.descricao || 'Inventário'}</td>
                          <td style={{ color: '#64748b', fontSize: 12, whiteSpace: 'nowrap' }}>{fmtData(i.data_inicial)}</td>
                          <td style={{ color: '#64748b', fontSize: 12, whiteSpace: 'nowrap' }}>{fmtData(i.data_final)}</td>
                          <td><span className="p-badge" style={{ background: sc.bg, color: sc.c }}>{sc.l}</span></td>
                          <td className="c">{i.status === 'ativo' ? <button className="p-btn p-btn-pri p-btn-sm" onClick={(e) => { e.stopPropagation(); abrir(i) }}>Preencher</button> : <span style={{ color: '#94a3b8', fontSize: 12 }}>—</span>}</td>
                        </tr>
                      ) })}
                    </tbody>
                  </table>
                )}
      </div>

      {/* ===== modal preenchimento ===== */}
      {inv && (
        <div className="p-ov" onClick={(e) => { if (e.target === e.currentTarget) fechar() }}>
          <div className={'p-modal' + (wide ? ' wide' : '')}>
            <div className="mh">
              <div><h2>{inv.numero ? `Nº ${inv.numero} — ` : ''}{inv.descricao || 'Inventário'}</h2><div className="info">{inv.data_inicial ? `Período: ${fmtData(inv.data_inicial)} a ${fmtData(inv.data_final)}` : ''}</div></div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="p-btn p-btn-sm" onClick={() => setWide((w) => !w)}>{wide ? '↙ Recolher' : '⤢ Expandir'}</button>
                <button className="p-mx" onClick={fechar}>✕</button>
              </div>
            </div>
            <div className="mb">
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
                <select className="p-field" value={fCat} onChange={(e) => setFCat(e.target.value)}><option value="">Todas as categorias</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                <input className="p-field" style={{ flex: 1, minWidth: 160 }} placeholder="Buscar por nome ou código…" value={fBusca} onChange={(e) => setFBusca(e.target.value)} />
                <div style={{ display: 'flex', gap: 10 }}>
                  {(['todos', 'sim', 'nao'] as const).map((m) => <label key={m} className="pf-chk"><input type="radio" name="inv-mostrar" checked={fMostrar === m} onChange={() => setFMostrar(m)} style={{ accentColor: '#f97316' }} />{m === 'todos' ? 'Todos' : m === 'sim' ? 'Lançados' : 'Não lançados'}</label>)}
                </div>
              </div>
              <table className="p-tbl">
                <thead><tr><th>Código</th><th>Item</th><th>Embalagem</th><th>Un.</th><th className="r">Q. Contada</th><th className="r">Q. Sistema</th><th className="r">Saldo</th></tr></thead>
                <tbody>
                  {!linhas.length ? <tr><td colSpan={7} className="p-empty">Nenhum item neste inventário. Contate o administrador.</td></tr>
                    : !filtradas.length ? <tr><td colSpan={7} className="p-empty">Nenhum item para este filtro.</td></tr>
                      : filtradas.map((l) => { const c = parseQ(l.qtd) ?? 0; const invalido = !!String(l.qtd || '').trim() && parseQ(l.qtd) == null; return (
                        <tr key={l.id}>
                          <td className="mono" style={{ fontSize: 11 }}>{l.codigo}</td>
                          <td>{l.nome}</td>
                          <td style={{ fontSize: 12 }}>{l.embalagem}</td>
                          <td>{l.unidade}</td>
                          <td className="r"><input type="text" inputMode="decimal" className="p-qtd" title={(estrito && analisarQtd(l.qtd).status === 'ambiguo' ? msgAmbiguo(l.qtd, l.unidade) : estrito ? 'Digite sem ponto de milhar: 4800 ou 4,8' : 'Padrão brasileiro: 1.550 = mil quinhentos e cinquenta · 1,55 = um vírgula cinquenta e cinco')} placeholder="0,000" value={l.qtd} readOnly={travada} onChange={(e) => setQtd(l.id, e.target.value)} onBlur={() => { const n = parseQ(l.qtd); if (n != null) setQtd(l.id, fmtQ(n)) }} style={travada ? { background: '#f1f5f9', color: '#64748b' } : invalido ? { borderColor: '#e11d48', color: '#e11d48' } : undefined} /></td>
                          <td className="r mono">0,000</td>
                          <td className="r mono">{(c >= 0 ? '+' : '') + c.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</td>
                        </tr>
                      ) })}
                </tbody>
              </table>
            </div>
            <div className="mf">
              <div className="p-prog">
                <div className="txt"><span>{nLanc} de {total}</span><span>{pct}% concluído</span></div>
                <div className="p-prog-bar-wrap"><div className="p-prog-bar" style={{ width: pct + '%' }} /></div>
              </div>
              {travada ? <>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8, background: '#ecfdf5', color: '#059669', fontSize: 12.5, fontWeight: 700 }}>✓ Contagem concluída{inv.concluida_em ? ` em ${fmtData(inv.concluida_em)}` : ''}</span>
                <button className="p-btn" onClick={() => setInv(null)}>Fechar</button>
                <button className="p-btn" disabled={reabrirMut.isPending} onClick={() => reabrirMut.mutate()}>{reabrirMut.isPending ? 'Reabrindo…' : '↺ Reabrir pra editar'}</button>
              </> : <>
                {nInval > 0 ? <span style={{ fontSize: 12, fontWeight: 600, color: '#e11d48' }}>{nInval} contagem(ns) inválida(s) — não salva(s)</span>
                  : stSalvo && <span style={{ fontSize: 12, fontWeight: 600, color: stSalvo.cor }}>{stSalvo.txt}</span>}
                <button className="p-btn" onClick={fechar}>Fechar</button>
                <button className="p-btn" disabled={salvarMut.isPending || total === 0} onClick={() => salvarMut.mutate()}>{salvarMut.isPending ? 'Salvando…' : 'Salvar'}</button>
                <button className="p-btn p-btn-pri" disabled={concluirMut.isPending || total === 0} onClick={() => concluirMut.mutate()}>{concluirMut.isPending ? 'Concluindo…' : '✓ Concluir contagem'}</button>
              </>}
            </div>
          </div>
        </div>
      )}

      {toast && <div className={'p-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  )
}
