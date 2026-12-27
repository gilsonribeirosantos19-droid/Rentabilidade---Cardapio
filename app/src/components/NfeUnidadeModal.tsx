import { useState } from 'react'
import { NumInput } from './NumInput'
import { brl } from '../lib/format'
import { fatorInformadoValido, type DivUnid } from '../lib/nfeUnidade'

// Aviso de unidade diferente (26/12): o item da nota chegou numa unidade diferente da última compra
// do mesmo vínculo (ex.: CX onde sempre veio PC). O Compras informa quantas unidades de estoque
// entram por 1 unidade da nota. Vale só para esta nota — o vínculo não muda.
export type UnidPendItem = DivUnid & { descricao: string; insumo: string; un_estoque: string; qtd_nota: number; valor_unitario: number }
export type UnidPend = { numero: string; itens: UnidPendItem[] }

const qt = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 4 })
const dt = (s: string) => { const d = new Date(s); return isNaN(+d) ? s : d.toLocaleDateString('pt-BR', { timeZone: 'America/Manaus' }) }

export function NfeUnidadeModal({ pend, onConfirmar, onClose }: {
  pend: UnidPend
  onConfirmar: (conf: Record<string, number>) => Promise<{ ok: boolean; msg?: string }>
  onClose: (processou: boolean) => void
}) {
  const [val, setVal] = useState<Record<string, string>>({})
  const [prob, setProb] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [fim, setFim] = useState<{ ok: boolean; msg?: string } | null>(null)
  const prontos = pend.itens.every((it) => fatorInformadoValido(val[it.item_id]) && !prob[it.item_id])

  const confirmar = async () => {
    const conf: Record<string, number> = {}
    for (const it of pend.itens) conf[it.item_id] = Number(val[it.item_id])
    setBusy(true)
    try { const r = await onConfirmar(conf); if (r.ok) setFim(r); else setFim({ ok: false, msg: r.msg || 'A nota não foi processada.' }) } finally { setBusy(false) }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.4)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div role="dialog" aria-label="Unidade diferente na nota" style={{ background: '#fff', borderRadius: 14, width: 'min(760px, 96vw)', maxHeight: '90vh', overflowY: 'auto', padding: 22, boxShadow: '0 20px 60px rgba(15,23,42,.25)', color: '#0f172a' }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>NF-e {pend.numero} — unidade diferente da última compra</h2>
        {fim ? (
          <div style={{ padding: 12, borderRadius: 10, background: fim.ok ? '#ecfdf5' : '#fef2f2', color: fim.ok ? '#065f46' : '#991b1b', fontSize: 13 }}>
            {fim.ok ? (fim.msg || 'Nota processada com as quantidades informadas.') : fim.msg}
          </div>
        ) : <>
          <div style={{ padding: 10, borderRadius: 10, background: '#fffbeb', color: '#92400e', fontSize: 13, marginBottom: 12 }}>
            Nada entrou no estoque ainda. Informe, para cada item, quantas unidades de estoque vieram em <b>1</b> unidade da nota.
            Vale só para esta nota — o vínculo do produto não muda.
          </div>
          {pend.itens.map((it) => {
            const f = Number(val[it.item_id]); const ok = fatorInformadoValido(val[it.item_id])
            return (
              <div key={it.item_id} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 10, fontSize: 13 }}>
                <div style={{ fontWeight: 600 }}>{it.descricao} → {it.insumo}</div>
                <div style={{ color: '#991b1b', marginTop: 2 }}>
                  Veio em <b>{it.unidade_nfe || '—'}</b> ({qt(it.qtd_nota)} {it.unidade_nfe} a {brl(it.valor_unitario)}). Na última compra ({dt(it.quando_anterior)}) veio em <b>{it.unidade_anterior}</b>, com {qt(it.fator_anterior)} {it.un_estoque} por {it.unidade_anterior}.
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  Quantos <b>{it.un_estoque}</b> vêm em 1 <b>{it.unidade_nfe}</b>?
                  <NumInput className="field" style={{ width: 96, textAlign: 'right' }} step="0.0001" min="0" eco={false}
                    rotulo={`Quantidade por ${it.unidade_nfe} (${it.descricao})`} unidade={it.un_estoque}
                    onProblema={(m) => setProb((p) => ({ ...p, [it.item_id]: m || '' }))}
                    value={val[it.item_id] ?? ''} onChange={(e) => setVal((v) => ({ ...v, [it.item_id]: e.target.value }))} />
                </label>
                {ok && <div style={{ marginTop: 6, color: '#334155' }}>
                  Entra: {qt(it.qtd_nota)} {it.unidade_nfe} × {qt(f)} = <b>{qt(it.qtd_nota * f)} {it.un_estoque}</b> · custo {brl(it.valor_unitario / f)} por {it.un_estoque} (antes de impostos/frete da nota)
                </div>}
              </div>
            )
          })}
        </>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => onClose(!!fim?.ok)}>{fim ? 'Fechar' : 'Cancelar'}</button>
          {!fim && <button className="btn btn-primary" disabled={!prontos || busy} onClick={confirmar}>{busy ? 'Processando…' : 'Processar com essas quantidades'}</button>}
        </div>
      </div>
    </div>
  )
}
