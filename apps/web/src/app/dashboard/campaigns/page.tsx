'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from './campaigns.module.css';

type Campaign = { id: string; title: string; status: string; budget: number; spent: number; _count?: { impressions: number; clicks: number } };
export default function CampaignsPage() {
  const [items, setItems] = useState<Campaign[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/campaigns?page=' + page + '&limit=20', { credentials: 'include' });
      if (!res.ok) throw new Error('Unable to load campaigns');
      const json = await res.json();
      setItems(json.data.campaigns || []); setTotal(json.data.total || 0);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load campaigns'); }
    finally { setLoading(false); }
  }, [page]);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [load]);
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const res = await fetch('/api/campaigns', { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: form.get('title'), image_url: form.get('image_url'),
          budget: Number(form.get('budget')), bid_amount: Number(form.get('bid_amount')),
          schedule_mode: 'LONG_RUNNING', start_date: new Date().toISOString(), accept_ad_policy: form.get('policy') === 'on' }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Campaign creation failed');
      setCreating(false);
      if (page === 1) await load(); else setPage(1);
    } catch (e) { setError(e instanceof Error ? e.message : 'Campaign creation failed'); }
    finally { setSaving(false); }
  }
  const filtered = items.filter(c => c.title.toLowerCase().includes(query.toLowerCase()));
  return <div className={styles.container}>
    <div className={styles.header}><h1 className={styles.title}>Campaigns</h1>
      <button className={styles.createBtn} onClick={() => setCreating(!creating)}>{creating ? 'Cancel' : 'New Campaign'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {creating && <form onSubmit={create}>
      <p><label>Title <input name="title" required minLength={2} maxLength={200} /></label></p>
      <p><label>Image URL <input name="image_url" type="url" required /></label></p>
      <p><label>Budget (INR) <input name="budget" type="number" min="0.01" step="0.01" required /></label></p>
      <p><label>Bid (INR) <input name="bid_amount" type="number" min="0.01" step="0.01" required /></label></p>
      <p><label><input name="policy" type="checkbox" required /> I accept the ad policy</label></p>
      <button disabled={saving} className={styles.createBtn}>Submit campaign</button>
    </form>}
    <p><input className={styles.searchInput} placeholder="Search this page" value={query} onChange={e => setQuery(e.target.value)} /></p>
    {loading ? <p>Loading campaigns…</p> : filtered.length === 0 ? <p>No campaigns found.</p> :
      <table className={styles.table}><thead><tr><th>Title</th><th>Status</th><th>Budget</th><th>Spent</th><th>Impressions</th><th>Clicks</th></tr></thead>
        <tbody>{filtered.map(c => <tr key={c.id}><td>{c.title}</td><td>{c.status}</td><td>₹{c.budget.toFixed(2)}</td><td>₹{c.spent.toFixed(2)}</td><td>{c._count?.impressions || 0}</td><td>{c._count?.clicks || 0}</td></tr>)}</tbody>
      </table>}
    <p><button disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>Previous</button>{' '}
      <button disabled={page * 20 >= total || loading} onClick={() => setPage(p => p + 1)}>Next</button></p>
  </div>;
}
