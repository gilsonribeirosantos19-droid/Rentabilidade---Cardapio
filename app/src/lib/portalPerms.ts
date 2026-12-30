import type { Module } from '../shell/nav'

// S1 (30/12) — telas do Portal do Gerente na MESMA matriz de permissões do ERP (tabela `permissoes`,
// modulo = 'portal/<tela>'). Por enquanto só CONFIGURA: o Portal ainda não obedece a estas linhas
// (hoje quem decide é o papel do usuário). Grupo sem linha do Portal = como hoje (tudo liberado).
export const PORTAL_PERM_MODULE: Module = {
  id: 'portal', label: 'Portal do Gerente', icon: 'store',
  sections: [
    { group: 'Operações', items: [
      { label: 'Inventário', key: 'portal/inventario' },
      { label: 'Receber Mercadoria', key: 'portal/receber' },
      { label: 'Solicitação de Compra', key: 'portal/solicitacao' },
      { label: 'Requisição ao CD', key: 'portal/requisicao-cd' },
      { label: 'Indicadores', key: 'portal/indicadores' },
      { label: 'Perdas', key: 'portal/perdas' },
      { label: 'Estoque', key: 'portal/estoque' },
    ] },
    { group: 'Produção', items: [
      { label: 'Ordem de Porcionamento', key: 'portal/pcp-porcionamento' },
      { label: 'Ordem de Produção', key: 'portal/pcp-producao' },
    ] },
    { group: 'Etiquetas', items: [
      { label: 'Emitir', key: 'portal/etq-emitir' },
      { label: 'Etiquetas', key: 'portal/etq-lista' },
      { label: 'Baixa', key: 'portal/etq-baixa' },
      { label: 'Dashboard', key: 'portal/etq-dashboard' },
      { label: 'Relatórios', key: 'portal/etq-relatorios' },
      { label: 'Produtos & Prazos', key: 'portal/etq-prazos' },
      { label: 'Configurações', key: 'portal/etq-config' },
    ] },
  ],
}
export const PORTAL_PERM_KEYS: string[] = (PORTAL_PERM_MODULE.sections ?? []).flatMap((s) => ('group' in s ? s.items : [s]).map((l) => l.key))
