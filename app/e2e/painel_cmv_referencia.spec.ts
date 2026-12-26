import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// CMV MANUAL da TV com mês de referência (dono 26/12). SÓ tenant de Testes, Loja Teste 2.
// ⚠ GRAVA no Testes: os indicadores da Loja Teste 2 (painel_indicadores). Confere: recusa sem mês,
// salvamento com mês, e a TV (painel.html → função dynamic-processor) mostrando "MANUAL · ref. 11/2026 · digitado".
const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const L1 = 'd6b18dee-f53a-449f-994e-55cf048f105e'   // Loja Teste 2 (sem CMV gravado: o mês começa vazio)
let sb: SupabaseClient

async function cmvRow() {
  const { data } = await sb.from('painel_indicadores').select('valor,meta,referencia,atualizado_em').eq('loja_id', L1).eq('indicador', 'cmv').maybeSingle()
  return data as { valor: number | null; meta: number | null; referencia: string | null; atualizado_em: string } | null
}

test.describe.serial('CMV manual da TV com mês de referência (Testes)', () => {
  test.skip(!temCredenciais || !process.env.PAINEL_E2E, 'rodar só com PAINEL_E2E=1 e credenciais')

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
  })

  test('Portal: sem mês é recusado; com mês salva; TV mostra manual + referência + digitado', async ({ page }) => {
    const antes = await cmvRow()
    await login(page)
    await page.goto('/portal-lojas')
    await page.locator('.p-navitem').filter({ hasText: 'Operações' }).first().click()
    await page.locator('.p-navitem').filter({ hasText: 'Indicadores' }).first().click()
    const carregou = page.waitForResponse((r) => r.url().includes('/rest/v1/painel_indicadores') && r.url().includes(L1) && r.request().method() === 'GET')
    await page.locator('select.p-top-loja').selectOption(L1)
    await carregou                       // espera a tela carregar os indicadores da loja antes de digitar
    await page.waitForTimeout(500)
    const linha = page.locator('tr').filter({ hasText: '% do mês' })
    await expect(linha).toBeVisible({ timeout: 20_000 })

    // 1) recusa: CMV preenchido e mês apagado
    await linha.locator('input.p-field:not([type="month"])').first().fill('31,5')
    await expect(linha.locator('input[type="month"]')).toHaveValue('')   // nunca pré-preenchido
    await page.getByRole('button', { name: 'Salvar indicadores' }).click()
    await expect(page.locator('.p-toast')).toContainText('Informe o mês de referência do CMV', { timeout: 10_000 })
    const depoisRecusa = await cmvRow()
    expect(JSON.stringify(depoisRecusa)).toBe(JSON.stringify(antes))   // nada gravado
    await page.screenshot({ path: 'e2e-evidencias/painel/1-recusa-sem-mes.png' })

    // 2) salva com mês 11/2026
    await linha.locator('input[type="month"]').fill('2026-11')
    await page.getByRole('button', { name: 'Salvar indicadores' }).click()
    await expect(page.locator('.p-toast')).toContainText('Indicadores salvos', { timeout: 10_000 })
    const salvo = await cmvRow()
    expect(salvo?.referencia).toBe('2026-11')
    expect(Number(salvo?.valor)).toBe(31.5)
    await page.screenshot({ path: 'e2e-evidencias/painel/2-salvo-com-mes.png' })

    // 3) TV
    const { data: loja } = await sb.from('lojas').select('painel_chave').eq('id', L1).single()
    await page.goto(`/painel.html?loja=${L1}&chave=${encodeURIComponent((loja as { painel_chave: string }).painel_chave)}`)
    const card = page.locator('body')
    await expect(card).toContainText('ref. 11/2026', { timeout: 30_000 })
    await expect(card).toContainText('digitado')
    await expect(card).toContainText('31.5%')
    await page.screenshot({ path: 'e2e-evidencias/painel/3-tv-cmv-manual.png', fullPage: true })
  })
})
