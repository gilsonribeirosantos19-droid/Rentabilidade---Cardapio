import { useEffect, useMemo, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { calcFator } from '../lib/embalagem'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useLoja } from '../lib/loja'
import { SearchSelect } from '../components/SearchSelect'
import { DetailModal } from '../components/DetailModal'
import { brlDash as brl } from '../lib/format'
import { fmtDH, fmtDataMov, isoD, diaLocal } from '../lib/date'
import './estoque.css'
import { NumInput } from '../components/NumInput'
import { useValidacaoEstoque, traduzirErroValidacao } from '../lib/validacaoEstoque'
import { useConferenciaEstoque } from '../components/ConferenciaEstoque'
import { fmtQtdUn, QTD_ESTRITA } from '../lib/qtd'
import Paginacao from '../components/Paginacao'
import { interpretarEntrada, proximoPasso, justOk, type R1cResultado, type R1cPar } from '../lib/r1c'
import { R1cAviso, R1cPares, R1cJustificativa, R1cPendencias } from '../components/R1c'
import { PeriodoSelect } from '../components/PeriodoSelect'
import { useCorrecoesTransf } from '../lib/correcaoTransf'

type Insumo = { id: string; nome: string; categoria?: string; unidade_medida?: string; unidade_compra?: string }
type Entrada = { id: string; insumo_id: string; loja_id?: string | null; quantidade?: number; quantidade_fornecedor?: number; fator_conversao?: number; unidade_compra?: string; custo_unitario?: number; custo_total?: number; tipo?: string; fornecedor_id?: string | null; fornecedor_nome?: string | null; lote?: string | null; validade?: string | null; observacao?: string | null; criado_em?: string }
type Saida = { insumo_id: string; loja_id?: string | null }
type Saldo = { insumo_id: string; loja_id?: string | null; quantidade?: number; custo_medio?: number }
type Forn = { id: string; nome: string }
// R1c: decisão sobre suspeita de duplicidade (quem tem a permissão) ou esclarecimento (vai para conferência)
type R1cExtra = { decisao?: { tipo: 'outra_compra'; justificativa: string; referencias: string[] }; esclarecimento?: string }
// resultado do salvar: situação + (na suspeita) os lançamentos parecidos e se o usuário pode decidir
export type SalvarRes = { res: R1cResultado; pares: R1cPar[]; podeDecidir: boolean }
type EntForm = { insumo_id: string; fornecedor_id: string; data: string; qtd: string; unidade: string; fator: string; custo: string; lote: string; validade: string; obs: string }

const qtd = (v?: number | null) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const brl0 = (v?: number | null) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtDate = (d?: string | null) => d ? new Date(d + 'T12:00:00').toLocaleDateString('pt-BR') : '—'
const hojeStr = () => new Date().toISOString().split('T')[0]
const uniq = (a: (string | null | undefined)[]) => [...new Set(a.filter(Boolean) as string[])].sort()
// dropdowns com busca da toolbar (rótulo ↔ valor)
const PER_OPTS = ['Período', 'Mês Atual', 'Mês Anterior']
const PER_LBL: Record<string, string> = { periodo: 'Período', mes_atual: 'Mês Atual', mes_anterior: 'Mês Anterior' }
const PER_VAL: Record<string, string> = { 'Período': 'periodo', 'Mês Atual': 'mes_atual', 'Mês Anterior': 'mes_anterior' }
const TIPO_OPTS = ['Manual', 'NF-e', 'Ajuste']
const TIPO_LBL: Record<string, string> = { manual: 'Manual', nfe: 'NF-e', ajuste: 'Ajuste' }
const TIPO_VAL: Record<string, string> = { 'Manual': 'manual', 'NF-e': 'nfe', 'Ajuste': 'ajuste' }

