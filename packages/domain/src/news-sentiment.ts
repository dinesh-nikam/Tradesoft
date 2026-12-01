// Keyword-based news sentiment analyzer.
// This is a SIMPLE heuristic, not AI. It counts positive/negative keywords
// and produces a sentiment score. It is transparent about its limitations.
// No external API calls, no ML models, no hallucination.

export interface NewsArticle {
  title: string;
  body?: string;
  source?: string;
  publishedAt?: string;
}

export interface SentimentResult {
  score: number; // -1.0 to 1.0
  label: 'bullish' | 'bearish' | 'neutral';
  positiveCount: number;
  negativeCount: number;
  matchedPositive: string[];
  matchedNegative: string[];
  confidence: 'low' | 'medium' | 'high';
  caveat: string;
}

// Indian market-relevant keyword sets
const POSITIVE_KEYWORDS = [
  'rally',
  'surge',
  'gain',
  'profit',
  'growth',
  'bullish',
  'upgrade',
  'outperform',
  'record',
  'high',
  'strong',
  'positive',
  'boost',
  'recovery',
  'expansion',
  'dividend',
  'buyback',
  'acquisition',
  'merger',
  'breakout',
  'uptrend',
  'inflow',
  'fii buying',
  'dii buying',
  'rate cut',
  'stimulus',
  'reform',
  'earnings beat',
  'revenue growth',
  'margin expansion',
  'order book',
  'capacity expansion',
  'new contract',
  'partnership',
  'launch',
];

const NEGATIVE_KEYWORDS = [
  'crash',
  'plunge',
  'loss',
  'decline',
  'bearish',
  'downgrade',
  'underperform',
  'weak',
  'negative',
  'slump',
  'recession',
  'default',
  'fraud',
  'scandal',
  'selloff',
  'sell-off',
  'correction',
  'downtrend',
  'outflow',
  'fii selling',
  'dii selling',
  'rate hike',
  'inflation',
  'slowdown',
  'layoff',
  'debt',
  'earnings miss',
  'revenue decline',
  'margin compression',
  'downgrade',
  'regulatory action',
  'ban',
  'penalty',
  'investigation',
  'probe',
];

const INTENSIFIERS = ['very', 'extremely', 'sharply', 'significantly', 'massive', 'huge', 'major'];
const NEGATORS = ['not', 'no', 'never', 'without', 'lack', 'absence'];

export function analyzeSentiment(article: NewsArticle): SentimentResult {
  const text = `${article.title} ${article.body ?? ''}`.toLowerCase();
  const words = text.split(/\s+/);

  const matchedPositive: string[] = [];
  const matchedNegative: string[] = [];

  let positiveCount = 0;
  let negativeCount = 0;

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const prevWord = i > 0 ? words[i - 1]! : '';

    // Check for multi-word keywords
    const twoWord = i > 0 ? `${prevWord} ${word}` : word;
    const threeWord = i > 1 ? `${words[i - 2]} ${prevWord} ${word}` : '';

    let isPositive =
      POSITIVE_KEYWORDS.includes(word) ||
      POSITIVE_KEYWORDS.includes(twoWord) ||
      POSITIVE_KEYWORDS.includes(threeWord);
    let isNegative =
      NEGATIVE_KEYWORDS.includes(word) ||
      NEGATIVE_KEYWORDS.includes(twoWord) ||
      NEGATIVE_KEYWORDS.includes(threeWord);

    // Handle negation: "not bullish" → negative
    if (NEGATORS.includes(prevWord)) {
      if (isPositive) {
        isPositive = false;
        isNegative = true;
      } else if (isNegative) {
        isNegative = false;
        isPositive = true;
      }
    }

    // Handle intensifiers: boost count
    const intensifier = INTENSIFIERS.includes(prevWord) ? 1.5 : 1;

    if (isPositive) {
      positiveCount += intensifier;
      if (!matchedPositive.includes(word)) matchedPositive.push(word);
    }
    if (isNegative) {
      negativeCount += intensifier;
      if (!matchedNegative.includes(word)) matchedNegative.push(word);
    }
  }

  const total = positiveCount + negativeCount;
  const score = total > 0 ? (positiveCount - negativeCount) / total : 0;

  let label: 'bullish' | 'bearish' | 'neutral';
  if (score > 0.2) label = 'bullish';
  else if (score < -0.2) label = 'bearish';
  else label = 'neutral';

  // Confidence based on keyword match count
  let confidence: 'low' | 'medium' | 'high';
  if (total >= 5) confidence = 'high';
  else if (total >= 2) confidence = 'medium';
  else confidence = 'low';

  return {
    score: Math.round(score * 100) / 100,
    label,
    positiveCount: Math.round(positiveCount),
    negativeCount: Math.round(negativeCount),
    matchedPositive,
    matchedNegative,
    confidence,
    caveat:
      'This is a keyword-based heuristic, not AI. It cannot understand context, sarcasm, or nuanced language. ' +
      'Use as a rough signal only. Always verify with primary sources.',
  };
}

export interface MarketSentimentSummary {
  overallLabel: 'bullish' | 'bearish' | 'neutral';
  overallScore: number;
  articleCount: number;
  bullishCount: number;
  bearishCount: number;
  neutralCount: number;
  topPositiveKeywords: string[];
  topNegativeKeywords: string[];
  caveat: string;
}

export function summarizeMarketSentiment(articles: NewsArticle[]): MarketSentimentSummary {
  const results = articles.map(analyzeSentiment);

  const bullishCount = results.filter((r) => r.label === 'bullish').length;
  const bearishCount = results.filter((r) => r.label === 'bearish').length;
  const neutralCount = results.filter((r) => r.label === 'neutral').length;

  const avgScore = results.length > 0 ? results.reduce((sum, r) => sum + r.score, 0) / results.length : 0;

  let overallLabel: 'bullish' | 'bearish' | 'neutral';
  if (avgScore > 0.15) overallLabel = 'bullish';
  else if (avgScore < -0.15) overallLabel = 'bearish';
  else overallLabel = 'neutral';

  // Collect top keywords
  const posFreq = new Map<string, number>();
  const negFreq = new Map<string, number>();
  for (const r of results) {
    for (const kw of r.matchedPositive) posFreq.set(kw, (posFreq.get(kw) ?? 0) + 1);
    for (const kw of r.matchedNegative) negFreq.set(kw, (negFreq.get(kw) ?? 0) + 1);
  }

  const topPositive = [...posFreq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k]) => k);
  const topNegative = [...negFreq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k]) => k);

  return {
    overallLabel,
    overallScore: Math.round(avgScore * 100) / 100,
    articleCount: articles.length,
    bullishCount,
    bearishCount,
    neutralCount,
    topPositiveKeywords: topPositive,
    topNegativeKeywords: topNegative,
    caveat:
      'Keyword-based heuristic, not AI. Cannot understand context, sarcasm, or nuanced language. ' +
      'News sentiment is a lagging indicator. Always verify with primary sources and fundamental analysis.',
  };
}
