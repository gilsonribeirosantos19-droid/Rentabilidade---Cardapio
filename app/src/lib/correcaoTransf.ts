import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'

// E2.8 · correção em cadeia das transferências. O registro da transferência e os lançamentos originais
// nunca mudam: a retificação grava estorno + lançamento novo com o custo corrigido e anota tudo em
// retificacao_transferencias. As telas operacionais mostram o lançamento VIGENTE (o novo) e, no detalhe,
// o valor original ao lado do corrigido. Sem a tabela (banco antigo) → nenhuma correção, tela igual à de antes.
export type CorrecaoTransf = {
  id: string; transferencia_id: string; retificacao_id: string; retificacao_destino_id?: string | null
  saida_id: string; saida_nova_id: string; entrada_id: string; quantidade: number
  custo_antes: number; custo_depois: number; criado_em: string
}
type ItemRet = { origem_id: string; novo_id: string | null }

export function useCorrecoesTransf(tenantId?: string | null) {
  const { data: cor = [] } = useQuery({
    queryKey: ['transf-correcoes', tenantId], enabled: !!tenantId, retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('retificacao_transferencias')
        .select('id,transferencia_id,retificacao_id,retificacao_destino_id,saida_id,saida_nova_id,entrada_id,quantidade,custo_antes,custo_depois,criado_em')
        .eq('tenant_id', tenantId).order('criado_em')
      return error ? [] : (data ?? []) as CorrecaoTransf[]
    },
  })
  // a entrada corrigida na loja de destino é o lançamento novo da retificação da própria entrada
  const entradasOrig = cor.map((c) => c.entrada_id)
  const { data: itens = [] } = useQuery({
    queryKey: ['transf-correcoes-itens', tenantId, entradasOrig.join(',')], enabled: !!tenantId && entradasOrig.length > 0, retry: false,
    queryFn: () => fetchAll<ItemRet>((f, t) => supabase.from('retificacao_itens').select('origem_id,novo_id')
      .eq('tenant_id', tenantId).eq('tabela', 'entradas_estoque').in('origem_id', entradasOrig).order('origem_id').range(f, t)),
  })
  return useMemo(() => {
    const porSaidaNova = new Map<string, CorrecaoTransf>()
    const porTransferencia = new Map<string, CorrecaoTransf>()
    cor.forEach((c) => { porSaidaNova.set(c.saida_nova_id, c); porTransferencia.set(c.transferencia_id, c) })
    const novoPorOrig = new Map(itens.filter((i) => i.novo_id).map((i) => [i.origem_id, i.novo_id as string]))
    const porEntradaNova = new Map<string, CorrecaoTransf>()
    cor.forEach((c) => { const n = novoPorOrig.get(c.entrada_id); if (n) porEntradaNova.set(n, c) })
    return { porSaidaNova, porEntradaNova, porTransferencia }
  }, [cor, itens])
}
