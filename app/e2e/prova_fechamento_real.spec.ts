import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// PROVA REAL indicadores × fechamento (SÓ tenant de Testes, loja "Loja Teste 3 (Prova Fechamento)").
// ⚠ GRAVA no Testes: fecha 11/2026 (versão 1), reabre e fecha de novo (versão 2) pelo app, com o robô.
// Pré-requisito: sql_avulso/prova_fechamento_testes_setup.sql rodado (marco + mês pronto + permissão só nesta loja).
// Em cada passo confere tela × banco: CMV Teórico × Real (Real oficial/provisório) e Fechamento de Custo.
const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const LOJA = 'Loja Teste 3 (Prova Fechamento)'
const COMP = '2026-11'
let sb: SupabaseClient
let lojaId = ''

const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

async function versoes() {
  const { data, error } = await sb.from('fechamento_versoes').select('id,numero,status,cmv,faturamento').eq('loja_id', lojaId).eq('competencia', COMP).order('numero')
  if (error) throw error
  return data as { id: string; numero: number; status: string; cmv: number; faturamento: number }[]
}

async function escolheLoja(page: Page, nome: string) {
  await page.locator('button.tb2-unit[title="Unidade operacional"]').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: nome }).first().click()
}

async function cmvNovembro(page: Page) {
  await abrirTela(page, 'Gestão', 'CMV Teórico × Real')
  await expect(page.locator('[data-cmv-real]')).toBeVisible({ timeout: 20_000 })
  await page.locator('.ds-field').filter({ hasText: /^De/ }).locator('input').fill(`${COMP}-01`)
  await page.locator('.ds-field').filter({ hasText: /^Até/ }).locator('input').fill(`${COMP}-30`)
}

// Fechamento de Custo em 11/2026: só a aba VISÍVEL e só a linha da loja de prova (as abas ficam montadas por trás)
async function linhaFechamentoNovembro(page: Page) {
  await abrirTela(page, 'Gestão', 'Fechamento de Custo')
  const tela = page.locator('.est-screen:visible')
  await tela.locator('.ds-field').filter({ hasText: 'Mês' }).locator('select').selectOption('11')
  await tela.locator('.ds-field').filter({ hasText: 'Ano' }).locator('select').selectOption('2026')
  const linha = tela.locator('tbody tr').filter({ hasText: LOJA })
  await expect(linha).toHaveCount(1, { timeout: 20_000 })
  return linha
}

