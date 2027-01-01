// Estrutura de navegação (módulos → seções → telas). Espelha a sidebar aprovada.
// `key` identifica a tela (vira uma aba). Por enquanto só 'fornecedores' é real;
// o resto abre um Placeholder até ser migrado.

export type Leaf = { label: string; key: string; admin?: boolean }
export type Section = Leaf | { group: string; items: Leaf[] }
export type Module = { id: string; label: string; icon: string; home?: boolean; sections?: Section[]; requiresCd?: boolean; requiresEtiquetas?: boolean }

// Telas restritas a admin (gestão de usuários/permissões). Escondidas do menu e bloqueadas
// na renderização (fail-closed) pra quem não é admin. O RLS do banco é a trava definitiva.
export const ADMIN_ONLY_KEYS = new Set(['config/usuarios', 'config/permissoes', 'config/auditoria'])
// Telas SEMPRE acessíveis (nunca entram na matriz de permissões nem são bloqueadas). Ex.: ajuda.
export const ALWAYS_KEYS = new Set(['ajuda'])

// Organização do menu em SEÇÕES (aprovado 2026-11-20, "por área"): ordem dos módulos + título da seção.
// Só afeta a ordem/os títulos da barra lateral — permissões e telas não mudam.
export const MENU_SECOES: { titulo: string | null; modulos: string[] }[] = [
  { titulo: null, modulos: ['inicio'] },
  { titulo: 'Operacional', modulos: ['cadastros', 'estoque', 'compras', 'producao', 'etiquetas', 'distribuicao'] },
  { titulo: 'Vendas', modulos: ['pdv'] },
  { titulo: 'Gestão', modulos: ['gestao', 'fiscal'] },
  { titulo: 'Sistema', modulos: ['config'] },
]

