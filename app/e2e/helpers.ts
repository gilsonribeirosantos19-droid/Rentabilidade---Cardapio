import { type Page, expect } from '@playwright/test'

// Credenciais do usuário de teste (tenant 0001). Vêm do .env.local (local) ou de Secrets (CI).
// .trim() defende contra espaço/enter invisível colado no valor do segredo (gotcha clássico de CI).
export const E2E_EMAIL = process.env.E2E_EMAIL?.trim()
export const E2E_SENHA = process.env.E2E_SENHA?.trim()
export const temCredenciais = !!E2E_EMAIL && !!E2E_SENHA

// Faz login e espera cair no sistema (a barra de topo só existe logado). Robusto p/ o CI (mais
// lento): espera até 30s pela .topbar OU detecta o banner de erro e falha com mensagem clara.
export async function login(page: Page) {
  await page.goto('/app')   // direto no ERP (a raiz '/' agora é o lançador de módulos)
  await page.locator('input[type="email"]').fill(E2E_EMAIL!)
  await page.locator('input[type="password"]').fill(E2E_SENHA!)
  await page.getByRole('button', { name: 'Entrar' }).click()

  const topbar = page.locator('.topbar')
  const erroCred = page.getByText('inválid', { exact: false })   // "E-mail ou senha inválidos."
  await Promise.race([
    topbar.waitFor({ state: 'visible', timeout: 25_000 }).catch(() => {}),
    erroCred.waitFor({ state: 'visible', timeout: 25_000 }).catch(() => {}),
  ])
  if (await erroCred.isVisible()) {
    throw new Error('Login REJEITADO pelo Supabase — confira os secrets E2E_EMAIL/E2E_SENHA (sem espaço/enter extra).')
  }
  // SEM reload de propósito: o app agora se recupera sozinho da corrida pós-login (auth.tsx faz
  // retry quando a leitura do usuário vem vazia). Se mesmo assim não chegar, dá o diagnóstico da tela.
  if (!(await topbar.isVisible())) {
    const url = page.url()
    const txt = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 500)
    throw new Error(`Login não chegou na topbar. URL=${url} | TELA="${txt}"`)
  }
}

// Abre uma tela pela sidebar: clica no módulo (.modbar), expande o grupo se houver, clica na tela.
export async function abrirTela(page: Page, modulo: string, tela: string, grupo?: string) {
  await page.locator('.modbar .mod').filter({ hasText: modulo }).first().click()
  if (grupo) {
    // cabeçalho do grupo EXATO: a tela "Retificação de Lançamentos" (grupo Ajustes) não pode casar com o grupo "Lançamentos"
    const grp = page.locator('.secbar .sgrp').filter({ has: page.locator('.sgrp-h', { hasText: new RegExp('^\\s*' + grupo + '\\s*$') }) }).first()
    if (((await grp.getAttribute('class')) || '').includes('col')) {
      await grp.locator('.sgrp-h').click()   // grupo recolhido → expande
    }
  }
  await page.locator('.secbar').getByText(tela, { exact: true }).first().click()
}

// Portal do Gerente (casca no padrão do ERP, 30/12): escolher a loja no cabeçalho e abrir uma tela pelo menu.
export async function portalLoja(page: Page, nome: string | RegExp) {
  const b = page.locator('button.tb2-unit')
  if (await b.isVisible({ timeout: 8000 }).catch(() => false)) {
    await b.click()
    await page.locator('.p-unit-pop li').filter({ hasText: nome }).first().click()
  }
}
export async function portalIr(page: Page, modulo: string, tela: string) {
  const h = page.locator('.p-hamb')
  if (await h.isVisible().catch(() => false)) await h.click()   // celular: abre a gaveta do menu
  const atual = page.locator('.secbar .sback b')
  const aberto = (await atual.count()) ? ((await atual.textContent()) || '').trim() : ''
  if (aberto !== modulo) await page.locator('.modbar .mod').filter({ hasText: modulo }).first().click()
  await page.locator('.secbar .sitem').filter({ hasText: tela }).first().click()
}
