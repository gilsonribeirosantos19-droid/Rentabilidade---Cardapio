// E2.6b — custo dos pratos COM SITUAÇÃO (fonte única das telas de margem/preço).
// Mesmo cálculo de custoFichaPorcao (lib/cost.ts), mas cada ingrediente informa DE ONDE veio o custo e
// em que CONDIÇÃO ele está. As condições COEXISTEM (um custo pode ser parcial, estimado e ter suspeita
// ao mesmo tempo) — nenhuma esconde a outra.
//
// Regras (aprovadas pelo dono, 13/12/2026):
//  • Insumo COMPRADO: custo médio oficial da loja (igual a hoje). Sem custo na loja → preço do cadastro,
//    marcado ESTIMADO. Sem nenhum → SEM CUSTO (o prato fica PARCIAL; nunca vira R$ 0 silencioso).
//  • Insumo PROCESSADO: custo TEÓRICO da loja (E2.6a — calculado pelo banco a partir da receita).
//    Sem teórico → custo de referência (oficial do estoque, que pode ter sido gravado pela ficha antiga,
//    ou cadastro), SEMPRE marcado ESTIMADO com a origem. Nunca usa o oficial em silêncio.
//  • Suspeita de inconsistência (alerta da E2.6b parte 1) do ingrediente — ou de qualquer insumo cru da
//    receita do processado — acompanha o custo.
//  • Modo histórico (Engenharia / Curva ABC): processado usa o teórico VIGENTE NA DATA; sem histórico
//    naquela data → marca SEM HISTÓRICO e usa o método anterior, marcado ESTIMADO.
// Ausência de condição NÃO é garantia de custo correto (as telas dizem isso no rodapé).

import { custoMedioNaData, type CostCtx, type FichaItem, type FichasByProduto, type InsumoLike } from './cost'

export type Cond = 'parcial' | 'sem_custo' | 'estimado' | 'herdado' | 'alerta_elevado' | 'alerta_moderado' | 'sem_historico' | 'receita_atual' | 'rascunho' | 'inativo'

export const COND_LABEL: Record<Cond, string> = {
  parcial: 'Custo incompleto (parcial)',
  sem_custo: 'Ingrediente sem custo',
  estimado: 'Custo estimado',
  herdado: 'Custo oficial herdado da ficha antiga (não validado)',
  alerta_elevado: 'Suspeita elevada de inconsistência',
  alerta_moderado: 'Suspeita moderada de inconsistência',
  sem_historico: 'Sem histórico de custo teórico na data',
  receita_atual: 'Receita da data não registrada — usa a receita atual',
  rascunho: 'Usa ficha em RASCUNHO (receita não confirmada)',
  inativo: 'Cadastro inativo ou ficha arquivada (informativo — não muda o custo)',
}
// ordem de gravidade (para o ícone e para a lista de detalhes)
export const COND_ORDEM: Cond[] = ['alerta_elevado', 'alerta_moderado', 'parcial', 'sem_custo', 'estimado', 'herdado', 'sem_historico', 'receita_atual', 'rascunho', 'inativo']

// historica = a condição vem SÓ da falta de histórico antes de 10/12/2026 (fica registrada e entra nas análises;
// a tela não mostra ícone por causa dela — a limitação é avisada no rodapé)
export type Nota = { cond: Cond; texto: string; historica?: boolean }
export type CustoRes = { valor: number; conds: Cond[]; notas: Nota[] }

// custo teórico de um processado numa loja (tabela custo_teorico ou custo_teorico_historico)
export type TeoricoLinha = {
  loja_id: string; insumo_id: string | null; ficha_id?: string
  custo_kg: number | null; custo_kg_parcial: number | null; situacao: string
  motivos?: string[] | null; consumo_por_kg?: Record<string, number> | null
}
// alerta de custo de um insumo comprado numa loja (tabela custo_alerta, só elevado/moderado)
export type AlertaLinha = { loja_id: string; insumo_id: string; nivel: string; motivos?: string[] | null }