export const MODULES: Module[] = [
  { id: 'inicio', label: 'Visão geral', icon: 'home', home: true },
  {
    id: 'estoque', label: 'Estoque', icon: 'box',
    sections: [
      { group: 'Lançamentos', items: [
        { label: 'Entradas', key: 'estoque/entradas' },
        { label: 'Saídas', key: 'estoque/saidas' },
        { label: 'Inventário', key: 'estoque/inventario' },
      ] },
      { group: 'Consultas', items: [
        { label: 'Saldo de Estoque', key: 'estoque/saldo' },
        { label: 'Movimentação', key: 'estoque/movimentacao' },
        { label: 'Kardex', key: 'estoque/kardex' },
      ] },
      { group: 'Relatórios', items: [
        { label: 'Histórico de Entradas', key: 'estoque/rel-entradas' },
        { label: 'Consumo de Insumos', key: 'estoque/rel-consumo' },
        { label: 'Histórico de Custos', key: 'estoque/rel-custos' },
      ] },
      { group: 'Análises', items: [
        { label: 'Curva ABC', key: 'estoque/abc' },
        { label: 'Inflação', key: 'estoque/inflacao' },
        { label: 'Resumo', key: 'estoque/resumo' },
      ] },
      { group: 'Auditoria', items: [
        { label: 'Exceções de Estoque', key: 'estoque/excecoes' },
        { label: 'Conferência de Custo', key: 'estoque/conferencia-custo' },
      ] },
      { group: 'Ajustes', items: [
        { label: 'Ajuste de Estoque', key: 'ajustes/estoque' },
        { label: 'Ajuste de Custo Médio', key: 'ajustes/custo' },
        { label: 'Retificação de Lançamentos', key: 'ajustes/retificacao' },
        { label: 'Recalcular', key: 'ajustes/recalcular' },
      ] },
    ],
  },
  {
    id: 'compras', label: 'Compras', icon: 'cart',
    sections: [
      { label: 'Sugestão de Compras', key: 'compras/sugestao' },
      { label: 'Cotação de Compras', key: 'compras/cotacao' },
      { label: 'Pedidos de Compra', key: 'compras/pedidos' },
      { label: 'Compras por Fornecedor', key: 'compras/por-fornecedor' },
    ],
  },
  {
    id: 'distribuicao', label: 'Distribuição', icon: 'truck', requiresCd: true,
    sections: [
      { label: 'Central de Distribuição', key: 'distribuicao/central' },
      { label: 'Nova Requisição', key: 'distribuicao/nova' },
      { label: 'Romaneios', key: 'distribuicao/romaneios' },
      { label: 'NF-e de Transferência', key: 'distribuicao/nfe' },
    ],
  },
  {
    id: 'fiscal', label: 'Fiscal', icon: 'nfe',
    sections: [
      { label: 'Monitor NF-e', key: 'fiscal/monitor' },
      { label: 'Entradas Processadas', key: 'fiscal/entradas' },
      { label: 'Auditoria de Conversão', key: 'fiscal/auditoria' },
      { label: 'Excluídas', key: 'fiscal/excluidas' },
    ],
  },
  {
    id: 'cadastros', label: 'Cadastros', icon: 'db',
    sections: [
      { label: 'Insumos', key: 'insumos' },
      { label: 'Produtos', key: 'produtos' },
      { label: 'Fichas Técnicas', key: 'fichas' },
      { label: 'Fornecedores', key: 'fornecedores' },
    ],
  },
  {
    id: 'gestao', label: 'Gestão', icon: 'chart',
    sections: [
      { label: 'Metas', key: 'gestao/metas' },
      { group: 'DRE de Compras', items: [
        { label: 'Demonstrativo', key: 'gestao/dre' },
        { label: 'Orçamento', key: 'gestao/dre-orcamento' },
        { label: 'Plano de contas', key: 'gestao/dre-plano' },
        { label: 'Lançamentos', key: 'gestao/dre-lancamentos' },
      ] },
      { label: 'Precificação', key: 'gestao/precificacao' },
      { label: 'Impacto na Margem', key: 'gestao/impacto-margem' },
      { label: 'CMV Teórico × Real', key: 'gestao/cmv' },
      { label: 'Rendimentos', key: 'gestao/rendimentos' },
      { label: 'Divergências', key: 'gestao/divergencias' },
      { label: 'Fechamento de Custo', key: 'gestao/fechamento' },
    ],
  },
  {
    id: 'pdv', label: 'PDV', icon: 'cart',
    sections: [
      { label: 'Faturamento', key: 'pdv/faturamento' },
      { label: 'Vendas por Dia', key: 'pdv/vendas-dia' },
      { label: 'Curva ABC', key: 'pdv/abc' },
      { label: 'Engenharia de Cardápio', key: 'pdv/engenharia' },
      { label: 'Recebimento de Vendas', key: 'pdv/importar' },
    ],
  },
  {
    id: 'producao', label: 'Produção', icon: 'chef',
    sections: [
      { group: 'Planejar', items: [
        { label: 'Planejamento da Produção', key: 'pcp/planejamento' },
        { label: 'Monitor de Produção', key: 'pcp/monitor' },
      ] },
      { group: 'Lançar', items: [
        { label: 'Ordem de Produção', key: 'pcp/op' },
        { label: 'Ordem de Porcionamento', key: 'pcp/oporc' },
      ] },
      { group: 'Cadastros', items: [
        { label: 'Item de Porcionamento', key: 'pcp/itens-porc' },
        { label: 'Setor de Produção', key: 'pcp/setores' },
        { label: 'Calendário de Produção', key: 'pcp/calendario' },
        { label: 'Atividades', key: 'pcp/atividades' },
      ] },
    ],
  },
  {
    id: 'etiquetas', label: 'Etiquetas', icon: 'tag', requiresEtiquetas: true,
    sections: [
      { label: 'Emitir', key: 'etiquetas/emitir' },
      { label: 'Etiquetas', key: 'etiquetas/lista' },
      { label: 'Baixa', key: 'etiquetas/baixa' },
      { label: 'Dashboard', key: 'etiquetas/dashboard' },
      { label: 'Relatórios', key: 'etiquetas/relatorios' },
      { label: 'Prazos por produto', key: 'etiquetas/prazos' },
      { label: 'Configurações', key: 'etiquetas/config' },
    ],
  },
  {
    id: 'config', label: 'Configurações', icon: 'gear',
    sections: [
      { label: 'Geral', key: 'config/geral' },
      { label: 'Usuários', key: 'config/usuarios', admin: true },
      { label: 'Permissões', key: 'config/permissoes', admin: true },
      { label: 'Auditoria', key: 'config/auditoria', admin: true },
      { label: 'Parâmetros', key: 'config/parametros' },
      { label: 'Central de Ajuda', key: 'ajuda' },
    ],
  },
]

// Rótulo de uma tela pela key (p/ o título da aba).
export function labelForKey(key: string): string {
  for (const m of MODULES) {
    for (const s of m.sections ?? []) {
      if ('group' in s) {
        const hit = s.items.find((i) => i.key === key)
        if (hit) return hit.label
      } else if (s.key === key) {
        return s.label
      }
    }
  }
  return key
}

// Módulo dono da tela (ícone e nome mostrados na aba).
export function moduleForKey(key: string): Module | undefined {
  return MODULES.find((m) => (m.sections ?? []).some((s) => ('group' in s ? s.items.some((i) => i.key === key) : s.key === key)))
}

