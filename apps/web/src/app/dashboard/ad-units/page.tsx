'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from './ad-units.module.css';

type AdUnit = { id: string; name: string; size: string; platform: string; category: string; is_active: boolean; is_archived: boolean; code_snippet: string };
type Website = { id: string; domain: string; domain_verified: boolean; is_archived: boolean; status: string; verification_method?: string | null };
export default function AdUnitsPage() {
  const [items, setItems] = useState<AdUnit[]>([]);
  const [websites, setWebsites] = useState<Website[]>([]);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/publishers/ad-units', { credentials: 'include' });
      if (!res.ok) throw new Error('Unable to load ad units');
      const json = await res.json(); setItems(json.data || []);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load ad units'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/publishers/websites', { credentials: 'include', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Unable to load websites');
        const body = await response.json();
        setWebsites(Array.isArray(body.data) ? body.data : []);
      }).catch(() => { if (!controller.signal.aborted) setError('Unable to load websites. Refresh to retry.'); });
    return () => controller.abort();
  }, []);
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const res = await fetch('/api/publishers/ad-units', { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ website_id: form.get('website_id'), name: form.get('name'), size: form.get('size'), accept_ad_policy: form.get('policy') === 'on' }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Creation failed');
      setCreating(false); await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Creation failed'); }
    finally { setBusy(false); }
  }
  async function archive(id: string) {
    if (!window.confirm('Archive this ad unit?')) return;
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/publishers/ad-units/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'include' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Archive failed');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Archive failed'); }
    finally { setBusy(false); }
  }
  async function restore(id: string) {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/publishers/ad-units/' + encodeURIComponent(id) + '/restore', {
        method: 'PATCH', credentials: 'include',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Restore failed');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Restore failed'); }
    finally { setBusy(false); }
  }
  const filtered = items.filter(u => u.name.toLowerCase().includes(query.toLowerCase()));
  return <div className={styles.container}>
    <div className={styles.header}><h1 className={styles.title}>Ad Units</h1>
      <button className={styles.createBtn} onClick={() => setCreating(!creating)}>{creating ? 'Cancel' : 'New Ad Unit'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {creating && <form onSubmit={create}>
      <p><label>Website <select name="website_id" required defaultValue="">
        <option value="" disabled>Select a verified website</option>
        {websites.filter(site => site.domain_verified && site.verification_method !== 'AUTO' && !site.is_archived && site.status !== 'BANNED')
          .map(site => <option key={site.id} value={site.id}>{site.domain}</option>)}
      </select></label></p>
      {!websites.some(site => site.domain_verified && site.verification_method !== 'AUTO' && !site.is_archived && site.status !== 'BANNED') &&
        <p>Verify a website first from <a href="/dashboard/websites">Websites</a>.</p>}
      <p><label>Name <input name="name" required minLength={2} maxLength={100} /></label></p>
      <p><label>Size <input name="size" defaultValue="300x250" pattern="[0-9]{2,4}x[0-9]{2,4}" required /></label></p>
      <p><label><input name="policy" type="checkbox" required /> I accept the ad policy</label></p>
      <button disabled={busy} className={styles.createBtn}>Create ad unit</button>
    </form>}
    <p><input className={styles.searchInput} placeholder="Search ad units" value={query} onChange={e => setQuery(e.target.value)} /></p>
    {loading ? <p>Loading ad units…</p> : filtered.length === 0 ? <p>No ad units found.</p> :
      <div className={styles.cardGrid}>{filtered.map(u => <article key={u.id} className={styles.adCard}>
        <h2>{u.name}</h2><p>{u.size} · {u.platform} · {u.category}</p>
        <p>{u.is_archived ? 'Archived' : u.is_active ? 'Active' : 'Inactive'}</p>
        <button className={styles.codeBtn} onClick={() => setCode(u.code_snippet)}>Get code</button>{' '}
        {u.is_archived
          ? <button disabled={busy} onClick={() => void restore(u.id)}>Restore</button>
          : <button disabled={busy} onClick={() => void archive(u.id)}>Archive</button>}
      </article>)}</div>}
    {code && <section><h2>Integration code</h2><textarea readOnly value={code} rows={8} style={{ width: '100%' }} />
      <button onClick={() => setCode('')}>Close</button></section>}
  </div>;
}
