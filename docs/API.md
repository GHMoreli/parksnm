# ParksNM — Documentação da API Pública (`v1`)

> **Versão completa estendida:** veja também [PARKSNM_API_V1_COMPLETA.md](PARKSNM_API_V1_COMPLETA.md) (40+ endpoints, operações controladas de ONU, gestão de chaves pela UI/CLI e playbooks de integração).  
> **Versão da plataforma:** `3.9.4` (SQLite WAL Schema `v4`)  
> **Base URL:** `http://<PARKSNM_HOST>:18200` (ou `https://` quando TLS estiver habilitado)  
> **OpenAPI 3.1.0:** `GET /api/v1/openapi.json`

---

## 1. Visão Geral

A **API `/api/v1/*`** do ParksNM é gratuita, versionada e executada diretamente sobre o banco **SQLite WAL V4** do servidor central.

- **Zero impacto nas OLTs:** consultas de inventário, histórico óptico/erros, busca FTS5 e Raio-X da PON **não disparam comandos SSH** sob demanda.
- **Isolamento estrito de segurança:** chaves de integração (`pnm_ro_*` e `pnm_rw_*`) são **bloqueadas com `HTTP 403`** em qualquer rota fora de `/api/v1/*` — elas nunca acessam SSH/CLI, `/api/config` ou endpoints administrativos.
- **Rate limit por chave:** token-bucket em req/min configurável de `10` a `2000` (padrão `120` req/min).
- **Segurança de armazenamento:** somente o **hash SHA-256** da chave é salvo no SQLite e validado via `crypto.timingSafeEqual`. A chave em texto plano é exibida **uma única vez** na criação.

---

## 2. Autenticação

Envie sua API key em **um** dos cabeçalhos abaixo:

```http
X-API-Key: pnm_ro_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

ou:

```http
Authorization: Bearer pnm_ro_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

> Sessões autenticadas de operador (cookie/token de login) também acessam `/api/v1/*`; perfis `readonly` não podem chamar rotas `write:*`.

### Prefixos automáticos

| Prefixo | Tipo | Regra |
|---|---|---|
| `pnm_ro_` | Somente leitura | Gerado quando todos os escopos são `read:*` |
| `pnm_rw_` | Leitura e escrita | Gerado quando inclui ao menos um escopo `write:*` |

### Escopos disponíveis

| Escopo | Permissão |
|---|---|
| `read:inventory` | OLTs, histórico da OLT, Raio-X PON, histórico/erros de ONU, inventário paginado e busca FTS5 |
| `read:alerts` | Massivas ativas (`possible` / `confirmed`) e stream SSE em tempo real |
| `read:findings` | Listagem de achados autônomos do `NetworkAnalyzer` |
| `write:findings` | Reconhecimento (`ack`) de achados autônomos |
| `read:annotations` | Listagem de anotações universais (OLT/PON/ONU/CTO/Global) |
| `write:annotations` | Criação, edição e remoção de anotações universais |

---

## 3. Gestão de API Keys (Admin / CLI)

### Via CLI `parksnm-ctl`

```bash
# Listar chaves (sem expor segredos)
node parksnm-ctl.cjs --data-dir /var/lib/parksnm api-key list

# Criar chave somente leitura
node parksnm-ctl.cjs --data-dir /var/lib/parksnm api-key create \
  --name "Grafana / Zabbix" \
  --scopes read:inventory,read:alerts,read:findings \
  --rpm 120

# Revogar chave imediatamente
node parksnm-ctl.cjs --data-dir /var/lib/parksnm api-key revoke --id key-a1b2c3d4e5f6
```

### Via HTTP Administrativo (`requireAdminOrCtl`)

- `GET /api/ctl/api-keys` — lista chaves cadastradas (`id`, `name`, `keyPrefix`, `scopes`, `rateLimitRpm`, `createdAt`, `lastUsedAt`, `expiresAt`, `revokedAt`).
- `POST /api/ctl/api-keys` — body JSON: `{ "name": "Integracao", "scopes": ["read:alerts"], "rateLimitRpm": 120, "expiresAt": null }`. Retorna `{ "ok": true, "plainKey": "pnm_ro_...", "item": { ... } }`.
- `DELETE /api/ctl/api-keys/:id` — revoga a chave informada (`HTTP 404` se inexistente ou já revogada).

