import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// INVENTÁRIO · unidade convertida depois da contagem — HOMOLOGAÇÃO DA TELA no tenant de TESTES.
// Usa o cenário TESTE_HOMOL criado pelo SQL sql_avulso/inv_unidade_homologacao_cenario.sql (2 itens cx → un, fator 10,
// contados na unidade antiga: A = 8 cx na Loja 1, B = 3 cx na Loja 2). ⚠ GRAVA no Testes (declarações, 1 saída de
// teste, encerramento do inventário A; o B é cancelado e os 2 itens inativados no fim). Só roda com UNID_E2E=1.

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const L1 = '4f0f604a-b378-438f-a058-e9d67db48fe0'
const L2 = 'd6b18dee-f53a-449f-994e-55cf048f105e'
const ligado = process.env.UNID_E2E === '1'
const SHOT = 'e2e-evidencias/unid/'
const P = process.env.UNID_PREFIX || 'TESTE_HOMOL2'   // prefixo do cenário (cada rodada usa um novo; o anterior fica inativo)

let sb: SupabaseClient
let nomes: Record<string, string> = {}
const c: Record<'A' | 'B', { ins: string; inv: string; loja: string; data: string }> = {
  A: { ins: '', inv: '', loja: L1, data: '' }, B: { ins: '', inv: '', loja: L2, data: '' },
}

const saldo = async (k: 'A' | 'B') => {
  const { data } = await sb.from('saldo_estoque').select('quantidade,custo_medio').eq('insumo_id', c[k].ins).eq('loja_id', c[k].loja).maybeSingle()
  return { q: Number(data?.quantidade ?? NaN), c: Math.round(Number(data?.custo_medio ?? NaN) * 10000) / 10000 }
}
const decls = async (k: 'A' | 'B') =>
  ((await sb.from('inventario_unidade_declaracoes').select('unidade_declarada,qtd_contada_declarada,fator').eq('inventario_id', c[k].inv).eq('insumo_id', c[k].ins)).data || []) as
    { unidade_declarada: string; qtd_contada_declarada: number; fator: number }[]
const situacao = async (k: 'A' | 'B') => (await sb.from('inventarios').select('status').eq('id', c[k].inv).single()).data?.status
const contagem = async (k: 'A' | 'B') => Number((await sb.from('inventario_itens').select('qtd_contada').eq('inventario_id', c[k].inv).eq('insumo_id', c[k].ins).single()).data?.qtd_contada)
const br = (d: string) => d.split('-').reverse().join('/')

async function abrirSimulacao(page: Page, k: 'A' | 'B') {
  await login(page)
  await abrirTela(page, 'Estoque', 'Inventário', 'Lançamentos')
  const linha = page.locator('tbody tr').filter({ hasText: nomes[c[k].loja] }).filter({ hasText: br(c[k].data) })
  await expect(linha).toHaveCount(1, { timeout: 20_000 })
  await linha.locator('button[title="Ver / contar"]').click()
  await page.getByRole('button', { name: /Encerrar e ajustar estoque/ }).click()
  const modal = page.locator('.modal').filter({ hasText: 'Encerrar inventário' })
  await expect(modal.getByTestId('inv-conversoes')).toBeVisible({ timeout: 20_000 })
  return modal
}