export type SitCtx = {
  base: CostCtx                                  // o MESMO contexto de hoje (saldos, insumos, strictLoja, movimentos, dataLimite)
  processados: Set<string>                       // insumo_id que é processado (tem ficha vinculada)
  teorico: Map<string, TeoricoLinha>             // chave loja|insumo (atual ou NA DATA, conforme a tela)
  alertas: Map<string, AlertaLinha>              // chave loja|insumo
  herdados?: Set<string>                         // chave loja|insumo — retrato legado (custo oficial gravado pela ficha)
  nomes?: Record<string, string>                 // insumo_id → nome (para os detalhes)
  historico?: boolean                            // true = teórico é o vigente NA DATA (Engenharia/Curva ABC)
  inativos?: Set<string>                         // insumo_id inativo no cadastro (condição INFORMATIVA, independente do custo)
  custoMedioData?: (insumoId: string) => number  // custo médio do estoque NA DATA (linha do tempo pré-calculada); substitui custoMedioNaData
  antesHistorico?: boolean                       // a data é anterior ao início do histórico (10/12/2026)
}

// combos/meia porção: qual ficha representa o produto? prefere ATIVA, depois RASCUNHO; ARQUIVADA só se for a única
// (assim o produto que continua no combo nunca perde o custo; o uso de ficha arquivada fica marcado como informativo)
const PRIORIDADE_STATUS: Record<string, number> = { ativa: 0, rascunho: 1, arquivada: 2 }
export function prioridadeFicha(status?: string | null) { return PRIORIDADE_STATUS[status || 'ativa'] ?? 1 }
export function escolherFichaPorProduto<T extends { produto_id?: string | null; status?: string | null }>(fichas: T[]): Map<string, T> {
  const m = new Map<string, T>()
  fichas.forEach((f) => { if (!f.produto_id) return; const at = m.get(f.produto_id); if (!at || prioridadeFicha(f.status) < prioridadeFicha(at.status)) m.set(f.produto_id, f) })
  return m
}

export const chave = (loja: string, insumo: string) => loja + '|' + insumo

const UN = new Set(['un', 'pct', 'cx'])
const umDe = (ins?: InsumoLike) => (ins ? (ins.unidade_medida || ins.unidade_compra || 'g') : 'g').toLowerCase()

// índices (cache por array) — evita varrer saldos/insumos a cada ingrediente
type SaldoLike = { insumo_id: string; loja_id?: string | null; custo_medio?: number | null }
const _idxSaldo = new WeakMap<object, Map<string, number>>()
const _idxIns = new WeakMap<object, Map<string, InsumoLike>>()
function saldoLoja(saldos: SaldoLike[] | undefined, loja: string, insumoId: string): number {
  if (!saldos) return 0
  let m = _idxSaldo.get(saldos)
  if (!m) { m = new Map(); for (const s of saldos) { const v = +(s.custo_medio || 0); const k = chave(s.loja_id || '', s.insumo_id); if (v > 0 && !m.has(k)) m.set(k, v) } _idxSaldo.set(saldos, m) }
  return m.get(chave(loja, insumoId)) || 0
}
function insDe(insumos: InsumoLike[] | undefined, id: string): InsumoLike | undefined {
  if (!insumos) return undefined
  let m = _idxIns.get(insumos)
  if (!m) { m = new Map(insumos.map((i) => [i.id, i])); _idxIns.set(insumos, m) }
  return m.get(id)
}

class Acc {
  conds = new Set<Cond>()
  notas: Nota[] = []
  private vistos = new Map<string, Nota>()
  add(cond: Cond, texto: string, historica = false) {
    this.conds.add(cond)
    const k = cond + '§' + texto
    const ja = this.vistos.get(k)
    if (!ja) { const n: Nota = historica ? { cond, texto, historica: true } : { cond, texto }; this.vistos.set(k, n); this.notas.push(n) }
    else if (ja.historica && !historica) delete ja.historica   // ocorreu também FORA do período sem histórico → é real
  }
  merge(o: { conds: Cond[]; notas: Nota[] }) { o.notas.forEach((n) => this.add(n.cond, n.texto, !!n.historica)); o.conds.forEach((c) => this.conds.add(c)) }
  res(valor: number): CustoRes {
    const conds = COND_ORDEM.filter((c) => this.conds.has(c))
    const notas = this.notas.map((n) => ({ ...n })).sort((a, b) => COND_ORDEM.indexOf(a.cond) - COND_ORDEM.indexOf(b.cond))
    return { valor, conds, notas }
  }
}

