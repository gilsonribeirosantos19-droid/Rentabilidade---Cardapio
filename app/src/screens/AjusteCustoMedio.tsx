import { useMemo, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { SearchSelect } from '../components/SearchSelect'
import { brl } from '../lib/format'
import { fmtDH, isoD } from '../lib/date'
import './estoque.css'
import { NumInput } from '../components/NumInput'
import { NUM_ESTRITO } from '../lib/qtd'

type Insumo = { id: string; nome: string }
type Loja = { id: string; nome: string }
type Saldo = { insumo_id: string; loja_id: string; quantidade?: number; custo_medio?: number }
// Proteção do ajuste (E2.6b · S3): o banco devolve, por loja, se o usuário tem a permissão especial,
// se o mês está fechado e o impacto em R$ (quantidade × diferença). Sem a proteção instalada → modo antigo.
type SimLoja = { loja_id: string; loja: string; quantidade: number; custo_atual?: number | null; permitido: boolean; mes_fechado: boolean; impacto?: number | null; variacao_pct?: number | null; valor_anterior?: number | null; valor_novo?: number | null; estoque_negativo?: boolean; sem_custo_anterior?: boolean }
type Sim = { instalado: boolean; pode_ajustar?: boolean; competencia?: string; data_ajuste?: string; categorias?: { k: string; t: string }[]; lojas?: SimLoja[]; impacto_total?: number | null }
type Log = { insumo_id?: string; loja_id?: string; custo_anterior?: number; custo_novo?: number; criado_em?: string }

export function AjusteCustoMedio() {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('ajustes/custo')   // Somente Leitura = não grava ajuste
  const qc = useQueryClient()
  const [insumoId, setInsumoId] = useState('')
  const [data, setData] = useState(isoD(new Date()))
  const [novo, setNovo] = useState('')
  const [probNovo, setProbNovo] = useState<string | null>(null)   // custo ambíguo/inválido (números estritos) → bloqueia o Salvar
  const [motivo, setMotivo] = useState('')
  const [categoria, setCategoria] = useState('')
  const [busca, setBusca] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [logDe, setLogDe] = useState(isoD(new Date(new Date().getFullYear(), new Date().getMonth(), 1)))
  const [logAte, setLogAte] = useState(isoD(new Date()))
  const { toast, setToast, showToast } = useToastTipo(3200)

  const { data: insumos = [] } = useQuery({ queryKey: ['cm-ins', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: lojas = [] } = useQuery({ queryKey: ['cm-lojas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id,nome').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Loja[] } })
  const { data: saldos = [] } = useQuery({ queryKey: ['cm-sld', tenantId, insumoId], enabled: !!tenantId && !!insumoId, queryFn: async () => { const { data } = await supabase.from('saldo_estoque').select('insumo_id,loja_id,quantidade,custo_medio').eq('tenant_id', tenantId).eq('insumo_id', insumoId); return (data ?? []) as Saldo[] } })
  // Histórico REAL: os ajustes de custo médio são gravados como movimento em entradas_estoque
  // (tipo 'ajuste', quantidade 0, custo_unitario = novo custo). A tabela ajustes_custo_medio não é usada.
  const { data: logs = [] } = useQuery({ queryKey: ['cm-log', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('entradas_estoque').select('insumo_id,loja_id,custo_unitario,criado_em').eq('tenant_id', tenantId).eq('tipo', 'ajuste').eq('quantidade', 0).order('criado_em', { ascending: false }).limit(100); return ((data ?? []) as { insumo_id?: string; loja_id?: string; custo_unitario?: number; criado_em?: string }[]).map((e) => ({ insumo_id: e.insumo_id, loja_id: e.loja_id, custo_novo: e.custo_unitario, custo_anterior: undefined, criado_em: e.criado_em })) as Log[] } })

  const novoOk = !probNovo && parseFloat(novo) > 0
  const { data: sim } = useQuery({
    queryKey: ['cm-sim', tenantId, insumoId, novoOk ? +parseFloat(novo).toFixed(6) : null, data], enabled: !!tenantId, retry: false,
    queryFn: async (): Promise<Sim> => {
      const { data: r, error } = await supabase.rpc('simular_ajuste_custo_medio', { p: {
        tenant_id: tenantId, insumo_id: insumoId || null, custo_novo: novoOk ? +parseFloat(novo).toFixed(6) : null,
      } })
      if (error) { if (/simular_ajuste_custo_medio|PGRST202|Could not find the function/i.test((error.code || '') + ' ' + error.message)) return { instalado: false }; throw error }
      return r as Sim
    },
  })
  const protegido = sim?.instalado === true
  const simLoja = useMemo(() => Object.fromEntries((sim?.lojas || []).map((x) => [x.loja_id, x])) as Record<string, SimLoja>, [sim])
  const bloqueada = (id: string) => protegido && (!simLoja[id]?.permitido || !!simLoja[id]?.mes_fechado)
  const semPermissao = protegido && sim?.pode_ajustar === false
  // valorização das lojas marcadas (estoque negativo fica fora da soma: impacto não calculado)
  const tot = useMemo(() => {
    if (!protegido || !novoOk) return null
    let ant = 0, nov = 0, neg = 0
    sel.forEach((id) => { const x = simLoja[id]; if (!x) return; if (x.estoque_negativo) { neg++; return } ant += x.valor_anterior || 0; nov += x.valor_novo || 0 })
    return { ant, nov, imp: Math.round((nov - ant) * 100) / 100, neg }
  }, [protegido, novoOk, sel, simLoja])
  const pct = (v?: number | null) => v == null ? '' : (v > 0 ? '+' : '') + v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%'

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i.nome])) as Record<string, string>, [insumos])
  const insByNome = useMemo(() => { const m: Record<string, string> = {}; insumos.forEach((i) => { m[i.nome] = i.id }); return m }, [insumos])
  const lojaMap = useMemo(() => Object.fromEntries(lojas.map((l) => [l.id, l.nome])) as Record<string, string>, [lojas])
  const saldoDe = (lojaId: string) => saldos.find((s) => s.loja_id === lojaId) || { quantidade: 0, custo_medio: 0 }
  const novoNum = parseFloat(novo)

  const vis = useMemo(() => lojas.filter((l) => (l.nome || '').toLowerCase().includes(busca.toLowerCase())), [lojas, busca])
  const logsFiltrados = useMemo(() => logs.filter((r) => { const d = (r.criado_em || '').split('T')[0]; return (!logDe || d >= logDe) && (!logAte || d <= logAte) }), [logs, logDe, logAte])

  const trocarInsumo = (id: string) => { setInsumoId(id); setSel(new Set()) }
  const toggleLoja = (id: string, on: boolean) => setSel((prev) => { const n = new Set(prev); on ? n.add(id) : n.delete(id); return n })
  const toggleTodas = (on: boolean) => setSel(on ? new Set(lojas.filter((l) => !bloqueada(l.id)).map((l) => l.id)) : new Set())
  const limpar = () => { setInsumoId(''); setNovo(''); setMotivo(''); setCategoria(''); setBusca(''); setSel(new Set()) }

  const salvarMut = useMutation({
    mutationFn: async () => {
      if (!insumoId) throw new Error('Selecione um insumo.')
      if (probNovo) throw new Error(probNovo)
      if (!(novoNum > 0)) throw new Error('Informe o novo custo médio.')
      const selecionadas = [...sel]; if (!selecionadas.length) throw new Error('Selecione ao menos uma loja.')
      if (protegido) {
        if (semPermissao) throw new Error('Você não tem a permissão especial "Ajustar custo médio". Peça a um administrador (Configurações › Usuários).')
        if (!categoria) throw new Error('Escolha a categoria do ajuste.')
        if (motivo.trim().length < 15) throw new Error('Descreva o motivo do ajuste (mínimo 15 caracteres).')
        const bloq = selecionadas.filter(bloqueada).map((id) => lojaMap[id] || id)
        if (bloq.length) throw new Error('Sem permissão ou mês fechado em: ' + bloq.join(', '))
      }
      // E2 etapa 3: ajuste PELO MOTOR no banco — muda SÓ o custo (antes regravava também a quantidade
      // lida na tela; se houve movimento no meio, a quantidade voltava atrás). Tudo-ou-nada em todas as lojas.
      // Protegido: data SEMPRE hoje (o banco decide) + conferência do que a simulação mostrou (saldo e custo
      // de cada loja). Se mudou no meio, o banco recusa e a tela recarrega para nova revisão.
      const { error } = await supabase.rpc('ajustar_custo_medio', { p: protegido ? {
        tenant_id: tenantId, insumo_id: insumoId, lojas: selecionadas, custo_novo: +novoNum.toFixed(6),
        motivo: motivo.trim(), categoria, chave: crypto.randomUUID(),
        conferencia: selecionadas.map((id) => ({ loja_id: id, quantidade: simLoja[id]?.quantidade ?? 0, custo_atual: simLoja[id]?.custo_atual ?? null })),
      } : {
        tenant_id: tenantId, insumo_id: insumoId, lojas: selecionadas, custo_novo: +novoNum.toFixed(6),
        motivo: motivo.trim() || null, criado_em: data + 'T12:00:00.000Z', chave: crypto.randomUUID(),
      } })
      if (error) {
        if (/mudou desde a simulação/i.test(error.message)) qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return k === 'cm-sim' || k === 'cm-sld' } })
        throw error
      }
      return selecionadas.length
    },
    onSuccess: (n) => { showToast(`Custo médio ajustado em ${n} loja(s)! Ajuste registrado na auditoria.`, 'ok'); limpar(); qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /cm-|sald|mov|kardex|custo/i.test(k) } }) },
    onError: (e: Error) => showToast(e.message, 'err'),
  })

  return (
    <div className="est-screen">
      <div className="adj-tbar" style={{ maxWidth: 920 }}>
        {canEdit ? <>
          <button className="adj-tbtn txt pri" title={semPermissao ? 'Sem a permissão especial "Ajustar custo médio"' : 'Salvar ajuste'} disabled={salvarMut.isPending || semPermissao} onClick={() => salvarMut.mutate()}>{salvarMut.isPending ? 'Salvando…' : 'Salvar'}</button>
          <button className="adj-tbtn txt" title="Limpar / novo" onClick={limpar}>Limpar</button>
        </> : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20 }}>👁 Somente leitura</span>}
      </div>

      {canEdit && semPermissao && <div style={{ maxWidth: 920, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 8, padding: '8px 12px', fontSize: 12.5, marginBottom: 10 }}>
        Você não tem a permissão especial <b>Ajustar custo médio</b>. O ajuste altera o custo oficial do estoque e o CMV — peça a um administrador (Configurações › Usuários).
      </div>}
      <div className="adj-card" style={{ maxWidth: 920 }}>
        <div className="adj-sec-head">▣ Informações do Ajuste</div>
        <div className="adj-grid">
          <div className="adj-fg"><label>Insumo *</label><SearchSelect value={insumoId ? (insMap[insumoId] || '') : ''} options={['Selecione um insumo...', ...insumos.map((i) => i.nome)]} placeholder="Selecione um insumo..." onChange={(nm) => trocarInsumo(nm === 'Selecione um insumo...' ? '' : (insByNome[nm] || ''))} /></div>
          <div className="adj-fg"><label>Data do Ajuste *</label><input type="date" value={protegido ? (sim?.data_ajuste || isoD(new Date())) : data} disabled={protegido} title={protegido ? 'O ajuste de custo vale sempre para hoje. Correções de meses anteriores seguem pelo Fechamento ou pelo saneamento.' : undefined} onChange={(e) => setData(e.target.value)} /></div>
          <div className="adj-fg"><label>Novo Custo Médio (R$/KG) *</label><NumInput min="0.01" step="0.01" placeholder="0,00" estrito={NUM_ESTRITO} rotulo="Novo custo médio" onProblema={setProbNovo} value={novo} onChange={(e) => setNovo(e.target.value)} /></div>
          {protegido && <div className="adj-fg"><label>Categoria *</label><select value={categoria} onChange={(e) => setCategoria(e.target.value)}><option value="">Selecione…</option>{(sim?.categorias || []).map((c) => <option key={c.k} value={c.k}>{c.t}</option>)}</select></div>}
          <div className="adj-fg" style={protegido ? { gridColumn: '1 / -1' } : undefined}><label>{protegido ? 'Justificativa *' : 'Motivo / observação'}</label><input placeholder={protegido ? 'Descreva o que aconteceu (ex.: nota 1234 lançada com preço da caixa em vez do kg)' : 'Ex.: correção de nota, contagem…'} value={motivo} onChange={(e) => setMotivo(e.target.value)} /></div>
        </div>

        <div style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: '#94a3b8' }}>Lojas — marque onde aplicar</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>{sel.size} loja(s) selecionada(s)</div>
          </div>
          <input className="cm-grid-search" placeholder="Digite um texto para pesquisar..." value={busca} onChange={(e) => setBusca(e.target.value)} />
          <div className="cm-grid-wrap">
            <table className="cm-grid">
              <thead><tr>
                <th className="c-sel"><input type="checkbox" checked={lojas.length > 0 && sel.size === lojas.length} onChange={(e) => toggleTodas(e.target.checked)} /></th>
                <th>Loja</th>{protegido && <th className="c-num">Saldo</th>}<th className="c-num">Custo Médio Atual</th><th className="c-num">Novo Valor</th>{protegido && <th className="c-num">Impacto na valorização</th>}<th>Situação</th>
              </tr></thead>
              <tbody>
                {!insumoId ? <tr><td colSpan={protegido ? 7 : 5} className="cm-grid-empty">Selecione um insumo primeiro</td></tr>
                  : vis.length === 0 ? <tr><td colSpan={protegido ? 7 : 5} className="cm-grid-empty">Nenhuma loja encontrada.</td></tr>
                  : vis.map((l) => {
                    const s = saldoDe(l.id); const on = sel.has(l.id); const sl = simLoja[l.id]; const bloq = bloqueada(l.id)
                    return (
                      <tr key={l.id} className={on ? 'sel' : ''}>
                        <td className="c-sel"><input type="checkbox" checked={on} disabled={bloq && !on} onChange={(e) => toggleLoja(l.id, e.target.checked)} /></td>
                        <td>{l.nome}</td>
                        {protegido && <td className="c-num">{sl ? sl.quantidade.toLocaleString('pt-BR', { maximumFractionDigits: 3 }) : '—'}</td>}
                        <td className="c-num">{s.custo_medio ? brl(s.custo_medio) : '—'}</td>
                        <td className="c-num">{(on && novoNum > 0) ? <span style={{ color: '#16a34a', fontWeight: 600 }}>{brl(novoNum)}{protegido && sl && <small style={{ color: '#64748b', fontWeight: 400, marginLeft: 4 }}>{sl.sem_custo_anterior ? '(sem custo anterior)' : pct(sl.variacao_pct)}</small>}</span> : '—'}</td>
                        {protegido && <td className="c-num">{!on || !sl || !novoOk ? '—'
                          : sl.estoque_negativo ? <span style={{ color: '#b45309' }} title="Estoque negativo: regularize a quantidade pelo inventário">não calculado</span>
                          : <span title={`Valorização ${brl(sl.valor_anterior)} → ${brl(sl.valor_novo)}`}>{brl(sl.impacto)}</span>}</td>}
                        <td>{protegido && sl && !sl.permitido ? <span style={{ color: '#94a3b8' }}>Sem permissão</span>
                          : protegido && sl?.mes_fechado ? <span style={{ color: '#b45309' }}>Mês fechado</span>
                          : on ? <span style={{ color: '#16a34a' }}>● Será ajustada</span> : <span style={{ color: '#94a3b8' }}>—</span>}</td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
          {tot && sel.size > 0 && <div style={{ marginTop: 8, fontSize: 12.5, color: '#475569', textAlign: 'right', lineHeight: 1.6 }}>
            Valorização do estoque ({sel.size} loja(s)): {brl(tot.ant)} → {brl(tot.nov)} · <b>Impacto na valorização do estoque: {brl(tot.imp)}</b>
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>quantidade em estoque × diferença de custo — não é prejuízo nem economia{tot.neg > 0 ? ` · ${tot.neg} loja(s) com estoque negativo: impacto não calculado (regularize pelo inventário)` : ''}</div>
          </div>}
        </div>
      </div>

      <div className="adj-card" style={{ maxWidth: 920 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <div className="adj-sec-head" style={{ margin: 0 }}>Histórico de Ajustes</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>Período:<input type="date" className="field" style={{ height: 30 }} value={logDe} onChange={(e) => setLogDe(e.target.value)} />até<input type="date" className="field" style={{ height: 30 }} value={logAte} onChange={(e) => setLogAte(e.target.value)} /></div>
        </div>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Data</th><th>Insumo</th><th>Loja</th><th className="r">Anterior</th><th className="r">Novo</th></tr></thead>
          <tbody>
            {logsFiltrados.length === 0 ? <tr><td colSpan={5} className="empty">Nenhum ajuste encontrado.</td></tr>
              : logsFiltrados.map((r, i) => <tr key={i}><td className="mono" style={{ fontSize: 12 }}>{fmtDH(r.criado_em)}</td><td>{insMap[r.insumo_id || ''] || '—'}</td><td style={{ fontSize: 12, color: '#64748b' }}>{lojaMap[r.loja_id || ''] || '—'}</td><td className="r mono" style={{ color: '#94a3b8' }}>{brl(r.custo_anterior)}</td><td className="r mono"><span className="badge b-cm">{brl(r.custo_novo)}</span></td></tr>)}
          </tbody>
        </table></div>
      </div>

      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
