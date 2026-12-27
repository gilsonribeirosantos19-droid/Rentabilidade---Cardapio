import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { Archive, Boxes, ShoppingCart, Percent, TriangleAlert, FileWarning, ClipboardList, ClipboardCheck, FileCheck2, Bell, Store, Layers, ChevronRight } from 'lucide-react'
import { Panel, KpiStrip, StatusBadge, type Tone } from '../components/ds'
import { usePerms } from '../lib/perms'
import { useFechamentoVigente, oficialDoPeriodo } from '../lib/fechamentoOficial'
import './inicio.css'

type Insumo = { id: string; nome: string; participa_cmv?: string }
type Saldo = { insumo_id: string; loja_id?: string | null; quantidade?: number; custo_medio?: number; minimo?: number | null }
type Mov = { insumo_id: string; loja_id?: string | null; quantidade?: number; custo_total?: number; tipo?: string; motivo?: string | null; criado_em?: string }
type Inv = { loja_id?: string | null; status?: string }
type Cmp = { loja_id: string; valor_estoque?: number; compras_mes?: number; perdas_mes?: number; consumo_mes?: number; fat_mes?: number; inv_ativos?: number; inv_total?: number }

const brl = (v?: number | null) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

export function Inicio() {
  const { tenantId } = useAuth()
  const { lojas, lojasVenda, lojaId } = useLoja()
  const { data: vigentes = [] } = useFechamentoVigente(tenantId)
  const now = new Date()
  const iniMesISO = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
  const iniMesDia = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`

  const { data: insumos = [] } = useQuery({ queryKey: ['inc-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,participa_cmv').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: saldos = [] } = useQuery({ queryKey: ['inc-saldos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('*').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: entradas = [] } = useQuery({ queryKey: ['inc-entradas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('entradas_estoque_vivas').select('insumo_id,loja_id,quantidade,custo_total,tipo,criado_em').eq('tenant_id', tenantId).order('criado_em').order('id').range(f, t)) })
  const { data: saidas = [] } = useQuery({ queryKey: ['inc-saidas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('saidas_estoque_vivas').select('insumo_id,loja_id,quantidade,tipo,motivo,criado_em').eq('tenant_id', tenantId).order('criado_em').order('id').range(f, t)) })
  const { data: inventarios = [] } = useQuery({ queryKey: ['inc-inv', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('inventarios').select('loja_id,status').eq('tenant_id', tenantId); return (data ?? []) as Inv[] } })
  const { data: pedidos = [] } = useQuery({ queryKey: ['inc-pedidos', tenantId], enabled: !!tenantId, queryFn: async () => { try { const { data } = await supabase.from('pedidos_compra').select('status,loja_id').eq('tenant_id', tenantId); return (data ?? []) as { status?: string; loja_id?: string }[] } catch { return [] } } })
  // Faturamento do mês = CAIXA (recebimento_vendas, só dias 'processado'), a MESMA fonte do CMV/Fechamento.
  // (Antes lia a tabela 'faturamento', vazia/legada → o CMV aparecia "sem dados".)
  const { data: faturamentos = [] } = useQuery({ queryKey: ['inc-fat', tenantId, iniMesDia], enabled: !!tenantId, queryFn: () => fetchAll<{ loja_id?: string; faturado?: number; data?: string }>((f, t) => supabase.from('recebimento_vendas').select('loja_id,faturado,data').eq('tenant_id', tenantId).eq('status', 'processado').gte('data', iniMesDia).order('loja_id').order('data').range(f, t)).catch(() => [] as { loja_id?: string; faturado?: number; data?: string }[]) })
  const { data: cmp = [] } = useQuery({ queryKey: ['inc-cmp', tenantId, iniMesISO], enabled: !!tenantId, queryFn: async () => { const { data, error } = await supabase.rpc('comparativo_lojas', { p_tenant: tenantId, p_inicio: iniMesISO }); if (error) throw error; return (data ?? []) as Cmp[] } })

  const byLoja = <T extends { loja_id?: string | null }>(arr: T[]) => lojaId ? arr.filter((x) => (x.loja_id || null) === lojaId) : arr
  const entradasL = useMemo(() => byLoja(entradas), [entradas, lojaId])
  const saidasL = useMemo(() => byLoja(saidas), [saidas, lojaId])
  // Saldo agregado por insumo: "Todas as lojas" SOMA todas as lojas (qtd e mínimo); custo_medio = média
  // PONDERADA (valor/qtd) → qtd×custo = valor TOTAL. Loja selecionada = só ela. (Antes pegava 1 loja só →
  // Valor do Estoque/Ruptura/Crítico subcontavam no modo "Todas as lojas".)
  const saldoMap = useMemo(() => {
    const m: Record<string, { quantidade: number; valor: number; minimo: number | null }> = {}
    saldos.forEach((s) => {
      if (lojaId && (s.loja_id || null) !== lojaId) return
      const o = (m[s.insumo_id] = m[s.insumo_id] || { quantidade: 0, valor: 0, minimo: null })
      const q = s.quantidade || 0
      o.quantidade += q
      o.valor += q * (s.custo_medio || 0)
      if (s.minimo != null) o.minimo = (o.minimo || 0) + s.minimo
    })
    return m
  }, [saldos, lojaId])
  const getSaldo = (id: string): Saldo => {
    const a = saldoMap[id]
    if (!a) return { insumo_id: id, quantidade: 0, custo_medio: 0, minimo: null }
    return { insumo_id: id, quantidade: a.quantidade, custo_medio: a.quantidade > 0 ? a.valor / a.quantidade : 0, minimo: a.minimo }
  }
  // Só MATÉRIA-PRIMA (CMV) nos indicadores de estoque — tira EPI, limpeza, embalagem, equipamento.
  const insumosCmv = useMemo(() => insumos.filter((i) => (i.participa_cmv ?? 'sim') !== 'nao'), [insumos])

  // ---- KPIs ----
  const k = useMemo(() => {
    const iniSem = new Date(now); iniSem.setDate(now.getDate() - 7); iniSem.setHours(0, 0, 0, 0)
    const iniMes = new Date(now.getFullYear(), now.getMonth(), 1)
    const iniSemAnt = new Date(iniSem); iniSemAnt.setDate(iniSemAnt.getDate() - 7)
    const dt = (m: Mov) => new Date(m.criado_em || '')
    const compSem = entradasL.filter((e) => dt(e) >= iniSem).reduce((s, e) => s + (e.custo_total || 0), 0)   // valor R$ da semana
    const compSemAnt = entradasL.filter((e) => dt(e) >= iniSemAnt && dt(e) < iniSem).reduce((s, e) => s + (e.custo_total || 0), 0)
    const compSemQtd = entradasL.filter((e) => dt(e) >= iniSem).length                                       // nº de entradas (contexto)
    const compMes = entradasL.filter((e) => dt(e) >= iniMes).reduce((s, e) => s + (e.custo_total || 0), 0)
    const isPerda = (s: Mov) => ['perda', 'vencimento', 'descarte'].includes(s.tipo || '')
    const perdSem = saidasL.filter((s) => isPerda(s) && dt(s) >= iniSem).length
    const perdSemAnt = saidasL.filter((s) => isPerda(s) && dt(s) >= iniSemAnt && dt(s) < iniSem).length
    const perdMes = saidasL.filter((s) => isPerda(s) && dt(s) >= iniMes).length
    const valorDe = (lista: Insumo[]) => lista.reduce((s, i) => { const sd = getSaldo(i.id); return s + (sd.quantidade || 0) * (sd.custo_medio || 0) }, 0)
    const valEst = valorDe(insumosCmv)     // matéria-prima = número principal
    const valEstTotal = valorDe(insumos)   // tudo (embalagem/limpeza/EPI/equipamento) = texto menor
    return { compSem, compSemAnt, compSemQtd, compMes, perdSem, perdSemAnt, perdMes, valEst, valEstTotal }
  }, [entradasL, saidasL, insumos, insumosCmv, saldos, lojaId])

  const cmpSem = k.compSemAnt === 0 ? null : { pct: Math.abs(((k.compSem - k.compSemAnt) / k.compSemAnt) * 100).toFixed(1), up: k.compSem >= k.compSemAnt }
  const cmpPerd = k.perdSemAnt === 0 ? null : { pct: Math.abs(((k.perdSem - k.perdSemAnt) / k.perdSemAnt) * 100).toFixed(1), good: k.perdSem <= k.perdSemAnt }

  // ---- Pendências ----
  const pedPend = byLoja(pedidos as any).filter((p: any) => p.status === 'pendente' || p.status === 'aprovado').length
  const invAbertos = byLoja(inventarios).filter((i) => i.status === 'ativo').length

  // ---- Alertas ----
  const ruptura = insumosCmv.filter((i) => (getSaldo(i.id).quantidade || 0) <= 0).length
  const critico = insumosCmv.filter((i) => { const s = getSaldo(i.id); return (s.quantidade || 0) > 0 && s.minimo != null && (s.quantidade || 0) <= (s.minimo || 0) }).length
  const vSaidaMes = saidasL.filter((s) => (s.criado_em || '') >= iniMesISO && s.tipo === 'consumo').reduce((acc, s) => acc + (s.quantidade || 0) * (getSaldo(s.insumo_id).custo_medio || 0), 0)
  const fatMes = byLoja(faturamentos as { loja_id?: string | null; faturado?: number }[]).reduce((s, f) => s + (f.faturado || 0), 0)
  // Regra 26/12: CMV de mês FECHADO = versão vigente do fechamento; mês aberto = provisório (saídas × custo médio atual).
  const ofMes = oficialDoPeriodo(vigentes, iniMesDia.slice(0, 7), lojaId ? [lojaId] : lojasVenda.map((l) => l.id))
  const cmvPct = ofMes.tipo === 'oficial' ? (ofMes.faturamento > 0 ? (ofMes.cmv / ofMes.faturamento * 100).toFixed(1) : null)
    : fatMes > 0 ? (vSaidaMes / fatMes * 100).toFixed(1) : null

  // ---- Cobertura (Estoque Crítico / Ruptura Prevista) ----
  const cobertura = useMemo(() => {
    const iniMes = new Date(now.getFullYear(), now.getMonth(), 1)
    const dias = now.getDate()
    return insumosCmv.map((ins) => {
      const est = getSaldo(ins.id).quantidade || 0
      const consumo = saidasL.filter((x) => x.insumo_id === ins.id && x.tipo === 'consumo' && new Date(x.criado_em || '') >= iniMes).reduce((a, x) => a + (x.quantidade || 0), 0)
      const media = consumo / Math.max(dias, 1)
      const cob = media > 0 ? est / media : Infinity
      return { ins, cob }
    }).filter((r) => r.cob !== Infinity)
  }, [insumosCmv, saidasL, saldos, lojaId])
  const criticos = cobertura.filter((r) => r.cob < 30).sort((a, b) => a.cob - b.cob).slice(0, 5)

  // ---- Comparativo por loja ----
  const lojasFilt = lojaId ? lojas.filter((l) => l.id === lojaId) : lojas
  const aggMap = useMemo(() => Object.fromEntries(cmp.map((r) => [r.loja_id, r])) as Record<string, Cmp>, [cmp])
  const tot = lojasFilt.reduce((t, l) => { const a = aggMap[l.id] || {}; t.val += +(a.valor_estoque || 0); t.comp += +(a.compras_mes || 0); t.perd += +(a.perdas_mes || 0); t.cons += +(a.consumo_mes || 0); t.fat += +(a.fat_mes || 0); t.inv += +(a.inv_ativos || 0); t.invT += +(a.inv_total || 0); return t }, { val: 0, comp: 0, perd: 0, cons: 0, fat: 0, inv: 0, invT: 0 })

  // Compras do mês separadas: CMV (matéria-prima, participa_cmv != 'nao') × outros (embalagem/limpeza/EPI…)
  const compCmv = useMemo(() => {
    const im = new Date(now.getFullYear(), now.getMonth(), 1)
    const cmvSet = new Set(insumos.filter((i) => (i.participa_cmv ?? 'sim') !== 'nao').map((i) => i.id))
    const m: Record<string, { cmv: number; total: number }> = {}
    entradas.forEach((e) => {
      if (!e.criado_em || new Date(e.criado_em) < im) return
      const o = (m[e.loja_id || ''] = m[e.loja_id || ''] || { cmv: 0, total: 0 })
      const v = e.custo_total || 0; o.total += v; if (cmvSet.has(e.insumo_id)) o.cmv += v
    })
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entradas, insumos])
  const totCmv = lojasFilt.reduce((s, l) => { const c = compCmv[l.id] || { cmv: 0, total: 0 }; s.cmv += c.cmv; s.total += c.total; return s }, { cmv: 0, total: 0 })


  const covTxt = (d: number) => d < 1 ? `${(d * 24).toFixed(0)}h` : `${d.toFixed(1).replace('.', ',')} dia${d >= 2 ? 's' : ''}`
  // Situação da cobertura: MESMAS faixas de antes (<2 dias / <7 dias / resto), só ganharam nome.
  // Cobertura negativa = saldo negativo (não é "dias") → mostrado à parte, sem número (investigar).
  const covSit = (d: number): { tone: Tone; txt: string } => d < 0 ? { tone: 'danger', txt: 'Saldo negativo' } : d < 2 ? { tone: 'danger', txt: 'Crítico' } : d < 7 ? { tone: 'warn', txt: 'Atenção' } : { tone: 'neutral', txt: 'Monitorar' }

  // abrir o detalhe (só se o usuário pode ver aquela tela — permissões não mudam)
  const { podeVer } = usePerms()
  const ir = (key: string, label: string) => podeVer(key) ? () => window.dispatchEvent(new CustomEvent('aiko:open-screen', { detail: { key, label } })) : undefined

  const pct = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%'
  const cmvAcima = cmvPct != null && +cmvPct > 30   // regra que já existia no alerta de CMV

  const pend: { key: string; icon: typeof ClipboardList; label: string; n: number; tone: Tone; sit: string; go?: () => void }[] = [
    { key: 'ped', icon: ShoppingCart, label: 'Pedidos aguardando envio', n: pedPend, tone: pedPend > 0 ? 'warn' : 'ok', sit: pedPend > 0 ? 'Pendente' : 'Sem pendências', go: ir('compras/pedidos', 'Pedidos de Compra') },
    { key: 'inv', icon: ClipboardList, label: 'Inventários em aberto', n: invAbertos, tone: invAbertos > 0 ? 'info' : 'ok', sit: invAbertos > 0 ? 'Em andamento' : 'Sem pendências', go: ir('estoque/inventario', 'Inventário') },
    { key: 'sol', icon: FileCheck2, label: 'Solicitações para aprovação', n: 0, tone: 'ok', sit: 'Sem pendências' },
  ]
  const totPend = pend.reduce((s, p) => s + p.n, 0)

  return (
    <div className="inicio-screen inc2">
      <Panel icon={Layers} title="Posição operacional" right={lojaId ? (lojas.find((l) => l.id === lojaId)?.nome || '') + ' · mês atual' : 'Todas as lojas · mês atual'}>
        <KpiStrip items={[
          { key: 'est', icon: Archive, label: 'Estoque total', value: brl(k.valEstTotal), sub: 'Todos os itens', tone: k.valEstTotal < 0 ? 'danger' : undefined },
          { key: 'mp', icon: Boxes, label: 'Matéria-prima', value: brl(k.valEst), sub: 'Itens que entram no CMV', tone: k.valEst < 0 ? 'danger' : undefined },
          { key: 'cmp', icon: ShoppingCart, label: 'Compras do mês', value: brl(k.compMes), title: `${k.compSemQtd} entradas nos últimos 7 dias`,
            sub: <>Semana: {brl(k.compSem)}{cmpSem && <span style={{ color: cmpSem.up ? 'var(--ok)' : 'var(--danger)' }}> {cmpSem.up ? '↑' : '↓'}{cmpSem.pct.replace('.', ',')}%</span>}</> },
          { key: 'cmv', icon: Percent, label: ofMes.tipo === 'oficial' ? 'CMV do mês (oficial)' : 'CMV do mês (provisório)', value: cmvPct != null ? pct(+cmvPct) : '—', tone: cmvAcima ? 'danger' : undefined, title: ofMes.tipo === 'oficial' ? 'Fechamento oficial do mês (versão vigente)' : 'Mês aberto: saídas de consumo × custo médio atual ÷ faturamento. O oficial sai no fechamento.', sub: cmvPct == null ? 'Sem faturamento no mês' : 'Meta: 28,0%' },
          { key: 'ps', icon: TriangleAlert, label: 'Perdas da semana', value: k.perdSem, tone: k.perdSem > 0 ? 'danger' : undefined,
            sub: cmpPerd ? <span style={{ color: cmpPerd.good ? 'var(--ok)' : 'var(--danger)' }}>{cmpPerd.good ? '↓' : '↑'} {cmpPerd.pct.replace('.', ',')}% vs semana anterior</span> : 'registros' },
          { key: 'pm', icon: FileWarning, label: 'Perdas do mês', value: k.perdMes, tone: k.perdMes > 0 ? 'danger' : undefined, sub: 'registros' },
        ]} />
      </Panel>

      <div className="inc2-row">
        <Panel icon={ClipboardCheck} title="Pendências operacionais" right={totPend === 1 ? '1 pendência' : `${totPend} pendências`} flush>
          <table className="ds-tbl">
            <thead><tr><th>Processo</th><th className="r">Qtd.</th><th>Situação</th><th className="chev" /></tr></thead>
            <tbody>
              {pend.map(({ key, icon: Ic, label, n, tone, sit, go }) => (
                <tr key={key} className={go ? 'go' : undefined} onClick={go}>
                  <td><span className="ic-cell"><Ic size={15} strokeWidth={1.75} />{label}</span></td>
                  <td className={'r num' + (n > 0 && tone === 'warn' ? ' inc2-warn' : '')} style={{ fontWeight: 700 }}>{n}</td>
                  <td><StatusBadge tone={tone}>{sit}</StatusBadge></td>
                  <td className="chev">{go && <ChevronRight size={15} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel icon={Bell} title="Alertas operacionais" flush>
          <ul className="ds-alerts">
            {(() => { const go = ir('estoque/saldo', 'Saldo de Estoque'); return <>
              <li className={go ? 'go' : undefined} onClick={go}><span className={'dot ' + (ruptura > 0 ? 't-danger' : 't-ok')} /><span className="lbl">Itens em ruptura<small>Sem estoque disponível</small></span><span className={'n' + (ruptura > 0 ? ' t-danger' : '')}>{ruptura}</span><span className="chev">{go && <ChevronRight size={15} />}</span></li>
              <li className={go ? 'go' : undefined} onClick={go}><span className={'dot ' + (critico > 0 ? 't-warn' : 't-ok')} /><span className="lbl">Estoque crítico<small>Abaixo do mínimo</small></span><span className={'n' + (critico > 0 ? ' t-warn' : '')}>{critico}</span><span className="chev">{go && <ChevronRight size={15} />}</span></li>
            </> })()}
            <li><span className="dot t-ok" /><span className="lbl">Inventários atrasados<small>Tudo em dia</small></span><span className="n">0</span><span className="chev" /></li>
            {cmvAcima && <li><span className="dot t-danger" /><span className="lbl">CMV acima da meta<small>CMV do mês {pct(+cmvPct!)}{ofMes.tipo === 'oficial' ? ' (oficial)' : ' (provisório)'} · meta 28,0%</small></span><span className="n t-danger">!</span><span className="chev" /></li>}
          </ul>
        </Panel>

        <Panel icon={Boxes} title="Cobertura de estoque" right="menor cobertura" flush>
          {criticos.length === 0 ? <div className="ds-empty">Nenhum item crítico</div> : (
            <table className="ds-tbl">
              <thead><tr><th>Produto</th><th className="r">Cobertura</th><th>Situação</th></tr></thead>
              <tbody>
                {criticos.map((r) => { const s = covSit(r.cob); return (
                  <tr key={r.ins.id}>
                    <td className="inc2-nome" title={r.ins.nome}>{r.ins.nome}</td>
                    <td className="r num" style={{ fontWeight: 600 }}>{r.cob < 0 ? '—' : covTxt(r.cob)}</td>
                    <td><StatusBadge tone={s.tone}>{s.txt}</StatusBadge></td>
                  </tr>
                ) })}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      <Panel icon={Store} title="Posição por unidade" sub="— mês atual" right={lojasFilt.length === lojas.length ? `${lojas.length} unidades` : `Exibindo ${lojasFilt.length} loja(s)`} flush className="inc2-unid">
        <div className="inc2-scroll">
          <table className="ds-tbl">
            <thead><tr><th>Unidade</th><th className="r">Valor do estoque</th><th className="r">Compras do mês</th><th className="r" title="Compras do mês dos itens que entram no CMV (não é o CMV apurado)">Compras MP (R$)</th><th className="r">Fora do CMV</th><th className="r">Perdas (R$)</th><th className="r" title="Provisório: consumo do mês × custo médio atual ÷ faturamento. O CMV oficial sai no fechamento.">CMV prov.</th><th className="r">Inventários</th></tr></thead>
            <tbody>
              {lojasFilt.length === 0 ? <tr><td colSpan={8} className="ds-empty">Sem lojas cadastradas</td></tr>
                : lojasFilt.map((loja) => {
                  const a = aggMap[loja.id] || {}
                  const cc = compCmv[loja.id] || { cmv: 0, total: 0 }
                  const val = +(a.valor_estoque || 0), compMes = +(a.compras_mes || 0), perdMes = +(a.perdas_mes || 0), fat = +(a.fat_mes || 0), cons = +(a.consumo_mes || 0)
                  const invA = +(a.inv_ativos || 0)
                  return (
                    <tr key={loja.id}>
                      <td><span className="ic-cell"><Store size={14} strokeWidth={1.75} />{loja.nome}</span></td>
                      <td className={'r num' + (val < 0 ? ' neg' : '')}>{brl(val)}</td>
                      <td className="r num">{brl(compMes)}</td>
                      <td className="r num">{brl(cc.cmv)}</td>
                      <td className="r num dim">{brl(cc.total - cc.cmv)}</td>
                      <td className={'r num' + (perdMes > 0 ? ' neg' : '')}>{brl(perdMes)}</td>
                      <td className="r num">{fat > 0 ? pct(cons / fat * 100) : '—'}</td>
                      <td className="r num" style={{ fontWeight: 600, color: invA > 0 ? 'var(--brand-ink)' : 'var(--n-400)' }}>{invA} / {+(a.inv_total || 0)}</td>
                    </tr>
                  )
                })}
            </tbody>
            <tfoot><tr>
              <td>Total da rede</td>
              <td className={'r num' + (tot.val < 0 ? ' neg' : '')}>{brl(tot.val)}</td>
              <td className="r num">{brl(tot.comp)}</td>
              <td className="r num">{brl(totCmv.cmv)}</td>
              <td className="r num dim">{brl(totCmv.total - totCmv.cmv)}</td>
              <td className={'r num' + (tot.perd > 0 ? ' neg' : '')}>{brl(tot.perd)}</td>
              <td className="r num" title="Consumo total ÷ faturamento total da rede (não é média das lojas)">{tot.fat > 0 ? pct(tot.cons / tot.fat * 100) : '—'}</td>
              <td className="r num">{tot.inv} / {tot.invT}</td>
            </tr></tfoot>
          </table>
        </div>
      </Panel>
    </div>
  )
}
