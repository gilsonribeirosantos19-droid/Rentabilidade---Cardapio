import { useMemo, useState } from 'react'
import { NoCabecalho } from '../lib/cabecalho'
import { LojaFiltro } from '../components/LojaFiltro'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { downloadCsv } from '../lib/csv'
import { escapeHtml } from '../lib/format'
import './dre.css'
import { inicioDiaUtc, inicioDiaSeguinteUtc, diaLocal } from '../lib/date'

// DRE Gerencial de Compras — hierarquia grupo (2.1) → conta (Salmão) → insumos.
// Compras = entradas_estoque.custo_total (manual/nfe) por insumo×mês. Receita = recebimento_vendas.
type Conta = { id: string; codigo: string; nome: string; grupo: string; parent_codigo?: string | null; ordem?: number }
type Insumo = { id: string; nome?: string; conta_gerencial_id?: string | null }
type Entrada = { insumo_id: string; loja_id?: string | null; custo_total?: number | null; criado_em?: string; tipo?: string; conta_gerencial_id?: string | null }
type AggRow = { insumo_id: string; conta_gerencial_id?: string | null; mes: number; total?: number | null }  // retorno da RPC (conta EFETIVA)
type Compras = { mode: 'rpc'; rows: AggRow[] } | { mode: 'raw'; rows: Entrada[] }
type Venda = { loja_id?: string | null; data?: string; faturado?: number | null }
type Lanc = { conta_gerencial_id: string; loja_id?: string | null; data?: string; valor?: number | null }
type Loja = { id: string; nome: string }
type Linha = { cls: string; label: string; vals: number[]; anc?: string[]; gkey?: string; pad: number }

const MES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
const z12 = () => Array(12).fill(0) as number[]
const sum12 = (a: number[], b: number[]) => a.map((v, i) => v + b[i])
const brl = (n: number) => 'R$ ' + Math.round(n).toLocaleString('pt-BR')
const anoAtual = new Date().getFullYear()
const byCod = (a: Conta, b: Conta) => a.codigo.localeCompare(b.codigo, undefined, { numeric: true })

