# R2 — Arquitetura do custo de aquisição (revisão 13/12/2026)

> Status: **revisão de arquitetura aprovada pelo dono (conceito)**. Nenhuma implementação autorizada.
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
| Tratamento dos créditos tributários | Para cada tributo (ICMS, PIS/COFINS, IPI e futuramente CBS/IBS): **não recupera** (padrão) · recupera integral · recupera proporcional · **não confirmado** |
| Metodologia de custeio | Custo médio ponderado (atual) · previsto na arquitetura: outras metodologias |

- O crédito **nunca é presumido pelo regime**. O regime informa e o tratamento dos créditos decide. Esse tratamento é um parâmetro explícito e confirmado.

## 2. Configuração padrão

- A metodologia de custo de aquisição segue o **CPC 16**, com parâmetros predefinidos e configuráveis:
  - preço;
  - menos descontos incondicionais;
  - mais frete, seguro, outras despesas, IPI não recuperável e ST;
  - menos os tributos **configurados** como recuperáveis.
- **Uma empresa que não recupera créditos opera normalmente, sem configurar nenhuma regra fiscal.** O custo é o total efetivamente pago, igual ao método atual.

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
  - **custo bruto**, que é o valor da nota;
  - **custo líquido**, que desconta os créditos;
  - preço negociado × custo efetivo, para a análise de fornecedores em Compras (registrada no roadmap).

## 6. Segurança

- Parâmetro fiscal não confirmado → **preserva a metodologia atual** (total pago) e marca o custo como **provisório**, com regularização auditada quando o parâmetro for confirmado.
  - Nunca soma tributo que já está "por dentro" do preço.
  - Não há correção retroativa sem autorização.
- **Não presumir crédito tributário apenas pelo regime da empresa.**
- Toda mudança de parâmetro é versionada pela data de recebimento e não altera o histórico.

## 7. Escalabilidade

- A arquitetura atende restaurantes, supermercados, distribuidoras, indústrias e outros segmentos. O foco inicial é alimentação.
- Aproveita as informações já fornecidas pela contabilidade e evita novas consultas desnecessárias.
- O CD permanece **preparado, sem ativação operacional**.

## Situação atual das empresas (informação do dono, a confirmar na ficha de parâmetros)

| Empresa | Regime | ICMS | Créditos | Efeito |
|---|---|---|---|---|
| Joya | Simples | Simples | Não recupera | Configuração padrão: custo = total pago |
| Mori | Presumido | Regime especial (~4%) | Não recupera | Configuração padrão: custo = total pago |
| Sushi Ponta Negra | Real (isento PIS/COFINS no AM) | Normal | ICMS **não confirmado** (integral ou proporcional) | Fica **provisório** (total pago) até a confirmação |