// Título longo/descritivo da tela (2º nível do breadcrumb no topo).
// Só as telas que TIRARAM o título de dentro do conteúdo entram aqui;
// as demais caem no labelForKey (breadcrumb de 1 nível só).
const TITLE_OVERRIDES: Record<string, string> = {
  'estoque/movimentacao': 'Movimentação de Estoque no Período',
  'estoque/saldo': 'Posição financeira por loja',
  'estoque/kardex': 'Extrato de movimentação por insumo',
  'estoque/excecoes': 'Revisão das saídas fora do padrão',
  'estoque/conferencia-custo': 'Conferência noturna do custo, por método',
  'fiscal/monitor': 'Notas fiscais recebidas',
  'fiscal/entradas': 'Histórico de NF-e confirmadas no estoque',
  'fiscal/auditoria': 'Fator de conversão nas entradas de NF-e',
  'fiscal/excluidas': 'NF-e removidas do Monitor (lixeira · 30 dias)',
  'gestao/metas': 'Meta × realizado, dia a dia, por loja',
  'gestao/impacto-margem': 'Impacto da variação de custo dos insumos na margem',
  'distribuicao/central': 'Requisições das filiais ao Centro de Distribuição',
  'distribuicao/nova': 'Criar uma requisição de uma filial ao CD',
  'distribuicao/romaneios': 'Romaneios de separação e entrega',
  'distribuicao/nfe': 'NF-e de transferência entre CD e filiais',
}
export function titleForKey(key: string): string {
  return TITLE_OVERRIDES[key] ?? labelForKey(key)
}