---

## 4. Referência de Endpoints (`/api/v1/*`)

### 4.1 Especificação OpenAPI

#### `GET /api/v1/openapi.json`
- **Escopo:** nenhum obrigatório (requer chave válida ou sessão autenticada).
- **Resposta `200`:** documento JSON OpenAPI `3.1.0` com o catálogo de rotas ativas.

```bash
curl -s http://<PARKSNM_HOST>:18200/api/v1/openapi.json \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

---

### 4.2 OLTs & Histórico

#### `GET /api/v1/olts`
- **Escopo:** `read:inventory`
- **Descrição:** lista todas as OLTs monitoradas com status atual, latência, disponibilidade, CPU/RAM e totais de ONUs.

```bash
curl -s http://<PARKSNM_HOST>:18200/api/v1/olts \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

```json
{
  "ok": true,
  "count": 1,
  "olts": [
    {
      "id": "olt1",
      "name": "OLT-01",
      "alias": "OLT-01",
      "host": "192.0.2.1",
      "originGroup": "SITE-A",
      "status": "online",
      "latencyMs": 3.2,
      "availabilityPct": 99.9,
      "cpuPct": 11.4,
      "ramPct": 52,
      "totals": { "active": 520, "inactive": 45, "invalid": 12, "total": 577 }
    }
  ]
}
```

#### `GET /api/v1/olts/:oltId/history`
- **Escopo:** `read:inventory`
- **Query params:** `days` (`1`–`90`, padrão `7`).
- **Descrição:** retorna série temporal de saúde da OLT, eventos (`cpu_spike`, `olt_unreachable`, `olt_recovered`), flaps por PON, degradação óptica e achados relacionados.
- **Códigos:** `200`, `401`, `403`, `503` (SQLite indisponível).

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/olts/olt1/history?days=7" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

---

### 4.3 Raio-X da Porta PON

#### `GET /api/v1/olts/:oltId/pons/:iface/xray`
- **Escopo:** `read:inventory`
- **Path params:**
  - `oltId` — ID da OLT (ex.: `olt1`).
  - `iface` — **codificar `/` como `%2F`** (ex.: `gpon1%2F6`).
- **Query params:** `days` (`1`–`90`, padrão `7`).
- **Descrição:** retorna maturidade histórica da porta, resumo qualitativo (`healthyCount`, `warnCount`, `criticalCount`, `errorOnusCount`, `duplicateOnusCount`, `realDropsPeriod`, médias RX/RSSI, deltas de erros/drops da porta PON), array `onus` com `stabilityScore`, `classification`, `sparkRx`, `isDuplicate`, `duplicateLocations`, `tileState` e `ponErrorSeries`.

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/olts/olt1/pons/gpon1%2F6/xray?days=7" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

```json
{
  "ok": true,
  "oltId": "olt1",
  "iface": "gpon1/6",
  "days": 7,
  "maturity": { "spanDays": 14, "earliestAt": "2026-12-08T12:00:00.000Z", "samplesCount": 1240 },
  "summary": {
    "totalOnus": 92,
    "activeOnus": 78,
    "healthyCount": 70,
    "warnCount": 14,
    "criticalCount": 8,
    "errorOnusCount": 3,
    "duplicateOnusCount": 2,
    "realDropsPeriod": 4,
    "avgRxDbm": -21.34,
    "avgRssiDbm": -22.18,
    "ponInputErrorsDelta": 120,
    "ponOutputErrorsDelta": 4,
    "ponDroppedDelta": 24
  },
  "onus": [
    {
      "serialKey": "prks00000001",
      "serial": "prks00000001",
      "alias": "cliente_exemplo",
      "onuIndex": 4,
      "status": "ACTIVE",
      "model": "GP4481",
      "distanceM": 1021,
      "rxDbm": -25.85,
      "oltRssiDbm": -26.02,
      "stabilityScore": 62,
      "classification": "oscilante",
      "drops7d": 4,
      "flaps24h": 2,
      "bip8Errors": 220,
      "fecUncorrected": 3,
      "crcErrors": 1,
      "lastErrorDelta": 76,
      "lastDropReason": "LOS",
      "isDuplicate": true,
      "duplicateLocations": [
        { "oltId": "olt2", "oltName": "OLT-02", "iface": "gpon1/1", "status": "INACTIVE" }
      ],
      "sparkRx": [-25.1, -25.3, -25.6, -25.85],
      "tileState": "warn"
    }
  ],
  "ponErrorSeries": []
}
```

