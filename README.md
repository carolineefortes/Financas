# Finanças Local

Controle de gastos que roda inteiro no navegador do celular e guarda os dados **só no próprio aparelho**.

- Importa extratos e faturas em PDF, CSV e Excel, com tela de revisão antes de qualquer lançamento entrar.
- Classifica por regras editáveis (sem inteligência artificial paga, sem servidor).
- Orçamentos por categoria, assinaturas e recorrentes, comparação entre meses, duplicatas.
- Exporta relatórios em PDF, Excel e CSV, e faz backup do banco (SQLite).
- Funciona sem internet depois da primeira abertura.

Este repositório contém só o código do app e três arquivos de exemplo fictícios (`EXEMPLO_FICTICIO_*`).
Nenhum dado financeiro, nome de pessoa ou orçamento pessoal fica aqui.

## Privacidade

- A página declara uma política de segurança (`Content-Security-Policy`) que só permite carregar arquivos deste mesmo endereço e proíbe conexões com qualquer outro site.
- Extratos são lidos no próprio aparelho (pdf.js, sql.js). O banco fica no armazenamento do app (IndexedDB).
- Apagar o app da tela inicial ou limpar os dados do Safari apaga os dados. Use **Mais → Relatórios e backup → Salvar cópia dos dados** com frequência.

## Publicar no GitHub Pages

1. Crie um repositório público e envie todos os arquivos desta pasta para a raiz (Add file → Upload files).
2. Settings → Pages → Source: *Deploy from a branch* → Branch `main`, pasta `/ (root)` → Save.
3. Abra o endereço `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/` no Safari → Compartilhar → **Adicionar à Tela de Início**.
4. Abra sempre pelo ícone. Em **Mais → Relatórios e backup → Carregar configuração**, carregue seu arquivo pessoal de regras (guarde-o fora do repositório).

## Atualizar o app

Ao trocar arquivos, mude `VERSION` em `sw.js` (por exemplo `financas-v2`) para o celular baixar a versão nova. Os dados não são afetados.

## Bibliotecas incluídas

sql.js 1.x (MIT), pdf.js 4.10 (Apache-2.0), fflate (MIT), jsPDF + jspdf-autotable (MIT), Chart.js 4 (MIT), fonte Archivo (OFL).
