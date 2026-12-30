import { test, expect } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// Fuso nas telas: abre cada tela corrigida (robô, tenant de Testes, só leitura) e confere os filtros de data
// que ela manda ao banco. Regra: dia de Manaus = início 04:00Z inclusivo (gte) e início do dia seguinte EXCLUSIVO (lt).
// Falha se aparecer o corte antigo (T23:59:59 / T00:00:00 sem fuso / −03:00).
test.skip(!temCredenciais, 'sem credenciais E2E')

const TELAS: [string, string, string?][] = [
  ['Estoque', 'Inventário', 'Lançamentos'],
  ['Estoque', 'Saldo de Estoque', 'Consultas'],
  ['Estoque', 'Movimentação', 'Consultas'],
  ['Estoque', 'Histórico de Entradas', 'Relatórios'],
  ['Estoque', 'Histórico de Custos', 'Relatórios'],
  ['Estoque', 'Curva ABC', 'Análises'],
  ['Estoque', 'Inflação', 'Análises'],
  ['Estoque', 'Exceções de Estoque', 'Auditoria'],
  ['Compras', 'Compras por Fornecedor'],
  ['Fiscal', 'Entradas Processadas'],
  ['Fiscal', 'Auditoria de Conversão'],
  ['Gestão', 'Demonstrativo', 'DRE de Compras'],
  ['Gestão', 'Orçamento', 'DRE de Compras'],
  ['Gestão', 'Impacto na Margem'],
  ['Gestão', 'CMV Teórico × Real'],
  ['Produção', 'Monitor de Produção', 'Planejar'],
]
const CAMPO = /^(criado_em|created_at|data|processada_em|data_emissao)$/

test('telas usam o dia de Manaus nos filtros de data', async ({ page }) => {
  test.setTimeout(600000)
  await login(page)
  const relatorio: string[] = []
  const erros: string[] = []
  for (const [mod, tela, grupo] of TELAS) {
    const vistos: string[] = []
    const onReq = (r: { url(): string }) => {
      const u = r.url(); if (!u.includes('/rest/v1/')) return
      const q = new URL(u).searchParams
      for (const [k, v] of q.entries()) {
        if (!CAMPO.test(k)) continue
        const m = v.match(/^(gte|gt|lt|lte)\.(.+)$/); if (!m) continue
        const [, op, val] = m
        const tab = new URL(u).pathname.split('/').pop()
        vistos.push(`${tab}.${k} ${op} ${val}`)
        if (k === 'data_emissao') { if (!/-03:00$/.test(val)) erros.push(`${tela}: emissão da NF-e deve manter o corte antigo (−03:00) ${val}`); continue }   // data fiscal do documento
        if (/T23:59:59|-03:00/.test(val) || (/T00:00:00$/.test(val))) erros.push(`${tela}: corte antigo ${tab}.${k} ${op} ${val}`)
        if (/T\d\d:/.test(val) && !/T04:00:00(\.000)?Z$/.test(val) && !/^\d{4}-\d\d-\d\d$/.test(val)) erros.push(`${tela}: limite fora do dia de Manaus ${tab}.${k} ${op} ${val}`)
        if (op === 'lte' && /T\d\d:/.test(val)) erros.push(`${tela}: fim inclusivo (lte) ${tab}.${k} ${val}`)
      }
    }
    page.on('request', onReq)
    try {
      await abrirTela(page, mod, tela, grupo)
      await page.waitForTimeout(2500)
      const btn = page.getByRole('button', { name: /^(Buscar|Aplicar|Filtrar|Gerar|Consultar)$/ }).first()
      if (await btn.isVisible().catch(() => false)) { await btn.click().catch(() => {}); await page.waitForTimeout(2500) }
      await expect(page.getByText('Você não tem permissão')).toHaveCount(0)
    } catch (e) {
      vistos.push('NÃO ABRIU: ' + String(e).slice(0, 120))
    }
    page.off('request', onReq)
    relatorio.push(`${tela}: ${[...new Set(vistos)].join(' | ') || 'sem filtro de data na carga inicial'}`)
  }
  console.log('RELATORIO_FUSO\n' + relatorio.join('\n'))
  if (erros.length) console.log('ERROS_FUSO\n' + [...new Set(erros)].join('\n'))
  expect([...new Set(erros)]).toEqual([])
})
