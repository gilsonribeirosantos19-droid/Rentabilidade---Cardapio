// Auditoria › Conferência de Custo — resultado da conferência noturna, por método (Fase 5).
// Só leitura e só para administrador. Três métodos lado a lado:
//   reprodução  = o Kardex refeito na ordem de gravação chega ao saldo e ao custo de hoje
//   documentos  = cada entrada/saída confere com o seu documento (nota, entrada manual, saída), sem usar a rotina de custo
//   antiga      = a conferência de antes (custo_medio_divergencias), mantida em paralelo para comparação
// Não envia alerta e não altera nada.
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { fmtDH } from '../lib/date'
import './estoque.css'

type Linha = {
  id: number; rodada: string; metodo: string; loja_id?: string | null; insumo_id?: string | null
  verificacao: string; gravidade: string; referencia?: string | null; esperado?: number | null; encontrado?: number | null
  detalhe?: string | null; verificado_em: string
}
type Diverg = { loja_id: string; insumo_id: string; custo_atual?: number | null; custo_historico?: number | null; diferenca_pct?: number | null; verificado_em?: string | null }
type Insumo = { id: string; nome: string; unidade_medida?: string }

const METODOS: { k: string; t: string; d: string }[] = [
  { k: 'reproducao', t: 'Reprodução', d: 'Kardex refeito na ordem de gravação × saldo e custo de hoje' },
  { k: 'documentos', t: 'Documentos', d: 'cada lançamento × o seu documento (independente da rotina de custo)' },
  { k: 'antiga', t: 'Antiga', d: 'conferência de antes, mantida em paralelo (só para comparar)' },
]
const n2 = (v?: number | null) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
const pct = (v?: number | null) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%'
const noite = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Manaus' })

