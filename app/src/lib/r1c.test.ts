import { describe, it, expect } from 'vitest'
import { interpretarEntrada, proximoPasso, justOk } from './r1c'

describe('R1c — interpretarEntrada', () => {
  it('entrada gravada (observação ou ativo sem achado)', () => {
    expect(interpretarEntrada({ ok: true, entrada_id: 'e1', saldo: 10 })).toEqual({ status: 'gravada', entradaId: 'e1' })
  })
  it('recusa devolvida pelo banco: mantém código e mensagem', () => {
    const r = interpretarEntrada({ ok: false, recusada: true, codigo: 'R1C_SUSPEITA', mensagem: 'Possível duplicidade', conferencia_id: 'c1' })
    expect(r).toEqual({ status: 'recusada', codigo: 'R1C_SUSPEITA', mensagem: 'Possível duplicidade', conferenciaId: 'c1' })
  })
  it('entrada retida (esclarecimento sem permissão)', () => {
    const r = interpretarEntrada({ ok: true, retida: true, pendencia_id: 'p1', conciliacao: false, mensagem: 'Entrada retida' })
    expect(r.status).toBe('retida'); expect(r.pendenciaId).toBe('p1'); expect(r.conciliacao).toBe(false)
  })
  it('reenvio da mesma operação segue o resultado ORIGINAL (não grava de novo)', () => {
    expect(interpretarEntrada({ ok: true, duplicada: true, resultado_original: { ok: true, entrada_id: 'e9' } })).toEqual({ status: 'gravada', entradaId: 'e9' })
    expect(interpretarEntrada({ ok: true, duplicada: true, resultado_original: { ok: false, recusada: true, codigo: 'R1C_SUSPEITA', mensagem: 'x' } }).status).toBe('recusada')
  })
  it('resposta vazia (versão antiga da função) = gravada, como sempre foi', () => {
    expect(interpretarEntrada(null).status).toBe('gravada')
  })
})

describe('R1c — próximo passo e justificativa', () => {
  it('suspeita sem permissão na entrada manual orienta enviar para conferência', () => {
    expect(proximoPasso('R1C_SUSPEITA', { tipo: 'manual', podeDecidir: false })).toMatch(/envie para conferência/)
  })
  it('comprovada na manual orienta receber pela nota', () => {
    expect(proximoPasso('R1C_COMPROVADA', { tipo: 'manual', podeDecidir: true })).toMatch(/receba pela nota/)
  })
  it('justificativa mínima de 15 caracteres', () => {
    expect(justOk('curto')).toBe(false); expect(justOk('Compra avulsa no mercado')).toBe(true)
  })
})
