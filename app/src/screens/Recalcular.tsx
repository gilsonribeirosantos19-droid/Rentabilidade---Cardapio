import { useEffect, useMemo, useRef, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { brl, fmtQtdBR } from '../lib/format'
import './estoque.css'

type Insumo = { id: string; nome: string; unidade_medida?: string; unidade_compra?: string; rendimento_pct?: number; preco_compra?: number }
type Loja = { id: string; nome: string }
type SimItem = { insumo_id: string; nome?: string; quantidade?: number; custo_atual: number; custo_novo: number }
type Sim = { lojaId: string; analisados: number; divergentes: number; itens: SimItem[]; token: string }

export function Recalcular() {
  const { tenantId } = useAuth()
  const qc = useQueryClient()
  const [sim, setSim] = useState<Sim[] | null>(null); const [motivo, setMotivo] = useState('')
  const [lojaSel, setLojaSel] = useState<Set<string>>(new Set())
  const [alvoIns, setAlvoIns] = useState('')
  const [result, setResult] = useState('')
  const [dropOpen, setDropOpen] = useState(false)
  const dropRef = useRef<HTMLDivElement>(null)
  const { toast, setToast, showToast } = useToastTipo(3200)

  const { data: insumos = [] } = useQuery({ queryKey: ['rc-ins', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,unidade_compra,rendimento_pct,preco_compra').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: lojas = [] } = useQuery({ queryKey: ['rc-lojas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id,nome').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Loja[] } })

  const toggleLoja = (id: string, on: boolean) => setLojaSel((prev) => { const n = new Set(prev); on ? n.add(id) : n.delete(id); return n })
  const toggleTodas = (on: boolean) => setLojaSel(on ? new Set(lojas.map((l) => l.id)) : new Set())

  // CONTENÇÃO 09/12/2026 (aprovada pelo dono): recálculo em 2 passos e SÓ do CUSTO.
  // 1) Simular: o banco mostra item a item custo atual × recalculado (não grava nada).
  // 2) Aplicar: exige motivo + a MESMA simulação (se alguém movimentou nesse meio tempo, o banco recusa).
  // A quantidade NUNCA é alterada. Sem "plano B" no navegador (ele gravava o saldo direto).
  // "Recalcular ficha" desligado até o motor separar custo teórico da ficha × custo do estoque.
  const simMut = useMutation({
    mutationFn: async () => {
      const lojaIds = [...lojaSel]; if (!lojaIds.length) throw new Error('Selecione ao menos uma loja.')
      const out: Sim[] = []
      for (const lId of lojaIds) {
        const { data, error } = await supabase.rpc('simular_recalc_custo_medio', { p_loja: lId, p_insumos: alvoIns ? [alvoIns] : null })
        if (error) throw new Error(error.message)
        const d = data as Omit<Sim, 'lojaId'>
        out.push({ ...d, lojaId: lId })
      }
      return out
    },
    onSuccess: (out) => { setSim(out); setResult(''); const n = out.reduce((a, s) => a + s.divergentes, 0); showToast(n ? `${n} item(ns) com custo diferente do histórico.` : 'Nenhuma diferença encontrada.', 'ok') },
    onError: (e: Error) => showToast(e.message, 'err'),
  })

  const aplicarMut = useMutation({
    mutationFn: async () => {
      if (!sim) throw new Error('Simule antes de aplicar.')
      if (motivo.trim().length < 10) throw new Error('Informe o motivo do recálculo (mínimo 10 caracteres).')
      const alvo = sim.filter((s) => s.divergentes > 0)
      const total = alvo.reduce((a, s) => a + s.divergentes, 0)
      if (!total) throw new Error('Nada a aplicar.')
      if (!confirm(`Aplicar o novo custo médio em ${total} item(ns)?\n\nSó o CUSTO muda — a quantidade em estoque não é alterada.\nFica registrado com o seu nome e o motivo.`)) throw new Error('__cancel__')
      let n = 0
      for (const s of alvo) {
        const { data, error } = await supabase.rpc('aplicar_recalc_custo_medio', { p_loja: s.lojaId, p_insumos: alvoIns ? [alvoIns] : null, p_token: s.token, p_motivo: motivo.trim() })
        if (error) throw new Error(error.message)
        n += Number((data as { aplicados?: number })?.aplicados) || 0
      }
      return n
    },
    onSuccess: (n) => {
      setResult(`✓ Custo médio atualizado em ${n} item(ns). A quantidade em estoque não foi alterada.`); setSim(null); setMotivo('')
      showToast('Recálculo aplicado!', 'ok')
      qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|mov|kardex|custo|rc-|fich/i.test(k) } })
    },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast(e.message, 'err') },
  })
  // mudou a seleção → a simulação anterior não vale mais
  useEffect(() => { setSim(null) }, [lojaSel, alvoIns])

  const podeAplicar = !!sim && sim.some((s) => s.divergentes > 0) && motivo.trim().length >= 10
  const lojaLabel = useMemo(() => { if (!lojaSel.size) return 'Selecione as lojas...'; if (lojaSel.size === lojas.length) return 'Todas as lojas'; if (lojaSel.size === 1) return lojas.find((l) => lojaSel.has(l.id))?.nome || '1 loja'; return `${lojaSel.size} lojas selecionadas` }, [lojaSel, lojas])
  useEffect(() => { if (!dropOpen) return; const h = (e: MouseEvent) => { if (dropRef.current && !dropRef.current.contains(e.target as Node)) setDropOpen(false) }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h) }, [dropOpen])

  return (
    <div className="est-screen">
      <div className="adj-tbar" style={{ maxWidth: 680 }}>
        <button className="adj-tbtn txt pri" title="Simular (não grava nada)" disabled={simMut.isPending || aplicarMut.isPending} onClick={() => simMut.mutate()}>{simMut.isPending ? 'Simulando…' : '1. Simular'}</button>
        <button className="adj-tbtn txt" title="Aplicar o custo simulado (exige motivo)" disabled={!podeAplicar || aplicarMut.isPending} onClick={() => aplicarMut.mutate()}>{aplicarMut.isPending ? 'Aplicando…' : '2. Aplicar'}</button>
        <button className="adj-tbtn txt" title="Limpar" onClick={() => { setLojaSel(new Set()); setAlvoIns(''); setSim(null); setMotivo(''); setResult('') }}>Limpar</button>
      </div>

      <div className="adj-card" style={{ maxWidth: 680 }}>
        <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.5, paddingBottom: 14, marginBottom: 16, borderBottom: '1px solid #e2e8f0' }}>
          <b style={{ color: '#0f172a' }}>Recalcular custo médio</b> — refaz o custo pelo histórico de entradas e saídas. Primeiro <b>simule</b> (não grava nada); se estiver certo, <b>aplique</b> com um motivo. <b>A quantidade em estoque nunca é alterada.</b>
          <div style={{ marginTop: 6, color: '#94a3b8' }}>O recálculo do custo das fichas de processado está desligado temporariamente (volta com o novo motor de custo).</div>
        </div>

        <div className="adj-fg" style={{ maxWidth: 340 }}><label>Loja</label>
          <div ref={dropRef} style={{ position: 'relative' }}>
            <button type="button" className="rc-loja-btn" onClick={() => setDropOpen((o) => !o)}><span style={{ color: lojaSel.size ? '#0f172a' : '#94a3b8' }}>{lojaLabel}</span><span style={{ color: '#94a3b8' }}>▾</span></button>
            {dropOpen && <div className="rc-loja-drop">
              <label style={{ fontWeight: 700 }}><input type="checkbox" checked={lojas.length > 0 && lojaSel.size === lojas.length} onChange={(e) => toggleTodas(e.target.checked)} /> Todas as lojas</label>
              {lojas.map((l) => <label key={l.id}><input type="checkbox" checked={lojaSel.has(l.id)} onChange={(e) => toggleLoja(l.id, e.target.checked)} /> {l.nome}</label>)}
            </div>}
          </div>
        </div>

        <div style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '12px 14px', marginTop: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: '#94a3b8', marginBottom: 8 }}>● Custo Médio — quais insumos</div>
          <div className="adj-fg"><label>Insumo</label><select value={alvoIns} onChange={(e) => setAlvoIns(e.target.value)}><option value="">Todos os itens</option>{insumos.map((i) => <option key={i.id} value={i.id}>{i.nome}</option>)}</select></div>
        </div>

        {sim && <div style={{ marginTop: 14 }}>
          {sim.map((s) => (
            <div key={s.lojaId} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>{lojas.find((l) => l.id === s.lojaId)?.nome || 'Loja'} — {s.analisados} item(ns) analisado(s), {s.divergentes} com custo diferente do histórico</div>
              {s.divergentes > 0 && <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>Insumo</th><th className="r">Quantidade (não muda)</th><th className="r">Custo atual</th><th className="r">Custo recalculado</th><th className="r">Diferença</th></tr></thead>
                <tbody>{s.itens.map((it) => {
                  const d = it.custo_atual > 0 ? (it.custo_novo - it.custo_atual) / it.custo_atual * 100 : null
                  return <tr key={it.insumo_id}><td>{it.nome || it.insumo_id}</td><td className="r">{fmtQtdBR(it.quantidade ?? 0)}</td><td className="r">{brl(it.custo_atual)}</td><td className="r">{brl(it.custo_novo)}</td><td className="r" style={{ color: d != null && Math.abs(d) >= 10 ? '#dc2626' : undefined }}>{d == null ? '—' : `${d > 0 ? '+' : ''}${d.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`}</td></tr>
                })}</tbody>
              </table></div>}
            </div>
          ))}
          {sim.some((s) => s.divergentes > 0) && <div className="adj-fg" style={{ marginTop: 8 }}><label>Motivo do recálculo (obrigatório para aplicar)</label><input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: custo ficou errado após nota lançada em duplicidade" /></div>}
        </div>}

        {result && <div className="ci-banner" style={{ marginTop: 14, whiteSpace: 'pre-line' }}>{result}</div>}
      </div>

      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