---

### 4.4 ONUs — Histórico Individual & Erros Físicos

#### `GET /api/v1/onus/:serial/history`
- **Escopo:** `read:inventory`
- **Query params:** `days` (`1`–`90`, padrão `30`).
- **Descrição:** dossiê SQLite completo da ONU, incluindo:
  - Série óptica (`opticalSeries`: RX ONU + RSSI OLT).
  - Série de erros físicos (`errorSeries`: `bip8Errors`, `fecCorrected`, `fecUncorrected`, `ploamCrc`, `omciCrc`, Ethernet e deltas reboot-safe).
  - Quedas reais (`drops`, já filtrando `noise_transient` `<15s` e duplicatas isoladas).
  - Distribuição de causas (`causeBreakdown`: `fibraLos`, `energiaDyingGasp`, `erroLinha`, `quedaPonOlt`, `indeterminada`).
  - Buckets contínuos de disponibilidade (`uptimeBuckets`).
  - Localizações duplicadas isoladas (`duplicateLocations`), `stabilityScore`, `flaps`, `findings` e `annotations`.

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/onus/prks00000001/history?days=30" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

#### `GET /api/v1/onus/errors`
- **Escopo:** `read:inventory`
- **Query params:**
  - `oltId` — filtra por OLT (opcional).
  - `limit` (`1`–`500`, padrão `100`).
- **Descrição:** lista ONUs com erros físicos GPON em alta (`last_error_delta >= 1`, `fec_uncorrected > 0` ou `crc_errors > 0`), ordenadas por severidade (`fec_uncorrected`, `crc_errors`, `last_error_delta`, `bip8_errors`).

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/onus/errors?oltId=olt1&limit=50" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

```json
{
  "ok": true,
  "count": 1,
  "items": [
    {
      "serialKey": "prks00000001",
      "serial": "prks00000001",
      "oltId": "olt1",
      "oltName": "OLT-01",
      "iface": "gpon1/6",
      "alias": "cliente_exemplo",
      "status": "ACTIVE",
      "rxDbm": -25.85,
      "oltRssiDbm": -26.02,
      "bip8Errors": 220,
      "fecUncorrected": 3,
      "crcErrors": 1,
      "lastErrorDelta": 76,
      "lastDropReason": "LOS",
      "lastDeepCheckAt": "2026-12-22T14:30:00.000Z"
    }
  ]
}
```

---

### 4.5 Inventário Paginado & Busca Instantânea (FTS5)

#### `GET /api/v1/inventory/onus`
- **Escopo:** `read:inventory`
- **Query params:**
  - `oltId` — ID da OLT
  - `pon` — porta GPON (ex.: `gpon1/1`)
  - `status` — ex.: `ACTIVE`, `INACTIVE`, `INVALID`
  - `chronic` — `1`/`true` para inativas crônicas
  - `q` — filtro textual
  - `limit` (padrão `200`) / `offset` (padrão `0`)

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/inventory/onus?oltId=olt1&status=ACTIVE&limit=50&offset=0" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

#### `GET /api/v1/search`
- **Escopo:** `read:inventory`
- **Query params:** `q` (obrigatório para resultados relevantes), `limit` (`1`–`200`, padrão `40`).
- **Descrição:** busca global instantânea em índice **SQLite FTS5** (serial, alias, OLT, PON, anotações), sem acionar SSH.

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/search?q=cliente_exemplo&limit=20" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

---

### 4.6 Alertas de Quedas Massivas

#### `GET /api/v1/alerts/massives`
- **Escopo:** `read:alerts`
- **Query params:**
  - `tier` — lista separada por vírgula (`possible`, `confirmed`; padrão `possible,confirmed`).
  - `includeVerifying` — `1` ou `true` para incluir candidatos ainda em rechecagem multi-rodada.
