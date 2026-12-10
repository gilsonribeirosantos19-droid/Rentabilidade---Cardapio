# Arquitetura de Dados — Aiko Sistema

> Documento técnico de referência. Define o **padrão oficial** de como os dados
> fluem entre cadastros, movimentações e relatórios, e as **fórmulas** que todos
> os módulos devem seguir. Atualizar este arquivo sempre que uma regra mudar.
>
> **Processo obrigatório de mudança:** ver [METODOLOGIA_DESENVOLVIMENTO.md](METODOLOGIA_DESENVOLVIMENTO.md)
> (7 etapas proporcionais ao risco + premissas permanentes).

Última revisão: 2026-06-07 (gerado a partir da auditoria de arquitetura).

---

## 1. Visão geral

- **Stack:** HTML/CSS/JS puro + Supabase (PostgREST). Sem framework, sem servidor.
- **Multi-tenant:** tudo filtra por `tenant_id`. Hoje opera com tenants fixos
  (padrão `00000000-0000-0000-0000-000000000001` e Mori Izakaya `33e81daf-...`).
- **Multi-loja:** estoque é por **loja** (`loja_id`). Cadastros (insumos, fichas)
  são **globais** do tenant (sem `loja_id`).
- **Chaves:** telas internas (admin) usam `service_role`; o portal do gerente
  (`loja.html`) e telas de operador usam a chave **anon** (RLS aplicado → todo
  insert/upsert precisa de `tenant_id`).

---

## 2. Tabelas principais

| Tabela | Por loja? | Papel |
|---|---|---|
| `insumos` | não (global) | Cadastro de matéria-prima. `codigo_interno` (sequencial), `preco_compra`, `rendimento_pct`, `categoria`, `participa_cmv`, `tipo_baixa`, `unidade_medida`. |
| `fichas_tecnicas` | não | Receitas. `preco_venda`, `rendimento_porcoes`, `insumo_vinculado_id` (processados). |
| `itens_ficha` | não | Ingredientes da ficha: `ficha_id`, `insumo_id`, `quantidade_g`. |
| `saldo_estoque` | **sim** | Posição atual: `quantidade`, **`custo_medio`**. Chave única `(tenant_id, insumo_id, loja_id)`. |
| `entradas_estoque` | sim | Entradas: `quantidade`, `custo_unitario` (por unidade de estoque), `tipo` (nfe/manual/ajuste), `nfe_numero`. |
| `saidas_estoque` | sim | Saídas: `quantidade`, `tipo` (consumo/perda/vencimento/transferencia/descarte/ajuste), `motivo`. |
| `historico_custo` | sim | Auditoria de variação de custo a cada entrada. |
| `insumo_fornecedores` | não | Vínculo item↔fornecedor: `codigo_fornecedor`, `embalagem_descricao`, **`qtd_por_embalagem`** (conversão), `preco_unitario`, `embalagem_padrao`. |
| `fornecedores` | não | Cadastro de fornecedores (`cnpj`). |
| `nfe_recebidas` | não | NF-e recebidas (FocusNFe). `status` (em_transito/pronta/aguard_vinculacao/processada). |
| `nfe_itens` | não | Itens da NF-e. `vinculacao_id` → `insumo_fornecedores.id`. |
| `vinculos_nfe` | não | Auto-match NF-e→insumo (`fator_conversao`). ⚠️ duplica `qtd_por_embalagem`. |
| `vendas_item` | (ver §7) | Vendas do PDV: `produto_nome`, `ficha_id`, `quantidade`, `valor_total`, `custo_unitario`. |
| `pedidos_compra` / `itens_pedido` | loja no pedido | Solicitações/pedidos de compra. |
| `perdas` / `perdas_itens` | loja na perda | Perdas lançadas no portal. |
| `inventarios` / `inventario_itens` | sim | Contagem de inventário (`qtd_contada`). |

---

## 3. Mapa módulo → tabelas (R = lê, W = grava)

