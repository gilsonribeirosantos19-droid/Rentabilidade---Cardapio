import { useMemo, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { SearchSelect } from '../components/SearchSelect'
import { brl } from '../lib/format'
import { fmtDH } from '../lib/date'
import './estoque.css'
import { NumInput } from '../components/NumInput'
import { NUM_ESTRITO } from '../lib/qtd'

// E2.8 parte 2 — Retificação pela origem. O lançamento original NUNCA é apagado nem alterado:
// o banco grava um contra-lançamento ligado a ele e o lançamento correto ao lado, recalcula o custo
// pela data efetiva e revaloriza (em nova versão) os inventários atingidos. A contagem é preservada.
// Fluxo obrigatório: simular → revisar o efeito → confirmar com motivo (o banco recusa se algo mudou).
// Permissão: especial "Retificar lançamentos" na loja + autorização da operação de origem (o banco confere).

type Insumo = { id: string; nome: string; unidade_medida?: string }
type Loja = { id: string; nome: string }
type Ent = { id: string; tipo?: string; quantidade: number; custo_unitario: number; criado_em: string; observacao?: string; estorno_de?: string | null; nfe_numero?: string | null }
type Sai = { id: string; tipo?: string; quantidade: number; criado_em: string; motivo?: string; estorno_de?: string | null }
type Linha = { tabela: 'entradas_estoque' | 'saidas_estoque'; id: string; data: string; tipo: string; qtd: number; custo?: number; desc: string; elegivel: boolean; porque?: string }
type Edit = { on: boolean; q: string; v: string; probQ?: string | null; probV?: string | null }
type Mes = { competencia: string; compras_antes: number; compras_depois: number; custo_fim_mes_antes: number; custo_fim_mes_depois: number; cmv_efeito: number; fechada: boolean; entrada_transf_efeito?: number; saida_transf_efeito?: number }
type Inv = { inventario_id: string; data: string; qtd_contada: number; custo_gravado: number; custo_novo: number; valor_antes: number; valor_depois: number; revaloriza: boolean }
type Transf = { transferencia_id: string; data: string; quantidade: number; destino?: string; custo_gravado: number; custo_antes?: number | null; custo_depois?: number | null; corrige?: boolean; simulacao_destino?: Sim | null }
type Sim = {
  ok: boolean; bloqueios: string[]; avisos: string[]; assinatura: string | null; itens?: unknown[]
  abertura_kardex?: { data?: string | null; gravado?: number | null; reconstrucao_antes?: number | null; depois?: number | null }
  hoje?: { qtd_antes: number; qtd_depois: number; custo_antes: number; custo_depois: number }
  meses?: Mes[]; inventarios?: Inv[]; transferencias_producao?: number; fichas?: number; custo_teorico_registros?: number; tem_antes_do_kardex?: boolean
  transferencias?: Transf[]
}
type Ret = { id: string; insumo_id: string; loja_id: string; motivo: string; evidencia?: string | null; criado_por_nome?: string | null; criado_em: string; resultado?: { custo_antes?: number; custo_depois?: number } | null; origem_retificacao_id?: string | null }

const n4 = (v?: number | null) => v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 4 })
const cst = (v?: number | null) => v == null ? '—' : 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const mes = (c: string) => c.split('-').reverse().join('/')
// E2.8 · cadeia das transferências: cada transferência corrigida traz a simulação da loja de destino (que pode ter as suas)
type NoCadeia = { nivel: number; loja: string; t: Transf }
const cadeia = (s: Sim | null | undefined, loja: string, nivel = 0): NoCadeia[] => (s?.transferencias || []).flatMap((t) =>
  [{ nivel, loja, t }, ...(t.corrige && t.simulacao_destino ? cadeia(t.simulacao_destino, t.destino || 'destino', nivel + 1) : [])])
const lojasCadeia = (s: Sim, loja: string): { loja: string; sim: Sim }[] => [{ loja, sim: s },
  ...(s.transferencias || []).filter((t) => t.corrige && t.simulacao_destino).flatMap((t) => lojasCadeia(t.simulacao_destino as Sim, t.destino || 'destino'))]

