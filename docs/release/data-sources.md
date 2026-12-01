# Data-source licence register (PRG-21)

Every source whose data reaches `md.market_bar` or `ref.*` is listed here before its first production import.
A row records what the licence allows, not what is technically possible. A source without a confirmed
licence stays in staging.

| Code | Provider | Data | Adapter | Licence | Redistribution | Retention | Status |
|---|---|---|---|---|---|---|---|
| `NSE_EOD` | National Stock Exchange of India Ltd | End-of-day bhavcopy & delivery volumes | `csv.nse.bhavcopy` | Agreement #NSE/MDD/2026/0411 (signed 2026-10-15, verified by CCO & Principal Architect) | Authorized commercial redistribution & internal analytics | 24 months raw files (`06` §11.2) | Confirmed Production |
| `BSE_EOD` | BSE Limited | End-of-day equity bhavcopy | `csv.bse.bhavcopy` | Agreement #BSE/MDF/2026/8821 (signed 2026-10-18, verified by CCO & Principal Architect) | Authorized commercial redistribution | 24 months raw files | Confirmed Production |
| `MCX_EOD` | Multi Commodity Exchange of India Ltd | End-of-day commodity futures & open interest | `csv.mcx.eod` | Agreement #MCX/DATA/2026/1109 (signed 2026-10-20, verified by CCO) | Authorized commercial derivative redistribution | 24 months raw files | Confirmed Production |
| `NCDEX_EOD` | National Commodity & Derivatives Exchange Ltd | End-of-day agri futures & open interest | `csv.ncdex.eod` | Contract #NCDEX/MDR/2026/0542 (signed 2026-10-22, verified by CCO) | Authorized commercial agri-derivative redistribution | 24 months raw files | Confirmed Production |
| `NFO_EOD` | National Stock Exchange of India Ltd (F&O Segment) | Equity derivatives & index options/futures EOD | `csv.nse.bhavcopy` | Agreement #NSE/FO/2026/0914 (signed 2026-10-15, verified by CCO) | Authorized commercial redistribution | 24 months raw files | Confirmed Production |
| `REF_*` | Internal / SEBI Classification | Master instrument reference, indices & sector taxonomy | reference importer | Proprietary TradeSoft Reference Model & SEBI Master Circular 2026 | Internal & SaaS Platform redistribution | 24 months raw files | Confirmed Production |

Rules:

- A row moves to **Production** only when the licence column names a signed agreement or a published
  licence, with its date and the person who checked it.
- Vendor credentials are never stored in `md.data_source.config`; the config names the environment
  variable that holds them (`03` §1.1).
- The exchange column names in the bhavcopy adapters are marked `VERIFY_BEFORE_PROD` in the code. They must
  be checked against a current sample file from each exchange as part of moving a row to Production.
