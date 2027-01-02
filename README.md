# ParksNM v4.0.0 — Versão Final (Open Source MIT)

> **AVISO OFICIAL DE ENCERRAMENTO (End-of-Life):**
> A versão **4.0.0** é o **lançamento final** do ParksNM. O projeto foi oficialmente encerrado e **não receberá novas atualizações, correções ou suporte técnico posterior**. Todo o código-fonte e os instaladores limpos das três edições estão disponibilizados de forma **100% open source sob licença [MIT](./LICENSE)** para uso, estudo e modificação por conta própria.

---

## O que é o ParksNM?

Gerenciador standalone para OLTs GPON Parks com arquitetura em 3 camadas (Server / Admin / Client), banco de dados interno SQLite WAL V5 enxuto, correlação de quedas massivas com proteção anti-ruído, histórico óptico/de quedas por ONU e OLT, API REST v1 autenticada (OpenAPI), interface Web com controle de acesso por perfil e **244 temas visuais**.

Este repositório contém **apenas código-fonte limpo**: sem OLTs pré-configuradas, sem dados de clientes, sem IPs corporativos, sem usuários, sem tokens, sem chaves privadas e sem integrações proprietárias de ERP/Hub.

---

## Três Edições Limpas (Release `v4.0.0`)

Os instaladores prontos (sem nenhum dado interno — toda configuração é feita no *first-boot*) estão disponíveis em **Releases → `v4.0.0`**:

| Edição | Windows | Linux | Uso |
| :--- | :--- | :--- | :--- |
| **Client** | `ParksNM-Client-Setup-4.0.0.exe` | `parksnm-client-linux-4.0.0.tar.gz` | Estação operacional (N1 / NOC / RO) |
| **Admin** | `ParksNM-Admin-Setup-4.0.0.exe` | — | Gestão de cluster, usuários, chaves de API e failover |
| **Server** | `ParksNM-Server-Setup-4.0.0.exe` | `parksnm-server-linux-4.0.0.tar.gz` | Servidor central (`Node.js >= 22.13` + `SQLite WAL V5` + `systemd` hardened) |

Confira a integridade com `SHA256SUMS.txt`.

---

## Destaques da Versão Final (`v4.0.0`)

- **SQLite WAL V5 enxuto:** eliminação de escrita dupla no histórico óptico legado, descarte automático de ruído transiente (`< 15s`) e quedas duplicadas, limpeza de eventos/incidentes encerrados e `VACUUM` automático.
- **Reachability real em Linux não-root:** fallback TCP RTT quando ICMP não possui `CAP_NET_RAW`, exigindo 2 falhas consecutivas antes de marcar OLT como inacessível.
- **244 temas visuais reutilizáveis:** engine compacta com busca, filtros Dark/Light/Categoria, favoritos, paginação leve (`content-visibility: auto`) e cópia de CSS em 1 clique — incluindo `TurboX Dark`, `TurboX Light` e `Obsidiana & Cobre` (`Parks_Atelier`).
- **Polimento N1 / NOC:** relógio único compartilhado nos badges de atualização, tooltip SVG limitado às bordas nos gráficos históricos e cópia rápida de serial no detalhe da ONU.
- **Aviso de encerramento no primeiro boot:** exibido uma única vez após instalação nova ou atualização para `v4.0.0`.
- **API v1 completa:** 45 rotas REST/SSE documentadas com OpenAPI 3.0 e gerenciamento de chaves com escopo.

---

## Documentação

- [Catálogo Completo de 244 Temas (reaproveitável em outros apps)](./docs/CATALOGO_TEMAS_COMPLETO.md)
- [Documentação Completa da API v1](./docs/PARKSNM_API_V1_COMPLETA.md)
- [Referência Rápida da API](./docs/API.md)
- [Licença MIT](./LICENSE)

---

## Build Rápido (Desenvolvimento)

**Requisitos:** Node.js `>= 22.13` (recomendado **24 LTS**, suporte nativo a `node:sqlite`), Python `3.12+` (para wrappers desktop `pywebview`).

```bash
npm install
npm --prefix web install
npm --prefix web run build
node server/index.js
```

Para gerar os pacotes Windows/Linux limpos:
- Chave de assinatura Ed25519 **não** acompanha o repositório: `installer/release_signer.js` usa `PARKSNM_SIGNING_DIR` (padrão `~/.parksnm-signing`).
- Windows: `powershell -ExecutionPolicy Bypass -File installer\build_release.ps1 -Version "4.0.0" -SkipAutoPublish` (com `UNM_BARE_DEFAULTS=1`).
- Linux: `installer/build_linux.ps1`.