test.describe.serial('prova real: fechamento × indicadores (Testes)', () => {
  test.skip(!temCredenciais || !process.env.PROVA_FECH, 'rodar só com PROVA_FECH=1 e credenciais')

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data } = await sb.from('lojas').select('id').eq('nome', LOJA).single()
    lojaId = (data as { id: string }).id
  })

  test('1 · fechar (versão 1) → telas mostram o oficial igual ao banco', async ({ page }) => {
    // retomável: se a versão 1 já foi gravada numa rodada anterior, segue dela (não fecha de novo)
    if ((await versoes()).length === 0) {
      const { data, error } = await sb.rpc('fechamento_fechar', { p: { loja_id: lojaId, competencia: COMP, ciencia_alertas: true, motivo: 'PROVA_FECH versão 1' } })
      expect(error, error?.message).toBeNull()
      expect(Number((data as { cmv: number }).cmv)).toBeCloseTo(164.8, 2)
    }
    const vs = await versoes()
    expect(Number(vs[0].cmv)).toBeCloseTo(164.8, 2)
    expect(vs.map((v) => `${v.numero}:${v.status}`)).toEqual(['1:vigente'])
    const cmv = Number(vs[0].cmv)

    await login(page)
    await escolheLoja(page, LOJA)
    await cmvNovembro(page)
    const real = page.locator('[data-cmv-real]')
    await expect(real).toHaveAttribute('data-cmv-real', 'oficial', { timeout: 20_000 })
    await expect(real).toContainText(brl(cmv))
    await expect(page.locator('[data-cmv-fonte]')).toContainText('fechamento oficial de 11/2026')
    await expect(page.locator('[data-cmv-fonte]')).toContainText('versão vigente 1')
    await expect(page.locator('[data-aviso-linhas]')).toContainText('não são o detalhamento do CMV oficial')
    await page.screenshot({ path: 'e2e-evidencias/prova/1-cmv-oficial-v1.png' })

    const linha = await linhaFechamentoNovembro(page)
    await expect(linha.locator('.c-cmv')).toContainText(brl(cmv), { timeout: 20_000 })
    await page.screenshot({ path: 'e2e-evidencias/prova/2-fechamento-v1.png' })

    await cmvNovembro(page)
    await escolheLoja(page, 'Todas as lojas')   // troca no seletor GERAL (o Fechamento tem filtro de loja próprio)
    await expect(page.locator('[data-cmv-real]')).toHaveAttribute('data-cmv-real', 'parcial', { timeout: 20_000 })
    await expect(page.locator('[data-cmv-fonte]')).toContainText('fechado em 1 de 3 lojas')
    await page.screenshot({ path: 'e2e-evidencias/prova/3-todas-parcial.png' })
  })

  test('2 · reabrir → versão em revisão, telas voltam a provisório', async ({ page }) => {
    const { error } = await sb.rpc('fechamento_reabrir', { p: { loja_id: lojaId, competencia: COMP, motivo: 'PROVA_FECH reabertura para gerar a versão 2' } })
    expect(error, error?.message).toBeNull()
    const vs = await versoes()
    expect(vs.some((v) => v.status === 'vigente')).toBe(false)

    await login(page)
    await escolheLoja(page, LOJA)
    await cmvNovembro(page)
    await expect(page.locator('[data-cmv-real]')).toHaveAttribute('data-cmv-real', 'provisorio', { timeout: 20_000 })
    await expect(page.locator('[data-cmv-real]')).toContainText('CMV Real (provisório)')
    await page.screenshot({ path: 'e2e-evidencias/prova/4-reaberto-provisorio.png' })
  })

  test('3 · fechar de novo (versão 2) → telas seguem a nova versão vigente', async ({ page }) => {
    const { error } = await sb.rpc('fechamento_fechar', { p: { loja_id: lojaId, competencia: COMP, ciencia_alertas: true, motivo: 'PROVA_FECH versão 2' } })
    expect(error, error?.message).toBeNull()
    const vs = await versoes()
    const vig = vs.filter((v) => v.status === 'vigente')
    expect(vig).toHaveLength(1)
    expect(vig[0].numero).toBe(2)
    expect(vs.find((v) => v.numero === 1)?.status).toBe('substituida')

    await login(page)
    await escolheLoja(page, LOJA)
    await cmvNovembro(page)
    const real = page.locator('[data-cmv-real]')
    await expect(real).toHaveAttribute('data-cmv-real', 'oficial', { timeout: 20_000 })
    await expect(real).toContainText(brl(Number(vig[0].cmv)))
    await expect(page.locator('[data-cmv-fonte]')).toContainText('versão vigente 2')
    await page.screenshot({ path: 'e2e-evidencias/prova/5-cmv-oficial-v2.png' })
  })

  test('4 · Fechamento de Custo (11/2026) mostra a versão vigente igual ao banco — só leitura', async ({ page }) => {
    const vig = (await versoes()).filter((v) => v.status === 'vigente')
    expect(vig).toHaveLength(1)
    await login(page)
    const linha = await linhaFechamentoNovembro(page)
    await expect(linha.locator('.c-cmv')).toContainText(brl(Number(vig[0].cmv)), { timeout: 20_000 })
    await expect(linha).toContainText('130,00')
    await expect(linha).toContainText('240,00')
    await expect(linha).toContainText('205,20')
    await page.screenshot({ path: 'e2e-evidencias/prova/6-fechamento-v2.png' })
  })
})
