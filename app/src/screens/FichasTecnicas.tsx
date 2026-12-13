import { useMemo, useState } from 'react'
import { EllipsisVertical, Pencil } from 'lucide-react'
import { ICO } from '../components/icon'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useLoja } from '../lib/loja'
import { type FichasByProduto } from '../lib/cost'
import { custoBaseSituacao, custoFichaSituacao, escolherFichaPorProduto, custoIngredienteSituacao, indicadorIncerto, textoCondicoes, type CustoRes, type SitCtx } from '../lib/custoSituacao'
import { useCustoSituacaoAtual } from '../lib/useCustoSituacao'
import { CustoMarca, AVISO_SEM_MARCA, INCERTO_STYLE } from '../components/CustoMarca'
import { FichaModal } from './FichaModal'
import { brlCur as brl } from '../lib/format'
import { imprimirFichaOperacional, ehReferencia, montarLinhasPar, type OpOpcoes } from '../lib/fichaOperacional'
import './fichas.css'

type Item = { id?: string; insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number; ordem?: number }
type Ficha = {
  id: string; nome?: string; categoria?: string; rendimento_porcoes?: number; preco_venda?: number | null
  status?: string; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; produto_id?: string | null
  preco_delivery?: number | null; observacoes?: string | null; created_at?: string; atualizado_em?: string
  modo_preparo?: string | null; versao_atual?: number | null; foto_url?: string | null; peso_aprox_g?: number | null
  itens_ficha?: Item[]
}
type PrecoParams = { txDel: number; txCar: number; txImp: number; txIfood: number; margMin: number }
type Insumo = { id: string; nome?: string; categoria?: string; preco_compra?: number; rendimento_pct?: number; unidade_medida?: string; unidade_compra?: string; codigo_interno?: number }
type ProdutoMin = { id: string; nome?: string; grupo?: string; categoria?: string; situacao?: string; ativo?: boolean; codigo_pdv?: string; preco_venda?: number | null }
type Saldo = { insumo_id: string; custo_medio?: number; loja_id?: string }

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const uniq = (a: (string | undefined)[]) => [...new Set(a.filter(Boolean) as string[])].sort()