// ── Cabeçalho global (título + subtítulo) de cada tela — fonte ÚNICA (dono 08/12/2026) ──
// Título = nome da tela; subtítulo = frase curta do que ela faz. Tela sem entrada aqui cai em
// nome do menu + "Módulo › Grupo" (nunca fica sem cabeçalho).
const SCREEN_HEAD: Record<string, [string, string]> = {
  '__home': ['Visão geral', 'Central de controle operacional da rede'],
  'estoque/entradas': ['Entradas de Estoque', 'Lançamento de entradas manuais de mercadorias'],
  'estoque/saidas': ['Saídas de Estoque', 'Lançamento de consumos, perdas e descartes'],
  'estoque/inventario': ['Inventário', 'Contagem física e ajuste de saldos por loja'],
  'estoque/saldo': ['Saldo de Estoque', 'Posição física e financeira por loja'],
  'estoque/movimentacao': ['Movimentação de Estoque', 'Consulta de entradas, consumos, perdas e saldos no período'],
  'estoque/kardex': ['Kardex', 'Extrato de movimentação por insumo'],
  'estoque/excecoes': ['Exceções de Estoque', 'Revisão das saídas acima do saldo ou muito acima do normal'],
  'estoque/conferencia-custo': ['Conferência de Custo', 'Resultado da conferência noturna do custo: reprodução, documentos e antiga'],
  'estoque/rel-entradas': ['Histórico de Entradas', 'Entradas de mercadorias registradas por período'],
  'estoque/rel-consumo': ['Consumo de Insumos', 'Consumo de insumos por período e loja'],
  'estoque/rel-custos': ['Histórico de Custos', 'Evolução do custo dos insumos ao longo do tempo'],
  'estoque/abc': ['Curva ABC de Estoque', 'Classificação dos insumos por valor movimentado'],
  'estoque/inflacao': ['Inflação de Insumos', 'Variação de preço dos insumos no período'],
  'estoque/resumo': ['Resumo de Estoque', 'Visão consolidada do estoque por categoria'],
  'ajustes/estoque': ['Ajuste de Estoque', 'Correção manual de saldos de estoque'],
  'ajustes/custo': ['Ajuste de Custo Médio', 'Correção manual do custo médio dos insumos'],
  'ajustes/retificacao': ['Retificação de Lançamentos', 'Corrige um lançamento errado pela origem, preservando o original'],
  'ajustes/recalcular': ['Recalcular', 'Reprocessamento de saldos e custos médios'],
  'compras/sugestao': ['Sugestão de Compras', 'Necessidade de compra calculada pelo estoque'],
  'compras/cotacao': ['Cotação de Compras', 'Comparação de preços entre fornecedores'],
  'compras/pedidos': ['Pedidos de Compra', 'Gestão e acompanhamento dos pedidos'],
  'compras/por-fornecedor': ['Compras por Fornecedor', 'Volume e valor comprado por fornecedor'],
  'distribuicao/central': ['Central de Distribuição', 'Requisições das filiais ao Centro de Distribuição'],
  'distribuicao/nova': ['Nova Requisição', 'Criar uma requisição de uma filial ao CD'],
  'distribuicao/romaneios': ['Romaneios', 'Romaneios de separação e entrega'],
  'distribuicao/nfe': ['NF-e de Transferência', 'NF-e de transferência entre CD e filiais'],
  'fiscal/monitor': ['Monitor NF-e', 'Notas fiscais recebidas'],
  'fiscal/entradas': ['Entradas Processadas', 'Histórico de NF-e confirmadas no estoque'],
  'fiscal/auditoria': ['Auditoria de Conversão', 'Fator de conversão nas entradas de NF-e'],
  'fiscal/excluidas': ['NF-e Excluídas', 'NF-e removidas do Monitor (lixeira · 30 dias)'],
  'insumos': ['Insumos', 'Cadastro de matérias-primas e materiais'],
  'produtos': ['Produtos', 'Cadastro dos produtos vendidos'],
  'fichas': ['Fichas Técnicas', 'Composição, custo e rendimento das receitas'],
  'fornecedores': ['Fornecedores', 'Cadastro de fornecedores'],
  'gestao/metas': ['Metas', 'Meta × realizado, dia a dia, por loja'],
  'gestao/dre': ['DRE de Compras', 'Demonstrativo de resultado das compras'],
  'gestao/dre-orcamento': ['Orçamento', 'Orçamento mensal por conta do DRE'],
  'gestao/dre-plano': ['Plano de Contas', 'Estrutura de contas do DRE de compras'],
  'gestao/dre-lancamentos': ['Lançamentos', 'Lançamentos manuais no DRE de compras'],
  'gestao/precificacao': ['Precificação', 'Preço de venda e margem real dos produtos'],
  'gestao/impacto-margem': ['Impacto na Margem', 'Impacto da variação de custo dos insumos na margem'],
  'gestao/cmv': ['CMV Teórico × Real', 'Acompanhamento do custo da mercadoria vendida'],
  'gestao/rendimentos': ['Rendimentos', 'Controle de rendimento dos insumos'],
  'gestao/divergencias': ['Divergências', 'Inconsistências de cadastro e estoque a resolver'],
  'gestao/fechamento': ['Fechamento de Custo', 'Fechamento mensal de custo por loja'],
  'pdv/faturamento': ['Faturamento', 'Faturamento de vendas por período'],
  'pdv/vendas-dia': ['Vendas por Dia', 'Vendas diárias por canal e turno'],
  'pdv/abc': ['Curva ABC de Vendas', 'Classificação dos produtos por faturamento'],
  'pdv/engenharia': ['Engenharia de Cardápio', 'Popularidade × margem dos produtos'],
  'pdv/importar': ['Recebimento de Vendas', 'Importação e conferência das vendas do PDV'],
  'pcp/planejamento': ['Planejamento da Produção', 'Planejamento do que produzir por dia'],
  'pcp/monitor': ['Monitor de Produção', 'Acompanhamento das ordens em andamento'],
  'pcp/op': ['Ordem de Produção', 'Lançamento de ordens de produção'],
  'pcp/oporc': ['Ordem de Porcionamento', 'Lançamento de ordens de porcionamento'],
  'pcp/itens-porc': ['Item de Porcionamento', 'Cadastro dos itens porcionados'],
  'pcp/setores': ['Setor de Produção', 'Cadastro dos setores de produção'],
  'pcp/calendario': ['Calendário de Produção', 'Dias e turnos de produção'],
  'pcp/atividades': ['Atividades', 'Cadastro de atividades de produção'],
  'etiquetas/emitir': ['Emitir Etiquetas', 'Impressão de etiquetas de validade'],
  'etiquetas/lista': ['Etiquetas', 'Etiquetas emitidas e situação de cada uma'],
  'etiquetas/baixa': ['Baixa de Etiquetas', 'Baixa de etiquetas utilizadas ou descartadas'],
  'etiquetas/dashboard': ['Dashboard de Etiquetas', 'Indicadores de validade e descarte'],
  'etiquetas/relatorios': ['Relatórios de Etiquetas', 'Relatórios de emissão e descarte'],
  'etiquetas/prazos': ['Prazos por Produto', 'Validade de cada produto por modo de conservação'],
  'etiquetas/config': ['Configurações de Etiquetas', 'Formato, impressora e opções das etiquetas'],
  'config/geral': ['Configurações Gerais', 'Dados da empresa e preferências do sistema'],
  'config/usuarios': ['Usuários', 'Cadastro e acesso dos usuários'],
  'config/permissoes': ['Permissões', 'Grupos de acesso e permissões por tela'],
  'config/auditoria': ['Auditoria', 'Registro das alterações feitas no sistema'],
  'config/parametros': ['Parâmetros', 'Parâmetros de cálculo e operação'],
  'ajuda': ['Central de Ajuda', 'Artigos e orientações de uso do sistema'],
}
export function headForKey(key: string): { title: string; sub: string } {
  const h = SCREEN_HEAD[key]
  if (h) return { title: h[0], sub: h[1] }
  const m = moduleForKey(key)
  let grp = ''
  for (const s of m?.sections ?? []) if ('group' in s && s.items.some((i) => i.key === key)) grp = s.group
  return { title: labelForKey(key), sub: [m?.label, grp].filter(Boolean).join(' › ') }
}
