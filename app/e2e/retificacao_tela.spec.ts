import { test, expect } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// E2.8 p2 · Tela "Retificação de Lançamentos" (SÓ tenant de Testes, SEM gravar nada).
// O robô é administrador do Testes mas NÃO tem a permissão especial "Retificar lançamentos":
//  1. a tela abre, lista os lançamentos do item e marca o errado;
//  2. "Simular" chama o banco e mostra o efeito (ou os bloqueios) sem gravar;
//  3. se a simulação passar, "Confirmar" é RECUSADO pelo banco por falta da permissão especial.
const LOJA = 'Loja Teste 2 (Filial)'
const ITEM = 'Abacate'

test.skip(!temCredenciais, 'sem credenciais E2E')

test('retificação: lista, simula e recusa sem a permissão especial', async ({ page }) => {
  await login(page)
  await abrirTela(page, 'Estoque', 'Retificação de Lançamentos', 'Ajustes')
  await expect(page.locator('.rt-aviso').first()).toBeVisible()

  const escolher = async (ph: string, nome: string) => {
    await page.locator('.ass-btn').filter({ hasText: ph }).first().click()
    await page.locator('.ass-q').fill(nome)
    await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
  }
  await escolher('Selecione a loja', LOJA)
  await escolher('Selecione um insumo', ITEM)

  const linha = page.locator('.cm-grid tbody tr').filter({ hasText: 'Entrada manual' }).filter({ has: page.locator('input[type=checkbox]:not([disabled])') }).first()
  await expect(linha).toBeVisible()
  await linha.locator('input[type=checkbox]').check()
  const custo = linha.locator('td').nth(7).locator('input')
  await custo.fill('1,23')
  await custo.blur()
  await page.screenshot({ path: 'e2e-evidencias/retificacao/1_marcado.png', fullPage: true })

  await page.getByRole('button', { name: 'Simular' }).click()
  await expect(page.getByText('Efeito simulado').or(page.locator('.rt-aviso.err'))).toBeVisible({ timeout: 20000 })
  await page.screenshot({ path: 'e2e-evidencias/retificacao/2_simulado.png', fullPage: true })
  const efeito = page.locator('.adj-card').filter({ hasText: 'Efeito simulado' })
  if (await efeito.count()) await efeito.screenshot({ path: 'e2e-evidencias/retificacao/2b_efeito.png' })

  if (await page.locator('.rt-tag.ok').count()) {
    await page.getByPlaceholder(/O que estava errado/).fill('TESTE_TELA motivo da retificação de teste')
    await page.getByRole('button', { name: 'Confirmar retificação' }).click()
    await expect(page.getByText(/permissão especial "Retificar lançamentos"/).first()).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: 'e2e-evidencias/retificacao/3_recusado.png', fullPage: true })
  }
})