// ── Impressão de fichas (1 ou várias) — layout tipo Everest, print do navegador (Imprimir/PDF) ──
type PrintCtx = {
  insMap: Record<string, Insumo>; produtoById: Record<string, ProdutoMin>; processadoIds: Set<string>
  custoItem: (it: Item) => number; custoBase: (ins: Insumo) => number
  metricas: (f: Ficha) => { custo: number; pv: number; cmv: number | null; margem: number | null; sit?: CustoRes }
  codigo: (f: Ficha) => string; statusText: (f: Ficha) => string
}
const _esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]))
const _fmtQ = (q: number, um: string) => (um === 'kg' || um === 'litro') ? (q / 1000).toFixed(3) + ' ' + um : (+q.toFixed(3)) + ' ' + um
function _blocoFicha(ficha: Ficha, empresa: Record<string, string>, ctx: PrintCtx): string {
  const itens = [...(ficha.itens_ficha || [])].sort((a, b) => (a.ordem || 0) - (b.ordem || 0))
  const m = ctx.metricas(ficha); const custo = m.custo, pv = m.pv, cmv = m.cmv
  const markup = custo > 0 && pv > 0 ? pv / custo : null
  const custoTot = itens.reduce((s, it) => s + ctx.custoItem(it), 0)
  const nomeEmp = empresa.razao_social || empresa.nome || 'Ficha Técnica'
  const rows = itens.map((it) => {
    if (it.produto_id) {
      const p = ctx.produtoById[it.produto_id]; const mult = Number(it.quantidade_g) || 0
      return `<tr><td>${_esc(p?.nome || '(produto)')}</td><td>Produto</td><td class="r">—</td><td class="r">—</td><td class="r">${_esc(mult.toLocaleString('pt-BR'))}</td><td class="r">—</td><td class="r">—</td><td class="r">${_esc(brl(ctx.custoItem(it)))}</td></tr>`
    }
    const ins = ctx.insMap[it.insumo_id || '']; const um = ins ? (ins.unidade_medida || ins.unidade_compra || 'g') : 'g'
    const isUnit = um === 'un' || um === 'pct' || um === 'cx'; const rendPct = ins ? (Number(ins.rendimento_pct) || 100) : 100
    const fator = isUnit ? 1 : (rendPct > 0 ? 100 / rendPct : 1); const preco = ins ? ctx.custoBase(ins) : 0
    const netQ = Number(it.quantidade_g) || 0; const tipoItem = ins ? (ctx.processadoIds.has(ins.id) ? 'Produto Intermediário' : 'Matéria Prima') : '—'
    return `<tr><td>${_esc(ins?.nome || '—')}</td><td>${tipoItem}</td><td class="r">${rendPct}%</td><td class="r">${_esc(brl(preco))}</td><td class="r">${_esc(_fmtQ(netQ, um))}</td><td class="r">${fator.toFixed(3)}</td><td class="r">${_esc(_fmtQ(netQ * fator, um))}</td><td class="r">${_esc(brl(ctx.custoItem(it)))}</td></tr>`
  }).join('')
  const cmvTxt = cmv !== null ? cmv.toFixed(1) + '%' : '—'; const margTxt = m.margem !== null ? m.margem.toFixed(1) + '%' : '—'; const mkTxt = markup !== null ? markup.toFixed(2) + 'x' : '—'
  return `<section class="pagina">
    <div class="hdr"><div class="emp">${_esc(nomeEmp)}</div>${empresa.endereco ? `<div class="sub">${_esc(empresa.endereco)}</div>` : ''}${empresa.cnpj ? `<div class="sub">CNPJ: ${_esc(empresa.cnpj)}</div>` : ''}</div>
    <div class="titulo">FICHA TÉCNICA</div>
    <table class="item"><tr><th>Código</th><th>Descrição</th><th>Grupo</th><th class="r">Rendimento</th><th class="r">Custo/un</th><th class="r">Preço</th><th class="r">CMV%</th><th>Situação</th></tr>
    <tr><td>${_esc(ctx.codigo(ficha) || '—')}</td><td><b>${_esc(ficha.nome)}</b></td><td>${_esc(ficha.categoria || '—')}</td><td class="r">${ficha.rendimento_porcoes || 1} un</td><td class="r">${_esc(brl(custo))}</td><td class="r">${pv > 0 ? _esc(brl(pv)) : '—'}</td><td class="r">${cmvTxt}</td><td>${_esc(ctx.statusText(ficha))}</td></tr></table>
    <div class="sec">INSUMOS</div>
    <table class="ing"><thead><tr><th>Ingrediente</th><th>Tipo do item</th><th class="r">% Aprov.</th><th class="r">Preço</th><th class="r">Qtd. utilizada</th><th class="r">Fator</th><th class="r">Qtd baixa est.</th><th class="r">Custo</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" style="text-align:center;color:#888">Nenhum ingrediente</td></tr>'}</tbody>
    <tfoot><tr><td colspan="7" class="r">Custo total da receita</td><td class="r">${_esc(brl(custoTot))}</td></tr></tfoot></table>
    <div class="fin"><div>Custo/un: <b>${_esc(brl(custo))}</b></div><div>Preço: <b>${pv > 0 ? _esc(brl(pv)) : '—'}</b></div><div>CMV%: <b>${cmvTxt}</b></div><div>Margem%: <b>${margTxt}</b></div><div>Markup: <b>${mkTxt}</b></div></div>
    ${ficha.observacoes ? `<div class="sec" style="margin-top:10px">OBSERVAÇÕES</div><div style="border:1px solid #999;border-top:0;padding:6px;font-size:10px">${_esc(ficha.observacoes)}</div>` : ''}
  </section>`
}
function printFichas(fichas: Ficha[], empresa: Record<string, string> | null, ctx: PrintCtx) {
  if (!fichas.length) { alert('Nenhuma ficha para imprimir.'); return }
  const body = fichas.map((f) => _blocoFicha(f, empresa || {}, ctx)).join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Fichas Técnicas</title><style>
    *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact} body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#111;margin:0;background:#e5e7eb} table{width:100%;border-collapse:collapse} .r{text-align:right}
    .pagina{background:#fff;width:210mm;min-height:297mm;margin:14px auto;padding:16mm;box-shadow:0 2px 12px rgba(0,0,0,.25)} .pagina:not(:last-child){page-break-after:always}
    @media print{body{background:#fff} .pagina{width:auto;min-height:0;margin:0;padding:12mm;box-shadow:none}}
    .hdr{border:1px solid #333;padding:10px 14px} .hdr .emp{font-size:14px;font-weight:bold} .hdr .sub{font-size:10px;color:#333;margin-top:2px}
    .titulo{text-align:center;font-weight:bold;font-size:13px;border:1px solid #333;border-top:0;padding:6px;letter-spacing:.05em}
    .item td,.item th{border:1px solid #999;padding:4px 6px;font-size:10.5px} .item th{background:#eef2f8;text-align:left}
    .sec{background:#14315f;color:#fff;font-weight:bold;padding:4px 8px;font-size:10.5px}
    .ing td,.ing th{border:1px solid #999;padding:3px 6px;font-size:10px} .ing th{background:#14315f;color:#fff;text-align:left} .ing tfoot td{font-weight:bold;background:#f1f5f9}
    .fin{margin-top:10px;display:flex;gap:8px;flex-wrap:wrap} .fin div{border:1px solid #ccc;border-radius:4px;padding:4px 10px;font-size:10px}
  </style></head><body>${body}</body></html>`
  const w = window.open('', '_blank', 'width=980,height=800')
  if (!w) { alert('Permita pop-ups para imprimir as fichas.'); return }
  w.document.write(html); w.document.close(); w.focus()
  setTimeout(() => w.print(), 350)
}

export function FichasTecnicas() {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('fichas')   // Controle Total = edita; Somente Leitura = só vê
  const { lojas, lojaId } = useLoja()
  // custo da ficha: usa a loja GLOBAL selecionada; se estiver em "Todas", usa a Ponta Negra
  // (só a Ficha abre na Ponta Negra — o resto do app fica em "Todas", pedido do dono).
  const lojaCusto = useMemo(() => lojaId || (lojas.find((l) => (l.nome || '').toLowerCase().includes('ponta negra'))?.id ?? ''), [lojaId, lojas])
  const qc = useQueryClient()
  // arquivar (desativar) / reativar uma ficha — muda só o status
  const statusMut = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => { const { error } = await supabase.from('fichas_tecnicas').update({ status }).eq('id', id); if (error) throw error },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['fichas'] }),
    onError: (e: Error) => alert('Erro: ' + e.message),
  })
  const [busca, setBusca] = useState('')
  const [fCat, setFCat] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [fCmv, setFCmv] = useState('')
  const [ver, setVer] = useState<Ficha | null>(null)
  const [editing, setEditing] = useState<Ficha | 'new' | null>(null)
  const [dup, setDup] = useState<Ficha | null>(null)   // ficha ORIGEM da duplicação
  const [menu, setMenu] = useState<{ f: Ficha; x: number; y: number } | null>(null)   // menu "⋮" de ações da linha
  const [opFichas, setOpFichas] = useState<Ficha[] | null>(null)   // ficha operacional (cozinha): fichas escolhidas p/ imprimir

  const { data: fichas = [], isLoading } = useQuery({
    queryKey: ['fichas', tenantId], enabled: !!tenantId,
    // fetchAll: vence o teto de 1000 do PostgREST (o range vale pra ficha; o embed dos itens vem junto)
    queryFn: () => fetchAll<Ficha>((f, t) => supabase.from('fichas_tecnicas')
      .select('*, itens_ficha(id,insumo_id,produto_id,quantidade_g,ordem)')
      .eq('tenant_id', tenantId).order('nome').order('id').range(f, t)),
  })
  const { data: insumos = [] } = useQuery({
    queryKey: ['insumos-min', tenantId], enabled: !!tenantId,
    // fetchAll: vence o teto de 1000 do PostgREST (senão insumos somem e a ficha que os usa fica custo R$ 0)
    queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,categoria,preco_compra,rendimento_pct,unidade_medida,unidade_compra,codigo_interno').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)),
  })
  // E2.6b: insumos INATIVOS só para o custo (não entram na lista de seleção) — inativo é condição informativa, não zera o custo
  const { data: insumosInativos = [] } = useQuery({
    queryKey: ['insumos-inativos', tenantId], enabled: !!tenantId,
    queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,categoria,preco_compra,rendimento_pct,unidade_medida,unidade_compra,codigo_interno').eq('tenant_id', tenantId).eq('ativo', false).order('id').range(f, t)),
  })
  const { data: produtos = [] } = useQuery({
    queryKey: ['produtos-min', tenantId], enabled: !!tenantId,
    // fetchAll: vence o teto de 1000 do PostgREST (senão produtos somem e o código da ficha fica "—")
    queryFn: () => fetchAll<ProdutoMin>((f, t) => supabase.from('produtos').select('id,nome,grupo,categoria,situacao,ativo,codigo_pdv,preco_venda').eq('tenant_id', tenantId).order('nome').order('id').range(f, t)),
  })
  const { data: saldos = [] } = useQuery({
    queryKey: ['saldos', tenantId], enabled: !!tenantId,
    queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('insumo_id,custo_medio,loja_id').eq('tenant_id', tenantId).order('id').range(f, t)),
  })
  // parâmetros de precificação (taxas que saem da venda) — pra Margem Salão/Delivery
  const { data: precoParams } = useQuery({
    queryKey: ['fic-precparams', tenantId], enabled: !!tenantId,
    queryFn: async () => {
      const { data } = await supabase.from('parametros').select('chave,valor').eq('tenant_id', tenantId).eq('modulo', 'precificacao')
      const mp = Object.fromEntries((data ?? []).map((r: { chave: string; valor: string }) => [r.chave, parseFloat(r.valor)]))
      return { txDel: mp.taxa_delivery ?? 27, txCar: mp.taxa_cartao ?? 3, txImp: mp.imposto ?? 6, txIfood: mp.taxa_ifood ?? 27, margMin: mp.margem_minima ?? 20 } as PrecoParams
    },
  })
  const params: PrecoParams = precoParams ?? { txDel: 27, txCar: 3, txImp: 6, txIfood: 27, margMin: 20 }

  // inclui INATIVOS: ficha que ainda usa ingrediente inativo mostra o nome e o custo real (condição informativa)
  const insMap = useMemo(() => Object.fromEntries([...insumos, ...insumosInativos].map((i) => [i.id, i])), [insumos, insumosInativos])
  const produtoById = useMemo(() => Object.fromEntries(produtos.map((p) => [p.id, p])) as Record<string, ProdutoMin>, [produtos])
  const { data: empresa } = useQuery({
    queryKey: ['fic-empresa', lojaCusto], enabled: !!lojaCusto,
    queryFn: async () => { const { data } = await supabase.from('lojas').select('*').eq('id', lojaCusto).limit(1).maybeSingle(); return (data || null) as Record<string, string> | null },
  })
  // código do item da ficha: produto → código PDV; processado (insumo vinculado) → código interno do insumo
  const fichaCodigo = (f: Ficha): string => {
    if (f.produto_id) return produtoById[f.produto_id]?.codigo_pdv || '—'
    const ci = f.insumo_vinculado_id ? insMap[f.insumo_vinculado_id]?.codigo_interno : undefined
    return ci != null ? String(ci).padStart(6, '0') : '—'
  }
  // ficha que representa o produto (combos / meia porção): prefere ATIVA, depois rascunho; arquivada só se for a única
  const fichaByProduto = useMemo(() => Object.fromEntries(escolherFichaPorProduto(fichas)), [fichas]) as Record<string, Ficha>
  // insumos que SÃO processados (têm ficha vinculada) → "Produto Intermediário"; o resto = "Matéria Prima"
  const processadoIds = useMemo(() => new Set(fichas.filter((f) => f.insumo_vinculado_id).map((f) => f.insumo_vinculado_id as string)), [fichas])

  // ── custo ── E2.6b (13/12/2026): FONTE ÚNICA = lib/custoSituacao (espelho de custoFichaPorcao, modo ESTRITO POR LOJA).
  //   Insumo comprado: custo médio da loja (Ponta Negra em "Todas") → cadastro (ESTIMADO) → sem custo (PARCIAL).
  //   Insumo PROCESSADO: custo TEÓRICO da loja (E2.6a); sem teórico → referência marcada (nunca em silêncio).
  //   Cada custo carrega sua SITUAÇÃO (parcial / estimado / herdado / suspeita) — as condições coexistem.
  const costCtx = useMemo(() => ({ saldos, insumos: [...insumos, ...insumosInativos], strictLoja: true }), [saldos, insumos, insumosInativos])
  const sitDados = useCustoSituacaoAtual(tenantId)
  const sitCtx: SitCtx = useMemo(() => ({
    base: costCtx, processados: processadoIds, teorico: sitDados.teorico, alertas: sitDados.alertas, herdados: sitDados.herdados,
    nomes: Object.fromEntries([...insumos, ...insumosInativos].map((i) => [i.id, i.nome || 'ingrediente'])),
    inativos: new Set(insumosInativos.map((i) => i.id)),
  }), [costCtx, processadoIds, sitDados.teorico, sitDados.alertas, sitDados.herdados, insumos, insumosInativos])
  const lojasCusto = useMemo(() => [lojaCusto || ''], [lojaCusto])
  // combos/meia porção descem para a ficha escolhida do produto (ativa > rascunho > arquivada) — mesma regra da Precificação
  const fbp: FichasByProduto = useMemo(() => new Map(Object.values(fichaByProduto).map((f) => [f.produto_id!, {
    itens: (f.itens_ficha || []).map((it) => ({ insumo_id: it.insumo_id || undefined, produto_id: it.produto_id, quantidade_g: it.quantidade_g })),
    rendimento_porcoes: f.rendimento_porcoes, insumo_vinculado_id: f.insumo_vinculado_id, rendimento_receita_g: f.rendimento_receita_g, status: f.status,
  }])), [fichaByProduto])
  const nomesProd = useMemo(() => Object.fromEntries(produtos.map((p) => [p.id, p.nome || 'produto'])), [produtos])
  // custo de 1 porção (ou 1 kg/L, se for processado) com situação — cache por ficha
  const sitCache = useMemo(() => new Map<string, CustoRes>(), [sitCtx, fbp, lojasCusto, nomesProd])
  const sitFicha = (f: Ficha): CustoRes => {
    const hit = sitCache.get(f.id); if (hit) return hit
    const itens = (f.itens_ficha || []).map((it) => ({ insumo_id: it.insumo_id || undefined, produto_id: it.produto_id, quantidade_g: it.quantidade_g }))
    const semi = !!f.insumo_vinculado_id && Number(f.rendimento_receita_g) > 0
    const seen = new Set<string>(f.produto_id ? [f.produto_id] : [])
    const r = custoFichaSituacao(itens, semi ? 1 : (Number(f.rendimento_porcoes) > 0 ? Number(f.rendimento_porcoes) : 1), lojasCusto, sitCtx, fbp, seen, nomesProd)
    const out = semi ? { ...r, valor: r.valor / (Number(f.rendimento_receita_g) / 1000) } : r
    sitCache.set(f.id, out); return out
  }
  const custoBase = (ins: Insumo) => custoBaseSituacao(ins.id, lojasCusto, sitCtx).valor
  const custoIngSit = (ins: Insumo, qtdG: number) => custoIngredienteSituacao(ins, qtdG, lojasCusto, sitCtx)
  const custoIngrediente = (ins: Insumo, qtdG: number) => custoIngSit(ins, qtdG).valor
  const custoProdutoSit = (pid: string): CustoRes => { const f = fichaByProduto[pid]; return f ? sitFicha(f) : { valor: 0, conds: ['parcial'], notas: [{ cond: 'parcial', texto: (nomesProd[pid] || 'produto') + ': sem ficha técnica — não entra no custo' }] } }
  const custoItem = (it: Item, _seen?: Set<string>): number => {
    const q = Number(it.quantidade_g) || 0
    if (it.produto_id) return custoProdutoSit(it.produto_id).valor * q
    const ins = insMap[it.insumo_id || '']
    return ins ? custoIngrediente(ins, q) : 0
  }

  const metricas = (f: Ficha) => {
    const sit = sitFicha(f)
    const custo = sit.valor
    // preço de venda: o da ficha se tiver; senão vem do PRODUTO cadastrado (fallback automático)
    const pv = Number(f.preco_venda) || Number(f.produto_id ? produtoById[f.produto_id]?.preco_venda : 0) || 0
    const cmv = custo > 0 && pv > 0 ? (custo / pv) * 100 : null
    const margem = custo > 0 && pv > 0 ? ((pv - custo) / pv) * 100 : null
    return { custo, pv, cmv, margem, sit }
  }
  const statusPill = (f: Ficha, cmv: number | null, pv: number) => {
    if (f.status === 'rascunho') return { t: 'Rascunho', bg: '#f1f5f9', c: '#64748b' }
    if (f.status === 'arquivada') return { t: 'Arquivada', bg: '#f1f5f9', c: '#94a3b8' }
    if (!pv) return { t: 'Sem preço', bg: '#f1f5f9', c: '#64748b' }
    if (cmv !== null && cmv > 38) return { t: 'Crítica', bg: '#fee2e2', c: '#e11d48' }
    if (cmv !== null && cmv > 30) return { t: 'Atenção', bg: '#fef3c7', c: '#f59e0b' }
    return { t: 'Ativa', bg: '#dcfce7', c: '#16a34a' }
  }

  const categorias = useMemo(() => uniq(fichas.map((f) => f.categoria)), [fichas])
  const printCtx: PrintCtx = {
    insMap, produtoById, processadoIds,
    custoItem: (it) => custoItem(it, new Set()),
    custoBase, metricas, codigo: fichaCodigo,
    statusText: (f) => { const mm = metricas(f); return statusPill(f, mm.cmv, mm.pv).t },
  }
  const imprimirLista = (fs: Ficha[]) => printFichas(fs, empresa ?? null, printCtx)
  const imprimirOperacional = (fs: Ficha[], o: OpOpcoes) => imprimirFichaOperacional(fs, {
    tenantId: tenantId || '', insMap,
    prodNome: Object.fromEntries(produtos.map((p) => [p.id, p.nome || ''])),
    todas: fichas,
    codigo: (f) => fichaCodigo(f as Ficha),
  }, o)
  const filtrada = useMemo(() => {
    const q = norm(busca.trim())
    const arr = fichas.filter((f) => {
      if (q && !norm(f.nome || '').includes(q)) return false
      if (fCat && (f.categoria || '') !== fCat) return false
      if (fStatus) { if ((f.status || 'ativa') !== fStatus) return false }
      else if ((f.status || 'ativa') === 'arquivada') return false   // sem filtro: esconde as arquivadas
      if (fCmv) {
        const { cmv, pv } = metricas(f)
        if (fCmv === 'sem' && pv) return false
        if (fCmv === 'verde' && !(cmv !== null && cmv <= 30)) return false
        if (fCmv === 'amarelo' && !(cmv !== null && cmv > 30 && cmv <= 38)) return false
        if (fCmv === 'vermelho' && !(cmv !== null && cmv > 38)) return false
      }
      return true
    })
    // fichas COM preço de venda aparecem primeiro; depois ordem alfabética por nome
    return arr.sort((a, b) => {
      const pa = (metricas(a).pv || 0) > 0 ? 1 : 0
      const pb = (metricas(b).pv || 0) > 0 ? 1 : 0
      if (pa !== pb) return pb - pa
      return (a.nome || '').localeCompare(b.nome || '', 'pt-BR')
    })
  }, [fichas, busca, fCat, fStatus, fCmv]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fic-screen">
      <div className="ds-filterbar">
        <div className="ds-field" style={{ minWidth: 240 }}><label>Buscar</label>
          <div className="srch">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            <input className="field" style={{ width: '100%' }} placeholder="Buscar ficha..." value={busca} onChange={(e) => setBusca(e.target.value)} />
          </div>
        </div>
        <div className="ds-field"><label>Categoria</label>
          <select className="field" value={fCat} onChange={(e) => setFCat(e.target.value)}>
            <option value="">Todas categorias</option>
            {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="ds-field"><label>Status</label>
          <select className="field" value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
            <option value="">Todos</option><option value="ativa">Ativa</option><option value="rascunho">Rascunho</option><option value="arquivada">Arquivada</option>
          </select>
        </div>
        <div className="ds-field"><label>CMV</label>
          <select className="field" value={fCmv} onChange={(e) => setFCmv(e.target.value)}>
            <option value="">Todos</option>
            <option value="verde">🟢 Bom (≤30%)</option>
            <option value="amarelo">🟡 Atenção (≤38%)</option>
            <option value="vermelho">🔴 Crítico (&gt;38%)</option>
            <option value="sem">Sem preço</option>
          </select>
        </div>
        <div className="ds-actions">
          <button className="btn-ghost"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg> Mais filtros</button>
          <button className="btn-ghost" onClick={() => imprimirLista(filtrada)} title="Imprimir / Salvar PDF de todas as fichas do filtro">🖨 Imprimir ({filtrada.length})</button>
          <button className="btn-ghost" onClick={() => setOpFichas(filtrada)} title="Ficha da cozinha: sem custo/preço, com foto, quantidades e modo de preparo">🍳 Ficha operacional ({filtrada.length})</button>
          {canEdit
            ? <button className="fic-nova" onClick={() => setEditing('new')}>+ Nova ficha</button>
            : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20 }}>👁 Somente leitura</span>}
        </div>
      </div>

      <div className="tbl-card"><div className="tbl-scroll">
        <table>
          <thead><tr>
            <th>Código</th><th>Nome da Ficha</th><th>Categoria</th><th>Rendimento</th>
            <th className="r">Custo</th><th className="r">Preço Venda</th><th className="r">CMV%</th><th className="r">Margem%</th><th>Status</th><th>Ações</th>
          </tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={10} className="empty">Carregando…</td></tr>
              : filtrada.length === 0 ? <tr><td colSpan={10} className="empty" style={{ height: 70 }}>Nenhuma ficha encontrada</td></tr>
              : filtrada.map((f) => {
                const { custo, pv, cmv, margem, sit } = metricas(f)
                const st = statusPill(f, cmv, pv)
                const inc = indicadorIncerto(sit) && cmv !== null ? { style: { color: '#334155', ...INCERTO_STYLE }, title: 'Calculado sobre custo ' + textoCondicoes(sit).toLowerCase() } : { style: { color: '#334155' } }
                return (
                  <tr key={f.id} onClick={() => setVer(f)}>
                    <td className="mono" style={{ color: '#64748b', fontSize: 12 }}>{fichaCodigo(f)}</td>
                    <td>{f.nome}</td>
                    <td style={{ color: '#475569' }}>{f.categoria || '—'}</td>
                    <td style={{ color: '#64748b', fontSize: 12 }}>{f.insumo_vinculado_id ? `1 ${insMap[f.insumo_vinculado_id]?.unidade_medida || insMap[f.insumo_vinculado_id]?.unidade_compra || 'un'}` : `${f.rendimento_porcoes || 1} un`}</td>
                    <td className="r mono"><CustoMarca res={sit} titulo={f.nome} />{custo > 0 ? brl(custo) : '—'}</td>
                    <td className="r mono">{pv > 0 ? brl(pv) : '—'}</td>
                    <td className="r mono" {...inc}>{cmv !== null ? cmv.toFixed(1) + '%' : '—'}</td>
                    <td className="r mono" {...inc}>{margem !== null ? margem.toFixed(1) + '%' : '—'}</td>
                    <td style={{ color: '#64748b' }}>{st.t}</td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                      {canEdit
                        ? <button className="kebab-btn" title="Ações" onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu(menu && menu.f.id === f.id ? null : { f, x: r.right, y: r.bottom }) }}><EllipsisVertical {...ICO} /></button>
                        : <span style={{ color: '#cbd5e1' }}>—</span>}
                    </td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>

      <div className="fic-foot">{filtrada.length} fichas<span style={{ marginLeft: 12, color: '#94a3b8' }}>· Custo teórico{lojaId ? '' : ' (loja de referência: Ponta Negra)'}{sitDados.erro ? ' · situação do custo indisponível' : ''}. {AVISO_SEM_MARCA}</span></div>

      {menu && (<>
        <div className="kebab-backdrop" onClick={() => setMenu(null)} />
        <div className="kebab-menu" style={{ top: menu.y + 4, left: menu.x - 168 }}>
          <button className="kebab-item" onClick={() => { setEditing(menu.f); setMenu(null) }}><Pencil {...ICO} /> Editar</button>
          <button className="kebab-item" onClick={() => { setDup(menu.f); setMenu(null) }}>📋 Duplicar</button>
          {(menu.f.status || 'ativa') === 'arquivada'
            ? <button className="kebab-item" onClick={() => { statusMut.mutate({ id: menu.f.id, status: 'ativa' }); setMenu(null) }}>↺ Reativar</button>
            : <button className="kebab-item danger" onClick={() => { const nome = menu.f.nome; const id = menu.f.id; setMenu(null); if (confirm(`Arquivar (desativar) a ficha "${nome}"?`)) statusMut.mutate({ id, status: 'arquivada' }) }}>🗄 Arquivar</button>}
        </div>
      </>)}

      {ver && (() => { const mm = metricas(ver); const st = statusPill(ver, mm.cmv, mm.pv); return (
        <VerFicha ficha={ver} m={mm} st={st} insMap={insMap} custoItem={(it) => custoItem(it, new Set())} custoBase={custoBase} processadoIds={processadoIds} produtoById={produtoById} params={params} tenantId={tenantId} lojaId={lojaCusto} canEdit={canEdit} onClose={() => setVer(null)} onEdit={() => { setEditing(ver); setVer(null) }} onOperacional={() => setOpFichas([ver])} />
      ) })()}
      {opFichas && <OpModal fichas={opFichas} todas={fichas} onClose={() => setOpFichas(null)} onPrint={(o) => { imprimirOperacional(opFichas, o); setOpFichas(null) }} />}
      {(editing || dup) && (() => {
        // DUPLICAR: copia ingredientes/rendimento/preparo da origem, mas SEM id/produto/preço
        // (id vazio → salva NOVA; você escolhe o prato no seletor; preço vem do novo produto).
        const src: Ficha | null = dup
          ? { ...dup, id: '', produto_id: null, nome: '', categoria: '', insumo_vinculado_id: null, rendimento_receita_g: null, preco_venda: null, preco_delivery: null }
          : (editing === 'new' ? null : (editing as Ficha))
        // só produtos ATIVOS no seletor; mantém o produto da ficha em edição (mesmo inativo)
        const ativos = produtos.filter((p) => (p.situacao || (p.ativo !== false ? 'ativo' : 'inativo')) !== 'inativo')
        const pid = (!dup && editing !== 'new') ? (editing as Ficha).produto_id : null
        const prodList = (pid && !ativos.some((p) => p.id === pid)) ? (() => { const ex = produtos.find((p) => p.id === pid); return ex ? [...ativos, ex] : ativos })() : ativos
        const fecha = () => { setEditing(null); setDup(null) }
        return <FichaModal ficha={src} titulo={dup ? 'Duplicar Ficha Técnica' : undefined} produtos={prodList} insumos={insumos} insMap={insMap} custoIng={custoIngrediente} custoProduto={(pid: string) => custoProdutoSit(pid).valor} custoIngSit={custoIngSit} custoProdutoSit={custoProdutoSit} semiAcabadoDe={(pid: string) => { const f = fichaByProduto[pid]; return f && f.insumo_vinculado_id && Number(f.rendimento_receita_g) > 0 ? { insumoId: f.insumo_vinculado_id, rendG: Number(f.rendimento_receita_g) } : null }} lojas={lojas} tenantId={tenantId} onClose={fecha} onSaved={fecha} />
      })()}
    </div>
  )
}

// opções da ficha operacional (cozinha) antes de imprimir — lembra a última escolha neste aparelho
function OpModal({ fichas, todas, onClose, onPrint }: { fichas: Ficha[]; todas: Ficha[]; onClose: () => void; onPrint: (o: OpOpcoes) => void }) {
  const KEY = 'aiko-ficha-operacional-opcoes'
  const [o, setO] = useState<OpOpcoes>(() => { try { return { porFolha: 'par', preparo: true, foto: true, peso: true, ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { return { porFolha: 'par', preparo: true, foto: true, peso: true } } })
  const set = (p: Partial<OpOpcoes>) => setO((x) => ({ ...x, ...p }))
  const ir = () => { try { localStorage.setItem(KEY, JSON.stringify(o)) } catch { /* sem storage */ } onPrint(o) }
  const nMeia = fichas.filter((f) => ehReferencia(f)).length
  const vale = fichas.filter((f) => !ehReferencia(f))
  const par = useMemo(() => {
    if (o.porFolha !== 'par') return { folhas: 0, iguais: 0 }
    const l = montarLinhasPar(fichas, todas)
    return { folhas: Math.ceil(l.length / 2), iguais: l.flat().filter((c) => c?.lado === 'amb').length }
  }, [o.porFolha, fichas, todas])
  const semFoto = vale.filter((f) => !f.foto_url).length, semPrep = vale.filter((f) => !(f.modo_preparo || '').trim()).length
  const chk = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, cursor: 'pointer' } as const
  return (
    <div className="dp-overlay" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: '20px 22px', width: 'min(440px, calc(100vw - 32px))', margin: 'auto', alignSelf: 'center', boxShadow: '0 20px 50px rgba(0,0,0,.25)' }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 17 }}>🍳 Ficha operacional (cozinha)</h2>
        <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#64748b' }}>{vale.length} ficha(s) · sem custo e sem preço{nMeia ? ` · ${nMeia} que só apontam para outro prato (meia porção, rodízios = (RP), combos) ficam de fora` : ''}</p>
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            {(['par', 2, 1] as const).map((n) => <button key={n} type="button" onClick={() => set({ porFolha: n })} style={{ flex: 1, padding: '9px 8px', borderRadius: 9, border: '1.5px solid ' + (o.porFolha === n ? '#c8102e' : '#e2e8f0'), background: o.porFolha === n ? '#fdecee' : '#fff', fontWeight: 700, fontSize: 12.5, cursor: 'pointer' }}>{n === 'par' ? 'À la carte + Rodízio' : n === 2 ? '2 pratos por folha' : '1 prato por folha'}</button>)}
          </div>
          {o.porFolha === 'par' && <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>Folha deitada: o mesmo prato à la carte (vermelho) e no rodízio — ficha (RP) — ao lado (preto). Receita igual nos dois sai numa ficha só; fichas sem par se juntam 2 por linha. {par.folhas} folha(s){par.iguais ? ` · ${par.iguais} prato(s) com receita igual no rodízio` : ''}.</p>}
          <label style={chk}><input type="checkbox" checked={o.preparo} onChange={(e) => set({ preparo: e.target.checked })} /> Modo de preparo{semPrep ? <span style={{ color: '#b45309', fontSize: 12 }}>({semPrep} sem preparo)</span> : null}</label>
          <label style={chk}><input type="checkbox" checked={o.foto} onChange={(e) => set({ foto: e.target.checked })} /> Foto do prato{semFoto ? <span style={{ color: '#b45309', fontSize: 12 }}>({semFoto} sem foto)</span> : null}</label>
          <label style={chk}><input type="checkbox" checked={o.peso} onChange={(e) => set({ peso: e.target.checked })} /> Peso aproximado</label>
        </div>
        <p style={{ fontSize: 12, color: '#64748b', margin: '12px 0 0' }}>Insumos marcados “Aparece na ficha operacional: Não” (óleo, gás, embalagem…) ficam de fora.</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn-ghost" onClick={onClose}>Cancelar</button>
          <button onClick={ir} style={{ background: '#c8102e', color: '#fff', border: 0, borderRadius: 9, padding: '9px 16px', fontWeight: 700, cursor: 'pointer' }}>🖨 Imprimir</button>
        </div>
      </div>
    </div>
  )
}

function VerFicha({ ficha, m, st, insMap, custoItem, custoBase, processadoIds, produtoById, params, tenantId, lojaId, canEdit = true, onClose, onEdit, onOperacional }: {
  ficha: Ficha
  m: { custo: number; pv: number; cmv: number | null; margem: number | null; sit?: CustoRes }
  st: { t: string; bg: string; c: string }
  insMap: Record<string, Insumo>
  custoItem: (it: Item) => number
  custoBase: (ins: Insumo) => number
  processadoIds: Set<string>
  produtoById: Record<string, ProdutoMin>
  params: PrecoParams
  tenantId?: string | null
  lojaId?: string | null
  canEdit?: boolean
  onClose: () => void
  onEdit: () => void
  onOperacional?: () => void
}) {
  const [tab, setTab] = useState<'resumo' | 'ingredientes' | 'financeiro' | 'historico'>('resumo')
  const itens = [...(ficha.itens_ficha || [])].sort((a, b) => (a.ordem || 0) - (b.ordem || 0))
  const custo = m.custo                                   // custo por unidade/porção
  const custoTot = itens.reduce((s, it) => s + custoItem(it), 0)  // custo total da receita
  const pv = m.pv
  const pvDel = Number(ficha.preco_delivery) > 0 ? Number(ficha.preco_delivery) : pv
  const cmv = m.cmv
  const markup = custo > 0 && pv > 0 ? pv / custo : null
  const margemRs = pv > 0 && custo > 0 ? pv - custo : null
  const margemPct = m.margem
  const { txCar, txImp, txIfood, margMin } = params
  // Salão (= também entrega própria): só cartão + imposto
  const margSalao = pv > 0 && custo > 0 ? ((pv - custo - pv * (txCar + txImp) / 100) / pv) * 100 : null
  // Delivery = entrega por app (iFood): desconta a comissão do iFood + imposto, sobre o preço dos apps (preço delivery da ficha, ou salão se vazio)
  const margDeliv = pvDel > 0 && custo > 0 ? ((pvDel - custo - pvDel * (txIfood + txImp) / 100) / pvDel) * 100 : null
  const corMarg = (v: number | null) => (v === null ? '#64748b' : v < margMin ? '#e11d48' : '#16a34a')
  const cmvColor = cmv === null ? '#64748b' : cmv <= 30 ? '#16a34a' : cmv <= 38 ? '#f59e0b' : '#e11d48'

  const insIds = itens.map((it) => it.insumo_id).filter(Boolean) as string[]
  const { data: hist = [] } = useQuery({
    queryKey: ['fic-hist', ficha.id, insIds.join(',')], enabled: !!tenantId && tab === 'historico' && insIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('historico_custo').select('*').eq('tenant_id', tenantId).in('insumo_id', insIds).order('created_at', { ascending: false }).limit(20)
      return (data ?? []) as Record<string, unknown>[]
    },
  })
  const dt = (s?: string) => (s ? new Date(s).toLocaleDateString('pt-BR') : '—')
  const dth = (s?: string) => (s ? new Date(s).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
  const qtdFmt = (it: Item, ins?: Insumo) => {
    const um = ins ? ins.unidade_medida || ins.unidade_compra || 'g' : 'g'
    const q = Number(it.quantidade_g) || 0
    return um === 'kg' || um === 'litro' ? (q / 1000).toFixed(3) + ' ' + um : q + ' ' + um
  }
  // formata uma quantidade (em g p/ kg/litro, ou unidades) respeitando a unidade do insumo
  const fmtQ = (q: number, um: string) => (um === 'kg' || um === 'litro') ? (q / 1000).toFixed(3) + ' ' + um : (+q.toFixed(3)) + ' ' + um

  // dados da empresa (loja) p/ o cabeçalho da impressão
  const { data: empresa } = useQuery({
    queryKey: ['fic-empresa', lojaId], enabled: !!lojaId,
    queryFn: async () => { const { data } = await supabase.from('lojas').select('*').eq('id', lojaId!).limit(1).maybeSingle(); return (data || null) as Record<string, unknown> | null },
  })
  // monta um layout limpo e chama a impressão do navegador (Imprimir OU Salvar em PDF)
  const imprimir = () => {
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]))
    const emp = (empresa || {}) as Record<string, string>
    const nomeEmp = emp.razao_social || emp.nome || 'Ficha Técnica'
    const codigo = ficha.produto_id ? (produtoById[ficha.produto_id]?.codigo_pdv || '') : ''
    const rows = itens.map((it) => {
      if (it.produto_id) {
        const p = produtoById[it.produto_id]
        const mult = Number(it.quantidade_g) || 0
        return `<tr><td>${esc(p?.nome || '(produto)')}</td><td>Produto</td><td class="r">—</td><td class="r">—</td><td class="r">${esc(mult.toLocaleString('pt-BR'))}</td><td class="r">—</td><td class="r">—</td><td class="r">${esc(brl(custoItem(it)))}</td></tr>`
      }
      const ins = insMap[it.insumo_id || '']
      const um = ins ? (ins.unidade_medida || ins.unidade_compra || 'g') : 'g'
      const isUnit = um === 'un' || um === 'pct' || um === 'cx'
      const rendPct = ins ? (Number(ins.rendimento_pct) || 100) : 100
      const fator = isUnit ? 1 : (rendPct > 0 ? 100 / rendPct : 1)
      const preco = ins ? custoBase(ins) : 0
      const netQ = Number(it.quantidade_g) || 0
      const tipoItem = ins ? (processadoIds.has(ins.id) ? 'Produto Intermediário' : 'Matéria Prima') : '—'
      return `<tr><td>${esc(ins?.nome || '—')}</td><td>${tipoItem}</td><td class="r">${rendPct}%</td><td class="r">${esc(brl(preco))}</td><td class="r">${esc(fmtQ(netQ, um))}</td><td class="r">${fator.toFixed(3)}</td><td class="r">${esc(fmtQ(netQ * fator, um))}</td><td class="r">${esc(brl(custoItem(it)))}</td></tr>`
    }).join('')
    const cmvTxt = cmv !== null ? cmv.toFixed(1) + '%' : '—'
    const margTxt = margemPct !== null ? margemPct.toFixed(1) + '%' : '—'
    const mkTxt = markup !== null ? markup.toFixed(2) + 'x' : '—'
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Ficha - ${esc(ficha.nome)}</title><style>
      *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact} body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#111;margin:18px} table{width:100%;border-collapse:collapse} .r{text-align:right}
      .hdr{border:1px solid #333;padding:10px 14px} .hdr .emp{font-size:14px;font-weight:bold} .hdr .sub{font-size:10px;color:#333;margin-top:2px}
      .titulo{text-align:center;font-weight:bold;font-size:13px;border:1px solid #333;border-top:0;padding:6px;letter-spacing:.05em}
      .item td,.item th{border:1px solid #999;padding:4px 6px;font-size:10.5px} .item th{background:#eef2f8;text-align:left}
      .sec{background:#14315f;color:#fff;font-weight:bold;padding:4px 8px;font-size:10.5px}
      .ing td,.ing th{border:1px solid #999;padding:3px 6px;font-size:10px} .ing th{background:#14315f;color:#fff;text-align:left} .ing tfoot td{font-weight:bold;background:#f1f5f9}
      .fin{margin-top:10px;display:flex;gap:8px;flex-wrap:wrap} .fin div{border:1px solid #ccc;border-radius:4px;padding:4px 10px;font-size:10px}
      .foot{margin-top:16px;font-size:9px;color:#777;text-align:right} @media print{body{margin:10mm}}
    </style></head><body>
      <div class="hdr"><div class="emp">${esc(nomeEmp)}</div>${emp.endereco ? `<div class="sub">${esc(emp.endereco)}</div>` : ''}${emp.cnpj ? `<div class="sub">CNPJ: ${esc(emp.cnpj)}</div>` : ''}</div>
      <div class="titulo">FICHA TÉCNICA</div>
      <table class="item"><tr><th>Código</th><th>Descrição</th><th>Grupo</th><th class="r">Rendimento</th><th class="r">Custo/un</th><th class="r">Preço</th><th class="r">CMV%</th><th>Situação</th></tr>
      <tr><td>${esc(codigo || '—')}</td><td><b>${esc(ficha.nome)}</b></td><td>${esc(ficha.categoria || '—')}</td><td class="r">${ficha.rendimento_porcoes || 1} un</td><td class="r">${esc(brl(custo))}</td><td class="r">${pv > 0 ? esc(brl(pv)) : '—'}</td><td class="r">${cmvTxt}</td><td>${esc(st.t)}</td></tr></table>
      <div class="sec">INSUMOS</div>
      <table class="ing"><thead><tr><th>Ingrediente</th><th>Tipo do item</th><th class="r">% Aprov.</th><th class="r">Preço</th><th class="r">Qtd. utilizada</th><th class="r">Fator</th><th class="r">Qtd baixa est.</th><th class="r">Custo</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" style="text-align:center;color:#888">Nenhum ingrediente</td></tr>'}</tbody>
      <tfoot><tr><td colspan="7" class="r">Custo total da receita</td><td class="r">${esc(brl(custoTot))}</td></tr></tfoot></table>
      <div class="fin"><div>Custo/un: <b>${esc(brl(custo))}</b></div><div>Preço: <b>${pv > 0 ? esc(brl(pv)) : '—'}</b></div><div>CMV%: <b>${cmvTxt}</b></div><div>Margem%: <b>${margTxt}</b></div><div>Markup: <b>${mkTxt}</b></div></div>
      ${ficha.observacoes ? `<div class="sec" style="margin-top:12px">OBSERVAÇÕES</div><div style="border:1px solid #999;border-top:0;padding:6px;font-size:10px">${esc(ficha.observacoes)}</div>` : ''}
      <div class="foot">AIKO — gerado em ${new Date().toLocaleString('pt-BR')}</div>
    </body></html>`
    const w = window.open('', '_blank', 'width=980,height=800')
    if (!w) { alert('Permita pop-ups para imprimir a ficha.'); return }
    w.document.write(html); w.document.close(); w.focus()
    setTimeout(() => w.print(), 300)
  }

  const incV = m.sit && indicadorIncerto(m.sit) && m.cmv !== null ? INCERTO_STYLE : undefined
  // processado (semi-acabado): o custo teórico é POR KG do processado (custo da receita ÷ rendimento da receita)
  const rendProcG = ficha.insumo_vinculado_id && Number(ficha.rendimento_receita_g) > 0 ? Number(ficha.rendimento_receita_g) : 0
  const finCards = (
    <div className="fin-grid">
      <div className="fin-card"><div className="l">{rendProcG ? 'Custo/kg (teórico)' : 'Custo/un (teórico)'}</div><div className="v"><CustoMarca res={m.sit} titulo={ficha.nome} />{custo > 0 ? brl(custo) : '—'}</div></div>
      <div className="fin-card"><div className="l">Preço de venda</div><div className="v">{pv > 0 ? brl(pv) : '—'}</div></div>
      <div className="fin-card"><div className="l">CMV%</div><div className="v" style={{ color: cmvColor, ...incV }}>{cmv !== null ? cmv.toFixed(1) + '%' : '—'}</div></div>
      <div className="fin-card"><div className="l">Margem (R$)</div><div className="v">{margemRs !== null ? brl(margemRs) : '—'}</div></div>
      <div className="fin-card"><div className="l">Margem%</div><div className="v" style={incV}>{margemPct !== null ? margemPct.toFixed(1) + '%' : '—'}</div></div>
      <div className="fin-card"><div className="l">Markup</div><div className="v" style={incV}>{markup !== null ? markup.toFixed(2) + 'x' : '—'}</div></div>
      <div className="fin-card salao"><div className="l">Margem Salão</div><div className="v" style={{ color: corMarg(margSalao) }}>{margSalao !== null ? margSalao.toFixed(1) + '%' : '—'}</div></div>
      <div className="fin-card deliv"><div className="l">Margem Delivery</div><div className="v" style={{ color: corMarg(margDeliv) }}>{margDeliv !== null ? margDeliv.toFixed(1) + '%' : '—'}</div></div>
    </div>
  )

  return (
    <div className="dp-overlay" onClick={onClose}>
      <div className="dp" onClick={(e) => e.stopPropagation()}>
        <div className="dp-hdr">
          <h2>{ficha.nome}</h2>
          <span className="dp-badge" style={{ background: st.bg, color: st.c }}>{st.t}</span>
          {onOperacional && <button onClick={onOperacional} title="Ficha da cozinha (sem custo)" style={{ marginLeft: 'auto', background: '#fff', color: '#c8102e', border: '1.5px solid #c8102e', borderRadius: 7, padding: '5px 11px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>🍳 Ficha operacional</button>}
          <button onClick={imprimir} title="Imprimir / Salvar em PDF" style={{ marginLeft: onOperacional ? 8 : 'auto', marginRight: 8, background: '#14315f', color: '#fff', border: 0, borderRadius: 7, padding: '6px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>🖨 Imprimir / PDF</button>
          <button className="dp-x" onClick={onClose}>✕</button>
        </div>
        <div className="dp-tabs">
          <button className={'dp-tab' + (tab === 'resumo' ? ' on' : '')} onClick={() => setTab('resumo')}>Visão geral</button>
          <button className={'dp-tab' + (tab === 'ingredientes' ? ' on' : '')} onClick={() => setTab('ingredientes')}>Ingredientes</button>
          <button className={'dp-tab' + (tab === 'financeiro' ? ' on' : '')} onClick={() => setTab('financeiro')}>Preços e custos</button>
          <button className={'dp-tab' + (tab === 'historico' ? ' on' : '')} onClick={() => setTab('historico')}>Histórico</button>
        </div>
        <div className="dp-body">
        {tab === 'resumo' && (
          <>
            <div className="dp-sec">{rendProcG ? `Ingredientes (rendimento da receita: ${rendProcG >= 1000 ? (rendProcG / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 }) + ' kg' : rendProcG.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' g'} — custo por kg = total ÷ rendimento)` : `Ingredientes (rendimento: ${ficha.rendimento_porcoes || 1} un)`}</div>
            <div style={{ overflowX: 'auto' }}>
            <table className="vg-tbl" style={{ minWidth: 820 }}>
              <thead><tr>
                <th>Ingrediente</th><th>Tipo do item</th>
                <th className="r">% Aprov.</th><th className="r">Preço (R$)</th>
                <th className="r">Qtd. utilizada</th><th className="r">Fator aplic.</th>
                <th className="r">Qtd baixa est.</th><th className="r">Custo (R$)</th>
              </tr></thead>
              <tbody>
                {itens.length === 0 ? <tr><td colSpan={8} style={{ textAlign: 'center', color: '#94a3b8', padding: 16 }}>Nenhum ingrediente</td></tr>
                  : itens.map((it, idx) => {
                    if (it.produto_id) {   // meia porção / combo: aponta pra outro produto (× multiplicador), não é insumo
                      const p = produtoById[it.produto_id]
                      const mult = Number(it.quantidade_g) || 0
                      const rotuloQtd = mult.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })   // ex.: 1,000 / 0,500
                      return (
                        <tr key={it.id || idx}>
                          <td>{p?.nome || '(produto)'}</td>
                          <td style={{ color: '#64748b', fontSize: 12.5 }}>Produto</td>
                          <td className="r">—</td>
                          <td className="r">—</td>
                          <td className="r">{rotuloQtd}</td>
                          <td className="r">—</td>
                          <td className="r" style={{ color: '#94a3b8' }}>—</td>
                          <td className="r">{brl(custoItem(it))}</td>
                        </tr>
                      )
                    }
                    const ins = insMap[it.insumo_id || '']
                    const um = ins ? (ins.unidade_medida || ins.unidade_compra || 'g') : 'g'
                    const isUnit = um === 'un' || um === 'pct' || um === 'cx'
                    const rendPct = ins ? (Number(ins.rendimento_pct) || 100) : 100
                    const fator = isUnit ? 1 : (rendPct > 0 ? 100 / rendPct : 1)   // 100 ÷ aproveitamento
                    const preco = ins ? custoBase(ins) : 0                          // preço real do insumo (R$/un)
                    const netQ = Number(it.quantidade_g) || 0
                    const tipoItem = ins ? (processadoIds.has(ins.id) ? 'Produto Intermediário' : 'Matéria Prima') : '—'
                    return (
                      <tr key={it.id || idx}>
                        <td>{ins?.nome || '—'}</td>
                        <td style={{ color: '#64748b', fontSize: 12.5 }}>{tipoItem}</td>
                        <td className="r">{rendPct}%</td>
                        <td className="r">{brl(preco)}</td>
                        <td className="r">{fmtQ(netQ, um)}</td>
                        <td className="r">{fator.toFixed(3)}</td>
                        <td className="r" style={{ color: '#94a3b8' }}>{fmtQ(netQ * fator, um)}</td>
                        <td className="r">{brl(custoItem(it))}</td>
                      </tr>
                    )
                  })}
              </tbody>
              <tfoot><tr><td colSpan={4}>TOTAL</td><td className="r">{(() => { const t = itens.reduce((s, it) => s + (it.produto_id ? 0 : Number(it.quantidade_g) || 0), 0); return t >= 1000 ? (t / 1000).toFixed(3) + ' kg' : t + ' g' })()}</td><td className="r" /><td className="r" /><td className="r">{brl(custoTot)}</td></tr></tfoot>
            </table>
            </div>
            <div className="dp-sec">Resumo financeiro</div>
            {finCards}
            {ficha.observacoes && <><div className="dp-sec">Observações</div><div style={{ fontSize: 13, color: '#64748b', lineHeight: 1.6 }}>{ficha.observacoes}</div></>}
          </>
        )}

        {tab === 'ingredientes' && (
          <table className="vg-tbl">
            <thead><tr><th>Ingrediente</th><th>Un.</th><th className="r">Qtd</th><th className="r">Custo/kg</th><th className="r">Subtotal</th></tr></thead>
            <tbody>
              {itens.length === 0 ? <tr><td colSpan={5} style={{ textAlign: 'center', color: '#94a3b8', padding: 16 }}>Nenhum ingrediente cadastrado</td></tr>
                : itens.map((it, idx) => {
                  const ins = insMap[it.insumo_id || '']
                  if (it.produto_id) {   // meia porção / combo
                    const p = produtoById[it.produto_id]
                    const mult = Number(it.quantidade_g) || 0
                    return (
                      <tr key={it.id || idx}>
                        <td>{p?.nome || '(produto)'}</td>
                        <td style={{ color: '#64748b' }}>porção</td>
                        <td className="r">{mult.toLocaleString('pt-BR')}</td>
                        <td className="r">—</td>
                        <td className="r" style={{ color: '#00b890' }}>{brl(custoItem(it))}</td>
                      </tr>
                    )
                  }
                  const um = ins ? ins.unidade_medida || ins.unidade_compra || 'g' : 'g'
                  const isUnit = um === 'un' || um === 'pct' || um === 'cx'
                  const cb = ins ? custoBase(ins) : 0
                  const ckg = ins ? (isUnit ? cb : cb / ((ins.rendimento_pct || 100) / 100)) : 0
                  return (
                    <tr key={it.id || idx}>
                      <td>{ins?.nome || '—'}</td>
                      <td style={{ color: '#64748b' }}>{um}</td>
                      <td className="r">{qtdFmt(it, ins)}</td>
                      <td className="r">{brl(ckg)}</td>
                      <td className="r" style={{ color: '#00b890' }}>{brl(custoItem(it))}</td>
                    </tr>
                  )
                })}
            </tbody>
            <tfoot><tr><td colSpan={4}>Custo total</td><td className="r">{brl(custoTot)}</td></tr></tfoot>
          </table>
        )}

        {tab === 'financeiro' && (
          <div className="fd-cols">
            <div>
              <div className="dp-sec">Custos</div>
              <div className="fin-rows">
                <div className="fin-row"><span>Custo total da receita</span><b>{brl(custoTot)}</b></div>
                <div className="fin-row"><span>Rendimento</span><b>{ficha.rendimento_porcoes || 1} un</b></div>
                <div className="fin-row"><span>Custo por unidade</span><b>{custo > 0 ? brl(custo) : '—'}</b></div>
              </div>
              <div className="dp-sec">Preços</div>
              <div className="fin-rows">
                <div className="fin-row"><span>Preço salão</span><b>{pv > 0 ? brl(pv) : '—'}</b></div>
                <div className="fin-row"><span>Preço delivery</span><b>{Number(ficha.preco_delivery) > 0 ? brl(Number(ficha.preco_delivery)) : <span style={{ color: '#94a3b8', fontWeight: 400 }}>igual ao salão</span>}</b></div>
              </div>
            </div>
            <div>
              <div className="dp-sec">Taxas aplicadas (parâmetros)</div>
              <div className="fin-rows">
                <div className="fin-row"><span>Cartão (salão)</span><b>{txCar}%</b></div>
                <div className="fin-row"><span>Delivery (iFood)</span><b>{txIfood}%</b></div>
                <div className="fin-row"><span>Imposto sobre venda</span><b>{txImp}%</b></div>
                <div className="fin-row"><span>Margem mínima alvo</span><b>{margMin}%</b></div>
              </div>
              <div className="dp-sec">Resultado (margem real)</div>
              <div className="fin-rows">
                <div className="fin-row"><span>Margem · salão (e entrega própria)</span><b style={{ color: corMarg(margSalao) }}>{margSalao !== null ? margSalao.toFixed(1) + '%' : '—'}</b></div>
                <div className="fin-row"><span>Margem · delivery (iFood)</span><b style={{ color: corMarg(margDeliv) }}>{margDeliv !== null ? margDeliv.toFixed(1) + '%' : '—'}</b></div>
              </div>
            </div>
          </div>
        )}

        {tab === 'historico' && (
          <>
            <div className="dp-sec">Dados da ficha</div>
            <div className="fin-rows" style={{ maxWidth: 520 }}>
              <div className="fin-row"><span>Criada em</span><b>{dt(ficha.created_at)}</b></div>
              <div className="fin-row"><span>Última atualização</span><b>{dth(ficha.atualizado_em)}</b></div>
              <div className="fin-row"><span>Preço salão atual</span><b>{pv > 0 ? brl(pv) : '—'}</b></div>
              <div className="fin-row"><span>Preço delivery atual</span><b>{Number(ficha.preco_delivery) > 0 ? brl(Number(ficha.preco_delivery)) : '—'}</b></div>
              <div className="fin-row"><span>Custo por unidade atual</span><b>{custo > 0 ? brl(custo) : '—'}</b></div>
            </div>
            <div className="dp-sec">Histórico de custo dos ingredientes</div>
            {hist.length === 0 ? (
              <div style={{ fontSize: 13, color: '#94a3b8', padding: '8px 0' }}>Sem eventos de custo registrados para os ingredientes desta ficha.</div>
            ) : (
              <table className="vg-tbl" style={{ maxWidth: 760 }}>
                <thead><tr><th>Data</th><th>Ingrediente</th><th className="r">Custo ant.</th><th className="r">Novo custo</th><th className="r">Impacto</th></tr></thead>
                <tbody>
                  {hist.map((h, i) => {
                    const ins = insMap[(h.insumo_id as string) || '']
                    const imp = (h.impacto_pct as number | null) ?? null
                    const ca = h.custo_medio_anterior as number | null
                    const cn = h.novo_custo_medio as number | null
                    return (
                      <tr key={i}>
                        <td style={{ color: '#64748b', fontSize: 11.5 }}>{dt(h.created_at as string)}</td>
                        <td>{ins?.nome || '—'}</td>
                        <td className="r">{ca != null ? brl(Number(ca)) : '—'}</td>
                        <td className="r">{cn != null ? brl(Number(cn)) : '—'}</td>
                        <td className="r" style={{ color: imp == null ? '#94a3b8' : imp > 0 ? '#e11d48' : '#16a34a' }}>{imp != null ? (imp > 0 ? '+' : '') + imp.toFixed(1) + '%' : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 10, lineHeight: 1.5, maxWidth: 760 }}>O histórico de custo vem das entradas de NF-e/estoque dos ingredientes. O histórico de <b>preço de venda</b> da própria ficha passa a ser registrado quando ligarmos o log de alterações.</div>
          </>
        )}
        </div>
        <div className="dp-ftr">
          {canEdit && <button className="dp-edit" onClick={onEdit}>✎ Editar ficha</button>}
          <button className="dp-close" onClick={onClose}>Fechar</button>
        </div>
      </div>
    </div>
  )
}
