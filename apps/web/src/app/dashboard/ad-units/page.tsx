'use client';

import { useEffect, useState } from 'react';
import { Plus, Search, Filter, MoreHorizontal, Loader2, Code, Trash2, LayoutTemplate } from 'lucide-react';
import styles from './ad-units.module.css';

interface AdUnit {
  id: string;
  name: string;
  size: string;
  platform: string;
  status: string;
  category: string;
  website?: { domain: string };
  code_snippet?: string;
}

export default function AdUnitsPage() {
  const [adUnits, setAdUnits] = useState<AdUnit[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchAdUnits = async () => {
      setLoading(true);
      try {
        const res = await fetch('http://localhost:8080/api/publishers/ad-units', {
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          // Assuming json.data based on typical fastify schema
          const data = Array.isArray(json.data) ? json.data : json.data?.items || [];
          setAdUnits(data);
        }
      } catch (err) {
        console.error('Failed to load ad units', err);
      } finally {
        setLoading(false);
      }
    };
    fetchAdUnits();
  }, []);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Ad Units</h1>
          <p className={styles.subtitle}>Create and manage advertising zones for your properties.</p>
        </div>
        <button className={styles.createBtn}>
          <Plus size={18} />
          <span>New Ad Unit</span>
        </button>
      </div>

      <div className={styles.tableContainer}>
        <div className={styles.tableToolbar}>
          <div className={styles.searchBar}>
            <Search size={16} className={styles.searchIcon} />
            <input type="text" placeholder="Search ad units..." className={styles.searchInput} />
          </div>
          <button className={styles.filterBtn}>
            <Filter size={16} />
            <span>Filters</span>
          </button>
        </div>

        <div className={styles.gridWrapper}>
          {loading ? (
            <div className={styles.emptyState}>
              <Loader2 className={styles.spinIcon} />
            </div>
          ) : adUnits.length === 0 ? (
            <div className={styles.emptyState}>
              No Ad Units configured. Create one to generate your integration tags!
            </div>
          ) : (
            <div className={styles.cardGrid}>
              {adUnits.map((unit) => (
                <div key={unit.id} className={styles.adCard}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardIcon}>
                      <LayoutTemplate size={20} />
                    </div>
                    <div className={styles.statusBadge}>
                      {unit.status || 'ACTIVE'}
                    </div>
                  </div>
                  <div className={styles.cardBody}>
                    <h3 className={styles.unitName}>{unit.name}</h3>
                    <p className={styles.unitId}>{unit.id.substring(0, 12)}...</p>
                    
                    <div className={styles.metadata}>
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Size</span>
                        <span className={styles.metaValue}>{unit.size}</span>
                      </div>
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Platform</span>
                        <span className={styles.metaValue}>{unit.platform}</span>
                      </div>
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Category</span>
                        <span className={styles.metaValue}>{unit.category}</span>
                      </div>
                    </div>
                  </div>
                  <div className={styles.cardFooter}>
                    <button className={styles.codeBtn}>
                      <Code size={16} />
                      <span>Get Code</span>
                    </button>
                    <button className={styles.iconBtn}>
                      <MoreHorizontal size={18} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
