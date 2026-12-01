# TradeSoft — Behavioral Flag Validation Questionnaire

**Purpose:** Test whether the 4 behavioral flags are accurate and useful on real trader data.
**Method:** Show each pilot participant their flags and ask them to validate each one.
**Target:** 10 pilot participants

---

## Flag Validation Process

For each behavioral flag detected in a trader's data, ask these questions:

### Revenge Trading Flag

**Show:** "You opened [X] trades within [Y] minutes of a losing exit, across [Z] instances."

**Questions:**
1. "Does this match your experience? Were you actually revenge trading?"
   - ☐ Yes, this is accurate
   - ☐ Mostly accurate, but some instances were not revenge trading
   - ☐ No, these were not revenge trades
   - ☐ I'm not sure

2. "If any instance was NOT revenge trading, what was actually happening?"
   - (Free text)

3. "On a scale of 1-10, how useful is knowing this?"

4. "What would make this flag more accurate?"
   - (Free text)

### Size Escalation Flag

**Show:** "After [X] consecutive losses, your average position risk increased by [Y]% across [Z] instances."

**Questions:**
1. "Does this match your experience? Were you actually increasing size after losses?"
   - ☐ Yes, this is accurate
   - ☐ Mostly accurate
   - ☐ No, this is wrong
   - ☐ I'm not sure

2. "If wrong, what was actually happening? (e.g., market conditions changed, different strategy, etc.)"
   - (Free text)

3. "On a scale of 1-10, how useful is knowing this?"

4. "What would make this flag more accurate?"

### Overtrading Flag

**Show:** "You traded on [X] days with more than [Y] trades. Your average was [Z] trades/day, but on [W] days you exceeded [V] trades."

**Questions:**
1. "Does this match your experience? Were you overtrading on those days?"
   - ☐ Yes, this is accurate
   - ☐ Mostly accurate
   - ☐ No, this is wrong
   - ☐ I'm not sure

2. "If wrong, what was actually happening? (e.g., scalping strategy, market was volatile, etc.)"
   - (Free text)

3. "On a scale of 1-10, how useful is knowing this?"

4. "What would make this flag more accurate?"

### Time-of-Day Weakness Flag

**Show:** "Your win rate dropped to [X]% during [time window], compared to [Y]% overall. You had [Z] trades in this window."

**Questions:**
1. "Does this match your experience? Were you actually performing worse at this time?"
   - ☐ Yes, this is accurate
   - ☐ Mostly accurate
   - ☐ No, this is wrong
   - ☐ I'm not sure

2. "If wrong, what was actually happening? (e.g., different market conditions, fewer trades, etc.)"
   - (Free text)

3. "On a scale of 1-10, how useful is knowing this?"

4. "What would make this flag more accurate?"

---

## False Positive Analysis

After all 10 pilots, calculate:

### Per-Flag Accuracy

| Flag | Accurate | Mostly Accurate | Inaccurate | Not Sure | Accuracy Rate |
|------|----------|-----------------|------------|----------|---------------|
| Revenge Trading | | | | | % |
| Size Escalation | | | | | % |
| Overtrading | | | | | % |
| Time-of-Day Weakness | | | | | % |
| **Overall** | | | | | % |

### False Positive Patterns

Document every false positive:
- What was the flag?
- Why was it a false positive?
- What market condition or strategy caused it?
- How can we fix the heuristic?

### Common False Positive Scenarios

| Scenario | Flag Triggered | Why It's Wrong | Fix |
|----------|---------------|----------------|-----|
| Pyramiding into a position | Size Escalation | Intentional size increase, not emotional | Check if size increase correlates with losses |
| Scalping strategy | Overtrading | High trade count is by design | Adjust threshold based on strategy type |
| Low volume period | Time-of-Day Weakness | Fewer trades = statistical noise | Require minimum trade count in window |
| Planned re-entry | Revenge Trading | Strategic re-entry, not emotional | Check time gap + direction + size |

---

## Flag Improvement Roadmap

Based on validation results, prioritize these improvements:

### If Revenge Trading has high false positives:
- Add direction check (same symbol/direction?)
- Add market condition check (was the market moving?)
- Add size check (was size the same or larger?)
- Require minimum time gap between trades

### If Size Escalation has high false positives:
- Compare position risk (quantity × price) not just quantity
- Check if size increase is proportional to account growth
- Distinguish between "scaling in" and "escalating after loss"
- Add consecutive loss count threshold

### If Overtrading has high false positives:
- Adjust threshold based on strategy type (scalper vs swing)
- Add market volatility context (high VIX = more trades expected)
- Check if trades are in the same symbol or different
- Add "trades per hour" metric instead of "trades per day"

### If Time-of-Day Weakness has high false positives:
- Require minimum 10 trades in the time window
- Adjust for market session (pre-open, regular, post-close)
- Check if fewer trades in window = statistical noise
- Add confidence interval for win rate difference

---

## Heuristic Tuning Parameters

Current thresholds (from `packages/domain/src/trade-audit.ts`):

```typescript
// Revenge Trading
const REVENGE_TRADE_TIME_GAP_MINUTES = 5;  // Minutes between losing exit and new entry
const REVENGE_TRADE_SIZE_THRESHOLD = 1.0;   // Size must be >= previous (not smaller)

// Size Escalation
const SIZE_ESCALATION_MIN_CONSECUTIVE_LOSSES = 2;  // Minimum consecutive losses before flagging
const SIZE_ESCALATION_SIZE_INCREASE_PCT = 25;      // Minimum % increase in position risk

// Overtrading
const OVERTRADING_TRADES_PER_DAY_THRESHOLD = 10;  // Trades per day to flag
const OVERTRADING_SPIKE_MULTIPLIER = 2.0;         // Day trades > 2x average

// Time-of-Day Weakness
const TIME_OF_DAY_MIN_TRADES = 5;           // Minimum trades in window
const TIME_OF_DAY_WIN_RATE_DROP = 15;        // Percentage point drop from overall
```

**After validation, adjust these thresholds based on false positive rate.**

Target: <20% false positive rate per flag.

---

## Validation Results Template

After all 10 pilots, fill this in:

### Overall Flag Accuracy
- Average accuracy across all flags: ___%
- Most accurate flag: ___
- Least accurate flag: ___
- Most common false positive scenario: ___

### Trader Satisfaction
- Average usefulness score: ___/10
- % who said flags were "accurate" or "mostly accurate": ___%
- % who said they would change behavior based on flags: ___%

### Heuristic Improvements Needed
1. ___
2. ___
3. ___

### Threshold Adjustments
- Revenge trading time gap: ___ minutes (current: 5)
- Size escalation % increase: ___% (current: 25%)
- Overtrading trades/day: ___ (current: 10)
- Time-of-day min trades: ___ (current: 5)
- Time-of-day win rate drop: ___% (current: 15%)

---

## Decision

### If overall accuracy ≥80%:
→ Flags are good enough. Proceed to product development.

### If overall accuracy 60-79%:
→ Flags need tuning. Adjust thresholds. Run 5 more pilots. Re-validate.

### If overall accuracy <60%:
→ Flagging logic is fundamentally flawed. Redesign heuristics. Consider: ML-based detection, manual tagging by traders, or simpler metrics.
