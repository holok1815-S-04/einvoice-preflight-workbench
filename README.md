# Compliance Cashflow Engine —「一核四殼」跨國合規與機器微支付變現總引擎

由 **10+1 人算力變現董事會**（5 位實戰營收架構師 vs 5 位冷血防伏審計官 + 首席營收執行官 CRO）拍板定案，專為「日頭返正職、夜晚靠確定性代碼收美金／港紙」設計嘅零依賴 Node.js ESM Monorepo。

## 架構一覽（One Core, Four Monetization Shells）

- **【一核】[`packages/core-engine/index.mjs`](./packages/core-engine/index.mjs)**：零外部 npm 依賴，嚴守「純開發者格式轉換與 Schema 預檢工作台（非持牌代報稅 ASP、零 `CSID` 私鑰託管、零直連政府稅局 API）」安全法律邊界：
  1. **德國 / 歐盟 `XRechnung 3.0` (`EN 16931` UBL 2.1)**：強制檢查 `BR-DE-15` (`Leitweg-ID`)、`BR-CO-09` (ISO VAT ID)、`BR-DE-23-a` (SEPA IBAN) 及分毫不差稅額對齊。
  2. **沙特 / 中東 `ZATCA Fatoora Phase 2`**：生成標準 UBL 2.1 未簽章骨架、自動串連 `SHA-256 PIH`（上一張發票雜湊鏈）及雙向編解碼 `TLV Tags 1..8 Base64 QR`。
  3. **印尼 `Coretax DJP XML`**：防 Excel 科學記號 `E+15` 損毀、自動保護/補齊 **16 位 `NPWP/NIK` 前導零** 及 **22 位 `SellerIDTKU`**，按 `PMK 131/2024` (`11/12` `OtherTaxBase`) 拆解 Shopee / TikTok Shop CSV 訂單。
- **【殼 1】[`shells/01-apify-ppe-actor`](./shells/01-apify-ppe-actor)**：Apify Store 按有效結果扣費 (`Pay-Per-Event`, `US$0.01/筆`)，免費試用硬鎖 `5` 筆兼禁開住宅代理防白嫖蝕算力費。
- **【殼 2】[`shells/02-x402-mcp-worker`](./shells/02-x402-mcp-worker)**：Cloudflare Workers 遠端 `MCP JSON-RPC 2.0` + `x402` (`HTTP 402 Payment Required`) 雙軌收費閘道，免費開放 `tools/list` 吸 `mcp.so` / `agentic.market` 流量，付費執行直收 Base USDC 入 `0x2e707610da4574b0c1B48Aab66393738e1935d10`（先 `/settle` 上鏈後吐 `200 OK`）或驗 B2B API Key。
- **【殼 3】[`shells/03-forge-confluence`](./shells/03-forge-confluence)**：Atlassian Forge 企業微插件 `Confluence AI Readiness & Stale-Doc Sanitizer`，`manifest.yml` 零 `external` 權限 100% 符合 `Runs on Atlassian` 安全徽章，享頭 US\$100 萬 **0% 平台抽成**。
- **【殼 4】[`shells/04-sniper-outreach`](./shells/04-sniper-outreach)**：香港商戶官網「真失血硬傷（爛 WhatsApp Link / 空預約掣 / 缺 HTTPS / 缺手機 Viewport）」實機掃描器 + Upwork `<5` 人爭專科急單 15 秒倒轉交貨彈藥庫。

## 快速指令

```powershell
cd c:\Users\holok\Desktop\antigravity\compliance-cashflow-engine
npm test          # 跑全套單元與端到端收費護欄測試
npm run scan:hk   # 實機掃描香港網站失血硬傷名單
npm start         # 啟動本地互動工作台 http://127.0.0.1:3995
```