test.describe('Inventário — unidade convertida depois da contagem (tenant de Testes)', () => {
  test.skip(!ligado || !temCredenciais || !URL || !KEY, 'rode com UNID_E2E=1 depois do SQL do cenário (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').in('id', [L1, L2])
    nomes = Object.fromEntries((ls || []).map((l) => [l.id, l.nome]))
    for (const k of ['A', 'B'] as const) {
      const { data: i } = await sb.from('insumos').select('id').eq('tenant_id', T).eq('nome', P + ' Unidade ' + k).single()
      const { data: v } = await sb.from('inventarios').select('id,data_final').eq('tenant_id', T).eq('loja_id', c[k].loja).eq('descricao', P).eq('status', 'ativo').single()
      expect(i?.id && v?.id, 'cenário ' + P + ' ' + k + ' precisa existir (rode o SQL do cenário)').toBeTruthy()
      c[k].ins = i!.id; c[k].inv = v!.id; c[k].data = v!.data_final
      expect(await saldo(k)).toEqual({ q: 100, c: 2 })
      expect(await decls(k)).toHaveLength(0)
    }
  })

  test.afterAll(async () => {
    // mesmo se algum teste falhar: cancela o que ficou aberto e inativa os itens de teste
    for (const k of ['A', 'B'] as const) {
      if (c[k].inv && (await situacao(k)) === 'ativo') await sb.from('inventarios').update({ status: 'cancelado' }).eq('id', c[k].inv)
      if (c[k].ins) await sb.from('insumos').update({ ativo: false }).eq('id', c[k].ins)
    }
  })

  test('1+2+4: bloqueado → declarado na unidade antiga → movimento depois da simulação é recusado → simula de novo e encerra', async ({ page }) => {
    const modal = await abrirSimulacao(page, 'A')
    const conv = modal.getByTestId('inv-conversoes')
    const linhaA = conv.locator('tr').filter({ hasText: P + ' Unidade A' })
    // situação 1: bloqueado, nada escolhido por padrão, sem botão de confirmar
    await expect(linhaA).toContainText('Falta informar a unidade')
    await expect(linhaA).toContainText('cx → un · fator 10')
    await expect(modal).toContainText('Não é possível encerrar')
    await expect(modal.getByRole('button', { name: 'Confirmar encerramento' })).toHaveCount(0)
    await page.screenshot({ path: SHOT + '1_bloqueado.png' })
    expect(await decls('A')).toHaveLength(0)
    expect(await saldo('A')).toEqual({ q: 100, c: 2 })

    // situação 2: "Contei em cx" → simula de novo sozinho → 8 cx = 80 un, liberado para confirmar; nada gravado no estoque
    await linhaA.getByRole('button', { name: 'Contei em cx' }).click()
    await expect(linhaA).toContainText('Contado em cx', { timeout: 20_000 })
    await expect(linhaA).toContainText('80')
    await expect(modal.getByRole('button', { name: 'Confirmar encerramento' })).toBeVisible()
    await page.screenshot({ path: SHOT + '2_declarado_unidade_antiga.png' })
    const d = await decls('A')
    expect(d).toHaveLength(1)
    expect(d[0].unidade_declarada).toBe('antiga')
    expect(Number(d[0].qtd_contada_declarada)).toBe(8)
    expect(Number(d[0].fator)).toBe(10)
    expect(await contagem('A')).toBe(8)            // a contagem digitada não muda
    expect(await saldo('A')).toEqual({ q: 100, c: 2 })
    expect(await situacao('A')).toBe('ativo')
    // LISTA × JANELA × BANCO: mesma quantidade e mesmo valor do ajuste na unidade nova (100 un − 80 un = −20 × R$ 2 = −R$ 40)
    const listaA = page.locator('[data-valor-ajuste="' + c.A.ins + '"]')
    await expect(listaA).toContainText('40,00', { timeout: 20_000 })
    await expect(listaA).toContainText('-')
    await expect(modal).toContainText('40,00')
    const { data: simA, error: eSim } = await sb.rpc('encerrar_inventario', { p_inventario_id: c.A.inv, p_dry_run: true })
    if (eSim) throw eSim
    expect(Number(simA.totais.faltas_valor)).toBeCloseTo(40, 2)
    const itA = (simA.itens as { insumo_id: string; saldo_final: number; saldo_atual: number }[]).find((x) => x.insumo_id === c.A.ins)!
    expect(Number(itA.saldo_final) - Number(itA.saldo_atual)).toBeCloseTo(-20, 4)

    // situação 4: alguém lança uma saída de 5 un DEPOIS da simulação → confirmar é recusado, nada gravado
    const hoje = new Date().toISOString().slice(0, 10)
    const { error: es } = await sb.rpc('registrar_saida_estoque', { p_saida: {
      tenant_id: T, insumo_id: c.A.ins, loja_id: L1, quantidade: 5, tipo: 'consumo', motivo: 'TESTE_HOMOL saída depois da simulação',
      responsavel: 'Robô homologação', criado_em: hoje + 'T12:00:00.000Z', permite_negativo: false } })
    if (es) throw es
    expect(await saldo('A')).toEqual({ q: 95, c: 2 })
    await modal.getByRole('button', { name: 'Confirmar encerramento' }).click()
    await expect(page.getByText(/mudou desde a simula/i).first()).toBeVisible({ timeout: 20_000 })
    await expect(modal.getByRole('button', { name: 'Simular de novo' })).toBeVisible()
    await page.screenshot({ path: SHOT + '4a_recusado_estoque_mudou.png' })
    expect(await situacao('A')).toBe('ativo')
    expect(await saldo('A')).toEqual({ q: 95, c: 2 })

    // simula de novo: a declaração continua valendo, saldo final = 80 − 5 = 75; confirma e encerra
    await modal.getByRole('button', { name: 'Simular de novo' }).click()
    const itemA = modal.locator('tbody tr').filter({ hasText: P + ' Unidade A' }).last()
    await expect(itemA).toContainText('75', { timeout: 20_000 })
    await page.screenshot({ path: SHOT + '4b_simulado_de_novo.png' })
    await modal.getByRole('button', { name: 'Confirmar encerramento' }).click()
    await expect(page.getByText('Inventário encerrado e estoque ajustado.')).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: SHOT + '4c_encerrado.png' })
    expect(await situacao('A')).toBe('encerrado')
    expect(await saldo('A')).toEqual({ q: 75, c: 2 })
    expect(await contagem('A')).toBe(8)
    expect(await decls('A')).toHaveLength(1)
    const { data: aj } = await sb.from('saidas_estoque').select('quantidade,criado_em').eq('insumo_id', c.A.ins).eq('tipo', 'ajuste').eq('motivo', 'Ajuste de inventário')
    expect((aj || []).map((x) => Number(x.quantidade))).toEqual([20])   // 100 un − 80 un, na data da contagem
  })

  test('3: "Não sei" mantém bloqueado e pede conferência; nada gravado no estoque', async ({ page }) => {
    page.on('dialog', (dl) => dl.accept())
    const modal = await abrirSimulacao(page, 'B')
    const linhaB = modal.getByTestId('inv-conversoes').locator('tr').filter({ hasText: P + ' Unidade B' })
    await expect(linhaB).toContainText('Falta informar a unidade')
    await linhaB.getByRole('button', { name: 'Não sei' }).click()
    await expect(linhaB).toContainText('Conferência solicitada', { timeout: 20_000 })
    await expect(modal).toContainText('Não é possível encerrar')
    await expect(modal.getByRole('button', { name: 'Confirmar encerramento' })).toHaveCount(0)
    await page.screenshot({ path: SHOT + '3_nao_sei_bloqueado.png' })
    // lista: item sem unidade confirmada fica sem valor ("a confirmar") e fora do total
    const listaB = page.locator('[data-valor-ajuste="' + c.B.ins + '"]')
    await expect(listaB).toHaveText('a confirmar', { timeout: 20_000 })
    await expect(page.locator('tfoot').filter({ hasText: 'Valor total do ajuste' })).toContainText('sem 1 item(ns) com unidade a confirmar')
    await expect(page.locator('tfoot').filter({ hasText: 'Valor total do ajuste' })).toContainText('0,00')
    const d = await decls('B')
    expect(d).toHaveLength(1)
    expect(d[0].unidade_declarada).toBe('nao_sei')
    expect(await contagem('B')).toBe(3)
    expect(await saldo('B')).toEqual({ q: 100, c: 2 })
    expect(await situacao('B')).toBe('ativo')
  })
})