export function Entradas() {
  const { tenantId, usuario } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('estoque/entradas')   // Somente Leitura = não registra/exclui entrada
  const { lojaId } = useLoja()
  const qc = useQueryClient()
  const now = new Date()
  const [busca, setBusca] = useState('')
  const [fCat, setFCat] = useState(''); const [fTipo, setFTipo] = useState(''); const [fForn, setFForn] = useState('')
  const [de, setDe] = useState(isoD(new Date(now.getFullYear(), now.getMonth(), 1)))
  const [ate, setAte] = useState(isoD(now))
  const [periodoSel, setPeriodoSel] = useState('Mês Atual')
  const [pag, setPag] = useState(1); const [porPag, setPorPag] = useState(20)
  const [modal, setModal] = useState(false)
  const [dup, setDup] = useState<EntForm | null>(null)
  const [detalhe, setDetalhe] = useState<Entrada | null>(null)
  // exclusão EXCEPCIONAL (entrada que já teve saída depois): só quem tem a permissão especial na loja
  const [exc, setExc] = useState<{ e: Entrada; motivo: string } | null>(null)
  const { toast, setToast, showToast } = useToastTipo(2800)
  // Validação emergencial (Fase 1): ligada por tenant. Na entrada = número estrito + conferência do que será gravado.
  const { cfg: valid, pronto: validPronto } = useValidacaoEstoque(tenantId, lojaId)
  const conf = useConferenciaEstoque(usuario?.id)

  const { data: insumos = [] } = useQuery({ queryKey: ['ent-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,categoria,unidade_medida,unidade_compra').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: saldos = [] } = useQuery({ queryKey: ['ent-saldos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('*').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: entradas = [], isLoading } = useQuery({ queryKey: ['ent-entradas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Entrada>((f, t) => supabase.from('entradas_estoque_vivas').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false }).order('id').range(f, t)) })
  const { data: saidas = [] } = useQuery({ queryKey: ['ent-saidas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saida>((f, t) => supabase.from('saidas_estoque_vivas').select('insumo_id,loja_id').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: fornecedores = [] } = useQuery({ queryKey: ['ent-forns', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('fornecedores').select('id,nome').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Forn[] } })
  // Parâmetro Estoque › "Obrigar lote": se 'sim', exige lote na entrada manual
  const { data: params = [] } = useQuery({ queryKey: ['ent-params', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('chave,valor').eq('tenant_id', tenantId).eq('modulo', 'estoque'); return (data ?? []) as { chave: string; valor: string }[] } })
  const obrigarLote = useMemo(() => params.find((p) => p.chave === 'obrigar_lote')?.valor === 'sim', [params])
  // permissão especial "excluir entrada com dependências" NESTA loja (configurada em Configurações › Usuários).
  // Sem a permissão (ou se o banco ainda não tiver a rotina) a tela fica exatamente como antes.
  const { data: podeExcecao = false } = useQuery({
    queryKey: ['ent-perm-exc', tenantId, lojaId, usuario?.id], enabled: !!tenantId && !!lojaId,
    queryFn: async () => { const { data, error } = await supabase.rpc('tem_permissao_especial', { p_permissao: 'excluir_entrada_com_dependencias', p_loja: lojaId }); return !error && !!data },
  })

  // E2.8: entrada por transferência com custo corrigido em cadeia — a linha vigente é o lançamento novo da retificação
  const { porEntradaNova: corrPorEntrada } = useCorrecoesTransf(tenantId)
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const getSaldo = (insId: string): Saldo => saldos.find((s) => s.insumo_id === insId && (!lojaId || s.loja_id === lojaId)) || { insumo_id: insId, quantidade: 0, custo_medio: 0 }
  const entradasL = useMemo(() => lojaId ? entradas.filter((e) => (e.loja_id || null) === lojaId) : entradas, [entradas, lojaId])
  const cats = useMemo(() => uniq(insumos.map((i) => i.categoria)), [insumos])
  const fornNomes = useMemo(() => uniq(entradasL.map((e) => e.fornecedor_nome)), [entradasL])

  const filtrada = useMemo(() => {
    const b = busca.toLowerCase().trim()
    let rows = entradasL
    if (fCat) rows = rows.filter((e) => (insMap[e.insumo_id]?.categoria || '') === fCat)
    if (b) rows = rows.filter((e) => (insMap[e.insumo_id]?.nome || '').toLowerCase().includes(b))
    if (fTipo) rows = rows.filter((e) => e.tipo === fTipo || (fTipo === 'nfe' && e.tipo === 'nfe_importada'))
    if (fForn) rows = rows.filter((e) => e.fornecedor_nome === fForn)
    if (de) rows = rows.filter((e) => diaLocal(e.criado_em) >= de)
    if (ate) rows = rows.filter((e) => diaLocal(e.criado_em) <= ate)
    return [...rows].sort((a, b2) => (b2.criado_em || '').localeCompare(a.criado_em || ''))
  }, [entradasL, busca, fCat, fTipo, fForn, de, ate, insMap])

  const total = filtrada.length
  const totalPags = Math.max(1, Math.ceil(total / porPag))
  const pagAtual = Math.min(pag, totalPags)
  const start = (pagAtual - 1) * porPag
  const page = filtrada.slice(start, start + porPag)

  const saveMut = useMutation({
    mutationFn: async ({ f, extra }: { f: EntForm; extra?: R1cExtra }): Promise<SalvarRes> => {
      if (!lojaId) throw new Error('Selecione uma loja específica no topo (não "Todas as lojas") para registrar a entrada.')
      if (!f.insumo_id) throw new Error('Selecione um insumo.')
      const qtd_ = parseFloat(f.qtd) || 0, fator = parseFloat(f.fator) || 1, custo = parseFloat(f.custo) || 0
      if (qtd_ <= 0) throw new Error('Informe a quantidade.')
      if (custo <= 0) throw new Error('Informe o custo unitário.')
      if (obrigarLote && !f.lote.trim()) throw new Error('Informe o lote — obrigatório nos Parâmetros (Configurações › Parâmetros › Estoque).')
      const qtdEst = +(qtd_ * fator).toFixed(4)
      const custoUnit = +(custo / fator).toFixed(6)
      if (!validPronto) throw new Error('Carregando configurações… tente de novo em instantes.')
      if (valid.ativo && !extra) {   // reenvio com decisão: os dados já foram conferidos na 1ª tentativa
        const ins = insMap[f.insumo_id]; const unB = (ins?.unidade_medida || 'un').toLowerCase()
        const ok = await conf.pedir([{ chave: f.insumo_id, nome: ins?.nome || 'Insumo', unidade: unB, quantidade: qtdEst,
          detalhe: `${fmtQtdUn(qtd_)} embalagem(ns) × ${fmtQtdUn(fator)} ${unB} · ${brl(custoUnit)}/${unB} · total ${brl(custo * qtd_)}` }])
        if (!ok) throw new Error('__cancel__')
      }
      const fornNome = f.fornecedor_id ? (fornecedores.find((x) => x.id === f.fornecedor_id)?.nome || null) : null
      const dataStr = f.data || hojeStr()
      // ATÔMICO (M2/M3): entrada + saldo (custo médio ponderado) numa transação com trava de linha
      // no banco (RPC registrar_entrada_estoque). Acaba o lost-update de quantidade/custo entre
      // entradas concorrentes. Histórico e preço-do-vínculo continuam best-effort dentro da função.
      // R1c: a resposta diz se GRAVOU, RECUSOU (nada gravado) ou RETEVE (não entra até alguém decidir).
      // 'chave' nova por tentativa: reenvio da mesma tentativa nunca grava duas vezes.
      const pEnt = {
        tenant_id: tenantId, insumo_id: f.insumo_id, loja_id: lojaId,
        fornecedor_id: f.fornecedor_id || null, fornecedor_nome: fornNome,
        quantidade: qtdEst, quantidade_fornecedor: qtd_, unidade_compra: f.unidade.trim() || null,
        fator_conversao: fator, custo_unitario: custoUnit, lote: f.lote.trim() || null,
        validade: f.validade || null, tipo: 'manual', observacao: f.obs.trim() || null,
        responsavel: usuario?.nome || null, criado_em: dataStr + 'T12:00:00.000Z', origem: 'manual',
      }
      const { data, error: e1 } = await supabase.rpc('registrar_entrada_estoque', { p_entrada: {
        ...pEnt, chave: crypto.randomUUID(),
        ...(extra?.decisao ? { r1c_decisao: extra.decisao } : {}),
        ...(extra?.esclarecimento ? { r1c_esclarecimento: extra.esclarecimento } : {}),
      } })
      if (e1) throw e1
      const res = interpretarEntrada(data)
      let pares: R1cPar[] = [], podeDecidir = false
      if (res.status === 'recusada' && res.codigo === 'R1C_SUSPEITA') {
        // só leitura: quais lançamentos parecidos o banco encontrou e se este usuário pode decidir nesta loja
        const { data: c } = await supabase.rpc('r1c_conferir_entradas', { p: { itens: [pEnt] } })
        const c0 = Array.isArray(c) ? c[0] : null
        pares = (c0?.pares || []) as R1cPar[]; podeDecidir = !!c0?.pode_decidir
      }
      return { res, pares, podeDecidir }
    },
    onSuccess: ({ res }) => {
      if (res.status === 'recusada') return                  // a janela continua aberta, com os dados digitados e o motivo
      qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|said|entrad|insumo-forn|r1c-pend/i.test(k) } }); setModal(false); setDup(null)
      showToast(res.status === 'retida' ? 'Entrada RETIDA para conferência — não entrou no estoque. Acompanhe em "Conferências pendentes".' : 'Entrada registrada!', 'ok')
    },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast(traduzirErroValidacao(e.message), 'err') },
  })

  const temSaida = (e: Entrada) => { const loja = e.loja_id || lojaId; return saidas.some((s) => s.insumo_id === e.insumo_id && (s.loja_id || lojaId) === loja) }
  const delMut = useMutation({
    mutationFn: async ({ e, motivo }: { e: Entrada; motivo?: string }) => {
      const loja = e.loja_id || lojaId
      if (!loja) throw new Error('Loja não definida.')
      if (temSaida(e) && !motivo) throw new Error('Não é possível excluir: esse insumo já teve movimentação de saída nesta loja.')
      // exclusão comum: confirmação simples (igual antes). Exceção: a janela da justificativa já é a confirmação.
      if (!motivo && !confirm(`Excluir esta entrada de ${insMap[e.insumo_id]?.nome || 'insumo'} (${qtd(e.quantidade)})?\nO saldo do insumo será recalculado.`)) throw new Error('__cancel__')
      // E2: exclusão PELO MOTOR no banco — desconta só esta entrada (não reescreve o saldo pela conta do
      // navegador). A linha apagada fica copiada na auditoria; a exceção registra motivo, responsável e impactos.
      const { data, error } = await supabase.rpc('excluir_entrada_estoque', { p: { tenant_id: tenantId, entrada_id: e.id, chave: crypto.randomUUID(), ...(motivo ? { excecao_motivo: motivo } : {}) } }); if (error) throw error
      return data as { nivel?: string } | null
    },
    onSuccess: (r, vars) => {
      // 17/12: tira a linha da lista na hora (a recarga de todas as entradas da empresa demora alguns segundos)
      qc.setQueryData<Entrada[]>(['ent-entradas', tenantId], (old) => old?.filter((x) => x.id !== vars.e.id))
      qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|entrad/i.test(k) } }); setExc(null)
      showToast(r?.nivel === 'excecao' ? 'Entrada excluída como exceção autorizada. Custo médio marcado como provisório.' : 'Entrada excluída e saldo atualizado.', 'ok')
    },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast(e.message, 'err') },
  })

  const detRows = (e: Entrada): [string, string][] => { const ins = insMap[e.insumo_id]; const c = corrPorEntrada.get(e.id)
    if (c) return [['Insumo', ins?.nome || '—'], ['Tipo', 'Transferência recebida'], ['Quantidade', qtd(e.quantidade)],
      ['Custo original (gravado na transferência)', brl(c.custo_antes)], ['Custo corrigido (retificação)', brl(c.custo_depois)],
      ['Valor original', brl(c.custo_antes * c.quantidade)], ['Valor corrigido', brl(c.custo_depois * c.quantidade)],
      ['Corrigida em', fmtDH(c.criado_em) + ' · em cadeia, pela retificação da loja de origem'],
      ['Histórico', 'Entrada original e estorno guardados; o registro da transferência não muda. Quantidades não mudaram.'], ['Data', fmtDH(e.criado_em)]]
    return [['Insumo', ins?.nome || '—'], ['Fornecedor', e.fornecedor_nome || '—'], ['Quantidade', qtd(e.quantidade)], ['Custo unit.', brl(e.custo_unitario)], ['Custo total', brl(e.custo_total)], ['Lote', e.lote || '—'], ['Validade', fmtDate(e.validade)], ['Tipo', e.tipo || '—'], ['Data', fmtDH(e.criado_em)]] }
  const duplicar = (e: Entrada) => { setDup({ insumo_id: e.insumo_id, fornecedor_id: e.fornecedor_id || '', data: hojeStr(), qtd: String(e.quantidade_fornecedor || e.quantidade || ''), unidade: e.unidade_compra || '', fator: String(e.fator_conversao || 1), custo: String(e.custo_unitario || ''), lote: e.lote || '', validade: '', obs: '' }); setModal(true) }
  const setPreset = (label: string) => { const l = label || 'Período'; setPeriodoSel(l); const n = new Date(); if (l === 'Mês Atual') { setDe(isoD(new Date(n.getFullYear(), n.getMonth(), 1))); setAte(isoD(n)) } else if (l === 'Mês Anterior') { setDe(isoD(new Date(n.getFullYear(), n.getMonth() - 1, 1))); setAte(isoD(new Date(n.getFullYear(), n.getMonth(), 0))) } setPag(1) }

  return (
    <div className="est-screen">
      {/* Barra padrão (versão B aprovada 2026-11-20): nome em cima de cada filtro; a barra só filtra; ação "Entrada manual" no canto direito */}
      <div className="act-bar lbl">
        <div className="ds-field"><label>Buscar</label>
          <div className="srch">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            <input placeholder="Insumo ou código..." value={busca} onChange={(e) => { setBusca(e.target.value); setPag(1) }} />
          </div>
        </div>
        <div className="ds-field"><label>Grupo</label><div className="fbar-ss" style={{ minWidth: 140 }}><SearchSelect value={fCat} options={cats} placeholder="Todos" onChange={(v) => { setFCat(v); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Tipo</label><div className="fbar-ss" style={{ minWidth: 130 }}><SearchSelect value={TIPO_LBL[fTipo] || ''} options={TIPO_OPTS} placeholder="Todos" onChange={(l) => { setFTipo(TIPO_VAL[l] || ''); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Fornecedor</label><div className="fbar-ss" style={{ minWidth: 150 }}><SearchSelect value={fForn} options={fornNomes} placeholder="Todos" onChange={(v) => { setFForn(v); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Período</label><div className="fbar-ss" style={{ minWidth: 125 }}><PeriodoSelect value={periodoSel} options={PER_OPTS} onChange={(l) => setPreset(PER_VAL[l] ? l : 'Período')} /></div></div>
        <div className="ds-field"><label>De</label><input type="date" className="field" value={de} onChange={(e) => { setDe(e.target.value); setPeriodoSel('Período') }} /></div>
        <div className="ds-field"><label>Até</label><input type="date" className="field" value={ate} onChange={(e) => { setAte(e.target.value); setPeriodoSel('Período') }} /></div>
        {/* espaçador: numa linha só empurra a ação pra direita; se a barra quebrar, a 2ª linha começa pela esquerda */}
        <div style={{ flex: '1 0 0', marginLeft: -10 }} />
        {tenantId && <R1cPendencias tenantId={tenantId} nomeInsumo={(id) => insMap[id]?.nome || 'Insumo'} onMudou={() => qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|entrad/i.test(k) } })} />}
        {canEdit
          // sempre com a aparência normal (antes ficava desbotado em "Todas as lojas" e parecia quebrado); sem loja, o clique avisa
          ? <button className="btn-pri" title={!lojaId ? 'Selecione uma loja específica no topo' : ''} onClick={() => { if (!lojaId) { showToast('Selecione uma loja específica no topo para registrar a entrada.', 'err'); return } setDup(null); setModal(true) }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              Entrada manual
            </button>
          : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20, alignSelf: 'center' }}>👁 Somente leitura</span>}
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr><th>Data</th><th>Insumo</th><th>Fornecedor</th><th className="c">Tipo</th><th className="r">Quantidade</th><th className="r">Custo Unit.</th><th className="r">Custo Total</th><th>Lote</th><th>Validade</th><th className="c">Ações</th></tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={10} className="empty">Carregando…</td></tr>
              : page.length === 0 ? <tr><td colSpan={10} className="empty">Nenhuma entrada encontrada</td></tr>
              : page.map((e) => {
                const ins = insMap[e.insumo_id]
                const forn = e.fornecedor_nome || (e.fornecedor_id ? fornecedores.find((f) => f.id === e.fornecedor_id)?.nome : null) || '—'
                const isNfe = e.tipo === 'nfe' || e.tipo === 'nfe_importada'
                // Princípio do AIKO: lançamento gerado por processo (nota, ajuste/inventário, transferência) se corrige
                // pelo processo de origem (ex.: estorno da NF-e) — nunca excluindo a entrada solta. O banco também recusa.
                const automatica = isNfe || !!(e as { chave_acesso?: string | null }).chave_acesso || e.tipo === 'ajuste' || e.tipo === 'transferencia'
                // com saída depois: só aparece para quem tem a permissão especial na loja (o banco decide se é exceção ou bloqueio)
                const comSaida = temSaida(e)
                const podeExcluir = !!lojaId && !automatica && (!comSaida || podeExcecao)
                const corr = corrPorEntrada.get(e.id)
                const badge = isNfe ? { t: 'NF-e importada', bg: '#dbeafe', c: '#1d4ed8' } : e.tipo === 'ajuste' ? { t: 'Ajuste', bg: '#f1f5f9', c: '#64748b' }
                  : e.tipo === 'transferencia' ? (corr ? { t: 'Transf. · custo corrigido', bg: '#ecfdf5', c: '#047857' } : { t: 'Transferência', bg: '#f0f9ff', c: '#0ea5e9' }) : { t: 'Manual', bg: '#ffedd5', c: '#ea580c' }
                return (
                  <tr key={e.id}>
                    <td className="mono" style={{ color: '#64748b', fontSize: 12 }}>{fmtDataMov(e.criado_em)}</td>
                    <td>{ins ? ins.nome : <span style={{ color: '#ef4444' }}>Insumo não encontrado</span>}</td>
                    <td style={{ color: '#64748b', fontSize: 12 }}>{forn}</td>
                    <td className="c"><span className="badge-pill" style={{ background: badge.bg, color: badge.c }}>{badge.t}</span></td>
                    <td className="r mono">{qtd(e.quantidade)}</td>
                    <td className="r mono">{e.custo_unitario ? brl(e.custo_unitario) : '—'}</td>
                    <td className="r mono" style={{ fontWeight: 600 }}>{e.custo_total ? brl(e.custo_total) : '—'}</td>
                    <td style={{ color: '#94a3b8', fontSize: 12 }}>{e.lote || '—'}</td>
                    <td style={{ color: '#94a3b8', fontSize: 12 }}>{fmtDate(e.validade)}</td>
                    <td className="c"><div style={{ display: 'flex', justifyContent: 'center', gap: 4 }}>
                      <button className="icon-btn" title="Ver detalhes" onClick={() => setDetalhe(e)}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></button>
                      {canEdit && <button className="icon-btn" title="Duplicar" onClick={() => duplicar(e)}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg></button>}
                      {canEdit && podeExcluir && <button className="icon-btn" title={comSaida ? 'Excluir entrada — exceção autorizada (insumo já teve saída)' : 'Excluir entrada (insumo sem saída)'} onClick={() => comSaida ? setExc({ e, motivo: '' }) : delMut.mutate({ e })}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg></button>}
                      {canEdit && !podeExcluir && <span className="icon-btn" aria-hidden="true" style={{ visibility: 'hidden' }}><svg width="15" height="15" viewBox="0 0 24 24" /></span>}   {/* 17/12: reserva o lugar da lixeira — ícones alinhados em todas as linhas */}
                    </div></td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
        <Paginacao total={total} pag={pagAtual} porPag={porPag} opcoes={[20, 50, 100]} onPag={setPag} onPorPag={(n) => { setPorPag(n); setPag(1) }} />
      </div>

      {modal && <EntradaModal tenantId={tenantId!} insumos={insumos} fornecedores={fornecedores} getSaldo={getSaldo} inicial={dup} saving={saveMut.isPending} onClose={() => { setModal(false); setDup(null) }} onSave={async (f, extra) => { try { return await saveMut.mutateAsync({ f, extra }) } catch { return null } }} estrito={valid.ativo} />}
      {conf.modal}
      {detalhe && <DetailModal title="Entrada" rows={detRows(detalhe)} onClose={() => setDetalhe(null)} />}
      {exc && (
        <div className="ov" onClick={() => !delMut.isPending && setExc(null)}>
          <div className="modal" onClick={(ev) => ev.stopPropagation()} style={{ width: 'min(560px, 95vw)' }}>
            <h2>Excluir entrada — exceção autorizada</h2>
            <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.5, marginBottom: 12 }}>
              <b>{insMap[exc.e.insumo_id]?.nome || 'Insumo'}</b> · {qtd(exc.e.quantidade)} · {fmtDH(exc.e.criado_em)}
            </div>
            <div style={{ fontSize: 12.5, color: '#92400e', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '10px 12px', lineHeight: 1.5, marginBottom: 14 }}>
              Este insumo já teve <b>saída registrada depois</b> desta entrada. A exclusão fica registrada com o documento original,
              a justificativa, o responsável e o impacto no saldo e no custo. O custo médio resultante é <b>provisório</b>.
              Se houver inventário, ajuste, transferência ou produção depois dela, o sistema bloqueia.
            </div>
            <div className="fg"><label>Justificativa * <span style={{ fontWeight: 400, color: '#64748b' }}>(mínimo 15 caracteres)</span></label>
              <textarea autoFocus rows={3} value={exc.motivo} onChange={(ev) => setExc({ ...exc, motivo: ev.target.value })} style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', fontSize: 13, padding: 8, border: '1px solid #cbd5e1', borderRadius: 8 }} placeholder="Ex.: entrada lançada em duplicidade, conferida com o fornecedor" />
              <div style={{ fontSize: 11, color: exc.motivo.trim().length >= 15 ? '#16a34a' : '#94a3b8', marginTop: 4 }}>{exc.motivo.trim().length}/15</div>
            </div>
            <div className="modal-foot" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button className="btn-sec" disabled={delMut.isPending} onClick={() => setExc(null)}>Cancelar</button>
              <button className="btn-pri" style={{ background: '#dc2626' }} disabled={delMut.isPending || exc.motivo.trim().length < 15} onClick={() => delMut.mutate({ e: exc.e, motivo: exc.motivo.trim() })}>{delMut.isPending ? 'Excluindo…' : 'Confirmar exclusão'}</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className={'toast ' + toast.tipo} style={toast.msg.startsWith('Entrada RETIDA') ? { background: '#f59e0b', color: '#1c1100' } : undefined}>{toast.msg}</div>}
    </div>
  )
}

function EntradaModal({ tenantId, insumos, fornecedores, getSaldo, inicial, saving, onClose, onSave, estrito }: { tenantId: string; insumos: Insumo[]; fornecedores: Forn[]; getSaldo: (id: string) => Saldo; inicial: EntForm | null; saving: boolean; onClose: () => void; onSave: (f: EntForm, extra?: R1cExtra) => Promise<SalvarRes | null>; estrito?: boolean }) {
  const [f, setF] = useState<EntForm>(inicial || { insumo_id: '', fornecedor_id: '', data: hojeStr(), qtd: '', unidade: '', fator: '1', custo: '', lote: '', validade: '', obs: '' })
  // R1c: recusa mostrada aqui; mexer em qualquer campo apaga o aviso (os dados digitados nunca se perdem)
  const [r1c, setR1c] = useState<SalvarRes | null>(null)
  const [r1cJust, setR1cJust] = useState('')
  const set = (k: keyof EntForm, v: string) => { setR1c(null); setF((p) => ({ ...p, [k]: v })) }
  const salvar = async (extra?: R1cExtra) => { const r = await onSave(f, extra); setR1c(r && r.res.status === 'recusada' ? r : null) }
  const suspeita = r1c?.res.codigo === 'R1C_SUSPEITA' && r1c.pares.length > 0
  const [probQ, setProbQ] = useState<string | null>(null); const [probC, setProbC] = useState<string | null>(null); const [aviso, setAviso] = useState('')   // modo estrito
  const insSel = insumos.find((i) => i.id === f.insumo_id)
  const insByName = new Map(insumos.map((i) => [i.nome, i.id]))
  const s = f.insumo_id ? getSaldo(f.insumo_id) : null
  const q = parseFloat(f.qtd) || 0, fator = parseFloat(f.fator) || 1, custo = parseFloat(f.custo) || 0
  const showConv = q > 0 && custo > 0
  const unBase = (insSel?.unidade_medida || 'un').toLowerCase()

  // catálogo de embalagens (mesma lista do Monitor) + vínculos do fornecedor escolhido
  const { data: embOpts = [] } = useQuery({ queryKey: ['ent-emb', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('item_classificacoes').select('nome').eq('tenant_id', tenantId).eq('tipo', 'embalagem').order('nome'); return ((data ?? []) as { nome: string }[]).map((e) => e.nome) } })
  const { data: fornVinc = [] } = useQuery({ queryKey: ['ent-fv', tenantId, f.fornecedor_id], enabled: !!tenantId && !!f.fornecedor_id, queryFn: async () => { const { data } = await supabase.from('insumo_fornecedores').select('insumo_id,embalagem_descricao,qtd_por_embalagem').eq('tenant_id', tenantId).eq('fornecedor_id', f.fornecedor_id); return (data ?? []) as { insumo_id: string; embalagem_descricao?: string; qtd_por_embalagem?: number }[] } })

  // insumo + fornecedor que JÁ têm vínculo → traz embalagem + fator prontos (como o Monitor guardou)
  useEffect(() => {
    if (!f.insumo_id || !f.fornecedor_id) return
    const v = fornVinc.find((x) => x.insumo_id === f.insumo_id)
    if (v && Number(v.qtd_por_embalagem) > 0) setF((p) => ({ ...p, unidade: v.embalagem_descricao || p.unidade, fator: String(v.qtd_por_embalagem) }))
  }, [f.insumo_id, f.fornecedor_id, fornVinc])

  // escolheu/digitou a embalagem → lê o número do nome e preenche o fator (igual ao Monitor)
  const onEmb = (nome: string) => { const c = calcFator(nome); setF((p) => ({ ...p, unidade: nome, ...(c != null ? { fator: String(c) } : {}) })) }

  return (
    <div className="ov" onClick={onClose}>
      <div className="modal ent-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(940px, 95vw)', padding: '30px 26px' }}>
        <h2>Entrada Manual</h2>
        <div className="fg" style={{ marginBottom: 22 }}><label>Insumo *</label><SearchSelect value={insSel?.nome || ''} onChange={(nm) => set('insumo_id', insByName.get(nm) || '')} options={insumos.map((i) => i.nome)} placeholder="Selecione..." /></div>
        {s && <div className="saldo-info">Saldo atual: {qtd(s.quantidade || 0)} · Custo médio: {brl(s.custo_medio)}</div>}
        <div className="row2" style={{ marginBottom: 22 }}>
          <div className="fg" style={{ margin: 0 }}><label>Fornecedor</label><SearchSelect value={fornecedores.find((x) => x.id === f.fornecedor_id)?.nome || ''} onChange={(nm) => set('fornecedor_id', fornecedores.find((x) => x.nome === nm)?.id || '')} options={fornecedores.map((x) => x.nome)} placeholder="Sem fornecedor" /></div>
          <div className="fg" style={{ margin: 0 }}><label>Data *</label><input type="date" value={f.data} onChange={(e) => set('data', e.target.value)} /></div>
        </div>
        <div className="row3" style={{ marginBottom: showConv ? 0 : 22 }}>
          <div className="fg" style={{ margin: 0 }}><label>Quantas embalagens *</label><NumInput min="0" step="0.001" placeholder="1" estrito={QTD_ESTRITA} unidade="emb." value={f.qtd} onChange={(e) => set('qtd', e.target.value)} onProblema={(m) => { setProbQ(m); if (!m) setAviso('') }} /></div>
          <div className="fg" style={{ margin: 0 }}><label>Quantidade na embalagem *</label>
            <SearchSelect value={f.unidade} onChange={onEmb} options={embOpts} placeholder="Escolha a embalagem..." />
          </div>
          <div className="fg" style={{ margin: 0 }}><label>Preço por embalagem (R$) *</label><NumInput min="0" step="0.01" placeholder="0,00" estrito={estrito} value={f.custo} onChange={(e) => set('custo', e.target.value)} onProblema={(m) => { setProbC(m && 'Preço: ' + m); if (!m) setAviso('') }} /></div>
        </div>
        {showConv && <div className="conv-box" style={{ marginTop: 16, marginBottom: 4 }}>{qtd(q)} × {fator.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} = <b>{qtd(q * fator)} {unBase}</b> no estoque · <b>{brl0(custo / fator)}/{unBase}</b> · Total: <b>{brl0(custo * q)}</b></div>}
        <div className="row3" style={{ marginTop: 22, marginBottom: 22 }}>
          <div className="fg" style={{ margin: 0 }}><label>Lote</label><input type="text" placeholder="Ex: L2025-01" value={f.lote} onChange={(e) => set('lote', e.target.value)} /></div>
          <div className="fg" style={{ margin: 0 }}><label>Validade</label><input type="date" value={f.validade} onChange={(e) => set('validade', e.target.value)} /></div>
          <div className="fg" style={{ margin: 0 }}><label>Observação</label><input type="text" placeholder="Opcional..." value={f.obs} onChange={(e) => set('obs', e.target.value)} /></div>
        </div>
        {aviso && <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 12.5, marginBottom: 10 }}>{aviso}</div>}
        {r1c && <R1cAviso status="recusada" mensagem={r1c.res.mensagem} passo={proximoPasso(r1c.res.codigo, { tipo: 'manual', podeDecidir: r1c.podeDecidir })}>
          <R1cPares pares={r1c.pares} un={unBase} />
          {suspeita && <R1cJustificativa value={r1cJust} onChange={setR1cJust} />}
        </R1cAviso>}
        <div className="modal-foot">
          <button className="btn-sec" onClick={onClose}>Cancelar</button>
          <div style={{ flex: 1 }} />
          {suspeita
            ? (r1c!.podeDecidir
                ? <button className="btn-pri" disabled={saving || !justOk(r1cJust)} title="Grava a entrada registrando que você conferiu: é outra compra" onClick={() => salvar({ decisao: { tipo: 'outra_compra', justificativa: r1cJust.trim(), referencias: r1c!.pares.map((p) => p.referencia_entrada_id) } })}>{saving ? 'Gravando…' : 'É outra compra — gravar'}</button>
                : <button className="btn-pri" disabled={saving || !justOk(r1cJust)} title="A entrada fica RETIDA (não entra no estoque) até quem tem a permissão decidir" onClick={() => salvar({ esclarecimento: r1cJust.trim() })}>{saving ? 'Enviando…' : 'Enviar para conferência'}</button>)
            : <button className="btn-pri" disabled={saving} onClick={() => ((QTD_ESTRITA && probQ) || (estrito && probC) ? setAviso((probQ || probC)!) : salvar())}>{saving ? 'Salvando…' : 'Salvar entrada'}</button>}
        </div>
      </div>
    </div>
  )
}