export function RetificacaoLancamentos() {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const qc = useQueryClient()
  const [lojaId, setLojaId] = useState('')
  const [insumoId, setInsumoId] = useState('')
  const [ed, setEd] = useState<Record<string, Edit>>({})
  const [sim, setSim] = useState<Sim | null>(null)
  const [simErro, setSimErro] = useState('')
  const [motivo, setMotivo] = useState('')
  const [evid, setEvid] = useState('')
  const { toast, showToast } = useToastTipo(4200)

  const { data: insumos = [] } = useQuery({ queryKey: ['rt-ins', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: lojas = [] } = useQuery({ queryKey: ['rt-lojas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id,nome').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Loja[] } })
  // a tela só libera quem tem a permissão especial "Retificar lançamentos" em alguma loja (o banco exige a mesma coisa ao gravar);
  // tela recém-criada não tem linha na matriz dos grupos, então a matriz sozinha não basta para travar quem é só leitura
  const { data: esp = {} } = useQuery({ queryKey: ['rt-esp', tenantId, lojas.map((l) => l.id).join(',')], enabled: !!tenantId && lojas.length > 0, staleTime: 60_000,
    queryFn: async () => { const out: Record<string, boolean> = {}; for (const l of lojas) { const { data, error } = await supabase.rpc('tem_permissao_especial', { p_permissao: 'retificar_lancamentos', p_loja: l.id }); out[l.id] = !error && !!data } return out } })
  const canEdit = podeEditar('ajustes/retificacao') && Object.values(esp).some(Boolean)
  const podeNaLoja = !!lojaId && !!esp[lojaId]
  const pronto = !!tenantId && !!lojaId && !!insumoId
  const { data: ents = [] } = useQuery({ queryKey: ['rt-ent', tenantId, lojaId, insumoId], enabled: pronto, queryFn: () => fetchAll<Ent>((f, t) => supabase.from('entradas_estoque').select('id,tipo,quantidade,custo_unitario,criado_em,observacao,estorno_de,nfe_numero').eq('tenant_id', tenantId).eq('loja_id', lojaId).eq('insumo_id', insumoId).order('criado_em').order('id').range(f, t)) })
  const { data: sais = [] } = useQuery({ queryKey: ['rt-sai', tenantId, lojaId, insumoId], enabled: pronto, queryFn: () => fetchAll<Sai>((f, t) => supabase.from('saidas_estoque').select('id,tipo,quantidade,criado_em,motivo,estorno_de').eq('tenant_id', tenantId).eq('loja_id', lojaId).eq('insumo_id', insumoId).order('criado_em').order('id').range(f, t)) })
  const { data: hist = [], error: histErr } = useQuery({ queryKey: ['rt-hist', tenantId], enabled: !!tenantId, retry: false, queryFn: async () => { const { data, error } = await supabase.from('retificacoes').select('id,insumo_id,loja_id,motivo,evidencia,criado_por_nome,criado_em,resultado,origem_retificacao_id').eq('tenant_id', tenantId).order('criado_em', { ascending: false }).limit(100); if (error) throw error; return (data ?? []) as Ret[] } })
  const instalado = !histErr

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const insByNome = useMemo(() => { const m: Record<string, string> = {}; insumos.forEach((i) => { m[i.nome] = i.id }); return m }, [insumos])
  const lojaMap = useMemo(() => Object.fromEntries(lojas.map((l) => [l.id, l.nome])) as Record<string, string>, [lojas])
  const lojaByNome = useMemo(() => { const m: Record<string, string> = {}; lojas.forEach((l) => { m[l.nome] = l.id }); return m }, [lojas])
  const un = insMap[insumoId]?.unidade_medida || ''

  // Lançamentos do item na loja, com a regra do banco: entrada só MANUAL, não estornada e não contra-lançamento;
  // saída sem transferência/produção e não correção. A quantidade vigente da saída já desconta correções anteriores.
  const linhas = useMemo<Linha[]>(() => {
    const estornadas = new Set(ents.filter((e) => e.estorno_de).map((e) => e.estorno_de as string))
    const corr: Record<string, number> = {}
    sais.forEach((s) => { if (s.estorno_de) corr[s.estorno_de] = (corr[s.estorno_de] || 0) + (+s.quantidade || 0) })
    const L: Linha[] = []
    ents.filter((e) => !e.estorno_de).forEach((e) => {
      const manual = (e.tipo || '') === 'manual'
      const porque = estornadas.has(e.id) ? 'já estornada ou retificada' : !manual ? (e.tipo === 'nfe' ? 'NF-e: corrija pela conversão ou pelo estorno da nota' : `tipo "${e.tipo}" fora desta etapa`) : undefined
      L.push({ tabela: 'entradas_estoque', id: e.id, data: e.criado_em, tipo: 'Entrada ' + (e.tipo || ''), qtd: +e.quantidade || 0, custo: +e.custo_unitario || 0, desc: (e.nfe_numero ? 'NF ' + e.nfe_numero + ' · ' : '') + (e.observacao || ''), elegivel: !porque, porque })
    })
    sais.filter((s) => !s.estorno_de).forEach((s) => {
      const vig = (+s.quantidade || 0) + (corr[s.id] || 0)
      const fora = s.tipo === 'transferencia' || s.tipo === 'producao'
      L.push({ tabela: 'saidas_estoque', id: s.id, data: s.criado_em, tipo: 'Saída ' + (s.tipo || ''), qtd: vig, desc: s.motivo || '', elegivel: !fora && vig > 0, porque: fora ? (s.tipo === 'transferencia' ? 'transferência: não se edita aqui — o custo é corrigido em cadeia a partir do lançamento errado na origem' : 'produção: fora desta etapa') : vig <= 0 ? 'quantidade vigente zerada' : undefined })
    })
    return L.sort((a, b) => (Date.parse(a.data) - Date.parse(b.data)) || a.tabela.localeCompare(b.tabela) || a.id.localeCompare(b.id))
  }, [ents, sais])

  const marcadas = linhas.filter((l) => ed[l.id]?.on)
  const itensPayload = () => marcadas.map((l) => {
    const e = ed[l.id]
    if (l.tabela === 'entradas_estoque') {
      const o: Record<string, unknown> = { tabela: l.tabela, id: l.id }
      if (e.q !== '') o.quantidade = +parseFloat(e.q).toFixed(6)
      if (e.v !== '') o.custo_unitario = +parseFloat(e.v).toFixed(6)
      return o
    }
    return { tabela: l.tabela, id: l.id, quantidade: e.q === '' ? null : +parseFloat(e.q).toFixed(6) }
  })
  const temProblema = marcadas.some((l) => ed[l.id]?.probQ || ed[l.id]?.probV)

  const invalidarSim = () => { setSim(null); setSimErro('') }
  const setE = (id: string, patch: Partial<Edit>) => { setEd((p) => ({ ...p, [id]: { ...(p[id] || { on: false, q: '', v: '' }), ...patch } })); invalidarSim() }
  const trocar = (loja: string, ins: string) => { setLojaId(loja); setInsumoId(ins); setEd({}); invalidarSim() }
  const limpar = () => { setEd({}); setMotivo(''); setEvid(''); invalidarSim() }

  const simMut = useMutation({
    mutationFn: async () => {
      if (!pronto) throw new Error('Escolha a loja e o insumo.')
      if (!marcadas.length) throw new Error('Marque ao menos um lançamento e informe o valor correto.')
      if (temProblema) throw new Error('Corrija os números destacados antes de simular.')
      const { data, error } = await supabase.rpc('simular_retificacao', { p: { tenant_id: tenantId, loja_id: lojaId, insumo_id: insumoId, itens: itensPayload() } })
      if (error) throw error
      return data as Sim
    },
    onSuccess: (r) => { setSim(r); setSimErro('') },
    onError: (e: Error) => { setSim(null); setSimErro(e.message) },
  })

  const aplicarMut = useMutation({
    mutationFn: async () => {
      if (!sim?.ok || !sim.assinatura) throw new Error('Simule antes de confirmar.')
      if (motivo.trim().length < 15) throw new Error('Descreva o motivo da retificação (mínimo 15 caracteres).')
      const { data, error } = await supabase.rpc('retificar_lancamentos', { p: {
        tenant_id: tenantId, loja_id: lojaId, insumo_id: insumoId, itens: itensPayload(),
        motivo: motivo.trim(), evidencia: evid.trim() || null, assinatura: sim.assinatura,
      } })
      if (error) { if (/Simule antes|não confere/i.test(error.message)) invalidarSim(); throw error }
      return data as { custo_antes: number; custo_depois: number; itens: number; inventarios_revalorizados: number; transferencias_corrigidas?: number }
    },
    onSuccess: (r) => {
      showToast(`Retificação gravada: ${r.itens} lançamento(s) · custo ${cst(r.custo_antes)} → ${cst(r.custo_depois)} · ${r.inventarios_revalorizados} inventário(s) revalorizado(s)${r.transferencias_corrigidas ? ` · ${r.transferencias_corrigidas} transferência(s) corrigida(s) em cadeia` : ''}.`, 'ok')
      limpar(); qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /rt-|sald|mov|kardex|custo|fech/i.test(k) } })
    },
    onError: (e: Error) => showToast(e.message, 'err'),
  })

  const semPerm = /permissão/i.test(aplicarMut.error?.message || '')

  return (
    <div className="est-screen">
      <div className="adj-tbar" style={{ maxWidth: 1100 }}>
        {canEdit ? <>
          <button className="adj-tbtn txt" title="Calcular o efeito sem gravar nada" disabled={!instalado || simMut.isPending || !marcadas.length} onClick={() => simMut.mutate()}>{simMut.isPending ? 'Simulando…' : 'Simular'}</button>
          <button className="adj-tbtn txt pri" title={!sim?.ok ? 'Simule sem bloqueios antes de confirmar' : 'Gravar a retificação'} disabled={!sim?.ok || !podeNaLoja || aplicarMut.isPending || motivo.trim().length < 15} onClick={() => aplicarMut.mutate()}>{aplicarMut.isPending ? 'Gravando…' : 'Confirmar retificação'}</button>
          <button className="adj-tbtn txt" onClick={limpar}>Limpar</button>
        </> : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20 }}>👁 Somente leitura</span>}
      </div>

      {!instalado && <div className="rt-aviso warn" style={{ maxWidth: 1100 }}>A retificação ainda não está instalada nesta empresa.</div>}
      {canEdit && !!lojaId && !podeNaLoja && <div className="rt-aviso warn" style={{ maxWidth: 1100 }}>Nesta loja você não tem a permissão especial <b>Retificar lançamentos</b>: dá para simular, mas não para confirmar. Procure o administrador.</div>}
      <div className="rt-aviso" style={{ maxWidth: 1100 }}>
        Corrige um lançamento errado <b>pela origem</b>: o original fica guardado, o sistema grava um estorno ligado a ele e o lançamento correto ao lado,
        e recalcula o custo pela data. Contagens de inventário e o saldo de hoje não mudam. Exige a permissão especial <b>Retificar lançamentos</b> na loja.
      </div>
      {semPerm && <div className="rt-aviso warn" style={{ maxWidth: 1100 }}>{aplicarMut.error?.message}</div>}

      <div className="adj-card" style={{ maxWidth: 1100 }}>
        <div className="adj-sec-head">▣ Item</div>
        <div className="adj-grid">
          <div className="adj-fg"><label>Loja *</label><SearchSelect value={lojaId ? (lojaMap[lojaId] || '') : ''} options={['Selecione a loja...', ...lojas.map((l) => l.nome)]} placeholder="Selecione a loja..." onChange={(nm) => trocar(nm === 'Selecione a loja...' ? '' : (lojaByNome[nm] || ''), insumoId)} /></div>
          <div className="adj-fg"><label>Insumo *</label><SearchSelect value={insumoId ? (insMap[insumoId]?.nome || '') : ''} options={['Selecione um insumo...', ...insumos.map((i) => i.nome)]} placeholder="Selecione um insumo..." onChange={(nm) => trocar(lojaId, nm === 'Selecione um insumo...' ? '' : (insByNome[nm] || ''))} /></div>
        </div>

        <div style={{ marginTop: 16, fontSize: 11, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: '#94a3b8', marginBottom: 8 }}>Lançamentos — marque o errado e informe o valor correto</div>
        <div className="cm-grid-wrap" style={{ maxHeight: 360 }}>
          <table className="cm-grid">
            <thead><tr><th className="c-sel"></th><th>Data</th><th>Tipo</th><th>Descrição</th><th className="c-num">Qtd ({un || 'un'})</th><th className="c-num">Custo unit.</th><th className="c-num">Qtd correta</th><th className="c-num">Custo correto</th></tr></thead>
            <tbody>
              {!pronto ? <tr><td colSpan={8} className="cm-grid-empty">Escolha a loja e o insumo</td></tr>
                : linhas.length === 0 ? <tr><td colSpan={8} className="cm-grid-empty">Nenhum lançamento deste item nesta loja.</td></tr>
                : linhas.map((l) => {
                  const e = ed[l.id]; const on = !!e?.on; const ent = l.tabela === 'entradas_estoque'
                  return (
                    <tr key={l.id} className={on ? 'sel' : ''} title={l.porque} style={!l.elegivel ? { color: '#94a3b8' } : undefined}>
                      <td className="c-sel"><input type="checkbox" checked={on} disabled={!l.elegivel || !canEdit} onChange={(ev) => setE(l.id, { on: ev.target.checked })} /></td>
                      <td className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{fmtDH(l.data)}</td>
                      <td>{l.tipo}</td>
                      <td style={{ fontSize: 12, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.porque ? <i>{l.porque}</i> : l.desc}</td>
                      <td className="c-num">{n4(l.qtd)}</td>
                      <td className="c-num">{ent ? cst(l.custo) : '—'}</td>
                      <td className="c-num">{on ? <NumInput style={{ width: 96 }} min="0" step="0.001" placeholder={ent ? 'igual' : n4(l.qtd)} estrito={NUM_ESTRITO} rotulo="Quantidade correta" onProblema={(p) => setE(l.id, { probQ: p })} value={e.q} onChange={(ev) => setE(l.id, { q: ev.target.value })} /> : '—'}</td>
                      <td className="c-num">{on && ent ? <NumInput style={{ width: 96 }} min="0" step="0.01" placeholder="igual" estrito={NUM_ESTRITO} rotulo="Custo correto" onProblema={(p) => setE(l.id, { probV: p })} value={e.v} onChange={(ev) => setE(l.id, { v: ev.target.value })} /> : '—'}</td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 6 }}>
          Entrada: só manual (NF-e pela conversão ou estorno da nota). Saída: só reduzir a quantidade. Transferência feita depois do erro é corrigida em cadeia (custo na origem e no destino, quantidades iguais); produção fica para etapa própria.
          Se a correção mexer em quantidade antes de um inventário, marque junto o ajuste da contagem que absorveu a diferença.
        </div>
      </div>

      {simErro && <div className="rt-aviso err" style={{ maxWidth: 1100 }}>{simErro}</div>}

      {sim && <div className="adj-card" style={{ maxWidth: 1100 }}>
        <div className="adj-sec-head">▣ Efeito simulado {sim.ok ? <span className="rt-tag ok">sem bloqueios</span> : <span className="rt-tag err">bloqueada</span>}</div>
        {sim.bloqueios.length > 0 && <ul className="rt-lista err">{sim.bloqueios.map((b, i) => <li key={i}>{b}</li>)}</ul>}
        {sim.avisos.length > 0 && <ul className="rt-lista warn">{sim.avisos.map((b, i) => <li key={i}>{b}</li>)}</ul>}
        {sim.hoje && <div className="rt-kpis">
          <div><span>Saldo de hoje</span><b>{n4(sim.hoje.qtd_antes)} → {n4(sim.hoje.qtd_depois)} {un}</b></div>
          <div><span>Custo médio de hoje</span><b>{cst(sim.hoje.custo_antes)} → {cst(sim.hoje.custo_depois)}</b></div>
          {sim.tem_antes_do_kardex && sim.abertura_kardex?.data && <div><span>Abertura do Kardex ({fmtDH(sim.abertura_kardex.data)})</span><b>{cst(sim.abertura_kardex.gravado)} → {cst(sim.abertura_kardex.depois)}</b></div>}
          <div><span>Cascata</span><b>{(sim.transferencias || []).filter((t) => t.corrige).length} transferência(s) · {sim.transferencias_producao ?? 0} produção · {sim.fichas ?? 0} ficha(s) · {sim.custo_teorico_registros ?? 0} custo teórico</b></div>
        </div>}
        {(sim.inventarios || []).length > 0 && <>
          <div className="rt-sub">Inventários atingidos — contagem preservada, custo em nova versão</div>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Data</th><th className="r">Contado</th><th className="r">Custo gravado</th><th className="r">Custo novo</th><th className="r">Valor antes</th><th className="r">Valor depois</th></tr></thead>
            <tbody>{(sim.inventarios || []).map((x) => <tr key={x.inventario_id}><td>{x.data.split('-').reverse().join('/')}</td><td className="r mono">{n4(x.qtd_contada)}</td><td className="r mono">{cst(x.custo_gravado)}</td><td className="r mono">{cst(x.custo_novo)}</td><td className="r mono">{brl(x.valor_antes)}</td><td className="r mono">{brl(x.valor_depois)}</td></tr>)}</tbody>
          </table></div>
        </>}
        {cadeia(sim, lojaMap[lojaId] || 'origem').length > 0 && <>
          <div className="rt-sub">Transferências depois da data — o custo corrigido segue para a loja de destino (quantidades não mudam; o original fica guardado)</div>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Data</th><th>De → Para</th><th className="r">Qtd</th><th className="r">Custo original</th><th className="r">Custo corrigido</th><th className="r">Valor original</th><th className="r">Valor corrigido</th><th className="r">Custo de hoje no destino</th></tr></thead>
            <tbody>{cadeia(sim, lojaMap[lojaId] || 'origem').map(({ nivel, loja, t }) => <tr key={t.transferencia_id}>
              <td className="mono" style={{ fontSize: 12 }}>{fmtDH(t.data)}</td>
              <td style={{ paddingLeft: 8 + nivel * 16 }}>{nivel > 0 ? '↳ ' : ''}{loja} → {t.destino || '—'}{!t.corrige && <i style={{ color: '#94a3b8' }}> · sem mudança</i>}</td>
              <td className="r mono">{n4(t.quantidade)}</td><td className="r mono">{cst(t.custo_gravado)}</td><td className="r mono">{cst(t.custo_depois)}</td>
              <td className="r mono">{brl(t.quantidade * t.custo_gravado)}</td><td className="r mono">{brl(t.quantidade * (t.custo_depois ?? t.custo_gravado))}</td>
              <td className="r mono">{t.simulacao_destino?.hoje ? <>{cst(t.simulacao_destino.hoje.custo_antes)} → {cst(t.simulacao_destino.hoje.custo_depois)}</> : '—'}</td></tr>)}</tbody>
          </table></div>
          <div className="rt-sub">Efeito por loja — as colunas de transferência são variações na valorização das transferências; o efeito final no CMV é a última coluna</div>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Loja</th><th>Mês</th><th className="r">Compras (variação)</th><th className="r">Transf. recebidas (variação)</th><th className="r">Transf. enviadas (variação)</th><th className="r">Custo fim do mês</th><th className="r">Efeito final no CMV</th><th></th></tr></thead>
            <tbody>{lojasCadeia(sim, lojaMap[lojaId] || 'origem').flatMap(({ loja, sim: ls }) => (ls.meses || []).map((m) => <tr key={loja + m.competencia}>
              <td>{loja}</td><td>{mes(m.competencia)}</td><td className="r mono">{brl(m.compras_depois - m.compras_antes)}</td>
              <td className="r mono">{brl(m.entrada_transf_efeito ?? 0)}</td><td className="r mono">{brl(m.saida_transf_efeito ?? 0)}</td>
              <td className="r mono">{cst(m.custo_fim_mes_antes)} → {cst(m.custo_fim_mes_depois)}</td><td className="r mono" style={{ fontWeight: 600 }}>{brl(m.cmv_efeito)}</td>
              <td>{m.fechada ? <span className="rt-tag err">fechado</span> : ''}</td></tr>))}</tbody>
          </table></div>
        </>}
        {(sim.meses || []).length > 0 && cadeia(sim, '').length === 0 && <>
          <div className="rt-sub">Por mês — CMV provisório (mês fechado bloqueia)</div>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Mês</th><th className="r">Compras antes</th><th className="r">Compras depois</th><th className="r">Custo fim do mês</th><th className="r">Efeito no CMV</th><th></th></tr></thead>
            <tbody>{(sim.meses || []).map((m) => <tr key={m.competencia}><td>{mes(m.competencia)}</td><td className="r mono">{brl(m.compras_antes)}</td><td className="r mono">{brl(m.compras_depois)}</td><td className="r mono">{cst(m.custo_fim_mes_antes)} → {cst(m.custo_fim_mes_depois)}</td><td className="r mono">{brl(m.cmv_efeito)}</td><td>{m.fechada ? <span className="rt-tag err">fechado</span> : ''}</td></tr>)}</tbody>
          </table></div>
        </>}
        {sim.ok && canEdit && podeNaLoja && <div className="adj-grid" style={{ marginTop: 14 }}>
          <div className="adj-fg" style={{ gridColumn: '1 / -1' }}><label>Motivo *</label><input placeholder="O que estava errado (ex.: nota 1234 lançada em gramas no lugar de kg)" value={motivo} onChange={(e) => setMotivo(e.target.value)} /></div>
          <div className="adj-fg" style={{ gridColumn: '1 / -1' }}><label>Evidência</label><input placeholder="Documento que comprova (ex.: nota do fornecedor, foto da etiqueta)" value={evid} onChange={(e) => setEvid(e.target.value)} /></div>
        </div>}
      </div>}

      <div className="adj-card" style={{ maxWidth: 1100 }}>
        <div className="adj-sec-head">Histórico de Retificações</div>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Data</th><th>Insumo</th><th>Loja</th><th>Motivo</th><th>Por</th><th className="r">Custo</th></tr></thead>
          <tbody>
            {hist.length === 0 ? <tr><td colSpan={6} className="empty">Nenhuma retificação registrada.</td></tr>
              : hist.map((r) => <tr key={r.id}><td className="mono" style={{ fontSize: 12 }}>{fmtDH(r.criado_em)}</td><td>{insMap[r.insumo_id]?.nome || '—'}</td><td style={{ fontSize: 12, color: '#64748b' }}>{lojaMap[r.loja_id] || '—'}</td><td style={{ fontSize: 12 }} title={r.evidencia || ''}>{r.origem_retificacao_id ? <span className="rt-tag ok" style={{ marginRight: 6 }}>em cadeia</span> : null}{r.motivo}</td><td style={{ fontSize: 12 }}>{r.criado_por_nome || '—'}</td><td className="r mono">{cst(r.resultado?.custo_antes)} → {cst(r.resultado?.custo_depois)}</td></tr>)}
          </tbody>
        </table></div>
      </div>

      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
