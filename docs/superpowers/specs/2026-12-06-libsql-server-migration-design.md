# Migração do DB do anime-tracker para SQLite em modo servidor (libsql/sqld)

Data: 2026-12-06 · Repo: `anime-tracker`

## Intenção
Permitir que o anime-tracker use um banco SQLite em modo servidor (sqld/libsql) para viabilizar
blue/green real (dois processos sem writers no mesmo arquivo). Manter compatibilidade com o modo
atual (better-sqlite3 local) como padrão.

## Objetivos
1. `createKnexClient` suporta dois drivers: `better-sqlite3` (default, comportamento atual) e
   `libsql` (cliente `@libsql/client` via dialecto knex, conectando em `libsql://`/`http(s)://`/`file:`).
2. Seleção por config/env: `DB_CLIENT` (`better-sqlite3`|`libsql`) e `DB_URL` (para libsql server);
   `DB_PATH` continua funcionando para o modo arquivo.
3. Pragmas: no better-sqlite3 mantém o caminho atual; no libsql aplica `initCommands` equivalentes
   quando suportados.
4. Testes existentes de DB continuam passando no modo padrão (better-sqlite3/:memory:).
5. Smoke de conexão libsql (file/memory) coberto por teste.

## Não-objetivos
- Subir sqld no compose de produção neste corte (fica como fio seguinte).
- Migrar dados automaticamente do .db local para o servidor.
- Remover better-sqlite3.

## Riscos
- Dialeto knex-libsql é jovem; manter fallback para better-sqlite3.
- Diferenças de pragma/transaction entre drivers.
- Pool/concorrência mudam no modo servidor.