- **Regras de confirmação:**
  - `confirmSource`: `"pending"` | `"manual"` | `"auto_historical"`.
  - Auto-confirmação (`autoConfirmed: true`) ocorre **somente** quando `historySpanDays >= 7`, `roundsConfirmed >= 3`, queda simultânea coerente de ONUs online e `0` colisões de duplicidade ativa.
  - ONUs previamente offline são automaticamente excluídas quando o histórico da PON tem `< 7` dias.

```bash
curl -s "http://<PARKSNM_HOST>:18200/api/v1/alerts/massives?tier=possible,confirmed&includeVerifying=1" \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

```json
{
  "ok": true,
  "generatedAt": "2026-12-22T14:35:00.000Z",
  "confirmedCount": 1,
  "possibleCount": 0,
  "verifyingCount": 0,
  "incidents": [
    {
      "id": "out-1234",
      "scopeKey": "olt1:gpon1/6",
      "tier": "confirmed",
      "manuallyConfirmed": false,
      "autoConfirmed": true,
      "confirmSource": "auto_historical",
      "autoConfirmEvidence": {
        "historySpanDays": 14,
        "roundsConfirmed": 3,
        "zScore": 6.4,
        "dropRatio": 0.92,
        "sampledCause": "optical_los",
        "isTotalPonCut": true
      },
      "historySpanDays": 14,
      "severity": "critical",
      "kind": "pon_cut",
      "oltId": "olt1",
      "oltName": "OLT-01",
      "iface": "gpon1/6",
      "cto": null,
      "title": "Massiva Confirmada — Corte PON gpon1/6",
      "detail": "...",
      "affectedCount": 18,
      "peakAffectedCount": 18,
      "stillOfflineCount": 18,
      "recoveredCount": 0,
      "totalOnus": 20,
      "causeConfidencePct": 96,
      "excludedNoiseSummary": {
        "duplicateActive": 1,
        "chronic": 0,
        "manualNote": 0,
        "insufficientHistory": 0
      },
      "startedAt": "2026-12-22T14:30:00.000Z",
      "updatedAt": "2026-12-22T14:34:00.000Z",
      "confirmedBy": null,
      "confirmedAt": null
    }
  ]
}
```

---

### 4.7 Achados Autônomos (`NetworkAnalyzer`)

#### `GET /api/v1/findings`
- **Escopo:** `read:findings`
- **Query params:**
  - `state` — `active` (padrão, inclui `open` e `acknowledged`), `open`, `acknowledged`, `resolved` ou `all`.
  - `category` — ex.: `optical_critical`, `duplicate_serial_across_olts`, `gpon_phy_errors_rising`, `pon_flap_recurring`.
  - `severity` — `info`, `warn`, `critical`.
  - `oltId`, `serial`, `limit` (padrão `200`).

#### `POST /api/v1/findings/:id/ack`
- **Escopo:** `write:findings`
- **Resposta `200`:** `{ "ok": true, "id": "123", "ackBy": "apikey:MeuSistema" }` (`404` se não encontrado ou já encerrado).

```bash
curl -s -X POST "http://<PARKSNM_HOST>:18200/api/v1/findings/123/ack" \
  -H "X-API-Key: $PARKSNM_RW_KEY"
```

---

### 4.8 Anotações Universais (`manual_annotations`)

#### `GET /api/v1/annotations`
- **Escopo:** `read:annotations`
- **Query params:** `scopeType`, `scopeKey`, `oltId`, `vipOnly=1`, `ignoreInMassivaOnly=1`, `limit` (padrão `500`).

#### `POST /api/v1/annotations` e `PUT /api/v1/annotations/:id`
- **Escopo:** `write:annotations`
- **Body JSON:**
  - `scopeType`: `"olt"` | `"pon"` | `"onu"` | `"cto"` | `"global"` | `"client"` (padrão `"onu"`).
  - `scopeKey` (ou `targetKey`): serial, PON, CTO, OLT ou `"global"` (obrigatório exceto para `global`).
  - `noteType`: string (ex.: `"info"`, `"vip"`, `"outage_exception"`).
  - `title`: título curto (opcional).
  - `content` (ou `body` / `observacoes`): texto até 2000 caracteres.
  - `tags`: array ou string separada por vírgula.
  - `vip`: boolean.
  - `ignoreInMassiva`: boolean (exclui o alvo dos cálculos de massiva).

```bash
curl -s -X POST "http://<PARKSNM_HOST>:18200/api/v1/annotations" \
  -H "X-API-Key: $PARKSNM_RW_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "scopeType": "onu",
    "scopeKey": "prks00000001",
    "noteType": "vip",
    "title": "Cliente crítico",
    "content": "Link dedicado com gerador próprio",
    "tags": ["vip", "monitorar"],
    "vip": true,
    "ignoreInMassiva": false
  }'