const nomeDe = (ctx: SitCtx, id: string) => ctx.nomes?.[id] || 'ingrediente'
const lojaTxt = (lojas: string[]) => (lojas.length > 1 ? ' (média das lojas)' : '')

// custo-base (R$/kg ou R$/un) de UM insumo numa loja, com origem/condições.
// Insumo comprado: reproduz EXATAMENTE custoDoInsumo em modo strictLoja (mesmo valor de hoje).
function baseCompradoLoja(insumoId: string, loja: string, ctx: SitCtx, acc: Acc): number {
  const b = ctx.base
  if (ctx.custoMedioData) { const c = ctx.custoMedioData(insumoId); if (c > 0) return c }
  else if (b.dataLimite && (b.entradas || b.saidas)) {
    const r = custoMedioNaData(insumoId, b.dataLimite, b)
    if (r.custo > 0) return r.custo
  }
  const sal = saldoLoja(b.saldos as SaldoLike[] | undefined, loja, insumoId)
  if (sal > 0) return sal
  const ins = insDe(b.insumos, insumoId)
  const pc = ins && +(ins.preco_compra || 0) > 0 ? +(ins.preco_compra || 0) : 0
  if (pc > 0) { acc.add('estimado', `${nomeDe(ctx, insumoId)}: sem custo médio na loja — usa o preço do cadastro`); return pc }
  acc.add('sem_custo', `${nomeDe(ctx, insumoId)}: sem custo disponível`); acc.add('parcial', `${nomeDe(ctx, insumoId)}: sem custo disponível`)
  return 0
}

function alertaDe(insumoId: string, loja: string, ctx: SitCtx, acc: Acc, via?: string) {
  const a = ctx.alertas.get(chave(loja, insumoId))
  if (!a || (a.nivel !== 'elevado' && a.nivel !== 'moderado')) return
  const mot = (a.motivos || []).filter(Boolean).join('; ')
  acc.add(a.nivel === 'elevado' ? 'alerta_elevado' : 'alerta_moderado',
    `${nomeDe(ctx, insumoId)}${via ? ` (na receita de ${via})` : ''}: custo fora do padrão das compras${mot ? ` — ${mot}` : ''}`)
}

function baseProcessadoLoja(insumoId: string, loja: string, ctx: SitCtx, acc: Acc): number {
  const nome = nomeDe(ctx, insumoId)
  const t = ctx.teorico.get(chave(loja, insumoId))
  // suspeitas dos insumos crus da receita do processado acompanham o custo
  if (t?.consumo_por_kg) Object.keys(t.consumo_por_kg).forEach((cru) => alertaDe(cru, loja, ctx, acc, nome))
  const mot = (t?.motivos || []).filter(Boolean).join('; ')
  if (t && (t.situacao === 'completo' || t.situacao === 'estimado') && +(t.custo_kg || 0) > 0) {
    if (t.situacao === 'estimado') acc.add('estimado', `${nome}: custo teórico estimado${mot ? ` — ${mot}` : ''}`)
    return +(t.custo_kg || 0)
  }
  if (t && t.situacao === 'parcial') {
    acc.add('parcial', `${nome}: custo teórico parcial (só a parte conhecida)${mot ? ` — ${mot}` : ''}`)
    return +(t.custo_kg_parcial || 0)
  }
  // sem teórico utilizável → referência SEMPRE marcada
  // h = a estimativa decorre SÓ da data ser anterior ao histórico (nenhum teórico registrado ainda)
  const h = !!ctx.historico && !!ctx.antesHistorico && !t
  if (ctx.historico) acc.add('sem_historico', `${nome}: sem custo teórico registrado na data (histórico começa em 10/12/2026)`, h)
  const motivo = t && t.situacao === 'invalido' ? `custo teórico inválido${mot ? ` (${mot})` : ''}` : 'sem custo teórico'
  const b = ctx.base
  if (ctx.historico) {
    const c = ctx.custoMedioData ? ctx.custoMedioData(insumoId) : (b.dataLimite && (b.entradas || b.saidas) ? custoMedioNaData(insumoId, b.dataLimite, b).custo : 0)
    if (c > 0) { acc.add('estimado', `${nome}: ${motivo} — usa o custo médio do estoque na data`, h); return c }
  }
  const sal = saldoLoja(b.saldos as SaldoLike[] | undefined, loja, insumoId)
  if (sal > 0) {
    acc.add('estimado', `${nome}: ${motivo} — usa o custo oficial do estoque como referência`, h)
    if (ctx.herdados?.has(chave(loja, insumoId))) acc.add('herdado', `${nome}: o custo oficial foi gravado pela ficha antiga e não é validado`)
    return sal
  }
  const ins = insDe(b.insumos, insumoId)
  const pc = ins && +(ins.preco_compra || 0) > 0 ? +(ins.preco_compra || 0) : 0
  if (pc > 0) { acc.add('estimado', `${nome}: ${motivo} — usa o preço do cadastro como referência`, h); return pc }
  acc.add('sem_custo', `${nome}: ${motivo} e sem custo de referência`); acc.add('parcial', `${nome}: sem custo disponível`)
  return 0
}

