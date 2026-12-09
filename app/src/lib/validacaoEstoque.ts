import { createClient } from '@supabase/supabase-js'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, SUPA_URL, SUPA_KEY } from './supabase'

// Validação emergencial de saídas de estoque (Fase 1).
// A regra AUTORITATIVA está no banco (gatilho trg_validar_saida_estoque). Aqui ficam:
//  • a leitura da configuração do tenant (ligada/desligada),
//  • a avaliação ANTES de gravar (para pedir justificativa/aprovação na tela, e não só dar erro),
//  • o registro da justificativa (operador) e da aprovação (login individual do supervisor).
// Desligada no tenant (ou tabela ainda inexistente) → as telas seguem o comportamento antigo.

export type CfgValidacao = { ativo: boolean; fator_aprovacao: number }

// lojaId: a regra pode estar ligada só em algumas lojas (lojas_ativas; vazio = todas).
// Sem loja definida (ex.: "Todas as lojas") conta como ligada — quem decide no fim é o banco.
export function useValidacaoEstoque(tenantId?: string | null, lojaId?: string | null): { cfg: CfgValidacao; pronto: boolean } {
  const { data, isFetched, refetch } = useQuery({
    queryKey: ['est-validacao-cfg', tenantId], enabled: !!tenantId, staleTime: 60_000, refetchOnWindowFocus: true,
    queryFn: async (): Promise<{ ativo: boolean; fator_aprovacao: number; lojas: string[] }> => {
      // select('*'): funciona antes e depois da v2 (coluna lojas_ativas)
      const { data, error } = await supabase.from('estoque_validacao_config').select('*').eq('tenant_id', tenantId!).maybeSingle()
      if (error || !data) return { ativo: false, fator_aprovacao: 10, lojas: [] }   // sem tabela/sem linha = desligada
      const d = data as { ativo?: boolean; fator_aprovacao?: number; lojas_ativas?: string[] | null }
      return { ativo: !!d.ativo, fator_aprovacao: Number(d.fator_aprovacao) || 10, lojas: d.lojas_ativas ?? [] }
    },
  })
  // O banco recusou por validação (AIKO_VALIDACAO) → a configuração pode ter mudado com a tela aberta:
  // relê na hora, para a próxima tentativa já abrir a conferência (justificativa/aprovação).
  useEffect(() => {
    const f = () => { if (tenantId) void refetch() }
    window.addEventListener(EVT_VALIDACAO, f)
    return () => window.removeEventListener(EVT_VALIDACAO, f)
  }, [tenantId, refetch])
  const ativo = !!data?.ativo && (!data.lojas.length || !lojaId || data.lojas.includes(lojaId))
  return { cfg: { ativo, fator_aprovacao: data?.fator_aprovacao ?? 10 }, pronto: !tenantId || isFetched }
}

// Uma linha a conferir. `tipo` null = só conferência de número (entrada, perda) — não vai ao banco avaliar.
export type ItemConferencia = {
  chave: string
  nome: string
  unidade: string
  quantidade: number
  detalhe?: string            // ex.: "3 emb × 12 = 36 kg · R$ 2,50/kg"
  loja_id?: string
  insumo_id?: string
  tipo?: string | null
  saida_id?: string           // edição de saída: o banco avalia só o aumento
}

export type Avaliacao = {
  validado: boolean
  saldo?: number
  mediana?: number | null
  razao?: number | null
  acima_saldo?: boolean
  exige_aprovacao?: boolean
  exige_justificativa?: boolean
  fonte_mediana?: 'loja' | 'rede' | 'sem_historico' | string
  amostras?: number
  janela_dias?: number
}

export async function avaliarSaidas(itens: ItemConferencia[]): Promise<Record<string, Avaliacao>> {
  const alvo = itens.filter((i) => i.tipo && i.loja_id && i.insumo_id)
  if (!alvo.length) return {}
  const { data, error } = await supabase.rpc('avaliar_movimentos_estoque', {
    p_itens: alvo.map((i) => ({ loja_id: i.loja_id, insumo_id: i.insumo_id, tipo: i.tipo, quantidade: i.quantidade, saida_id: i.saida_id ?? null })),
  })
  if (error) throw error
  const res = (data ?? {}) as { ativo?: boolean; itens?: Avaliacao[] }
  if (!res.ativo) return {}
  const out: Record<string, Avaliacao> = {}
  alvo.forEach((i, k) => { const a = res.itens?.[k]; if (a) out[i.chave] = a })
  return out
}

// O que cada item exige (regra da decisão de 08/12: as duas juntas → vale a aprovação).
export function exigencias(itens: ItemConferencia[], av: Record<string, Avaliacao>) {
  const aprovar = itens.filter((i) => av[i.chave]?.exige_aprovacao)
  const justificar = itens.filter((i) => !av[i.chave]?.exige_aprovacao && av[i.chave]?.acima_saldo)
  return { aprovar, justificar }
}

const payload = (i: ItemConferencia) => ({ loja_id: i.loja_id, insumo_id: i.insumo_id, tipo: i.tipo, quantidade: i.quantidade })

export async function registrarJustificativas(itens: ItemConferencia[], just: Record<string, string>) {
  if (!itens.length) return
  const { error } = await supabase.rpc('registrar_justificativas_saida', {
    p_itens: itens.map((i) => ({ ...payload(i), justificativa: (just[i.chave] || '').trim() })),
  })
  if (error) throw error
}

// Aprovação com LOGIN INDIVIDUAL do aprovador, num cliente separado e descartável:
// não mexe na sessão de quem está lançando e não grava nada no navegador.
export async function aprovarComLogin(email: string, senha: string, itens: ItemConferencia[], justificativa: string, operadorId: string) {
  if (!itens.length) return
  const c = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'aiko-aprovador' } })
  const { error: eLogin } = await c.auth.signInWithPassword({ email: email.trim(), password: senha })
  if (eLogin) throw new Error('Login do aprovador inválido (e-mail ou senha).')
  try {
    const { error } = await c.rpc('aprovar_movimentos_estoque', { p_itens: itens.map(payload), p_justificativa: justificativa.trim(), p_operador: operadorId })
    if (error) throw error
  } finally {
    await c.auth.signOut({ scope: 'local' }).catch(() => undefined)   // 'local': não derruba outras sessões do aprovador
  }
}

// Erros do banco vêm como "AIKO_VALIDACAO:REGRA|mensagem" → mostra só a mensagem.
const EVT_VALIDACAO = 'aiko-validacao-recusou'
export function traduzirErroValidacao(msg?: string | null): string {
  const m = String(msg ?? '')
  const i = m.indexOf('AIKO_VALIDACAO:')
  if (i < 0) return m
  try { window.dispatchEvent(new Event(EVT_VALIDACAO)) } catch { /* fora do navegador (testes) */ }
  const p = m.indexOf('|', i)
  return p >= 0 ? m.slice(p + 1).trim() : m.slice(i + 15).trim()
}