```

#### `DELETE /api/v1/annotations/:id`
- **Escopo:** `write:annotations`
- **Resposta `200`:** `{ "ok": true, "deletedId": "ma-..." }` (`404` se inexistente).

> Alterações (`POST`/`PUT`/`DELETE`) disparam automaticamente o evento SSE `annotation.updated` para todos os consumidores conectados.

---

### 4.9 Stream em Tempo Real (SSE)

#### `GET /api/v1/events/stream`
- **Escopo:** `read:alerts`
- **Content-Type:** `text/event-stream; charset=utf-8`
- **Heartbeat:** comentário `: heartbeat` a cada `25s`.

| Evento | Payload (`data`) | Quando é emitido |
|---|---|---|
| `connected` | `{ ok, serverTs }` | Ao abrir a conexão |
| `massive.possible` | `{ incident, eventId, serverTs }` | Nova possível massiva / atualização pendente |
| `massive.confirmed` | `{ incident, eventId, serverTs }` | Massiva confirmada |
| `massive.resolved` | `{ incident, eventId, serverTs }` | Incidente resolvido |
| `annotation.updated` | `{ note, deletedId, eventId, serverTs }` | Criação, atualização ou remoção de anotação |

```bash
curl -N http://<PARKSNM_HOST>:18200/api/v1/events/stream \
  -H "X-API-Key: $PARKSNM_API_KEY"
```

---

## 5. Códigos HTTP de Erro

| Código | Significado | Causa comum |
|---|---|---|
| `400` | Bad Request | Campo obrigatório ausente ou payload inválido (ex.: `scopeKey` vazio) |
| `401` | Unauthorized | API key ausente ou inválida (ou sem sessão de operador) |
| `403` | Forbidden | Chave revogada/expirada, escopo insuficiente ou uso de `pnm_*` fora de `/api/v1/*` |
| `404` | Not Found | Achado, anotação ou chave inexistente |
| `429` | Too Many Requests | Rate limit excedido (`rateLimitRpm` req/min) |
| `503` | Service Unavailable | SQLite indisponível no servidor |

Formato padrão de erro:

```json
{ "ok": false, "error": "Escopo insuficiente (requer read:inventory)." }
```

---

## 6. Exemplos Rápidos de Integração

### Python (`requests`)

```python
import requests

BASE = "http://<PARKSNM_HOST>:18200"
HEADERS = {"X-API-Key": "pnm_ro_SEU_TOKEN"}

massives = requests.get(f"{BASE}/api/v1/alerts/massives", headers=HEADERS, timeout=10).json()
print("Confirmadas:", massives["confirmedCount"], "Possíveis:", massives["possibleCount"])

errors = requests.get(f"{BASE}/api/v1/onus/errors", headers=HEADERS, params={"limit": 20}, timeout=10).json()
for item in errors["items"]:
    print(item["serial"], item["oltName"], item["iface"], "delta=", item["lastErrorDelta"])
```

### Node.js (`fetch` + stream SSE)

```js
const BASE = 'http://<PARKSNM_HOST>:18200';
const API_KEY = process.env.PARKSNM_API_KEY;

// Consulta de Raio-X da PON (lembre de encodar a barra "/")
const xrayRes = await fetch(
  `${BASE}/api/v1/olts/olt1/pons/${encodeURIComponent('gpon1/6')}/xray?days=7`,
  { headers: { 'X-API-Key': API_KEY } }
);
console.log(await xrayRes.json());

// Consumir stream SSE sem dependências externas
const sseRes = await fetch(`${BASE}/api/v1/events/stream`, {
  headers: { 'X-API-Key': API_KEY }
});
const reader = sseRes.body.getReader();
const decoder = new TextDecoder();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  console.log(decoder.decode(value, { stream: true }));
}
```
