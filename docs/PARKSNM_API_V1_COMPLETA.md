# ParksNM — Documentação Completa da API (`v1`)

> **Objetivo:** Permitir que integrações externas (ERP, bots, dashboards NOC, portais de campo, Zabbix/Grafana e automações internas) **substituam o Client Desktop** em leitura, monitoramento, histórico SQLite, alertas em tempo real e operações controladas de ONU.  
> **Versão base:** `3.9.4` (SQLite WAL Schema `v4`)  
> **Base URL:** `http://<PARKSNM_HOST>:18200` (ou `https://` quando TLS estiver habilitado)  
> **Especificação OpenAPI 3.1.0:** `GET /api/v1/openapi.json`  
> **Guia enxuto anterior (mantido):** [API.md](API.md)

---

## Índice

1. [Onde Conseguir e Gerenciar Chaves de API](#1-onde-conseguir-e-gerenciar-chaves-de-api)
2. [Arquitetura, Segurança & Isolamento](#2-arquitetura-segurança--isolamento)
3. [Matriz Completa de Escopos & Perfis Recomendados](#3-matriz-completa-de-escopos--perfis-recomendados)
4. [Referência Completa de Endpoints (`/api/v1/*`)](#4-referência-completa-de-endpoints-apiv1)
   - [4.1 Sistema, Topologia & Presets](#41-sistema-topologia--presets)
   - [4.2 OLTs, PONs, Desprovisionadas & Blacklist](#42-olts-pons-desprovisionadas--blacklist)
   - [4.3 ONUs, Histórico Individual, Erros Físicos & Badges](#43-onus-histórico-individual-erros-físicos--badges)
   - [4.4 Quedas, Flaps, Degradação Óptica & Inativas Crônicas](#44-quedas-flaps-degradação-óptica--inativas-crônicas)
   - [4.5 Inventário Paginado & Busca Instantânea (FTS5)](#45-inventário-paginado--busca-instantânea-fts5)
   - [4.6 Massivas, Alarmes, Auditoria & Manutenções](#46-massivas-alarmes-auditoria--manutenções)
   - [4.7 Achados Autônomos & Anotações Universais](#47-achados-autônomos--anotações-universais)
   - [4.8 Diagnóstico ao Vivo & Operações Controladas de ONU](#48-diagnóstico-ao-vivo--operações-controladas-de-onu)
   - [4.9 Stream em Tempo Real (SSE)](#49-stream-em-tempo-real-sse)
5. [Playbooks de Integração ("Substituindo o Client")](#5-playbooks-de-integração-substituindo-o-client)
6. [Códigos HTTP de Erro](#6-códigos-http-de-erro)
7. [Exemplos Prontos (cURL, Python & Node.js)](#7-exemplos-prontos-curl-python--nodejs)

---

## 1. Onde Conseguir e Gerenciar Chaves de API

Você tem **3 formas oficiais** de gerar, listar e revogar chaves de API (todas exigem privilégio **Admin** ou **Servidor local**):

### Opção A — Pela Interface (Admin / Web) *(recomendada)*
1. Abra o ParksNM como **Admin** (ou Servidor) e acesse **Configurações**.
2. Role até o card **Chaves de API Pública (`/api/v1/*`)**.
3. Preencha o **Nome** da integração (ex.: `Zabbix`, `Portal Campo`, `Bot Massivas`) e o limite **RPM** (`10`–`2000`, padrão `120`).
4. Clique em um **Preset** (`Leitura Completa`, `NOC / Alertas` ou `Integração Total (+ONU)`) ou marque os escopos manualmente.
5. Clique em **Gerar Nova Chave** e **copie imediatamente** — por segurança, a chave em texto plano aparece **uma única vez**.
6. Para cancelar uma integração, clique em **Revogar** ao lado da chave.

### Opção B — Via CLI Headless no Servidor Linux (`parksnm-ctl`)
Conectado via SSH no servidor central:

```bash
# Listar todas as chaves cadastradas (exibe apenas o prefixo, nunca o segredo)
sudo -u parksnm /opt/parksnm-server/node/bin/node \
  /opt/parksnm-server/build/parksnm-ctl.cjs \
  --data-dir /var/lib/parksnm \
  api-key list

# Criar chave somente leitura completa (pnm_ro_...)
sudo -u parksnm /opt/parksnm-server/node/bin/node \
  /opt/parksnm-server/build/parksnm-ctl.cjs \
  --data-dir /var/lib/parksnm \
  api-key create \
  --name "Dashboard Grafana" \
  --scopes read:inventory,read:telemetry,read:alerts,read:findings,read:annotations \
  --rpm 240

# Criar chave de integração operacional com controle de ONU (pnm_rw_...)
sudo -u parksnm /opt/parksnm-server/node/bin/node \
  /opt/parksnm-server/build/parksnm-ctl.cjs \
  --data-dir /var/lib/parksnm \
  api-key create \
  --name "ERP Provisionamento" \
  --scopes read:inventory,read:telemetry,read:diagnostics,write:onu \
  --rpm 120

# Revogar chave imediatamente
sudo -u parksnm /opt/parksnm-server/node/bin/node \
  /opt/parksnm-server/build/parksnm-ctl.cjs \
  --data-dir /var/lib/parksnm \
  api-key revoke --id key-a1b2c3d4e5f6
```

### Opção C — Via HTTP Administrativo (`requireAdminOrCtl`)
- `GET /api/ctl/api-keys` — lista chaves (`id`, `name`, `keyPrefix`, `scopes`, `rateLimitRpm`, `createdBy`, `createdAt`, `lastUsedAt`, `expiresAt`, `revokedAt`).
- `POST /api/ctl/api-keys` — cria chave com `{ "name", "scopes", "rateLimitRpm", "expiresAt" }`.
- `DELETE /api/ctl/api-keys/:id` — revoga a chave (`HTTP 404` se inexistente ou já revogada).

---

## 2. Arquitetura, Segurança & Isolamento

- **SQLite WAL V4 (zero SSH em leitura):** inventário, histórico óptico, erros físicos (`BIP8`, `FEC`, `CRC`, `PON`), quedas, flaps, degradação, inativas crônicas, achados, anotações e busca FTS5 respondem em milissegundos diretamente do SQLite.
- **Autenticação:** envie a chave em **um** dos cabeçalhos abaixo:
  ```http
  X-API-Key: pnm_ro_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
  ```
  ou
  ```http
  Authorization: Bearer pnm_ro_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
  ```
  *(Sessões autenticadas de operador também funcionam; perfis `readonly` são bloqueados com `403` em escopos `write:*`.)*
- **Prefixo automático:** `pnm_ro_` (somente `read:*`) ou `pnm_rw_` (ao menos um `write:*`).
- **Armazenamento:** apenas hash **SHA-256** comparado via `crypto.timingSafeEqual`.
- **Bloqueio de escopo externo:** qualquer chave `pnm_*` é **automaticamente rejeitada (`HTTP 403`)** fora de `/api/v1/*` — nunca acessa CLI livre, terminal SSH interativo, `/api/config` ou gestão de usuários/cluster.
- **Rate limit:** token-bucket por chave (`10`–`2000` req/min → `HTTP 429` ao exceder).
- **Auditoria total:** toda escrita e diagnóstico via API fica gravado em `audit-logs` com ator `apikey:<nome>`.

---

## 3. Matriz Completa de Escopos & Perfis Recomendados

### Escopos individuais

| Escopo | Tipo | O que libera |
|---|---|---|
| `read:inventory` | Leitura | OLTs, PONs, ONUs, histórico OLT/ONU, Raio-X PON, erros físicos, badges em lote, inventário SQL e busca FTS5 |
| `read:telemetry` | Leitura | Saúde/métricas SQLite, topologia consolidada, presets, desprovisionadas, blacklist, quedas, flaps, degradação óptica, inativas crônicas, auditoria e lista de manutenções |
| `read:alerts` | Leitura | Massivas ativas, analytics de quedas, alarmes operacionais e stream SSE |
| `write:alerts` | Escrita | Reanálise imediata de massivas, confirmar ou descartar possível massiva |
| `read:findings` | Leitura | Achados autônomos do `NetworkAnalyzer` |
| `write:findings` | Escrita | Reconhecer (`ack`) achados autônomos |
| `read:annotations` | Leitura | Anotações universais (OLT/PON/ONU/CTO/Global) |
| `write:annotations` | Escrita | Criar, editar e excluir anotações universais |
| `read:diagnostics` | Leitura ao vivo | Ping ICMP/TCP sob demanda na OLT e inspeção somente leitura de ONU (grava sinal + erros no SQLite V4) |
| `write:onu` | Escrita controlada | Provisionar/editar ONU, reabilitar, aplicar preset em 1 ONU, substituir serial, remover ONU, desduplicar e limpar blacklist |
| `write:maintenance` | Escrita | Cancelar janelas de manutenção agendadas |

### Perfis prontos recomendados

| Caso de Uso | Prefixo | Escopos |
|---|---|---|
| **Grafana / Zabbix / BI** | `pnm_ro_` | `read:inventory,read:telemetry,read:alerts,read:findings` |
| **Bot de Massivas NOC** | `pnm_rw_` | `read:alerts,read:inventory,write:alerts` |
| **Portal / App Técnico de Campo** | `pnm_rw_` | `read:inventory,read:telemetry,read:diagnostics,read:annotations,write:annotations,write:onu` |
| **ERP / Auto-Provisionamento** | `pnm_rw_` | `read:inventory,read:telemetry,read:diagnostics,write:onu` |
| **Auditoria & Compliance** | `pnm_ro_` | `read:telemetry,read:findings,read:annotations` |

---

## 4. Referência Completa de Endpoints (`/api/v1/*`)

> **Atenção:** sempre encodar a barra `/` em interfaces GPON (`gpon1/6` → `gpon1%2F6`).

### 4.1 Sistema, Topologia & Presets

| Método | Rota | Escopo | Descrição |
|---|---|---|---|
| `GET` | `/api/v1/openapi.json` | *(chave válida)* | Especificação OpenAPI `3.1.0` completa com `securitySchemes` e `x-scopes` |
| `GET` | `/api/v1/system/health` | `read:telemetry` | Versão, `buildId`, uptime, memória Node, stats SQLite WAL, percentis de latência (`P50`/`P95`/`P99`) e clientes SSE/WS |
| `GET` | `/api/v1/system/topology` | `read:telemetry` | Totais globais (`oltsOnline`, `active`, `inactive`, `invalid`, `unconfigured`, `blacklist`, `activeMassivesCount`) e resumo de cada OLT |
| `GET` | `/api/v1/presets` | `read:telemetry` | Perfis/presets de provisionamento ONU normalizados |

Exemplo `GET /api/v1/system/topology`:
```json
{
  "ok": true,
  "generatedAt": "2026-12-22T15:00:00.000Z",
  "totals": {
    "oltsTotal": 12,
    "oltsOnline": 12,
    "oltsOffline": 0,
    "active": 5840,
    "inactive": 612,
    "invalid": 42,
    "totalOnus": 6494,
    "unconfigured": 9,
    "blacklist": 4
  },
  "activeMassivesCount": 0,
  "olts": [
    {
      "id": "olt1",
      "name": "OLT-01",
      "alias": "OLT-01",
      "originGroup": "SITE-A",
      "status": "online",
      "latencyMs": 2.8,
      "availabilityPct": 99.9,
      "cpuPct": 11.2,
      "ramPct": 54,
      "totals": { "active": 520, "inactive": 45, "invalid": 4, "total": 569 },
      "unconfiguredCount": 1,
      "blacklistCount": 0
    }
  ]
}
```

---

### 4.2 OLTs, PONs, Desprovisionadas & Blacklist

| Método | Rota | Escopo | Query / Params | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/olts` | `read:inventory` | — | Lista OLTs monitoradas com status, latência, disponibilidade, CPU/RAM e totais |
| `GET` | `/api/v1/olts/:oltId` | `read:inventory` | — | Detalhe completo da OLT (`version`, `inventory`, `uptime`, `cpu`, `memory`, `pons`, `interfaces`, `maturity`) |
| `GET` | `/api/v1/olts/:oltId/history` | `read:inventory` | `days=1..90` (padrão `7`) | Série temporal de saúde, eventos, quedas, flaps e degradação óptica da OLT |
| `GET` | `/api/v1/olts/:oltId/pons` | `read:inventory` | — | Lista portas PON com `act`, `ina`, `inv`, `tot`, tráfego `rxKbps`/`txKbps`, `flaps24h` e `maturityDays` |
| `GET` | `/api/v1/olts/:oltId/pons/:iface/onus` | `read:inventory` | `iface` URL-encoded | Todas as ONUs da PON enriquecidas com objeto `stability` (score, sparkline, erros, duplicidade) |
| `GET` | `/api/v1/olts/:oltId/pons/:iface/xray` | `read:inventory` | `days=1..90` (padrão `7`) | Raio-X qualitativo da porta PON (KPIs, erros físicos, duplicadas, `onus[]` e `ponErrorSeries[]`) |
| `GET` | `/api/v1/unconfigured` | `read:telemetry` | `oltId` (opcional) | Lista ONUs desprovisionadas em todas as OLTs |
| `GET` | `/api/v1/blacklist` | `read:telemetry` | `oltId` (opcional) | Lista ONUs em blacklist por OLT |

---

### 4.3 ONUs, Histórico Individual, Erros Físicos & Badges

| Método | Rota | Escopo | Query / Body | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/onus/:serial` | `read:inventory` | — | Dossiê instantâneo zero-SSH (`inventory`, `live`, `flaps`, `stability`, `findings`, `annotations`) |
| `GET` | `/api/v1/onus/:serial/history` | `read:inventory` | `days=1..90` (padrão `30`) | Dossiê SQLite V4 completo (`opticalSeries`, `errorSeries`, `drops`, `causeBreakdown`, `uptimeBuckets`, `duplicateLocations`) |
| `GET` | `/api/v1/onus/errors` | `read:inventory` | `oltId`, `limit=1..500` (padrão `100`) | ONUs com erros físicos GPON (`bip8Errors`, `fecUncorrected`, `crcErrors`, `lastErrorDelta`) |
| `POST` | `/api/v1/onus/stability-badges` | `read:inventory` | `{ "serials": ["..."] }` (máx. `500`) | Consulta em lote de score de estabilidade, classificação, `sparkRx`, `isDuplicate` e `lastErrorDelta` |

---

### 4.4 Quedas, Flaps, Degradação Óptica & Inativas Crônicas

| Método | Rota | Escopo | Query | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/drops` | `read:telemetry` | `serial`, `oltId`, `iface`, `cause`, `from`, `to`, `includeRecovered=1\|0`, `limit=1..500`, `offset` | Histórico paginado de quedas reais no SQLite V4 (sem ruído ping-pong nem `<15s`) |
| `GET` | `/api/v1/flaps/onus` | `read:telemetry` | `oltId`, `iface`, `minFlaps24h=1`, `limit=1..500` | Ranking de ONUs com maior número de flaps |
| `GET` | `/api/v1/flaps/pons` | `read:telemetry` | `limit=1..500` | Ranking de portas PON com maior instabilidade |
| `GET` | `/api/v1/reports/optical-degradation` | `read:telemetry` | `days=1..90`, `oltId`, `minDeltaDb=1.5`, `limit=1..500` | Relatório comparativo de degradação óptica (`RX dBm`) |
| `GET` | `/api/v1/onus/chronic-inactive` | `read:telemetry` | `limit=1..500` (padrão `200`) | Lista ONUs inativas crônicas (offline prolongado no histórico próprio) |

---

### 4.5 Inventário Paginado & Busca Instantânea (FTS5)

| Método | Rota | Escopo | Query | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/inventory/onus` | `read:inventory` | `oltId`, `pon`, `status`, `chronic`, `q`, `limit=200`, `offset=0` | Consulta paginada e indexada no inventário SQLite V4 |
| `GET` | `/api/v1/search` | `read:inventory` | `q`, `limit=1..200` (padrão `40`) | Busca global instantânea via **SQLite FTS5** (serial, alias, OLT, PON, anotações) sem SSH |

---

### 4.6 Massivas, Alarmes, Auditoria & Manutenções

| Método | Rota | Escopo | Query / Body | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/alerts/massives` | `read:alerts` | `tier=possible,confirmed`, `includeVerifying=1\|0` | Massivas ativas com `manuallyConfirmed`, `autoConfirmed`, `confirmSource` (`pending`\|`manual`\|`auto_historical`), `autoConfirmEvidence`, `historySpanDays`, `excludedNoiseSummary` |
| `GET` | `/api/v1/alerts/massives/analytics` | `read:alerts` | `windowHours=24`, `oltId`, `iface`, `cause`, `search`, `from`, `to`, `activeOnly` | Analytics consolidado de quedas e incidentes |
| `POST` | `/api/v1/alerts/massives/scan` | `write:alerts` | — | Dispara reanálise imediata de massivas no servidor |
| `POST` | `/api/v1/alerts/massives/:id/confirm` | `write:alerts` | `{ "note": "..." }` | Confirma manualmente uma possível massiva (auditado + emite SSE `massive.confirmed`) |
| `POST` | `/api/v1/alerts/massives/:id/dismiss` | `write:alerts` | `{ "reason": "..." }` | Descarta manualmente uma possível massiva (auditado + emite SSE `massive.resolved`) |
| `GET` | `/api/v1/alarms` | `read:alerts` | filtros opcionais | Lista alarmes operacionais e escopos silenciados (`muted`) |
| `GET` | `/api/v1/audit-logs` | `read:telemetry` | `date`, `category`, `action`, `actor`, `limit=1..500` | Consulta logs estruturados de auditoria |
| `GET` | `/api/v1/maintenance` | `read:telemetry` | — | Lista janelas de manutenção agendadas e concluídas |
| `POST` | `/api/v1/maintenance/:id/cancel` | `write:maintenance` | — | Cancela manutenção agendada (auditado) |

> **Regra de auto-confirmação de massivas:** `autoConfirmed: true` (`confirmSource: "auto_historical"`) ocorre **apenas** com `historySpanDays >= 7`, `roundsConfirmed >= 3`, queda simultânea coerente de ONUs online e `0` colisões de duplicidade ativa. ONUs previamente offline são descartadas quando o histórico da PON tem `< 7` dias.

---

### 4.7 Achados Autônomos & Anotações Universais

| Método | Rota | Escopo | Query / Body | Descrição |
|---|---|---|---|---|
| `GET` | `/api/v1/findings` | `read:findings` | `state=active\|open\|acknowledged\|resolved\|all`, `category`, `severity`, `oltId`, `serial`, `limit=200` | Achados autônomos (`optical_critical`, `duplicate_serial_across_olts`, `gpon_phy_errors_rising`, etc.) |
| `POST` | `/api/v1/findings/:id/ack` | `write:findings` | — | Reconhece achado autônomo (`404` se inexistente/encerrado) |
| `GET` | `/api/v1/annotations` | `read:annotations` | `scopeType`, `scopeKey`, `oltId`, `vipOnly=1`, `ignoreInMassivaOnly=1`, `limit=500` | Lista anotações universais |
| `POST` | `/api/v1/annotations` | `write:annotations` | `{ scopeType, scopeKey, noteType, title, content, tags, vip, ignoreInMassiva }` | Cria/atualiza anotação (emite SSE `annotation.updated`) |
| `PUT` | `/api/v1/annotations/:id` | `write:annotations` | mesmo body do `POST` | Atualiza anotação existente |
| `DELETE` | `/api/v1/annotations/:id` | `write:annotations` | — | Remove anotação (emite SSE `annotation.updated`) |

---

### 4.8 Diagnóstico ao Vivo & Operações Controladas de ONU

> Todas as ações abaixo são **auditadas** (`apikey:<nome>`) e **nunca** expõem terminal CLI livre.

| Método | Rota | Escopo | Body / Query | Descrição |
|---|---|---|---|---|
| `POST` | `/api/v1/olts/:oltId/ping` | `read:diagnostics` | — | Executa ping ICMP/TCP sob demanda e retorna `pingOk`, `sshPortOpen`, `latencyMs` |
| `POST` | `/api/v1/olts/:oltId/onus/:serial/inspect` | `read:diagnostics` | `{ "iface": "gpon1/1", "refreshMacs": false }` | Diagnóstico completo ao vivo somente leitura; grava sinal RX/RSSI e erros `BIP8`/`FEC`/`CRC` no SQLite V4 e anexa `dropHistory` + `activeIncident` |
| `POST` | `/api/v1/olts/:oltId/onus/provision` | `write:onu` | `{ iface, serial, alias, flowProfile, vlanProfile, uniPort, ethernetProfile, mgmtIp, mgmtMask, mgmtGw, isEdit, saveConfig }` | Provisiona ou edita ONU na PON |
| `POST` | `/api/v1/olts/:oltId/onus/:serial/enable` | `write:onu` | `{ "iface": "gpon1/1" }` | Reabilita ONU em LOS / desabilitada |
| `POST` | `/api/v1/olts/:oltId/onus/:serial/apply-preset` | `write:onu` | `{ iface, label, commands: [...] }` | Aplica preset/comandos controlados em uma única ONU |
| `POST` | `/api/v1/olts/:oltId/onus/:serial/replace` | `write:onu` | `{ iface, newSerial, alias, flowProfile, vlanProfile, uniPort, ethernetProfile, mgmtIp, mgmtMask, mgmtGw, saveConfig }` | Substitui o serial de uma ONU existente na PON |
| `DELETE` | `/api/v1/olts/:oltId/onus/:serial` | `write:onu` | `?iface=gpon1/1&saveConfig=1` | Remove ONU da PON especificada |
| `POST` | `/api/v1/onus/:serial/remove-duplicates` | `write:onu` | `{ keepOltId, keepIface, targets, saveConfig }` | Remove cadastros duplicados inativos entre OLTs |
| `POST` | `/api/v1/onus/:serial/clear-blacklist` | `write:onu` | — | Limpa serial da blacklist em todas as OLTs |

---

### 4.9 Stream em Tempo Real (SSE)

#### `GET /api/v1/events/stream`
- **Escopo:** `read:alerts`
- **Content-Type:** `text/event-stream; charset=utf-8`
- **Heartbeat:** `: heartbeat` a cada `25s`.

| Evento | Payload (`data`) | Quando é emitido |
|---|---|---|
| `connected` | `{ ok, serverTs }` | Abertura da conexão |
| `massive.possible` | `{ incident, eventId, serverTs }` | Nova possível massiva |
| `massive.confirmed` | `{ incident, eventId, serverTs }` | Massiva confirmada (manual ou `auto_historical`) |
| `massive.resolved` | `{ incident, eventId, serverTs }` | Incidente resolvido/descartado |
| `annotation.updated` | `{ note, deletedId, eventId, serverTs }` | Criação, edição ou remoção de anotação |

---

## 5. Playbooks de Integração ("Substituindo o Client")

### Fluxo 1 — Auto-Provisionamento Ponta-a-Ponta (ERP / Bot)
1. `GET /api/v1/unconfigured` → descobre ONUs pendentes (`oltId`, `iface`, `serial`, `model`).
2. `GET /api/v1/presets` → seleciona o perfil compatível (`flowProfile`, `vlanProfile`, `ethernetProfile`).
3. `POST /api/v1/olts/:oltId/onus/provision` → provisiona e salva configuração na OLT.
4. `POST /api/v1/olts/:oltId/onus/:serial/inspect` → valida sinal RX/RSSI e erros após ativação.

### Fluxo 2 — Portal / App do Técnico de Campo
1. `GET /api/v1/search?q=<alias_ou_serial>` → encontra o cliente em `< 5ms` via FTS5 (zero SSH).
2. `GET /api/v1/onus/:serial/history?days=30` → exibe histórico de sinal, erros `BIP8`/`FEC`/`CRC`, quedas reais (`LOS` vs `Dying Gasp`) e badge de duplicidade.
3. `GET /api/v1/olts/:oltId/pons/:iface/xray?days=7` → mostra se o problema é isolado do cliente ou da PON inteira.
4. `POST /api/v1/olts/:oltId/onus/:serial/inspect` → coleta leitura óptica ao vivo se necessário.
5. Se aplicável: `enable`, `clear-blacklist` ou `remove-duplicates` (`write:onu`).

### Fluxo 3 — NOC / Grafana / Zabbix
1. `GET /api/v1/system/health` → saúde do servidor central, WAL, latência `P95`/`P99`.
2. `GET /api/v1/system/topology` → contadores agregados de toda a rede em 1 única chamada.
3. `GET /api/v1/onus/errors?limit=50` → alerta preventivo de fibra/conector antes do cliente cair.
4. `GET /api/v1/reports/optical-degradation?days=7&minDeltaDb=1.5` → lista quedas graduais de sinal.
5. `GET /api/v1/flaps/pons` + `GET /api/v1/flaps/onus` → top instabilidade das últimas 24h/7d.

### Fluxo 4 — Bot de Massivas em Tempo Real
1. Manter conexão aberta em `GET /api/v1/events/stream` (`read:alerts`).
2. Ao receber `massive.possible`, notificar equipe NOC com `affectedCount`, `excludedNoiseSummary` e `historySpanDays`.
3. Operador responde no chat → bot chama `POST /api/v1/alerts/massives/:id/confirm` ou `/dismiss` (`write:alerts`).

---

## 6. Códigos HTTP de Erro

| Código | Significado | Causa típica |
|---|---|---|
| `400` | Bad Request | Campo obrigatório ausente (`iface`, `serial`, `newSerial`, `scopeKey`) ou falha controlada na operação |
| `401` | Unauthorized | API key ausente ou inválida (ou sem sessão de operador) |
| `403` | Forbidden | Chave revogada/expirada, escopo insuficiente ou uso de `pnm_*` fora de `/api/v1/*` |
| `404` | Not Found | OLT, ONU, incidente, achado, anotação ou manutenção não encontrada |
| `429` | Too Many Requests | Rate limit excedido (`rateLimitRpm` req/min) |
| `500` | Internal Server Error | Exceção inesperada durante execução remota |
| `503` | Service Unavailable | SQLite indisponível no servidor |

---

## 7. Exemplos Prontos (`cURL`, Python & Node.js)

### cURL — Saúde, Topologia, Dossiê e Badges em Lote

```bash
export PARKSNM_URL="http://<PARKSNM_HOST>:18200"
export PARKSNM_API_KEY="pnm_ro_SEU_TOKEN"

# Topologia consolidada
curl -s "$PARKSNM_URL/api/v1/system/topology" -H "X-API-Key: $PARKSNM_API_KEY"

# Dossiê instantâneo da ONU (zero SSH)
curl -s "$PARKSNM_URL/api/v1/onus/prks00000001" -H "X-API-Key: $PARKSNM_API_KEY"

# Badges em lote
curl -s -X POST "$PARKSNM_URL/api/v1/onus/stability-badges" \
  -H "X-API-Key: $PARKSNM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"serials":["prks00000001","prks00000002"]}'

# Raio-X da PON (lembre de encodar "/" como "%2F")
curl -s "$PARKSNM_URL/api/v1/olts/olt1/pons/gpon1%2F6/xray?days=7" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

### Python (`requests`) — Provisionamento & Diagnóstico

```python
import requests

BASE = "http://<PARKSNM_HOST>:18200"
H = {"X-API-Key": "pnm_rw_SEU_TOKEN"}

# 1. Listar desprovisionadas
unconf = requests.get(f"{BASE}/api/v1/unconfigured", headers=H, timeout=10).json()
print("Desprovisionadas:", unconf["count"])

# 2. Buscar presets disponíveis
presets = requests.get(f"{BASE}/api/v1/presets", headers=H, timeout=10).json()["presets"]

# 3. Inspecionar ONU ao vivo (salva sinal + BIP8/FEC/CRC no SQLite V4)
diag = requests.post(
    f"{BASE}/api/v1/olts/olt1/onus/prks00000001/inspect",
    headers=H,
    json={"iface": "gpon1/6", "refreshMacs": False},
    timeout=30
).json()
print("OK:", diag.get("ok"), "RX:", diag.get("diagnostic", {}).get("summary", {}).get("powerLevelDbm"))
```

### Node.js (`fetch` + SSE)

```js
const BASE = 'http://<PARKSNM_HOST>:18200';
const H = { 'X-API-Key': process.env.PARKSNM_API_KEY };

// Relatório de degradação óptica dos últimos 7 dias
const deg = await fetch(`${BASE}/api/v1/reports/optical-degradation?days=7&minDeltaDb=1.5`, { headers: H }).then((r) => r.json());
console.log('ONUs degradadas:', deg.degradedOnus?.length || 0);

// Stream SSE de massivas e anotações em tempo real
const sse = await fetch(`${BASE}/api/v1/events/stream`, { headers: H });
const reader = sse.body.getReader();
const dec = new TextDecoder();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  console.log(dec.decode(value, { stream: true }));
}
```
