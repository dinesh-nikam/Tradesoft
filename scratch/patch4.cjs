const fs = require('fs');
const p = 'apps/web/src/features/trades/Trades.tsx';
let s = fs.readFileSync(p, 'utf8');
// Find the end of the riskAdjusted block
const anchor = '            )}\n';
const idx = s.indexOf('Risk-Adjusted Metrics');
console.log('anchor found at:', idx);
if (idx === -1) {
  console.log('NOT FOUND');
  process.exit(1);
}
// Find the closing of that block
const blockEnd = s.indexOf('            )}\n', idx);
console.log('block end at:', blockEnd);
if (blockEnd === -1) {
  console.log('BLOCK END NOT FOUND');
  process.exit(1);
}
const insertAt = blockEnd + '            )}\n'.length;
const extra = `            {audit.report_json.statisticalSignificance && (
              <div style={{ marginTop: 16 }}>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>Statistical Significance</h4>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={'ts-badge ' + (audit.report_json.statisticalSignificance === 'SIGNIFICANT' ? 'ts-badge-success' : audit.report_json.statisticalSignificance === 'MARGINAL' ? 'ts-badge-warning' : 'ts-badge-neutral')}>
                    {audit.report_json.statisticalSignificance.replace(/_/g, ' ')}
                  </span>
                  {audit.report_json.expectancyCI && (
                    <span className="ts-card-subtitle">Expectancy 95% CI: [{audit.report_json.expectancyCI.lower}, {audit.report_json.expectancyCI.upper}]</span>
                  )}
                </div>
                <p className="ts-card-subtitle" style={{ marginTop: 8, fontSize: 12 }}>
                  {audit.report_json.statisticalSignificance === 'SIGNIFICANT' ? 'Your edge is statistically significant - unlikely to be due to chance.' : audit.report_json.statisticalSignificance === 'MARGINAL' ? 'Your edge is marginally significant - more data needed for confidence.' : 'Your edge is not statistically significant - results may be due to chance.'}
                </p>
              </div>
            )}
            {audit.report_json.dataQuality && (
              <div style={{ marginTop: 16 }}>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>Data Quality</h4>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <span className={'ts-badge ' + (audit.report_json.dataQuality.dataCompleteness === 'HIGH' ? 'ts-badge-success' : audit.report_json.dataQuality.dataCompleteness === 'MODERATE' ? 'ts-badge-warning' : 'ts-badge-neutral')}>
                    {audit.report_json.dataQuality.dataCompleteness}
                  </span>
                  <span className="ts-card-subtitle">{audit.report_json.dataQuality.distinctTradingDays} trading days, {audit.report_json.dataQuality.setupsClassified} classified setups</span>
                </div>
                {audit.report_json.dataQuality.warnings.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: 20, fontSize: 12, color: 'var(--ts-text-tertiary)' }}>
                    {audit.report_json.dataQuality.warnings.map((w, i) => (<li key={i}>{w}</li>))}
                  </ul>
                )}
              </div>
            )}
`;
s = s.slice(0, insertAt) + extra + s.slice(insertAt);
fs.writeFileSync(p, s);
console.log('done');