| Módulo (arquivo) | Lê | Grava |
|---|---|---|
| Insumos (`insumos.html`) | insumos, saldo_estoque | insumos |
| Fichas Técnicas (`fichas_tecnicas.html`) | fichas_tecnicas, itens_ficha, insumos | fichas_tecnicas, itens_ficha, insumos (`preco_compra`) |
| Estoque (`estoque.html`) | tudo de estoque + nfe + vínculos | saldo_estoque, entradas_estoque, saidas_estoque, inventarios, historico_custo, insumo_fornecedores |
| Fiscal (`fiscal.html`) | nfe_*, insumo_fornecedores, insumos, fornecedores | nfe_*, vinculos_nfe, insumo_fornecedores, entradas_estoque, saldo_estoque, historico_custo |
| Entradas Processadas (`entradas_processadas.html`) | nfe_recebidas, nfe_itens, entradas/saidas | entradas_estoque (estorno), saldo_estoque (estorno), nfe_recebidas |
| Compras (`compras.html`) | pedidos_compra, itens_pedido, insumo_fornecedores, grupos_compra | pedidos_compra, itens_pedido |
| CMV (`cmv.html`) | fichas, itens_ficha, insumos, saidas_estoque, saldo_estoque | — (só leitura) |
| PDV (`pdv.html`) | vendas_item, fichas, itens_ficha, insumos | vendas_item |
| Relatórios (`relatorios.html`) | saidas, entradas, fichas, insumos | — (só leitura) |
| Portal (`loja.html`) | insumos, fichas, estoque | inventario_itens, saidas/entradas, pedidos, perdas (com `tenant_id`) |

---

## 4. Fórmulas oficiais

### 4.1 Custo médio (ponderado) — PADRÃO ÚNICO
A cada **entrada**:
```
custo_medio_novo = (qtd_ant × custo_medio_ant + qtd_entrada × custo_entrada)
                   / (qtd_ant + qtd_entrada)
```
- **Saída NÃO altera o custo médio** (só reduz quantidade).
- Em recálculo do zero (estorno, saldo por data): `custo_medio = Σ(qtd × custo) / Σ(qtd)` sobre as **entradas restantes** (equivalente à ponderada).

#### 4.1.1 Requisito OBRIGATÓRIO da futura estabilização do motor de custos — ordem determinística (aprovado pelo dono em 10/12/2026; NÃO implementar antes dessa etapa)
- O sistema deve ter uma **sequência determinística de movimentações**, que respeite a **ordem efetiva de processamento**, para que todo recálculo **reproduza exatamente** os custos.
- Vale **inclusive** quando houver **entradas e ajustes de custo registrados no mesmo horário**: o empate de horário nunca pode deixar a ordem a critério do banco.
- **Achado de origem (10/12/2026):** hoje `custo_medio_ate` ordena por `criado_em` e, no empate, só garante "entrada antes de saída". Entre movimentos do mesmo tipo no mesmo instante, a ordem pode variar conforme o plano de execução da consulta. No teste da regra do CD, isso gerou 101 itens com diferença **apenas na última casa decimal**: maior diferença < R$ 0,000000001 por unidade e R$ 0,00 sobre o estoque. **Sem relevância financeira hoje**, mas um ajuste de custo (`quantidade = 0`) empatado com uma entrada poderia mudar o valor de fato.

### 4.2 Saldo de estoque
```
saldo_qtd = Σ entradas − Σ saídas        (por insumo + loja)
valor_em_estoque = saldo_qtd × custo_medio
```

### 4.3 Conversão NF-e → estoque
```
qtd_estoque  = qtd_da_nota × qtd_por_embalagem
custo_unit   = valor_unitario_da_nota ÷ qtd_por_embalagem   (por unidade de estoque)
```
Ex.: caixa com 24 un × 2 caixas = 48 un. | Caixa de 9 kg × 4 = 36 kg.
Auto-preenchimento lê o nome da embalagem ("CAIXA C/ 9 KG"→9, "20x900ml"→18 L).

### 4.4 CMV Real
```
CMV_real = Σ (saídas de consumo × custo_medio)
```
⚠️ Hoje as saídas de consumo são **manuais** (PDV não baixa estoque) — ver §7.

### 4.5 CMV Teórico
```
consumo_teorico(insumo) = Σ vendas × (quantidade_g do insumo na ficha ÷ rendimento_porcoes)
CMV_teorico = Σ (consumo_teorico × custo_medio)
```

### 4.6 Sugestão de compras
```
sugestao = max(0, consumo_medio_diario × dias_cobertura − estoque_atual)
consumo_medio_diario = Σ(saídas de consumo no período) ÷ dias_do_periodo
```