// custo-base do insumo para 1 loja ou várias (visão "Todas": média simples das lojas com custo, como hoje)
export function custoBaseSituacao(insumoId: string, lojas: string[], ctx: SitCtx): CustoRes {
  const proc = ctx.processados.has(insumoId)
  if (lojas.length <= 1) {
    const acc = new Acc(); const loja = lojas[0] || ''
    const v = proc ? baseProcessadoLoja(insumoId, loja, ctx, acc) : baseCompradoLoja(insumoId, loja, ctx, acc)
    if (!proc) alertaDe(insumoId, loja, ctx, acc)
    return acc.res(v)
  }
  // várias lojas
  const acc = new Acc()
  if (!proc) {
    // mesma regra de hoje (Precificação "Todas"): média do custo médio das lojas com custo > 0; senão cadastro
    const vals = (ctx.base.saldos || []).filter((s) => s.insumo_id === insumoId && lojas.includes(s.loja_id || '') && +(s.custo_medio || 0) > 0)
    lojas.forEach((l) => alertaDe(insumoId, l, ctx, acc))
    if (vals.length) return acc.res(vals.reduce((a, s) => a + +(s.custo_medio || 0), 0) / vals.length)
    const ins = insDe(ctx.base.insumos, insumoId)
    const pc = ins && +(ins.preco_compra || 0) > 0 ? +(ins.preco_compra || 0) : 0
    if (pc > 0) { acc.add('estimado', `${nomeDe(ctx, insumoId)}: sem custo médio nas lojas — usa o preço do cadastro${lojaTxt(lojas)}`); return acc.res(pc) }
    acc.add('sem_custo', `${nomeDe(ctx, insumoId)}: sem custo disponível`); acc.add('parcial', `${nomeDe(ctx, insumoId)}: sem custo disponível`)
    return acc.res(0)
  }
  // processado: média dos teóricos das lojas que têm teórico; lojas sem teórico entram como referência marcada
  const porLoja = lojas.map((l) => { const a1 = new Acc(); const v = baseProcessadoLoja(insumoId, l, ctx, a1); return { v, r: a1.res(v) } })
  const com = porLoja.filter((x) => x.v > 0)
  if (!com.length) { porLoja.forEach((x) => acc.merge(x.r)); return acc.res(0) }
  // média só das lojas com custo; lojas sem custo ficam registradas (a média é estimada), sem tornar o prato parcial
  com.forEach((x) => acc.merge(x.r))
  const semCusto = porLoja.length - com.length
  if (semCusto > 0) acc.add('estimado', `${nomeDe(ctx, insumoId)}: sem custo em ${semCusto} loja(s) — média das demais`)
  return acc.res(com.reduce((a, x) => a + x.v, 0) / com.length)
}

