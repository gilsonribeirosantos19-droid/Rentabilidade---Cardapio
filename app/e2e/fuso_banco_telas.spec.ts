import { test, expect } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// Pós-instalação do fuso no banco (DRE Demonstrativo + análise do inventário), robô no tenant de Testes, só leitura.
// DRE: abre a tela e confere a chamada dre_compras_mensal (200, sem erro).
// Inventário: simulação do encerramento (p_dry_run = true, não grava) de um inventário ativo do Testes.
test.skip(!temCredenciais, 'sem credenciais E2E')

test('DRE Demonstrativo e simulação do inventário funcionam após o fuso no banco', async ({ page }) => {
  test.setTimeout(240000)
  await login(page)
  const dre: number[] = []
  page.on('response', (r) => { if (r.url().includes('/rpc/dre_compras_mensal')) dre.push(r.status()) })
  await abrirTela(page, 'Gestão', 'Demonstrativo', 'DRE de Compras')
  await expect.poll(() => dre.length, { timeout: 30000 }).toBeGreaterThan(0)
  await page.waitForTimeout(1500)
  console.log('DRE_STATUS ' + dre.join(','))
  expect(dre.every((s) => s === 200)).toBe(true)
  await expect(page.getByText(/^Erro/)).toHaveCount(0)

  const sim: number[] = []
  page.on('response', (x) => { if (x.url().includes('/rpc/encerrar_inventario')) sim.push(x.status()) })
  await abrirTela(page, 'Estoque', 'Inventário', 'Lançamentos')
  const btn = page.locator('tbody tr button[title="Ver / contar"]').first()
  await expect(btn).toBeVisible({ timeout: 20000 })
  await btn.click()
  await page.getByRole('button', { name: /Encerrar e ajustar estoque/ }).click()
  const modal = page.locator('.modal').filter({ hasText: 'Encerrar inventário' })
  await expect(modal).toBeVisible({ timeout: 30000 })
  console.log('SIM_STATUS ' + sim.join(',') + ' · ' + (await modal.locator('h2').first().innerText()))
  expect(sim.length > 0 && sim.every((st) => st === 200)).toBe(true)
  await page.screenshot({ path: 'e2e-evidencias/fuso/inventario_simulacao.png', fullPage: true })
})
