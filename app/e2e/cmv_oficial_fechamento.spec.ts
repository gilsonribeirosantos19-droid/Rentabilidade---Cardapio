import { test, expect, type Page } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// Indicadores × fechamento (regra 26/12): mês FECHADO → o "Real" do CMV Teórico × Real é o CMV da versão VIGENTE;
// mês aberto ou parcialmente fechado → "provisório". SÓ LEITURA: a resposta de fechamento_versoes é simulada no
// navegador (nada é gravado no banco). Roda no tenant de Testes (robô), "Todas as lojas" = Loja Teste 1 + 2.
const L1 = '4f0f604a-b378-438f-a058-e9d67db48fe0'
const L2 = 'd6b18dee-f53a-449f-994e-55cf048f105e'
const L3 = 'c12f5e39-7196-4bc6-8a49-88bce9334a7d'   // Loja Teste 3 (Prova Fechamento) — tem 11/2026 fechado de verdade desde 26/12

const hoje = new Date()
const ant = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1)
const COMP = `${ant.getFullYear()}-${String(ant.getMonth() + 1).padStart(2, '0')}`
const MES = `${COMP.slice(5, 7)}/${COMP.slice(0, 4)}`

const versao = (loja_id: string, cmv: number, faturamento: number, numero = 1) =>
  ({ loja_id, competencia: COMP, numero, cmv, faturamento, consumo: 0, perdas: 0, compras: 0, fechado_em: new Date().toISOString() })

async function simularVigentes(page: Page, linhas: unknown[]) {
  await page.route('**/rest/v1/fechamento_versoes*', async (route) => {
    if (!route.request().url().includes('status=eq.vigente')) return route.continue()
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': `0-${Math.max(linhas.length - 1, 0)}/${linhas.length}` }, body: JSON.stringify(linhas) })
  })
}

async function abrirCmvMesAnterior(page: Page, periodo = 'Mês Anterior') {
  await login(page)
  await abrirTela(page, 'Gestão', 'CMV Teórico × Real')
  await expect(page.locator('[data-cmv-real]')).toBeVisible({ timeout: 20_000 })
  await page.locator('.ds-field').filter({ hasText: 'Período' }).locator('input, button').first().click()
  await page.getByText(periodo, { exact: true }).last().click()
}

test.describe('CMV oficial × fechamento vigente', () => {
  test.skip(!temCredenciais, 'sem credenciais E2E')

  test('mês fechado em todas as lojas → Real = soma das versões vigentes', async ({ page }) => {
    await simularVigentes(page, [versao(L1, 1234.56, 6000, 2), versao(L2, 765.44, 4000), versao(L3, 100, 0)])
    await abrirCmvMesAnterior(page)
    const real = page.locator('[data-cmv-real]')
    await expect(real).toHaveAttribute('data-cmv-real', 'oficial', { timeout: 20_000 })
    await expect(real).toContainText('CMV Real (oficial)')
    await expect(real).toContainText('2.100,00')
    await expect(page.locator('.kbar .it').filter({ hasText: 'Faturamento' })).toContainText('10.000,00')
    await expect(page.locator('[data-cmv-fonte]')).toContainText(`fechamento oficial de ${MES}`)
    await page.screenshot({ path: 'e2e-evidencias/cmv/1-oficial.png', fullPage: false })
  })

  test('mês fechado só em parte das lojas → continua provisório, sem somar meio oficial', async ({ page }) => {
    await simularVigentes(page, [versao(L1, 1234.56, 6000)])
    await abrirCmvMesAnterior(page)
    await expect(page.locator('[data-cmv-real]')).toHaveAttribute('data-cmv-real', 'parcial', { timeout: 20_000 })
    await expect(page.locator('[data-cmv-real]')).toContainText('CMV Real (provisório)')
    await expect(page.locator('[data-cmv-fonte]')).toContainText(`${MES} fechado em 1 de 3 lojas`)
    await expect(page.locator('[data-cmv-real]')).not.toContainText('1.234,56')
    await page.screenshot({ path: 'e2e-evidencias/cmv/2-parcial.png', fullPage: false })
  })

  test('sem fechamento (banco real do Testes, mês atual) → provisório; Visão geral rotula CMV do mês como provisório', async ({ page }) => {
    await abrirCmvMesAnterior(page, 'Mês Atual')
    await expect(page.locator('[data-cmv-real]')).toHaveAttribute('data-cmv-real', 'provisorio', { timeout: 20_000 })
    await expect(page.locator('[data-cmv-real]')).toContainText('CMV Real (provisório)')
    await page.screenshot({ path: 'e2e-evidencias/cmv/3-provisorio.png', fullPage: false })
    await page.locator('.modbar .mod').filter({ hasText: 'Visão geral' }).first().click()
    await expect(page.getByText('CMV do mês (provisório)')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('Compras MP (R$)')).toBeVisible()
    await expect(page.getByText('CMV prov.')).toBeVisible()
    await expect(page.locator('.inc2-unid tbody')).toContainText('Loja Teste', { timeout: 20_000 })   // espera as lojas carregarem antes da foto
    await page.screenshot({ path: 'e2e-evidencias/cmv/4-visao-geral.png', fullPage: false })
  })
})
