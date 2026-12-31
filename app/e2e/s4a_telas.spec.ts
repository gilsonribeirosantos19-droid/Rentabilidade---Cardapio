import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, portalIr, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// S4a — homologação nas TELAS (31/12), só no tenant de TESTES (0001), onde a trava está ligada.
// ⚠ GRAVA no Testes (notas "S4AT…" e item "TESTE_S4AT Item"). Só roda com S4A_E2E=1 e S4A_FASE:
//   preparar (robô administrador)  → cria 2 notas (1 ativa, 1 excluída) e 1 item com saldo na Loja Teste 2
//   leitura  (robô no grupo Leitura Teste, papel trocado pelo dono)  → Monitor/Excluídas recusam pelo banco
//   gerente  (robô gerente da Loja Teste 2, papel trocado pelo dono) → Portal lança consumo na própria loja
//   admin    (robô administrador de novo)  → exclui, restaura e apaga definitivamente (limpa as notas de teste)
// Nenhuma permissão especial é concedida.

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const L2 = 'd6b18dee-f53a-449f-994e-55cf048f105e'
const L2_NOME = 'Loja Teste 2'
const FASE = process.env.S4A_FASE || ''
const rodar = process.env.S4A_E2E === '1'
const NA = 'S4AT1', NX = 'S4AT2'                 // números das notas de teste (ativa e excluída)
const ITEM = 'TESTE_S4AT Item'
const SHOT = 'e2e-evidencias/s4a/'
const chave44 = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')

let sb: SupabaseClient
const nota = async (n: string) => (await sb.from('nfe_recebidas').select('id,excluida_em').eq('tenant_id', T).eq('numero', n).maybeSingle()).data as { id: string; excluida_em: string | null } | null
const itens = async (id: string) => ((await sb.from('nfe_itens').select('id').eq('nfe_id', id)).data || []).length