// custo de UMA porção — espelho FIEL de custoFichaPorcao (lib/cost.ts), com situação
export function custoFichaSituacao(itens: FichaItem[], rendimentoPorcoes: number, lojas: string[], ctx: SitCtx,
                                   fichasByProduto?: FichasByProduto, seen?: Set<string>, nomesProduto?: Record<string, string>): CustoRes {
  const insumos = ctx.base.insumos || []
  const acc = new Acc()
  let total = 0
  ;(itens || []).forEach((it) => {
    if (it.produto_id) {
      const nm = nomesProduto?.[it.produto_id] || 'item do combo'
      if (!fichasByProduto || (seen && seen.has(it.produto_id))) { acc.add('parcial', `${nm}: não entra no custo (sem ficha ou ciclo)`); return }
      const base = fichasByProduto.get(it.produto_id)
      if (!base) { acc.add('parcial', `${nm}: produto sem ficha técnica — não entra no custo`); return }
      const s2 = new Set(seen || []); s2.add(it.produto_id)
      if (base.status === 'arquivada') acc.add('inativo', `${nm}: usa a ficha ARQUIVADA (única ficha do produto)`)
      if (base.status === 'rascunho') acc.add('rascunho', `${nm}: usa a ficha em RASCUNHO (não há ficha ativa do produto)`)
      if (base.insumo_vinculado_id && Number(base.rendimento_receita_g) > 0) {
        const lote = custoFichaSituacao(base.itens || [], 1, lojas, ctx, fichasByProduto, s2, nomesProduto)
        acc.merge(lote)
        total += lote.valor / (Number(base.rendimento_receita_g) / 1000) * (+(it.quantidade_g || 0))
      } else {
        const p = custoFichaSituacao(base.itens || [], base.rendimento_porcoes || 1, lojas, ctx, fichasByProduto, s2, nomesProduto)
        acc.merge(p)
        total += p.valor * (+(it.quantidade_g || 0))
      }
      return
    }
    const ins = insDe(insumos, it.insumo_id || '')
    if (!ins) { acc.add('sem_custo', `${nomeDe(ctx, it.insumo_id || '')}: ingrediente não encontrado no cadastro`); acc.add('parcial', `${nomeDe(ctx, it.insumo_id || '')}: ingrediente não encontrado no cadastro — não entra no custo`); return }
    if (ctx.inativos?.has(ins.id)) acc.add('inativo', `${nomeDe(ctx, ins.id)}: ingrediente INATIVO no cadastro (custo calculado normalmente)`)
    const b = custoBaseSituacao(it.insumo_id || '', lojas, ctx)
    acc.merge(b)
    const um = umDe(ins)
    if (UN.has(um)) total += b.valor * (+(it.quantidade_g || 0))
    else { const rend = (ins && +(ins.rendimento_pct || 0) > 0) ? (ins.rendimento_pct as number) / 100 : 1; total += (b.valor / rend / 1000) * (+(it.quantidade_g || 0)) }
  })
  const por = +rendimentoPorcoes > 0 ? +rendimentoPorcoes : 1
  return acc.res(total / por)
}

// custo de um ingrediente (linha da ficha) com situação — usado na janela da ficha
export function custoIngredienteSituacao(ins: InsumoLike, qtd: number, lojas: string[], ctx: SitCtx): CustoRes {
  let b = custoBaseSituacao(ins.id, lojas, ctx)
  if (ctx.inativos?.has(ins.id)) b = juntarSituacoes([b, { valor: 0, conds: ['inativo'], notas: [{ cond: 'inativo', texto: `${nomeDe(ctx, ins.id)}: ingrediente INATIVO no cadastro (custo calculado normalmente)` }] }], b.valor)
  const um = umDe(ins)
  const v = UN.has(um) ? b.valor * qtd : b.valor / ((+(ins.rendimento_pct || 0) > 0 ? (ins.rendimento_pct as number) : 100) / 100) / 1000 * qtd
  return { ...b, valor: v }
}

// junta as situações de várias partes (ex.: linhas da ficha) num resultado só
export function juntarSituacoes(partes: (CustoRes | null | undefined)[], valor: number): CustoRes {
  const acc = new Acc(); partes.forEach((p) => { if (p) acc.merge(p) }); return acc.res(valor)
}

// indicadores (CMV, margem, markup) carregam a condição do custo — só as que mudam o número
export const indicadorIncerto = (r: CustoRes) => r.conds.some((c) => c === 'parcial' || c === 'sem_custo' || c === 'estimado' || c === 'sem_historico' || c === 'receita_atual')
// condições que merecem ÍCONE na linha (as só-históricas ficam no rodapé)
export const notasVisiveis = (r: CustoRes) => r.notas.filter((n) => !n.historica)
export const textoCondicoes = (r: CustoRes) => r.conds.map((c) => COND_LABEL[c]).join(' · ')
