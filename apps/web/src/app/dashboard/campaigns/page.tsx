'use client';

import { useEffect, useState } from 'react';
import { Plus, Search, Filter, MoreHorizontal, Loader2, Play, Pause, AlertCircle } from 'lucide-react';
import styles from './campaigns.module.css';

interface Campaign {
  id: string;
  title: string;
  status: string;
  budget: number;
  spent: number;
  impressions: number;
  clicks: number;
}

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchCampaigns = async () => {
      setLoading(true);
      try {
        const res = await fetch('http://localhost:8080/api/campaigns?limit=10', {
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          // Assuming json.data.campaigns or json.data based on typical fastify pagination schema
          const data = Array.isArray(json.data) ? json.data : json.data?.items || [];
          setCampaigns(data);
        }
      } catch (err) {
        console.error('Failed to load campaigns', err);
      } finally {
        setLoading(false);
      }
    };
    fetchCampaigns();
  }, []);

  const formatCurrency = (num: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(num || 0);

  const getStatusIcon = (status: string) => {
    switch(status?.toUpperCase()) {
      case 'ACTIVE': return <Play size={14} className={styles.statusActive} />;
      case 'PAUSED': return <Pause size={14} className={styles.statusPaused} />;
      case 'DRAFT': return <AlertCircle size={14} className={styles.statusDraft} />;
      default: return <div className={styles.statusDot}></div>;
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Campaigns</h1>
          <p className={styles.subtitle}>Manage your advertising campaigns and monitor performance.</p>
        </div>
        <button className={styles.createBtn}>
          <Plus size={18} />
          <span>New Campaign</span>
        </button>
      </div>

      <div className={styles.tableContainer}>
        <div className={styles.tableToolbar}>
          <div className={styles.searchBar}>
            <Search size={16} className={styles.searchIcon} />
            <input type="text" placeholder="Search campaigns..." className={styles.searchInput} />
          </div>
          <button className={styles.filterBtn}>
            <Filter size={16} />
            <span>Filters</span>
          </button>
        </div>

        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Campaign Name</th>
                <th>Status</th>
                <th>Budget</th>
                <th>Spent</th>
                <th>Impressions</th>
                <th>Clicks</th>
                <th className={styles.actionsCell}></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className={styles.emptyState}>
                    <Loader2 className={styles.spinIcon} />
                  </td>
                </tr>
              ) : campaigns.length === 0 ? (
                <tr>
                  <td colSpan={7} className={styles.emptyState}>
                    No campaigns found. Create your first campaign to get started!
                  </td>
                </tr>
              ) : (
                campaigns.map((camp) => (
                  <tr key={camp.id} className={styles.tableRow}>
                    <td className={styles.nameCell}>
                      <span className={styles.campaignName}>{camp.title}</span>
                      <span className={styles.campaignId}>{camp.id.substring(0,8)}...</span>
                    </td>
                    <td>
                      <div className={styles.statusBadge}>
                        {getStatusIcon(camp.status)}
                        <span>{camp.status || 'UNKNOWN'}</span>
                      </div>
                    </td>
                    <td className={styles.moneyCell}>{formatCurrency(camp.budget)}</td>
                    <td className={styles.moneyCell}>{formatCurrency(camp.spent || 0)}</td>
                    <td>{camp.impressions?.toLocaleString() || 0}</td>
                    <td>{camp.clicks?.toLocaleString() || 0}</td>
                    <td className={styles.actionsCell}>
                      <button className={styles.iconBtn}>
                        <MoreHorizontal size={18} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