export function Dre() {
  const { tenantId } = useAuth()
  const [ano, setAno] = useState(anoAtual)
  const [lojaId, setLojaId] = useState('')
  const [modo, setModo] = useState<'rs' | 'pc'>('rs')
  const [abertos, setAbertos] = useState<Set<string>>(new Set())

  const ini = inicioDiaUtc(`${ano}-01-01`), fim = inicioDiaSeguinteUtc(`${ano}-12-31`)   // ano de Manaus; fim EXCLUSIVO (.lt)

  const { data: lojas = [] } = useQuery({ queryKey: ['dre-lojas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('lojas').select('id,nome').eq('tenant_id', tenantId).eq('ativo', true).order('nome'); return (data ?? []) as Loja[] } })
  const { data: contas = [] } = useQuery({ queryKey: ['dre-contas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('contas_gerenciais').select('*').eq('tenant_id', tenantId).eq('ativo', true); return (data ?? []) as Conta[] } })
  const { data: insumos = [] } = useQuery({ queryKey: ['dre-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,conta_gerencial_id').eq('tenant_id', tenantId).order('nome').order('id').range(f, t)) })
  // Compras do ano somadas NO SERVIDOR (RPC) → devolve poucas linhas (insumo × mês), evita baixar dezenas de milhares de entradas.
  // Fallback: se a RPC ainda não existir no banco, cai no método antigo (busca crua) pra não quebrar.
  const { data: compras, isLoading: loadE } = useQuery<Compras>({
    queryKey: ['dre-compras', tenantId, ano, lojaId], enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('dre_compras_mensal', { p_ano: ano, p_loja: lojaId || null })
      if (!error && Array.isArray(data)) return { mode: 'rpc', rows: data as AggRow[] }
      const raw = await fetchAll<Entrada>((f, t) => supabase.from('entradas_estoque_vivas').select('insumo_id,loja_id,custo_total,criado_em,tipo,conta_gerencial_id').eq('tenant_id', tenantId).gte('criado_em', ini).lt('criado_em', fim).order('criado_em').order('id').range(f, t))
      return { mode: 'raw', rows: raw }
    },
  })
  const { data: vendas = [] } = useQuery({ queryKey: ['dre-vendas', tenantId, ano], enabled: !!tenantId, queryFn: () => fetchAll<Venda>((f, t) => supabase.from('recebimento_vendas').select('loja_id,data,faturado,status').eq('tenant_id', tenantId).eq('status', 'processado').gte('data', ini.slice(0, 10)).lte('data', `${ano}-12-31`).order('data').order('loja_id').range(f, t)) })
  const { data: lancs = [] } = useQuery({ queryKey: ['dre-lancamentos', tenantId, ano], enabled: !!tenantId, queryFn: () => fetchAll<Lanc>((f, t) => supabase.from('lancamentos_gerenciais').select('conta_gerencial_id,loja_id,data,valor').eq('tenant_id', tenantId).gte('data', ini.slice(0, 10)).lte('data', `${ano}-12-31`).order('data').order('id').range(f, t)) })

  const model = useMemo(() => {
    const contaById = new Map(contas.map((c) => [c.id, c]))
    const childrenOf = (codigo: string | null) => contas.filter((c) => (c.parent_codigo || null) === codigo).sort(byCod)
    // conta "de sobra" p/ insumo sem classificação ou órfão: SEMPRE um grupo RAIZ (nunca uma conta analítica/folha)
    const grupoCusto = contas.find((c) => c.codigo === '2.1')
      || contas.find((c) => c.grupo === 'custo' && !c.parent_codigo)
      || contas.find((c) => !c.parent_codigo)
      || contas.find((c) => c.grupo === 'custo')
    const insById = new Map(insumos.map((i) => [i.id, i]))
    // conta EFETIVA: override da entrada (RPC já traz coalesce) → senão a do insumo → senão grupo raiz de sobra
    const contaEfetiva = (contaRaw: string | null | undefined, insId: string): string | undefined => {
      if (contaRaw && contaById.has(contaRaw)) return contaRaw
      const ci = insById.get(insId)?.conta_gerencial_id
      if (ci && contaById.has(ci)) return ci
      return grupoCusto?.id
    }

    // compras por insumo × CONTA EFETIVA × mês. Um insumo pode cair em + de uma conta (override por nota).
    const byConta = new Map<string, Map<string, number[]>>()   // conta -> (insumo_id -> 12 meses)
    const add = (contaRaw: string | null | undefined, insId: string, m: number, val: number) => {
      if (m < 0 || m > 11 || !insId) return
      const cid = contaEfetiva(contaRaw, insId); if (!cid) return
      const mp = byConta.get(cid) || new Map<string, number[]>()
      const arr = mp.get(insId) || z12(); arr[m] += val; mp.set(insId, arr); byConta.set(cid, mp)
    }
    if (compras?.mode === 'rpc') {
      compras.rows.forEach((r) => add(r.conta_gerencial_id, r.insumo_id, (r.mes || 0) - 1, Number(r.total) || 0))
    } else {
      (compras?.rows ?? []).forEach((e) => {
        if (e.tipo !== 'manual' && e.tipo !== 'nfe' && e.tipo !== 'nfe_importada') return
        if (lojaId && (e.loja_id || '') !== lojaId) return
        const d = diaLocal(e.criado_em)   // dia de Manaus
        if (!d || +d.slice(0, 4) !== ano) return
        add(e.conta_gerencial_id, e.insumo_id, +d.slice(5, 7) - 1, Number(e.custo_total) || 0)
      })
    }
    // vira conta -> [{nome, vals}] (ordenado por maior compra)
    const insDaConta = new Map<string, { nome: string; vals: number[] }[]>()
    byConta.forEach((mp, cid) => {
      const l: { nome: string; vals: number[] }[] = []
      mp.forEach((vals, insId) => { if (!vals.every((v) => v === 0)) l.push({ nome: insById.get(insId)?.nome || '⚠ insumo sem cadastro', vals }) })
      if (l.length) { l.sort((a, b) => b.vals.reduce((x, y) => x + y, 0) - a.vals.reduce((x, y) => x + y, 0)); insDaConta.set(cid, l) }
    })

    // lançamentos por conta × mês
    const lancPorConta = new Map<string, number[]>()
    lancs.forEach((l) => {
      if (lojaId && (l.loja_id || '') !== lojaId) return
      if (!l.data || l.data.slice(0, 4) !== String(ano)) return
      const m = parseInt(l.data.slice(5, 7), 10) - 1; if (m < 0 || m > 11) return
      const arr = lancPorConta.get(l.conta_gerencial_id) || z12(); arr[m] += Number(l.valor) || 0; lancPorConta.set(l.conta_gerencial_id, arr)
    })
    // receita por mês
    const receita = z12()
    vendas.forEach((v) => { if (lojaId && (v.loja_id || '') !== lojaId) return; if (!v.data || v.data.slice(0, 4) !== String(ano)) return; const m = parseInt(v.data.slice(5, 7), 10) - 1; if (m >= 0 && m < 12) receita[m] += Number(v.faturado) || 0 })

    // caminha a árvore de contas (recursivo)
    function walk(c: Conta, anc: string[], nivel: number): { vals: number[]; lines: Linha[] } {
      const gkey = 'g' + c.id
      const kids = childrenOf(c.codigo)
      const myIns = insDaConta.get(c.id) || []
      const myLanc = lancPorConta.get(c.id)
      const childAnc = [...anc, gkey]
      let vals = z12(); const childLines: Linha[] = []
      kids.forEach((k) => { const r = walk(k, childAnc, nivel + 1); vals = sum12(vals, r.vals); childLines.push(...r.lines) })
      let insVals = z12(); myIns.forEach((it) => insVals = sum12(insVals, it.vals)); vals = sum12(vals, insVals)
      if (myLanc) vals = sum12(vals, myLanc)
      const colaps = kids.length > 0 || myIns.length > 0 || !!(myLanc && myLanc.some((v) => v))
      const caret = colaps ? '<span class="dre-caret">›</span>' : '<span style="display:inline-block;width:15px"></span>'
      const self: Linha = { cls: nivel === 0 ? 'dre-grupo' : 'dre-sub', label: `${caret}<span class="dre-cod">${escapeHtml(c.codigo)}</span>${escapeHtml(c.nome)}`, vals, anc, gkey: colaps ? gkey : undefined, pad: nivel }
      const insLines: Linha[] = myIns.map((it) => ({ cls: 'dre-item', label: escapeHtml(it.nome), vals: it.vals, anc: childAnc, pad: nivel + 1 }))
      const lancLine: Linha[] = (myLanc && myLanc.some((v) => v)) ? [{ cls: 'dre-item', label: '➕ Lançamentos manuais (sem nota)', vals: myLanc, anc: childAnc, pad: nivel + 1 }] : []
      return { vals, lines: [self, ...childLines, ...insLines, ...lancLine] }
    }

    const linhas: Linha[] = [{ cls: 'dre-receita', label: '<span class="dre-cod">1</span>Receita de Vendas', vals: receita, pad: 0 }]
    let totGrupos = z12()
    childrenOf(null).forEach((g) => { const r = walk(g, [], 0); totGrupos = sum12(totGrupos, r.vals); linhas.push(...r.lines) })
    const resultado = receita.map((r, i) => r - totGrupos[i])
    linhas.push({ cls: 'dre-result', label: '<span class="dre-cod">=</span>Resultado', vals: resultado, pad: 0 })

    const tot = (a: number[]) => a.reduce((x, y) => x + y, 0)
    return { linhas, receita, recT: tot(receita), gruT: tot(totGrupos), resT: tot(resultado), temContas: contas.length > 0 }
  }, [contas, insumos, compras, vendas, lancs, lojaId, ano])

  const cell = (v: number, base: number) => modo === 'rs' ? brl(v) : (base > 0 ? (v / base * 100).toFixed(2).replace('.', ',') + '%' : '0,00%')
  const toggle = (g: string) => setAbertos((s) => { const n = new Set(s); n.has(g) ? n.delete(g) : n.add(g); return n })
  const pc = (v: number) => (model.recT > 0 ? (v / model.recT * 100).toFixed(1).replace('.', ',') : '0') + '% da receita'
  const allKeys = () => new Set(model.linhas.map((l) => l.gkey).filter(Boolean) as string[])

  // exporta a matriz mês a mês (valores em R$) pra CSV
  function exportar() {
    const clean = (html: string) => html.replace(/<\/span>/g, '</span> ').replace(/<[^>]*>/g, '').replace(/›/g, '').replace(/\s+/g, ' ').trim()
    const rows: (string | number)[][] = [['Conta', ...MES, 'Total']]
    model.linhas.forEach((ln) => {
      const tot = ln.vals.reduce((a, b) => a + b, 0)
      rows.push(['  '.repeat(ln.pad) + clean(ln.label), ...ln.vals.map((v) => Math.round(v)), Math.round(tot)])
    })
    const loja = lojaId ? (lojas.find((l) => l.id === lojaId)?.nome || 'loja') : 'todas-lojas'
    downloadCsv(`dre-compras-${ano}-${loja}.csv`.replace(/\s+/g, '-'), rows)
  }

  return (
    <div className="dre-screen">
      <div className="dre-bar">
        <NoCabecalho><LojaFiltro lojas={lojas} value={lojaId} onChange={setLojaId} /></NoCabecalho>
        <div className="dre-fld"><label>Ano</label>
          <select value={ano} onChange={(e) => setAno(Number(e.target.value))}>{[anoAtual, anoAtual - 1, anoAtual - 2].map((a) => <option key={a} value={a}>{a}</option>)}</select>
        </div>
        <div className="dre-fld"><label>Exibir</label><div className="dre-seg"><button className={modo === 'rs' ? 'on' : ''} onClick={() => setModo('rs')}>R$</button><button className={modo === 'pc' ? 'on' : ''} onClick={() => setModo('pc')}>%</button></div></div>
        <div className="dre-grow" />
        <button className="dre-btn" onClick={exportar}>⬇ Exportar</button>
      </div>

      <div className="dre-kpis">
        <div className="dre-kpi"><div className="rail" style={{ background: '#16a34a' }} /><div className="k">Receita ({ano})</div><div className="v">{brl(model.recT)}</div><div className="d">vendas no ano</div></div>
        <div className="dre-kpi"><div className="rail" style={{ background: '#14315F' }} /><div className="k">Compras / Custos+Desp.</div><div className="v">{brl(model.gruT)}</div><div className="d">{pc(model.gruT)}</div></div>
        <div className="dre-kpi"><div className="rail" style={{ background: '#f97316' }} /><div className="k">Resultado</div><div className="v" style={{ color: model.resT >= 0 ? '#16a34a' : '#e11d48' }}>{brl(model.resT)}</div><div className="d">{pc(model.resT)}</div></div>
        <div className="dre-kpi"><div className="rail" style={{ background: '#64748b' }} /><div className="k">Contas no plano</div><div className="v">{contas.length}</div><div className="d">cadastradas</div></div>
      </div>

      <div className="dre-card">
        <div className="dre-ch"><div><div className="t">Demonstrativo por conta</div><div className="s">{lojaId ? (lojas.find((l) => l.id === lojaId)?.nome) : 'Todas as lojas'} · {ano}</div></div>
          <div className="dre-grow" />
          <button className="dre-lnk" onClick={() => setAbertos(abertos.size ? new Set() : allKeys())}>{abertos.size ? '– recolher tudo' : '+ expandir tudo'}</button>
          <div className="dre-hint" style={{ marginLeft: 0 }}>clique numa conta para abrir</div>
        </div>
        {!model.temContas ? (
          <div className="dre-empty">Plano de contas ainda não criado. Rode os SQL <b>dre_fase1_fundacao.sql</b> e <b>dre_contas_analiticas.sql</b>.</div>
        ) : loadE ? (<div className="dre-empty">Carregando compras do ano…</div>) : (
          <div className="dre-scroll">
            <table className="dre">
              <thead><tr><th className="l dre-stick">Conta</th>{MES.map((m) => <th key={m}>{m}</th>)}<th className="dre-tot">Total</th></tr></thead>
              <tbody>
                {model.linhas.map((ln, idx) => {
                  const hidden = ln.anc && ln.anc.some((a) => !abertos.has(a))
                  const totLinha = ln.vals.reduce((a, b) => a + b, 0)
                  return (
                    <tr key={idx} className={ln.cls + (ln.gkey && abertos.has(ln.gkey) ? ' open' : '') + (hidden ? ' dre-hidden' : '')}
                      style={ln.gkey ? { cursor: 'pointer' } : undefined} onClick={ln.gkey ? () => toggle(ln.gkey!) : undefined}>
                      <td className="l dre-stick" style={{ paddingLeft: 12 + ln.pad * 16 }} dangerouslySetInnerHTML={{ __html: ln.label }} />
                      {ln.vals.map((v, i) => <td key={i}>{cell(v, model.receita[i])}</td>)}
                      <td className="dre-tot">{cell(totLinha, model.recT)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="dre-note">
        <b>Hierarquia:</b> <b>Grupo</b> (2.1 Custos) → <b>Conta</b> (Salmão, Embalagens…) → <b>insumos</b> do estoque. As compras somam de <code>entradas_estoque</code> por insumo e sobem até a conta; a receita vem de <code>recebimento_vendas</code>. A classificação de cada insumo na sua conta é feita em <b>Cadastros › Insumos</b>.
      </div>
    </div>
  )
}
