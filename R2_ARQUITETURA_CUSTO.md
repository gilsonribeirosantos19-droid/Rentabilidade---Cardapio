# R2 — Arquitetura do custo de aquisição (revisão 13/12/2026)

> Status: **revisão de arquitetura aprovada pelo dono (conceito), com 3 ressalvas (ver seção "Ressalvas do dono")**. Nenhuma implementação autorizada. R2 PAUSADA em planejamento — retorno ao cronograma principal.
> Complementa o estudo "R2 — Metodologia AIKO de custo de aquisição" (Claude Doc). As capacidades técnicas planejadas nele ficam **preservadas**.
> Princípio: **simples por fora** (experiência de quem implanta e de quem recebe a nota) e **completo por dentro** (motor).

## Objetivo

O AIKO precisa atender qualquer empresa, de qualquer segmento e regime tributário. A simplificação vale para a experiência do usuário. A arquitetura do motor não é limitada.

## 1. Configuração básica (implantação)

Por empresa e estabelecimento:

| Parâmetro | Exemplos |
|---|---|
| Regime tributário | Simples Nacional · Lucro Presumido · Lucro Real |
| Regime de ICMS | Normal · regime especial (ex.: carga fixa de restaurante) · Simples |
| Tratamento dos créditos tributários | **Independente por tributo** (ICMS, ICMS-ST, IPI, PIS, COFINS e futuramente CBS/IBS): não recupera · recupera integral · recupera proporcional · **não confirmado**. Regra geral por tributo + exceções quando necessário (seção 3) |
| Metodologia de custeio | Custo médio ponderado (atual) · previsto na arquitetura: outras metodologias |

- O crédito **nunca é presumido pelo regime**. O regime informa e o tratamento dos créditos decide. Esse tratamento é um parâmetro explícito e confirmado.

## 2. Configuração padrão

- A metodologia de custo de aquisição segue o **CPC 16**, com parâmetros predefinidos e configuráveis:
  - preço;
  - menos descontos incondicionais;
  - mais frete, seguro, outras despesas, IPI não recuperável e ST;
  - menos os tributos **configurados** como recuperáveis, tributo a tributo.
- **Uma empresa que não recupera créditos opera normalmente, sem configurar regras fiscais complexas.** O motor calcula o custo de aquisição pelos mesmos componentes do CPC 16, sem nenhum desconto de crédito.

## 3. Configuração avançada (opcional, prevista na arquitetura)

- Regras e exceções por **CNPJ, estabelecimento, CFOP, natureza da operação, NCM, CST, origem/destino, categoria, produto e vigência**.
- A precedência vai da regra mais específica para a mais geral: produto, depois NCM/CST/UF, depois categoria, depois natureza/CFOP e, por último, o padrão da empresa/estabelecimento.
- As travas legais são avaliadas antes da hierarquia.
- Regras em conflito são bloqueadas no cadastro, e um empate retém a nota.
- Nada disso é obrigatório na implantação.

## 4. Automação

- **Quem recebe a nota não decide quais impostos compõem o custo.** O motor aplica os parâmetros cadastrados automaticamente, igual nos 4 caminhos: Portal, Monitor, Focus e XML.
- A tela de recebimento continua igual: confere a quantidade, a conversão e o vínculo.

## 5. Metodologia oficial

- Existe **um único custo oficial** de valorização do estoque por empresa e estabelecimento, que alimenta o custo médio, as fichas e o CMV.
- **Visões analíticas** sem duplicar o estoque oficial:
  - **custo bruto de aquisição**: preço com os acréscimos e deduções do CPC 16, antes dos créditos. Não é sinônimo do valor total da nota;
  - **custo líquido de créditos**: o custo bruto menos os tributos configurados como recuperáveis;
  - preço negociado × custo efetivo, para a análise de fornecedores em Compras (registrada no roadmap).

## 6. Segurança

- Parâmetro fiscal não confirmado → **preserva a metodologia atual** e marca o custo como **provisório**, com regularização auditada quando o parâmetro for confirmado.
  - Nunca soma tributo que já está "por dentro" do preço.
  - Não há correção retroativa sem autorização.
- **Não presumir crédito tributário apenas pelo regime da empresa.**
- Toda mudança de parâmetro é versionada pela data de recebimento e não altera o histórico.

## 7. Escalabilidade

- A arquitetura atende restaurantes, supermercados, distribuidoras, indústrias e outros segmentos. O foco inicial é alimentação.
- Aproveita as informações já fornecidas pela contabilidade e evita novas consultas desnecessárias.
- O CD permanece **preparado, sem ativação operacional**.

## Ressalvas do dono (13/12/2026), obrigatórias

1. **Nenhuma regra definitiva por empresa.** Nenhum tratamento fiscal de Joya, Mori, Sushi Ponta Negra ou qualquer outra empresa entra no código. Tudo é **parametrizado e versionado**, permitindo mudar de regime e de benefícios no futuro. As nossas empresas usam a mesma arquitetura e os mesmos recursos de parametrização que os futuros clientes.
2. **O valor total da nota não é sinônimo de custo bruto de aquisição.** A arquitetura preserva 5 conceitos distintos:

   | Conceito | O que é |
   |---|---|
   | Preço negociado | Preço combinado com o fornecedor (unitário, antes de impostos e acréscimos) |
   | Valor financeiro | O que efetivamente se paga ou deve ao fornecedor (total da nota, prazos e condições) |
   | Custo bruto de aquisição | Preço mais os acréscimos do CPC 16 (frete, seguro, ST, IPI não recuperável, outras despesas) menos os descontos incondicionais, antes dos créditos |
   | Custo líquido de créditos | Custo bruto menos os tributos parametrizados como recuperáveis |
   | Custo médio ponderado | Valorização oficial do estoque, formada pelas entradas ao custo oficial |

3. **Créditos configuráveis de forma independente por tributo**, com regra geral e exceções quando necessário. Por exemplo: ICMS recuperável e PIS/COFINS não, ou exceção para uma categoria ou NCM.

## Situação atual das empresas (informação do dono — NÃO é regra; vira parâmetro versionado só após confirmação)

| Empresa | Regime | ICMS | Créditos (situação informada) | Parametrização sugerida enquanto não confirmar |
|---|---|---|---|---|
| Joya | Simples | Simples | Não recupera | Todos os tributos "não recupera" |
| Mori | Presumido | Regime especial (~4%) | Não recupera | Todos os tributos "não recupera" |
| Sushi Ponta Negra | Real (isento PIS/COFINS no AM) | Normal | ICMS **não confirmado** (integral ou proporcional) | ICMS "não confirmado" (custo provisório pelo método atual); PIS/COFINS "não recupera" |