export function ConferenciaCusto() {
  const { tenantId } = useAuth()
  const { lojas } = useLoja()
  const [sel, setSel] = useState<string>('')

  const { data: linhas = [], isLoading, error } = useQuery({
    queryKey: ['conf-custo', tenantId], enabled: !!tenantId,
    queryFn: () => fetchAll<Linha>((f, t) => supabase.from('custo_conferencia').select('*').eq('tenant_id', tenantId).order('verificado_em', { ascending: false }).order('id').range(f, t)),
  })
  const { data: diverg = [] } = useQuery({
    queryKey: ['conf-custo-antiga', tenantId], enabled: !!tenantId,
    queryFn: () => fetchAll<Diverg>((f, t) => supabase.from('custo_medio_divergencias').select('*').eq('tenant_id', tenantId).order('insumo_id').order('loja_id').range(f, t)),
  })
  const { data: insumos = [] } = useQuery({
    queryKey: ['conf-custo-ins', tenantId], enabled: !!tenantId,
    queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida').eq('tenant_id', tenantId).order('id').range(f, t)),
  })
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const lojaNome = (id?: string | null) => (id && lojas.find((l) => l.id === id)?.nome) || '—'

  // uma linha por noite (rodada), com o total apontado por método
  const noites = useMemo(() => {
    const m = new Map<string, { rodada: string; quando: string; tot: Record<string, number | null>; aponta: Record<string, number> }>()
    for (const l of linhas) {
      const r = m.get(l.rodada) || { rodada: l.rodada, quando: l.verificado_em, tot: {}, aponta: {} }
      if (l.verificado_em < r.quando) r.quando = l.verificado_em
      if (l.verificacao === 'resumo') r.tot[l.metodo] = l.encontrado == null ? null : Number(l.encontrado)
      else r.aponta[l.metodo] = (r.aponta[l.metodo] || 0) + 1
      m.set(l.rodada, r)
    }
    return [...m.values()].sort((a, b) => b.quando.localeCompare(a.quando))
  }, [linhas])
  const rodadaSel = sel || noites[0]?.rodada || ''
  const apontamentos = useMemo(() => linhas.filter((l) => l.rodada === rodadaSel && l.verificacao !== 'resumo'), [linhas, rodadaSel])
  const divergOrd = useMemo(() => [...diverg].sort((a, b) => Math.abs(Number(b.diferenca_pct || 0)) - Math.abs(Number(a.diferenca_pct || 0))), [diverg])

  const corNova = (v: number | null | undefined) => v == null ? '#94a3b8' : v === 0 ? '#15803d' : '#b91c1c'

  return (
    <div className="est-screen">
      <div style={{ fontSize: 12, color: '#64748b', margin: '0 2px 8px' }}>
        Resultado da conferência noturna (00:30 de Manaus), por método. <b>Só consulta</b>: não envia alerta e não altera estoque nem custo.
        Reprodução e Documentos são os métodos novos; a Antiga roda em paralelo só para comparação.
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr>
            <th>Noite</th><th>Rodou em</th>
            {METODOS.map((m) => <th key={m.k} className="r" title={m.d}>{m.t}</th>)}
            <th className="c">Situação</th>
          </tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={6} className="empty">Carregando…</td></tr>
              : error ? <tr><td colSpan={6} className="empty" style={{ color: '#b91c1c' }}>Não foi possível carregar a conferência: {(error as Error).message}</td></tr>
              : noites.length === 0 ? <tr><td colSpan={6} className="empty">Nenhuma noite registrada ainda</td></tr>
              : noites.map((n) => {
                const novos = [n.tot.reproducao, n.tot.documentos]
                const ok = novos.every((v) => v === 0)
                const falta = novos.some((v) => v == null)
                return (
                  <tr key={n.rodada} style={{ cursor: 'pointer', background: n.rodada === rodadaSel ? '#eef4ff' : undefined }} onClick={() => setSel(n.rodada)}>
                    <td>{noite(n.quando)}</td>
                    <td className="mono" style={{ color: '#64748b', fontSize: 12 }}>{fmtDH(n.quando)}</td>
                    <td className="r mono" style={{ color: corNova(n.tot.reproducao), fontWeight: 600 }}>{n2(n.tot.reproducao)}</td>
                    <td className="r mono" style={{ color: corNova(n.tot.documentos), fontWeight: 600 }}>{n2(n.tot.documentos)}</td>
                    <td className="r mono" style={{ color: '#64748b' }}>{n2(n.tot.antiga)}</td>
                    <td className="c">{falta
                      ? <span className="badge-pill" style={{ background: '#fef3c7', color: '#b45309' }}>Incompleta</span>
                      : ok ? <span className="badge-pill" style={{ background: '#dcfce7', color: '#15803d' }}>Sem apontamento</span>
                        : <span className="badge-pill" style={{ background: '#fee2e2', color: '#b91c1c' }}>Com apontamento</span>}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>

      <h3 style={{ fontSize: 13, margin: '14px 2px 6px' }}>Apontamentos da noite {rodadaSel && noites.find((n) => n.rodada === rodadaSel) ? noite(noites.find((n) => n.rodada === rodadaSel)!.quando) : ''}</h3>
      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr>
            <th>Método</th><th>Verificação</th><th>Gravidade</th><th>Unidade</th><th>Insumo</th>
            <th className="r">Esperado</th><th className="r">Encontrado</th><th>Detalhe</th>
          </tr></thead>
          <tbody>
            {apontamentos.length === 0 ? <tr><td colSpan={8} className="empty">Nenhum apontamento nesta noite</td></tr>
              : apontamentos.map((l) => (
                <tr key={l.id}>
                  <td>{METODOS.find((m) => m.k === l.metodo)?.t || l.metodo}</td>
                  <td style={{ fontSize: 12 }}>{l.verificacao}</td>
                  <td><span className="badge-pill" style={l.gravidade === 'erro' ? { background: '#fee2e2', color: '#b91c1c' } : { background: '#fef3c7', color: '#b45309' }}>{l.gravidade}</span></td>
                  <td>{lojaNome(l.loja_id)}</td>
                  <td>{(l.insumo_id && insMap[l.insumo_id]?.nome) || '—'}</td>
                  <td className="r mono">{n2(l.esperado)}</td>
                  <td className="r mono">{n2(l.encontrado)}</td>
                  <td style={{ fontSize: 12 }}>{l.detalhe || l.referencia || '—'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div></div>

      <h3 style={{ fontSize: 13, margin: '14px 2px 6px' }}>Conferência antiga — divergências atuais ({diverg.length}) <span style={{ fontWeight: 400, color: '#64748b' }}>· método antigo, só para comparar</span></h3>
      <div className="tbl-wrap"><div className="tbl-scroll" style={{ maxHeight: 360 }}>
        <table className="tbl">
          <thead><tr>
            <th>Unidade</th><th>Insumo</th><th className="r">Custo atual</th><th className="r">Custo pelo método antigo</th><th className="r">Diferença</th>
          </tr></thead>
          <tbody>
            {divergOrd.length === 0 ? <tr><td colSpan={5} className="empty">Nenhuma divergência</td></tr>
              : divergOrd.map((d) => (
                <tr key={d.loja_id + d.insumo_id}>
                  <td>{lojaNome(d.loja_id)}</td>
                  <td>{insMap[d.insumo_id]?.nome || '—'}</td>
                  <td className="r mono">{n2(d.custo_atual)}</td>
                  <td className="r mono">{n2(d.custo_historico)}</td>
                  <td className="r mono">{pct(d.diferenca_pct)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div></div>
    </div>
  )
}
