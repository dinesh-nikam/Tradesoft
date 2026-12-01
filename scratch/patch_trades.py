p = 'apps/web/src/features/trades/Trades.tsx'
s = open(p).read()
old = '               <DecimalMetric label="Recovery factor" value={audit.recovery_factor} />\n             </div>\n'
new = old + '''
             {audit.report_json.riskAdjusted && (
               <div style={{ marginTop: 16 }}>
                 <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>Risk-Adjusted Metrics</h4>
                 <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
                   <DecimalMetric label="Sharpe ratio" value={audit.report_json.riskAdjusted.sharpeRatio} />
                   <DecimalMetric label="Sortino ratio" value={audit.report_json.riskAdjusted.sortinoRatio} />
                   <DecimalMetric label="Calmar ratio" value={audit.report_json.riskAdjusted.calmarRatio} />
                   <DecimalMetric label="Avg trade quality" value={audit.report_json.avgTradeQuality ?? null} />
                 </div>
               </div>
             )}
             {audit.report_json.statisticalSignificance && (
               <div style={{ marginTop: 16 }}>
                 <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>Statistical Significance</h4>
                 <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                   <span className={`ts-badge ${audit.report_json.statisticalSignificance === 'SIGNIFICANT' ? 'ts-badge-success' : audit.report_json.statisticalSignificance === 'MARGINAL' ? 'ts-badge-warning' : 'ts-badge-neutral'}`}>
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
                   <span className={`ts-badge ${audit.report_json.dataQuality.dataCompleteness === 'HIGH' ? 'ts-badge-success' : audit.report_json.dataQuality.dataCompleteness === 'MODERATE' ? 'ts-badge-warning' : 'ts-badge-neutral'}`}>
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
'''
assert old in s, 'old not found'
s = s.replace(old, new, 1)
open(p, 'w').write(s)
print('done')
"