/**
 * TradeSoft Visual Assets Registry
 * High-resolution terminal photography and vector graphics.
 */

export interface VisualAsset {
  id: string;
  title: string;
  caption: string;
  url: string;
  category: 'trading' | 'analytics' | 'infrastructure' | 'branding';
}

export const PLATFORM_ASSETS = {
  // Brand & Vector Marks
  favicon: '/favicon.svg',
  logo: '/tradesoft-logo.svg',
  securityShield: '/security-shield.svg',
  exchangeNse: '/exchange-nse.svg',
  exchangeBse: '/exchange-bse.svg',
  exchangeMcx: '/exchange-mcx.svg',

  // High-Resolution Trading & Quant Terminal Imagery
  algoExecution: '/tradesoft-algo-execution.jpg',
  breadthExpansion: '/tradesoft-breadth-expansion.jpg',
  cryptographicAudit: '/tradesoft-cryptographic-audit.jpg',
  dataIngestionPipeline: '/tradesoft-data-ingestion-pipeline.jpg',
  fxMacro: '/tradesoft-fx-macro.jpg',
  hero: '/tradesoft-hero.jpg',
  marketDepth: '/tradesoft-market-depth.jpg',
  quantBacktest: '/tradesoft-quant-backtest.jpg',
  renkoBricks: '/tradesoft-renko-bricks.jpg',
  scannerRadar: '/tradesoft-scanner-radar.jpg',
  sectorTreemap: '/tradesoft-sector-treemap.jpg',
  volatilitySurface: '/tradesoft-volatility-surface.jpg',
} as const;

export const AUTH_SHOWCASE_SLIDES: VisualAsset[] = [
  {
    id: 'hero',
    title: 'Quantitative Trading Station',
    caption: 'High-frequency analytical engines and institutional scanning workspace.',
    url: PLATFORM_ASSETS.hero,
    category: 'trading',
  },
  {
    id: 'marketDepth',
    title: 'Market Depth & Order Flow',
    caption: 'Multi-exchange Level 2 order books and execution distribution.',
    url: PLATFORM_ASSETS.marketDepth,
    category: 'trading',
  },
  {
    id: 'algoExecution',
    title: 'Algorithmic Order Engines',
    caption: 'Deterministic execution pipelines with sub-millisecond dispatching.',
    url: PLATFORM_ASSETS.algoExecution,
    category: 'trading',
  },
  {
    id: 'volatilitySurface',
    title: 'Volatility Surface Modeling',
    caption: 'Multi-expiry implied volatility and cross-strike smile calibration.',
    url: PLATFORM_ASSETS.volatilitySurface,
    category: 'analytics',
  },
  {
    id: 'scannerRadar',
    title: 'Market Breadth & Scanner Radar',
    caption: 'Real-time multi-timeframe condition filters and sector rotation matrix.',
    url: PLATFORM_ASSETS.scannerRadar,
    category: 'analytics',
  },
  {
    id: 'cryptographicAudit',
    title: 'Cryptographic Audit Trail',
    caption: 'Immutable hash-chained transaction logs with Argon2id session security.',
    url: PLATFORM_ASSETS.cryptographicAudit,
    category: 'infrastructure',
  },
];