### 4.7 Curva ABC (por faturamento)
```
ordena produtos por faturamento desc; acumula %:
  A = acumulado ≤ 80% | B = ≤ 95% | C = resto
```

### 4.8 Engenharia de cardápio
```
popularidade = quantidade_vendida ≥ média_de_quantidade
margem = (faturamento − custo) / faturamento ≥ média_de_margem
  alta pop. + alta margem = Joia | alta pop. + baixa margem = Estrela
  baixa pop. + alta margem = Abacaxi | baixa + baixa = Quebra-cabeça
```

### 4.9 Transferência entre lojas (movimento, NÃO consumo)
Uma saída tipo `transferencia` cria **DOIS** movimentos (transferência completa):
- **Saída** na loja de origem (reduz saldo), com o `custo_medio` da origem.
- **Entrada** na loja de destino (tipo `transferencia`), carregando o **MESMO** custo (média ponderada no destino).

O custo **"viaja junto"** com a mercadoria. Por isso **transferência NÃO entra no CMV** nem no consumo médio — vira CMV só quando o **destino consumir** (senão contaria 2×). Implementado em `estoque.html` (`salvarSaida`).

> ⚠️ **Divergência conhecida (10/12/2026):** hoje o Fechamento valoriza a **entrada** de transferência pelo custo gravado na entrada, mas a **saída** pelo custo médio do **final do mês** da origem. As duas pontas podem não se anular no consolidado. **Não presumir que a diferença é pequena** — depende do volume de transferências e da variação de custo no período. Correção = requisito obrigatório da **E2.7** (abaixo).

#### 4.9.1 Requisitos OBRIGATÓRIOS da E2.7 — transferências pelo motor central de estoque (aprovado pelo dono em 10/12/2026)
1. O **custo da transferência é definido no momento da movimentação**, pelo **custo médio válido da unidade de origem** naquele instante.
2. O **valor da saída na origem é exatamente igual ao valor da entrada no destino** (mesma quantidade × mesmo custo unitário).
3. O **custo da transferência fica registrado no histórico** da movimentação (as duas pontas, no razão do estoque).
4. O **Fechamento usa o valor registrado na transferência**, e **não** o custo médio do final do mês.
5. A **entrada participa normalmente do custo médio ponderado** da unidade de destino.
6. As **transferências internas se anulam corretamente no consolidado** da empresa.
7. **Estornos e correções preservam a rastreabilidade das duas pontas** (contra-lançamento ligado à transferência original; nunca apagar uma ponta só).

### 4.10 Finalidade da unidade — CD × unidade de venda (aprovado em 10/12/2026)
- A finalidade vem de **`lojas.is_cd`** (Configurações › Lojas › "Esta loja é um CD"). **Nunca** decidir pelo nome da unidade — um CD novo é só marcar a opção.
- No front: `useLoja()` expõe `lojasVenda` e `cdIds` (`app/src/lib/loja.tsx`). No banco: `custo_medio_ate(p_tenant, p_ate, p_loja, p_so_venda)` — com `p_so_venda = true` e sem loja, ignora as unidades CD; o padrão (`false`) mistura todas, inclusive o CD.
- **O CD NÃO entra em:** custo teórico dos pratos, Engenharia de Cardápio, média de "Todas" na Precificação, CMV teórico sobre vendas — **mesmo depois de começar a receber mercadoria**.
- **O CD TEM normalmente:** estoque, custo médio oficial, Kardex, transferências e **custo teórico dos processados** que produzir.
- **Impacto na Margem:** as **notas de compra do CD continuam valendo** como preço pago (quando o CD operar, é ele que compra). Transferência nunca conta como compra.
- **Três visões de CMV — não confundir:**
  1. **CMV Teórico dos pratos** → só unidades de venda.
  2. **CMV Real das lojas** → movimentações de cada unidade de venda (é o que a tela CMV Teórico × Real compara com o teórico).
  3. **CMV Real consolidado da empresa** → toda a estrutura de estoque, **inclusive o CD** (perdas, descartes e divergências do CD contam), **eliminando as transferências internas** para não duplicar. Base: Fechamento (que inclui o CD e separa EntT/SaiT). **Nunca excluir o CD de todas as análises de CMV Real.**
