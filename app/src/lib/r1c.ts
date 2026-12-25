// R1c — proteção contra entrada duplicada (manual × NF-e).
// O BANCO decide (registrar_entrada_estoque / r1c_processar_nota). Esta lib só INTERPRETA a resposta
// para a tela mostrar com clareza: GRAVADA, RECUSADA ou RETIDA — com o motivo e o próximo passo.
// Empresa em modo "observação" (o de hoje nas empresas reais): a resposta é sempre "gravada" — nada muda.

export type R1cStatus = 'gravada' | 'recusada' | 'retida'
export type R1cResultado = {
  status: R1cStatus
  codigo?: string            // R1C_SUSPEITA · R1C_COMPROVADA · R1C_PARCIAL · R1C_ERRO · R1C_SEM_PERMISSAO · R1C_DECISAO_INVALIDA …
  mensagem?: string          // texto do banco (o que aconteceu)
  pendenciaId?: string       // entrada retida (aguarda quem tem a permissão)
  conferenciaId?: string     // registro da recusa
  conciliacao?: boolean      // retida por "é a mesma compra"
  entradaId?: string
}

// resposta crua do registrar_entrada_estoque → situação para a tela.
// Reenvio da MESMA operação (mesma chave) devolve o resultado original: segue ele (nunca grava de novo).
export function interpretarEntrada(data: unknown): R1cResultado {
  let d = (data ?? {}) as Record<string, any>
  if (d.duplicada && d.resultado_original && typeof d.resultado_original === 'object') d = d.resultado_original
  if (d.ok === false) {
    return { status: 'recusada', codigo: d.codigo, mensagem: d.mensagem || 'Entrada recusada. Nada foi gravado.', conferenciaId: d.conferencia_id }
  }
  if (d.retida) return { status: 'retida', mensagem: d.mensagem, pendenciaId: d.pendencia_id, conciliacao: !!d.conciliacao }
  return { status: 'gravada', entradaId: d.entrada_id }
}

// próximo passo, em português simples, conforme o motivo da recusa
export function proximoPasso(codigo: string | undefined, ctx: { tipo: 'manual' | 'nfe'; podeDecidir: boolean }): string {
  switch (codigo) {
    case 'R1C_SUSPEITA':
      if (ctx.podeDecidir) return ctx.tipo === 'manual'
        ? 'Confira o lançamento parecido abaixo. Se for outra compra, informe o motivo e grave. Se for a mesma, cancele.'
        : 'Confira o lançamento parecido. Escolha "é outra compra" (entra no estoque) ou "é a mesma compra" (o item fica retido para conciliação, sem apagar a entrada manual).'
      return ctx.tipo === 'manual'
        ? 'Se for outra compra, escreva o motivo e envie para conferência: a entrada fica retida (não entra no estoque) até quem tem a permissão "liberar entrada com suspeita de duplicidade" decidir.'
        : 'Peça a quem tem a permissão "liberar entrada com suspeita de duplicidade" nesta loja para processar a nota. A nota continua em "Para processar".'
    case 'R1C_COMPROVADA':
      return ctx.tipo === 'manual'
        ? 'Não lance de novo. Se a nota ainda não entrou, receba pela nota (Monitor / Receber NF-e).'
        : 'Esta nota não pode entrar enquanto a administração não resolver a entrada que já existe (estorno ou conciliação).'
    case 'R1C_PARCIAL':
      return 'A nota já entrou com quantidade diferente. Não lance de novo: a administração faz a conciliação.'
    case 'R1C_SEM_PERMISSAO':
      return 'Peça a quem tem a permissão "liberar entrada com suspeita de duplicidade" nesta loja (Configurações › Usuários).'
    case 'R1C_DECISAO_INVALIDA':
      return 'Revise a decisão e o motivo (mínimo 15 caracteres) e tente de novo.'
    case 'R1C_JA_DECIDIDA':
      return 'Nada a fazer: a decisão já foi tomada.'
    case 'R1C_ERRO':
    case 'R1C_NOTA_ERRO':
      return 'Tente de novo. Se repetir, avise o suporte — a falha ficou registrada.'
    default:
      return 'Revise os dados e tente de novo.'
  }
}

export const TXT_STATUS: Record<R1cStatus, { titulo: string; cor: string; fundo: string; borda: string }> = {
  gravada:  { titulo: 'Gravada — entrou no estoque', cor: '#166534', fundo: '#f0fdf4', borda: '#bbf7d0' },
  recusada: { titulo: 'Recusada — nada foi gravado', cor: '#991b1b', fundo: '#fef2f2', borda: '#fecaca' },
  retida:   { titulo: 'Retida — não entrou no estoque', cor: '#92400e', fundo: '#fffbeb', borda: '#fcd34d' },
}

// par encontrado pelo banco (r1c_conferir_entradas)
export type R1cPar = { referencia_entrada_id: string; ref_tipo?: string; ref_quantidade?: number; ref_custo?: number; ref_data?: string; regra?: string }
export type R1cConferencia = { indice: number; classe?: string | null; regra?: string; pares: R1cPar[]; pode_decidir?: boolean; ja_decidido?: boolean; modo?: string }

export const MIN_JUST = 15
export const justOk = (s: string) => s.trim().length >= MIN_JUST
