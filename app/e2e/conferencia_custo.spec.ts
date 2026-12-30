import { test, expect } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// Painel Conferência de Custo (Fase 5) — só leitura. Abre a tela com o robô (tenant de Testes) e tira a evidência.
test.skip(!temCredenciais, 'sem credenciais E2E')

test('Conferência de Custo abre e mostra as noites por método', async ({ page }) => {
  await login(page)
  await abrirTela(page, 'Estoque', 'Conferência de Custo', 'Auditoria')
  await expect(page.getByText('Resultado da conferência noturna (00:30')).toBeVisible({ timeout: 20000 })
  await expect(page.getByText('Carregando…')).toHaveCount(0, { timeout: 30000 })
  await expect(page.getByRole('columnheader', { name: 'Reprodução' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Documentos' })).toBeVisible()
  await expect(page.getByText('Não foi possível carregar')).toHaveCount(0)
  await page.screenshot({ path: 'e2e-evidencias/conf/conferencia_custo.png', fullPage: true })
})
