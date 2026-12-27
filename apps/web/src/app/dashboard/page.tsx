'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, ArrowDownRight, Eye, MousePointerClick, DollarSign, Activity, Loader2, Megaphone } from 'lucide-react';
import styles from './overview.module.css';

export default function DashboardOverview() {
  const [reportData, setReportData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(7);

  useEffect(() => {
    const fetchReport = async () => {
      setLoading(true);
      try {
        const res = await fetch(`http://localhost:8080/api/campaigns/reports?days=${days}`, {
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          setReportData(json.data);
        }
      } catch (err) {
        console.error('Failed to load report', err);
      } finally {
        setLoading(false);
      }
    };
    fetchReport();
  }, [days]);

  // Derived stats based on real API response
  const formatNum = (num: number) => new Intl.NumberFormat('en-US', { notation: 'compact' }).format(num || 0);
  const formatCurrency = (num: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(num || 0);

  const stats = [
    { label: 'Total Impressions', value: reportData ? formatNum((reportData as Record<string, unknown>).total_impressions as number) : '-', change: '+0.0%', trend: 'up', icon: Eye, color: 'blue' },
    { label: 'Total Clicks', value: reportData ? formatNum((reportData as Record<string, unknown>).total_clicks as number) : '-', change: '+0.0%', trend: 'up', icon: MousePointerClick, color: 'purple' },
    { label: 'Average CTR', value: reportData ? ((reportData as Record<string, unknown>).average_ctr as number * 100).toFixed(2) + '%' : '-', change: '0.0%', trend: 'up', icon: Activity, color: 'orange' },
    { label: 'Total Spend', value: reportData ? formatCurrency((reportData as Record<string, unknown>).total_spend as number) : '-', change: '+0.0%', trend: 'up', icon: DollarSign, color: 'green' },
  ];


  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>Dashboard Overview</h1>
        <div className={styles.dateSelector}>
          <select className={styles.select} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 Days</option>
            <option value={30}>Last 30 Days</option>
            <option value={90}>Last 90 Days</option>
          </select>
        </div>
      </div>

      {/* Stats Grid */}
      <div className={styles.statsGrid}>
        {loading ? (
           <div className={styles.loadingState}><Loader2 className={styles.spinIcon} /></div>
        ) : stats.map((stat, idx) => {
          const Icon = stat.icon;
          const isUp = stat.trend === 'up';
          return (
            <div key={idx} className={styles.statCard}>
              <div className={styles.statHeader}>
                <div className={`${styles.iconWrapper} ${styles[stat.color]}`}>
                  <Icon size={20} />
                </div>
                <div className={`${styles.badge} ${isUp ? styles.badgeUp : styles.badgeDown}`}>
                  {isUp ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                  <span>{stat.change}</span>
                </div>
              </div>
              <div className={styles.statContent}>
                <h3 className={styles.statValue}>{stat.value}</h3>
                <p className={styles.statLabel}>{stat.label}</p>
              </div>
              {/* Premium micro-gradient decoration */}
              <div className={`${styles.statDecoration} ${styles[`decoration-${stat.color}`]}`}></div>
            </div>
          );
        })}
      </div>

      {/* Main Charts Area */}
      <div className={styles.chartsGrid}>
        <div className={styles.mainChart}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Performance Overview</h2>
          </div>
          <div className={styles.chartPlaceholder}>
            <div className={styles.chartGrid}>
              {/* Fake grid lines */}
              {[...Array(5)].map((_, i) => <div key={i} className={styles.gridLine}></div>)}
            </div>
            {/* Fake wave graphic to simulate dynamic data */}
            <svg className={styles.waveGraphic} viewBox="0 0 800 200" preserveAspectRatio="none">
              <defs>
                <linearGradient id="gradient1" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="rgba(59, 130, 246, 0.4)" />
                  <stop offset="100%" stopColor="rgba(59, 130, 246, 0.0)" />
                </linearGradient>
              </defs>
              <path d="M0,150 C150,150 200,50 400,80 C600,110 650,20 800,60 L800,200 L0,200 Z" fill="url(#gradient1)" />
              <path d="M0,150 C150,150 200,50 400,80 C600,110 650,20 800,60" fill="none" stroke="#3b82f6" strokeWidth="4" />
            </svg>
          </div>
        </div>

        <div className={styles.sideCard}>
          <div className={styles.cardHeader}>
            <h2 className={styles.cardTitle}>Active Campaigns</h2>
            <button className={styles.actionBtn}>View All</button>
          </div>
          <div className={styles.list}>
            {[1, 2, 3, 4].map((item) => (
              <div key={item} className={styles.listItem}>
                <div className={styles.itemIcon}>
                  <Megaphone size={16} />
                </div>
                <div className={styles.itemInfo}>
                  <h4>Q3 Retargeting</h4>
                  <p>Running • $120.00/day</p>
                </div>
                <div className={styles.itemStatus}>
                  <span className={styles.statusDot}></span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
