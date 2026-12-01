export function T(){ return <div>
          {tradesLoading ? (
            <p className="ts-card-subtitle" role="status">
              Loading trades...
            </p>
          ) : trades.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <p style={{ color: 'var(--ts-text-secondary)', fontSize: 14, marginBottom: 12 }}>
                No completed trades yet. Import your trading history to get started.
              </p>
              <p style={{ color: 'var(--ts-text-tertiary)', fontSize: 12, marginBottom: 16 }}>
                Use the <strong>Broker CSV Import</strong> above to import trades from Zerodha, Upstox, or other brokers.
                Once imported, TradeSoft will automatically compute your edge audit, detect behavioral patterns,
                and analyze portfolio risk.
              </p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <span className="ts-badge ts-badge-info">1. Import trades</span>
                <span className="ts-badge ts-badge-info">2. Run Edge Audit</span>
                <span className="ts-badge ts-badge-info">3. Review behavioral flags</span>
              </div>
            </div>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                  Most recent completed trades
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Symbol</th>
                    <th scope="col">Side</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Net P&amp;L</th>
                    <th scope="col">MFE</th>
                    <th scope="col">MAE</th>
                    <th scope="col">Exit efficiency</th>
                    <th scope="col">Setup</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((trade) => (
                      <tr key={trade.id}>
                        <td className="ts-num">{trade.instrument_symbol}</td>
                        <td>
                          <SideBadge side={trade.side} />
                        </td>
                        <td className="ts-num">{trade.quantity}</td>
                        <td>
                          <PnlValue value={trade.net_pnl} />
                        </td>
                        <td className="ts-num">{trade.mfe ?? EMPTY}</td>
                        <td className="ts-num">{trade.mae ?? EMPTY}</td>
                        <td className="ts-num">{trade.exit_efficiency ?? EMPTY}</td>
                        <td>{trade.setup_code ?? EMPTY}</td>
                      </tr>
                    ))}
                  )}
                </tbody>
              </table>
            </div>
          )}
</div>; }
