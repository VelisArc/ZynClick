'use client';

import { useEffect, useState } from 'react';
import styles from './overview.module.css';
import { useDashboardUser } from './user-context';

type Day = { date: string; impressions: number; clicks: number; revenue: number };
type Report = { summary: { impressions: number; clicks: number; ctr: number; revenue: number; active_campaigns: number }; daily: Day[] };

export default function DashboardOverview() {
  const user = useDashboardUser();
  const isPublisher = user?.role === 'PUBLISHER';
  const [days, setDays] = useState(7);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    if (!user) return () => controller.abort();
    const endpoint = isPublisher ? '/api/publishers/reports' : '/api/campaigns/reports';
    fetch(endpoint + '?days=' + days, { credentials: 'include', signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error('Unable to load report');
        const json = await res.json();
        setReport(json.data);
      }).catch(() => { if (!controller.signal.aborted) { setReport(null); setError('Unable to load report. Please try again.'); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [days, isPublisher, user]);
  const stats = report ? [
    ['Impressions', report.summary.impressions.toLocaleString()],
    ['Clicks', report.summary.clicks.toLocaleString()],
    ['CTR', report.summary.ctr.toFixed(2) + '%'],
    [isPublisher ? 'Period earnings' : 'Period spend', '₹' + report.summary.revenue.toFixed(2)],
  ] : [];
  return <div className={styles.container}>
    <div className={styles.header}><h1 className={styles.title}>Dashboard Overview</h1>
      <select className={styles.select} value={days} onChange={e => { setLoading(true); setError(''); setDays(Number(e.target.value)); }}>
        <option value={7}>Last 7 Days</option><option value={30}>Last 30 Days</option><option value={90}>Last 90 Days</option>
      </select>
    </div>
    {loading && <p>Loading report…</p>}{error && <p role="alert">{error}</p>}
    {!loading && report && <>
      <div className={styles.statsGrid}>{stats.map(([label, value]) => <div key={label} className={styles.statCard}>
        <h2 className={styles.statValue}>{value}</h2><p className={styles.statLabel}>{label}</p>
      </div>)}</div>
      <section className={styles.mainChart}><h2>Daily performance</h2>
        <table style={{ width: '100%', textAlign: 'left' }}><thead><tr><th>Date</th><th>Impressions</th><th>Clicks</th><th>{isPublisher ? 'Earnings' : 'Spend'} (INR)</th></tr></thead>
          <tbody>{report.daily.map(d => <tr key={d.date}><td>{d.date}</td><td>{d.impressions}</td><td>{d.clicks}</td><td>{d.revenue.toFixed(2)}</td></tr>)}</tbody>
        </table>
      </section>
      {isPublisher ? <p><a href="/dashboard/ad-units">View ad units</a></p> :
        <p>Active campaigns · {report.summary.active_campaigns} · <a href="/dashboard/campaigns">View campaigns</a></p>}
    </>}
  </div>;
}
