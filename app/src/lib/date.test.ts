// Testes dos helpers de data (date.ts). Datas erradas aqui = movimento caindo no dia errado,
// filtro de período cortando evento, etc. Testo só as funções 100% determinísticas (que não
// dependem do relógio nem do fuso ao comparar). Nomes em PT (relatório legível).

import { describe, it, expect } from 'vitest'
import { isoD, fmtDia, fmtDH, hojeStr, diaLocal, inicioDiaUtc, fimDiaUtc, inicioDiaSeguinteUtc, instante, ateODia } from './date'

describe('isoD (Date → YYYY-MM-DD no fuso local)', () => {
  it('monta a data local com mês e dia preenchidos (05/01/2026)', () => {
    // mês 0 = janeiro; construído e lido em componentes locais → sem efeito de fuso
    expect(isoD(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
  it('preenche o zero à esquerda (março, dia 9 → 2026-03-09)', () => {
    expect(isoD(new Date(2026, 2, 9))).toBe('2026-03-09')
  })
  it('último dia do ano (31/12/2026)', () => {
    expect(isoD(new Date(2026, 11, 31))).toBe('2026-12-31')
  })
})

describe('fmtDia (YYYY-MM-DD → DD/MM/YYYY)', () => {
  it('inverte a data para o formato brasileiro', () => {
    expect(fmtDia('2026-01-05')).toBe('05/01/2026')
  })
})

describe('fmtDH (ISO → DD/MM/YYYY HH:mm; vazio → travessão)', () => {
  it('vazio/undefined vira travessão', () => {
    expect(fmtDH('')).toBe('—')
    expect(fmtDH(undefined)).toBe('—')
  })
  it('data válida contém dia, mês e ano', () => {
    const s = fmtDH('2026-01-05T14:30:00')
    expect(s).toContain('05')
    expect(s).toContain('01')
    expect(s).toContain('2026')
  })
})

describe('hojeStr (hoje como YYYY-MM-DD)', () => {
  it('devolve no formato YYYY-MM-DD', () => {
    expect(hojeStr()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('diaLocal (timestamp do banco → dia de Manaus; filtro por período)', () => {
  it('data pura volta igual (não desloca para o dia anterior)', () => { expect(diaLocal('2026-12-01')).toBe('2026-12-01') })
  it('vazio → texto vazio', () => { expect(diaLocal(null)).toBe(''); expect(diaLocal('')).toBe('') })
  it('08:00 de Manaus (12:00 UTC) é o próprio dia', () => { expect(diaLocal('2026-12-31T12:00:00+00:00')).toBe('2026-12-31') })
  it('20:00 de Manaus (00:00 UTC do dia seguinte) continua no dia de Manaus', () => { expect(diaLocal('2027-01-01T00:00:00+00:00')).toBe('2026-12-31') })
  it('23:59:59,999999 de Manaus ainda é 31/12', () => { expect(diaLocal('2027-01-01T03:59:59.999999+00:00')).toBe('2026-12-31') })
  it('00:00 em ponto de Manaus já é 01/01 (virada do ano)', () => { expect(diaLocal('2027-01-01T04:00:00+00:00')).toBe('2027-01-01') })
  it('virada do mês: 30/11 23:30 de Manaus fica em novembro', () => { expect(diaLocal('2026-12-01T03:30:00+00:00')).toBe('2026-11-30') })
  it('texto com fuso -04:00 é lido no fuso dele', () => { expect(diaLocal('2026-12-31T23:30:00-04:00')).toBe('2026-12-31') })
})

describe('inicioDiaUtc / inicioDiaSeguinteUtc (limites do dia de Manaus em UTC; fim exclusivo)', () => {
  it('31/12 de Manaus = [31/12 04:00 UTC, 01/01 04:00 UTC)', () => {
    expect(inicioDiaUtc('2026-12-31')).toBe('2026-12-31T04:00:00.000Z')
    expect(inicioDiaSeguinteUtc('2026-12-31')).toBe('2027-01-01T04:00:00.000Z')
  })
  it('virada do mês (30/11 → 01/12) e ano bissexto não confundem', () => {
    expect(inicioDiaSeguinteUtc('2026-11-30')).toBe('2026-12-01T04:00:00.000Z')
    expect(inicioDiaSeguinteUtc('2028-02-28')).toBe('2028-02-29T04:00:00.000Z')
  })
  it('fimDiaUtc = 1 ms antes do dia seguinte (compatibilidade)', () => {
    expect(Date.parse(inicioDiaSeguinteUtc('2026-12-27')) - Date.parse(fimDiaUtc('2026-12-27'))).toBe(1)
  })
})

describe('ateODia (movimento até o fim do dia D de Manaus, exclusivo)', () => {
  it('20:00, 23:59:59,999999 entram; 00:00 do dia seguinte não', () => {
    expect(ateODia('2027-01-01T00:00:00+00:00', '2026-12-31')).toBe(true)
    expect(ateODia('2027-01-01T03:59:59.999999+00:00', '2026-12-31')).toBe(true)
    expect(ateODia('2027-01-01T04:00:00+00:00', '2026-12-31')).toBe(false)
  })
  it('instante: data pura = início do dia de Manaus; texto sem fuso = UTC', () => {
    expect(instante('2026-12-31')).toBe(Date.parse('2026-12-31T04:00:00Z'))
    expect(instante('2026-12-31T12:00:00')).toBe(Date.parse('2026-12-31T12:00:00Z'))
  })
})