- **Diferenciar** a **variação do preço de compra no CD** (notas fiscais) do **impacto efetivo no custo médio das lojas** (entradas de transferência + razão do estoque com custo antes/depois). Hoje a arquitetura guarda os dois; uma visão própria do segundo fica para etapa futura.

---

## 5. ⭐ Fonte ÚNICA de custo (REGRA OFICIAL)

> **A fonte oficial de custo de um insumo é `saldo_estoque.custo_medio`** (da loja).
> Fallback, nesta ordem, só quando não houver custo médio:
> 1. `saldo_estoque.custo_medio`
> 2. `insumo_fornecedores.preco_unitario` (último preço de compra)
> 3. `insumos.preco_compra`

**Todo** relatório que precisa de custo (CMV por produto, Engenharia, CMV teórico/real,
ficha técnica) deve usar a **mesma função** `custoDoInsumo(insumoId, lojaId)` seguindo
essa ordem. É proibido cada tela inventar a própria fonte.

> Status: ✅ **implementado** — `custoDoInsumo()` / `custoFichaPorcao()` / `custoVendaItem()`
> em `utils.js`; PDV e CMV usam essa fonte única (mesmo CMV para o mesmo produto em todas as telas).

---

## 6. Padrões e validações obrigatórias

- Sempre filtrar por `tenant_id`. Estoque/movimentação sempre por `loja_id`.
- Conversão de embalagem **nunca** deve cair em fator 1 silencioso — avisar se faltar.
- Entrada exige `custo_unitario > 0`. Saída de perda exige `motivo`.
- Venda deveria exigir ficha técnica (ou custo) — senão CMV/ margem ficam falsos.
- Não permitir estoque negativo (parâmetro `permitir_negativo`, padrão **false**).

---

## 7. ⚠️ Divergências conhecidas (a corrigir)

1. ✅ **RESOLVIDO** — CMV usa fonte única de custo (`custoDoInsumo`) no PDV e no CMV.
2. **Venda (PDV) não baixa estoque** — `vendas_item` não gera `saidas_estoque`.
   Logo o **CMV Real não reflete vendas** e o "Teórico × Real" não fecha.
   ⏸️ Adiado: PDV ainda não será integrado. Quando for: o "código PDV" deve ficar numa
   **camada/de-para SEPARADA** (preferência do usuário — **não** misturar na ficha técnica).
   Os cadastros atuais (insumos/fichas) continuam válidos — a integração só adiciona a ligação,
   sem refazer cadastro.
3. ✅ **RESOLVIDO** — Custo por período (modo Everest): `custoMedioNaData()` reconstrói o
   custo médio na data. CMV, Movimentação e Fechamento usam o custo **da época** (fim do
   período filtrado; início p/ saldo anterior). Kardex já usava o custo do momento.
4. ✅ **RESOLVIDO** — Inventário gera movimento de ajuste (entrada/saída tipo `ajuste`),
   rastreável no Kardex/Movimentação, preservando o custo médio.
5. ✅ **RESOLVIDO (fator)** — o auto-reconhecimento de NF-e lê o fator SEMPRE do cadastro
   (`insumo_fornecedores.qtd_por_embalagem`); `vinculos_nfe.fator_conversao` virou só fallback
   legado, então não dá mais pra dessincronizar. (Custo em `preco_compra` × `custo_medio` segue
   como nota — são campos com papéis diferentes, não duplicação real.)
6. ✅ **RESOLVIDO** — Painel de Divergências em Análises (`divergencias.html`).
7. `vendas_item` possivelmente sem `loja_id` — risco ao operar com mais de uma loja.

---

## 8. Roadmap de padronização

1. ✅ `custoDoInsumo()` + PDV/CMV na fonte única (§7.1).
2. ⏸️ Elo Venda↔Estoque (§7.2) — adiado (PDV não integrado ainda).
3. ✅ Painel de Divergências (§7.6).
4. ✅ Inventário com ajuste rastreável (§7.4).
5. ✅ Fator de conversão: fonte única no cadastro — auto-reconhecimento lê do `insumo_fornecedores` (§7.5).
6. ✅ Custo por período (Everest) — CMV + Movimentação + Fechamento (§7.3).
