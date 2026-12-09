import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { ICO } from '../components/icon'
import { useToastErr } from '../lib/toast'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useItensProduziveis } from '../lib/pcp'
import { SearchSelect } from '../components/SearchSelect'
import { lerNumEstrito } from '../lib/qtd'
import './config.css'

// Produção › Cadastros › Atividades — etapas/checklist por item produzível.
// Opcional; útil pra padronizar o preparo. Aparecem como checklist na ordem.

type Ativ = { id?: string; descricao: string; tempo: string }

export function AtividadesProducao() {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('pcp/atividades')   // Somente Leitura = não grava
  const { itens } = useItensProduziveis()
  const [insumoId, setInsumoId] = useState('')
  const [linhas, setLinhas] = useState<Ativ[]>([])
  const { toast, setToast, showToast } = useToastErr(2200, 5000)

  const itemSel = itens.find((i) => i.insumoId === insumoId)

  const { data: ativs = [] } = useQuery({ queryKey: ['ativ-prod', tenantId, insumoId], enabled: !!tenantId && !!insumoId, queryFn: async () => { const { data } = await supabase.from('atividades_producao').select('id,descricao,tempo_min,ordem').eq('tenant_id', tenantId).eq('insumo_id', insumoId).order('ordem'); return (data ?? []) as { id: string; descricao?: string; tempo_min?: number; ordem?: number }[] } })
  useEffect(() => { setLinhas(ativs.map((a) => ({ id: a.id, descricao: a.descricao || '', tempo: a.tempo_min != null ? String(a.tempo_min).replace('.', ',') : '' }))) }, [ativs])   // BR (vírgula): "0.125" cru seria lido como ambíguo

  const add = () => setLinhas((ls) => [...ls, { descricao: '', tempo: '' }])
  const set = (i: number, patch: Partial<Ativ>) => setLinhas((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const del = (i: number) => setLinhas((ls) => ls.filter((_, j) => j !== i))

  const salvar = async () => {
    if (!insumoId) { showToast('Selecione o item.', true); return }
    // números estritos (2ª entrega): tempo digitado ambíguo ("1.500") ou inválido bloqueia o Salvar
    for (const l of linhas) { if (!l.descricao.trim()) continue; const p = lerNumEstrito(l.tempo, `Tempo de "${l.descricao.trim()}"`, 'min').problema; if (p) { showToast(p, true); return } }
    const rows = linhas.filter((l) => l.descricao.trim()).map((l, i) => ({ tenant_id: tenantId, insumo_id: insumoId, ordem: i + 1, descricao: l.descricao.trim(), tempo_min: l.tempo.trim() ? lerNumEstrito(l.tempo).valor : null }))
    // insere as NOVAS antes de apagar as antigas (se o insert falhar, não perde o que já existia)
    let novos: string[] = []
    if (rows.length) { const { data: ins, error } = await supabase.from('atividades_producao').insert(rows).select('id'); if (error) { showToast('Erro: ' + error.message, true); return } novos = (ins ?? []).map((r: { id: string }) => r.id) }
    let delQ = supabase.from('atividades_producao').delete().eq('tenant_id', tenantId).eq('insumo_id', insumoId)
    if (novos.length) delQ = delQ.not('id', 'in', '(' + novos.join(',') + ')')
    const { error: delErr } = await delQ; if (delErr) { showToast('Erro ao limpar antigas: ' + delErr.message, true); return }
    showToast('Atividades salvas.')
  }

  const inp: React.CSSProperties = { width: '100%', height: 30, border: '1px solid #cbd5e1', borderRadius: 6, padding: '0 8px', fontSize: 12.5 }

  return (
    <div className="cfg-screen">
      <div className="usr-top"><div className="t">As etapas de cada produção (opcional) — padroniza o preparo e treina a equipe. Aparecem como checklist na ordem.</div></div>

      <div className="cfg-card" style={{ padding: 12, marginBottom: 12 }}>
        <div className="cfg-fg" style={{ marginBottom: 0, maxWidth: 420 }}><label>Item produzível</label>
          <SearchSelect value={itemSel?.nome || ''} options={itens.map((i) => i.nome)} placeholder="Selecione…" onChange={(nm) => setInsumoId(itens.find((i) => i.nome === nm)?.insumoId || '')} />
        </div>
      </div>

      {insumoId && (
        <div className="cfg-card" style={{ maxWidth: 720 }}>
          <div className="card-h"><span>Atividades — {itemSel?.nome}</span>{canEdit
            ? <button className="cfg-btn" style={{ height: 28 }} onClick={add}>+ Nova</button>
            : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20 }}>👁 Somente leitura</span>}</div>
          <table>
            <thead><tr><th className="c" style={{ width: 60 }}>Ordem</th><th>Atividade</th><th className="r" style={{ width: 120 }}>Tempo (min)</th><th style={{ width: 40 }} /></tr></thead>
            <tbody>
              {!linhas.length ? <tr><td colSpan={4} className="empty">Nenhuma atividade. Clique em “+ Nova”.</td></tr>
                : linhas.map((l, i) => (
                  <tr key={i}>
                    <td className="c mono muted">{i + 1}</td>
                    <td><input value={l.descricao} onChange={(e) => set(i, { descricao: e.target.value })} placeholder="Descreva a etapa…" style={inp} /></td>
                    <td className="r"><input value={l.tempo} onChange={(e) => set(i, { tempo: e.target.value })} placeholder="—" style={{ ...inp, textAlign: 'right', fontFamily: 'var(--font-num)' }} /></td>
                    <td className="c">{canEdit && <button onClick={() => del(i)} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 16 }} title="Remover"><X {...ICO} /></button>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {canEdit && <div style={{ padding: 12, display: 'flex', justifyContent: 'flex-end' }}><button className="cfg-btn pri" onClick={salvar}>Salvar atividades</button></div>}
        </div>
      )}

      {toast && <div className={'cfg-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  )
}