function avisos(page: Page) {
  page.on('dialog', (d) => d.accept())
  page.on('pageerror', (e) => console.log('PAGEERROR ' + e))
}
async function escolherLojaErp(page: Page) {
  await page.locator('.tb2-unit').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: L2_NOME }).first().click()
}
async function monitorExcluir(page: Page) {
  await abrirTela(page, 'Fiscal', 'Monitor NF-e')
  await escolherLojaErp(page)
  await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(NA)
  const linha = page.locator('tr').filter({ hasText: NA })
  await expect(linha).toBeVisible({ timeout: 20000 })
  await linha.locator('input.chk').check()
  await page.getByRole('button', { name: /Excluir \(/ }).click()
}
async function linhaExcluida(page: Page) {
  await abrirTela(page, 'Fiscal', 'Excluídas')
  const linha = page.locator('tr').filter({ hasText: NX })
  await expect(linha).toBeVisible({ timeout: 20000 })
  return linha
}

test.describe('S4a nas telas (tenant de Testes)', () => {
  test.skip(!rodar || !temCredenciais || !URL || !KEY, 'rode com S4A_E2E=1 e S4A_FASE')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
  })

  test('preparar: 2 notas de teste e 1 item com saldo na Loja Teste 2', async () => {
    test.skip(FASE !== 'preparar')
    const { data: f } = await sb.from('fornecedores').select('cnpj,nome').not('cnpj', 'is', null).limit(1)
    for (const [n, exc] of [[NA, false], [NX, true]] as const) {
      if (await nota(n)) continue
      const { data: nf, error } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: L2, numero: n, serie: '1', chave_acesso: chave44(),
        cnpj_emitente: f![0].cnpj, nome_emitente: 'TESTE_S4AT ' + f![0].nome, data_emissao: new Date().toISOString(), valor_total: 1, status: 'pendente',
        excluida_em: exc ? new Date().toISOString() : null }).select('id').single()
      if (error) throw new Error('nota: ' + error.message)
      const { error: ei } = await sb.from('nfe_itens').insert({ tenant_id: T, nfe_id: nf.id, descricao_nfe: 'TESTE_S4AT', quantidade: 1, unidade_nfe: 'UN', valor_unitario: 1, valor_total: 1, n_item: 1 })
      if (ei) throw new Error('item da nota: ' + ei.message)
    }
    let { data: ins } = await sb.from('insumos').select('id').eq('tenant_id', T).eq('nome', ITEM).maybeSingle()
    if (!ins) {
      const { data: c } = await sb.from('insumos').select('categoria').eq('tenant_id', T).not('categoria', 'is', null).limit(1)
      const r = await sb.from('insumos').insert({ tenant_id: T, nome: ITEM, unidade_medida: 'kg', unidade_compra: 'kg', ativo: true, rendimento_pct: 100, preco_compra: 2, categoria: c![0].categoria }).select('id').single()
      if (r.error) throw new Error('insumo: ' + r.error.message)
      ins = r.data
      const { error: ee } = await sb.rpc('registrar_entrada_estoque', { p_entrada: { tenant_id: T, loja_id: L2, insumo_id: ins!.id, quantidade: 10, custo_unitario: 2,
        tipo: 'manual', origem: 'manual', atualizar_vinculo: false, observacao: 'TESTE_S4AT' } })
      if (ee) throw new Error('entrada: ' + ee.message)
    }
    expect((await nota(NA))?.excluida_em).toBeNull()
    expect((await nota(NX))?.excluida_em).not.toBeNull()
  })

  test('leitura: Monitor não exclui e Excluídas não restaura nem apaga — a recusa vem do banco e aparece na tela', async ({ page }) => {
    test.skip(FASE !== 'leitura')
    test.setTimeout(240000)
    avisos(page)
    const a = await nota(NA), x = await nota(NX)
    await login(page)
    await monitorExcluir(page)
    await expect(page.getByText(/Você não tem permissão para excluir NF-e\. Se precisar fazer isso, fale com o administrador do sistema\./)).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: SHOT + '01_leitura_monitor_excluir.png' })
    expect((await nota(NA))?.excluida_em).toBeNull()

    let linha = await linhaExcluida(page)
    await linha.getByTitle('Restaurar para o Monitor').click()
    await expect(page.getByText(/Você não tem permissão para restaurar NF-e\. Se precisar fazer isso, fale com o administrador/)).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: SHOT + '02_leitura_excluidas_restaurar.png' })
    linha = await linhaExcluida(page)
    await linha.getByTitle('Excluir definitivamente').click()
    await expect(page.getByText(/Você não tem permissão para apagar NF-e definitivamente\. Se precisar fazer isso, fale com o administrador/)).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: SHOT + '03_leitura_excluidas_apagar.png' })
    const x2 = await nota(NX)
    expect(x2?.id).toBe(x!.id); expect(x2?.excluida_em).not.toBeNull(); expect(await itens(x!.id)).toBe(1)
    expect(a).not.toBeNull()
  })

  test('gerente: Portal lança consumo na própria loja normalmente', async ({ page }) => {
    test.skip(FASE !== 'gerente')
    test.setTimeout(240000)
    avisos(page)
    const { data: ins } = await sb.from('insumos').select('id').eq('tenant_id', T).eq('nome', ITEM).single()
    const antes = ((await sb.from('saidas_estoque').select('id').eq('insumo_id', ins!.id).eq('loja_id', L2)).data || []).length
    await page.goto('/portal-lojas')
    await page.locator('input[type="email"]').fill(E2E_EMAIL!)
    await page.locator('input[type="password"]').fill(E2E_SENHA!)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page.locator('.p-tb .tb2-title b')).toBeVisible({ timeout: 30000 })
    await portalIr(page, 'Operações', 'Estoque')
    await page.getByRole('button', { name: 'Movimentação', exact: true }).click()
    await page.locator('select.p-field').first().selectOption('saida')
    await page.locator('.ass-btn').filter({ hasText: /Buscar insumo/ }).click()
    await page.locator('.ass-q').fill('TESTE_S4AT')
    await page.locator('.ass-opt').filter({ hasText: ITEM }).first().click()
    await page.locator('label', { hasText: 'Quantidade *' }).locator('xpath=..').locator('input').first().fill('1')
    await page.getByRole('button', { name: 'Registrar', exact: true }).click()
    const conf = page.getByRole('button', { name: 'Confirmar e gravar' })
    await conf.waitFor({ state: 'visible', timeout: 10000 })
    await conf.click()
    await expect(page.locator('.p-toast')).toContainText('Saída registrada', { timeout: 20000 })
    await page.screenshot({ path: SHOT + '04_gerente_portal_consumo.png' })
    await expect.poll(async () => ((await sb.from('saidas_estoque').select('id').eq('insumo_id', ins!.id).eq('loja_id', L2)).data || []).length, { timeout: 20000 }).toBe(antes + 1)
  })

  test('admin: Monitor exclui, Excluídas restaura e apaga definitivamente (limpa as notas de teste)', async ({ page }) => {
    test.skip(FASE !== 'admin')
    test.setTimeout(240000)
    avisos(page)
    await login(page)
    await monitorExcluir(page)
    await expect.poll(async () => (await nota(NA))?.excluida_em, { timeout: 20000 }).not.toBeNull()
    await page.screenshot({ path: SHOT + '05_admin_monitor_excluir.png' })
    let linha = await linhaExcluida(page)
    await linha.getByTitle('Restaurar para o Monitor').click()
    await expect.poll(async () => (await nota(NX))?.excluida_em, { timeout: 20000 }).toBeNull()
    await page.screenshot({ path: SHOT + '06_admin_excluidas_restaurar.png' })
    // limpeza: as duas notas de teste (agora a S4AT1 está excluída e a S4AT2 voltou ao Monitor) — a S4AT1 é apagada pela tela
    linha = await abrirTela(page, 'Fiscal', 'Excluídas').then(() => page.locator('tr').filter({ hasText: NA }))
    await expect(linha).toBeVisible({ timeout: 20000 })
    await linha.getByTitle('Excluir definitivamente').click()
    await expect.poll(async () => await nota(NA), { timeout: 20000 }).toBeNull()
    await page.screenshot({ path: SHOT + '07_admin_excluidas_apagar.png' })
    const x = await nota(NX)
    if (x) { await sb.from('nfe_itens').delete().eq('nfe_id', x.id); await sb.from('nfe_recebidas').delete().eq('id', x.id) }
    expect(await nota(NX)).toBeNull()
  })
})
