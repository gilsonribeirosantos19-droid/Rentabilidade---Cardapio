import { useEffect, useMemo, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { ICO } from '../components/icon'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { SearchSelect } from '../components/SearchSelect'
import { brlCur as brl } from '../lib/format'
import { NumInput } from '../components/NumInput'
import { parseQtdBR } from '../lib/format'
import { enviarFotoFicha } from '../lib/fichaOperacional'
import { NUM_ESTRITO, lerNumEstrito } from '../lib/qtd'
import { CustoMarca } from '../components/CustoMarca'
import { juntarSituacoes, type CustoRes } from '../lib/custoSituacao'

type Ins = { id: string; nome?: string; categoria?: string; preco_compra?: number; rendimento_pct?: number; unidade_medida?: string; unidade_compra?: string }
type Prod = { id: string; nome?: string; grupo?: string; categoria?: string; preco_venda?: number | null }
type ItemRow = { insumo_id?: string; produto_id?: string; qtd: string }   // insumo OU produto (meia porção / combo)
type FichaIn = {
  id?: string; nome?: string; categoria?: string; produto_id?: string | null; insumo_vinculado_id?: string | null
  rendimento_porcoes?: number; preco_venda?: number | null; preco_delivery?: number | null; status?: string
  rendimento_receita_g?: number | null; modo_preparo?: string | null; observacoes?: string | null
  foto_url?: string | null; peso_aprox_g?: number | null
  itens_ficha?: { insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number }[]
}

const umOf = (i?: Ins) => (i ? i.unidade_medida || i.unidade_compra || 'g' : 'g')
// unidades "grandes" (entrada em kg/L, converte p/ g/ml ×1000). Aceita abreviações (l, L) e ignora caixa.
const isW = (um: string) => { const u = (um || '').trim().toLowerCase(); return u === 'kg' || u === 'litro' || u === 'l' }
const nq = (s?: string) => { const n = parseFloat(String(s ?? '').replace(',', '.')); return isNaN(n) ? 0 : n }
// exibe a quantidade com casas claras: peso/volume (kg/L) SEMPRE com 3 casas (0,200) e vírgula BR
const showQ = (s: string | undefined, weight: boolean) => nq(s).toLocaleString('pt-BR', weight ? { minimumFractionDigits: 3, maximumFractionDigits: 3 } : { maximumFractionDigits: 3 })

export function FichaModal({ ficha, titulo, produtos, insumos, insMap, custoIng, custoProduto, custoIngSit, custoProdutoSit, semiAcabadoDe, tenantId, onClose, onSaved }: {
  ficha: FichaIn | null
  titulo?: string
  produtos: Prod[]
  insumos: Ins[]
  insMap: Record<string, Ins>
  custoIng: (ins: Ins, qtdG: number) => number
  custoIngLoja?: (ins: Ins, qtdG: number, lojaId: string) => number   // E2.6b: não usado (a ficha não grava mais custo no estoque)
  // E2.6b — situação do custo (teórico/estimado/parcial/suspeita) de cada linha; opcional (sem isso, sem marcas)
  custoIngSit?: (ins: Ins, qtdG: number) => CustoRes
  custoProdutoSit?: (produtoId: string) => CustoRes
  custoProduto: (produtoId: string) => number   // custo de 1 porção do produto (p/ meia porção / combo)
  // produto é SEMI-ACABADO (ficha de processado)? → devolve o insumo vinculado e o rendimento do lote (g). Usado p/ AVISAR
  // quem pôs o semi-acabado como produto (o certo é lançar o insumo em gramas — caso Shari nos bentôs, 2026-11).
  semiAcabadoDe?: (produtoId: string) => { insumoId: string; rendG: number } | null
  lojas?: { id: string; nome?: string }[]
  tenantId: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const prodById = useMemo(() => Object.fromEntries(produtos.map((p) => [p.id, p])) as Record<string, Prod>, [produtos])
  const qc = useQueryClient()
  const [nome, setNome] = useState(ficha?.nome || '')
  const [categoria, setCategoria] = useState(ficha?.categoria || '')
  const [subj, setSubj] = useState<{ kind: 'produto' | 'insumo'; id: string } | null>(() => {
    if (ficha?.produto_id) return { kind: 'produto', id: ficha.produto_id }
    // processado: o assunto NÃO é gravado à parte. Recupera pelo NOME da ficha (o item escolhido no
    // seletor) → assim o "Produto/Insumo" ao editar bate com o nome da lista. Só cai no insumo do
    // custo (insumo_vinculado_id) se não achar nenhum insumo com esse nome (compatibilidade).
    const nm = (ficha?.nome || '').trim().toLowerCase()
    const m = nm ? insumos.find((i) => (i.nome || '').trim().toLowerCase() === nm) : undefined
    if (m) return { kind: 'insumo', id: m.id }
    if (ficha?.insumo_vinculado_id) return { kind: 'insumo', id: ficha.insumo_vinculado_id }
    return null
  })
  const [porcoes, setPorcoes] = useState(String(ficha?.rendimento_porcoes || 1))
  const [preco, setPreco] = useState(ficha?.preco_venda != null ? String(ficha.preco_venda) : '')
  const [precoDel, setPrecoDel] = useState(ficha?.preco_delivery != null ? String(ficha.preco_delivery) : '')
  const [status, setStatus] = useState(ficha?.status || 'ativa')
  const [vincId, setVincId] = useState(ficha?.insumo_vinculado_id || '')
  const [rendVal, setRendVal] = useState(ficha?.rendimento_receita_g ? String(ficha.rendimento_receita_g / 1000) : '')
  const [rendUnid, setRendUnid] = useState('kg')
  const [preparo, setPreparo] = useState(ficha?.modo_preparo || '')
  const [obs, setObs] = useState(ficha?.observacoes || '')
  const [aba, setAba] = useState<'preparo' | 'obs' | 'cozinha'>('preparo')
  // ficha operacional (cozinha): foto do prato + peso aproximado do prato pronto
  const [fotoUrl, setFotoUrl] = useState<string | null>(ficha?.foto_url || null)
  const [fotoArq, setFotoArq] = useState<File | null>(null)
  const [fotoPrev, setFotoPrev] = useState<string | null>(null)
  const [pesoTxt, setPesoTxt] = useState(ficha?.peso_aprox_g ? String(ficha.peso_aprox_g).replace('.', ',') : '')
  const fotoInput = useRef<HTMLInputElement>(null)
  const salvaId = useRef<string | undefined>(ficha?.id)
  useEffect(() => { if (!fotoArq) { setFotoPrev(null); return } const u = URL.createObjectURL(fotoArq); setFotoPrev(u); return () => URL.revokeObjectURL(u) }, [fotoArq])
  const [erro, setErro] = useState('')
  // 2ª entrega (números estritos): problema de cada número digitado (preço/rendimento) → bloqueia o Salvar
  const [probs, setProbs] = useState<Record<string, string | null>>({})
  const prob = (k: string) => (m: string | null) => setProbs((p) => ({ ...p, [k]: m }))
  const [itens, setItens] = useState<ItemRow[]>(() =>
    (ficha?.itens_ficha || []).filter((it) => it.insumo_id || it.produto_id).map((it) => {
      if (it.produto_id) return { produto_id: it.produto_id, qtd: String(Number(it.quantidade_g) || 0) }   // meia porção: qtd = multiplicador (ex.: 0,5)
      const ins = insMap[it.insumo_id!]; const um = umOf(ins); const g = Number(it.quantidade_g) || 0
      return { insumo_id: it.insumo_id!, qtd: String(isW(um) ? g / 1000 : g) }
    })
  )

  // custo de 1 linha de item (insumo em qtd, ou produto × multiplicador)
  const custoRow = (r: ItemRow) => {
    if (r.produto_id) return custoProduto(r.produto_id) * (Number(r.qtd) || 0)
    const ins = insMap[r.insumo_id || '']; if (!ins) return 0
    const qtdG = isW(umOf(ins)) ? (Number(r.qtd) || 0) * 1000 : (Number(r.qtd) || 0)
    return custoIng(ins, qtdG)
  }

  // linha de adicionar (buscar insumo OU produto + quantidade → Adicionar)
  const [addSel, setAddSel] = useState<{ kind: 'insumo' | 'produto'; id: string } | null>(null)
  const [addQtd, setAddQtd] = useState('')
  const adicionar = () => {
    if (!addSel || !(Number(addQtd) > 0)) return
    setItens((a) => [...a, addSel.kind === 'produto' ? { produto_id: addSel.id, qtd: addQtd } : { insumo_id: addSel.id, qtd: addQtd }])
    setAddSel(null); setAddQtd('')
  }
  // clicar num item da lista → devolve ele pra linha de cima (busca + quantidade) p/ editar e re-adicionar
  const editarItem = (idx: number) => {
    const it = itens[idx]; if (!it) return
    if (it.produto_id) setAddSel({ kind: 'produto', id: it.produto_id })
    else if (it.insumo_id) setAddSel({ kind: 'insumo', id: it.insumo_id })
    setAddQtd(it.qtd)
    setItens((a) => a.filter((_, i) => i !== idx))
  }

  const ehProc = subj?.kind === 'insumo'
  const precoProduto = subj?.kind === 'produto' ? (Number(prodById[subj.id]?.preco_venda) || null) : null

  const pickMap = useMemo(() => {
    const m = new Map<string, { kind: 'produto' | 'insumo'; id: string; nome: string; categoria: string }>()
    // rótulo único: se dois produtos/insumos tiverem o MESMO nome, acrescenta " (2)", " (3)"…
    // (senão o Map colapsa os homônimos e a ficha vincularia ao registro errado)
    const uniqLabel = (base: string) => { let l = base, n = 2; while (m.has(l)) l = `${base} (${n++})`; return l }
    produtos.forEach((p) => m.set(uniqLabel(p.nome || '(sem nome)'), { kind: 'produto', id: p.id, nome: p.nome || '', categoria: p.grupo || p.categoria || '' }))
    insumos.forEach((i) => m.set(uniqLabel((i.nome || '') + ' (insumo)'), { kind: 'insumo', id: i.id, nome: i.nome || '', categoria: i.categoria || '' }))
    return m
  }, [produtos, insumos])
  const pickLabel = useMemo(() => {
    if (!subj) return ''
    for (const [label, v] of pickMap) if (v.kind === subj.kind && v.id === subj.id) return label
    return ficha?.nome || ''
  }, [subj, pickMap, ficha])
  const insByName = useMemo(() => { const m = new Map<string, string>(); insumos.forEach((i) => m.set(i.nome || '', i.id)); return m }, [insumos])
  const insNames = useMemo(() => insumos.map((i) => i.nome || ''), [insumos])
  const vincName = vincId ? insMap[vincId]?.nome || '' : ''

  // busca da linha de adicionar: insumos (nome puro) + produtos (com sufixo " — produto")
  const addPickMap = useMemo(() => {
    const m = new Map<string, { kind: 'insumo' | 'produto'; id: string }>()
    const uniq = (b: string) => { let l = b, n = 2; while (m.has(l)) l = `${b} (${n++})`; return l }
    insumos.forEach((i) => m.set(uniq(i.nome || '(sem nome)'), { kind: 'insumo', id: i.id }))
    produtos.forEach((p) => m.set(uniq((p.nome || '(sem nome)') + ' — produto'), { kind: 'produto', id: p.id }))
    return m
  }, [insumos, produtos])
  const addLabel = useMemo(() => {
    if (!addSel) return ''
    for (const [label, v] of addPickMap) if (v.kind === addSel.kind && v.id === addSel.id) return label
    return ''
  }, [addSel, addPickMap])

  const onPick = (label: string) => {
    const v = pickMap.get(label)
    if (!v) { setSubj(null); setNome(''); return }
    setSubj({ kind: v.kind, id: v.id }); setNome(v.nome); setCategoria(v.categoria)
  }

  const total = itens.reduce((a, r) => a + custoRow(r), 0)
  // E2.6b — situação somada de todas as linhas (as condições coexistem; nenhuma esconde a outra)
  const sitRow = (r: ItemRow): CustoRes | null => {
    if (r.produto_id) return custoProdutoSit ? custoProdutoSit(r.produto_id) : null
    const ins = insMap[r.insumo_id || '']; if (!ins || !custoIngSit) return null
    return custoIngSit(ins, isW(umOf(ins)) ? (Number(r.qtd) || 0) * 1000 : (Number(r.qtd) || 0))
  }
  const sitTotal = (custoIngSit || custoProdutoSit) ? juntarSituacoes(itens.map(sitRow), total) : null
  const por = Number(porcoes) > 0 ? Number(porcoes) : 1
  const rendReceitaG = vincId && rendVal ? (rendUnid === 'kg' || rendUnid === 'L' ? Number(rendVal) * 1000 : Number(rendVal)) : null
  const custoUnit = vincId && rendReceitaG ? total / (rendReceitaG / 1000) : total / por

  // Sugestão de rendimento "SEM COCÇÃO" = peso do que ENTRA (ingrediente principal / soma dos ingredientes).
  // Evita embutir perda de cocção sem querer: o rendimento nasce igual ao peso de entrada (fator = só o aproveitamento).
  const pesoEntrada = useMemo(() => {
    let total = 0, maiorKg = 0, maiorNome = ''
    for (const r of itens) {
      if (!r.insumo_id) continue                                   // ignora produto / meia porção
      const ins = insMap[r.insumo_id]; if (!ins || !isW(umOf(ins))) continue   // só peso/volume (kg/L)
      const kg = Number(r.qtd) || 0                                // qtd já está em kg/L (ver montagem de itens)
      total += kg
      if (kg > maiorKg) { maiorKg = kg; maiorNome = ins.nome || '' }
    }
    return { total, maiorKg, maiorNome }
  }, [itens, insMap])
  const fmtNum = (n: number) => String(Math.round(n * 1000) / 1000)

  const save = useMutation({
    mutationFn: async () => {
      if (!nome.trim()) throw new Error('Selecione o produto ou insumo da ficha.')
      const ruim = (ehProc ? [] : [probs.preco, probs.precoDel]).concat(vincId ? [probs.rend] : []).find(Boolean)
      if (ruim) throw new Error(ruim)
      const pesoProb = lerNumEstrito(pesoTxt, 'Peso aproximado', 'g').problema
      if (NUM_ESTRITO && pesoProb) throw new Error(pesoProb)
      const payload = {
        nome: nome.trim(), categoria: categoria || null, rendimento_porcoes: por,
        preco_venda: ehProc ? null : preco === '' ? null : Number(preco),
        preco_delivery: ehProc ? null : precoDel === '' ? null : Number(precoDel),
        status, produto_id: ehProc ? null : subj?.id || null,
        insumo_vinculado_id: vincId || null, rendimento_receita_g: rendReceitaG,
        modo_preparo: preparo.trim() || null, observacoes: obs.trim() || null,
      }
      let fid = salvaId.current   // se um 2º passo falhar (ex.: foto), o novo "Salvar" atualiza a mesma ficha em vez de criar outra
      if (fid) {
        const r1 = await supabase.from('fichas_tecnicas').update({ ...payload, atualizado_em: new Date().toISOString() }).eq('id', fid)
        if (r1.error) throw r1.error
      } else {
        const r2 = await supabase.from('fichas_tecnicas').insert({ ...payload, tenant_id: tenantId }).select('id').single()
        if (r2.error) throw r2.error
        fid = (r2.data as { id: string }).id
        salvaId.current = fid
      }
      const rows = itens.filter((r) => (r.insumo_id || r.produto_id) && Number(r.qtd) > 0).map((r, i) => {
        if (r.produto_id) return { insumo_id: null as string | null, produto_id: r.produto_id as string | null, quantidade_g: Number(r.qtd), ordem: i }   // meia porção: guarda o multiplicador
        const ins = insMap[r.insumo_id!]; const qtdG = isW(umOf(ins)) ? Number(r.qtd) * 1000 : Number(r.qtd)
        return { insumo_id: r.insumo_id! as string | null, produto_id: null as string | null, quantidade_g: qtdG, ordem: i }
      })
      // troca os ingredientes de forma ATÔMICA (delete + insert numa transação no banco):
      // se falhar, a ficha NÃO fica sem ingredientes (antes o delete/insert era separado)
      const r3 = await supabase.rpc('replace_itens_ficha', { p_ficha_id: fid, p_itens: rows })
      if (r3.error) throw r3.error
      // E2.6b (13/12/2026): salvar a ficha NÃO grava mais o custo do processado no estoque
      // (saldo_estoque.custo_medio) nem no cadastro (insumos.preco_compra). O custo da receita é o
      // CUSTO TEÓRICO, recalculado pelo banco a partir da ficha (E2.6a). O custo oficial do estoque só muda
      // por movimentação real ou regularização autorizada pelo motor (corrigir pela origem).
      // ficha operacional: foto + peso (colunas novas). Vai separado: se o SQL ainda não rodou, a ficha salva normal.
      const pesoG = pesoTxt.trim() ? parseQtdBR(pesoTxt) : null
      const mudouOp = !!fotoArq || fotoUrl !== (ficha?.foto_url || null) || (pesoG ?? null) !== (ficha?.peso_aprox_g ?? null)
      if (fid && mudouOp) {
        let url = fotoUrl
        try { if (fotoArq && tenantId) url = await enviarFotoFicha(tenantId, fid, fotoArq) } catch (e) { qc.invalidateQueries({ queryKey: ['fichas'] }); throw new Error('A ficha foi salva, mas a foto não: ' + (e as Error).message) }
        const r4 = await supabase.from('fichas_tecnicas').update({ foto_url: url, peso_aprox_g: pesoG }).eq('id', fid)
        if (r4.error) { qc.invalidateQueries({ queryKey: ['fichas'] }); throw new Error(/column|schema cache/i.test(r4.error.message) ? 'A ficha foi salva. Para guardar a foto e o peso, rode antes o SQL ficha_operacional.sql.' : 'A ficha foi salva, mas a foto/peso não: ' + r4.error.message) }
      }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['fichas'] }); qc.invalidateQueries({ queryKey: ['insumos'] }); qc.invalidateQueries({ queryKey: ['saldos'] }); onSaved() },
    onError: (e: Error) => setErro(e.message),
  })

  return (
    <div className="overlay" onClick={onClose}>
      <div className="vm" style={{ width: 'min(1080px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="vm-head">
          <h2>{titulo || (ficha?.id ? 'Editar Ficha Técnica' : 'Nova Ficha Técnica')}</h2>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <button className="fm-cancel" onClick={onClose}>Cancelar</button>
            <button className="fm-save" disabled={save.isPending} onClick={() => { setErro(''); save.mutate() }}>{save.isPending ? 'Salvando…' : 'Salvar'}</button>
          </div>
        </div>
        <div className="vm-body">
          {erro && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13, padding: '10px 12px', borderRadius: 9, marginBottom: 14 }}>{erro}</div>}

          <div className="fm-row">
            <div className="fm-g"><label className="fm-l">Produto / Insumo *</label><SearchSelect value={pickLabel} onChange={onPick} options={[...pickMap.keys()]} placeholder="Selecione produto ou insumo..." /></div>
            <div className="fm-g"><label className="fm-l">Grupo</label><input className="fm-i ro" value={categoria} readOnly placeholder="Vem do produto/insumo" /></div>
          </div>
          <div className="fm-row">
            <div className="fm-g"><label className="fm-l">Rendimento (porções) *</label><input className="fm-i" type="number" min="1" value={porcoes} onChange={(e) => setPorcoes(e.target.value)} /></div>
            <div className="fm-g"><label className="fm-l">Preço de venda — salão (R$)</label><NumInput className="fm-i" step="0.01" estrito={NUM_ESTRITO} rotulo="Preço de venda (salão)" onProblema={prob('preco')} value={preco} disabled={ehProc} onChange={(e) => setPreco(e.target.value)} placeholder={precoProduto ? `Vem do produto: ${brl(precoProduto)}` : 'Ex: 49,90'} />{!preco && precoProduto ? <small className="fm-hint">Vazio = usa o preço do produto ({brl(precoProduto)}). Preencha só p/ um preço diferente.</small> : null}</div>
          </div>
          <div className="fm-row">
            <div className="fm-g"><label className="fm-l">Preço de delivery (R$)</label><NumInput className="fm-i" step="0.01" estrito={NUM_ESTRITO} rotulo="Preço de delivery" onProblema={prob('precoDel')} value={precoDel} disabled={ehProc} onChange={(e) => setPrecoDel(e.target.value)} placeholder="Ex: 59,90 (maior, p/ cobrir o iFood)" /><small className="fm-hint">Deixe vazio se for igual ao salão</small></div>
            <div className="fm-g"><label className="fm-l">Status</label><select className="fm-i" value={status} onChange={(e) => setStatus(e.target.value)}><option value="ativa">Ativa</option><option value="rascunho">Rascunho</option><option value="arquivada">Arquivada</option></select></div>
          </div>

          <div className="fm-divider" />
          <div className="fm-sec-label">Vincular a insumo existente</div>
          <div className="fm-row">
            <div className="fm-g"><label className="fm-l">Insumo que receberá o custo</label><SearchSelect value={vincName} options={insNames} placeholder="— Não vincular —" onChange={(nm) => setVincId(insByName.get(nm) || '')} /></div>
            <div className="fm-g"><label className="fm-l">Rendimento da receita *</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <NumInput className="fm-i" step="any" estrito={NUM_ESTRITO} rotulo="Rendimento da receita" unidade={rendUnid} onProblema={prob('rend')} wrapStyle={{ flex: 1 }} value={rendVal} disabled={!vincId} onChange={(e) => setRendVal(e.target.value)} placeholder="Ex: 800" style={{ flex: 1 }} />
                <select className="fm-i" value={rendUnid} disabled={!vincId} onChange={(e) => setRendUnid(e.target.value)} style={{ width: 80 }}><option value="kg">kg</option><option value="g">g</option><option value="L">litro</option><option value="ml">ml</option></select>
              </div>
              {vincId && pesoEntrada.maiorKg > 0 && (
                <div style={{ marginTop: 6, fontSize: 12, color: '#64748b', lineHeight: 1.5 }}>
                  Sem cocção? Rendimento = peso do que entra:{' '}
                  <button type="button" onClick={() => { setRendVal(fmtNum(pesoEntrada.maiorKg)); setRendUnid('kg') }} style={{ background: 'none', border: 'none', padding: 0, color: '#00b890', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>
                    principal ({pesoEntrada.maiorNome}: {showQ(fmtNum(pesoEntrada.maiorKg), true)} kg)
                  </button>
                  {pesoEntrada.total > pesoEntrada.maiorKg + 1e-9 && (
                    <>{' · '}
                      <button type="button" onClick={() => { setRendVal(fmtNum(pesoEntrada.total)); setRendUnid('kg') }} style={{ background: 'none', border: 'none', padding: 0, color: '#00b890', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>
                        soma dos ingredientes ({showQ(fmtNum(pesoEntrada.total), true)} kg)
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <h3 style={{ fontSize: 15, fontWeight: 700, marginTop: 18, marginBottom: 12 }}>Ingredientes</h3>
          <div className="ing-add">
            <div className="ing-add-s"><SearchSelect value={addLabel} options={[...addPickMap.keys()]} placeholder="Buscar insumo ou produto (p/ meia porção)" onChange={(lb) => setAddSel(addPickMap.get(lb) || null)} /></div>
            <div className="ing-add-f"><label>UM</label><div className="ing-um">{addSel ? (addSel.kind === 'produto' ? 'porção' : umOf(insMap[addSel.id])) : '—'}</div></div>
            <div className="ing-add-f"><label>Quantidade</label><NumInput className="ing-qtd" step="any" estrito={NUM_ESTRITO} eco={false} rotulo="Quantidade do ingrediente" value={addQtd} onChange={(e) => setAddQtd(e.target.value)} placeholder={addSel?.kind === 'produto' ? 'Ex.: 0,5' : 'Ex.: 0,100'} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar() } }} /></div>
            <button className="ing-add-btn" onClick={adicionar} disabled={!addSel || !(Number(addQtd) > 0)}>Adicionar</button>
          </div>
          <div className="ing-tbl">
            <div className="ing-thead"><div>Item</div><div>UM</div><div className="r">Quantidade</div><div className="r">% Aprov.</div><div className="r">Custo Unitário</div><div className="r">Custo Total</div><div className="c">Ações</div></div>
            {itens.length === 0 ? <div className="ing2-empty">Nenhum item — busque acima e clique em "Adicionar".</div>
              : <>
                {itens.map((r, idx) => {
                  if (r.produto_id) {   // meia porção / combo: aponta pra um produto (× multiplicador)
                    const p = prodById[r.produto_id]
                    const ct = custoRow(r)
                    const cu = custoProduto(r.produto_id)
                    // semi-acabado lançado como produto → aviso + botão que troca pelo insumo vinculado (qtd do produto = kg)
                    const semi = semiAcabadoDe?.(r.produto_id) || null
                    const insSemi = semi ? insMap[semi.insumoId] : undefined
                    const umSemi = insSemi ? umOf(insSemi).trim().toLowerCase() : ''
                    const qtdTroca = !insSemi ? null : isW(umSemi) ? (Number(r.qtd) || 0) : umSemi === 'g' || umSemi === 'ml' ? (Number(r.qtd) || 0) * 1000 : null
                    const trocar = () => { if (!semi || qtdTroca == null) return; setItens((a) => a.map((x, i) => (i === idx ? { insumo_id: semi.insumoId, qtd: String(+qtdTroca.toFixed(6)) } : x))) }
                    return (
                      <div key={idx}>
                        <div className="ing-trow">
                          <div className="ins" title="Clique para editar" style={{ cursor: 'pointer' }} onClick={() => editarItem(idx)}>{p?.nome || '(produto)'}</div>
                          <div className="um">{semi ? 'kg' : 'porção'}</div>
                          <div className="r">{showQ(r.qtd, false)}</div>
                          <div className="r muted">—</div>
                          <div className="r mono">{brl(cu)}</div>
                          <div className="r bold mono"><CustoMarca res={custoProdutoSit?.(r.produto_id)} titulo={p?.nome} />{brl(ct)}</div>
                          <div className="c"><button className="ing2-del" title="Remover" onClick={() => setItens((a) => a.filter((_, i) => i !== idx))}><Trash2 {...ICO} /></button></div>
                        </div>
                        {semi && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '2px 16px 8px', padding: '7px 10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, fontSize: 12, color: '#92400e' }}>
                            <span>⚠ <b>{p?.nome || 'Este produto'}</b> é um <b>semi-acabado</b> (receita que rende {(semi.rendG / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} kg). O jeito certo é lançar o <b>insumo {insSemi?.nome ? `"${insSemi.nome}"` : 'vinculado'}</b> em {insSemi && isW(umSemi) ? 'kg' : 'gramas'}.</span>
                            {qtdTroca != null && <button type="button" className="btn-ghost" style={{ height: 26, padding: '0 10px', fontSize: 12 }} onClick={trocar}>Trocar pelo insumo ({qtdTroca.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} {isW(umSemi) ? umSemi : umSemi})</button>}
                          </div>
                        )}
                      </div>
                    )
                  }
                  const ins = insMap[r.insumo_id || '']; const um = umOf(ins)
                  const qtdG = isW(um) ? (Number(r.qtd) || 0) * 1000 : (Number(r.qtd) || 0)
                  const ct = ins ? custoIng(ins, qtdG) : 0
                  const cu = ins ? custoIng(ins, isW(um) ? 1000 : 1) : 0
                  return (
                    <div className="ing-trow" key={idx}>
                      <div className="ins" title="Clique para editar" style={{ cursor: 'pointer' }} onClick={() => editarItem(idx)}>{ins?.nome || '—'}</div>
                      <div className="um">{ins ? um : '—'}</div>
                      <div className="r">{showQ(r.qtd, isW(um))}</div>
                      <div className="r muted">{ins ? (ins.rendimento_pct || 100) + '%' : '—'}</div>
                      <div className="r mono">{ins ? brl(cu) : '—'}</div>
                      <div className="r bold mono">{ins && <CustoMarca res={custoIngSit?.(ins, qtdG)} titulo={ins.nome} />}{ins ? brl(ct) : '—'}</div>
                      <div className="c"><button className="ing2-del" title="Remover" onClick={() => setItens((a) => a.filter((_, i) => i !== idx))}><Trash2 {...ICO} /></button></div>
                    </div>
                  )
                })}
                <div className="ing-count">{itens.length} {itens.length === 1 ? 'item' : 'itens'}</div>
              </>}
          </div>

          <div style={{ display: 'flex', gap: 12, marginTop: 14, marginBottom: 16 }}>
            <div style={{ flex: 1, background: '#f8fafc', border: '1px solid #eef1f5', borderRadius: 10, padding: '9px 14px' }}>
              <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em' }}>Custo {vincId ? 'por unidade (kg/L)' : 'unitário da receita'}</div>
              <div style={{ fontSize: 19, fontWeight: 400, fontFamily: 'var(--font-num)', marginTop: 2, color: '#1e293b' }}><CustoMarca res={sitTotal} titulo="Situação do custo da receita" />{brl(custoUnit)}</div>
              <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 2 }}>Custo teórico — não altera o custo do estoque</div>
            </div>
            <div style={{ flex: 1, background: '#eef4ff', border: '1px solid #dbe6ff', borderRadius: 10, padding: '9px 14px' }}>
              <div style={{ fontSize: 10.5, color: '#3b5bdb', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em' }}>Custo total da receita</div>
              <div style={{ fontSize: 19, fontWeight: 400, fontFamily: 'var(--font-num)', marginTop: 2, color: '#1e293b' }}>{brl(total)}</div>
            </div>
          </div>

          <div className="fm-tabs">
            <button className={'fm-tab' + (aba === 'preparo' ? ' on' : '')} onClick={() => setAba('preparo')}>Modo de Preparo</button>
            <button className={'fm-tab' + (aba === 'obs' ? ' on' : '')} onClick={() => setAba('obs')}>Observações</button>
            <button className={'fm-tab' + (aba === 'cozinha' ? ' on' : '')} onClick={() => setAba('cozinha')}>Foto e peso (cozinha)</button>
          </div>
          {aba === 'cozinha' ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 220px) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
              <div>
                <div onClick={() => fotoInput.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fotoInput.current?.click() } }}
                  style={{ aspectRatio: '4 / 3', borderRadius: 10, border: (fotoPrev || fotoUrl) ? '1px solid #cbd5e1' : '2px dashed #cbd5e1', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', cursor: 'pointer', color: '#64748b', fontSize: 12.5, textAlign: 'center' }}>
                  {(fotoPrev || fotoUrl) ? <img src={fotoPrev || fotoUrl || ''} alt="Foto do prato" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <span>📷<br />Clique para escolher a foto do prato</span>}
                </div>
                <input ref={fotoInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) setFotoArq(f); e.target.value = '' }} />
                {(fotoPrev || fotoUrl) && <button type="button" onClick={() => { setFotoArq(null); setFotoUrl(null) }} style={{ marginTop: 6, background: 'none', border: 'none', color: '#e11d48', cursor: 'pointer', fontSize: 12.5, padding: 0 }}>Remover foto</button>}
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: '#475569' }}>Peso aproximado do prato pronto (g)
                  <input className="fm-ta" style={{ minHeight: 0, height: 38, marginTop: 4, maxWidth: 180 }} inputMode="decimal" placeholder="ex.: 380" value={pesoTxt} onChange={(e) => setPesoTxt(e.target.value)} />
                </label>
                <p style={{ fontSize: 12, color: '#64748b', margin: 0, lineHeight: 1.45 }}>Saem na <b>ficha operacional</b> da cozinha (botão “Ficha operacional” na lista). A foto é reduzida automaticamente antes de enviar. Itens como óleo, gás e embalagem podem ser escondidos dessa ficha no cadastro do insumo.</p>
              </div>
            </div>
          ) : (
          <div className="fm-ta-wrap">
            {aba === 'preparo'
              ? <textarea className="fm-ta" maxLength={2000} value={preparo} onChange={(e) => setPreparo(e.target.value)} placeholder="Descreva o processo de preparo..." />
              : <textarea className="fm-ta" maxLength={2000} value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observações..." />}
            <span className="fm-ta-count">{(aba === 'preparo' ? preparo : obs).length} / 2000</span>
          </div>
          )}
        </div>
      </div>
    </div>
  )
}
