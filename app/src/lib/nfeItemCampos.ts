// R1 · captura dos dados do item da NF-e que antes eram descartados (2026-12-11).
// Unidade/quantidade/valor TRIBUTÁVEL, código de barras (GTIN), NCM, CFOP, CEST + o item ORIGINAL inteiro
// (dados_origem). Base para identificar embalagens nas próximas fases (R2+). Aqui NADA muda no recebimento:
//  · todos os campos são OPCIONAIS — nota sem algum deles entra igual (vira null);
//  · nunca lança erro (dado estranho → null), para a R1 jamais impedir a importação de uma nota;
//  · o original fica guardado sem tratamento em dados_origem (preserva tudo, inclusive impostos por item).
// Duas origens: JSON da Focus (webhook) e XML (importação manual). As colunas são as mesmas.

export type CamposR1 = {
  unidade_tributavel: string | null
  quantidade_tributavel: number | null
  valor_unitario_tributavel: number | null
  gtin_comercial: string | null
  gtin_tributavel: string | null
  ncm: string | null
  cfop: string | null
  cest: string | null
  dados_origem: Record<string, unknown> | null
}

// <r1-campos-focus> — bloco IDÊNTICO em app/src/lib/nfeItemCampos.ts e supabase/functions/nfe-webhook/index.ts (teste nfeItemCampos.test.ts confere)
function r1Txt(v: unknown): string | null { const s = v == null ? '' : String(v).trim(); return s ? s : null }
function r1Num(v: unknown): number | null { const s = r1Txt(v); if (s == null) return null; const n = Number(s.replace(',', '.')); return Number.isFinite(n) ? n : null }
// GTIN válido = 8/12/13/14 dígitos e não só zeros; "SEM GTIN" ou lixo → null (o texto original fica em dados_origem)
function r1Gtin(v: unknown): string | null { const d = (r1Txt(v) || '').replace(/\D/g, ''); return [8, 12, 13, 14].includes(d.length) && !/^0+$/.test(d) ? d : null }
function camposR1Focus(item: any) {
  try {
    return {
      unidade_tributavel: r1Txt(item?.unidade_tributavel)?.toUpperCase() ?? null,
      quantidade_tributavel: r1Num(item?.quantidade_tributavel),
      valor_unitario_tributavel: r1Num(item?.valor_unitario_tributavel),
      gtin_comercial: r1Gtin(item?.codigo_barras_comercial),
      gtin_tributavel: r1Gtin(item?.codigo_barras_tributavel),
      ncm: r1Txt(item?.codigo_ncm),
      cfop: r1Txt(item?.cfop),
      cest: r1Txt(item?.cest),
      dados_origem: item && typeof item === 'object' ? { fonte: 'focus', item } : null,
    }
  } catch {
    return { unidade_tributavel: null, quantidade_tributavel: null, valor_unitario_tributavel: null, gtin_comercial: null, gtin_tributavel: null, ncm: null, cfop: null, cest: null, dados_origem: null }
  }
}
// </r1-campos-focus>

// XML (importação manual): lê as tags do <prod> do <det> e guarda o <det> inteiro como veio.
const ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }
function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${tag}>([^<]*)</(?:[\\w-]+:)?${tag}>`).exec(xml)
  return m ? r1Txt(m[1].replace(/&(amp|lt|gt|quot|apos);/g, (e) => ENT[e])) : null
}
function camposR1Xml(detXml: string): CamposR1 {
  try {
    const prod = /<(?:[\w-]+:)?prod>([\s\S]*?)<\/(?:[\w-]+:)?prod>/.exec(detXml || '')?.[1] || ''
    return {
      unidade_tributavel: xmlTag(prod, 'uTrib')?.toUpperCase() ?? null,
      quantidade_tributavel: r1Num(xmlTag(prod, 'qTrib')),
      valor_unitario_tributavel: r1Num(xmlTag(prod, 'vUnTrib')),
      gtin_comercial: r1Gtin(xmlTag(prod, 'cEAN')),
      gtin_tributavel: r1Gtin(xmlTag(prod, 'cEANTrib')),
      ncm: xmlTag(prod, 'NCM'),
      cfop: xmlTag(prod, 'CFOP'),
      cest: xmlTag(prod, 'CEST'),
      dados_origem: detXml ? { fonte: 'xml', det_xml: detXml } : null,
    }
  } catch {
    return { unidade_tributavel: null, quantidade_tributavel: null, valor_unitario_tributavel: null, gtin_comercial: null, gtin_tributavel: null, ncm: null, cfop: null, cest: null, dados_origem: null }
  }
}

export { camposR1Focus, camposR1Xml }
