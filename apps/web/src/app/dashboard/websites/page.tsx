'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from '../overview.module.css';

type Website = {
  id: string; domain: string; website_url: string; status: string; is_archived: boolean;
  domain_verified: boolean; integration_snippet_verified: boolean; auto_verification_note?: string;
  sitemap_url?: string | null;
  verification_method?: string | null;
};

export default function WebsitesPage() {
  const [sites, setSites] = useState<Website[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [details, setDetails] = useState('');
  const [creating, setCreating] = useState(false);
  const [dailyAds, setDailyAds] = useState(1000);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/publishers/websites', { credentials: 'include' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'Unable to load websites');
      setSites(Array.isArray(body.data) ? body.data : []);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load websites'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [load]);

  async function request(path: string, method: string, payload?: object, showDetails = false) {
    setBusy(true); setError(''); setMessage(''); setDetails('');
    try {
      const response = await fetch('/api/publishers/websites' + path, {
        method, credentials: 'include',
        ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'Website operation failed');
      if (showDetails) setDetails(JSON.stringify(body.data, null, 2));
      else { setMessage(body.message || 'Website updated'); await load(); }
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'Website operation failed'); return false; }
    finally { setBusy(false); }
  }
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const sitemap = String(form.get('sitemap') || '').trim();
    if (await request('', 'POST', { website_url: form.get('url'), ...(sitemap ? { sitemap_url: sitemap } : {}),
      accept_terms: form.get('terms') === 'on', accept_data_policy: form.get('policy') === 'on', auto_verify: false })) {
      setCreating(false);
    }
  }
  return <div className={styles.container}>
    <div className={styles.header}><h1 className={styles.title}>Websites</h1>
      <button disabled={busy} onClick={() => setCreating(!creating)}>{creating ? 'Cancel' : 'Add website'}</button></div>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {creating && <form className={styles.mainChart} onSubmit={create}>
      <p><label>Website URL <input name="url" type="url" placeholder="https://example.com" required /></label></p>
      <p><label>Sitemap URL <input name="sitemap" type="url" placeholder="https://example.com/sitemap.xml" /></label></p>
      <p><label><input name="terms" type="checkbox" required /> I accept the publisher terms</label></p>
      <p><label><input name="policy" type="checkbox" required /> I accept the data policy</label></p>
      <button disabled={busy}>Register website</button>
    </form>}
    {loading ? <p>Loading websites…</p> : sites.length === 0 ? <p>No websites registered.</p> :
      <div className={styles.statsGrid}>{sites.map(site => {
        const path = '/' + encodeURIComponent(site.id);
        return <article key={site.id} className={styles.statCard}>
          <h2>{site.domain}</h2><p>{site.is_archived ? 'Archived' : site.status}</p>
          <p>Domain {site.domain_verified && site.verification_method !== 'AUTO' ? 'verified' : 'requires ownership verification'} · Install code {site.integration_snippet_verified ? 'verified' : 'unverified'}</p>
          {site.auto_verification_note && <p>{site.auto_verification_note}</p>}
          {site.is_archived ? <button disabled={busy} onClick={() => void request(path + '/restore', 'PATCH')}>Restore</button> : <>
            <p><button disabled={busy} onClick={() => void request(path + '/verification', 'GET', undefined, true)}>Verification instructions</button>{' '}
              <button disabled={busy} onClick={() => void request(path + '/auto-verify', 'POST')}>Check domain</button></p>
            <details><summary>Update sitemap</summary>
              <form onSubmit={event => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void request(path + '/sitemap', 'PATCH', { sitemap_url: data.get('sitemap') });
              }}>
                <label>Sitemap URL <input name="sitemap" type="url" defaultValue={site.sitemap_url || ''} required /></label>{' '}
                <button disabled={busy}>Save sitemap</button>
              </form>
            </details>
            {site.domain_verified && site.verification_method !== 'AUTO' && <p><button disabled={busy} onClick={() => void request(path + '/integration', 'GET', undefined, true)}>Integration code</button>{' '}
              <label>Daily ads <input type="number" min={1} max={2000000000} value={dailyAds} onChange={e => setDailyAds(Number(e.target.value))} /></label>{' '}
              <button disabled={busy || !Number.isInteger(dailyAds) || dailyAds < 1 || dailyAds > 2000000000}
                onClick={() => void request(path + '/final-verify', 'POST', { requested_daily_ads: dailyAds })}>Final verify</button></p>}
            <button disabled={busy} onClick={() => { if (window.confirm('Archive this website?')) void request(path, 'DELETE'); }}>Archive</button>
          </>}
        </article>;
      })}</div>}
    {details && <section className={styles.mainChart}><h2>Website details</h2>
      <textarea aria-label="Website details" readOnly value={details} rows={16} style={{ width: '100%' }} />{' '}
      <button onClick={() => setDetails('')}>Close</button></section>}
  </div>;
}
