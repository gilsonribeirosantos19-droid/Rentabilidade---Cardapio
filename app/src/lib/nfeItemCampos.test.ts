// R1 · captura dos campos novos do item da NF-e (Focus e XML). Nada aqui pode impedir a importação.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { camposR1Focus, camposR1Xml } from './nfeItemCampos'

// item no formato da Focus (valores vêm como texto)
const focusNori = {
  numero_item: '1', codigo_produto: '7891', descricao: 'ALGA NORI YAKI 50 FOLHAS',
  codigo_ncm: '12122100', cfop: '5102', cest: '1700100',
  unidade_comercial: 'PCT', quantidade_comercial: '10.0000', valor_unitario_comercial: '89.9000000000',
  unidade_tributavel: 'un', quantidade_tributavel: '500.0000', valor_unitario_tributavel: '1.7980000000',
  codigo_barras_comercial: '7896543210982', codigo_barras_tributavel: '17896543210989',
  valor_bruto: '899.00', icms_situacao_tributaria: '60',
}

describe('camposR1Focus (webhook)', () => {
  it('Nori: pacote de 50 folhas → unidade tributável UN, 500 un, GTIN e NCM capturados', () => {
    const c = camposR1Focus(focusNori)
    expect(c.unidade_tributavel).toBe('UN')
    expect(c.quantidade_tributavel).toBe(500)
    expect(c.valor_unitario_tributavel).toBeCloseTo(1.798, 6)
    expect(c.gtin_comercial).toBe('7896543210982')
    expect(c.gtin_tributavel).toBe('17896543210989')
    expect(c.ncm).toBe('12122100')
    expect(c.cfop).toBe('5102')
    expect(c.cest).toBe('1700100')
  })
  it('preserva o item ORIGINAL inteiro (inclusive campos de imposto que a R1 não usa)', () => {
    const c = camposR1Focus(focusNori)
    expect(c.dados_origem).toEqual({ fonte: 'focus', item: focusNori })
  })
  it('"SEM GTIN" (Morango/Shimeji de hortifruti) → GTIN vazio, sem erro', () => {
    const c = camposR1Focus({ descricao: 'MORANGO', codigo_barras_comercial: 'SEM GTIN', codigo_barras_tributavel: 'SEM GTIN', unidade_tributavel: 'KG', quantidade_tributavel: '2.5' })
    expect(c.gtin_comercial).toBeNull()
    expect(c.gtin_tributavel).toBeNull()
    expect(c.quantidade_tributavel).toBe(2.5)
  })
  it('nota SEM nenhum campo novo → tudo null, sem erro (não impede a importação)', () => {
    const c = camposR1Focus({ codigo_produto: 'X', descricao: 'ITEM ANTIGO', quantidade_comercial: '1', valor_unitario_comercial: '5' })
    expect([c.unidade_tributavel, c.quantidade_tributavel, c.valor_unitario_tributavel, c.gtin_comercial, c.gtin_tributavel, c.ncm, c.cfop, c.cest]).toEqual([null, null, null, null, null, null, null, null])
    expect(c.dados_origem).not.toBeNull()
  })
  it('dado estranho/ausente nunca lança erro', () => {
    expect(() => camposR1Focus(null)).not.toThrow()
    expect(() => camposR1Focus(undefined)).not.toThrow()
    expect(camposR1Focus(null).dados_origem).toBeNull()
    expect(camposR1Focus({ quantidade_tributavel: 'abc', codigo_barras_comercial: '0000000000000' }).quantidade_tributavel).toBeNull()
    expect(camposR1Focus({ codigo_barras_comercial: '0000000000000' }).gtin_comercial).toBeNull()
  })
})

// <det> no formato do XML da SEFAZ (como o XMLSerializer devolve, com o namespace)
const detCoca = `<det xmlns="http://www.portalfiscal.inf.br/nfe" nItem="2"><prod><cProd>1020</cProd><cEAN>7894900011517</cEAN><xProd>REFRI COCA-COLA LATA 350ML CX 12</xProd><NCM>22021000</NCM><CEST>0300700</CEST><CFOP>5405</CFOP><uCom>CX</uCom><qCom>20.0000</qCom><vUnCom>39.8100000000</vUnCom><vProd>796.20</vProd><cEANTrib>7894900011500</cEANTrib><uTrib>UN</uTrib><qTrib>240.0000</qTrib><vUnTrib>3.3175000000</vUnTrib><indTot>1</indTot></prod><imposto><ICMS><ICMS60><orig>0</orig><CST>60</CST></ICMS60></ICMS></imposto></det>`

describe('camposR1Xml (importação manual)', () => {
  it('bebida em caixa (CX 12): uTrib UN, 240 latas, GTIN da caixa e da lata, NCM/CFOP/CEST', () => {
    const c = camposR1Xml(detCoca)
    expect(c.unidade_tributavel).toBe('UN')
    expect(c.quantidade_tributavel).toBe(240)
    expect(c.valor_unitario_tributavel).toBeCloseTo(3.3175, 6)
    expect(c.gtin_comercial).toBe('7894900011517')
    expect(c.gtin_tributavel).toBe('7894900011500')
    expect(c.ncm).toBe('22021000')
    expect(c.cfop).toBe('5405')
    expect(c.cest).toBe('0300700')
  })
  it('preserva o <det> original inteiro (inclusive impostos)', () => {
    const c = camposR1Xml(detCoca)
    expect(c.dados_origem).toEqual({ fonte: 'xml', det_xml: detCoca })
  })
  it('XML com prefixo de namespace também é lido', () => {
    const c = camposR1Xml('<nfe:det nItem="1"><nfe:prod><nfe:uTrib>KG</nfe:uTrib><nfe:qTrib>1.0000</nfe:qTrib><nfe:NCM>11081200</nfe:NCM></nfe:prod></nfe:det>')
    expect(c.unidade_tributavel).toBe('KG')
    expect(c.ncm).toBe('11081200')
  })
  it('Amido de Milho sem CEST e "SEM GTIN" → campos ausentes ficam null', () => {
    const c = camposR1Xml('<det nItem="1"><prod><cProd>55</cProd><cEAN>SEM GTIN</cEAN><xProd>AMIDO DE MILHO MAIZENA 1KG</xProd><NCM>11081200</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>12</qCom><vUnCom>14.90</vUnCom><cEANTrib>SEM GTIN</cEANTrib><uTrib>UN</uTrib><qTrib>12</qTrib><vUnTrib>14.90</vUnTrib></prod></det>')
    expect(c.gtin_comercial).toBeNull()
    expect(c.cest).toBeNull()
    expect(c.ncm).toBe('11081200')
  })
  it('XML vazio/quebrado nunca lança erro', () => {
    expect(() => camposR1Xml('')).not.toThrow()
    expect(camposR1Xml('').dados_origem).toBeNull()
    expect(camposR1Xml('<det><prod><uTrib>').unidade_tributavel).toBeNull()
  })
})

describe('mesma regra no webhook e no app', () => {
  it('o bloco <r1-campos-focus> é IDÊNTICO nos dois arquivos (não pode divergir)', () => {
    const bloco = (f: string) => {
      const s = readFileSync(resolve(__dirname, f), 'utf8').split('\r\n').join('\n')
      const a = s.indexOf('// <r1-campos-focus>'), b = s.indexOf('// </r1-campos-focus>')
      expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a)
      return s.slice(a, b)
    }
    expect(bloco('../../../supabase/functions/nfe-webhook/index.ts')).toBe(bloco('./nfeItemCampos.ts'))
  })
})
