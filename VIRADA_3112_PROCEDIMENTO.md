# Virada de 31/12/2026 — procedimento da contagem, dos gêmeos e do corte

Última atualização: 29/12/2026. O marco de abertura de janeiro/2027 é o inventário de 31/12, aprovado loja a loja pelo dono.

## 1. Gêmeos (cadastro duplicado do mesmo produto)

Ordem obrigatória por loja. Nenhum passo é pulado e nenhum ajuste é feito à mão.

0. **Cadastro certo na contagem.** O cadastro antigo está inativo e não aparece na lista de contagem; a loja só consegue contar no ativo. Em nomes iguais (ex.: Morango na Paraíba), o ativo é o único que aparece na lista.
1. **Confirmação da loja.** A loja confirma, por escrito, que o físico do gêmeo foi contado inteiro no cadastro principal (o que fica). Sem confirmação, o gêmeo fica como está e não entra nos passos seguintes.
2. **Contagem zero no gêmeo, antes do encerramento.** No inventário de 31/12, o cadastro antigo recebe a contagem 0.
3. **Encerramento pelo motor.** Ao encerrar o inventário, o motor gera **um único ajuste por item**:
   - o gêmeo vai a zero pela própria contagem;
   - o cadastro principal fica com a quantidade contada.
   Não existe lançamento manual extra de baixa; isso evita ajuste duplicado.
4. **Conferência e inativação.**
   - Confere: o saldo do gêmeo é 0, o Kardex mostra um só ajuste e o cadastro principal tem a contagem.
   - Só então o gêmeo é inativado. A rotina só inativa cadastro com saldo zero.

**Restrições:**
- Nenhuma baixa de gêmeo depois de o marco ser aprovado ou de o mês ser fechado, a não ser pelo tratamento de retificação.
- A inativação só acontece com a autorização do dono.

## 2. Telas da conferência de 31/12 (limitação temporária)

Algumas telas ainda cortam o dia às 19:59 de Manaus. A correção delas é uma pendência separada (16 telas). Até essa entrega:

- **Conferir pelas telas já corrigidas:** Kardex, Entradas, Saídas, Histórico de Entradas e Fechamento.
- **Inventário:** a lista de inventários **não** corre risco: todo inventário é gravado às 08:00 da data inicial (conferido em 29/12: 37 de 37). Deixar a data final em branco continua permitido, mas não é necessário. Na virada, cada inventário é identificado pela **loja e pela data de referência 31/12**, conferido no banco.
- **Telas que podem omitir movimento com data efetiva depois das 20h de 31/12:**
  - Saldo de Estoque com data base
  - Movimentação
  - Portal › Estoque (histórico e movimentos)
  - Histórico de Custos
  - Impacto do Custo na Margem
  - Inflação de Insumos
  - Auditoria de Conversão
  - custo da ficha por data

  Hoje, só o ajuste de custo grava a hora real; entradas, saídas, perdas e estornos ficam às 08:00 da data efetiva.
- **Fim da limitação:** quando as 16 telas forem corrigidas e homologadas, esta seção é retirada.

## 3. Como o corte de 31/12 é garantido

O corte não depende de nenhuma tela. Ele é garantido no banco:

1. **Data do inventário.** O inventário de cada loja tem data de contagem 31/12. O encerramento pelo motor grava os ajustes com data efetiva igual à data da contagem.
2. **Fim do dia em Manaus.**
   - O custo médio do fim do dia entra com todo movimento com data efetiva no período, até antes de 00:00 de 01/01 em Manaus. Essa correção foi encerrada em 29/12.
   - O Fechamento usa o dia de Manaus para compras e saídas.
3. **Compra antiga processada depois da contagem.** Uma nota com data anterior a um inventário já encerrado fica retida e só é liberada pela data real do recebimento. Nada entra em dobro.
4. **Unidade convertida depois da contagem.** O encerramento bloqueia até alguém declarar a unidade em que contou. Quando a pessoa responde "não sei", o bloqueio continua até conferir ou recontar.
5. **Marco.**
   - O estoque de abertura de janeiro é o inventário encerrado de 31/12, aprovado loja a loja.
   - O Fechamento de janeiro usa esse marco como estoque inicial.
   - Marco aprovado e mês fechado só mudam por retificação.

## 4. Responsáveis

| Etapa | Responsável |
|---|---|
| Contagem e confirmação dos gêmeos | gerente de cada loja |
| Notas abertas até 31/12 | Compras |
| Encerramento, inativação dos gêmeos e aprovação do marco | dono |
| Conferência por loja antes e depois da contagem | sistema (consulta só leitura), com o resultado apresentado ao dono |
